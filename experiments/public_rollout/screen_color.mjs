// A complete frame on a selectable tile is direct evidence. A change at a
// surviving occurrence after a triple is the fallback for missing frames.
// Deal-specific faces and remaining quotas never go into history.
const standard=[1,2,3,4,5,6,7,8];
const slot=c=>c.id-1;

function hit(n,copies,draws) {
    if(!copies || !draws)return 0;
    if(draws>n-copies)return 1;
    let miss=1;
    for(let i=0;i<copies;i++)miss*=(n-draws-i)/(n-i);
    return 1-miss;
}

// Linearity of expectation, with at most three rotating copies per face.
function clears(faces,n,draws,bag,fixed) {
    let value=0;
    for(const f of faces){
        const copies=bag[f],need=3-fixed[f]%3;
        value+=Math.floor(fixed[f]/3);
        if(need>copies || need>draws)continue;
        if(need===1)value+=hit(n,copies,draws);
        else{
            const pair=draws*(draws-1)/(n*(n-1));
            const triple=copies<3 || draws<3 ? 0 : pair*(draws-2)/(n-2);
            value+=need===3 ? triple : copies===2 ? pair : 3*pair-2*triple;
        }
    }
    return value;
}

export class ColorPlan {
    constructor(known=[]) {
        this.known=new Set(known);
        this.fixed=new Set();
        this.remaining=24;
        this.taken=new Uint8Array(18);
        this.markedFaces=new Set();
        this.setFaces();
        this.visible=new Map();
        this.previous=null;
    }
    setFaces(faces=standard){
        // The still-image reader numbers symbols in order of discovery.
        // The fixed library uses the canonical order instead.
        this.faces=new Set(faces.filter(f=>Number.isInteger(f) && f>0 && f<=16));
        for(const f of this.markedFaces)this.faces.add(f);
    }
    rotating(c){
        return !c.reserve && this.known.has(slot(c)) && !this.fixed.has(slot(c));
    }
    canChange(a,b){
        return this.faces.has(a) && this.faces.has(b);
    }
    observe(raw,{v,index}){
        const visible=new Map();
        const marked=new Set();
        const counts=new Uint8Array(this.taken);
        for(const [i,c] of v.cards.entries()){
            if(c.reserve || index[i]<0)continue;
            const face=raw.cards[index[i]].face;
            if(!face)continue;
            const key=slot(c);
            visible.set(key,face);
            if(this.rotating(c))counts[face]++;
            if(c.ready && raw.cards[index[i]].marked===true && face<=16 && !this.fixed.has(key))
                marked.add(key);
        }
        for(const key of marked){
            const face=visible.get(key);
            if(!this.known.has(key)){
                if(this.known.size>=24 || counts[face]>=3)continue;
                this.known.add(key);
                counts[face]++;
            }
            this.markedFaces.add(face);
            this.faces.add(face);
        }
        if(this.previous){
            // Reject contradictory observations instead of learning more than
            // three copies, or treating the replacement under a pick as new evidence.
            for(const [key,face] of visible){
                const old=this.previous.get(key);
                if(!old || old===face || !this.canChange(old,face) || this.known.has(key))continue;
                if(this.known.size<24 && counts[face]<3){
                    this.known.add(key);
                    counts[face]++;
                }
            }
        }
        this.visible=visible;
        this.previous=null;
    }
    record(player,{v,a}){
        this.previous=null;
        if(typeof a!=='number')return;
        const card=v.cards.find(c=>c.id===a);
        if(this.rotating(card)){
            // A returned tile is already frozen, including after an undo.
            this.fixed.add(slot(card));
            this.remaining--;
            this.taken[card.face]++;
        }
        if(v.tray.filter(f=>f===card.face).length!==2)return;
        this.previous=new Map(this.visible);
        this.previous.delete(slot(card));
        for(const key of this.known)if(!this.fixed.has(key)){
            player.faces.delete(key+1);
            player.confirmed.delete(key);
        }
    }
    adjust(v,depth){
        const n=this.remaining;
        if(n<2 || !this.faces.size || this.faces.size>8)return depth;
        const left=new Uint8Array(18),held=new Uint8Array(18);
        const fixed=new Uint8Array(18),showing=new Uint8Array(18);
        for(const f of this.faces)left[f]=Math.max(0,3-this.taken[f]);
        for(const f of v.tray){held[f]++;fixed[f]++;}
        let open=0;
        const children=new Map();
        for(const c of v.cards){
            if(c.ready){
                if(this.rotating(c)){
                    if(++showing[c.face]>left[c.face])return depth;
                    open++;
                }else fixed[c.face]++;
            }else if(!c.reserve && c.parents.length===1){
                const p=c.parents[0];
                if(!children.has(p))children.set(p,[]);
                children.get(p).push(c);
            }
        }
        const expected=clears(this.faces,n,open,left,fixed);
        for(const [i,c] of v.cards.entries()){
            if(!c.ready)continue;
            const rotating=this.rotating(c),f=c.face;
            const bag=left.slice(),after=fixed.slice();
            let draws=open-Number(rotating);
            if(rotating){bag[f]--;after[f]++;}
            // Only visible edges enter the forecast. A projected position
            // from the estimated graph can never supply a matching face.
            for(const child of children.get(c.id)??[]){
                if(this.rotating(child))draws++;
                else if(child.face)after[child.face]++;
            }
            const projected=clears(this.faces,n-Number(rotating),draws,bag,after);
            depth[i]+=4*(projected-expected);
            if(rotating && fixed[f]%3===2 && 7-v.tray.length>=3-held[f] && showing[f]===1)
                depth[i]+=5*(1-hit(n,left[f],open))*(held[f]?1:.6);
        }
        return depth;
    }
}
