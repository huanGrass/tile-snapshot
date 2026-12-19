// Observation-only. Learn depth separately on each side from measured
// stripes, geometry and confirmed pickups. Do not invent hidden faces.
const ready=c=>!c.reserve && c.parents.length===0;
const sign=v=>v<0?-1:1;

function locate(view){
    const tops=view.cards.filter(ready);
    const blind=tops.filter(c=>c.blind || c.rim?.count>1);
    const ordinary=tops.filter(c=>!blind.includes(c));
    if(ordinary.length<2 || !blind.length)return [];
    const pitch=view.pitch,unit=pitch/8;
    const left=Math.min(...ordinary.map(c=>c.x)), right=Math.max(...ordinary.map(c=>c.x));
    const mid=(left+right)/2;
    const rows=[];
    for(const c of blind){
        const d=c.rim?.dx||sign(c.x-mid);
        const mate=blind.find(m=>m!==c && Math.abs(m.y-c.y)<.14*pitch &&
            Math.abs(m.x+c.x-2*mid)<.15*pitch && sign(m.x-mid)!==d);
        const gap=((d<0?left:right)-c.x)*d/unit;
        const steps=Math.round(gap);
        // A provisional geometric endpoint needs a symmetric pair and a
        // measured opening edge on the one-eighth lattice. No board sizes.
        const aligned=mate && steps>=1 && Math.abs(steps-gap)<.31 && right-left>pitch*2;
        if(!aligned && !c.rim?.count)continue;
        rows.push({x:c.x,y:c.y,d,unit,pitch,edge:aligned?1+steps:null});
    }
    return rows.sort((a,b)=>a.y-b.y||a.x-b.x);
}

export class SideDepth {
    constructor(view,site,records=[]){
        this.rows=locate(view).map(p=>{
            const key=site({...p,blind:true});
            const saved=records.find(r=>r.key===key && r.d===p.d);
            const book=saved ? structuredClone(saved) : {key,d:p.d,seen:0,complete:0,samples:[]};
            return {...p,book,picked:0,total:0,remaining:0,top:null,measured:new Set()};
        });
        this.last=null;
        this.frames=0;
        this.initial=[];
        this.corrections=0;
    }
    observe(view){
        this.latest=view;
        for(const p of this.rows){
            // Position and net pickup count must agree. A final single tile
            // can be visible after its stripes disappear.
            const want=p.x+p.picked*p.d*p.unit;
            const near=view.cards.filter(c=>ready(c) && Math.abs(c.y-p.y)<.12*p.pitch &&
                Math.abs(c.x-want)<.49*p.unit);
            p.top=null;p.remaining=0;
            if(near.length!==1){
                if(!near.length && p.pending && p.picked>=p.book.seen && !view.cards.some(c=>
                        ready(c) && c.blind && Math.abs(c.y-p.y)<.14*p.pitch &&
                        Math.abs(c.x-want)<p.pitch*.6)){
                    p.book.complete=p.picked;
                }
                p.pending=false;
                continue;
            }
            p.pending=false;
            const c=p.top=near[0],b=p.book;
            b.seen=Math.max(b.seen,p.picked+1);
            if(b.seen>b.complete)b.complete=0;
            const rim=c.rim;
            // Never count repeated observations of a stationary top twice.
            if(Number.isSafeInteger(rim?.count) && rim.count>=2 && rim.count+p.picked<512 &&
                rim.dx===p.d && rim.confidence>=.8 && !p.measured.has(p.picked)){
                p.measured.add(p.picked);
                b.samples.push(p.picked+rim.count);
                if(b.samples.length>7)b.samples.shift();
            }
            const sorted=[...b.samples].sort((a,b)=>a-b);
            const measured=sorted[Math.floor(sorted.length/2)];
            const raw=b.complete || measured || p.edge || b.seen;
            const total=Math.max(raw,b.seen);
            if(p.total && p.total!==total)this.corrections++;
            p.total=total;p.remaining=total-p.picked;
        }
        if(!this.frames++)this.initial=this.rows.map(p=>p.remaining);
    }
    adjust(values,index){
        for(const row of this.rows){
            if(!row.top || !row.remaining)continue;
            const j=this.latest.cards.indexOf(row.top);
            if(j<0)continue;
            const i=index.indexOf(j);
            if(i>=0)values[i]=chainValue(row.remaining);
        }
        return values;
    }
    confirm(action,card){
        if(action==='undo'){
            if(this.last){
                this.last.picked--;
                this.last.pending=false;
            }
            this.last=null;
        }else if(typeof action==='number'){
            this.last=this.rows.find(p=>p.top===card)??null;
            if(this.last){
                this.last.picked++;
                this.last.pending=true;
            }
        }else if(action!=='shuffle')this.last=null;
    }
}

// In an isolated sliding stack each pick exposes one direct child and
// removes one predecessor from every deeper occurrence. Use the same
// unscaled pressure and work terms as ScreenRound.score for that chain.
export function chainValue(remaining){
    const k=Math.max(0,remaining-1);
    return k?3*Math.sqrt(k)+.2*k+.9:0;
}
