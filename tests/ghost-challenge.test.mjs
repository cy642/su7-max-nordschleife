import test from 'node:test';
import assert from 'node:assert/strict';
import {createRecorder, recordGhost, ghostPose, ghostTimeAt} from '../src/ghost.mjs';
import {
  encodeChallenge,
  decodeChallenge,
  parseChallengeToken,
  compareChallenge,
  challengeShareText,
  readDriverName,
  escapeHtml
} from '../src/ghost-challenge.mjs';

test('driver name sanitization and HTML escaping prevent XSS and enforce length', () => {
  assert.equal(readDriverName('  陈泳\n\tSU7  '), '陈泳 SU7');
  assert.equal(readDriverName('1234567890ABCDEF'), '1234567890');
  assert.equal(readDriverName('   ', '车手'), '车手');
  assert.equal(escapeHtml('<img src=x onerror="alert(1)">'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
});

test('ghost challenge encodes sprint lap into compact URL token and decodes faithfully', () => {
  const rec = createRecorder();
  for (let i = 0; i <= 620; i++) {
    const t = i * 0.1;
    const s = Math.min(3200, 0.5 * 9 * Math.min(t, 6) ** 2 + Math.max(0, t - 6) * 51);
    const lane = Math.sin(t * 0.35) * 2.4;
    const h = Math.cos(t * 0.35) * 0.12;
    recordGhost(rec, t, {s, lane, h});
  }
  const token = encodeChallenge({
    name: '秋名车神',
    paint: '#e6592e',
    route: 'fuji',
    vehicle: 'ultra',
    weather: 'rain',
    eventType: 'drift',
    mode: 'sprint',
    sector: 'garden',
    difficulty: 'expert',
    tune: 'drift',
    driveMode: 'master',
    upgrades: {motor: 3, brake: 2, tyre: 3, aero: 1},
    time: 62.04,
    drift: 4860,
    recorder: rec
  });
  assert.ok(typeof token === 'string' && token.length < 850, `expected compact URL token, got ${token?.length}`);

  const shareMsg = challengeShareText({
    token, name: '秋名车神', route: 'fuji', vehicle: 'ultra', eventType: 'drift', time: 62.04, drift: 4860
  }, t => t.toFixed(2) + 's');
  assert.equal(parseChallengeToken(shareMsg), token);

  const decoded = decodeChallenge(shareMsg);
  assert.ok(decoded);
  assert.equal(decoded.name, '秋名车神');
  assert.equal(decoded.paint, '#e6592e');
  assert.equal(decoded.route, 'fuji');
  assert.equal(decoded.vehicle, 'ultra');
  assert.equal(decoded.weather, 'rain');
  assert.equal(decoded.eventType, 'drift');
  assert.equal(decoded.difficulty, 'expert');
  assert.equal(decoded.tune, 'drift');
  assert.equal(decoded.driveMode, 'master');
  assert.deepEqual(decoded.upgrades, {motor: 3, brake: 2, tyre: 3, aero: 1});
  assert.equal(decoded.time, 62.04);
  assert.equal(decoded.drift, 4860);

  // Pose & split interpolation work directly with ghostPose / ghostTimeAt
  const poseMid = ghostPose(decoded.ghost, 25);
  assert.ok(poseMid && poseMid.s > 900 && Math.abs(poseMid.lane) <= 2.5);
  const splitAt1000 = ghostTimeAt(decoded.ghost, 1000);
  assert.ok(Number.isFinite(splitAt1000) && splitAt1000 > 18 && splitAt1000 < 30);

  // Outcome comparisons
  assert.equal(compareChallenge(decoded, 63.1, 5100).won, true);
  assert.equal(compareChallenge(decoded, 60.0, 4200).won, false);
  const timeDecoded = {...decoded, eventType: 'time'};
  assert.equal(compareChallenge(timeDecoded, 61.40).won, true);
  assert.equal(compareChallenge(timeDecoded, 62.04).draw, true);
});

test('decodeChallenge safely rejects corrupted, truncated, or out-of-bounds payloads', () => {
  for (const bad of ['', null, '#challenge=short', '#challenge=!!!!', '#challenge=AAAAAAAAAAAAAAAAAAAAAAAAAAAA']) {
    assert.equal(decodeChallenge(bad), null);
  }
});
