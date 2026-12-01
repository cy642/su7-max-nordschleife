import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSimState, stepSimState, tyreGripFactor, brakeFadeFactor,
  evaluateLaunch, pushRewindSnapshot, popRewindSnapshot, getDriveMode
} from '../src/sim-telemetry.mjs';

test('tyre thermal window warms into optimal grip peak and fades when overheated', () => {
  const cold = tyreGripFactor([44, 44, 44, 44], 0);
  const optimal = tyreGripFactor([84, 84, 84, 84], 0);
  const hot = tyreGripFactor([132, 132, 132, 132], 0);
  assert.ok(optimal > cold, 'warmed tyres should grip better than cold tyres');
  assert.ok(optimal > hot, 'overheated tyres should lose grip');
  assert.ok(tyreGripFactor([115, 115, 115, 115], 3) > tyreGripFactor([115, 115, 115, 115], 0), 'semi-slick upgrade widens thermal window');
});

test('brake thermal heat rises under heavy braking and resists fade with carbon-ceramic upgrade', () => {
  const sim = createSimState();
  for (let i = 0; i < 120; i++) {
    stepSimState(sim, { speed: 60, brake: 1, gas: 0, latAcc: 4, driveMode: 'track' }, 0.05);
  }
  assert.ok(sim.brakeTemp > 250, 'sustained braking heats brake discs');
  assert.ok(brakeFadeFactor(600, 3) > brakeFadeFactor(600, 0), 'upgraded carbon-ceramic brakes resist fade');
});

test('KERS regenerative braking charges and refunds boost cooldown', () => {
  const sim = createSimState();
  let refunded = 0;
  for (let i = 0; i < 200; i++) {
    const res = stepSimState(sim, { speed: 50, brake: 1, gas: 0, driveMode: 'track' }, 0.05);
    refunded += res.kersBoostRefund;
  }
  assert.ok(refunded >= 4.5, 'KERS full bar should refund boost cooldown');
});

test('perfect launch evaluation and 3-second rewind ring buffer work deterministically', () => {
  const sim = createSimState();
  sim.launchZone = 0.68;
  assert.equal(evaluateLaunch(sim, true), 'perfect');
  assert.ok(sim.launchBoostTimer > 2.0);

  for (let i = 0; i < 30; i++) {
    pushRewindSnapshot(sim, { s: i * 10, v: 40 }, 0.16);
  }
  const snap = popRewindSnapshot(sim, 3.0);
  assert.ok(snap && snap.s < 200, 'rewind restores earlier track position');
  assert.equal(sim.rewindsLeft, 2);
  assert.equal(getDriveMode('unknown').id, 'sport');
});
