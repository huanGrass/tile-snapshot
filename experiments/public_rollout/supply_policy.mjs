import {prepareShape,ShapeMemory} from './gold_open_play.mjs';
import {decide as finish} from './gold_policy.mjs';
import {beamSearch,supplyOdds} from './supply_beam.mjs';
import {previewRevival} from './supply_revival.mjs';
import {escapePick} from './supply_escape.mjs';

export function ordinaryShape(template) {
    const order=[], rank=[];
    function visit(i) {
        if(rank[i]!==undefined) return;
        for(const j of template.parents[i]) visit(j);
        rank[i]=order.length;
        order.push(i);
    }
    template.slots.forEach((_,i)=>visit(i));
    const sequence=order.map(i=>{
        const [area,x,y]=template.slots[i];
        return [x,y,area==='blind_box'?2:1];
    });
    const blockers=order.map(i=>template.parents[i].map(j=>rank[j]).sort((a,b)=>a-b));
    const shape=prepareWork(prepareShape({sequence,blockers}));
    return shape;
}

export function prepareWork(shape) {
    const descendants=shape.sequence.map(()=>new Set());
    for(let i=descendants.length-1;i>=0;i--) for(const p of shape.parents[i]) {
        descendants[p].add(i);
        for(const j of descendants[i]) descendants[p].add(j);
    }
    shape.work=descendants.map(s=>s.size);
    shape.below=descendants.map(s=>[...s]);
    // Group cards by the deepest dependency they protect in the public template.
    const above=shape.sequence.map(()=>0);
    for(const group of shape.below) for(const j of group) above[j]++;
    shape.span=shape.below.map((group,i)=>group.reduce((m,j)=>Math.max(m,above[j]),above[i]));
    return shape;
}

// For each unseen position, record the visible picks that would make it ready.
// We never assign a symbol to the uncovered card during this search.
export function hiddenEdges(v,mem,bySlot,paths) {
    const links=v.cards.map(()=>[]);
    for(let j=0;j<mem.live.length;j++) {
        if(!mem.live[j] || v.cards[bySlot.get(j)]?.face) continue;
        const parents=mem.shape.parents[j].filter(k=>mem.live[k]).map(k=>bySlot.get(k));
        if(!parents.length || !parents.every(i=>paths[i])) continue;
        const mask=[0,0,0];
        for(const i of parents) mask[i>>>5]|=1<<i;
        for(const i of parents) links[i].push(mask);
    }
    return links;
}

