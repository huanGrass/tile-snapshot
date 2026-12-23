import {inferUnderlay} from './snapshot_projection.mjs';

function ordinaryBoard(player,input) {
    return (input.rules==null || input.rules==='auto' || input.rules==='ordinary') &&
        !player.session.world.colors.known.size && !player.history.original?.layout &&
        !player.history.original?.world?.colors?.length &&
        !input.cards.some(c=>c.marked || c.gold || c.face>16);
}

function nextFrame(input, cards, tray, pick) {
    return {cards, tray, items:{...input.items}, rules:input.rules, pitch:input.pitch,
        spent:[], colorFaces:input.colorFaces, undoFace:tray.length<input.tray.length ? null : pick.face,
        pendingShuffle:false};
}

// The planner only receives the current observation and confirmed history.
// Cache one four-cell underlay per previously lifted position, never its face.
const P=512;
const tiles=id=>{const s=Math.floor(id/P);return [s,s+4,s+4*P,s+4*P+4]};
function depths(cs){
 const d=[];
 for(const c of cs)d.push(c.parents.length?1+Math.max(...c.parents.map(p=>d[p])):0);
 return d;
}
function grid(input,round) {
 const surface=new Map(),at=new Map(),keys=[];
 input.cards.forEach((c,i)=>{
    if(c.reserve || c.blind)return;
    const id=round.id(c);
    at.set(id,i);keys[i]=id;
    for(const k of tiles(id))if(!surface.has(k))surface.set(k,id);
 });
 return {surface,at,keys,depth:depths(input.cards)};
}
// Preserve the order among surviving tops when the reader appends marked
// tiles separately. Match its row order on the other layers.
const pos=(a,b)=>a.y-b.y || a.x-b.x;
function project(input,i,g,surface,mark){
 const cells=Array.from(input.cards,(_,n)=>n).filter(n=>i!==n);
 const cs=input.cards;
 const ps=new Map();
 for(const n of cells){
    const c=cs[n];
    if(c.blind||c.reserve||!c.parents.length){ps.set(n,[]);continue;}
    const set=new Set();
    for(const k of tiles(g.keys[n])){
      const p=g.at.get(surface.get(k));
      if(p==null)return {why:'missing'};
      if(p!==n)set.add(p);
    }
    if(!set.size && !mark.has(g.keys[n]))return {why:'marker'};
    const parents=c.parents.filter(p=>set.delete(p));
    ps.set(n,parents.concat([...set]));
 }
 const ordered=[],remap=new Map();
 const add=n=>{remap.set(n,ordered.length);ordered.push(n)};
 const layer=()=>cells.filter(n=>!remap.has(n)&&!cs[n].reserve&&ps.get(n).every(p=>remap.has(p))).sort((a,b)=>pos(cs[a],cs[b]));
 const ready=layer();
 const previous=cells.filter(n=>!cs[n].reserve&&!cs[n].parents.length);
 if(previous.some((n,j)=>j&&pos(cs[previous[j-1]],cs[n])>0)){
    ready.sort((a,b)=>Number(!!(cs[a].marked||mark.get(g.keys[a])))-
        Number(!!(cs[b].marked||mark.get(g.keys[b])))||pos(cs[a],cs[b]));
 }
 ready.forEach(add);
 cells.filter(n=>cs[n].reserve).forEach(add);
 for(let j=0;j<4;j++)layer().forEach(add);
 if(ordered.length!==cells.length)return {why:'depth'};
 const updated=depths(ordered.map(n=>({parents:ps.get(n).map(p=>remap.get(p))})));
 if(ordered.some((n,j)=>g.depth[n]===4&&updated[j]!==4))return {why:'depth'};
 return {cards:ordered.map(n=>{
    const c=cs[n],parents=ps.get(n).map(p=>remap.get(p));
    const card={...c,parents};
    if(!parents.length&&c.parents.length&&mark.get(g.keys[n]))card.marked=true;
    return card;
 })};
}

