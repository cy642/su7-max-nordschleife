import test from 'node:test';
import assert from 'node:assert/strict';
import {createTrace, sampleTrace, renderTraceSVG} from '../src/telemetry-chart.mjs';

test('telemetry trace records samples, compacts long runs, and renders valid SVG', () => {
  const t = createTrace(0.25);
  assert.equal(renderTraceSVG(t), '');

  for (let i = 0; i < 20; i++) {
    sampleTrace(t, i * 0.25, 10 + i * 3, {boost: i >= 12 && i <= 15, drift: i === 6});
  }
  assert.equal(t.speeds.length, 20);
  assert.equal(t.maxKph, Math.round((10 + 19 * 3) * 3.6));

  const svg = renderTraceSVG(t, '#ff6e54');
  assert.ok(svg.includes('<svg') && svg.includes('</svg>'));
  assert.ok(svg.includes(`${t.maxKph} km/h`));
  assert.ok(svg.includes('#ff9d52')); // Boost bar
  assert.ok(svg.includes('#ff66c4')); // Drift bar

  // Downsampling check past 480 samples
  const longRun = createTrace(0.1);
  for (let i = 0; i < 500; i++) {
    sampleTrace(longRun, i * 0.1, 40 + (i % 30));
  }
  assert.ok(longRun.speeds.length < 480 && longRun.interval === 0.2);
});