// Compare whole ways of paying for a triple. Never assume a new face is available.
function choose(v,mem,opt,stock,reportScores) {
    const {cards,tray,items}=v, load=tray.length, room=7-load;
    const depth=mem.pressure(v);
    let blocked;
    if(opt.critical || opt.spread) {
        blocked=new Uint16Array(mem.live.length);
        for(let j=0;j<blocked.length;j++) if(mem.live[j]) {
            for(const p of mem.shape.below[j]) if(mem.live[p]) blocked[p]++;
        }
    }
    const byId=new Map(), bySlot=new Map(), held=new Uint8Array(18), free=new Uint8Array(18);
    const groups=Array.from({length:18},()=>[]), ready=[];
    for(const k of tray) held[k]++;
    cards.forEach((c,i)=>{
        byId.set(c.id,i);
        if(!c.reserve) bySlot.set(mem.slots.get(c.id),i);
    });
    cards.forEach((c,i)=>{
        if(c.ready) {ready.push(i); free[c.face]++;}
        const size=c.reserve?0:(mem.shape.work[mem.slots.get(c.id)]??0);
        if(!mem.scoredWork)depth[i]+= (opt.work??0)*Math.sqrt(size);
        if(size && blocked) {
            let peak=0,total=0;
            for(const j of mem.shape.below[mem.slots.get(c.id)]) if(mem.live[j]) {
                const b=blocked[j];peak=Math.max(peak,b);total+=1/Math.max(1,b);
            }
            if(opt.critical) depth[i]+=opt.critical*(Math.sqrt(peak)-Math.sqrt(size));
            if(opt.spread) depth[i]+=opt.spread*(total-2);
        }
        if(size && opt.power) depth[i]*=(size/8)**opt.power;
        if(size && opt.center && mem.shape.span[mem.slots.get(c.id)]>60) depth[i]*=opt.center;
        if(size && !c.blind && (opt.flank!=null || opt.middle!=null)) {
            const span=mem.shape.span[mem.slots.get(c.id)];
            if(span<=20) depth[i]*=opt.flank??1;
            else if(span<=60) depth[i]*=opt.middle??1;
        }
        if(size && opt.hidden) {
            const slot=mem.slots.get(c.id);
            for(const j of mem.shape.children[slot]) {
                if(mem.live[j] && !cards[bySlot.get(j)]?.face &&
                    mem.shape.parents[j].every(p=>p===slot || !mem.live[p])) depth[i]+=opt.hidden;
            }
        }
        if(size && opt.stacks && !c.blind && mem.shape.parents[mem.slots.get(c.id)].length===1 &&
            mem.shape.children[mem.slots.get(c.id)].length===1) depth[i]*=opt.stacks;
        depth[i]*=opt.scale??1;
        if(c.uncertainCover){
            // A speculative reveal costs more when the tray is nearly full.
            const penalty=load>=5 ? 6 : load>=4 ? 3 : load>=3 ? 1.05 : .3;
            depth[i]-=c.uncertainCover*penalty;
        }
        if(c.blind) depth[i]*=opt.blind??1;
        if(!size) depth[i]-=opt.loose??0;
        if(c.reserve) depth[i]+=opt.reserve??0;
    });
    const values=reportScores ? Array(cards.length).fill(null) : null;
    const paths=[];
    function route(i) {
        if(i===undefined) return null;
        if(paths[i]!==undefined) return paths[i];
        const c=cards[i];
        if(!c.face) return paths[i]=null;
        const path=[i];
        if(!c.ready) {
            const slot=mem.slots.get(c.id);
            const blockers=c.reserve || mem.partial || mem.paid || slot===undefined ? c.parents.map(p=>byId.get(p)) :
                mem.shape.blockers[slot].filter(p=>mem.live[p]).map(p=>bySlot.get(p));
            if(!blockers.length) return paths[i]=null;
            for(const p of blockers) {
                const prefix=route(p);
                if(!prefix) return paths[i]=null;
                for(const j of prefix) if(!path.includes(j)) path.push(j);
                if(path.length>(opt.steps??room)) return paths[i]=null;
            }
        }
        return paths[i]=path;
    }
    for(let i=0;i<cards.length;i++) if(route(i)) groups[cards[i].face].push(i);
    // Keep the beam choice when any certain triple still fits. Otherwise an
    // emergency item can be used before the fourth or fifth speculative pick.
    const prevent=opt.earlyTool && !items.revive && load>=(opt.earlyLoad??4) && load<5 &&
        (items.move_out ? (opt.earlyTool&1) && 'move_out' :
         items.shuffle && cards.some(c=>!c.reserve) ? (opt.earlyTool&2) && 'shuffle' :
         items.undo && v.undo!==null && !v.lastUndo && (opt.earlyTool&4) && 'undo');
    let deferred=null;
    if(opt.steps) {
        const links=opt.reveal && cards.length<=96 ? hiddenEdges(v,mem,bySlot,paths) : null;
        const odds=opt.outs? supplyOdds(v,stock,opt.draws) : null;
        const chosen=beamSearch(v,paths,depth,values ? {...opt,firstScores:values} : opt,links,odds);
        reportScores?.(values,'beam');
        if(chosen>=0 && prevent) deferred=cards[chosen].id;
        else if(chosen>=0) {
            // A sixth unpaired pick shuts off every ordinary continuation except
            // a direct triple. Check both current and newly accessible matches.
            const stage=items.revive?16:items.move_out?1:items.shuffle?2:items.undo?4:8;
            if(load!==5 || !(opt.guard&stage) || held[cards[chosen].face]===2)
                return cards[chosen].id;
            const face=cards[chosen].face;
            if(paths.some((p,i)=>p && i!==chosen && p.every(j=>j===i || j===chosen) &&
                held[cards[i].face]+Number(cards[i].face===face)===2)) return cards[chosen].id;
        }
    }
    let top=-Infinity, first=-1;
    // Only combinations reachable before the tray fills compete in this
    // branch. Any ready member can be taken first and still complete the set.
    const triples=reportScores ? Array(cards.length).fill(null) : null;
    const ids=[], h=held.slice(), s=free.slice();
    function score(a,b=-1,c=-1) {
        ids.length=0;
        for(const i of [a,b,c]) if(i>=0) for(const j of paths[i]) {
            if(!ids.includes(j)) ids.push(j);
            if(ids.length>room) return;
        }
        h.set(held); s.set(free);
        let pick=-1, rank=-Infinity, work=0,peak=0,left=load;
        for(const j of ids) {
            const t=cards[j], f=t.face;
            left+=h[f]===2?-2:1;
            h[f]=(h[f]+1)%3;
            work+=depth[j];
            peak=Math.max(peak,depth[j]);
            if(!t.ready) continue;
            s[f]--;
            const x=depth[j]+.25*held[f]-(t.id===v.lastUndo?20:0);
            if(x>rank) {rank=x;pick=j;}
        }
        let debt=left;
        for(let k=2;k>=1;k--) for(let f=1;f<18;f++) {
            if(h[f]===k && s[f]>=3-k && debt+3-k<=7) debt-=k;
        }
        const value=peak+(opt.sum??.55)*work/Math.sqrt(ids.length)-
            (opt.debt??1)*debt*debt-(opt.load??.5)*left-(opt.cost??.4)*ids.length;
        if(triples) for(const j of ids) {
            if(cards[j].ready && (triples[j]===null || value>triples[j])) triples[j]=value;
        }
        if(value>top) {top=value;first=pick;}
    }
    for(let k=1;k<18;k++) {
        const ids=groups[k], n=3-held[k];
        if(n>room) continue;
        for(let a=0;a<ids.length;a++) {
            if(n===1) {score(ids[a]); continue;}
            for(let b=a+1;b<ids.length;b++) {
                if(n===2) {score(ids[a],ids[b]); continue;}
                for(let c=b+1;c<ids.length;c++) score(ids[a],ids[b],ids[c]);
            }
        }
    }
    if(first>=0) {
        if(deferred===null) reportScores?.(triples,'triple');
        return deferred??cards[first].id;
    }
    if(prevent) return prevent;
    // With five tiles, no certain triple and no shuffle or revival left,
    // prefer a reveal that might supply the last tile of a pair.
    if(opt.probe && load===5 && stock && !items.revive && !items.shuffle &&
            !(opt.saveProbe && items.undo && v.undo!==null && !v.lastUndo)) {
        const bag=stock.slice();
        for(const k of tray) bag[k]--;
        for(const c of cards) if(c.face) bag[c.face]--;
        let pairs=0, best=0, pick=-1;
        for(let k=1;k<bag.length;k++) if(held[k]===2) pairs+=bag[k];
        for(const i of ready) {
            const c=cards[i],slot=mem.slots.get(c.id);
            if(c.reserve || slot===undefined || c.id===v.lastUndo) continue;
            const draws=mem.shape.children[slot].filter(j=>mem.live[j] && !cards[bySlot.get(j)]?.face &&
                mem.shape.parents[j].every(p=>p===slot || !mem.live[p])).length;
            const value=draws*(pairs+(held[c.face]===1?bag[c.face]:0));
            if(value>best || value===best && value && depth[i]>depth[pick]) {best=value;pick=i;}
        }
        if(pick>=0) return cards[pick].id;
    }
    const shuffle=items.shuffle && cards.some(c=>!c.reserve);
    if(load>=(opt.shuffle??8) && shuffle) return 'shuffle';
    const pair=held.includes(2);
    const early=opt.beforeShuffle;
    const spend=early==='six' && load===6 || early==='five' && load===5 ||
        early==='noPair' && !pair || early==='pair' && pair;
    if(load>=(opt.undo??5) && items.undo && v.undo!==null && !v.lastUndo &&
        (!(opt.saveUndo && shuffle) || spend && !items.revive && !items.move_out)) return 'undo';
    if(load>=(opt.move??5) && items.move_out && (!opt.revive || !items.revive)) return 'move_out';
    const wait=opt.waitShuffle;
    const hold=load===5 && (wait==='always' || wait==='noPair' && !pair || wait==='pair' && pair ||
        wait==='undo' && items.undo);
    if(load>=5 && shuffle && !(items.revive && opt.saveShuffle) && !hold) return 'shuffle';
    if(opt.preview && items.revive && load>=5) {
        const previews=values && Array(cards.length).fill(null);
        const i=previewRevival(v,paths,depth,opt,previews);
        if(i>=0) {
            reportScores?.(previews,'revive');
            return cards[i].id;
        }
    }
    if(opt.extend && items.revive && load>=5) {
        // Approximate freed space for ranking only. The real tray still has
        // seven slots. Replan after every pick and after the actual revival.
        const i=beamSearch(v,paths,depth,{...opt,...opt.extend,extra:3,firstScores:values});
        if(i>=0) {
            reportScores?.(values,'revive');
            return cards[i].id;
        }
    }
    if(load<6 || items.revive) {
        let best=-Infinity;
        if(values) values.fill(null);
        for(const i of ready) {
            const c=cards[i], f=c.face;
            const value=depth[i]+(opt.pair??1.5)*held[f]+.6*(free[f]-1)-(c.id===v.lastUndo?20:0);
            if(values) values[i]=value;
            if(value>best) {first=i;best=value;}
        }
        reportScores?.(values,'fallback');
        if(first>=0) return cards[first].id;
    }
    if(items.move_out && load) return 'move_out';
    if(items.undo && v.undo!==null) return 'undo';
    if(items.shuffle && cards.some(c=>!c.reserve)) return 'shuffle';
    return null;
}

