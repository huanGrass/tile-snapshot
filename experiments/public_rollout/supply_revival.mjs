import {beamSearch} from './supply_beam.mjs';

// No reserve stack is present here. Predict the true three cards removed from
// the front of the tray, then let the bounded search use them as separate leaves.
// Unseen faces are never filled. Observe again before executing any next pick.
export function previewRevival(view,paths,depths,opt,firstScores=null) {
    const {cards,tray}=view;
    if(cards.some(c=>c.reserve) || tray.length<opt.preview || cards.length>93) return -1;
    const picked=[], hand=tray.slice();
    let best=-Infinity, result=-1;
    function evaluate(value) {
        const extra=hand.slice(0,3).map((face,j)=>({face,ready:true,id:-1-j}));
        const after=paths.map((p,i)=>picked.includes(i)||!p ? null : p.filter(k=>!picked.includes(k)));
        const shown=cards.map((c,i)=>({...c,ready:after[i]?.length===1}));
        const v={tray:hand.slice(3),cards:shown.concat(extra)};
        const graph=after.concat(extra.map((_,i)=>[cards.length+i]));
        let projected=0;
        beamSearch(v,graph,depths.concat([0,0,0]),{...opt,width:opt.previewWidth??8,
            steps:opt.previewSteps??9,report:x=>{projected=x;}});
        const score=value+projected;
        if(firstScores && Number.isFinite(score)) {
            const i=picked[0];
            if(firstScores[i]==null || score>firstScores[i]) firstScores[i]=score;
        }
        if(score>best) {best=score;result=picked[0];}
    }
    function search(value) {
        if(hand.length===7) return evaluate(value);
        for(let i=0;i<cards.length;i++) {
            if(!paths[i] || picked.includes(i) || paths[i].some(x=>x!==i&&!picked.includes(x))) continue;
            if(!picked.length && cards[i].id===view.lastUndo) continue;
            const k=cards[i].face, first=hand.indexOf(k);
            if(first>=0 && hand.lastIndexOf(k)!==first) continue;
            const index=first<0 ? hand.length : first+1;
            hand.splice(index,0,k); picked.push(i);
            search(value+(opt.immediate??1)*depths[i]*(picked.length===1?1:.9));
            picked.pop();hand.splice(index,1);
        }
    }
    search(0);
    return result;
}
