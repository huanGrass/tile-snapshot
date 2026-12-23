import {validPath} from './screen_gold_memory.mjs';
// One private history per observed opening. Only visible geometry is durable.
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,readdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {ScreenRound} from './screen_memory.mjs';
import {TemplateRound} from './screen_template.mjs';

const board=view=>view.cards.filter(c=>!c.reserve && !c.parents.length);
const point=c=>[c.x,c.y,!!c.blind];
const distance=(p,q)=>Math.max(Math.abs(p[0]-q[0]),Math.abs(p[1]-q[1]));
const center=(points,k)=>points.reduce((n,p)=>n+p[k],0)/points.length;

export function isOpening(view) {
    return !view.tray.length && !view.cards.some(c=>c.reserve) && board(view).length>=2;
}

// The same layout may be a few pixels off between two stable captures.
// Ignore faces, card order and uncertain blind stripes. Require a bijection.
function align(old,anchor) {
    if (old.points.length!==anchor.points.length || Math.abs(old.pitch-anchor.pitch)>4) return null;
    const delta=[0,1].map(i=>center(anchor.points,i)-center(old.points,i));
    if (delta.some(d=>Math.abs(d)>.2*anchor.pitch)) return null;
    const translate=([x,y,...rest])=>[x+delta[0],y+delta[1],...rest];
    const left=new Set(anchor.points);
    for (const p of old.points) {
        const match=[...left].filter(q=>distance(translate(p),q)<anchor.pitch*.13);
        if (match.length!==1) return null;
        left.delete(match[0]);
    }
    return translate;
}

function valid(data) {
    const coord=p=>Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) &&
        typeof p[2]==='boolean';
    const id=n=>Number.isSafeInteger(n) && n>=0 && n<512**3;
    const validRows=rows=>Array.isArray(rows) && rows.every(row=>
        Array.isArray(row) && row.length && row.every(id));
    if (data?.world!==undefined) {
        if (!data.world || typeof data.world!=='object')return false;
        const {colors=[],sides=[],limits=[],stacks=[],runs=[]}=data.world;
        if(!Array.isArray(runs) || runs.length>3 || runs.some(run=>!Array.isArray(run) ||
           run.length>2048 || run.some(n=>!Number.isSafeInteger(n) || n<0 || n>=512**2)))return false;
        if(!Array.isArray(stacks) || stacks.length>32 || stacks.some(p=>!p ||
           !Number.isFinite(p.x) || !Number.isFinite(p.y) || !validPath(p.path)))return false;
        const level=n=>Number.isSafeInteger(n) && n>=0 && n<512;
        const site=n=>Number.isSafeInteger(n) && n>=0 && n<512**2;
        if (!Array.isArray(colors) || colors.length>24 || new Set(colors).size!==colors.length ||
            !colors.every(n=>id(n) && (!data.layout || n<data.layout.length)) ||
            !Array.isArray(limits) || limits.length>2048 ||
            !limits.every(p=>Array.isArray(p) && site(p[0]) && level(p[1])) ||
            !Array.isArray(sides) || sides.length>64 || !sides.every(b=>site(b?.key) &&
                (b.d===-1 || b.d===1) && level(b.seen) && level(b.complete) &&
                Array.isArray(b.samples) && b.samples.length<=7 && b.samples.every(level)))return false;
    }
    if (data?.corners!==undefined) {
        if (data.layout || !validRows(data.nodes) || !validRows(data.corners)) return false;
        const rows=[...data.nodes,...data.corners];
        const known=new Set(rows.map(([n])=>n));
        if (rows.length>2048 || known.size!==rows.length ||
            data.corners.some(row=>row.some(n=>!known.has(n)))) return false;
    }
    return data?.version===1 && Number.isSafeInteger(data.rounds) && data.rounds>0 &&
        Number.isFinite(data.anchor?.pitch) && Array.isArray(data.anchor.points) &&
        data.anchor.points.every(p=>coord(p) && p.length===3) &&
        (data.layout ? Array.isArray(data.layout) && data.layout.length>0 &&
            data.layout.length<=2048 && data.layout.length%3===0 && data.layout.every(coord) :
            validRows(data.nodes) && data.nodes.length>0 && data.nodes.length<=2048);
}

