import {beforeDeadPick,releaseReserve} from './supply_reserve.mjs';

// Separate, optional decision before spending the only shuffle.
// The wrapped policy still sees and records each actual step.
export function undoSingle(base, {preferStack=false,guardUndo=false,previous=null,pendingShuffle=false}={}) {
    let lastId=previous?.id??null, lastFace=previous?.face??null, pending=pendingShuffle, proposed=false;
    return {
        decide(view,reportScores=null) {
            const next=base.decide(view,null,reportScores);
            proposed=false;
            const {items,tray}=view;
            if(pending && items.shuffle && tray.length<7 && view.cards.some(c=>!c.reserve)) return 'shuffle';
            if(typeof next==='number') {
                const prior=lastId===null?null:{id:lastId,face:lastFace};
                const alternate=guardUndo ? beforeDeadPick(view,next,prior,'guard',base.memory) : null;
                if(alternate) {
                    proposed=alternate==='undo';
                    return alternate;
                }
                return preferStack && !items.revive && !items.move_out ? releaseReserve(view,next) : next;
            }
            if(next!=='shuffle' || !items.shuffle || !items.undo || items.revive || items.move_out ||
                tray.length<5 || lastId===null || view.undo!==lastId) return next;
            if(tray.filter(f=>f===lastFace).length!==1) return next;
            proposed=true;
            return 'undo';
        },
        record(view,action) {
            pending=proposed && action==='undo';
            proposed=false;
            lastId=typeof action==='number'?action:null;
            lastFace=lastId===null?null:view.cards.find(c=>c.id===lastId).face;
            base.record(view,action);
        }
    };
}
