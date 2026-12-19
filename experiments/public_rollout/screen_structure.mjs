// Only screenshot observations arrive here. A projection can change the
// search weights, never the set of clickable cards or the saved blockers.
import {compileScreenGraph} from './screen_memory.mjs';
import {inferLayout,learnEnds} from './screen_inference.mjs';
import {prepareShape,ShapeMemory} from './gold_open_play.mjs';
import {prepareWork} from './supply_policy.mjs';
import {liveLayers} from './gold_live_layers.mjs';

const stride=512, site=id=>Math.floor(id/stride);
const overlap=(a,b)=>Math.max(Math.abs(a%stride-b%stride),Math.abs(site(a)-site(b)))<8;
const models=new WeakMap();
function model(graph,blind){
    if(models.has(graph))return models.get(graph);
    const ids=[...graph.ix.keys()],order=graph.order.slice().reverse();
    const slots=new Map(order.map((k,i)=>[ids[k]+1,i]));
    const sequence=order.map(k=>[ids[k]+1,0,blind.has(site(ids[k]))?2:1]);
    const blockers=order.map(k=>graph.above[k].map(j=>slots.get(ids[j]+1)).sort((a,b)=>a-b));
    const shape=prepareWork(prepareShape({sequence,blockers}));
    const result={shape,slots,order};
    models.set(graph,result);
    return result;
}

export function initialShape(round){
    const g=round.graph;
    if(g && !round.prior?.complete)return model(g,new Set()).shape;
    return null;
}

// Each observed post-bonus run is a subsequence of the original board.
// Missing middle cards make the absolute occurrence uncertain. Only extend
// an unobserved tail. Never rewrite confirmed parents with a guessed order.
function extend(nodes,paths,limits){
    const used=new Set(nodes.map(n=>n[0]));
    const extra=[];
    for(const path of paths){
        const counts=new Map(),above=[];
        for(const p of path){
            const n=counts.get(p)??0,id=p*stride+n;
            counts.set(p,n+1);
            if(n>=(limits.get(p)??stride))continue;
            if(!used.has(id) && used.size<2048){
                extra.push([id,...above.filter(k=>overlap(site(k),p))]);
                used.add(id);
            }
            above.push(id);
        }
    }
    return extra;
}

function forecast(session,view,force=false){
    const {round:r,world:w,goldMap:gold}=session, h=w?.history;
    if(!r.site || !h?.file || r.slots)return r.graph;
    const old=session.projection, n=r.picks.length;
    if(!force && old && old.prior===r.prior && n>=old.at && n-old.at<10)return old.graph;
    try{
        const nodes=n?r.snapshot(view).nodes:r.prior?.nodes??view.cards
            .filter(c=>!c.reserve && !c.parents.length).map(c=>[r.id(c)]);
        const ids=new Set(nodes.map(a=>a[0])), corners=new Map();
        for(const [id,ps] of h.corners)if(!ids.has(id))corners.set(id,new Set(ps));
        for(const c of view.cards)if(!c.reserve && c.parents.length && !ids.has(r.id(c))){
            const ps=corners.get(r.id(c))??new Set();
            for(const i of c.parents)ps.add(r.id(view.cards[i]));
            corners.set(r.id(c),ps);
        }
        const bounds=new Map(w.limits);
        if(n)learnEnds(r,view,bounds);
        const paths=(h.original?.world?.runs??[]).slice();
        const blind=new Set(w.first.cards.filter(c=>c.blind).map(r.site));
        for(const row of gold?.stacks.archive??[]){
            const p=r.site({...row,blind:true});
            const path=row.path.map(([dx,dy])=>p+dx+stride*dy);
            for(const key of path)blind.add(key);
            paths.unshift(path);
        }
        const dark=Array.from(corners,([id,ps])=>[id,...[...ps].filter(p=>ids.has(p)||corners.has(p))]);

        const temp=Object.create(r);
        temp.prior={nodes,corners:dark};
        let graph;
        try{graph=inferLayout(w.first,temp,bounds);}
        catch(err){
            if(!/screen history|screen predecessor/.test(err.message))throw err;
            graph=compileScreenGraph({nodes});
        }
        if(paths.length){
            const rows=[...graph.ix.keys()];
            const base=rows.map((id,i)=>[id,...graph.above[i].map(j=>rows[j])]);
            const additions=extend(base,paths,bounds);
            if(additions.length)graph=compileScreenGraph({nodes:[...base,...additions]});
        }
        if(old && old.prior===r.prior && graph.ix.size<old.graph.ix.size){
            const prev=old.graph;
            const keys=[...prev.ix.keys()];
            const retained=keys.flatMap((id,i)=>graph.ix.has(id) ||
                id%stride>=(bounds.get(site(id))??stride) ? [] :
                [[id,...prev.above[i].map(j=>keys[j])]]);
            const rows=[...graph.ix.keys()];
            const extras=new Set(retained.map(a=>a[0]));
            const base=rows.map((id,i)=>[id,...graph.above[i].map(j=>rows[j])]);
            if(retained.length && base.length+retained.length<=2048)
                graph=compileScreenGraph({nodes:[...base,...retained.map(([id,...ps])=>
                    [id,...ps.filter(k=>graph.ix.has(k)||extras.has(k))])]});
        }
        model(graph,blind);
        session.projection={prior:r.prior,at:n,graph};
        return graph;
    }catch(err){
        if(!/screen history|screen predecessor|screen position/.test(err.message))throw err;
        return r.graph;
    }
}

