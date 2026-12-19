// This module only receives observations and confirmed board picks. It never
// gets a deal, a map identifier, a layer number, or a simulator card handle.
const STRIDE = 512, REPEATS = 512;
const siteOf = id => Math.floor(id / REPEATS);
const horizontal = site => site % STRIDE;
const vertical = site => Math.floor(site / STRIDE);
const onBoard = c => !c.reserve && !c.parents.length;
function overlaps(a,b) {
    return Math.abs(horizontal(a)-horizontal(b)) < 8 &&
           Math.abs(vertical(a)-vertical(b)) < 8;
}

// Calibrate the half-tile lattice from bright cards. Blind stacks may move
// by an eighth of a tile on each pick. Corners never define the fingerprint.
function calibration(cards, pitch) {
    const ready = cards.filter(onBoard);
    const normal = ready.filter(c=>!c.blind);
    if (!Number.isFinite(pitch) || pitch <= 0 || normal.length < 2) return null;
    const unit = pitch / 8;
    function origin(key) {
        const edge = Math.min(...normal.map(c=>c[key]));
        const offsets = normal.map(c=>c[key]-4*unit*Math.round((c[key]-edge)/(4*unit)));
        return offsets.sort((x,y)=>x-y)[Math.floor(offsets.length/2)];
    }
    const left=origin('x'), top=origin('y');
    const site = c => {
        const step = c.blind ? 1 : 4;
        const x = 128 + step * Math.round((c.x-left)/(step*unit));
        const y = 128 + step * Math.round((c.y-top)/(step*unit));
        if (!Number.isInteger(x) || !Number.isInteger(y) || x<0 || x>=STRIDE || y<0 || y>=STRIDE)
            throw Error('invalid screen position');
        return y*STRIDE+x;
    };
    const keys = ready.map(c=>site(c)*2+Number(!!c.blind)).sort((a,b)=>a-b);
    if (new Set(keys).size!==keys.length) return null;
    const sites = new Set(normal.map(site));
    const mirrors = [];
    for (const axis of [horizontal,vertical]) {
        const values=Array.from(sites,axis);
        const center=Math.max(...values)+Math.min(...values);
        const flip=p=>p+(center-2*axis(p))*(axis===horizontal?1:STRIDE);
        if (Array.from(sites).every(p=>sites.has(flip(p)))) mirrors.push(flip);
    }
    return {site, signature:keys.join('.'), mirrors};
}

// In a legal picking sequence every previously picked overlapping card was
// above this one. Distinguish recurring coordinates by their occurrence index.
// A still-visible top at the end is evidence too, even if it was never picked.
function merge(old, picked, tops) {
    const edges = new Map((old?.nodes ?? []).map(([id,...above])=>[id,new Set(above)]));
    const seen = [];
    function add(id) {
        if (!edges.has(id)) edges.set(id,new Set());
        const parents=edges.get(id);
        for (const p of seen) if (overlaps(siteOf(p),siteOf(id))) parents.add(p);
    }
    for (const id of picked) { add(id); seen.push(id); }
    for (const id of tops) add(id);
    return {rounds:(old?.rounds ?? 0)+1, nodes:Array.from(edges,([id,list])=>[id,...list])};
}

// Reduce transitive edges before sharing a lower card's contribution between
// the upper cards. Refuse contradictory evidence instead of scoring a cycle.
export {compile as compileScreenGraph};
function compile(model) {
    const nodes=model.nodes, n=nodes.length;
    const ix=new Map(nodes.map(([id],j)=>[id,j]));
    if (ix.size!==n || n>2048) throw Error('invalid screen history');
    const above=nodes.map(row=>row.slice(1).map(p=>ix.get(p)));
    if (above.some(ps=>ps.includes(undefined))) throw Error('missing screen predecessor');
    const state=new Uint8Array(n), order=[], parents=Array(n), ancestors=Array(n);
    const work=new Uint16Array(n);
    function visit(i) {
        if (state[i]===2) return;
        if (state[i]!==0) throw Error('inconsistent screen history');
        state[i]=1;
        const inherited=new Set();
        for (const p of above[i]) {
            visit(p);
            for (const j of ancestors[p]) inherited.add(j);
        }
        parents[i]=above[i].filter(p=>!inherited.has(p));
        for (const p of above[i]) inherited.add(p);
        for (const p of inherited) work[p]++;
        ancestors[i]=inherited;
        state[i]=2;
        order.push(i);
    }
    for (let j=0;j<n;j++) visit(j);
    return {ix,parents,above,order:order.reverse(),work,removed:new Uint8Array(n),
            mass:new Float32Array(n),height:new Uint16Array(n),reveals:new Uint16Array(n)};
}

