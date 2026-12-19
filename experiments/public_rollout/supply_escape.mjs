import {frontier,drawFrontier} from './gold_frontier.mjs';

// Optimistic reachability of a handful of triples on ONE imaginary deal.
// 1 is a witness, -1 exhausts the selected branches, 0 is a budget cutoff.
// The original fast policy follows only the first available triple. Its
// negative vote is a heuristic, since identical faces can free different tiles.
export function reachableTriples(world,greedy=false) {
    const {game,drawn}=world;
    const held=game.held.slice(), blocked=game.blockers.slice(), ready=game.ready.slice();
    let load=game.load, budget;
    function take(pos,need) {
        const i=ready[pos], f=drawn[i], prev=held[f], n=ready.length;
        ready[pos]=ready[n-1];
        ready.pop();
        for(const j of game.children[i]) if(!--blocked[j]) ready.push(j);
        const change=prev===2?-2:1;
        load+=change;
        held[f]=(prev+1)%3;
        const answer=search(need-Number(prev===2));
        held[f]=prev;
        load-=change;
        for(const j of game.children[i]) blocked[j]++;
        ready.length=n;
        ready[n-1]=ready[pos];
        ready[pos]=i;
        return answer;
    }
    function search(need) {
        if(need<=0) return 1;
        if(--budget<0) return 0;
        if(greedy) {
            for(let j=0;j<ready.length;j++) if(held[drawn[ready[j]]]===2) return take(j,need);
        }
        let leaves=0;
        for(let priority=greedy?1:2;priority>=(load===6?2:0);priority--) for(let j=0;j<ready.length;j++) {
            const i=ready[j], f=drawn[i];
            if(held[f]!==priority) continue;
            if(!game.children[i].length) {
                if(leaves&(1<<f)) continue;
                leaves|=1<<f;
            }
            const result=take(j,need);
            if(result!==-1) return result;
        }
        return -1;
    }
    return (index,need,limit)=>{
        budget=limit;
        const pos=ready.indexOf(index);
        if(pos<0 || (load===6 && held[drawn[index]]!==2)) return -1;
        return take(pos,need);
    };
}

export function escapePick(v,mem,stock,action,opt) {
    if(!stock || typeof action!=='number' || v.tray.length<(opt.low??4) || v.tray.length>=6) return action;
    const stage=v.items.revive ? 4 : v.items.move_out ? 2 : v.items.shuffle ? 1 : 0;
    if(stage && !((opt.stages??(opt.before?1:0)) & stage)) return action;
    const root=frontier(v,mem,stock);
    if(!root || root.missing || !root.bag.some(Boolean)) return action;
    const ref=root.byToken.get(action);
    if(root.held[root.cards[ref].face]===2 && !opt.delay) return action;
    const depth=mem.pressure(v);
    const picks=v.cards.map((c,i)=>({c,score:depth[i]+2*root.held[c.face]}))
        .filter(({c})=>c.ready && c.id!==action && c.id!==v.lastUndo)
        .sort((a,b)=>b.score-a.score).slice(0,opt.candidates??4).map(({c})=>root.byToken.get(c.id));
    if(!picks.length) return action;
    const scores=picks.map(()=>0), need=Math.min(v.active/3,opt.escape);
    for(let i=0;i<(opt.samples??12);i++) {
        const world=drawFrontier(root,i);
        if(!world) continue;
        const solve=reachableTriples(world,!opt.branch);
        const base=solve(ref,need,180);
        if(!base) continue;
        for(let j=0;j<picks.length;j++) {
            const alternative=solve(picks[j],need,180);
            if(alternative===-base) scores[j]+=alternative;
        }
    }
    const best=Math.max(...scores);
    return best>=(opt.votes??2)?root.cards[picks[scores.indexOf(best)]].id:action;
}
