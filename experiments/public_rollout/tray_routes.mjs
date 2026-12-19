// Verify the next natural clear independently of the beam's width and score.
// At four occupied slots there are at most three picks until the tray fills.
export function exits(view,memory) {
    const {cards,tray}=view;
    const room=7-tray.length;
    const held=new Uint8Array(18);
    for (const f of tray) held[f]++;
    const seen=new Map(), byFace=Array.from({length:18},()=>[]);
    for (const c of cards) {
        if (!c.face) continue;
        byFace[c.face].push(c);
        if (!c.reserve && memory?.slots.has(c.id)) seen.set(memory.slots.get(c.id),c.id);
    }
    // A missing blocker in a complete graph cannot be assumed removed.
    const blockers=new Map();
    for (const c of cards) {
        if (c.ready || !c.face) continue;
        const slot=c.reserve || memory?.partial || memory?.paid ? undefined : memory?.slots.get(c.id);
        const parents=slot===undefined ? c.parents :
            memory.shape.blockers[slot].filter(i=>memory.live[i]).map(i=>seen.get(i));
        if (parents.length && parents.length<room && !parents.includes(undefined))
            blockers.set(c.id,parents);
    }
    function available(c,a,b) {
        if (!c.face || c.id===a || c.id===b) return false;
        return c.ready || blockers.get(c.id)?.every(p=>p===a || p===b);
    }
    const routes=new Map();
    // A route using only current tops outranks one relying on a covered face.
    for (const a of cards) {
        if (!a.ready || !a.face || a.id===view.lastUndo) continue;
        if (held[a.face]===2) { routes.set(a.id,0); continue; }
        if (room<2) continue;
        let best=Infinity;
        held[a.face]++;
        for (const b of cards) {
            if (!available(b,a.id)) continue;
            const hidden=b.ready ? 0 : 1;
            if (held[b.face]===2) best=Math.min(best,hidden);
            else if (room===3 && hidden<best) {
                held[b.face]++;
                for (let f=1;f<held.length;f++) if (held[f]===2) {
                    for (const c of byFace[f]) if (available(c,a.id,b.id))
                        best=Math.min(best,hidden+Number(!c.ready));
                }
                held[b.face]--;
            }
            if (!best) break;
        }
        held[a.face]--;
        if (Number.isFinite(best)) routes.set(a.id,best);
    }
    return routes;
}

export function protect(view, memory, action, scores) {
    const {tray,items}=view;
    // Leave all ranking and item decisions to the original policy until
    // the observed budget is exhausted. A suggestion spends nothing.
    if (Object.values(items).some(Boolean) || tray.length<4 || tray.length>=7)
        return {action,checked:false};
    return {checked:true,...chooseExit(view,memory,action,scores)};
}

function chooseExit(view, memory, action, scores) {
    const {tray,cards}=view;
    // Only count a payout after nine confirmed pickups, and never rely on
    // it to authorize an otherwise losing seventh click.
    if (tray.length<6 && view.collected===9 &&
        cards.some(c=>c.id===action && c.ready && c.gold>0)) return {action};
    const routes=exits(view,memory);
    if (routes.size) {
        const best=Math.min(...routes.values());
        // Keep the original rank and tie-break among equally supported moves.
        let pick=null;
        for (let i=0;i<cards.length;i++) {
            const id=cards[i].id;
            if (routes.get(id)!==best) continue;
            if (id===action) { pick=i; break; }
            if (pick===null || (scores[i]??-Infinity)>(scores[pick]??-Infinity)) pick=i;
        }
        const next=cards[pick].id;
        return {action:next, routes, hidden:best, changed:next!==action};
    }
    // Without a known clear there is still room to explore at four slots.
    if (typeof action==='string' || tray.length===4) return {action};
    return {action:null,risk:'底槽 '+tray.length+'/7，未找到能在满槽前完成的三消'};
}
