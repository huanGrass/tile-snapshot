// A single, replaceable local checkpoint for manual snapshots. Store only
// observations that the session accepted, never pixels or an unverified move.
import {existsSync,mkdirSync,readFileSync,renameSync,statSync,unlinkSync,writeFileSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {ManualHistory,isOpening} from './screen_learning.mjs';
import {transfer} from './screen_hint_session.mjs';

const maxBytes=12*1024*1024;
const hash=file=>existsSync(file)?createHash('sha256').update(readFileSync(file)).digest('hex'):null;
const tops=view=>view.cards.filter(c=>!c.parents.length);
const same=(a,b)=>a.length===b.length && a.every((x,i)=>x===b[i]);

function compatible(last,input) {
    if(!last || !Array.isArray(last.cards) || Math.abs(last.pitch-input.pitch)>4)return false;
    // A second transfer covers the previous reserve. Compare just the
    // board once the tray and all three replacement faces agree.
    const moved=transfer(last.tray,input);
    const visible=view=>tops(view).filter(c=>!moved || !c.reserve);
    const old=visible(last),now=visible(input);
    const shared=old.filter(c=>now.some(n=>n.face===c.face && !!n.reserve===!!c.reserve &&
        Math.max(Math.abs(c.x-n.x),Math.abs(c.y-n.y))<.10*last.pitch)).length;
    if(moved || same(last.tray,input.tray))return shared===old.length && shared===now.length;
    // This only selects a candidate. The full transition check below must
    // independently prove a unique legal move from the saved board.
    return !isOpening(input) && shared>=3 && shared>=old.length-1;
}

export class SnapshotCheckpoint {
    constructor(folder,Session) {
        this.folder=folder;
        this.file=join(folder,'round-v1.json');
        this.Session=Session;
    }
    restore(input) {
        if(!existsSync(this.file) || input.victory || 'layout' in input)return null;
        try {
            if(statSync(this.file).size>maxBytes)return null;
            const log=JSON.parse(readFileSync(this.file,'utf8'));
            const events=log.events;
            if(log.version!==1 || !Array.isArray(events) || !events.length || events.length>1024 ||
               !Number.isSafeInteger(log.steps) || log.steps<0 || !isOpening(events[0]))return null;
            const last=events.at(-1);
            const normal=compatible(last,input);
            if(!log.steps && !last.batch)return null;
            if(!normal && (!last.batch || Math.abs(last.pitch-input.pitch)>4 ||
               tops(input).length<tops(last).length-5 || tops(input).length>tops(last).length+16))return null;
            const current=new ManualHistory(this.folder,events[0]);
            if(!current.file || hash(current.file)!==log.mapHash)return null;
            // Rebuild from the original opening and its *pre-round* map.
            // During replay a failed match must never change the live map.
            const h=new ManualHistory(this.folder,events[0],log.prior);
            if(!h.file || !!h.original!==!!log.prior)return null;
            h.file=current.file;
            h.save=()=>{};
            const game=new this.Session(events[0],h);
            let result;
            for(const event of events){
                if(!Array.isArray(event.cards) || event.cards.length>1024 || 'layout' in event)return null;
                result=game.advise(event);
                if(!result || result.outOfSync || !result.learning)return null;
            }
            if(game.steps!==log.steps)return null;
            const next={...input,items:{...log.items}};
            if(same(events.at(-1).tray,next.tray)){
                next.undoFace=events.at(-1).undoFace;
                next.pendingShuffle=events.at(-1).pendingShuffle;
            }
            if(last.batch)game.suggest(last,result);
            if(!game.checkSequence(next) && (!log.steps && isOpening(input) ||
               !normal || !game.transition(next)?.frame))return null;
            delete h.save;
            this.game=game;
            this.log=log;
            Object.assign(input,next);
            return game;
        } catch {
            // An incompatible, incomplete or damaged checkpoint is not a
            // reason to refuse an independent reading of the visible board.
            return null;
        }
    }
    record(game,input,result) {
        if(!game || !result?.learning || result.outOfSync || !game.history?.file)return;
        const temporary=this.file+'.'+randomUUID()+'.tmp';
        try {
            if(this.game!==game){
                this.game=game;
                this.log={version:1,prior:game.history.original??null,events:[]};
            }
            const log=this.log;
            const skipped=game.intermediate??[];
            game.intermediate=null;
            if(!skipped.length && JSON.stringify(log.events.at(-1))===JSON.stringify(input) && !this.failed)return;
            log.events.push(...skipped);
            log.events.push(structuredClone(input));
            log.items={...input.items};
            if(result.usedItem)log.items[result.usedItem]=false;
            log.steps=game.steps;
            log.mapHash=hash(game.history.file);
            const data=JSON.stringify(log);
            if(log.events.length>1024 || Buffer.byteLength(data)>maxBytes)throw Error('checkpoint limit');
            mkdirSync(this.folder,{recursive:true});
            writeFileSync(temporary,data,{flag:'wx'});
            renameSync(temporary,this.file);
            this.failed=false;
        } catch {
            this.failed=true;
            result.checkpointWarning='本局断点未保存，请保持小窗打开。';
            try {unlinkSync(temporary);}catch{}
        }
    }
}
