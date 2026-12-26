import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultMix,readMix,drivingMix,trafficMix,passCue,seamless} from '../src/audio-mix.mjs';

const car={vehicleId:'max',v:42,lane:0,gear:1,s:10,previous:{s:9.58}};
const mix=(p={},i={},env={})=>drivingMix({...car,...p},{gas:1,...i},{cover:0,...env});

test('audio settings keep intentional mute and zero values and reject non-numeric data',()=>{
  assert.deepEqual(readMix(null),defaultMix);
  assert.deepEqual(readMix({enabled:false,master:0,drive:-10,road:130,traffic:'loud',cues:NaN}),
    {...defaultMix,enabled:false,master:0,drive:0,road:100});
});

test('stopped car is silent on dry tarmac, reverse uses the correct pedal',()=>{
  const stopped=mix({v:0});
  for(const item of Object.values(stopped))if(typeof item==='object')assert.equal(item.level,0);
  const reverse=mix({v:-6,gear:-1},{gas:0,brake:1});
  assert.equal(reverse.regen.level,0);
  assert.ok(reverse.motor.level>mix({v:-6,gear:-1},{gas:1}).motor.level);
});

test('gearing and drivetrain layers distinguish all five vehicles',()=>{
  const cars=['su7','max','yu7gt','ultra','visiongt'].map(vehicleId=>mix({vehicleId}));
  assert.equal(new Set(cars.map(item=>item.motor.rate)).size,5);
  assert.equal(cars[0].twin.level,0);
  assert.ok(cars[2].twin.level>0);
  assert.ok(mix({v:72}).motor.rate>mix().motor.rate);
  assert.ok(mix({},{boost:true}).motor.level>mix().motor.level);
  assert.ok(mix({},{gas:0,brake:1}).regen.level>mix({},{gas:0}).regen.level);
  assert.equal(mix({},{gas:1,brake:1}).twin.level,0);
});

test('slipstream, cabin and covered road change wind, EQ, rain and tunnel reflections',()=>{
  const dry=mix(), wet=mix({},{},{wet:true});
  const enclosed=mix({},{},{wet:true,cover:1});
  assert.equal(dry.rain.level,0);
  assert.ok(enclosed.echo>wet.echo && enclosed.rain.level<wet.rain.level*.1);
  assert.ok(mix({},{draft:1}).wind.level<dry.wind.level);
  const cabin=mix({},{},{cabin:true});
  assert.ok(cabin.filter<dry.filter && cabin.wind.level<dry.wind.level);
});

test('rough shoulder tracks the side of the car and never plays on the runway',()=>{
  const r=mix({lane:7}), l=mix({lane:-7});
  assert.ok(r.gravel.level>0 && r.gravel.pan>0);
  assert.equal(r.gravel.pan,-l.gravel.pan);
  assert.equal(mix({lane:7},{},{runway:true,kerb:true}).gravel.level,0);
  assert.ok(mix({},{handbrake:true}).skid.level>mix().skid.level);
});

test('rival motion affects pan, apparent pitch, distance and brake level',()=>{
  const behind={s:4,lane:-3,v:56,grid:1}, front={...behind,s:16};
  const left=trafficMix(car,behind);
  assert.ok(left.pan<0 && left.level>0);
  assert.equal(-left.pan,trafficMix(car,behind,true).pan);
  assert.ok(left.rate>trafficMix(car,front).rate);
  assert.ok(left.level>trafficMix(car,{...behind,brakeTime:.1}).level);
  assert.equal(trafficMix(car,{...behind,s:70}).level,0);
});

test('one pass cue fires per crossing, even with two vehicles moving in the same direction',()=>{
  for(const side of [-1,1]){
    for(const dv of [-12,12]){
      let count=0;
      for(let tick=0;tick<200;tick++){
        const gap=(tick-100)*dv*.01;
        const r={v:car.v+dv,s:car.s+gap,lane:side*3,previous:{s:car.previous.s+gap-dv*.01}};
        const cue=passCue(car,r);
        if(cue){count++;assert.equal(Math.sign(cue.pan),side);}
      }
      assert.equal(count,1);
    }
  }
  assert.equal(passCue(car,{...car,lane:3,v:car.v+.2}),null);
});

test('loop splice preserves continuous neighbouring samples across the seam',()=>{
  const raw=Float32Array.from({length:3000},(_,i)=>Math.sin(i*.017));
  const loop=seamless(raw,1000);
  assert.equal(loop[0],raw[90+loop.length]);
  assert.equal(loop.at(-1),raw[90+loop.length-1]);
  assert.equal(loop[160],raw[250]);
  assert.throws(()=>seamless(raw.slice(0,90),1000));
});
