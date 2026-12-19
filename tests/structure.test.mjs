import test from 'node:test';
import assert from 'node:assert/strict';
import {PlayHint} from '../experiments/public_rollout/screen_strategy.mjs';
import {ManualHistory} from '../experiments/public_rollout/screen_learning.mjs';
import {ScreenSession} from '../experiments/public_rollout/screen_session.mjs';
import {TemplateRound} from '../experiments/public_rollout/screen_template.mjs';
import {Remaining} from '../experiments/public_rollout/screen_structure.mjs';

const card=(x,face,parents=[],y=150)=>({x,y,face,parents,blind:false,reserve:false});
const frame=(cards, tray=[], rules='gold')=>({cards,tray,pitch:96,items:{revive:1,move_out:1,undo:1,shuffle:1},rules});
function prior(input,model){
    const seed=new ManualHistory('test',input,null), site=seed.round.site;
    const [a,b,c]=input.cards.map(t=>site(t)*512);
    const data={version:1,rounds:1,anchor:seed.anchor,...model(a,b,c)};
    const h=new ManualHistory('test',input,data);
    h.save=value=>{h.saved=value;};
    assert.ok(h.prior);
    return h;
}

for(const rules of ['gold','ordinary','world']){
    test('Incomplete '+rules+' board supplies a real multi-blocker route',()=>{
        const input=frame([card(120,1),card(216,2),card(168,3,[0],198)],[],rules);
        const h=prior(input,(a,b,c)=>({nodes:[[a],[b],[c,a,b]]}));
        const hint=new PlayHint(input,h);
        const result=hint.advise(input);
        const {v}=hint.session.observation, m=hint.session.base.memory;
        assert.equal(hint.session.complete,false);
        assert.ok(m.shape.sequence.length>=3);
        assert.equal(m.shape.blockers[m.slots.get(v.cards[2].id)].length,2);
        assert.deepEqual(v.cards[2].parents,[v.cards[0].id,v.cards[1].id]);
        assert.ok([0,1].includes(result.index));
        assert.deepEqual(input.cards[2].parents,[0]);
    });
}
test('A confirmed invisible intervening layer cannot become a shortcut',()=>{
    const input=frame([card(120,1),card(312,2),card(168,3,[0],198)]);
    const h=prior(input,(a,b,c)=>({nodes:[[a],[b],[a+1,a],[c,a,a+1]]}));
    const hint=new PlayHint(input,h);
    hint.advise(input);
    assert.equal(hint.session.observation.v.cards[2].face,0);
    assert.equal(input.cards[2].face,3);
});
test('Runs after payout add depth without creating a clickable card or confirmed layer',()=>{
    const input=frame([card(120,1),card(312,2)]);
    const h=prior(input,(a,b)=>({nodes:[[a],[b]],world:{runs:[[a/512,a/512,a/512]]}}));
    const hint=new PlayHint(input,h);
    hint.advise(input);
    const m=hint.session.base.memory,{v}=hint.session.observation;
    assert.ok(m.shape.work[m.slots.get(v.cards[0].id)]>=2);
    assert.equal(v.cards.length,2);
    assert.equal(h.original.nodes.length,2);
    assert.equal(h.known,2);
});
test('Post-reward projection rematches repeats, ignores a missing top and restores undo',()=>{
    const r=new TemplateRound([[120,150,false,[]],[216,150,false,[]],[312,150,false,[]],
        [120,150,false,[0]],[120,150,false,[0,3]]],96);
    const s=new ScreenSession(r,96,{maxFace:17});
    const input=frame([card(120,17),card(216,2),card(312,4)]);
    input.cards.forEach((c,i)=>{c.slot=i;});
    const rest=new Remaining(s,input,input.cards[0]);
    const m=s.base.memory;
    const project=()=>{
        const cards=[card(120,5),card(312,4),card(520,3)];
        const v={cards:cards.map((c,i)=>({...c,id:30+i,ready:true})),tray:[]};
        m.pressure=()=>[0,0,2];
        rest.observe(s,frame(cards),{v,index:[0,1,2]});
        assert.ok(m.pressure(v).every(Number.isFinite));
        assert.equal(m.slots.has(32),false);
        assert.equal(v.cards[2].ready,true);
    };
    project();
    assert.equal(m.live[0],0);
    assert.equal(m.live[1],0);
    assert.equal(m.slots.get(30),3);
    rest.confirm(m,{a:30,card:card(120,5)});
    project();
    assert.equal(m.slots.get(30),4);
    rest.confirm(m,{a:'undo'});
    project();
    assert.equal(m.slots.get(30),3);
});
test('An ambiguous triple involving a reserve column requires explicit confirmation',()=>{
    const reserve={...card(440,5),reserve:true};
    const before=frame([card(120,5),card(312,6),reserve],[2,9,3,5,5,12],'auto');
    const after=frame([card(120,2),card(312,6),reserve],[2,9,3,12],'auto');
    const hint=new PlayHint(before);
    hint.allowRepeatPrompt=true;
    hint.advise(before);
    assert.equal(hint.advise(after),null);
    assert.deepEqual(hint.repeatChoices.map(c=>c.index),[0,2]);
    assert.equal(hint.steps,0);
    assert.equal(hint.advise({...after,confirmPick:0}).steps,1);
});
test('Include the board when two identical reserve tops could also explain the tray',()=>{
    const same=[card(120,11),card(312,6),{...card(440,11),reserve:true},{...card(536,11),reserve:true}];
    const input=frame(same,[5,2,6,1,11],'gold');
    const after=frame(same,[5,2,6,1,11,11],'gold');
    const hint=new PlayHint(input);
    hint.allowRepeatPrompt=true;
    hint.advise(input);
    assert.equal(hint.advise(after),null);
    assert.deepEqual(hint.repeatChoices.map(c=>c.index),[0,2,3]);
    assert.equal(hint.advise({...after,confirmPick:0}).steps,1);
});