// Projections affect scoring only. Never persist them, emit predicted cards,
// or use them for legal moves. A reflected column needs opening symmetry.
// Repeated alternating overlaps A-B-A-B-A supply a short estimate of further
// depth, even when previous games stopped part way down a stack.
function estimate(prior, mirrors) {
    let rows=prior.nodes;
    let graph=compile(prior);
    if (prior.complete) return graph;
    function tryEdges(edges) {
        const next=Array.from(edges,([id,ps])=>[id,...ps]);
        try {
            graph=compile({nodes:next});
            rows=next;
        } catch (error) {
            if (error.message!=='inconsistent screen history') throw error;
        }
    }
    // A corner tells us there is a tile here and which visible cards cover
    // it. Its full set of blockers is still unknown. Use it for scoring only,
    // separate from the confirmed reveals checked on the next playthrough.
    if (prior.corners?.length) {
        const edges=new Map([...rows,...prior.corners].map(([id,...ps])=>[id,new Set(ps)]));
        tryEdges(edges);
    }
    const known=graph.ix, limits=new Map(prior.limits);
    // Negative evidence is a cap on guesses only. A confirmed occurrence
    // always wins over an older observation of an apparently empty area.
    const allowed=id=>known.has(id) || (id%REPEATS)<(limits.get(siteOf(id))??REPEATS);
    for (const mirror of mirrors) {
        const flip=id=>mirror(siteOf(id))*REPEATS+(id%REPEATS);
        const edges=new Map(rows.map(([id,...ps])=>[id,new Set(ps)]));
        for (const [id,...ps] of rows) {
            const other=flip(id);
            if (!allowed(other)) continue;
            if (!edges.has(other)) edges.set(other,new Set());
            for (const p of ps) if (allowed(flip(p))) edges.get(other).add(flip(p));
        }
        tryEdges(edges);
    }
    const edges=new Map(rows.map(([id,...ps])=>[id,new Set(ps)]));
    function link(a,b) {
        if (!edges.has(b)) edges.set(b,new Set());
        edges.get(b).add(a);
    }
    for (let i=0;i<rows.length;i++) {
        const a=rows[i][0];
        if (a%REPEATS<2) continue;
        for (const p of graph.parents[i]) {
            const b=rows[p][0];
            if (b%REPEATS<1 || !graph.parents[p].some(q=>rows[q][0]===a-1)) continue;
            const previous=graph.ix.get(a-1), middle=graph.ix.get(b-1);
            if (middle===undefined || !graph.parents[previous].includes(middle) ||
                !graph.parents[middle].some(q=>rows[q][0]===a-2)) continue;
            if (graph.ix.has(a+1) && graph.ix.has(b+1)) continue;
            for (let step=1;step<=3;step++) {
                if (!allowed(a+step) || !allowed(b+step)) break;
                link(a+step-1,b+step);
                link(b+step,a+step);
            }
        }
    }
    tryEdges(edges);
    return graph;
}