const confirmed=new WeakMap();
// A remembered dependency may rule out an apparent shortcut. Never use
// a guessed mirror or an estimated extra layer to certify a route.
function joinEdges(r,v){
    if(!r.prior?.nodes || r.slots)return;
    if(!confirmed.has(r.prior))confirmed.set(r.prior,new Map(r.prior.nodes.map(([id,...ps])=>[id+1,ps])));
    const rows=confirmed.get(r.prior);
    const seen=new Set();
    for(const c of v.cards){
        if(!c.reserve && !c.ready && rows.has(c.id)){
            const ps=new Set(c.parents);
            for(const p of rows.get(c.id)){
                if((r.counts.get(site(p))??0)>p%stride)continue;
                if(!seen.has(p+1)){c.face=0;break;}
                ps.add(p+1);
            }
            c.parents=[...ps];
        }
        seen.add(c.id);
    }
}

export function applyStructure(s,view,obs){
    const {v}=obs,m=s.base.memory,r=s.round;
    if(s.complete)return;
    m.partial=true;
    m.scoredWork=false;
    if(s.remaining)return s.remaining.observe(s,view,obs);
    if(!r.site)return;
    const g=s.activeGold || !r.graph ? forecast(s,view) : r.graph;
    if(!g){
        if(m.slots.size){
            m.shape=prepareWork(prepareShape({sequence:[],blockers:[]}));
            m.slots=new Map();
            m.live=new Uint8Array();
            m.lastBoardPick.clear();
        }
        s.projection=null;
        return;
    }
    const {shape,slots,order}=model(g,new Set());
    m.shape=shape;
    m.slots=slots;
    m.live=new Uint8Array(order.length).fill(1);
    for(const id of r.picks){
        const i=slots.get(id+1);
        if(i!==undefined)m.live[i]=0;
    }
    // The ordinary path already incorporates graph work via round.score.
    // Avoid counting it again or perturbing the opening/colour estimates.
    m.scoredWork=!s.activeGold;
    joinEdges(r,v);
    if(!s.activeGold)return;
    const original=m.pressure;
    const values=original.call(m,v);
    const depth=ShapeMemory.prototype.pressure.call(m,v);
    // The older surface score includes a work term. Leave that term to
    // SupplyPolicy once the planner knows the position's descendants.
    m.pressure=(current=v)=>current.cards.map((c,i)=>{
        const slot=slots.get(c.id);
        if(slot===undefined)return values[i]??0;
        const work=shape.work[slot];
        const d=work?depth[i]:Math.min(values[i]??0,4);
        if(!r.prior && !c.blind)return d+Math.min(12,Math.max(0,(values[i]??0)-2*Math.sqrt(work)))*.85;
        return c.blind ? d : .65*d+.35*((values[i]??0)-2*Math.sqrt(work));
    });
    v.active=Math.max(v.cards.length+v.tray.length+1,Math.max(240,shape.sequence.length)-s.cleared);
}


