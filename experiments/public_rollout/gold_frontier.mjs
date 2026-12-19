function generator(seed) {
    return () => {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        return seed / 4294967296;
    };
}

function shuffle(values, draw) {
    for (let i = values.length - 1; i > 0; i--) {
        const j = Math.floor(draw() * (i + 1));
        [values[i], values[j]] = [values[j], values[i]];
    }
}

// Geometry is the player's estimate after the random payout. Only the real
// tray, recognized symbols, and visible legal actions constrain a sample.
export function frontier(view, memory, remaining) {
    if (!remaining) return null;
    const bag = remaining.slice(), held = new Uint8Array(bag.length);
    for (const f of view.tray) { held[f]++; bag[f]--; }
    const slots = [], bySlot = new Map(), byToken = new Map();
    for (let i = 0; i < memory.live.length; i++) if (memory.live[i]) {
        bySlot.set(i, slots.length);
        slots.push(i);
    }
    for (const c of view.cards) {
        const i = c.reserve ? slots.length : bySlot.get(memory.slots.get(c.id));
        if (i === undefined) return null;
        if (c.reserve) slots.push(null);
        byToken.set(c.id, i);
        if (c.face) bag[c.face]--;
    }
    if (new Set(byToken.values()).size !== byToken.size || bag.some(x => x < 0)) return null;
    const cards = slots.map(() => null);
    for (const c of view.cards) cards[byToken.get(c.id)] = c;
    const parents = slots.map((s, i) => {
        const c = cards[i];
        if (c?.ready) return [];
        const seen = c ? c.parents.map(id => byToken.get(id)) : [];
        if (s === null) return seen;
        const estimated = memory.shape.blockers[s].filter(p => bySlot.has(p)).map(p => bySlot.get(p));
        // Between two currently visible tiles the observed edge is authoritative.
        return c ? [...new Set([...seen, ...estimated.filter(p => !cards[p])])] : estimated;
    });
    const missing = slots.length + view.tray.length - view.active;
    const unseen = cards.flatMap((c, i) => c === null ? [i] : []);
    if (missing < 0 || missing > unseen.length) return null;
    if (bag.reduce((a,b) => a+b, 0) !== cards.filter(c => !c?.face).length - missing) return null;
    return {cards, parents, byToken, unseen, missing, held, bag, load:view.tray.length};
}

export function drawFrontier(root, sample, flat = false) {
    const random = generator(Math.imul(sample + 1, 2654435761) >>> 0);
    const order = root.unseen.slice();
    shuffle(order, random);
    const gone = new Set(), hidden = new Set(order);
    // An unseen tile may not appear as playable in the current observation.
    // Remove such a ghost or discard the sample if its budget is exhausted.
    while (true) {
        let changed = false;
        for (const i of hidden) if (root.parents[i].every(p => gone.has(p))) {
            gone.add(i); hidden.delete(i); changed = true;
        }
        if (gone.size > root.missing) return null;
        if (!changed) break;
    }
    for (const i of order) {
        if (gone.size === root.missing) break;
        gone.add(i);
    }
    const count = root.cards.length;
    const children = Array.from({length:count}, () => []);
    const blockers = new Uint16Array(count), ready = [], unknown = [];
    const faces = root.cards.map(c => c?.face || 0);
    for (let i = 0; i < count; i++) if (!gone.has(i)) {
        const parents = root.parents[i].filter(p => !gone.has(p));
        if ((!parents.length) !== Boolean(root.cards[i]?.ready)) return null;
        blockers[i] = parents.length;
        for (const p of parents) children[p].push(i);
        if (!parents.length) ready.push(i);
        if (!faces[i]) unknown.push(i);
    }
    const height = new Uint16Array(count).fill(1), indegree = blockers.slice(), orderLive = ready.slice();
    for (let j = 0; j < orderLive.length; j++) {
        for (const child of children[orderLive[j]]) if (!--indegree[child]) orderLive.push(child);
    }
    if (orderLive.length !== count - gone.size) return null;
    for (let j = orderLive.length - 1; j >= 0; j--) {
        const i = orderLive[j];
        for (const child of children[i]) height[i] = Math.max(height[i], height[child]+1);
    }
    const bag = [];
    for (let f = 1; f < root.bag.length; f++) for (let n = 0; n < root.bag[f]; n++) bag.push(f);
    if (bag.length !== unknown.length) return null;
    if (flat && bag.length) {
        // Ablation deliberately discards relative frequencies among possible types.
        const kinds = [...new Set(bag)];
        for (let j = 0; j < bag.length; j++) bag[j] = kinds[Math.floor(random()*kinds.length)];
    } else shuffle(bag, random);
    const drawn = faces.slice();
    unknown.forEach((i,j) => { drawn[i] = bag[j]; });
    const game = {faces, ready, children, height, blockers, held:root.held, load:root.load,
        tokens:orderLive.map(i => root.cards[i]?.id ?? 0)};
    return {game, drawn};
}
