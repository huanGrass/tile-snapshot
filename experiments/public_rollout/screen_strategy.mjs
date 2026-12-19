import {assessLayers,rewardLayers} from './screen_layers.mjs';
import {GoldMemory, chooseTenth} from './screen_gold_memory.mjs';
// Score an observed board using its confirmed history and remaining items.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {runHints} from './screen_hint.mjs';
import {HintSession,ManualSession} from './screen_hint_session.mjs';
import {undoSingle} from './supply_undo_single.mjs';
import {supplyGoldForShape} from './screen_gold.mjs';
import {protect} from './tray_routes.mjs';
import {WorldPlan} from './screen_world.mjs';
import {SnapshotCheckpoint} from './snapshot_checkpoint.mjs';
import {RevealBook,plan,checkBatch,commitBatch} from './snapshot_sequence.mjs';

const settings=JSON.parse(readFileSync(new URL('./supply_settings.json',import.meta.url)));
const preset=settings.general_v2;
const ordinary={...settings[preset.ordinary],wideBeam:true};
const world={...ordinary,early:{width:28}};
const gold={...settings[preset.gold],...settings.general_v3.gold,wideBeam:true,
    reward:preset.reward,chase:settings.gold_route};

import {applyStructure,Remaining} from './screen_structure.mjs';

export function profile(rules,seenGold,total) {
    if (seenGold || rules==='gold') return 'gold';
    if (rules==='ordinary' || rules==='world' || rules==='color') return rules;
    // Only classify known sizes after verifying a full layout. A partial
    // map with 240 learned slots may still be a much larger world map.
    if ([222,231,240,246].includes(total)) return 'ordinary';
    if ([255,258,264,273,285,291].includes(total)) return 'world';
    return 'learning';
}

