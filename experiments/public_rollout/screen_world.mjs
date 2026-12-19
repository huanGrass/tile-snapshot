import {SideDepth} from './screen_depth.mjs';
import {inferLayout,learnEnds,amend} from './screen_inference.mjs';
import {ColorPlan} from './screen_color.mjs';

// The player only supplies verified observations and its own geometry log.
export class WorldPlan {
    constructor(first,history,round){
        this.first=first;
        this.history=history;
        this.round=round;
        const prior=history?.original?.world;
        this.colors=new ColorPlan(prior?.colors);
        this.stacks=prior?.stacks;
        this.runs=prior?.runs;
        this.limits=new Map(prior?.limits);
        this.progress={};
        this.original=round.graph;
        if(round.site)this.sides=new SideDepth(first,round.site,prior?.sides);
    }
    prepare(view,enabled){
        const r=this.round,h=this.history;
        if(this.original && !r.prior){
            // ManualHistory.verify detached the old map.
            this.colors=new ColorPlan();
            this.sides=null;
            this.original=null;
        }
        this.sides?.observe(view);
        if(!this.original || !h?.prior || !r.site)return;
        if(!enabled){
            if(r.graph!==this.original)this.useGraph(this.original);
            return;
        }
        try{
            if(r.graph===this.original){
                this.useGraph(inferLayout(this.first,r,this.limits));
                this.progress={};
            }
            // The projection needs current corners before the score. Let
            // update() know they are still due to be written to history.
            if(r.picks.length && h.observeCorners(view))h.newCorners=true;
            amend(this.first,h,view,this.limits,this.progress);
        }catch(error){
            // A projected edge may conflict with a newly observed corner.
            if(!/screen history|screen predecessor/.test(error.message))throw error;
            this.useGraph(this.original);
        }
    }
    useGraph(graph){
        graph.removed.fill(0);
        for(const id of this.round.picks){
            const i=graph.ix.get(id);
            if(i!==undefined)graph.removed[i]=1;
        }
        this.round.graph=graph;
    }
    confirm(player,pending){
        this.sides?.confirm(pending.a,pending.card);
        if(pending.a==='undo')this.progress={};
        this.colors.record(player,pending);
    }
    adjust(v,values,index,profile){
        // Gather measurements without double counting first-game exploration.
        if(this.round.prior)this.sides?.adjust(values,index);
        if(profile==='color')this.colors.adjust(v,values);
        return values;
    }
    evidence(view){
        const out={};
        if(this.stacks?.length)out.stacks=this.stacks;
        if(this.runs?.length)out.runs=this.runs;
        if(this.colors.known.size)out.colors=[...this.colors.known];
        const sides=this.sides?.rows.map(row=>row.book).filter(b=>b.seen);
        if(sides?.length)out.sides=sides;
        if(this.round.site && this.round.picks.length){
            const ends=new Map(this.limits);
            learnEnds(this.round,view,ends);
            if(ends.size)out.limits=[...ends];
        }
        return Object.keys(out).length ? out : undefined;
    }
    status(profile){
        if(profile==='gold' || profile==='ordinary')return {};
        const stacks=this.sides?.rows.map(p=>({direction:p.d,remaining:p.remaining,
            visible:!!p.top,measured:!!(p.book.complete || p.book.samples.length)}))??[];
        return {stacks,depthActive:!!this.round.prior && stacks.some(p=>p.visible),
            colorKnown:this.colors.known.size};
    }
}
