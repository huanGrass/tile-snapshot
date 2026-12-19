// Same player for live frames and offline replays. Only visible cards, the tray
// and explicitly confirmed actions enter the session. No simulator imports.
import {initialShape} from './screen_structure.mjs';
import {ordinaryShape, SupplyPolicy} from './supply_policy.mjs';
import {undoSingle} from './supply_undo_single.mjs';
const extend={cover:0,debt:1.4};
const options={
    steps:14,width:14,wideBeam:true,scale:1.18,work:2,blind:1.5,cover:-2,
    revive:true,saveUndo:true,saveShuffle:true,extend,early:{width:28},
    at:108,late:{stranded:3,scale:1,probe:true},
    cut:96,tail:{saveProbe:true,variety:-.8,supply:1.1,preview:5},
    from:48,end:{escape:2}
};

// A matched template or a fully cleared attempt supplies the occurrence order.
// Use the observed occurrence token as a unique key, never as a click target.
function policyFor(round,complete) {
    const nodes=round.prior?.nodes??[];
    const ix=new Map(nodes.map(([id],i)=>[id,i]));
    const shape=initialShape(round)??ordinaryShape({
        slots:nodes.map(([id])=>[round.slots?.[id]?.[2]?'blind_box':'board',id+1,0]),
        parents:nodes.map(([,...ps])=>ps.map(p=>ix.get(p)))
    });
    if (complete && round.prior.totals) shape.stock=round.prior.totals;
    const base=new SupplyPolicy(shape,options);
    base.memory.partial=!complete;
    base.memory.scoredWork=!complete;
    shape.sequence.forEach(([token],i)=>base.memory.slots.set(token,i));
    return base;
}

// Before a complete recording the graph can contain guesses. Use it only to
// rank positions. Legal paths are built from the observed edges in this frame.
function partialScores(round,cards,index) {
    const work=cards.map(()=>0),mass=work.slice(),reveals=work.slice(),height=work.slice();
    for (let j=cards.length-1;j>=0;j--) {
        const ps=cards[j].parents;
        for (const p of ps) {
            work[p]++;
            mass[p]+=(mass[j]+1)/ps.length;
            height[p]=Math.max(height[p],height[j]+1);
            if (ps.length===1) reveals[p]++;
        }
    }
    const values=cards.map((c,i)=>
        (Math.sqrt(mass[i])+.2*height[i]+.9*reveals[i]+2*Math.sqrt(work[i]))*
        options.scale*(c.blind?options.blind:1));
    round.score(cards,values);
    return index.map(j=>j<0?0:values[j]/(options.scale*(cards[j].blind?options.blind:1)));
}

