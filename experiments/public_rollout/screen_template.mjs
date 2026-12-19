// Geometry only. Each slot is [pixelX, pixelY, blind, higherOverlappingSlots].
// Even a stack that shifts by 1/8 tile has a distinct id for each occurrence.
export class TemplateRound {
    constructor(slots,pitch) {
        if (!Array.isArray(slots) || !slots.length || slots.length>2048 ||
            !slots.every((s,i)=>Array.isArray(s) && s.length===4 &&
                Number.isFinite(s[0]) && Number.isFinite(s[1]) && typeof s[2]==='boolean' &&
                Array.isArray(s[3]) && s[3].every(j=>Number.isInteger(j)&&j>=0&&j<i)))
            throw Error('invalid template geometry');
        this.slots=slots;
        this.pitch=pitch;
        this.prior={complete:true,nodes:slots.map((s,i)=>[i,...s[3]])};
        this.taken=new Set();
    }
    id(c) { return c.slot; }
    confirm(c) { this.taken.add(c.slot); }
    undo(c) {
        if (!this.taken.delete(c.slot)) throw Error('unexpected template undo');
    }
    project(view,taken=this.taken) {
        if (view.pitch!==this.pitch) return null;
        const bright=new Set(), covered=[];
        for (let i=0;i<this.slots.length;i++) {
            if (taken.has(i)) continue;
            if (this.slots[i][3].every(j=>taken.has(j))) bright.add(i);
            else covered.push(i);
        }
        const cards=[], index=[], remap=[], seen=new Set();
        for (const [i,c] of view.cards.entries()) {
            let card=c;
            if (!c.reserve) {
                const dark=c.parents.length>0;
                const parents=c.parents.map(p=>remap[p]);
                if (parents.includes(undefined)) continue;
                // Require every selectable top. A dubious corner can simply be
                // omitted, along with fragments whose only evidence relies on it.
                let slot, distance=this.pitch*(dark ? .09 : .14);
                for (const j of dark?covered:bright) {
                    const [x,y]=this.slots[j];
                    const d=Math.max(Math.abs(x-c.x),Math.abs(y-c.y));
                    if (d<distance) { slot=j; distance=d; }
                }
                if (slot===undefined || seen.has(slot)) {
                    if (dark) continue;
                    return null;
                }
                if (!dark) bright.delete(slot);
                seen.add(slot);
                card={...c,slot,blind:this.slots[slot][2],parents};
            }
            remap[i]=cards.length;
            cards.push(card);
            index.push(i);
        }
        return bright.size ? null : {view:{cards,tray:view.tray},index};
    }
}