class PlaySession extends ManualSession {
    constructor(round,pitch,options) {
        super(round,pitch,{...options,maxFace:17});
        this.collected=0;
        this.seenGold=false;
        this.resume(null,false);
    }
    resume(previous,pendingShuffle) {
        this.lastPick=previous;
        const player=this;
        const engine={
            memory:this.base.memory,
            decide:(v,_,report)=>this.activeGold ? this.goldPolicy.decide(v,report) :
                this.base.decide(v,null,report),
            record(v,a) {
                if (player.activeGold) player.goldPolicy.record(v,a);
                else player.base.record(v,a);
                if (typeof a==='number' && v.cards.some(c=>c.id===a && c.gold>0))
                    player.collected++;
            }
        };
        const ranked=undoSingle(engine,{preferStack:true,guardUndo:true,previous,pendingShuffle});
        this.policy={
            record:ranked.record,
            decide:(v,report)=>{
                let scores=Array(v.cards.length).fill(null), mode=null;
                const evidence=this.activeGold && this.goldMap.after ?
                    rewardLayers(v,this.goldMap) : assessLayers(v,this.round,this.world?.history?.book);
                this.layerCheck=evidence;
                const observed=evidence?.view??v;
                const planned=this.activeGold && !this.complete?this.goldMap.preview(observed):observed;
                const a=ranked.decide(planned,(values,kind)=>{scores=values.slice();mode=kind;});
                scores.length=v.cards.length;
                const candidate=this.activeGold?chooseTenth(v,a,scores):a;
                const result=protect(planned,this.base.memory,candidate,scores);
                if(planned!==observed && result.checked && result.hidden && v.tray.length===5)
                    result.risk='此步依赖暗牌，请先核对盲堆色边，取一张后重新截图。';
                if(this.activeGold && result.checked && result.action===null){
                    const attempt=this.goldMap.lastChance(observed);
                    if(attempt!==null){
                        result.action=attempt;
                        result.risk='没有确定三消，试探有风险。只取这张，再截图核对。';
                    }
                }
                if(evidence?.doubt && result.checked && result.hidden && v.tray.length===5)
                    result.risk='领奖后原位可能还有一层。取一张后先截图，确认暗牌已露出。';
                this.check=result;
                const chosen=v.cards.findIndex(c=>c.id===result.action);
                if (result.routes) {
                    // Never show a tempting score for a route rejected here.
                    for (let i=0;i<scores.length;i++)
                        if (result.routes.get(v.cards[i].id)!==result.hidden) scores[i]=null;
                }
                // The exact endgame and bonus planners can choose directly,
                // without running the scoring beam. Do not invent a score.
                if (chosen>=0 && !Number.isFinite(scores[chosen])) {
                    const observed=this.base.memory.pressure(v);
                    scores[chosen]=observed[chosen];
                    mode='pressure';
                }
                report?.(scores,result.changed ? 'clear' : mode);
                return result.action;
            }
        };
    }
    observe(view) {
        this.world?.prepare(view, !this.seenGold && !['ordinary','gold'].includes(this.rules) &&
            !view.cards.some(c=>c.face===17) && !view.tray.includes(17));
        const obs=super.observe(view);
        const {v,index}=obs;
        for (const [i,c] of v.cards.entries()) {
            if (c.face===17 && c.ready && !c.reserve) {
                const timer=view.cards[index[i]].gold;
                if (Number.isInteger(timer) && timer>=1 && timer<=4) c.gold=timer;
            }
        }
        this.seenGold ||= v.cards.some(c=>c.face===17) || v.tray.includes(17);
        this.profile=profile(this.rules,this.seenGold,this.round.slots?.length);
        // Visible frames take precedence over a guess based on map size.
        if(this.rules==='auto' && !this.seenGold &&
            (this.world?.colors.known.size || view.cards.some(c=>c.marked && !c.reserve && !c.parents.length)))
            this.profile='color';
        if(this.world && !['gold','ordinary'].includes(this.profile)){
            this.world.colors.observe(view,obs);
            if(this.world.colors.known.size)this.profile='color';
            const memory=this.base.memory,pressure=memory.pressure;
            memory.pressure=(current=v)=>this.world.adjust(current,pressure.call(memory,current),index,this.profile);
        }
        this.activeGold=this.profile==='gold';
        v.collected=this.collected;
        if (this.activeGold) {
            this.goldMap??=new GoldMemory(this.round,view.pitch??this.pitch,this.world?.stacks);
            this.goldMap.observe(view,index);
            if(this.world)this.world.stacks=this.goldMap.stacks.archive;
        }
        applyStructure(this,view,obs);
        if(this.activeGold){
            if(!this.complete){
                const memory=this.base.memory,prior=memory.pressure;
                memory.pressure=(current=v)=>this.goldMap.adjust(current,prior.call(memory,current));
            }
            this.goldPolicy??=supplyGoldForShape(this.base.memory.shape,gold,[],null,this.base);
        } else this.base.options=this.profile==='ordinary' ? ordinary : world;
        return obs;
    }
    decide(view,scores,index) {
        // Full learned maps reuse the pressure function on the next frame.
        const memory=this.base.memory,original=memory.pressure;
        try{
            return super.decide(view,scores,index);
        }finally{
            if(this.complete)memory.pressure=original;
        }
    }
    confirm(){
        if(this.pending)this.remaining?.confirm(this.base.memory,this.pending);
        if(this.pending && this.activeGold)this.goldMap?.confirm(this.pending.a,this.pending.card);
        const plan=this.world;
        if(!plan || !this.pending || this.activeGold)return super.confirm();
        const keep=[];
        if(this.pending.a==='shuffle'){
            for(const key of plan.colors.known)if(!plan.colors.fixed.has(key) && this.faces.has(key+1))
                keep.push([key,this.faces.get(key+1),this.confirmed.has(key)]);
        }
        plan.confirm(this,this.pending);
        super.confirm();
        for(const [key,card,seen] of keep){
            this.faces.set(key+1,card);
            if(seen)this.confirmed.add(key);
        }
    }
}