// The only persisted facts are the occurrence keys below a lifted tile
// and whether each seen top had a rotating frame. No deal-specific faces.
const validKey=k=>Number.isSafeInteger(k)&&k>=0&&k<P**3;
export class RevealBook {
 constructor(data){
    this.cache=new Map();
    this.mark=new Map();
    if(!Array.isArray(data)||data.length>2048)return;
    for(const row of data){
        if(!Array.isArray(row))continue;
        const [id,marked,below]=row;
        if(!validKey(id)||typeof marked!=='boolean')continue;
        this.mark.set(id,marked);
        if(below===false || (Array.isArray(below)&&below.length===4&&
            below.every(k=>k===null||validKey(k))))this.cache.set(id,below);
    }
 }
 snapshot(){
    return Array.from(this.mark,([id,m])=>[id,m,this.cache.get(id)??null]);
 }
 observe(round,view,pick){
    const g=grid(view,round);
    for(const [id,i] of g.at){
        const c=view.cards[i];
        if(!c.parents.length)this.mark.set(id,!!c.marked||this.mark.get(id)===true);
    }
    if(!pick||pick.blind||pick.reserve)return;
    const id=round.picks.at(-1);
    if(!validKey(id))return;
    this.mark.set(id,!!pick.marked||this.mark.get(id)===true);
    const below=tiles(id).map(k=>g.surface.get(k)??null);
    if(below.includes(null)&&g.depth.some(d=>d>=4))return;
    const old=this.cache.get(id);
    // A disagreement disqualifies this site from lookahead on later rounds.
    if(old===false || (old&&old.some((k,i)=>k!==below[i])))this.cache.set(id,false);
    else this.cache.set(id,below);
 }
 predict(player,input,i,count,prefix){
   const c=input.cards[i],r=player.round,g=grid(input,r);
   const id=g.keys[i];
   if(count>=5)return {why:'cap'};
   const tray=insert(input.tray,c.face);
   if(tray.length<input.tray.length && (player.history.prior || !ordinaryBoard(player,input)))
       return {why:'triple'};
   if(tray.length>=7)return {why:'full'};
   if(c.blind)return {why:'blind'};
   let cards;
   if(c.reserve){
     const col=player.session.columns.get(Math.round(c.x/input.pitch));
     if(col?.length!==1)return {why:'stack'};
     cards=input.cards.filter((_,n)=>n!==i).map(t=>({...t,parents:t.parents.map(p=>p>i?p-1:p)}));
   }else{
     // A conflicting observation (false) must never be replaced by an inference.
     // A partial map can still use the visible corners of a previously unseen top.
     let below=this.cache.get(id);
     const inferred=below===undefined && ordinaryBoard(player,input);
     if(inferred){
         const underlay=inferUnderlay(input,i);
         if(!underlay)return {why:'unseen'};
         below=underlay.cover.map(j=>j===null ? null : g.keys[j]);
         if(below.includes(undefined))return {why:'missing'};
         if(underlay.choices)
             return alternatives(player,input,i,g,below,underlay,tray,prefix) ?? {why:'disagree'};
     }
     if(!below)return {why:'unseen'};
     const unseen=[...new Set(below.filter(k=>k!=null&&!g.at.has(k)))];
     const surface=new Map(g.surface);
     tiles(id).forEach((k,t)=>surface.set(k,below[t]));
     if(unseen.length){
       if(unseen.length>1)return {why:'multiple'};
       const k=unseen[0],a=Math.floor(id/P),b=Math.floor(k/P);
       const pt={x:Math.round(c.x+(b%P-a%P)*input.pitch/8),
                 y:Math.round(c.y+(Math.floor(b/P)-Math.floor(a/P))*input.pitch/8)};
       if(this.mark.get(k)!==false||player.session.world.colors.known.has(k))return {why:'unverified'};
       const repeat=pt.x===c.x&&pt.y===c.y;
       if(r.id(pt)+Number(repeat)!==k)return {why:'differentLayer'};
       if(player.session.faces.has(k+1))return {why:'seenFace'};
       const stub={...pt,face:0,blind:false,reserve:false,parents:[i]};
       const g2={...g,keys:g.keys.slice(),at:new Map(g.at)};
       g2.keys[input.cards.length]=k;
       g2.at.set(k,input.cards.length);
       const scene=project({...input,cards:[...input.cards,stub]},i,g2,surface,this.mark);
       if(!scene.cards)return scene;
       const n=scene.cards.findIndex(t=>!t.face);
       if(n<0)throw Error('missing stub');
       if(repeat&&!scene.cards[n].parents.length)return {why:'ambiguous'};
       const shot=nextFrame(input,scene.cards,tray,c);
       return consensus(player,shot,n,prefix)??{why:'disagree'};
     }
     let mark=this.mark;
     if(inferred){
       mark=new Map(mark);
       for(const k of below)if(k!=null&&!mark.has(k))mark.set(k,false);
     }
     const result=project(input,i,g,surface,mark);
     if(!result.cards)return result;
     cards=result.cards;
   }
   return {next:nextFrame(input,cards,tray,c)};
 }
}
// Branch from a partial, non-gold memory after a pending pick.
// All trial state is isolated. A probe can never update the saved map.
const copy=(obj,fields={})=>Object.assign(Object.create(Object.getPrototypeOf(obj)),obj,fields);
const forkGraph=x=>!x?x:copy(x,{removed:x.removed.slice(),mass:x.mass.slice(),height:x.height.slice(),reveals:x.reveals.slice()});
function fork(base){
 const s=base.session,w=s.world,t=base.round;
 if(s.complete||s.activeGold)throw Error('unsupported');
 const round=copy(t,{counts:new Map(t.counts),picks:t.picks.slice(),graph:forkGraph(t.graph)});
 const history=copy(base.history,{round,trace:base.history.trace.slice(),
   corners:new Map([...base.history.corners].map(([k,v])=>[k,new Set(v)])),
   book:new RevealBook(base.history.book.snapshot()),draft:null,
   save(data){this.draft=data;}
 });
 const side=w.sides&&copy(w.sides,{rows:w.sides.rows.map(p=>({...p,book:{...p.book,samples:p.book.samples.slice()},measured:new Set(p.measured)}))});
 if(side)side.last=side.rows[w.sides.rows.indexOf(w.sides.last)]??null;
 const world=copy(w,{history,round,sides:side,original:t.graph===w.original?round.graph:forkGraph(w.original),
   progress:{...w.progress},limits:new Map(w.limits),colors:copy(w.colors,structuredClone(w.colors))});
 const m=s.base.memory;
 const session=copy(s,{round,world,items:{...s.items},base:copy(s.base,{memory:copy(m,{slots:new Map(m.slots),lastBoardPick:new Map(m.lastBoardPick),live:m.live.slice()})}),
   faces:new Map(s.faces),confirmed:new Set(s.confirmed),columns:new Map([...s.columns].map(([k,v])=>[k,v.slice()])),totals:s.totals.slice()});
 session.resume(s.lastPick,false);
 return copy(base,{session,history,round,offer:null,intermediate:null});
}
function consensus(base,shot,n,prefix){
 const trial=fork(base);
 const tile=shot.cards[n];
 const order=[...new Set([...shot.tray, ...shot.cards.filter(c=>!c.parents.length&&c!==tile).map(c=>c.face),...Array.from({length:16},(_,i)=>i+1)])];
 if(order.length!==16)throw Error('face set');
 tile.face=order[0];
 const first=trial.advise(shot);
 if(!first || first.index==null || first.risk || first.issue || first.item || !first.learning || trial.history.pendingReveal!=null)return null;
 const selected=first.index;
 const target=shot.cards[selected];
 if(selected===n||!prefix.some(c=>c.face===target.face&&c.x===target.x&&c.y===target.y&&c.reserve===target.reserve))return null;
 const s=trial.session,{v,index}=s.observation;
 const id=v.cards[index.indexOf(selected)].id;
 const alt=index.indexOf(n);
 if(alt<0||s.complete||s.activeGold)throw Error('invalid fork');
 // Only this new, ordinary face differs. The cross-round layer graph, tray,
 // history and colour membership do not depend on it. Re-run the full choice,
 // including the guard, with each face. End the batch after this extra pick.
 for(const f of order.slice(1)){
   tile.face=f;
   v.cards[alt].face=f;
   if(s.policy.decide(v,()=>{})!==id)return null;
 }
 tile.face=0;
 return {next:shot,force:selected,unknown:n};
}

