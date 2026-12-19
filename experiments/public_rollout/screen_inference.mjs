// Observation-only reconstruction. Use screen-coordinate occurrence keys.
// No imports from the simulator, no fixed positions, card counts or faces.
import {compileScreenGraph} from './screen_memory.mjs';
const stride=512, site=id=>Math.floor(id/stride), x=p=>p%stride, y=p=>Math.floor(p/stride);
const overlap=(p,q)=>Math.max(Math.abs(x(p)-x(q)),Math.abs(y(p)-y(q)))<8;
const med=a=>a.slice().sort((a,b)=>a-b)[Math.floor(a.length/2)];

// The last stable view gives negative evidence. Do not infer more layers
// at a coordinate where picking exposed empty space. An observed layer in
// another attempt always takes precedence over a prior empty-space bound.
export function learnEnds(round,view,limits) {
    const exposed=view.cards.filter(c=>!c.reserve).map(c=>round.site(c));
    for(const [p,n] of round.counts){
        if(!n || exposed.includes(p))continue;
        if(!exposed.some(q=>overlap(p,q)))limits.set(p,n);
    }
}

function compile(edges) {
    const nodes=Array.from(edges,([id,ps])=>[id,...ps]);
    return compileScreenGraph({nodes});
}

function copyEdges(src){
    return new Map([...src].map(([a,ps])=>[a,new Set(ps)]));
}

function reflections(view,round) {
    const top=view.cards.filter(c=>!c.parents.length && !c.reserve && !c.blind);
    const sites=new Set(top.map(c=>round.site(c)));
    const flips=[];
    for(const axis of [x,y]){
        const d=[...sites].map(axis),center=Math.max(...d)+Math.min(...d);
        const flip=p=>p+(center-2*axis(p))*(axis===x?1:stride);
        if(sites.size>2 && [...sites].every(p=>sites.has(flip(p))))flips.push(flip);
    }
    return flips;
}

function project(view,round,limits) {
    const {nodes,corners=[]}=round.prior;
    const confirmed=new Set(nodes.map(n=>n[0]));
    const build=new Map([...nodes,...corners].map(([id,...parents])=>[id,new Set(parents)]));
    // An already selectable occurrence overlapping an occurrence seen
    // exclusively as a covered corner must precede it in the stack.
    for(const [id] of corners)for(const other of confirmed){
        if(overlap(site(id),site(other)))build.get(id).add(other);
    }
    let edges=build;
    let graph=compile(edges);
    for(const flip of reflections(view,round)){
        const mirror=id=>flip(site(id))*stride+id%stride;
        const trial=copyEdges(edges);
        const allowed=id=>edges.has(id)||id%stride<(limits.get(site(id))??stride);
        let conflict=false;
        for(const [id,ps] of edges){
            const m=mirror(id);
            if(!allowed(m))continue;
            if(!trial.has(m))trial.set(m,new Set());
            for(const p of ps){
                const u=mirror(p);
                if(!allowed(u))continue;
                if(confirmed.has(m) && !edges.get(m).has(u)){conflict=true;break;}
                trial.get(m).add(u);
            }
            if(conflict)break;
        }
        if(conflict)continue;
        try{
            const next=compile(trial);
            graph=next;
            edges=trial;
        }catch(e){if(e.message!=='inconsistent screen history')throw e;}
    }
    return {graph,edges};
}

function periodic(graph) {
    const ids=[...graph.ix.keys()],depth=[],columns=new Map();
    for(let j=graph.order.length-1;j>=0;j--){
        const i=graph.order[j],p=site(ids[i]);
        depth[i]=1+Math.max(0,...graph.parents[i].map(k=>depth[k]));
        if(!columns.has(p))columns.set(p,[]);
        columns.get(p)[ids[i]%stride]=depth[i];
    }
    const series=[];
    for(const [p,a] of columns){
        if(a.length<3 || a.includes(undefined))continue;
        if(a.at(-1)-a.at(-2)!==2 && (a.length<4 || a.at(-2)-a.at(-3)!==2))continue;
        const start=med(a.slice(-3).map((v,i)=>v-2*(a.length-3+i)));
        series.push({p,start,n:a.length});
    }
    const parts=[];
    const todo=new Set(series);
    for(const root of series)if(todo.delete(root)){
        const part=[root];
        for(const a of part)for(const b of todo){
            if(overlap(a.p,b.p) && Math.abs(a.start-b.start)%2){
                part.push(b);
                todo.delete(b);
            }
        }
        if(part.length>1)parts.push(part);
    }
    return parts;
}

function fill(edges,part,end,limits) {
    const additions=[];
    for(const {p,start,n} of part){
        for(let k=n;k<Math.min(n+8,limits.get(p)??stride) && start+2*k<=end;k++)
            additions.push({p,level:start+2*k,id:p*stride+k});
    }
    for(const {id,p} of additions.sort((a,b)=>a.level-b.level)){
        const ps=new Set();
        for(const z of edges.keys())if(overlap(p,site(z)))ps.add(z);
        edges.set(id,ps);
    }
}

export function inferLayout(view,round,limits) {
    const {graph,edges}=project(view,round,limits);
    const parts=periodic(graph),series=parts.flat();
    if(!series.length)return graph;
    const max=Math.max(...series.map(a=>a.n));
    const finished=series.filter(a=>limits.get(a.p)===a.n);
    const common=max+(!finished.length ? 1 : 0);
    for(const part of parts){
        // Adjacent alternating columns may have a different number of
        // isolated tiles above them. Infer a shared bottom in depth units.
        const bottom=med(part.map(a=>a.start+2*(common-1)));
        fill(edges,part,bottom,limits);
    }
    return compile(edges);
}

// A discrepancy during play is evidence against a previous prediction.
// Update ranking only. Do not put any guessed position into the log.
export function amend(first,history,view,limits,progress) {
    const r=history.round;
    if(!r.prior || !r.picks.length || progress.step===r.picks.length)return;
    const unknown=view.cards.some(c=>!c.reserve && !r.graph.ix.has(r.id(c)));
    if(!unknown || r.picks.length-(progress.step??-15)<6)return;
    const nodes=r.snapshot(view).nodes;
    const ids=new Set(nodes.map(n=>n[0]));
    const corners=[];
    for(const [id,ps] of history.corners)if(!ids.has(id))
        corners.push([id,...[...ps].filter(p=>ids.has(p)||history.corners.has(p))]);
    const projected=Object.create(r);
    projected.prior={nodes,corners};
    const bounds=new Map(limits);
    learnEnds(r,view,bounds);
    const graph=inferLayout(first,projected,bounds);
    for(const p of r.picks)graph.removed[graph.ix.get(p)]=1;
    r.graph=graph;
    progress.step=r.picks.length;
}