export class PlayHint extends HintSession {
    constructor(input,history=null) {
        super(input,history,PlaySession);
    }
    mayRecolor(old,now,pick,item,input){
        const s=this.session,hand=this.frame.view.tray;
        if(!pick || item || old.reserve || now.reserve || s.seenGold ||
            ['gold','ordinary'].includes(s.rules) || input.tray.length!==hand.length-2 ||
            hand.filter(f=>f===pick.face).length!==2)return false;
        return ((old.marked && now.marked && old.face<=16 && now.face<=16) ||
            s.world.colors.canChange(old.face,now.face)) &&
            !s.world.colors.fixed.has(s.token(old)-1);
    }
    afterBonus(input) {
        // Re-anchor the input reader after an unpredictable reward. Carry
        // the pre-reward dependency graph separately from the click log.
        if (this.session.collected!==9 || input.tray.length || !this.frame ||
            input.cards.some(c=>c.gold>0) || !input.cards.length) return false;
        const old=this.frame.view;
        const tops=input.cards.filter(c=>!c.parents.length);
        const gone=old.cards.filter(c=>!c.parents.length && !tops.some(n=>
            c.reserve===n.reserve && n.face===c.face &&
            // A fresh lightning tile one stack step away may have
            // the same face, but is no longer the collected timer.
            Math.max(Math.abs(c.x-n.x),Math.abs(c.y-n.y))<this.session.pitch*(c.blind ? .10 : .12)));
        let timer=gone.find(c=>c.gold>0);
        // The reward may expose another lightning symbol at the exact
        // same centre. A single ticking top, an emptied non-triple hand
        // and a second disappearance must agree with the reward quotas.
        if(!timer && gone.length && old.tray.length>=3 && !input.spent?.length){
            const active=old.cards.filter(c=>!c.parents.length && !c.reserve && c.gold>0);
            if(active.length===1 && tops.some(c=>!c.reserve && c.face===17 &&
                Math.max(Math.abs(c.x-active[0].x),Math.abs(c.y-active[0].y))<this.session.pitch*.10))
                timer=active[0];
        }
        if (!timer || gone.length===old.cards.filter(c=>!c.parents.length).length) return false;
        const hand=[...old.tray,17];
        const triple=hand.filter(f=>f===17).length===3;
        const rest=triple ? hand.filter(f=>f!==17) : hand;
        const quota=new Map(rest.map(f=>[f,3-rest.filter(n=>n===f).length]));
        if (!rest.length && gone.length>1) quota.set(gone.find(c=>c!==timer).face,3);
        for (const c of gone) if (c!==timer) {
            if (!quota.get(c.face)) return false;
            quota.set(c.face,quota.get(c.face)-1);
        }
        const cleared=this.session.cleared+3*(Number(triple)+Math.max(1,new Set(rest).size));
        const steps=this.steps+1;
        const remaining=new Remaining(this.session,old,timer);
        const fresh=new PlayHint(input);
        fresh.session.remaining=remaining;
        if(this.history?.file){
            // The verified graph stays immutable. Remaining saves only
            // separate observed position runs and keeps the checkpoint alive.
            const h=this.history;
            fresh.history={file:h.file,prior:h.prior,known:h.known,covered:h.covered,
                verify(){},update(){},missingReveals(){return []}};
        }
        fresh.round.site=null;
        fresh.session.seenGold=true;
        fresh.session.collected=10;
        fresh.session.base.memory.paid=true;
        fresh.session.cleared=cleared;
        fresh.session.goldMap=this.session.goldMap;
        fresh.session.goldMap?.reward(old,input,timer);
        Object.assign(this,fresh,{steps,stamp:null,frame:null,paid:true});
        return true;
    }
    advise(input,won=false) {
        this.afterBonus(input);
        const s=this.session;
        s.rules=input.rules??'auto';
        s.world??=new WorldPlan(input,this.history,this.round);
        s.world.colors.setFaces(input.colorFaces);
        const r=super.advise(input,won);
        if (!r) return null;
        const issue=s.remaining?.save();
        return {...r,...s.world.status(s.profile),profile:s.profile,checked:!!s.check?.checked,risk:s.check?.risk,rerouted:!!s.check?.changed,
            paid:!!this.paid,visibleStacks:s.goldMap?.stacks.status()??[],
            issue:issue??r.issue,
            collected:s.collected};
    }
}

// Each observation here is supplied by a separate press of the screenshot
// button. A second view of a settling board never records another pick.
class SnapshotHint extends PlayHint {
    static Checkpoint=SnapshotCheckpoint;

    constructor(input,history=null){
        super(input,history);
        this.allowRepeatPrompt=true;
        if(history)history.keepCoveredFrame=true;
        if(history?.file && !this.matched && this.round.site)
            history.book=new RevealBook(history.original?.reveals);
    }

    suggest(input,result){
        this.offer=null;
        try {
            this.offer=plan(this,input,result);
        } catch {
            // An unsupported layout must not block single-tile advice.
        }
        return this.offer ? {...result,sequence:this.offer.map(s=>s.index)} : result;
    }

    checkSequence(input){
        try {return checkBatch(this,input);}
        catch {return null;}
    }

    acceptSequence(input){
        const checked=this.checkSequence(input);
        return checked ? commitBatch(this,checked) : null;
    }

    restoreStackSite(change,expected){
        // At the bottom of a stack the repeated edges disappear. Keep the
        // finer grid only for a single visible top at a known, exact site.
        // The base transition has already verified the tray and all tops.
        const old=this.frame.view.cards.filter(c=>c.blind && !c.reserve && !c.parents.length);
        const pitch=this.session.pitch, pick=change.card?.value;
        const frame=change.frame, view=frame.view;
        const candidates=view.cards.filter(c=>{
            if(c.reserve || c.blind || c.marked || c.parents.length)return false;
            if(this.round.id({...c,blind:true})!==expected)return false;
            return old.some(p=>{
                const dx=Math.abs(c.x-p.x)/pitch,dy=Math.abs(c.y-p.y)/pitch;
                if(p!==pick)return c.face===p.face && Math.max(dx,dy)<.06;
                return Math.min(dx,dy)<.05 && Math.abs(Math.max(dx,dy)-1/8)<.04;
            });
        });
        if(candidates.length!==1)return false;
        const cards=view.cards.map(c=>c===candidates[0]?{...c,blind:true}:c);
        const corrected={...view,cards};
        if(this.history.missingReveals(corrected,pick).length)return false;
        frame.view=corrected;
        return true;
    }