function insert(tray,face){
    if(tray.filter(f=>f===face).length===2)return tray.filter(f=>f!==face);
    const hand=tray.slice(), i=hand.indexOf(face);
    hand.splice(i<0?hand.length:i+1,0,face);
    return hand;
}
const same=(a,b)=>a.length===b.length && a.every((x,i)=>x===b[i]);
const sameCard=(a,b)=>a.x===b.x&&a.y===b.y&&a.face===b.face&&!!a.reserve===!!b.reserve;
const verifiedHistory=game=>game.history?.book && game.history.file && !game.history.issue &&
    game.history.pendingReveal==null && !game.session.complete && game.round.site;
const eligible=game=>verifiedHistory(game) && !game.session.seenGold && !game.session.activeGold;

// Returns indices on the original screenshot only. A future top is never
// labelled until it is actually clickable. No lookahead changes live state.
export function plan(game,input,result){
    if(!input.batch || !eligible(game) || result.index==null || result.outOfSync ||
       !result.learning || result.item || result.risk || input.cards.some(c=>!c.face))return null;
    const steps=[],start=input.cards, prefix=start.filter(c=>!c.parents.length);
    let trial=game, shot=input, index=result.index, unknown=null;
    while(steps.length<5 && index!=null){
        const c=shot.cards[index];
        const original=start.findIndex(k=>!k.parents.length&&sameCard(c,k));
        if(original<0 || steps.some(s=>s.index===original))break;
        const tray=insert(shot.tray,c.face);
        // A win can replace the board immediately. Keep a confirmed
        // checkpoint before clearing the last visible tile.
        if(steps.length && !tray.length && shot.cards.length===1)break;
        // Leave the decision about a seventh tile and revival to the user.
        if(tray.length>=7)break;
        steps.push({index:original,before:shot,choice:index,tray,unknown});
        if(unknown!=null || steps.length>=5 || c.blind)break;
        const p=trial.history.book.predict(trial,shot,index,steps.length,prefix);
        if(!p.next)break;
        shot=p.next;
        if(p.force!=null){
            index=p.force;
            unknown=p.unknown;
            continue;
        }
        if(trial===game)trial=fork(game);
        const advice=trial.advise(shot);
        if(!advice || !eligible(trial) || advice.risk || advice.usedItem ||
           !sameCard(c,trial.picked??{}))break;
        index=advice.index;
    }
    return steps.length>=2 ? steps : null;
}