// A reward can make holes anywhere, including the middle of a stack.
// Keep the original order and an upper bound on the remaining occurrences.
// Resolve the earliest compatible occurrence again for each new screenshot.
export class Remaining {
    constructor(s,view,timer){
        const r=s.round,m=s.base.memory;
        this.history=s.world?.history;
        const grid=r.site;
        const [ox,oy]=r.slots?.[0]??[0,0];
        this.locate=grid??(c=>Math.round((c.x-ox)*8/s.pitch)+1024*Math.round((c.y-oy)*8/s.pitch));
        this.path=grid ? [...r.picks.map(site),grid(timer)] : null;
        this.buckets=new Map();
        const graph=!s.complete && forecast(s,view,true);
        const source=graph?model(graph,new Set()):m;
        this.shape=source.shape;
        this.live=new Uint8Array(this.shape.sequence.length).fill(1);
        for(const [id,k] of source.slots){
            const p=r.slots?.[id-1];
            const key=p?this.locate({x:p[0],y:p[1],blind:p[2]}):site(id-1);
            if(!this.buckets.has(key))this.buckets.set(key,[]);
            this.buckets.get(key).push(k);
            if(!graph && !m.live[k])this.live[k]=0;
        }
        for(const id of r.picks??[]){
            const k=source.slots.get(id+1);
            if(k!==undefined)this.live[k]=0;
        }
        const picked=source.slots.get(s.token(timer));
        if(picked!==undefined)this.live[picked]=0;
        this.before=view.cards.filter(c=>c!==timer && !c.reserve && !c.parents.length)
            .map(c=>[this.locate(c),source.slots.get(s.token(c))]);
        this.changed=true;
        this.total=s.complete?this.shape.sequence.length:Math.max(this.shape.sequence.length,s.observation.v.active+s.cleared);
    }
    observe(s,view,{v,index}){
        const m=s.base.memory, slots=new Map(), positions=new Map();
        const {shape,live}=this;
        // Project only visible, matched sites. An absent dark patch proves
        // nothing. A bright top rules out surviving blockers above it.
        const visible=[], tops=new Set();
        for(const [i,c] of v.cards.entries()){
            if(c.reserve || index[i]<0)continue;
            const p=this.locate(view.cards[index[i]]);
            const domain=this.buckets.get(p);
            if(c.ready)tops.add(p);
            if(domain)visible.push({c,domain:domain.filter(j=>live[j])});
        }
        if(this.before){
            for(const [p,i] of this.before)if(i!==undefined && !tops.has(p))live[i]=0;
            this.before=null;
        }
        // Narrow both ends of each observed edge. An unmatched position
        // stays local and must not invalidate assignments on other piles.
        const choices=new Map(visible.map(({c,domain})=>[c.id,domain.filter(i=>live[i])]));
        let changed=true;
        while(changed){
            changed=false;
            for(const {c} of visible)for(const p of c.parents){
                const high=choices.get(p),low=choices.get(c.id);
                if(!high?.length || !low?.length)continue;
                const keepHigh=high.filter(k=>low.some(i=>shape.blockers[i].includes(k)));
                if(!keepHigh.length)continue;
                const keepLow=low.filter(i=>keepHigh.some(k=>shape.blockers[i].includes(k)));
                if(keepHigh.length<high.length || keepLow.length<low.length){
                    choices.set(p,keepHigh);choices.set(c.id,keepLow);changed=true;
                }
            }
        }
        for(const {c,domain} of visible){
            const k=choices.get(c.id).find(i=>live[i]);
            if(k===undefined)continue;
            for(const i of domain)if(i<k)live[i]=0;
            if(c.ready){
                for(const p of shape.blockers[k])if(!slots.has(p))live[p]=0;
            }
            positions.set(c.id,k);
            slots.set(k,c.id);
        }
        m.shape=shape;
        m.slots=positions;
        m.live=live.slice();
        const local=m.pressure(v),depth=liveLayers(shape,live);
        m.pressure=(current=v)=>current.cards.map((c,i)=>{
            const j=positions.get(c.id);
            return j===undefined?local[i]??0:Math.max(depth[j],Math.min(3,local[i]??0));
        });
        v.active=Math.max(v.cards.length+v.tray.length+1,this.total-s.cleared);
    }
    confirm(m,{a,card}){
        if(a==='undo' && this.previous){
            this.live=this.previous;
            this.previous=null;
            this.path?.pop();
            this.changed=true;
        }else if(card && !card.reserve){
            this.previous=this.live.slice();
            const i=m.slots.get(a);
            if(i!==undefined)this.live[i]=0;
            this.path?.push(this.locate(card));
            this.changed=true;
        }else this.previous=null;
    }
    save(){
        const h=this.history, data=h?.latest??h?.original;
        if(!this.changed || !this.path || !data?.nodes || !h.file || this.path.length>2048)return;
        const old=h.original?.world?.runs??[];
        const runs=[this.path.slice(),...old].slice(0,3);
        try{
            h.save({...data,world:{...data.world,runs}});
            this.changed=false;
        }catch{
            return '领奖后的牌位暂未保存，继续本局评分';
        }
    }
}

