import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultProgression, parseProgression, buyUpgrade, vehicleUpgrades,
  upgradeMultipliers, settleRaceRewards, levelFromXp, rankForLevel
} from '../src/progression.mjs';

test('progression parses safely, purchases upgrades, and computes physics multipliers', () => {
  const p0 = parseProgression('not-json');
  assert.equal(p0.cr, 800);
  assert.equal(p0.contracts.length, 3);

  const buy1 = buyUpgrade(p0, 'max', 'motor');
  assert.equal(buy1.ok, true);
  assert.equal(buy1.newLevel, 1);
  assert.equal(buy1.prog.cr, 200);

  const fail = buyUpgrade(buy1.prog, 'max', 'motor');
  assert.equal(fail.ok, false);
  assert.equal(fail.reason, 'insufficient_cr');

  const mult = upgradeMultipliers(vehicleUpgrades(buy1.prog, 'max'));
  assert.ok(mult.topScale > 1 && mult.powerScale > 1);
  assert.equal(mult.totalLevel, 1);
});

test('settleRaceRewards awards CR, XP, clears matching contracts, and levels up driver', () => {
  const start = defaultProgression();
  const res = settleRaceRewards(start, {
    finished: true, won: true, distanceKm: 6.0, difficulty: 'expert',
    skillScore: 1200, topSpeed: 290, perfectLaunches: 1, nearMisses: 4,
    driftTotal: 800, apexHits: 4, rewindsUsed: 0, weather: 'rain'
  });
  assert.ok(res.earnedCr > 800);
  assert.ok(res.earnedXp > 350);
  assert.ok(res.clearedContracts.length >= 1, 'should clear at least one active contract');
  assert.equal(res.prog.contracts.length, 3, 'should refill contracts back to 3');
  assert.ok(res.afterLevel >= 2, 'high XP race should level up from Lv.1');
  assert.ok(rankForLevel(levelFromXp(res.prog.xp).level).title.length > 0);
});
