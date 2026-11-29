// Lightweight race speed/event trace recorder & responsive SVG sparkline renderer.
export function createTrace(interval = 0.25) {
  return {interval, next:0, speeds:[], flags:[], maxKph:0, maxAt:0};
}

// flags bitmask: 1 = boost, 2 = drift, 4 = brake
export function sampleTrace(trace, elapsed, speedMs, state = {}) {
  if (!trace || elapsed < trace.next - 1e-9) return trace;
  const kph = Math.round(Math.abs(speedMs || 0) * 3.6);
  const flag = (state.boost ? 1 : 0) | (state.drift ? 2 : 0) | (state.brake ? 4 : 0);
  trace.speeds.push(kph);
  trace.flags.push(flag);
  if (kph >= trace.maxKph) {
    trace.maxKph = kph;
    trace.maxAt = trace.speeds.length - 1;
  }
  trace.next = trace.speeds.length * trace.interval;
  // Compact long endurance laps automatically so SVG path stays lean (<360 points).
  if (trace.speeds.length >= 480) {
    const nextSpeeds = [], nextFlags = [];
    let bestKph = 0, bestIdx = 0;
    for (let i = 0; i < trace.speeds.length; i += 2) {
      const a = trace.speeds[i], b = trace.speeds[i + 1] ?? a;
      const v = Math.max(a, b);
      const f = (trace.flags[i] || 0) | (trace.flags[i + 1] || 0);
      if (v >= bestKph) { bestKph = v; bestIdx = nextSpeeds.length; }
      nextSpeeds.push(v);
      nextFlags.push(f);
    }
    trace.speeds = nextSpeeds;
    trace.flags = nextFlags;
    trace.interval *= 2;
    trace.next = trace.speeds.length * trace.interval;
    trace.maxKph = bestKph;
    trace.maxAt = bestIdx;
  }
  return trace;
}

export function renderTraceSVG(trace, accent = '#6be8e7') {
  if (!trace || trace.speeds.length < 2) return '';
  const W = 380, H = 92, padL = 8, padR = 8, padT = 18, padB = 14;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const n = trace.speeds.length;
  const ceil = Math.max(120, Math.ceil(trace.maxKph / 20) * 20);
  const xAt = i => +(padL + (i / (n - 1)) * plotW).toFixed(1);
  const yAt = v => +(padT + plotH * (1 - Math.min(1, Math.max(0, v / ceil)))).toFixed(1);

  const pts = trace.speeds.map((v, i) => `${xAt(i)},${yAt(v)}`).join(' ');
  const area = `${padL},${padT + plotH} ${pts} ${padL + plotW},${padT + plotH}`;

  // Build Boost / Drift highlight segments along bottom timeline
  const bars = [];
  const segW = Math.max(1.5, +(plotW / (n - 1) + 0.4).toFixed(1));
  for (let i = 0; i < n; i++) {
    const f = trace.flags[i];
    if (f & 1) bars.push(`<rect x="${xAt(i)}" y="${H - 7}" width="${segW}" height="3" fill="#ff9d52" rx="1"/>`);
    else if (f & 2) bars.push(`<rect x="${xAt(i)}" y="${H - 7}" width="${segW}" height="3" fill="#ff66c4" rx="1"/>`);
  }

  const peakIdx = Math.min(n - 1, Math.max(0, trace.maxAt));
  const px = xAt(peakIdx), py = yAt(trace.speeds[peakIdx]);
  const labelAnchor = px > W * 0.72 ? 'end' : px < W * 0.28 ? 'start' : 'middle';

  return `<div class="teleWrap"><div class="teleHead"><span>速度遥测曲线</span><span><i class="dotBoost"></i>Boost <i class="dotDrift"></i>漂移 · 峰值 <b>${trace.maxKph} km/h</b></span></div>` +
    `<svg viewBox="0 0 ${W} ${H}" class="teleSvg" role="img" aria-label="本场速度遥测曲线，最高 ${trace.maxKph} km/h">` +
    `<defs><linearGradient id="teleFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${accent}" stop-opacity=".42"/><stop offset="100%" stop-color="${accent}" stop-opacity="0"/></linearGradient></defs>` +
    `<line x1="${padL}" y1="${yAt(ceil * 0.5)}" x2="${W - padR}" y2="${yAt(ceil * 0.5)}" stroke="rgba(165,210,220,.14)" stroke-dasharray="3 3"/>` +
    `<line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="rgba(165,210,220,.22)"/>` +
    `<polygon points="${area}" fill="url(#teleFill)"/>` +
    `<polyline points="${pts}" fill="none" stroke="${accent}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>` +
    bars.join('') +
    `<circle cx="${px}" cy="${py}" r="3.4" fill="#fff" stroke="${accent}" stroke-width="2"/>` +
    `<text x="${px}" y="${Math.max(11, py - 6)}" text-anchor="${labelAnchor}" fill="#e9f8fa" font-size="9.5" font-family="Consolas,monospace">${trace.maxKph} km/h</text>` +
    `</svg></div>`;
}
