// Short public search to reach the tenth gold before spending another item.
// Use only the observed faces, visible timers and known overlap graph. A
// hidden blocker makes a route unavailable until it can actually be seen.
export function routeToBonus(v,memory,plan) {
    const need=10-v.collected, cards=v.cards, n=cards.length;
    if(need<1 || need>(plan.need??2) || v.tray.length>=7 || n>96) return null;
    const gold=cards.map(c=>!c.reserve && (c.gold>0 ||
        (!c.ready && c.face===17 && v.items.shuffle && c.id!==v.lastUndo)));
    if(gold.filter(Boolean).length<need) return null;
    const bySlot=new Map(),byToken=new Map();
    for(let i=0;i<n;i++) {
        byToken.set(cards[i].id,i);
        if(!cards[i].reserve) bySlot.set(memory.slots.get(cards[i].id),i);
    }
    const bits=cards.map((_,i)=>1n<<BigInt(i)), parents=cards.map((c,i)=>{
        if(!c.face) return null;
        if(c.ready) return 0n;
        const s=memory.slots.get(c.id);
        if(!c.reserve && !memory.partial && s===undefined) return null;
        const pp=c.reserve || memory.partial ? c.parents.map(j=>byToken.get(j)):
            memory.shape.blockers[s].filter(j=>memory.live[j]).map(j=>bySlot.get(j));
        if(!pp.length || pp.some(j=>j===undefined || !cards[j].face)) return null;
        return pp.reduce((a,j)=>a|bits[j],0n);
    });
    const targets=cards.map((_,i)=>i).filter(i=>gold[i] && parents[i]!=null);
    if(targets.length<need) return null;
    const depth=memory.pressure(v).map((x,i)=>x+2*Math.sqrt(memory.shape.work[memory.slots.get(cards[i].id)]??0));
    const held=new Uint8Array(18);
    for(const f of v.tray) held[f]++;
    let states=[{mask:0n,held,load:v.tray.length,ticks:cards.map(c=>c.gold||0),count:0,value:0,first:null}];
    let chosen=null, best=-Infinity;
    const limit=plan.steps??6, width=plan.width??18;
    for(let step=0;step<limit && states.length;step++) {
        const next=new Map();
        for(const s of states) for(let i=0;i<n;i++) {
            const c=cards[i],f=c.face;
            if(parents[i]===null || (bits[i]&s.mask) || (parents[i]&~s.mask) || (!step && c.id===v.lastUndo)) continue;
            const mask=s.mask|bits[i], count=s.count+Number(s.ticks[i]>0);
            const load=s.load+(s.held[f]===2?-2:1);
            // The reward resolves on the same move, even in the seventh slot.
            if(load>=7 && count!==need) continue;
            const first=s.first??c.id;
            const hand=s.held.slice();
            hand[f]=(hand[f]+1)%3;
            const value=s.value+depth[i]*(plan.depth??.28)-(plan.tax??1.5);
            if(count===need) {
                const score=value+(plan.unique??3)*hand.reduce((x,a)=>x+Number(a>0),0);
                if(score>best) {chosen=first;best=score;}
                continue;
            }
            let potential=count,progress=0;
            const ticks=s.ticks.slice();
            for(const j of targets) if(!(bits[j]&mask)) {
                if(ticks[j]) ticks[j]--;
                else if((parents[j]&~s.mask) && !(parents[j]&~mask)) ticks[j]=4;
                if(ticks[j] || (parents[j]&~mask)) {
                    potential++;
                    if(ticks[j]) progress+=3;
                    if(parents[j]&bits[i]) progress+=1;
                }
            }
            if(potential<need || count+limit-step-1<need) continue;
            const score=10*count+progress+value-1.5*load;
            // Same picks can leave different time on a gold card.
            const key=mask.toString(36)+'/'+targets.map(j=>ticks[j]).join('');
            if(!next.has(key) || next.get(key).score<score)
                next.set(key,{mask,held:hand,load,ticks,count,value,score,first});
        }
        states=[...next.values()].sort((a,b)=>b.score-a.score).slice(0,width);
        if(chosen!==null && plan.fast) return chosen;
    }
    return chosen;
}
