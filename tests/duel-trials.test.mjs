import test from 'node:test';
import assert from 'node:assert/strict';
import {readSetup} from '../src/friend-room.mjs';
import {newTrial,trialGates,readGate,acceptMarks,trialPoints} from '../src/duel-trials.mjs';

const setup={route:'cyber',vehicle:'max',weather:'rain',mode:'sprint',maxPlayers:4};
test('trial types support parties with no AI and use ordered track markers',()=>{
  for(const rule of ['slalom','radar','sectors']){
    assert.deepEqual(readSetup({...setup,rule,ai:'expert'}),{...setup,rule});
    const trial=newTrial(rule);
    const gates=trialGates(trial,2600,[450,1150,1900]);
    assert.equal(gates.length,trial.count);
    assert.ok(gates.every(({s},i)=>s>(gates[i-1]?.s??0)&&s<=2600));
  }
  assert.equal(readSetup({...setup,rule:'__proto__'}),null);
});

test('interpolation measures the exact crossing and disallows reversing through a gate',()=>{
  const p={s:105,v:70,lane:2,previous:{s:95,v:50,lane:0}};
  const gate={s:100,lane:1,halfWidth:1.55};
  assert.equal(readGate('radar',gate,p,12,.2),216);
  assert.equal(readGate('sectors',gate,p,12,.2),1190);
  assert.equal(readGate('slalom',gate,p,12,.2),100);
  assert.equal(readGate('slalom',{...gate,lane:2},p,12,.2),60);
  assert.equal(readGate('slalom',{...gate,lane:-2},p,12,.2),0);
  assert.equal(readGate('slalom',gate,{...p,s:93,previous:{s:102}},12,.2),null);
});

test('marks are bounded, write-once and recover from a missing partial update',()=>{
  const radar=newTrial('radar');
  assert.equal(acceptMarks(radar,1,[201],12,2600),true);
  for(const marks of [null,[],[201],[202,220],[201,NaN],[201,469],[201,1,1,1],[201,-1]]){
    assert.equal(acceptMarks(radar,1,marks,33,2600),false);
  }
  assert.equal(acceptMarks(radar,1,[201,220,240],50,2600,49),true);
  assert.equal(trialPoints(radar,1,[0,1]),661);
  assert.equal(acceptMarks(newTrial('slalom'),0,[100,90],30,2600),false);
  const timed=newTrial('sectors');
  for(const marks of [[0],[1190,1180],[1200,8500],[450,800],[1200,2400,3600,4800,6000]]){
    assert.equal(acceptMarks(timed,1,marks,65,2600,marks.length===5?64:null),false);
  }
});

test('each sector compares leg times rather than cumulative order and excludes DNF',()=>{
  const trial=newTrial('sectors');
  trial.marks=[[1000,2300,3500,4400,5400],[1100,2100,3300,4300,5300],[900],[]];
  assert.equal(trialPoints(trial,0,[0,1,2]),0);
  assert.equal(trialPoints(trial,2,[0,1,2]),1);
  assert.equal(trialPoints(trial,0,[0,1]),4);
  assert.equal(trialPoints(trial,1,[0,1]),3);
  assert.equal(trialPoints(trial,2,[0,1]),0);
});
