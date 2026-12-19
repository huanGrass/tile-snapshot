const key=c=>[c.x,c.y,c.blind?2:1].join(',');
const overlapCache=new WeakMap();
function coverage(shape) {
    if (overlapCache.has(shape)) return overlapCache.get(shape);
    const footprints=shape.blockers.map((blockers,i)=>{
        const [x,y]=shape.sequence[i];
        return blockers.map(p=>{
            const [u,v,kind]=shape.sequence[p];
            let lo=0,hi=0;
            if (kind===1) for(let r=Math.max(y,v);r<Math.min(y,v)+8;r++)
                for(let c=Math.max(x,u);c<Math.min(x,u)+8;c++) {
                    const bit=8*(r-y)+c-x;
                    if(bit<32) lo|=1<<bit; else hi|=1<<(bit-32);
                }
            return [p,lo,hi];
        });
    });
    overlapCache.set(shape,footprints);return footprints;
}

// After payout, several unobserved positions may have disappeared. Keep every
// slot compatible with what the player saw and remove only demonstrably empty
// slots. The face of a card is never used to reconstruct these positions.
export class ScreenLayers {
    constructor(memory, before, gold) {
        this.shape=memory.shape;
        this.possible=memory.live.slice();
        this.domains=new Map();
        this.preBonus=new Map();
        for (const c of before.cards) if (!c.reserve && c.id!==gold) {
            const slot=memory.slots.get(c.id);
            if (slot!==undefined) {
                this.preBonus.set(c.id,slot);
                this.domains.set(c.id,[slot]);
            }
        }
        this.footprints=coverage(this.shape);
    }
    observe(view) {
        if (view===this.lastView) return this.result;
        const cards=view.cards.filter(c=>!c.reserve), bySite=new Map(cards.map(c=>[key(c),c]));
        const seen=new Set(cards.map(c=>c.id)), {possible,shape}=this;
        if (this.preBonus) {
            for (const [id,slot] of this.preBonus) if (!seen.has(id)) possible[slot]=0;
            this.preBonus=null;
        }
        const domains=new Map();
        for (const c of cards) {
            const choices=this.domains.get(c.id)||shape.sites.get(key(c))||[];
            domains.set(c.id,choices.filter(i=>possible[i]));
        }
        let changed=true;
        while (changed) {
            changed=false;
            for (const c of cards) for (const above of c.parents) {
                const high=domains.get(above), low=domains.get(c.id);
                if (!high?.length || !low?.length) continue;
                if (high.at(-1)>=low.at(-1)) {
                    domains.set(above,high.filter(i=>i<low.at(-1)));changed=true;
                }
                if (low[0]<=high[0]) {
                    domains.set(c.id,low.filter(i=>i>high[0]));changed=true;
                }
            }
        }
        this.lastView=view;this.result=null;
        if ([...domains.values()].some(a=>!a.length)) return null;
        for (const c of cards) {
            const first=domains.get(c.id)[0];
            for (const i of shape.sites.get(key(c))) if (i<first) possible[i]=0;
            if (c.ready) for (const p of shape.blockers[first]) possible[p]=0;
        }
        for (let i=0;i<possible.length;i++) {
            if (!possible[i]) continue;
            const location=shape.sequence[i],c=bySite.get(location.join(','));
            let lo=0,hi=0,ready=true;
            for (const [p,a,b] of this.footprints[i]) if (possible[p]) {
                ready=false;lo|=a;hi|=b;
            }
            const shown=ready || (location[2]===1 && (lo!==-1 || hi!==-1));
            if ((ready && !c?.ready) || (shown && !c)) possible[i]=0;
        }
        const slots=new Map();
        for (const c of cards) {
            const a=domains.get(c.id).filter(i=>possible[i]);
            if (!a.length) return null;
            this.domains.set(c.id,a);
            slots.set(c.id,a[0]);
        }
        return this.result={shape,slots,live:possible};
    }
    record(view,action) {
        if (action==='undo' && this.lastPick?.id===view.undo) {
            this.possible=this.lastPick.live;
            this.domains=this.lastPick.domains;
            this.lastPick=null;
        } else if (typeof action==='number') {
            const c=view.cards.find(c=>c.id===action);
            this.lastPick={id:action,live:this.possible.slice(),domains:new Map(this.domains)};
            if (!c.reserve && this.result) {
                const first=this.result.slots.get(action);
                for (const i of this.shape.sites.get(key(c))) if (i<=first) this.possible[i]=0;
            }
        }
        this.lastView=null;this.result=null;
    }
}