export class ScreenRound {
    constructor(opening,pitch,history) {
        const grid = opening.tray.length || opening.cards.some(c=>c.reserve)
            ? null : calibration(opening.cards,pitch);
        this.signature=grid?.signature;
        this.site=grid?.site;
        this.prior=this.signature ? history.get(this.signature) : null;
        this.graph=this.prior ? estimate(this.prior,grid.mirrors) : null;
        this.counts=new Map();
        this.picks=[];
    }
    id(c) {
        const site=this.site(c);
        return site*REPEATS+(this.counts.get(site) ?? 0);
    }
    confirm(c) {
        if (!this.site || !onBoard(c)) return;
        const id=this.id(c);
        if (id%REPEATS===REPEATS-1) throw Error('too many picks at the same position');
        this.counts.set(siteOf(id),id%REPEATS+1);
        this.picks.push(id);
        if (this.graph) {
            const index=this.graph.ix.get(id);
            if (index!==undefined) this.graph.removed[index]=1;
        }
    }
    undo(c) {
        if (!this.site || !onBoard(c)) return;
        const id=this.picks.pop();
        if (id===undefined || siteOf(id)!==this.site(c)) throw Error('unexpected undo');
        this.counts.set(siteOf(id),id%REPEATS);
        const index=this.graph?.ix.get(id);
        if (index!==undefined) this.graph.removed[index]=0;
    }
    snapshot(view, evidence=null) {
        if (!this.signature || !this.picks.length) return null;
        const tops=view ? view.cards.filter(onBoard).map(c=>this.id(c)) : [];
        // Successful play supplies a complete pick order, which supersedes
        // tentative corners from failed attempts. No symbol is tied to a site.
        const complete=evidence?.won && evidence.totals.reduce((a,b)=>a+b,0)===this.picks.length;
        const model=merge(complete?null:this.prior,this.picks,tops);
        compile(model);
        if (!evidence) return model;
        model.rounds=(this.prior?.rounds??0)+1;
        if (complete) {
            model.complete=true;
            model.totals=evidence.totals.slice();
            return model;
        }
        if (this.prior?.complete && !evidence.conflict && model.nodes.length===this.prior.nodes.length) {
            return {...this.prior,rounds:model.rounds};
        }
        const limits=new Map(this.prior?.limits);
        if (view) {
            const visible=view.cards.filter(c=>!c.reserve);
            const exposed=visible.map(c=>this.id(c));
            const edges=new Map(model.nodes.map(([id,...ps])=>[id,new Set(ps)]));
            for (const c of visible) {
                if (!c.parents.length) continue;
                const id=this.id(c);
                if (!evidence.confirmed.has(id)) continue;
                const ps=edges.get(id)??new Set();
                for (const p of this.picks) if (overlaps(siteOf(p),siteOf(id))) ps.add(p);
                for (const p of tops) if (overlaps(siteOf(p),siteOf(id))) ps.add(p);
                edges.set(id,ps);
            }
            const extra={nodes:Array.from(edges,([id,ps])=>[id,...ps])};
            try {
                compile(extra);
                model.nodes=extra.nodes;
            } catch (err) {
                if (err.message!=='inconsistent screen history') throw err;
            }
            for (const [site,n] of this.counts)
                if (!exposed.some(id=>overlaps(site,siteOf(id)))) limits.set(site,n);
        }
        if (limits.size) model.limits=[...limits];
        return model;
    }
    score(cards,depths) {
        if (!this.graph) return;
        const {ix,order,parents,work,mass,height,reveals,removed}=this.graph;
        mass.fill(1); height.fill(1); reveals.fill(0);
        for (const i of order) if (!removed[i]) {
            let cnt=0;
            for (const p of parents[i]) if (!removed[p]) cnt++;
            for (const p of parents[i]) if (!removed[p]) {
                mass[p]+=mass[i]/cnt;
                height[p]=Math.max(height[p],height[i]+1);
                if (cnt===1) reveals[p]++;
            }
        }
        for (let j=0;j<cards.length;j++) {
            const c=cards[j];
            if (c.reserve) continue;
            const i=ix.get(this.id(c));
            if (i===undefined || !work[i]) continue;
            const value=Math.sqrt(mass[i]-1)+.2*(height[i]-1)+.9*reveals[i]+2*Math.sqrt(work[i]);
            depths[j]=value*1.18*(c.blind ? 1.5 : 1);
        }
    }
}
