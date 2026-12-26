import test from 'node:test';
import assert from 'node:assert/strict';
import {driverStyle, planTraffic, rivalProfile, stepRacePack} from '../src/competition.mjs';
import {ROUTES, selectTrack, sample} from '../src/track.mjs';
import {WEATHERS} from '../src/weather.mjs';
import {contact, footprint} from '../src/contact.mjs';

const parked = (s, lane=0) => ({s, lane, v:0, h:0, slip:0});
const grid = () => Array.from({length:5}, (_,i) => ({
  ...parked(-(i+1)*7, i%2 ? 2.25 : -2.25),
  grid:i, home:(i%2 ? 1 : -1)*(1.5+.22*i)
}));

test('launch, braking and slipstream have distinct strengths at a fixed class and tier', () => {
  const profiles=grid().map(c=>rivalProfile('sport','max',driverStyle(c.grid)));
  assert.equal(new Set(profiles).size,5);
  assert.ok(profiles[4].acceleration(0,0)>profiles[0].acceleration(0,0));
  assert.ok(profiles[1].braking>profiles[0].braking);
  const car={s:0,lane:0,v:45,grid:2}, leader={s:15,lane:0,v:44};
  const plan=planTraffic(car,[car,leader],1.5,65,12,.01);
  assert.equal(plan.state.action,'draft');
  assert.ok(plan.state.draft>0);
  const ordinary=planTraffic({...car,grid:1},[leader],1.5,65,12,.01);
  assert.equal(ordinary.state.action,'pass');
  assert.ok(profiles[2].acceleration(45,0,1-.38*plan.state.draft)>profiles[2].acceleration(45,0));
});

test('a committed pass holds its side, leaves lateral room and clears eliminated drivers', () => {
  const car={s:0,lane:0,v:40,grid:1}, leader={s:12,lane:0,v:35,grid:0};
  const plan=bend=>planTraffic(car,[car,leader],0,50,10,.01,bend);
  car.racecraft=plan(.003).state;
  assert.equal(car.racecraft.action,'pass');
  assert.equal(car.racecraft.side,1);
  assert.ok(plan(-.01).lane>2.8);
  const alongside={s:0,lane:2.9,v:41,grid:3};
  const blocked=planTraffic(car,[car,leader,alongside],0,50,10,.01,-.01);
  assert.ok(blocked.lane<=.1);
  const after=planTraffic(car,[car],0,50,10,.01);
  assert.equal(after.state.action,'line');
  assert.equal(after.state.side,0);
  assert.ok(after.state.wait>0);
});

test('a defender may protect the inside once, never steer into an overlapping car', () => {
  const car={s:22,lane:0,v:38,grid:3}, threat={s:3,lane:.15,v:40};
  const plan=(dt,bend)=>planTraffic(car,[car,threat],0,55,12,dt,bend);
  car.racecraft=plan(.01,.012).state;
  assert.equal(car.racecraft.action,'defend');
  assert.equal(car.racecraft.side,1);
  assert.ok(plan(.45,-.012).lane>2);
  assert.equal(plan(1.4,-.012).state.action,'line');
  assert.ok(car.racecraft.defendWait>0);
  threat.s=20; threat.lane=-2.9;
  assert.ok(plan(.1,-.012).lane>=-.1);
});

test('racecraft rewinds with only flat car and strategy snapshots, independent of iteration order', () => {
  selectTrack('nord');
  const pack=grid(), player=parked(-42,2.25);
  function advance(cars, count) {
    for(let step=0;step<count;step++)stepRacePack(cars,player,.01,'sport','max',WEATHERS.clear);
  }
  advance(pack,850);
  const snapshot=pack.map(car=>({...car,racecraft:{...car.racecraft}}));
  for(const car of snapshot)assert.ok(Object.values(car.racecraft).every(v=>v==null||typeof v!=='object'));
  advance(pack,300);
  advance(snapshot.reverse(),300);
  assert.deepEqual(snapshot.reverse(),pack);
});

test('a stopped car ahead of a tightly packed grid can be passed on all nine courses', () => {
  for(const route of Object.values(ROUTES)){
    selectTrack(route.id);
    for(const lane of [0,-1.25,2.25]){
      const player=parked(45,lane), rivals=grid();
      for(let i=0;i<1000 && rivals.some(c=>c.s<70);++i){
        stepRacePack(rivals,player,.02,'master','visiongt',WEATHERS.rain);
        for(const car of rivals)assert.ok(Math.abs(car.lane)<5);
      }
      assert.ok(rivals.every(c=>c.s>=70),route.id+' at '+lane);
    }
  }
});

test('a queued car can rejoin after the immediate leader reveals slower traffic', () => {
  for(const [id,s,lane,v] of [['cyber',430,0,0],['duku',80,-2.25,5.1]]){
    selectTrack(id);
    const player={...parked(s,lane),v}, rivals=grid();
    for(let i=0;i<1200;i++){
      player.s+=v*.025;
      stepRacePack(rivals,player,.025,'expert','max',WEATHERS.clear);
    }
    assert.ok(rivals.every(car=>car.s>player.s+10),id);
  }
});

test('the pack finishes the Nord sprint in tier order without overlap or pacing from the player', () => {
  selectTrack('nord');
  let previousTime=Infinity;
  for(const tier of ['club','sport','expert','master']){
    const cars=grid(), player=parked(-42,2.25);
    let firstTime=Infinity;
    const actions=new Set();
    for(let i=1;i<=5000 && cars.some(c=>!c.finish);i++){
      stepRacePack(cars,player,.025,tier,'max',WEATHERS.clear);
      const boxes=cars.map(car=>footprint(sample,car));
      for(const [j,car] of cars.entries()){
        for(let k=0;k<j;k++)assert.equal(contact(boxes[j],boxes[k]),null);
        actions.add(car.racecraft.action);
        if(!car.finish&&car.s>=3200)car.finish=i*.025;
        if(car.finish)firstTime=Math.min(firstTime,car.finish);
      }
    }
    assert.ok(cars.every(c=>c.finish),tier);
    assert.ok(firstTime<previousTime*.97,tier);
    assert.ok(actions.has('pass')&&actions.has('draft')&&actions.has('defend'));
    previousTime=firstTime;
  }
});
