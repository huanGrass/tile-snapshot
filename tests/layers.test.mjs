import test from 'node:test';
import assert from 'node:assert/strict';
import {assessLayers,rewardLayers} from '../experiments/public_rollout/screen_layers.mjs';

const upper=512,lower=513,target=2560;
const top={id:upper+1,face:1,parents:[],ready:true};
const dark={id:target+1,face:3,parents:[top.id],ready:false};
const view={cards:[top,dark],tray:[1,3,3,4,4]};
const grid=nodes=>({site(){},prior:{nodes}});
const book=arr=>({cache:new Map([[upper,arr]])});
test('Only a proven intervening occurrence hides the target from route search',()=>{
 const result=assessLayers(view,grid([[upper],[lower,upper],[target,upper,lower]]));
 assert.equal(result.view.cards[1].face,0);
 assert.equal(view.cards[1].face,3);
 assert.equal(result.view.cards[0],top);
});
test('A later repeat below the target does not prevent a valid clear',()=>{
 assert.equal(assessLayers(view,grid([[upper],[target,upper],[lower,upper,target]])),null);
 assert.equal(assessLayers(view,grid([[upper],[lower,upper]])),null);
});
test('Require all four quarters in a remembered direct reveal',()=>{
 const m=grid([[upper],[lower,upper]]);
 assert.equal(assessLayers(view,m,book([lower,lower,null,lower])),null);
 assert.equal(assessLayers(view,m,book(false)),null);
 assert.equal(assessLayers(view,m,book(Array(4).fill(lower))).view.cards[1].face,0);
});
test('A discarded or complete history cannot add a blocker',()=>{
 assert.equal(assessLayers(view,{site(){},prior:null},book(Array(4).fill(lower))),null);
 assert.equal(assessLayers(view,{slots:[],prior:{nodes:[[target,lower]]}}),null);
});
test('After a random removal only the score may change',()=>{
 const p={x:120,y:120},m={cards:[p,{x:166,y:166}],taken:[p,p],pitch:92};
 const result=rewardLayers(view,m);
 assert.equal(result.view.cards[1].uncertainCover,1);
 assert.equal(result.view.cards[1].face,3);
 assert.deepEqual(result.view.cards[1].parents,[top.id]);
 assert.equal(dark.uncertainCover,undefined);
 assert.equal(rewardLayers(view,{...m,startedComplete:true}),null);
});
test('Do not apply a board-layer penalty to reserve columns or blind edges',()=>{
 for(const flag of ['reserve','blind']){
  const v={...view,cards:[{...top,[flag]:true},dark]};
  assert.equal(assessLayers(v,grid([[upper],[target,lower]])),null);
  assert.equal(rewardLayers(v,{cards:[{x:0,y:0}],taken:[],pitch:92}),null);
 }
});
