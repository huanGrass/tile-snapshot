export function chooseTenth(v,a,scores){
    if(v.collected!==9 || v.tray.length!==6 || v.items.revive ||
        !v.cards.some(c=>c.ready && c.id===a && c.gold>0) ||
        v.tray.filter(f=>f===17).length===2)return a;
    let best=null, value=-Infinity;
    for(const [i,c] of v.cards.entries()){
        if(!c.ready||v.tray.filter(f=>f===c.face).length!==2)continue;
        const score=scores[i]??0;
        if(score>value){best=c.id;value=score;}
    }
    if(best!=null)return best;
    if(v.items.move_out)return 'move_out';
    if(v.items.undo && v.undo!=null)return 'undo';
    if(v.items.shuffle)return 'shuffle';
    return null;
}


const top=c=>c && !c.parents.length && !c.reserve;
const near=(c,q)=>Math.max(Math.abs(c.x-q.x),Math.abs(c.y-q.y));

// A stack is a path in eighths of a tile. Only measured offsets can enter
// map history. The coloured edge and its countdown belong to one attempt.
export function validPath(path){
    return Array.isArray(path) && path.length>=2 && path.length<=48 &&
        path.every((p,i)=>Array.isArray(p) && p.length===2 && p.every(Number.isSafeInteger) &&
            (i===0 ? p[0]===0 && p[1]===0 :
                Math.abs(p[0]-path[i-1][0])+Math.abs(p[1]-path[i-1][1])===1));
}
function visibleRow(c){
    const r=c.stack;
    if(!c.blind || !validPath(r?.path) || r.remaining!==r.path.length)return null;
    const bolts=Array.isArray(r.bolts)?r.bolts.filter(i=>Number.isInteger(i) && i>1 && i<=r.remaining):[];
    return {x:c.x,y:c.y,path:r.path,bolts,seen:true};
}
class Stacks {
    constructor(pitch,archive){
        this.pitch=pitch;
        this.rows=[];
        this.archive=archive??[];
        this.first=true;
    }
    observe(view){
        const next=[];
        for(const c of view.cards)if(top(c)){
            const old=this.rows.filter(r=>near(r,c)<this.pitch*.09);
            let row=visibleRow(c);
            if(!row && old.length===1)row={...old[0],seen:false};
            if(!row && this.first && c.blind){
                const saved=this.archive.filter(r=>near(r,c)<this.pitch*.10 && validPath(r.path));
                if(saved.length===1)row={x:c.x,y:c.y,path:saved[0].path,bolts:[],seen:false};
            }
            if(!row)continue;
            next.push({...row,top:c});
        }
        if(this.first){
            const measured=next.filter(r=>r.seen).map(({x,y,path})=>({x,y,path}));
            if(measured.length)this.archive=[...measured,...this.archive.filter(p=>
                !measured.some(m=>near(m,p)<this.pitch*.2))].slice(0,32);
            this.first=false;
        }
        this.rows=next;
    }
    confirm(a,c){
        if(a==='undo'){
            if(this.undo)this.rows=this.undo;
            this.undo=null;
        }else if(a==='shuffle'){
            this.rows=this.rows.map(p=>({...p,bolts:[]}));
            this.undo=null;
        }else if(c){
            this.undo=this.rows;
            this.rows=this.rows.flatMap(r=>{
                if(r.top!==c)return [r];
                if(r.path.length<=1)return [];
                const [u,w]=r.path[1];
                const path=r.path.slice(1).map(([x,y])=>[x-u,y-w]);
                return [{x:r.x+u*this.pitch/8,y:r.y+w*this.pitch/8,path,
                    bolts:r.bolts.filter(i=>i>2).map(i=>i-1),seen:false}];
            });
        }else this.undo=null;
    }
    status(){
        return this.rows.slice().sort((p,q)=>p.x-q.x).map(r=>({
            x:r.x,remaining:r.path.length,bolt:r.bolts[0]??null,measured:r.seen
        }));
    }
}