export class ScreenSession {
    constructor(round,pitch,{items={},maxFace=16}={}) {
        this.round=round;
        this.pitch=pitch;
        this.maxFace=maxFace;
        this.items=Object.fromEntries(['move_out','revive','shuffle','undo'].map(k=>[k,items[k]?1:0]));
        this.complete=!!round.prior?.complete;
        this.base=policyFor(round,this.complete);
        // Only the template supplies the full overlap graph for the guard.
        // Do not apply it to learned or approximate opening projections.
        this.policy=undoSingle(this.base,{preferStack:true,
            guardUndo:this.complete && Array.isArray(round.slots)});
        this.faces=new Map();
        this.confirmed=new Set();
        this.columns=new Map();
        this.nextReserve=-1;
        this.totals=Array(maxFace+1).fill(0);
        this.cleared=0;
        this.lastPick=null;
        this.lastUndo=null;
        this.pending=null;
        this.paused=null;
        this.conflict=false;
        this.recalled=0;
    }
    token(c) {
        if (this.complete || this.round.site) return this.round.id(c)+1;
        // A mid-game takeover has no opening fingerprint or persistent history.
        return 1+Math.round(c.x*8/this.pitch)+1024*Math.round(c.y*8/this.pitch);
    }
    forgetLayout() {
        this.conflict=true;
        this.complete=false;
        this.round.graph=null;
        this.base=policyFor(this.round,false);
        this.policy=undoSingle(this.base,{preferStack:true});
    }
    observe(view) {
        const {cards,tray}=view;
        if (!Array.isArray(cards)||!Array.isArray(tray)||tray.length>7||
            tray.some(f=>!Number.isInteger(f)||f<1||f>this.maxFace)) throw Error('invalid tray');
        const shown=[],index=[],ids=[],seen=new Set(),visibleColumns=new Set();
        for (let i=0;i<cards.length;i++) {
            const c=cards[i];
            if (!Number.isFinite(c.x)||!Number.isFinite(c.y)||!Array.isArray(c.parents)||
                c.parents.some(p=>!Number.isInteger(p)||p<0||p>=i||cards[p].reserve)||
                !Number.isInteger(c.face)||c.face<0||c.face>this.maxFace||
                (!c.face&&!c.parents.length)||(c.reserve&&c.parents.length)) throw Error('invalid visible card');
            let id;
            if (c.reserve) {
                const col=Math.round(c.x/this.pitch);
                if (visibleColumns.has(col)) throw Error('ambiguous reserve');
                visibleColumns.add(col);
                let stack=this.columns.get(col)??[];
                if (stack.length && stack.at(-1)?.face!==c.face && stack.at(-1)!==null) stack=[];
                if (!stack.length || stack.at(-1)===null) {
                    if (stack.length) stack.pop();
                    stack.push({id:this.nextReserve--,face:c.face});
                }
                this.columns.set(col,stack);
                id=stack.at(-1).id;
            } else {
                id=this.token(c);
                if (this.complete&&!this.base.memory.slots.has(id)) this.forgetLayout();
            }
            if (seen.has(id)) throw Error('ambiguous visible occurrence');
            seen.add(id);
            ids.push(id);
            let face=c.face;
            if (!c.reserve) {
                const old=this.faces.get(id);
                if (!face && old) {face=old.face;this.recalled++;}
                if (c.face) {
                    if (old?.face===face) this.confirmed.add(id-1);
                    else this.confirmed.delete(id-1);
                    this.faces.set(id,c);
                }
            }
            shown.push({id,face,ready:!c.parents.length,reserve:c.reserve,blind:c.blind,gold:0,
                        parents:c.parents.map(j=>ids[j])});
            index.push(i);
        }
        // The visible reserve top is the only selectable card in each column.
        for (const [col,stack] of this.columns) {
            if (!visibleColumns.has(col)) {this.columns.delete(col);continue;}
            for (let j=stack.length-2;j>=0;j--) {
                shown.push({...stack[j],ready:false,reserve:true,blind:false,gold:0,
                            parents:stack.slice(j+1).map(t=>t.id)});
                index.push(-1);
            }
        }
        // An undo or a missed patch can obscure a known face. A memory can
        // extend a planning path behind a visible blocker, never start a click.
        const {shape,slots,live}=this.base.memory;
        for (const [id,c] of this.faces) {
            if (seen.has(id)) continue;
            let parents;
            if (this.complete) {
                const slot=slots.get(id);
                if (slot===undefined || !live[slot]) continue;
                parents=shape.blockers[slot].filter(p=>live[p]).map(p=>shape.sequence[p][0]);
            } else {
                if (!this.confirmed.has(id-1)) continue;
                parents=ids.filter((_,j)=>!cards[j].reserve&&!cards[j].parents.length&&
                    Math.abs(cards[j].x-c.x)<this.pitch*.86&&Math.abs(cards[j].y-c.y)<this.pitch*.86);
            }
            if (!parents.length||!parents.every(p=>seen.has(p))) continue;
            shown.push({id,face:c.face,parents,ready:false,reserve:false,blind:false,gold:0});
            index.push(-1);
            this.recalled++;
        }
        const n=shown.length+tray.length;
        const total=this.round.prior?.nodes.length??0;
        if (this.complete && total-this.cleared<n) this.forgetLayout();
        if (this.base.stock) {
            const bag=this.base.stock.slice();
            for (const f of tray) bag[f]--;
            for (const c of shown) if (c.face) bag[c.face]--;
            if (bag.some(x=>x<0)) this.base.stock=null;
        }
        if (!this.complete)
            this.base.memory.pressure=()=>partialScores(this.round,cards,index);
        // Until the first win this is only a phase estimate. Never claim that
        // the unseen set is empty based on an estimated number of positions.
        const active=this.complete?total-this.cleared:
            Math.max(n+1,Math.max(240,this.round.graph?.ix.size??0)-this.cleared);
        return {index,v:{cards:shown,tray,active,items:{...this.items},collected:0,
                         undo:this.lastPick?.id??null,lastUndo:this.lastUndo}};
    }
    decide(view,scores=null,sourceIndex=null) {
        if (this.pending) throw Error('previous action unconfirmed');
        this.paused=null;
        const {v,index}=this.observe(view);
        // Remembered or buried cards never get a label on a visible tile.
        this.scoreMode=null;
        const collect=scores && ((values,mode)=>{
            this.scoreMode=mode;
            v.cards.forEach((c,i)=>{
                const j=index[i];
                if(c.ready && j>=0) scores[sourceIndex ? sourceIndex[j] : j]=values[i]??null;
            });
        });
        const a=v.cards.some(c=>c.ready)||v.tray.length===7?this.policy.decide(v,collect):null;
        if (a===null) {this.paused=view;return null;}
        let action=a;
        if (typeof a==='number') {
            action=index[v.cards.findIndex(c=>c.id===a)];
            const c=view.cards[action];
            if (!c || c.parents.length || !c.face || v.tray.length>=7)
                throw Error('unobserved target');
            if (v.tray.length===6 && !this.items.revive && v.tray.filter(f=>f===c.face).length!==2) {
                this.paused=view;
                return null;
            }
        } else if (!this.items[a]) throw Error('item unavailable');
        this.pending={v,a,card:view.cards[action]};
        return action;
    }
    confirm() {
        if (!this.pending) throw Error('no pending action');
        const {v,a,card}=this.pending;
        this.pending=null;
        this.policy.record(v,a);
        this.lastUndo=null;
        if (typeof a==='number') {
            if (card.reserve) this.columns.get(Math.round(card.x/this.pitch)).pop();
            else {
                this.faces.delete(a);
                this.confirmed.delete(a-1);
                this.round.confirm(card);
            }
            const triple=v.tray.filter(f=>f===card.face).length===2;
            if (triple) {this.cleared+=3;this.totals[card.face]+=3;}
            this.lastPick=triple?null:{id:a,card};
        } else {
            this.items[a]=0;
            if (a==='shuffle') {
                this.faces.clear();
                this.confirmed.clear();
            } else if (a==='undo') {
                if (!this.lastPick) throw Error('undo without pick');
                const {id,card:c}=this.lastPick;
                this.lastUndo=id;
                if (c.reserve) {
                    const col=Math.round(c.x/this.pitch);
                    const column=this.columns.get(col)??[];
                    column.push({id,face:c.face});
                    this.columns.set(col,column);
                } else {
                    this.round.undo(c);
                    this.faces.set(id,c);
                }
                this.lastPick=null;
            } else {
                // Move-out and revival place one new card atop each column.
                for (const stack of this.columns.values()) if (stack.length) stack.push(null);
                this.lastPick=null;
            }
        }
    }
}
