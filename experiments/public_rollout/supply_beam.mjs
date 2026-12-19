// Beam over public picks. Keep the best route to each set of consumed
// cards and (when active) timer state. Replan when new faces are visible.
function pop(n) {
    n -= (n>>>1)&0x55555555;
    n = (n&0x33333333) + ((n>>>2)&0x33333333);
    return (((n+(n>>>4))&0xf0f0f0f)*0x1010101)>>>24;
}

// Estimate how likely a stranded tile is to find matching copies in the next
// few reveals. Only the public quota, previous triples and visible tiles count.
export function supplyOdds(v,remaining,draws=5) {
    if(!remaining) return null;
    const bag=remaining.slice();
    for(const face of v.tray) bag[face]--;
    for(const c of v.cards) if(c.face) bag[c.face]--;
    const size=bag.reduce((a,b)=>a+b,0);
    if(!size || size!==v.active-v.tray.length-v.cards.filter(c=>c.face).length ||
        bag.some(n=>n<0)) return null;
    const single=[], double=[];
    for(const copies of bag) {
        let none=1, one=0;
        for(let i=0;i<Math.min(size,draws);i++) {
            const p=Math.min(1,copies/(size-i));
            one=one*(1-Math.min(1,Math.max(0,copies-1)/(size-i)))+none*p;
            none*=1-p;
        }
        single.push(1-none);
        double.push(Math.max(0,1-none-one));
    }
    return {single,double};
}

function sumBits(mask,values) {
    let total=0;
    while(mask) {
        total+=values[31-Math.clz32(mask&-mask)];
        mask&=mask-1;
    }
    return total;
}

