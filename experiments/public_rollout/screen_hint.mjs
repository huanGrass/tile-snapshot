// Keep one verified game per panel. The player alone operates the game.
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';
import {HintSession} from './screen_hint_session.mjs';
import {ManualHistory,isOpening} from './screen_learning.mjs';

const folder=process.argv[2]==='-' ? null : process.argv[2];
let game=null, partial=null;
function newOpening(input) {
    if (!isOpening(input)) return false;
    const last=(partial??game)?.frame?.view;
    if (!last) return true;
    // An ordinary triple can empty the tray. Only switch automatically on a
    // clear board replacement (such as the introduction to level two).
    const tops=last.cards.filter(c=>!c.parents.length && !c.reserve);
    const ready=input.cards.filter(c=>!c.parents.length);
    if (tops.length<=1 && last.tray.length===2 && ready.length>2) return true;
    if (ready.length>tops.length+3) return true;
    const survivors=tops.filter(c=>ready.some(n=>n.face===c.face &&
        Math.max(Math.abs(c.x-n.x),Math.abs(c.y-n.y))<input.pitch*.12));
    return ready.length>tops.length+2 && survivors.length*2<tops.length;
}

function recommend(input,Session) {
    if (input.victory) {
        const result=!partial && game?.finish();
        game=partial=null;
        return result || {complete:false};
    }
    if ('layout' in input) throw Error('截图评分不接受外部地图');
    if (game) {
        const result=game.acceptSequence?.(input)??game.advise(input);
        if (result) {
            partial=null;
            return result;
        }
    } else if (partial?.retry) {
        const result=partial.advise(input);
        if (result) return result;
    }
    // An unchanged empty tray alone cannot distinguish a late animation
    // from a replay. Keep the last verified still until a confirmed opening.
    const last=game??partial;
    if ((!last?.retry || last.frame?.view.tray.length) && newOpening(input)) {
        const history=new ManualHistory(folder,input);
        game=new Session(input,history);
        partial=null;
        return game.advise(input);
    }
    // A gap or an ambiguous transition must not advance the last verified
    // board. A later observation may still identify the missing action.
    if (last?.retry) return last.retry(input);
    let result=partial?.advise(input);
    if (!result) {
        partial=new Session(input);
        result=partial.advise(input);
    }
    return {...result,outOfSync:!!game,verifiedSteps:game?.steps??result.steps};
}

export async function runHints(Session) {
    const log=folder && Session.Checkpoint ? new Session.Checkpoint(folder,Session) : null;
    for await (const line of createInterface({input: process.stdin, crlfDelay: Infinity})) {
        try {
            const input=JSON.parse(line);
            if(!game && !partial && input.startHere)partial=new Session(input);
            const restored=!game && !partial && log?.restore(input);
            if(restored)game=restored;
            let result=recommend(input,Session);
            log?.record(game,input,result);
            if(game?.suggest && !result.outOfSync)result=game.suggest(input,result);
            if(restored)result.restoredItems={...input.items};
            console.log(JSON.stringify(result));
        } catch (error) {
            // One ambiguous observation should not terminate the scoring session.
            console.log(JSON.stringify({error: error.message}));
        }
    }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url)
    await runHints(HintSession);