// A predicted intermediate view may omit a newly exposed top. Restore it
// only if the final still actually contains it and the preceding pick was
// the last overlapping blocker. Do not invent hidden faces or timer states.
function addLateTop(before, input, previous) {
    const pitch=input.pitch;
    if(previous.blind || previous.reserve || previous.marked)return;
    const overlaps=(a,b)=>Math.max(Math.abs(a.x-b.x),Math.abs(a.y-b.y))<.85*pitch;
    const candidates=input.cards.filter(c=>{
        if(c.parents.length || c.reserve || c.blind || c.marked || !(c.face>=1 && c.face<=16))return false;
        const dx=Math.abs(c.x-previous.x)/pitch, dy=Math.abs(c.y-previous.y)/pitch;
        if(Math.max(dx,dy)<.37 || Math.max(dx,dy)>.63 ||
           [dx,dy].some(d=>d>.12 && d<.38))return false;
        return !before.cards.some(t=>!t.reserve && overlaps(c,t));
    });
    if(candidates.length!==1)return;
    const at=before.cards.findIndex(c=>c.parents.length);
    const index=at<0 ? before.cards.length : at;
    for(const c of before.cards)
        c.parents=c.parents.map(p=>p>=index?p+1:p);
    before.cards.splice(index,0,structuredClone(candidates[0]));
    return candidates[0];
}

// The corner projection can both miss a top and
// uncover one too soon. Replay the offered picks with only observed tops.
// Keep untouched branches, dropping speculative descendants of each pick.
function observedFrame(steps,count,input){
    const start=steps[0].before;
    const removed=new Set(steps.slice(0,count).map(step=>step.index));
    const picks=[...removed].map(i=>start.cards[i]);
    const distance=(a,b)=>Math.max(Math.abs(a.x-b.x),Math.abs(a.y-b.y))/input.pitch;
    const kept=[],indices=new Map();
    for(const [i,c] of start.cards.entries()){
        if(removed.has(i) || c.parents.some(p=>!indices.has(p)))continue;
        indices.set(i,kept.length);
        kept.push({...c,parents:c.parents.map(p=>indices.get(p))});
    }
    const tops=kept.filter(c=>!c.parents.length && !c.reserve);
    const added=[];
    for(const c of input.cards){
        if(c.parents.length || c.reserve || c.blind || c.marked || c.gold)continue;
        if(!picks.some(p=>distance(p,c)<.85))continue;
        if(tops.some(t=>distance(t,c)<.85))continue;
        if(picks.some(p=>distance(p,c)<.1 && p.face===c.face))return;
        added.push(c);
    }
    // Insert before the dim layers and shift their parent references.
    const at=kept.findIndex(c=>c.parents.length);
    if(at<0)kept.push(...added);
    else{
        for(const c of kept)c.parents=c.parents.map(p=>p>=at?p+added.length:p);
        kept.splice(at,0,...added);
    }
    return nextFrame(steps[count-1].before,kept,steps[count-1].tray,picks.at(-1));
}

