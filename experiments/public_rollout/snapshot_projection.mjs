// Reconstruct only the part of the visible surface under one selected top.
// Coordinates are measured in half-tile increments relative to that top.
const cells = [0, 1, 2, 3];
function touches(x, y, corner) {
    return (!x || x === (corner % 2 ? 1 : -1)) && (!y || y === (corner > 1 ? 1 : -1));
}

function placements(input, center, missing) {
    const unit = input.pitch / 2;
    const occupied = new Set(), positions = new Set();
    const key = (x,y) => x*512 + y;
    const footprint = [0, 1, 512, 513];
    for (const tile of input.cards) {
        if (tile.blind || tile.reserve) continue;
        const x = Math.round((tile.x-center.x)/unit), y = Math.round((tile.y-center.y)/unit);
        if (Math.abs(x)>3 || Math.abs(y)>3) continue;
        positions.add(key(x,y));
        for (const offset of footprint) occupied.add(key(x,y)+offset);
    }
    const choices = [];
    for (let x=-1; x<=1; x++) for (let y=-1; y<=1; y++) {
        if (!x && !y) continue; // A repeated center is considered separately.
        if (!footprint.every(offset => occupied.has(key(x,y)+offset))) continue;
        const covered = missing.filter(k => touches(x,y,k));
        if (!covered.length) continue;
        // Multiple unknown tiles or overlapping occurrences cannot be
        // disambiguated from a single subsequent screenshot.
        if (positions.has(key(x,y)) || covered.length !== missing.length) return null;
        choices.push([x,y]);
    }
    return choices;
}

export function inferUnderlay(input, index) {
    const center = input.cards[index], half = input.pitch/2;
    if (center.blind || center.reserve || center.parents.length || !(half>0)) return null;
    const candidates = cells.map(() => []);
    let aligned = 0;
    for (const [j,tile] of input.cards.entries()) {
        if (tile.blind || tile.reserve || !tile.parents.includes(index)) continue;
        const dx = (tile.x-center.x)/half, dy = (tile.y-center.y)/half;
        const x = Math.round(dx), y = Math.round(dy);
        if ((!x && !y) || Math.abs(x)>1 || Math.abs(y)>1 ||
            Math.max(Math.abs(dx-x), Math.abs(dy-y))>.24) return null;
        if (!x || !y) aligned++;
        for (const k of cells) if (touches(x,y,k)) candidates[k].push(j);
    }

    // Parents precede the tiles they cover. If two visible fragments both
    // reach a corner, only a known order can establish which will be on top.
    function under(j,k) {
        return j>k && input.cards[j].parents.some(p => p===k || under(p,k));
    }
    const cover = [], missing = [];
    for (const k of cells) {
        const options = candidates[k];
        if (!options.length) {
            missing.push(k);
            cover.push(null);
            continue;
        }
        const nearest = options.filter(j => !options.some(p => under(j,p)));
        if (nearest.length!==1) return null;
        cover.push(nearest[0]);
    }
    // A single visible corner is insufficient evidence against a second
    // dark neighbour obscured by a shadow.
    if (missing.length>2) return null;
    if (!missing.length) return {cover};
    const choices = placements(input, center, missing);
    if (!choices) return null;
    const sameEdge = aligned===1 && new Set(cover.filter(k => k!==null)).size===1;
    if (!choices.length && !sameEdge) return {cover};
    return {cover, missing, choices};
}
