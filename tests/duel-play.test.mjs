import test from 'node:test';
import assert from 'node:assert/strict';
import {advancePlay,applyEvent,drivePower,gateAt,newPlay,prize,usePower} from '../src/duel-play.mjs';
import {FriendRoom,readSetup} from '../src/friend-room.mjs';

const setup={route:'cyber',vehicle:'max',weather:'clear',mode:'sprint'};
const car=(s,lane=0,v=31)=>({s,lane,v,h:0,gear:1});
const input=()=>({powerScale:1,dragScale:1,topScale:1,gas:1});
function pair(rule){
  const a=newPlay(rule,1,2600),b=newPlay(rule,1,2600);
  function send(event){
    const cloned=JSON.parse(JSON.stringify(event));
    assert.equal(applyEvent(b,cloned),true);
    assert.equal(applyEvent(b,cloned),false);
    assert.deepEqual(b.cars,a.cars);
  }
  return {a,b,send};
}

test('arcade modes require exactly two humans and never enable AI',()=>{
  for(const rule of ['items','bumper','bomb']){
    assert.deepEqual(readSetup({...setup,rule,maxPlayers:2}),{...setup,rule});
    assert.equal(readSetup({...setup,rule,maxPlayers:3}),null);
    assert.equal(readSetup({...setup,rule,ai:'sport'}),null);
  }
  for(const rule of ['race','drift',undefined])assert.equal(newPlay(rule,1,2600),null);
  assert.equal(readSetup({...setup,rule:'unknown'}),null);
});

test('a dash has a cooldown, moves both cars apart and cannot double hit',()=>{
  const {a,send}=pair('bumper');
  assert.ok(usePower(a,1,0,1,send));
  assert.equal(usePower(a,1,1,1.1,send),false);
  advancePlay(a,[car(10,-2),car(10,2)],1.1,send);
  assert.equal(a.cars[1].hits,0);
  advancePlay(a,[car(13,-1),car(13,.9)],1.2,send);
  advancePlay(a,[car(14,-1),car(14,.9)],1.3,send);
  assert.equal(a.cars[1].hits,1);
  const victim=car(0,-1),attacker=car(0,1);
  drivePower(a.cars[0],victim,input(),.05,1.31,true,0);
  drivePower(a.cars[1],attacker,input(),.05,1.31,true,0);
  assert.ok(attacker.lane>1&&victim.lane< -1&&victim.v<31&&attacker.v>31);
  assert.equal(usePower(a,1,0,8,send),false);
  assert.ok(usePower(a,1,1,8,send));
});

test('swept contact catches overtakes between packets but ignores other lanes',()=>{
  const {a,send}=pair('bumper');
  advancePlay(a,[car(10,1,95),car(16,1,15)],2,send);
  advancePlay(a,[car(27,1,95),car(19,1,15)],2.18,send);
  assert.equal(a.cars[0].hits,1);
  advancePlay(a,[car(32,2,80),car(40,-2,10)],4,send);
  advancePlay(a,[car(48,2,80),car(42,-2,10)],4.2,send);
  assert.equal(a.cars[0].hits,1);
});

test('pickups are per driver, cannot be farmed or overwritten and swap on rematch',()=>{
  const {a,send}=pair('items');
  advancePlay(a,[car(gateAt(0)),car(0)],4,send);
  assert.equal(a.cars[0].item,'pulse');
  assert.equal(a.cars[1].item,'');
  advancePlay(a,[car(50),car(115)],5,send);
  advancePlay(a,[car(395),car(115)],11,send);
  assert.equal(a.cars[0].item,'pulse');
  assert.equal(a.cars[0].next,2);
  assert.equal(a.cars[1].item,'shield');
  assert.equal(prize(2,0,0),'shield');
  assert.equal(prize(2,1,0),'pulse');
  assert.equal(prize(1,1,2),'surge');
  assert.equal(usePower(a,0,89,11.1,send),false);
});