// Build a complete layout only after the final triple and a victory screen.
// Walking backwards through selectable tops gives the pick that exposed each
// tile, even when the next tile in the stack shares its exact coordinates.
function completedLayout(trace,pitch) {
    const opening=trace[0].ready;
    const unit=pitch/8;
    // A contour can shift a few pixels on each appearance. Register regular
    // centers on the observed half-tile lattice and sliding stacks on eighths.
    // This also makes repeated occurrences tie by depth when reading corners.
    const origin=[0,1].map(k=>{
        const normal=opening.filter(p=>!p[2]);
        const base=normal[0][k];
        const rough=normal.reduce((sum,p)=>sum+p[k]-4*unit*Math.round((p[k]-base)/(4*unit)),0)/normal.length;
        return opening.reduce((sum,p)=>sum+p[k]-unit*Math.round((p[k]-rough)/unit),0)/opening.length;
    });
    const aligned=trace.map(({pick},i)=>{
        const sliding=pick[2] || trace.slice(0,i).some(t=>t.pick[2] && distance(pick,t.pick)<pitch*.45);
        const step=sliding ? unit : unit*4;
        return [...origin.map((a,k)=>a+step*Math.round((pick[k]-a)/step)),sliding];
    });
    const slots=trace.map(({pick},i)=>{
        let born=i;
        while (born>0 && distance(trace[born-1].pick,pick)>.5*pitch &&
               trace[born-1].ready.some(p=>distance(p,pick)<.10*pitch)) born--;
        const above=[];
        for (let j=0;j<born;j++)
            if (j===born-1 || distance(aligned[j],aligned[i])<.94*pitch) above.push(j);
        return [...aligned[i],above];
    });
    const check=new TemplateRound(slots,pitch);
    for (const [slot,{ready}] of trace.entries()) {
        const cards=ready.map(([x,y])=>({x,y,parents:[]}));
        if (!check.project({cards,pitch,tray:[]})) return null;
        check.confirm({slot});
    }
    // Unrelated columns can be cleared in either order. Give the same
    // learned graph a stable topological order, independent of the player.
    const depth=[];
    for (const slot of slots)
        depth.push(slot[3].reduce((level,p)=>Math.max(level,depth[p]+1),0));
    const order=slots.map((_,i)=>i).sort((a,b)=>depth[a]-depth[b] ||
        slots[a][0]-slots[b][0] || slots[a][1]-slots[b][1]);
    const rank=new Map(order.map((id,i)=>[id,i]));
    const layout=order.map(i=>[...slots[i].slice(0,3),slots[i][3].map(p=>rank.get(p)).sort((a,b)=>a-b)]);
    return {layout,rank};
}

