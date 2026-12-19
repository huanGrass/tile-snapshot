// A bonus can remove the middle of an overlapping stack. Reconstruct the
// nearest surviving blockers from all overlapping pairs in the public layout.
export function liveLayers(shape, live, stats) {
    const n=live.length, words=Math.ceil(n/32);
    const ancestors=new Uint32Array(n*words), parents=Array.from({length:n},()=>[]);
    const mass=new Float64Array(n).fill(1), height=new Uint16Array(n).fill(1), opens=new Uint16Array(n);
    for (let i=0;i<n;i++) {
        if (!live[i]) continue;
        const offset=i*words, previous=shape.blockers[i];
        for (let j=previous.length-1;j>=0;j--) {
            const p=previous[j], bit=1<<(p&31);
            if (!live[p] || (ancestors[offset+(p>>>5)]&bit)) continue;
            parents[i].push(p);
            if (stats && !shape.parents[i].includes(p)) stats.newEdges++;
            ancestors[offset+(p>>>5)]|=bit;
            for (let k=0;k<words;k++) ancestors[offset+k]|=ancestors[p*words+k];
        }
        if (parents[i].length===1) opens[parents[i][0]]++;
        if (stats && parents[i].length && !shape.parents[i].some(p=>live[p])) stats.falseReady++;
    }
    for (let i=n-1;i>=0;i--) for (const p of parents[i]) {
        mass[p]+=mass[i]/parents[i].length;
        height[p]=Math.max(height[p],1+height[i]);
    }
    return mass.map((m,i)=>Math.sqrt(Math.max(0,m-1))+.20*(height[i]-1)+.90*opens[i]);
}