test('shield blocks one pulse, unprotected hits slow the target, turbo expires',()=>{
  const {a,send}=pair('items');
  const gate=(s,t)=>advancePlay(a,[car(s),car(s)],t,send);
  gate(100,4);
  assert.ok(usePower(a,0,1,4.1,send));
  assert.equal(usePower(a,0,1,4.3,send),false);
  assert.ok(usePower(a,1,1,5.5,send));
  gate(200,6.1);
  assert.equal(a.cars[1].shield,0);
  assert.equal(a.cars[1].slow,0);
  gate(400,10);
  assert.ok(usePower(a,1,3,10.1,send));
  gate(500,12.1);
  assert.equal(a.cars[1].hits,1);
  assert.ok(a.cars[0].slow>12.1);
  gate(700,17);
  assert.ok(usePower(a,1,5,17.1,send));
  const p=car(700),i=input();
  drivePower(a.cars[1],p,i,.1,17.2,false,0);
  assert.ok(p.v>31&&i.powerScale>1);
  const old=p.v;
  drivePower(a.cars[1],p,input(),.1,22,false,0);
  assert.equal(p.v,old);
});

test('latency correction uses measured acceleration and limits stale lateral prediction',()=>{
  const room=new FriendRoom({host:true,setup});
  room.total=2600;room.rtt=720;
  const frames=[{...car(99.0125,-.1,19.5),t:4.95},{...car(100,0,20),t:5}];
  const pos=room.sampleFrames(frames,5.36);
  assert.ok(Math.abs(pos.s-(100+20*.36+5*.36**2))<.01);
  assert.ok(Math.abs(pos.lane-.32)<.01);
  assert.ok(room.sampleFrames(frames,10).s<111);
  assert.equal(frames[1].s,100);
});

test('a late pose uses the actual historical lane, never an extrapolated hit',()=>{
  const room=new FriendRoom({host:true,setup:{...setup,rule:'bumper'}});
  room.total=2600;room.phase='racing';room.play=newPlay('bumper',1,2600);
  room.history=[{...car(54,-2),t:3},{...car(61,-2),t:3.3}];
  room.guests.set(1,{welcomed:true,slot:1,frames:[{...car(54,2),t:3}]});
  room.publishPlay=()=>assert.fail('unexpected collision');
  room.updatePlay(car(65,2),3.4);
  assert.equal(room.play.seq,0);
});

test('a timely shield survives network delay but a late press cannot block',()=>{
  for(const offset of [-.1,.1]){
    const {a,send}=pair('items');
    const poses=[car(100),car(100)];
    advancePlay(a,poses,4,send);
    usePower(a,0,1,4.2,send,.78);
    const deadline=a.cars[1].incoming;
    advancePlay(a,poses,deadline+.2,send);
    assert.equal(a.cars[1].incoming,deadline);
    usePower(a,1,1,deadline+.5,send,.78,deadline+offset);
    advancePlay(a,poses,deadline+.8,send);
    assert.equal(a.cars[0].hits,offset<0?0:1);
    assert.equal(a.cars[1].slow>0,offset>0);
    assert.equal(a.cars[1].incoming,0);
  }
});


test('bomb follows contact without resetting its fuse or transferring twice on a rub',()=>{
  const {a,b,send}=pair('bomb');
  const poses=[car(28,-2),car(25,2)];
  advancePlay(a,poses,3.99,send);
  assert.equal(a.bomb.owner,null);
  advancePlay(a,poses,4,send);
  assert.equal(a.bomb.owner,0);
  const touching=[car(33,-.6),car(33,.6)];
  advancePlay(a,touching,4.1,send);
  advancePlay(a,touching,5.4,send);
  assert.equal(a.bomb.owner,1);
  assert.equal(a.bomb.at,16);
  assert.deepEqual(a.bomb.passes,[1,0]);
  advancePlay(a,[],16,send);
  assert.equal(a.bomb.owner,null);
  assert.deepEqual(a.bomb.bursts,[0,1]);
  assert.equal(a.cars[1].slow,18);
  advancePlay(a,poses,21,send);
  assert.equal(a.bomb.owner,0);
  assert.deepEqual(b.bomb,a.bomb);
  assert.deepEqual(newPlay('bomb',2,2600).bomb.bursts,[0,0]);
});

test('only a valid bomb holder can trigger a burst and the finish stops all powers',()=>{
  const {a,send}=pair('bomb');
  const poses=[car(3),car(40)];
  advancePlay(a,poses,4,send);
  for(const [slot,t] of [[1,7],[0,16]]){
    assert.equal(applyEvent(a,{type:'burst',seq:2,slot,t}),false);
  }
  const room=new FriendRoom({host:true,setup:{...setup,rule:'bomb'}});
  room.play=a;room.phase='racing';room.localFinish=7;
  room.updatePlay(poses[0],20);
  assert.equal(room.activatePower(),false);
  assert.equal(a.seq,1);
});
