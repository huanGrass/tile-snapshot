// Manual play. A suggestion has no effect until the next stable observation
// identifies a unique transition of the board, reserve and tray together.
import {OpeningSession} from './screen_opening.mjs';
import {ScreenRound} from './screen_memory.mjs';
import {undoSingle} from './supply_undo_single.mjs';

const same = (a,b) => a.length===b.length && a.every((f,i)=>f===b[i]);
const tops = view => view.cards.filter(c=>!c.parents.length);
const reserve = view => view.cards.filter(c=>c.reserve).map(c=>c.face).sort();

function insert(tray,face) {
    const i=tray.indexOf(face);
    if (i<0) return [...tray,face];
    if (tray.lastIndexOf(face)!==i) return tray.filter(f=>f!==face);
    return [...tray.slice(0,i+1),face,...tray.slice(i+1)];
}

export function transfer(tray,input) {
    if (tray.length<3 || !same(tray.slice(3),input.tray) ||
        !same(tray.slice(0,3).sort(),reserve(input))) return null;
    return tray.length===7 ? 'revive' : 'move_out';
}

export class ManualSession extends OpeningSession {
    resume(previous,pendingShuffle) {
        this.lastPick=previous;
        this.policy=undoSingle(this.base,{preferStack:true,previous,pendingShuffle});
    }
    observe(view) {
        // Keep the exact IDs given to the policy, even if it suggested an
        // item, declined to pick, or the player chose a different column.
        this.observation=super.observe(view);
        return this.observation;
    }
    forgetLayout() {
        throw Error('剩余牌数与模板不符');
    }
    commit(card,item,hand) {
        const {v,index}=this.observation;
        if (card) {
            const a=v.cards[index.indexOf(card.index)].id;
            this.pending={v,a,card:card.value};
            this.confirm();
        }
        if (item) {
            // Reviving can hide the entire intermediate seven-tile frame.
            this.pending={v:card ? {...v,tray:hand} : v,a:item};
            this.confirm();
        }
    }
}

export class HintSession {
    constructor(input,history=null,Player=ManualSession) {
        this.history=history;
        this.round=history?.round ?? new ScreenRound(input,input.pitch,new Map());
        this.matched=!!this.round.slots;
        this.session=new Player(this.round,input.pitch,{items:input.items});
        this.steps=0;
        this.beforePick=null;
        this.picked=null;
    }

    exposedFrame(pick,top,visible) {
        // A lower rotating tile can cover the upper one's orange foot.
        // Only the immediately adjacent, aligned, verified frame qualifies.
        const pitch=this.session.pitch;
        return !!(pick?.marked && top.marked && !pick.reserve && !top.reserve &&
            Math.abs(top.x-pick.x)<.10*pitch && Math.abs(pick.y-top.y-pitch)<.08*pitch &&
            !visible.some(c=>c!==top && !c.reserve &&
                Math.max(Math.abs(c.x-top.x),Math.abs(c.y-top.y))<.85*pitch));
    }

