const site=c=>[c.x,c.y,c.blind?2:1].join(',');

export function prepareShape(raw) {
    const {sequence,blockers}=raw;
    const ancestors=[],parents=[],children=sequence.map(()=>[]);
    const sites=new Map();
    for(let i=0;i<sequence.length;i++) {
        const k=sequence[i].join(',');
        if(!sites.has(k)) sites.set(k,[]);
        sites.get(k).push(i);
        const indirect=new Set();
        for(const p of blockers[i]) for(const q of ancestors[p]) indirect.add(q);
        parents[i]=blockers[i].filter(p=>!indirect.has(p));
        for(const p of parents[i]) children[p].push(i);
        for(const p of blockers[i]) indirect.add(p);
        ancestors[i]=indirect;
    }
    return {sequence,sites,blockers,parents,children};
}

export class ShapeMemory {
    constructor(shape) {
        this.shape=shape;
        this.live=new Uint8Array(shape.sequence.length).fill(1);
        this.slots=new Map();
        this.lastBoardPick=new Map();
        this.bonusView=null;
        this.paid=false;
    }
    sync(v) {
        // The screenshot adapter has already assigned occurrence tokens.
        // Do not mutate its shared projection using estimated blockers.
        if(this.partial)return;
        if(this.bonusView) {
            const visible=new Set(v.cards.filter(c=>!c.reserve).map(c=>c.id));
            for(const token of this.bonusView) if(!visible.has(token)) this.live[this.slots.get(token)]=0;
            this.bonusView=null;
        }
        // Under a random removal the exact index in a stack may be ambiguous.
        // Map to its earliest remaining occurrence and correct with newly ready tiles.
        for(const c of v.cards) if(!c.reserve) {
            if(!this.slots.has(c.id)) {
                const i=this.shape.sites.get(site(c))?.find(i=>this.live[i]);
                if(i!==undefined) this.slots.set(c.id,i);
            }
            const i=this.slots.get(c.id);
            if(c.ready && i!==undefined)
                for(const p of this.shape.blockers[i]) this.live[p]=0;
        }
    }
    record(v,a) {
        if(a==='undo' && this.lastBoardPick.has(v.undo)) {
            this.live[this.lastBoardPick.get(v.undo)]=1;
            this.lastBoardPick.delete(v.undo);
        }
        if(typeof a!=='number') return;
        const c=v.cards.find(c=>c.id===a),i=this.slots.get(a);
        if(c.reserve) this.lastBoardPick.delete(a);
        else if(i!==undefined) {
            this.live[i]=0;this.lastBoardPick.set(a,i);
        }
        if(c.gold && v.collected===9) {
            this.paid=true;
            this.bonusView=v.cards.filter(c=>!c.reserve && c.id!==a && this.slots.has(c.id)).map(c=>c.id);
        }
    }
    pressure(v) {
        const {parents,children}=this.shape,n=this.live.length;
        const mass=new Float32Array(n).fill(1),height=new Uint16Array(n).fill(1),now=new Uint8Array(n);
        for(let i=n-1;i>=0;i--) if(this.live[i]) {
            let count=0;
            for(const p of parents[i]) count+=this.live[p];
            now[i]=count;
            if(count) for(const p of parents[i]) if(this.live[p]) {
                mass[p]+=mass[i]/count;
                height[p]=Math.max(height[p],1+height[i]);
            }
        }
        return v.cards.map(c=>{
            const i=this.slots.get(c.id);
            if(c.reserve || i===undefined) return 0;
            const reveals=children[i].reduce((k,j)=>k+Number(this.live[j] && now[j]===1),0);
            return Math.sqrt(Math.max(0,mass[i]-1))+.20*(height[i]-1)+.90*reveals;
        });
    }
}
