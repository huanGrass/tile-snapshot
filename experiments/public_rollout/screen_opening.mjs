// First attempt only. With no history, the visible overlap graph is very
// shallow. Prefer a tight group of observed cards that keeps exposing new
// positions. Repeatedly visiting one coordinate gives diminishing evidence.
import {ScreenSession} from './screen_session.mjs';

// ScreenRound.site uses a 512-wide lattice with 8 units per tile.
const stride=512, half=4;
function openingBonus(round,cards) {
    const sites=cards.map(c=>c.reserve?null:round.site(c));
    return cards.map((c,i)=>{
        if (c.reserve) return 0;
        if (c.blind) return 8;
        const site=sites[i], x=site%stride, y=Math.floor(site/stride);
        let neighbors=0, overlaps=0, visited=0;
        for (let j=0;j<sites.length;j++) {
            if (i===j || sites[j]===null || cards[j].blind) continue;
            const dx=Math.abs(x-sites[j]%stride), dy=Math.abs(y-Math.floor(sites[j]/stride));
            const distance=Math.max(dx,dy);
            if (distance<=2*half) neighbors++;
            if (distance<2*half) overlaps++;
        }
        // counts tracks confirmed board picks and is rolled back on undo.
        for (let dy=-1;dy<=1;dy++) for (let dx=-1;dx<=1;dx++)
            if (round.counts.get(site+half*(dx+stride*dy))) visited++;
        return neighbors+2*visited-3*Math.sqrt(round.counts.get(site)??0)+overlaps;
    });
}

export class OpeningSession extends ScreenSession {
    observe(view) {
        const observation=super.observe(view);
        if (!this.round.site || this.round.prior) return observation;
        const memory=this.base.memory;
        const pressure=memory.pressure;
        // The planner still gets exactly the visible paths and target indices
        // supplied by ScreenSession. No estimated position is added to a path.
        memory.pressure=()=>{
            const scores=pressure();
            const extra=openingBonus(this.round,view.cards);
            for (let i=0;i<extra.length;i++) scores[i]+=extra[i];
            return scores;
        };
        return observation;
    }
}