// Match any completed prefix in a disposable session. The intermediate
// observations and the final still must ALL pass the normal single-step
// checks before a single map write can be made.
function match(game,input,steps,reconcile=false){
    const trial=fork(game),events=[];
    const last=steps.at(-1),target=last.before.cards[last.choice];
    const revealed=new Map();
    const observed=reconcile && ordinaryBoard(game,input) &&
        steps.every(s=>!s.before.cards[s.choice].reserve && !s.before.cards[s.choice].blind);
    for(let j=1;j<steps.length;j++){
        const step=!observed && steps[j].unknown?.variants?resolve(steps[j],input):steps[j];
        if(!step)return;
        const before=observed ? observedFrame(steps,j,input) : structuredClone(step.before);
        if(!before)return;
        if(!observed && step.unknown!=null){
            const tile=before.cards[step.unknown];
            const found=input.cards.filter(c=>!c.reserve&&!c.blind&&!c.marked&&
                Math.max(Math.abs(c.x-tile.x),Math.abs(c.y-tile.y))<.10*input.pitch);
            if(found.length!==1 || !(found[0].face>=1 && found[0].face<=16))return;
            tile.face=found[0].face;
        }
        if(reconcile && !observed){
            // Rebuild every skipped frame. A top exposed by an earlier
            // pick must still be present until the final screenshot.
            for(const [previous,top] of revealed){
                if(addLateTop(before,input,previous)!==top)return;
            }
            const prior=steps[j-1];
            const pick=prior.before.cards[prior.choice];
            const top=addLateTop(before,input,pick);
            if(top)revealed.set(pick,top);
            if(j===steps.length-1 && !revealed.size)return;
        }
        const r=trial.advise(before);
        // New information can change the ranking. The next transition
        // still has to prove the player took the original numbered pick.
        if(!r || !eligible(trial) || (!observed && !revealed.size && r.index!==step.choice) ||
           !sameCard(trial.picked??{},steps[j-1].before.cards[steps[j-1].choice]))return;
        events.push(before);
    }
    const result=trial.advise(input);
    // The final, real frame may be the first one to show a lightning
    // tile or its counter. Finish checking the old offer, then switch to
    // single picks. Never start or extend a batch in gold mode.
    if(!result || !verifiedHistory(trial) || !result.learning || result.issue ||
        result.usedItem || !sameCard(trial.picked??{},target) ||
        trial.steps!==game.steps+steps.length)return;
    return {trial,events,result};
}

// At the opening two distinct tray faces establish the order even when
// the second click differed from the suggestion after a rejected first shot.
function openingPair(game,input){
    const start=game.frame.view;
    if(game.steps || start.tray.length || input.tray.length!==2 ||
       input.tray[0]===input.tray[1] || !ordinaryBoard(game,input) ||
       input.cards.some(c=>c.reserve))return;
    const missing=start.cards.filter(c=>!c.parents.length && !input.cards.some(n=>
        !n.parents.length && Math.max(Math.abs(n.x-c.x),Math.abs(n.y-c.y))<.1*input.pitch));
    if(missing.length!==2 || missing.some(c=>c.blind || c.reserve))return;
    const steps=[];
    for(const face of input.tray){
        const pick=missing.find(c=>c.face===face);
        if(!pick)return;
        const index=start.cards.indexOf(pick);
        steps.push({before:start,index,choice:index,tray:input.tray.slice(0,steps.length+1)});
    }
    return match(game,input,steps,true);
}

export function checkBatch(game,input){
    if(!game.frame || !eligible(game) || input.victory || input.confirmPick!=null ||
       input.spent?.length || Math.abs(input.pitch-game.session.pitch)>4)return null;
    const choices=[];
    for(let n=2;n<=(game.offer?.length??0);n++){
        if(!same(game.offer[n-1].tray,input.tray))continue;
        const steps=game.offer.slice(0,n);
        const candidate=match(game,input,steps) ?? match(game,input,steps,true);
        if(candidate)choices.push(candidate);
    }
    if(!choices.length)return openingPair(game,input)??null;
    return choices.length===1?choices[0]:null;
}

