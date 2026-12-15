import test from 'node:test';
import assert from 'node:assert/strict';
import {ROUTES, selectTrack, LENGTH, curvature} from '../src/track.mjs';
import {makeGuide, planApproach, laneAt, nearbyCars} from '../src/pace-notes.mjs';
import {getVehicle} from '../src/vehicles.mjs';
import {racingLinePlan} from '../src/club-events.mjs';
import {analogSteer, driveCar} from '../src/driving.mjs';
import {planTraffic} from '../src/competition.mjs';
import {createDrift, stepDrift, bankDrift} from '../src/drift.mjs';
import {createSimState, popRewindSnapshot, pushRewindSnapshot} from '../src/sim-telemetry.mjs';

const car = getVehicle('max').physics;

test('guide hugs the track, fits the instance pool, and honours every challenge gate', () => {
  for(const id of Object.keys(ROUTES)) {
    selectTrack(id);
    const {gates}=racingLinePlan(LENGTH,'master');
    const g=makeGuide(gates);
    for(const gate of gates) assert.ok(Math.abs(laneAt(gate.s,gates)-gate.lane)<1e-9);
    for(let s=-42;s<LENGTH;s+=79){
      assert.ok(Math.abs(laneAt(s,gates))<=3.26);
      const {nodes}=planApproach(g,s,LENGTH,58,car);
      assert.ok(nodes.length<=42);
      assert.ok(nodes.every(n=>n.distance+s<=LENGTH+1e-6&&Number.isFinite(n.point.pitch+n.point.yaw)));
    }
    const before=planApproach(g,LENGTH-2,LENGTH,72,car);
    assert.equal(before.nodes.length,0);
    const loop=planApproach(g,LENGTH-2,Infinity,72,car);
    assert.ok(loop.nodes.length>32);
    assert.deepEqual(loop.nodes[0].point,planApproach(g,-2,Infinity,72,car).nodes[0].point);
  }
});

test('braking advice reacts to weather, slope, speed, thermal fade and distance', () => {
  const road=grade=>({step:4,points:Array.from({length:180},(_,i)=>({
    bend:i===35?.024:0,y:i*4*grade
  }))});
  const g=road(0);
  const dry=planApproach(g,0,500,40,car);
  const wet=planApproach(g,0,500,40,car,.84,.88);
  assert.ok(dry.limit>wet.limit);
  assert.ok(planApproach(road(.09),0,500,40,car).limit>dry.limit);
  assert.ok(planApproach(g,0,500,40,car,1,.8).limit<dry.limit);
  assert.equal(dry.brakeNow,false);
  assert.equal(planApproach(g,90,500,55,car).brakeNow,true);
  assert.equal(planApproach(g,90,125,55,car).brakeNow,false);
  assert.equal(planApproach(g,90,500,15,car).brakeNow,false);
});

test('a right apex has positive lane bias and a left apex negative', () => {
  selectTrack('nord');
  for (const sign of [-1,1]){
    let peak=0;
    for(let s=0;s<LENGTH;s+=4)if(sign*curvature(s,21)>sign*curvature(peak,21))peak=s;
    assert.ok(sign*laneAt(peak)>0);
  }
});

test('proximity indicators distinguish a closing car from an overlapping car', () => {
  const p={s:120,lane:1};
  assert.deepEqual(nearbyCars(p,[{s:112,lane:-1},{s:120,lane:3.3}]),{left:1,right:2});
  assert.deepEqual(nearbyCars(p,[{s:117,lane:1},{s:130,lane:-2}]),{left:0,right:0});
});

test('opponents leave space and check fast traffic before pulling out', () => {
  const p={s:20,lane:2,v:42}, ahead={s:32,lane:2,v:26};
  const open=planTraffic(p,[p,ahead],2,55,12);
  assert.ok(open.lane<0 && open.target<42);
  const behind={s:8,lane:-2,v:55};
  assert.equal(planTraffic(p,[p,ahead,behind],2,55,12).lane,2);
  const alongside={s:21,lane:0,v:42};
  assert.ok(planTraffic(p,[p,alongside],-.6,50,12).lane>=2.3);
});

test('analogue steering is symmetric, monotonic and retains full lock', () => {
  for(const dz of [.06,.12]){
    assert.equal(analogSteer(dz,dz),0);
    assert.equal(analogSteer(1,dz),1);
    let last=0;
    for(let i=1;i<=100;i++){
      const steer=analogSteer(i/100,dz);
      assert.ok(steer>=last && Math.abs(steer+analogSteer(-i/100,dz))<1e-9);
      last=steer;
    }
    assert.ok(analogSteer(.23,dz)<(.23-dz)/(1-dz));
    assert.ok(analogSteer(.8,dz)>(.8-dz)/(1-dz));
  }
});

test('drive mode drift bonus reaches the banked score and does not multiply twice', () => {
  function score(driftBonus){
    const drift=createDrift();
    for(let i=0;i<150;i++)stepDrift(drift,{v:30,h:.15},{driftBonus},false,{},.01);
    bankDrift(drift);
    assert.equal(drift.total,drift.event.points);
    return drift.total;
  }
  assert.ok(Math.abs(score(1.25)-score(1)*1.25)<2);
});

test('rewind captures only sampled ticks and discards abandoned history', () => {
  const sim=createSimState();
  let calls=0;
  for(let i=1;i<=1000;i++)pushRewindSnapshot(sim,()=>{calls++;return i;},.01);
  assert.equal(calls,100);
  assert.equal(popRewindSnapshot(sim),700);
  assert.equal(popRewindSnapshot(sim),400);
  assert.equal(popRewindSnapshot(sim),100);
  assert.equal(popRewindSnapshot(sim),null);
});


test('tyre scrub costs speed in excessive cornering without taxing a clean bend', () => {
  function speedAfter(bend) {
    const p={vehicleId:'max',s:0,v:48,h:0,steer:0,lane:0,slip:0,yawRate:0,pitch:0,roll:0};
    for(let t=0;t<20;t++)driveCar(p,{gas:true,brake:false,steerAxis:0},0,bend,0,.01);
    return p.v;
  }
  assert.equal(speedAfter(.003), speedAfter(0));
  assert.equal(speedAfter(-.024), speedAfter(.024));
  assert.ok(speedAfter(.024)<speedAfter(0)-1);
});
