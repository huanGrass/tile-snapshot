// The planner receives only screen observations, remembered faces and item counts.
function position(view) {
    const cards=view.cards, byId=new Map(cards.map((c,i)=>[c.id,i]));
    const parents=cards.map(c=>c.parents.map(p=>byId.get(p)));
    const held=new Uint8Array(18), supply=new Uint8Array(18);
    for(const k of view.tray) held[k]++;
    const ready=[];
    cards.forEach((c,i)=>{if(c.ready) {ready.push(i);supply[c.face]++;}});
    const pressure=cards.map(c=>c.reserve?-1:c.blind?-.8:0);
    parents.forEach(ps=>ps.forEach(p=>{pressure[p]+=1/Math.max(1,ps.length);}));
    function score(i) {
        const c=cards[i],f=c.face;
        return 2.4*Math.min(5,pressure[i]) + 1.2*held[f] + .5*Math.min(2,supply[f]-1)
               - (c.id===view.lastUndo?12:0);
    }
    const best=indices=>indices.reduce((a,b)=>a==null || score(b)>score(a)?b:a,null);
    return {cards,parents,held,supply,ready,pressure,score,best};
}

function triplePlan(g,load,reportScores) {
    const {cards,parents,held,score}=g;
    const byFirst=reportScores ? Array(cards.length).fill(null) : null;
    const room=7-load,paths=[],groups=Array.from({length:18},()=>[]);
    function path(i) {
        if(paths[i]!==undefined) return paths[i];
        const c=cards[i];
        if(!c.face || (!c.ready && !parents[i].length)) return paths[i]=null;
        const set=new Set();
        for(const p of parents[i]) {
            const prefix=path(p);
            if(!prefix) return paths[i]=null;
            for(const j of prefix) set.add(j);
        }
        set.add(i);
        return paths[i]=set.size<=room?[...set]:null;
    }
    cards.forEach((c,i)=>{if(path(i)) groups[c.face].push(i);});
    let picked=null,top=-Infinity;
    function consider(targets,f) {
        const set=new Set();
        for(const i of targets) for(const j of paths[i]) set.add(j);
        if(set.size>room) return;
        let best=null,progress=0;
        for(const j of set) {
            progress+=Math.min(4,g.pressure[j]);
            if(cards[j].ready && (best==null || score(j)>score(best))) best=j;
        }
        if(best==null) return;
        const extraneous=set.size-targets.length;
        const base=2.3*held[f]-1.9*extraneous+1.9*progress/Math.sqrt(set.size);
        const value=base+.12*score(best);
        if(byFirst) for(const j of set) if(cards[j].ready) {
            const candidate=base+.12*score(j);
            if(byFirst[j]===null || candidate>byFirst[j]) byFirst[j]=candidate;
        }
        if(value>top) {top=value;picked=best;}
    }
    for(let f=1;f<groups.length;f++) {
        const need=3-held[f],ids=groups[f];
        if(need>room) continue;
        for(let a=0;a<ids.length;a++) {
            if(need===1) {consider([ids[a]],f);continue;}
            for(let b=a+1;b<ids.length;b++) {
                if(need===2) {consider([ids[a],ids[b]],f);continue;}
                for(let c=b+1;c<ids.length;c++) consider([ids[a],ids[b],ids[c]],f);
            }
        }
    }
    if(picked!==null) reportScores?.(byFirst,'triple');
    return picked;
}