    transition(input){
        const change=super.transition(input);
        if(change?.frame){
            // A learned, newly unblocked top may still be dim in this image.
            // Keep the pre-pick state intact so another still can verify it.
            if(this.frame && !change.item && this.history?.original && !this.matched){
                const missing=this.history.missingReveals(change.frame.view,change.card?.value);
                if(missing.length && !this.history.canDefer(missing)){
                    const restored=missing.length===1 && this.restoreStackSite(change,missing[0][0]);
                    if(!restored && change.card)return null;
                }
            }
            return change;
        }
        const old=this.frame?.view, pick=this.picked, s=this.session;
        if(!old || !pick || input.spent?.length || old.tray.length!==input.tray.length ||
           old.tray.some((f,i)=>f!==input.tray[i]) || Math.abs(input.pitch-s.pitch)>4)return null;
        const frame=this.matched ? this.round.project({...input,pitch:s.pitch}) :
            {view:input,index:input.cards.map((_,i)=>i)};
        if(!frame)return null;
        const prior=this.beforePick.tray;
        const triple=prior.length===old.tray.length+2 && prior.filter(f=>f===pick.face).length===2 &&
            !s.seenGold && !['ordinary','gold'].includes(s.rules);
        const dist=(a,b)=>Math.max(Math.abs(a.x-b.x),Math.abs(a.y-b.y))/s.pitch;
        const tops=frame.view.cards.filter(c=>!c.parents.length);
        const extra=new Set(tops);
        const colors=s.world.colors;
        for(const a of old.cards){
            if(a.parents.length)continue;
            const matches=[...extra].filter(b=>a.reserve===b.reserve && dist(a,b)<.10);
            if(matches.length!==1)return null;
            const b=matches[0];
            if(a.face!==b.face){
                if(!triple || a.reserve || b.face<1 || b.face>16)return null;
                const id=s.token(a)-1;
                if(s.token(b)-1!==id || colors.fixed.has(id) || !colors.known.has(id) ||
                   !(a.marked && b.marked || colors.canChange(a.face,b.face)))return null;
            }
            extra.delete(b);
        }
        // Accept a late reveal under the pick, or the single known rotating
        // position already awaiting visual confirmation on this map.
        if(extra.size>4)return null;
        for(const b of extra){
            const expected=b.marked && this.history?.pendingReveal===s.token(b)-1;
            if(b.reserve || pick.reserve || (!expected && dist(b,pick)>=1 && !this.exposedFrame(pick,b,tops)) ||
               (dist(b,pick)<.10 && b.face===pick.face) ||
               tops.some(c=>c!==b && !c.reserve && dist(c,b)<.85))return null;
        }
        if(extra.size && this.history?.missingReveals(frame.view).length)return null;
        return {frame,revealed:extra.size>0};
    }

    advise(input,won=false){
        const result=super.advise(input,won);
        if(result){
            if(this.history?.pendingReveal!=null)
                result.risk='一处变色牌仍被遮挡，先按可见牌评分，确认后再保存地图。';
            this.verified=result;
        }
        return result;
    }

    retry(input){
        const old=this.frame?.view;
        const missing=old?.cards.filter(c=>!c.parents.length && !input.cards.some(n=>
            !n.parents.length && c.reserve===n.reserve &&
            Math.max(Math.abs(c.x-n.x),Math.abs(c.y-n.y))<this.session.pitch*.1)).length;
        const reason=missing>1 ? '有多张明牌没对上' :
            this.history?.pendingReveal!=null ? '变色牌位置还没核对上' : '底槽与明牌变化未能核对';
        return {...this.verified,steps:this.steps,verifiedSteps:this.steps,outOfSync:true,
            index:null,item:null,usedItem:null,scores:input.cards.map(()=>null),scoreMode:null,
            repeatChoices:this.repeatChoices,
            risk:this.repeatChoices?.length ?
                '有多个可能的位置，请在左图点刚取过的紫框。复活后按复活前的位置确认。' :
                reason+'。先别点牌，等动画结束再截，或单独分析这张图。'};
    }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url)
    await runHints(SnapshotHint);
