// Only compare equivalent playable copies in the reserve. Board stacks
// have a separate value and must retain the search's choice.
export function releaseReserve(v, action) {
    if (typeof action !== 'number') return action;
    const chosen=v.cards.find(c=>c.id===action);
    if (!chosen?.reserve || !chosen.ready || !chosen.face) return action;
    const buried=c=>v.cards.some(d=>d.reserve && !d.ready && d.parents.includes(c.id));
    if (buried(chosen)) return action;
    const higher=v.cards.find(c=>c.reserve && c.ready && c.face===chosen.face &&
        c.id!==v.lastUndo && buried(c));
    return higher?.id ?? action;
}

// With four or five different tiles, picking another new symbol creates
// no pair. Avoid spending the undo on a pick that cannot reach a triple.
// At most two more picks fit, so check every visible two-pick continuation.
export function beforeDeadPick(v, action, previous, mode='guard', memory=null) {
    const {items, tray, cards}=v;
    if (typeof action!=='number' || !items.shuffle || !items.undo || items.revive ||
        items.move_out || (tray.length!==4 && tray.length!==5) ||
        new Set(tray).size!==tray.length) return null;
    const card=cards.find(c=>c.id===action);
    if (!card?.ready || !card.face || tray.includes(card.face) ||
        !cards.some(c=>!c.reserve)) return null;
    if (tray.length===4) {
        if(mode==='guard' && !card.reserve) {
            const slot=memory?.slots.get(action);
            if(slot===undefined || memory.partial)return null;
            // Keep real probes. A newly exposed unknown face can make a
            // match that is not in the current observation.
            const visible=new Set(cards.filter(c=>!c.reserve&&c.face).map(c=>memory.slots.get(c.id)));
            if(memory.shape.children[slot].some(j=>memory.live[j] && !visible.has(j) &&
                memory.shape.parents[j].every(k=>k===slot || !memory.live[k])))return null;
        }
        const held=new Set([...tray,card.face]);
        for (const first of cards) {
            if (first===card || !held.has(first.face) ||
                (!first.ready && !first.parents.every(id=>id===action))) continue;
            if (cards.some(c=>c!==first && c!==card && c.face===first.face &&
                    (c.ready || c.parents.every(id=>id===action || id===first.id)))) return null;
        }
    }
    if (tray.length===5 && mode!=='direct' && previous && v.undo===previous.id) return 'undo';
    return 'shuffle';
}