function publicFinish(view,g,reportScores) {
    if(view.active>33 || view.active!==view.tray.length+g.cards.length || g.cards.some(c=>!c.face)) return null;
    const bits=g.cards.map((_,i)=>1n<<BigInt(i));
    const masks=g.parents.map(ps=>ps.reduce((m,p)=>m|bits[p],0n));
    const held=g.held.slice(),seen=new Set();
    const byFirst=reportScores ? Array(bits.length).fill(null) : null;
    let limit=3500, first=null;
    function walk(remaining,load,depth) {
        if(!remaining) return load===0;
        if(--limit<=0 || seen.has(remaining)) return false;
        seen.add(remaining);
        const legal=[];
        for(let i=0;i<bits.length;i++) if((remaining&bits[i]) && !(masks[i]&remaining) &&
            (depth || g.cards[i].ready) && (load<6 || held[g.cards[i].face]===2)) legal.push(i);
        legal.sort((a,b)=>held[g.cards[b].face]-held[g.cards[a].face]||g.pressure[b]-g.pressure[a]);
        for(const i of legal) {
            const f=g.cards[i].face,old=held[f];
            held[f]=(old+1)%3;
            const ok=walk(remaining^bits[i],load+(old===2?-2:1),depth+1);
            held[f]=old;
            if(!depth && byFirst) {
                // The solver orders by a clear witness, held copies, then
                // pressure. Encode that order without changing its first pick.
                // Pressure is >= -1, so its contribution stays in [0,1).
                byFirst[i]=(ok ? 3 : 0)+old+(g.pressure[i]+1)/(g.pressure[i]+2);
                if(ok && first===null) first=i;
                // Further searches only describe alternatives. Never let them
                // spend the original budget or alter a previously chosen move.
                if(first!==null) {
                    seen.clear();
                    limit=3500;
                    continue;
                }
            }
            if(ok) {if(!depth) first=i;return true;}
            if(limit<=0) break;
        }
        return false;
    }
    walk((1n<<BigInt(bits.length))-1n,view.tray.length,0);
    if(first!==null) reportScores?.(byFirst,'finish');
    return first;
}

export function decide(view,mode,reportScores=null) {
    const load=view.tray.length;
    if(load===7) return {action:view.items.revive?'revive':null};
    const g=position(view),{cards,held,ready,best}=g;
    const clears=ready.filter(i=>held[cards[i].face]===2);
    const ordinaryClear=best(clears.filter(i=>!cards[i].gold));
    const gold=ready.filter(i=>cards[i].gold && (load<6 || held[cards[i].face]===2 || view.collected===9));
    gold.sort((a,b)=>cards[a].gold-cards[b].gold || g.score(b)-g.score(a));
    const candidate=gold[0];
    const cash=candidate!==undefined && (held[17]===2 || view.collected===9);
    const conflict=candidate!==undefined && held[17]!==2 && ordinaryClear!==null;
    const zone=view.collected===9?'tenth':load>=5?'tight':'room';
    const info=conflict?{zone,load,collected:view.collected,timer:cards[candidate].gold,
                         gold:cards[candidate].id,clear:cards[ordinaryClear].id}:null;
    // In a real conflict each variant makes its explicit, reproducible choice.
    const rush=mode==='rush' || (mode==='balanced' && (cash ||
        (load<=4 && (cards[candidate]?.gold<=2 || held[17]===1 || view.collected>=7))));
    if(candidate!==undefined && (rush || (held[17]===2 && mode!=='clear')))
        return {action:cards[candidate].id,info};
    if(conflict) return {action:cards[ordinaryClear].id,info};
    const solved=publicFinish(view,g,reportScores);
    if(solved!==null) return {action:cards[solved].id};
    const planned=triplePlan(g,load,reportScores);
    if(planned!==null) return {action:cards[planned].id};
    if(candidate!==undefined && cash) return {action:cards[candidate].id};
    if(load>=5 && view.items.move_out) return {action:'move_out'};
    if(load>=5 && view.items.undo && view.undo!==null && view.lastUndo===null) return {action:'undo'};
    if(load>=5 && view.items.shuffle && ready.some(i=>!cards[i].reserve)) return {action:'shuffle'};
    const options=ready.filter(i=>load<6 || view.items.revive);
    if(reportScores) {
        const values=Array(cards.length).fill(null);
        for(const i of options) values[i]=g.score(i);
        reportScores(values,'fallback');
    }
    const pick=best(options);
    if(pick!==null) return {action:cards[pick].id};
    if(view.items.move_out && load) return {action:'move_out'};
    if(view.items.undo && view.undo!==null) return {action:'undo'};
    if(view.items.shuffle && ready.some(i=>!cards[i].reserve)) return {action:'shuffle'};
    return {action:null};
}