export class SupplyPolicy {
    constructor(shape,options={}) {
        this.memory=new ShapeMemory(shape);
        this.options=options;
        this.stock=shape.stock?.slice();
    }
    decide(view,projected=null,reportScores=null) {
        this.memory.sync(view);
        if(view.tray.length===7) return view.items.revive?'revive':null;
        if(view.active<=(this.options.finishAt??33) && view.active===view.tray.length+view.cards.length && view.cards.every(c=>c.face))
            return finish(view,'balanced',reportScores).action;
        let opt=this.options;
        if(opt.early && view.active>opt.at) opt={...opt,...opt.early};
        if(opt.late && view.active<=opt.at) opt={...opt,...opt.late};
        if(opt.tail && view.active<=opt.cut) opt={...opt,...opt.tail};
        if(opt.end && view.active<=opt.from) opt={...opt,...opt.end};
        if(opt.continuation && view.active<=opt.continuation.at)
            opt={...opt,...opt.continuation.scoring};
        // Adapt only to resources visible before this pick.
        const budget=view.items.revive ? opt.funded : opt.spent;
        if(budget) opt={...opt,...budget};
        if(opt.stored && !view.items.revive && view.items.move_out) {
            const held=view.cards.filter(c=>c.reserve).length;
            if(held>=(opt.minStored??1)) opt={...opt,...opt.stored};
        }
        if(opt.dry && !view.items.revive && !view.items.move_out && !view.items.shuffle)
            opt={...opt,...opt.dry};
        const action=choose(view,projected??this.memory,opt,this.stock,reportScores);
        if(opt.escape) return escapePick(view,this.memory,this.stock,action,opt);
        return action;
    }
    record(view,action) {
        if(this.stock && typeof action==='number') {
            const f=view.cards.find(c=>c.id===action).face;
            if(view.tray.filter(k=>k===f).length===2) this.stock[f]-=3;
        }
        this.memory.record(view,action);
    }
}
