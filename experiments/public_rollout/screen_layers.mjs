// An occurrence is a particular layer at one measured position. Only real
// observations may rule out a route. Mirroring and estimated depths stay
// in scoring and never enter this cache.
const rowsByMap=new WeakMap();
function rowsFor(prior){
    if(!rowsByMap.has(prior))
        rowsByMap.set(prior,new Map(prior.nodes.map(row=>[row[0],row])));
    return rowsByMap.get(prior);
}

export function assessLayers(view,round,book){
    if(!round.site || round.slots || !round.prior?.nodes?.length)return null;
    const rows=rowsFor(round.prior);
    const cardsById=new Map(view.cards.map(c=>[c.id,c]));
    const blocked=new Set();
    for(const [i,c] of view.cards.entries()){
        if(c.ready || c.reserve || c.blind || !c.parents.length || !c.face)continue;
        // Card tokens are one-based. History keys have a nine-bit depth.
        const dark=c.id-1;
        for(const id of c.parents){
            const top=cardsById.get(id);
            if(!top?.ready || top.blind || top.reserve)continue;
            const upper=id-1, next=upper+1;
            if(next%512===0 || cardsById.has(next+1))continue;
            const below=book?.cache.get(upper);
            // A later appearance at the same position may be BELOW the
            // target. Require a confirmed edge or all four visible quarters.
            if(rows.get(next)?.includes(dark) || below===false)continue;
            const direct=Array.isArray(below) && below.length===4 && below.every(k=>k===next);
            if(direct || rows.get(dark)?.includes(next)){
                blocked.add(i);
                break;
            }
        }
    }
    if(!blocked.size)return null;
    // Withhold the face only from this search. Keep the actual frame intact.
    const cards=view.cards.slice();
    for(const i of blocked)cards[i]={...cards[i],face:0};
    return {view:{...view,cards},blocked};
}

// Reward removals can erase an interior layer without moving either top.
// Keep only a soft warning on uncertain routes, never reuse old slot IDs.
export function rewardLayers(view,map){
    if(map.startedComplete)return null;
    const doubt=new Set();
    const cards=view.cards.slice();
    const pos=new Map(cards.map((c,i)=>[c.id,i]));
    for(const [i,c] of cards.entries()){
        if(c.ready||c.reserve||c.blind||!c.face||c.parents.length!==1)continue;
        const p=pos.get(c.parents[0]),a=cards[p],t=map.cards[p];
        if(!a?.ready||a.reserve||a.blind||!t)continue;
        const hits=map.taken.reduce((n,q)=>n+Number(!q.reserve&&!q.blind&&
            Math.max(Math.abs(q.x-t.x),Math.abs(q.y-t.y))<map.pitch*.10),0);
        const weight=hits>=2 ? 1 : hits===1 ? .65 : .3;
        cards[i]={...c,uncertainCover:weight};
        doubt.add(i);
    }
    return doubt.size?{view:{...view,cards},doubt}:null;
}