export class ManualHistory {
    constructor(folder,view,replay=undefined) {
        this.folder=folder;
        this.anchor={pitch:view.pitch,points:board(view).map(point)};
        this.trace=[];
        this.corners=new Map();
        this.covered=0;
        this.known=this.anchor.points.length;
        this.prior=0;
        this.round=new ScreenRound(view,view.pitch,new Map());
        if (!folder || !this.round.signature) return;
        const prefix='manual-v1-'+this.anchor.points.length+'-';
        const hash=createHash('sha256').update(JSON.stringify(this.anchor)).digest('hex');
        this.file=join(folder,prefix+hash+'.json');
        try {
            let entries;
            if(replay!==undefined) {
                if(replay===null)return;
                entries=[{isFile:()=>true,name:prefix+hash+'.json'}];
            } else try { entries=readdirSync(folder,{withFileTypes:true}); }
            catch (e) { if (e.code==='ENOENT') return; throw e; }
            const matches=[];
            for (const entry of entries) {
                if (!entry.isFile() || !entry.name.startsWith(prefix) || !entry.name.endsWith('.json')) continue;
                const file=join(folder,entry.name);
                const data=replay??JSON.parse(readFileSync(file,'utf8'));
                if (data===null) continue; // the only confirmed pick was undone
                if (!valid(data)) throw Error('invalid manual history');
                const translate=align(data.anchor,this.anchor);
                if (translate) matches.push({file,data,translate});
            }
            if (!matches.length) return;
            if (matches.length!==1) throw Error('ambiguous opening');
            const {file,data,translate}=matches[0];
            if (data.layout) {
                const full=new TemplateRound(data.layout.map(translate),view.pitch);
                if (!full.project(view)) throw Error('inconsistent opening');
                this.round=full;
                this.known=full.slots.length;
            } else {
                const memory={nodes:data.nodes,corners:data.corners,rounds:data.rounds};
                // Reuse the original lattice even if one stack lost a stripe.
                const cards=data.anchor.points.map(translate).map(([x,y,blind])=>({x,y,blind,parents:[]}));
                const opening={cards,tray:[]};
                const key=new ScreenRound(opening,data.anchor.pitch,new Map()).signature;
                if (!key) throw Error('uncalibrated opening');
                this.round=new ScreenRound(opening,data.anchor.pitch,new Map([[key,memory]]));
                // Blind stacks use eighth-tile coordinates. A few pixels of
                // opening jitter can round a stationary stack to the next
                // site. Measure its subsequent motion from this deal's top.
                const offsets=[];
                for(const old of cards.filter(c=>c.blind)){
                    const current=board(view).find(c=>c.blind &&
                        distance(point(c),point(old))<this.anchor.pitch*.13);
                    if(current)offsets.push({current,dx:old.x-current.x,dy:old.y-current.y});
                }
                const site=this.round.site;
                this.round.site=c=>{
                    if(!c.blind)return site(c);
                    const nearby=offsets.filter(({current})=>distance(point(c),point(current))<view.pitch*1.5);
                    if(nearby.length!==1)return site(c);
                    const {dx,dy}=nearby[0];
                    return site({...c,x:c.x+dx,y:c.y+dy});
                };
                for (const [id,...parents] of data.corners??[]) this.corners.set(id,new Set(parents));
                this.covered=this.corners.size;
                this.known=memory.nodes.length+this.covered;
            }
            this.file=file;
            this.prior=data.rounds;
            this.original=data;
        } catch {
            this.issue='学习记录无法唯一匹配，本局暂不写入';
            this.file=null;
        }
    }

    // Check the next exposure before committing a manual observation. When
    // a stack repeats a position, the next tile has the following occurrence ID.
    missingReveals(current,pick=null) {
        if (!this.file || !this.original || this.round.slots) return [];
        const taken=new Set(this.round.picks);
        const removed=pick && !pick.reserve ? this.round.id(pick) : null;
        if (removed!==null) taken.add(removed);
        const visible=new Set(board(current).map(c=>{
            const id=this.round.id(c);
            return id===removed ? id+1 : id;
        }));
        return this.original.nodes.filter(([id,...parents])=>
            !taken.has(id) && !visible.has(id) && parents.every(p=>taken.has(p)));
    }

    canDefer(missing) {
        return missing.length===1 && (this.pendingReveal==null ||
            (this.keepCoveredFrame && this.pendingReveal===missing[0][0])) &&
            this.original.world?.colors?.includes(missing[0][0]);
    }

    verify(current) {
        if (this.file && this.original && !this.round.slots) {
            // Two maps can share their first layer. Stop using the old
            // estimate when a previously established reveal fails to occur.
            const missing=this.missingReveals(current);
            // A neighbour can cover the same marked site across several
            // otherwise verified picks. Hold writes until it reappears.
            if (this.canDefer(missing)) {
                this.pendingReveal=missing[0][0];
                return;
            }
            this.pendingReveal=null;
            if (missing.length) {
                this.issue='露出的牌位与记录不符，已暂停跨局学习';
                this.file=null;
                this.round.graph=null;
                this.round.prior=null;
                this.prior=0;
            }
        }
    }