export function commitBatch(game,checked){
    const {trial,events,result}=checked;
    const h=trial.history;
    // Write only the final verified state. If writing fails the caller
    // retains the old session and can retry the very same screenshot.
    delete h.save;
    if(Object.hasOwn(game.history,'save'))h.save=game.history.save;
    // A batch of reserve-only picks changes the tray but not the map.
    if(h.draft)h.save(h.draft);
    delete h.draft;
    Object.assign(game,trial,{intermediate:events});
    return {...result,accepted:events.length+1,
        beforeLast:{cards:events.at(-1).cards,tray:events.at(-1).tray}};
}

// Last step only. Evaluate an empty gap and all feasible placements, including
// repeats at the lifted coordinate. All hidden faces must agree on the same top.
function alternatives(base,input,i,g,empty,underlay,tray,prefix){
 const cs=input.cards, origin=cs[i];
 if(g.depth.some(d=>d>=4))return;
 const cell=tiles(g.keys[i]), r=base.round;
 const probes=underlay.missing.map(k=>[
     origin.x+(k%2?1:-1)*input.pitch/4, origin.y+(k>1?1:-1)*input.pitch/4
 ]);
 const variants=[];
 const mark=new Map(base.history.book.mark);
 for(const k of empty)if(k!=null&&!mark.has(k))mark.set(k,false);
 let target;
 for(const xy of [null,[0,0],...underlay.choices]){
   const surface=new Map(g.surface);
   let view=input,temp=g,pt=null;
   if(xy){
     pt={x:Math.round(origin.x+xy[0]*input.pitch/2),y:Math.round(origin.y+xy[1]*input.pitch/2)};
     const id=r.id(pt)+Number(!xy[0]&&!xy[1]);
     if(g.at.has(id)||base.session.faces.has(id+1)||base.session.world.colors.known.has(id))return;
     temp={...g,keys:[...g.keys],at:new Map(g.at)};
     temp.keys[cs.length]=id;temp.at.set(id,cs.length);
     view={...input,cards:[...cs,{...pt,face:0,blind:false,reserve:false,parents:[i]}]};
     mark.set(id,false);
   }
   cell.forEach((k,j)=>surface.set(k,empty[j]??temp.keys[cs.length]??null));
   const projected=project(view,i,temp,surface,mark);
   if(!projected.cards)return;
   const shot=nextFrame(input,projected.cards,tray,origin);
   const j=shot.cards.findIndex(c=>!c.face);
   let choice;
   if(!pt){
     const a=fork(base).advise(shot);
     if(!a||a.index==null||!a.learning||a.risk||a.issue||a.item)return;
     choice=a.index;
     target=shot.cards[choice];
     if(!prefix.some(c=>sameCard(c,target)) || insert(tray,target.face).length>=7)return;
   }else{
     if(j<0||!shot.cards[j].parents.length)return;
     const answer=consensus(base,shot,j,prefix);
     if(!answer||!sameCard(target,shot.cards[answer.force]))return;
     choice=answer.force;
   }
   variants.push({pt,shot,j,choice});
 }
 return {next:variants[0].shot,force:variants[0].choice,unknown:{probes,variants}};
}
// A second pick cannot cover the first one's footprint. Verify every
// predicted gap on the actual next screenshot before replaying the batch.
function resolve(step,input){
    const {probes,variants}=step.unknown, pitch=input.pitch;
    const hits=probes.map(([x,y])=>input.cards.find(c=>!c.reserve && !c.blind &&
        Math.max(Math.abs(c.x-x),Math.abs(c.y-y))<pitch*.5));
    const tile=hits[0];
    if(hits.some(other=>other!==tile))return;
    if(tile && (tile.marked || !(tile.face>=1 && tile.face<=16)))return;
    const found=variants.filter(({pt})=>tile ?
        pt && Math.max(Math.abs(pt.x-tile.x),Math.abs(pt.y-tile.y))<pitch*.1 : !pt);
    if(found.length!==1)return;
    const {shot,j,choice}=found[0];
    const before=structuredClone(shot);
    if(tile)before.cards[j].face=tile.face;
    return {...step,before,choice,unknown:null};
}