export class GoldMemory {
    constructor(round,pitch,archive){
        this.stacks=new Stacks(pitch,archive);
        this.startedComplete=!!round.slots;
        this.taken=[];
        this.pitch=pitch;

        this.after=false;
    }
    confirm(action,c){
        this.stacks.confirm(action,c);
        if(this.after && c && !c.reserve)
            this.local=this.local.filter(t=>near(t,c)>.1*this.pitch && !t.parents.some(p=>near(p,c)<.1*this.pitch));
        if(action==='undo'){
            this.taken.pop();
        }else if(c)this.taken.push(c);
    }
    reward(old,now,timer){
        this.confirm(1,timer);
        this.after=true;
        // Recheck the surrounding structure after the random removal.
        // A card can only survive if its position, face, and visible
        // blockers are still consistent. Do not transfer game IDs.
        this.local=[];
        const match=new Map();
        for(const [i,t] of old.cards.entries()){
            if(t===timer||t.reserve||t.blind)continue;
            const found=now.cards.filter(c=>!c.reserve&&!c.blind&&c.face===t.face&&near(t,c)<this.pitch*.1);
            if(found.length!==1)continue;
            const c=found[0];
            if(t.parents.some(p=>!match.has(p)))continue;
            if(c.parents.length!==t.parents.length || !c.parents.every(p=>t.parents.some(q=>match.get(q)===now.cards[p])))continue;
            match.set(i,c);
        }
        for(const c of match.values()){
            const parents=c.parents.map(p=>now.cards[p]);
            this.local.push({x:c.x,y:c.y,parents});
        }

        this.stacks.rows=[];this.stacks.undo=null;
    }
    observe(view,index){
        this.cards=index.map(i=>view.cards[i]);
        this.stacks.observe(view);
    }
    preview(v){
        if(v.collected>=10 || !this.stacks.rows.length)return v;
        let cards;
        for(const row of this.stacks.rows){
            if(row.bolts[0]!==2 || !row.seen)continue;
            const i=this.cards.indexOf(row.top),top=v.cards[i];
            if(!top?.ready || top.reserve)continue;
            // Only for evaluating the next exposure. This is never returned
            // as a clickable card, counted as collected or put in the map.
            cards??=v.cards.slice();
            cards.push({id:-1000000-i,face:17,ready:false,parents:[top.id],reserve:false,blind:true,gold:0});
        }
        return cards?{...v,cards}:v;
    }
    lastChance(v){
        // One unconfirmed reveal is a last resort. Never assume it clears
        // the tray, and never suggest a seventh tile on that assumption.
        if(v.tray.length!==5 || Object.values(v.items).some(Boolean))return null;
        const pairs=new Set(v.tray.filter(f=>v.tray.indexOf(f)!==v.tray.lastIndexOf(f)));
        let best=null,value=0;
        for(const [i,c] of v.cards.entries()){
            if(!c.ready || c.reserve || c.id===v.lastUndo)continue;
            const t=this.cards[i], stack=this.stacks.rows.find(p=>p.top===t);
            if(!t || stack?.bolts.includes(2))continue;
            const known=v.cards.some(p=>!p.ready && p.parents.length===1 && p.parents[0]===c.id);
            if(known)continue;
            const copies=pairs.size+Number(v.tray.includes(c.face));
            const repeats=this.taken.filter(p=>!p.reserve && near(t,p)<.12*this.pitch).length;
            const evidence=stack?.path.length>1?2:repeats>=2?1:0;
            const score=evidence*copies;
            if(score>value){best=c.id;value=score;}
        }
        return best;
    }
    adjust(v,scores){
        while(scores.length<v.cards.length)scores.push(0);
        for(const [i,t] of this.cards.entries()){
            if(!t || t.reserve)continue;
            if(t.blind){
                const row=this.stacks.rows.find(r=>r.top===t);
                const left=row?.path.length??t.rim?.count;
                if(left && !this.after)scores[i]=Math.max(scores[i],Math.sqrt(left-1)+.2*(left-1));
                const next=row?.bolts[0];
                if(next && v.collected<10)scores[i]+=(v.collected>=7?5:2)/(next-1);
            }else if(this.after){
                const inherited=this.local.filter(u=>u.parents.some(p=>near(t,p)<.1*this.pitch)).length;
                scores[i]=Math.max(scores[i],Math.min(inherited,4));
            }
        }
        return scores;
    }
}
