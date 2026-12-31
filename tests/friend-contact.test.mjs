import test from 'node:test';
import assert from 'node:assert/strict';
import {VEHICLES} from '../src/vehicles.mjs';
import {carContact,presentFriend,impactDriver,holdContact,stepContact} from '../src/friend-contact.mjs';
import {partyLane} from '../src/friend-room.mjs';

const car=(s,lane,v=40,h=0)=>({s,lane,v,h,gear:1,vehicleId:'max',slip:0,yawRate:0});

test('two to four cars fit on the grid even with the widest model',()=>{
  for(const model of Object.values(VEHICLES))for(const count of [2,3,4]){
    for(let i=0;i<count;i++)for(let j=0;j<i;j++){
      const a=car(0,partyLane(i,count,1)),b=car(0,partyLane(j,count,1));
      assert.equal(carContact(a,b,model),null);
    }
  }
});

test('contacts use vehicle dimensions, yaw and continuous relative motion',()=>{
  const a=car(10,0),b=car(10,2.1);
  assert.equal(carContact(a,b,VEHICLES.max),null);
  assert.ok(carContact(a,b,VEHICLES.visiongt));
  assert.ok(carContact(a,{...b,h:.3},VEHICLES.max));
  const rear=carContact(a,car(2,.3,12),VEHICLES.max,{x:.3,z:6});
  assert.equal(rear.nz,1);
  assert.equal(rear.closing,28);
  assert.equal(carContact(a,car(2,3,12),VEHICLES.max,{x:3,z:6}),null);
});

test('presentation keeps cars on the original side without changing network data',()=>{
  const p=car(33,1);
  const same=car(33,1);
  const right=presentFriend(p,same,VEHICLES.max,{x:2,z:0});
  assert.ok(right.lane>=p.lane+VEHICLES.max.width-.001);
  assert.deepEqual(same,car(33,1));
  const rear=presentFriend(p,car(33.15,1.2),VEHICLES.max,{x:.2,z:-5});
  assert.ok(rear.s<=p.s-VEHICLES.max.length+.001);
  const clear=car(22,1);
  assert.equal(presentFriend(p,clear,VEHICLES.max,{x:0,z:-5}),clear);
});

test('side rubs push apart in simulation time and never advance station',()=>{
  const run=(nx,hz)=>{
    const a=car(70,0,34,.15*nx);
    impactDriver(a,{slot:1,nx,nz:0,closing:6});
    for(let i=0;i<hz;i++)stepContact(a,1/hz);
    assert.equal(a.s,70);
    assert.ok(a.h*nx<=0&&a.v<34);
    return a.lane;
  };
  assert.ok(run(1,100)<-.85);
  assert.ok(Math.abs(run(1,100)+run(-1,50))<.001);
});

test('emergency braking keeps the follower behind until a passing lane opens',()=>{
  const follower=car(95,0,43),leader=car(98,0,18);
  impactDriver(follower,{slot:1,nx:0,nz:1,closing:25});
  impactDriver(leader,{slot:0,nx:0,nz:-1,closing:25});
  assert.ok(follower.v<leader.v);
  assert.equal(leader.s,98);
  for(let i=0;i<70;i++){
    leader.v-=.12;
    follower.v+=.08;
    leader.s+=leader.v*.01;
    follower.s+=follower.v*.01;
    holdContact(follower,leader,.01);
    assert.ok(follower.s<leader.s);
  }
  assert.ok(leader.s-follower.s>4.9);
  follower.lane=3;
  holdContact(follower,leader,.01);
  assert.equal(follower.contactLock,null);
});