    observeCorners(view) {
        // Only the original screen observations reach here. Session recall,
        // estimates and the reserve never introduce positions into history.
        const ids=view.cards.map(c=>c.reserve ? null : this.round.id(c));
        let changed=false;
        for (const [i,c] of view.cards.entries()) {
            if (c.reserve || !c.parents.length) continue;
            const id=ids[i];
            const above=this.corners.get(id)??new Set();
            const size=above.size;
            for (const p of c.parents) above.add(ids[p]);
            if (above.size!==size) {
                this.corners.set(id,above);
                changed=true;
            }
        }
        return changed;
    }

    save(data) {
        mkdirSync(this.folder,{recursive:true});
        const temp=this.file+'.'+randomUUID()+'.tmp';
        writeFileSync(temp,JSON.stringify(data??null),{flag:'wx'});
        renameSync(temp,this.file);
        this.issue=null;
    }
    update(previous,current,pick,undo,won,world,revealed=false) {
        if (!this.file) return;
        try {
            const newStacks=world?.stacks && JSON.stringify(world.stacks)!==JSON.stringify(this.savedStacks??this.original?.world?.stacks);
            const newColors=(world?.colors?.length??0)>(this.savedColors??this.original?.world?.colors?.length??0);
            if (this.round.slots) {
                if (newColors || newStacks) {
                    const data={...this.original,world:{...this.original.world,...world}};
                    this.save(data);
                    this.original=data;
                }
                return;
            }
            const changed=this.observeCorners(current) || this.newCorners;
            this.newCorners=false;
            if (undo && !undo.reserve) this.trace.pop();
            else if (pick && !pick.reserve) this.trace.push({pick:point(pick),ready:board(previous).map(point)});
            else if (!won && !changed && !this.issue && !newColors && !newStacks && !revealed) return;
            if (this.pendingReveal!=null) return;
            // Always merge against the immutable pre-game history. Undo
            // therefore removes just this game's unconfirmed contribution.
            const nodes=this.trace.length ? this.round.snapshot(current).nodes :
                this.original?.nodes??board(current).map(c=>[this.round.id(c)]);
            const ready=new Set(nodes.map(([id])=>id));
            // A revealed tile supersedes the corner at this occurrence. Keep
            // its earlier observation in memory in case this pick is undone.
            const corners=[];
            for (const [id,above] of this.corners) {
                if (ready.has(id)) continue;
                corners.push([id,...[...above].filter(p=>ready.has(p)||this.corners.has(p))]);
            }
            const full=won && this.trace.length>0 && this.trace.length%3===0 &&
                completedLayout(this.trace,this.anchor.pitch);
            const layout=full?.layout;
            let data=this.original;
            if (this.trace.length || newStacks || (world?.colors?.length??0)>(this.original?.world?.colors?.length??0) ||
                JSON.stringify(corners)!==JSON.stringify(this.original?.corners??[])) {
                data={version:1,anchor:this.anchor,rounds:this.prior+1};
                if (layout) {
                    data.layout=layout;
                    // A successful trace is sorted into a new topological
                    // order. Map observed occurrences into that order once.
                    const colors=(world?.colors??[]).map(key=>full.rank.get(this.round.picks.indexOf(key)))
                        .filter(Number.isSafeInteger);
                    if (colors.length)data.world={colors};
                    if (world?.stacks)data.world={...data.world,stacks:world.stacks};
                } else {
                    if(this.original)data.anchor=this.original.anchor;
                    data.nodes=nodes;
                    if (corners.length) data.corners=corners;
                    if (world || this.original?.world)data.world=world??this.original.world;
                }
            } else if (!undo && !this.issue) return;
            if (this.book && data && !layout) {
                this.book.observe(this.round,current,pick);
                data.reveals=this.book.snapshot();
            }
            this.save(data);
            this.latest=data;
            this.savedStacks=data?.world?.stacks;
            this.savedColors=data?.world?.colors?.length??0;
            this.covered=layout?0:corners.length;
            this.known=layout ? layout.length : nodes.length+this.covered;
            this.complete=!!layout;
            this.issue=null;
        } catch {
            this.issue='学习记录暂未保存，继续本局评分';
        }
    }
}