export function beamSearch(v, paths, depths, opt, links=null, odds=null) {
    const cards=v.cards, n=cards.length;
    // Group actual route evaluations by their first pick. Observe them before
    // pruning or merging, without assigning the winning score to every tile
    // along a path. null means there was no admissible first move.
    const byFirst=opt.firstScores;
    if(byFirst) byFirst.fill(null);
    const wide=n>96;
    if(wide && !opt.wideBeam) return -1;
    if(wide && (links || n>65535)) throw new RangeError('Unsupported wide beam input');
    // Offline large views can contain more than 96 cards. Keep the usual
    // three words and use an exact overflow mask for the remaining indices.
    const overflow=wide?Array(n).fill(0n):null;
    const bits=wide?Array.from({length:n},(_,i)=>i<96?0n:1n<<BigInt(i-96)):null;
    const Index=n>256?Uint16Array:Uint8Array;
    const width=opt.width??10, horizon=opt.steps??8;
    const cap=7+(opt.extra??0);
    const m0=new Int32Array(n), m1=m0.slice(), m2=m0.slice(), ready=[];
    const f=cards.map(c=>c.face);
    const next=Array.from({length:n},()=>[]);
    // Index recognizable gold separately from physical cards. A bit is in
    // exactly one of t1..t4 while the timer runs. After shuffling, a covered
    // lightning face alone no longer tells us whether it will start a timer.
    const clock=opt.clock && v.items && v.collected<10 ? opt.clock : null;
    const takeGold=clock?.take??0, missGold=clock?.miss??0;
    const gold=clock ? new Uint32Array(n) : null;
    let goldCount=0;
    for(let i=0;i<n;i++) {
        if(!paths[i]) continue;
        if(clock && (cards[i].gold || (!cards[i].ready && f[i]===17 &&
            !cards[i].reserve && v.items.shuffle && cards[i].id!==v.lastUndo))) {
            if(goldCount>=32) throw new RangeError('Too many gold timers');
            gold[i]=1<<goldCount++;
        }
        if(cards[i].ready) ready.push(i);
        for(const p of paths[i]) {
            if(p===i) continue;
            if(p>=96) overflow[i]|=bits[p];
            else (p<32?m0:p<64?m1:m2)[i]|=1<<p;
            next[p].push(i);
        }
    }
    function make() {
        return {a:0,b:0,c:0, one:0,two:0, singles:0,pairs:0, stock:new Uint8Array(18),
                load:0,first:-1,reward:0,score:0,list:new Index(n),length:0,rest:0n,
                t1:0,t2:0,t3:0,t4:0,collected:0};
    }
    let beam=Array.from({length:width},make), out=Array.from({length:width},make);
    const root=beam[0];
    if(clock) root.collected=v.collected;
    for(const k of v.tray) {
        const bit=1<<k;
        root.two|=root.one&bit;
        root.one^=bit;
        root.load++;
    }
    for(const i of ready) {
        const k=f[i];
        if(clock && gold[i]) root['t'+cards[i].gold]|=gold[i];
        root.list[root.length++]=i;
        root.singles|=1<<k;
        if(++root.stock[k]>=2) root.pairs|=1<<k;
    }
    const penalty=opt.debt??.72, cost=opt.load??.24;
    const weight=opt.cover??0;
    const pairCredit=opt.pairDebt??0, isolation=opt.stranded??0;
    const stock=root.stock.slice(), added=new Index(n);
    const diversity=opt.diversity??0, supply=opt.supply??0, variety=opt.variety??0;
    const initial=pop(root.singles), openings=pop(root.pairs);
    const secure=opt.secure??0, waiting=opt.waiting??0, grouped=opt.grouped??0;
    const complete=opt.complete??0, partial=opt.partial??0;
    const safety=opt.safety??0, fallback=opt.fallback??0;
    const scarce=opt.scarceMask??0;
    let size=1,best=-Infinity,chosen=-1,discount=1;
    const stop=opt.discount??.9;
    for(let step=0;step<horizon;step++) {
        let count=0;
        for(let t=0;t<size;t++) {
            const s=beam[t];
            for(let j=0;j<s.length;j++) {
                const i=s.list[j], k=f[i], bit=1<<k;
                if(step===0 && cards[i].id===v.lastUndo) continue;
                const load=s.load+((s.two&bit)?-2:1);
                const timer=clock ? gold[i] : 0;
                const collect=timer && (timer&(s.t1|s.t2|s.t3|s.t4)) ? 1 : 0;
                const payout=collect && s.collected===9;
                if(load>=cap && !payout) continue;
                const a=i<32?s.a|1<<i:s.a,b=i>=32&&i<64?s.b|1<<i:s.b,c=i>=64&&i<96?s.c|1<<i:s.c;
                const rest=i>=96?s.rest|bits[i]:s.rest;
                const one=(s.one&~bit)|(bit&~(s.one|s.two)), two=(s.two&~bit)|(s.one&bit);
                let singles=s.singles,pairs=s.pairs,opened=0,opportunity=0,start=0;
                stock.set(s.stock);
                if(--stock[k]<2) {
                    pairs&=~bit;
                    if(!stock[k]) singles&=~bit;
                }
                for(const x of next[i]) {
                    if((m0[x]&~a)||(m1[x]&~b)||(m2[x]&~c)) continue;
                    if(wide && (overflow[x]&rest)!==overflow[x]) continue;
                    const kind=f[x];
                    if(clock) start|=gold[x];
                    added[opened++]=x;
                    singles|=1<<kind;
                    if(complete || partial) {
                        // Picking an already available tile leaves (tray + ready) mod 3
                        // unchanged. Only newly opened, known tiles can change it.
                        const total=stock[kind]+((one>>>kind)&1)+2*((two>>>kind)&1);
                        if(total%3===2) opportunity+=complete;
                        if(total%3===1) opportunity+=partial;
                    }
                    if(++stock[kind]>=2) pairs|=1<<kind;
                }
                let debt=load-2*pop(two&singles);
                if(debt<cap-1) debt-=pop(one&pairs);
                let gain=depths[i]-(opt.cost??1.15)+weight*opened;
                if(clock) gain+=collect*takeGold-pop(s.t1&~timer)*missGold;
                if(links) for(const m of links[i]) {
                    if((m[0]&~a)||(m[1]&~b)||(m[2]&~c)) continue;
                    gain+=opt.reveal*(opt.riskWeighted ? debt/3 : 1);
                }
                // Estimate tray pressure throughout the route, including intermediate picks.
                if(opt.exposure) gain-=opt.exposure*Math.max(0,debt-2)**2;
                if(opt.progress) gain+=opt.progress*((s.two&bit)?2:-1);
                if(opt.spare) gain+=opt.spare*(pop(pairs)-openings);
                // A held pair needs one free copy. A held single needs two
                // and there must be room to take the first one safely.
                if(safety && load>=4 && !(two&singles) && (load>=cap-1 || !(one&pairs)))
                    gain-=safety*(load-3);
                const reward=s.reward+(gain+opportunity)*discount;
                let score=reward-penalty*debt*debt-cost*load;
                if(fallback && debt>=2) {
                    // Count distinct ways a newly revealed face could help.
                    // Two identical accessible tiles give just one way out.
                    const outs=(two&~singles)|(one&singles&~pairs);
                    score+=fallback*Math.min(3,pop(outs));
                }
                // No matching copy is playable after this hypothetical pick.
                if(pairCredit) score+=pairCredit*pop(two&~singles);
                if(isolation) score-=isolation*pop(one&~singles);
                if(variety) score+=variety*(pop(singles)-initial);
                if(supply) score+=supply*(pop(pairs)-openings);
                if(odds) {
                    score+=opt.outs*(sumBits(two&~singles,odds.single)+
                        sumBits(one&singles&~pairs,odds.single)+sumBits(one&~singles,odds.double));
                }
                if(scarce) score-=opt.scarceCost*(pop(scarce&one&~pairs)+2*pop(scarce&two&~singles));
                if(secure) score+=secure*pop(two&singles);
                if(waiting) score+=waiting*pop(one&singles&~pairs);
                if(grouped) score+=grouped*pop(one&pairs);
                const first=step?s.first:i;
                if(payout) {
                    // Stop at the random payout. Only the tray after the
                    // natural match is known, including a legal seventh pick.
                    const value=reward+discount*(22+3*pop(one|two));
                    if(byFirst && (byFirst[first]==null || value>byFirst[first])) byFirst[first]=value;
                    if(value>best) {best=value;chosen=first;}
                    continue;
                }
                if(byFirst && (byFirst[first]==null || score>byFirst[first])) byFirst[first]=score;
                if(score>best) {best=score; chosen=first;}
                if(step===horizon-1 || (count===width && out[count-1].score>=score)) continue;
                let pos=0;
                // Different orders through the same set of picks may leave
                // different deadlines and different progress towards ten.
                while(pos<count && (out[pos].a!==a || out[pos].b!==b || out[pos].c!==c ||
                                    (wide && out[pos].rest!==rest) ||
                                    (clock && (out[pos].collected!==s.collected+collect ||
                                        out[pos].t1!==(s.t2&~timer) || out[pos].t2!==(s.t3&~timer) ||
                                        out[pos].t3!==(s.t4&~timer) || out[pos].t4!==start)))) pos++;
                if(diversity && pos===count) {
                    let seen=0;
                    for(let k=0;k<count;k++) if(out[k].first===first && ++seen>=diversity) {
                        pos=k;break;
                    }
                }
                if(pos<count && out[pos].score>=score) continue;
                if(pos===width) pos--;
                else if(pos===count) count++;
                const x=out[pos];
                while(pos>0 && out[pos-1].score<score) {out[pos]=out[pos-1];pos--;}
                out[pos]=x;
                x.a=a;x.b=b;x.c=c;x.rest=rest;x.one=one;x.two=two;x.singles=singles;x.pairs=pairs;
                if(clock) {
                    x.collected=s.collected+collect;
                    x.t1=s.t2&~timer;x.t2=s.t3&~timer;x.t3=s.t4&~timer;x.t4=start;
                }
                x.stock.set(stock); x.load=load;x.score=score;x.reward=reward;x.first=first;
                x.list.set(s.list); x.list[j]=s.list[s.length-1]; x.length=s.length-1;
                for(let r=0;r<opened;r++) x.list[x.length++]=added[r];
            }
        }
        if(!count) break;
        size=count;
        const prev=beam; beam=out; out=prev;
        discount*=stop;
    }
    let debt=root.load-2*pop(root.two&root.singles);
    if(debt<cap-1) debt-=pop(root.one&root.pairs);
    if(opt.report) opt.report(best);
    return opt.extra || best> -penalty*debt*debt-cost*root.load ? chosen:-1;
}