    project(input,pick=null,item=null,confirmedRepeat=false) {
        const {round,session}=this;
        const pitch=session.pitch;
        const restored=item==='undo' ? session.lastPick.card : null;
        let frame;
        if (this.matched) {
            const taken=new Set(round.taken);
            if (pick && !pick.reserve) taken.add(pick.slot);
            if (restored && !restored.reserve) taken.delete(restored.slot);
            frame=round.project({...input,pitch},taken);
        } else {
            frame={view:input,index:input.cards.map((_,i)=>i)};
        }
        if (!frame || !this.frame) return frame;
        const near=(a,b,margin)=>Math.max(Math.abs(a.x-b.x),Math.abs(a.y-b.y))<pitch*margin;
        const at=(a,b)=>{
            if (a.reserve || b.reserve)
                return a.reserve && b.reserve && Math.round(a.x/pitch)===Math.round(b.x/pitch);
            return this.matched ? a.slot===b.slot : near(a,b,.10);
        };
        const old=tops(this.frame.view);
        const now=tops(frame.view);
        const moved=item==='revive' || item==='move_out';
        if (!this.matched && !pick && !restored && !moved && old.length!==now.length) return null;
        // Every surviving top must match. Only a verified triple in a
        // compatible ruleset can explain a change at a surviving position.
        for (const c of old) {
            if (c===pick || (c.reserve ? moved : item==='shuffle')) continue;
            if (restored && !restored.reserve && !c.reserve &&
                (this.matched ? round.slots[c.slot][3].includes(restored.slot) : near(c,restored,.96))) continue;
            if (restored && at(c,restored)) continue;
            if (!now.some(n=>at(n,c) && (n.face===c.face ||
                this.mayRecolor?.(c,n,pick,item,input)))) return null;
        }
        if (restored && !now.some(c=>at(c,restored) && c.face===restored.face)) return null;
        if (!moved && now.some(c=>c.reserve && !old.some(p=>at(p,c)) &&
            !(restored?.reserve && at(restored,c)))) return null;
        if (!this.matched && pick && !pick.reserve) {
            // With no depth map we need visible evidence of removal. New
            // board tops can only be exposed within the picked tile's span.
            if (!confirmedRepeat && now.some(c=>at(c,pick) && c.face===pick.face)) return null;
            if (now.some(c=>!c.reserve && !near(c,pick,1) && !old.some(p=>at(p,c)) &&
                !this.exposedFrame(pick,c,now) &&
                !(c.marked && this.history?.pendingReveal===session.token(c)-1))) return null;
        }
        return frame;
    }

    transition(input) {
        this.repeatChoices=[];
        if (!this.frame) return {frame:this.project(input)};
        const previous=this.frame.view;
        const {tray}=previous;
        if (same(tray,input.tray)) {
            const item=input.spent?.includes('shuffle') ? 'shuffle' : null;
            return {frame:this.project(input,null,item),item};
        }
        // A shuffle changes symbols on the board but the last unpaired
        // pick can still be undone. Verify its return against the new board.
        const restored=this.session.lastPick?.card;
        if (restored && !this.beforePick && input.spent?.includes('undo')) {
            const hand=tray.slice(),i=hand.lastIndexOf(restored.face);
            if(i<0)return null;
            hand.splice(i,1);
            if(!same(hand,input.tray))return null;
            const frame=this.project(input,null,'undo');
            if(!frame)return null;
            const old=tops(previous);
            for(const c of tops(frame.view)){
                if(![...old,restored].some(n=>n.face===c.face && n.reserve===c.reserve &&
                   Math.max(Math.abs(n.x-c.x),Math.abs(n.y-c.y))<this.session.pitch*.1))return null;
            }
            return {frame,item:'undo'};
        }
        if (this.beforePick && this.session.lastPick && same(this.beforePick.tray,input.tray)) {
            const prior=tops(this.beforePick), visible=tops(input);
            const margin=this.session.pitch*.13;
            if (prior.length!==visible.length || !prior.every(c=>visible.some(n=>
                c.face===n.face && c.reserve===n.reserve &&
                Math.max(Math.abs(c.x-n.x),Math.abs(c.y-n.y))<margin))) return null;
            return {frame:this.project(input,null,'undo'),item:'undo'};
        }
        const moved=transfer(tray,input);
        if (moved) return {frame:this.project(input,null,moved),item:moved};
        if (tray.length>=7) return null;
        const matches=[];
        for (const [index,value] of previous.cards.entries()) {
            if (value.parents.length) continue;
            const hand=insert(tray,value.face);
            const item=hand.length===tray.length+1 ? transfer(hand,input) : null;
            if (!item && !same(hand,input.tray)) continue;
            const frame=this.project(input,value,item);
            if (frame) matches.push({frame,card:{index,value},item,hand});
        }
        // Two identical tiles in one column leave the same visible face.
        // Only accept the player's selection if *every* other check passes.
        const revival=tray.length===6 && input.spent?.length===1 && input.spent[0]==='revive';
        if(this.allowRepeatPrompt && !this.matched && (!input.spent?.length || revival) &&
           matches.every(m=>m.card.value.reserve && !m.item)){
            const repeats=[];
            for(const [index,value] of previous.cards.entries()){
                if(value.parents.length || (revival && value.reserve))continue;
                const hand=insert(tray,value.face);
                const item=revival ? transfer(hand,input) : null;
                if(revival ? item!=='revive' : !same(hand,input.tray))continue;
                const sameTop=tops(input).filter(c=>!!c.reserve===!!value.reserve && c.face===value.face &&
                    Math.max(Math.abs(c.x-value.x),Math.abs(c.y-value.y))<.10*this.session.pitch);
                if(sameTop.length!==1)continue;
                const frame=this.project(input,value,item,true);
                if(!frame)continue;
                repeats.push({frame,card:{index,value},item,hand});
                this.repeatChoices.push({index,x:sameTop[0].x,y:sameTop[0].y});
            }
            // A reserve can also uncover an identical face. Never decide
            // between it and an unchanged board top from the tray alone.
            if(repeats.length && repeats.length>=matches.length &&
               (!matches.length || repeats.length>1)){
                return repeats.find(m=>input.confirmPick===m.card.index)??null;
            }
        }
        // A same-site replacement can also look like a surviving rotating
        // card plus an identical reserve pick. Require explicit confirmation
        // for every ambiguity that agrees on the hand and the item used.
        if(this.allowRepeatPrompt && matches.length>1 &&
            matches.every(m=>m.item===matches[0].item && m.card.value.face===matches[0].card.value.face)){
            this.repeatChoices=matches.map(({card:{index,value}})=>({index,x:value.x,y:value.y}));
            return matches.find(m=>input.confirmPick===m.card.index)??null;
        }
        return matches.length===1 ? matches[0] : null;
    }

    finish() {
        const view=this.frame?.view;
        if (!view || view.tray.length!==2 || tops(view).length!==1) return null;
        const [last]=tops(view);
        if (!view.tray.every(f=>f===last.face)) return null;
        return this.advise({cards:[],tray:[],items:this.session.items},true);
    }

    advise(input,won=false) {
        const stamp=JSON.stringify([input.cards,input.tray,input.items,input.undoFace,input.pendingShuffle,input.rules,input.colorFaces]);
        if (stamp===this.stamp) return {...this.result,usedItem:null};
        const change=this.transition(input);
        if (!change?.frame) return null;
        const {frame,card,item,hand}=change;
        const s=this.session;
        const previous=this.frame?.view;
        const undo=item==='undo' ? s.lastPick.card : null;
        if (!this.matched && !this.steps && !card && !item && (input.undoFace || input.pendingShuffle)) {
            // A segment may start just after a missed action. Zero cannot be
            // the ID of an observed board tile or a reserve column.
            const previous=input.undoFace ? {id:0,face:input.undoFace} : null;
            s.resume(previous,input.pendingShuffle);
        }
        if (card || item) {
            this.beforePick=card && !item ? this.frame.view : null;
            this.picked=card && !item ? card.value : null;
            s.commit(card,item,hand);
            if (card) this.steps++;
            if (item==='undo') this.steps--;
        }
        this.frame=frame;
        s.pending=null;
        for (const key of Object.keys(s.items)) s.items[key]=input.items[key] ? 1 : 0;
        if (item) s.items[item]=0;
        const scores=Array(input.cards.length).fill(null);
        const h=this.history;
        if (card || undo || change.revealed) h?.verify(frame.view);
        const action=s.decide(frame.view,scores,frame.index);
        h?.update(previous,frame.view,card?.value,undo,won,s.world?.evidence(frame.view),change.revealed);
        this.stamp=stamp;
        this.result={
            index:typeof action==='number' ? frame.index[action] : null,
            item:typeof action==='string' ? action : null,
            scores,scoreMode:s.scoreMode,matched:!!h?.prior,known:h?.known??0,covered:h?.covered??0,
            learning:!!h?.file,complete:this.matched||!!h?.complete,prior:h?.prior??0,issue:h?.issue,
            steps:this.steps,cleared:s.cleared,recalled:s.recalled,usedItem:item
        };
        return this.result;
    }
}
