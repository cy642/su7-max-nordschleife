import {ROUTES} from './routes.mjs';
import {VEHICLES} from './vehicles.mjs';
import {WEATHERS} from './weather.mjs';
import {TUNES} from './tuning.mjs';
import {DRIVE_MODES} from './sim-telemetry.mjs';
import {GHOST_DT} from './ghost.mjs';

const MAGIC = 0x35;
const EVEN_TIMING = 0x10; // Spare setup bit. Legacy 3.5 recordings use a fixed stride.
const MAX_TIME_CS = 720000;
const MAX_FRAMES = 360;
const ROUTE_IDS = ['nord', 'duku', 'subsea', 'canyon', 'harbor', 'fuji', 'sakura', 'cyber', 'volcano'];
const VEHICLE_IDS = ['su7', 'max', 'ultra', 'yu7gt', 'visiongt'];
const WEATHER_IDS = ['clear', 'sunset', 'rain', 'fog'];
const EVENT_IDS = ['time', 'drift', 'practice'];
const DIFF_IDS = ['club', 'sport', 'expert', 'master'];
const SECTOR_IDS = ['carousel', 'garden', 'finale'];
const TUNE_IDS = ['balanced', 'aero', 'speed', 'drift'];
const DMODE_IDS = ['sport', 'track', 'master'];

const S_SCALE = 50;   // 2 cm longitudinal resolution
const L_SCALE = 50;   // 2 cm lateral resolution
const H_SCALE = 200;  // 0.005 rad heading resolution

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', {fatal: true});

export function readDriverName(raw, fallback = '') {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/\s+/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f]+/g, '').trim();
  if (!cleaned) return fallback;
  return [...cleaned].slice(0, 10).join('');
}

export function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, ch => (
    ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : '&#39;'
  ));
}

function pushUVar(out, val) {
  let n = Math.max(0, Math.floor(val));
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n);
}

function pushSVar(out, val) {
  const v = Math.trunc(val);
  const zz = v >= 0 ? v * 2 : (-v) * 2 - 1;
  pushUVar(out, zz);
}

function makeReader(bytes) {
  let pos = 0;
  function u8() {
    if (pos >= bytes.length) throw new Error('eof');
    return bytes[pos++];
  }
  function uvar() {
    let res = 0, mult = 1;
    for (let i = 0; i < 6; i++) {
      const b = u8();
      res += (b & 0x7f) * mult;
      if ((b & 0x80) === 0) return res;
      mult *= 128;
    }
    throw new Error('varint overflow');
  }
  function svar() {
    const zz = uvar();
    return (zz & 1) === 0 ? zz / 2 : -((zz + 1) / 2);
  }
  function slice(len) {
    if (len < 0 || pos + len > bytes.length) throw new Error('eof');
    const sub = bytes.subarray(pos, pos + len);
    pos += len;
    return sub;
  }
  return {u8, uvar, svar, slice, done: () => pos === bytes.length};
}

function toBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(token) {
  const pad = token.length % 4 === 0 ? '' : '='.repeat(4 - (token.length % 4));
  const b64 = token.replace(/-/g, '+').replace(/_/g, '/') + pad;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function parseHexRgb(hex) {
  if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) return [0x17, 0xad, 0xce];
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16)
  ];
}

function formatHexRgb(r, g, b) {
  return '#' + [r, g, b].map(x => x.toString(16).padStart(2, '0')).join('');
}

export function parseChallengeToken(text) {
  if (typeof text !== 'string') return '';
  const trimmed = text.trim();
  const hashMatch = trimmed.match(/(?:#|\?|&)challenge=([A-Za-z0-9_-]{18,4096})/);
  if (hashMatch) return hashMatch[1];
  if (/^[A-Za-z0-9_-]{18,4096}$/.test(trimmed)) return trimmed;
  return '';
}

export function encodeChallenge(input, maxFrames = 190) {
  if (!input || typeof input !== 'object') return null;
  const routeIdx = ROUTE_IDS.indexOf(input.route);
  const vehicleIdx = VEHICLE_IDS.indexOf(input.vehicle);
  const weatherIdx = WEATHER_IDS.indexOf(input.weather || 'clear');
  const eventIdx = EVENT_IDS.indexOf(input.eventType);
  const diffIdx = Math.max(0, DIFF_IDS.indexOf(input.difficulty || 'sport'));
  const sectorIdx = Math.max(0, SECTOR_IDS.indexOf(input.sector || 'carousel'));
  const tuneIdx = Math.max(0, TUNE_IDS.indexOf(input.tune || 'balanced'));
  const dmodeIdx = Math.max(0, DMODE_IDS.indexOf(input.driveMode || 'sport'));
  if (routeIdx < 0 || vehicleIdx < 0 || weatherIdx < 0 || eventIdx < 0) return null;

  const rec = input.recorder;
  if (!rec || !Array.isArray(rec.s) || rec.s.length < 2 ||
      rec.lane?.length !== rec.s.length || rec.h?.length !== rec.s.length) return null;
  const timeVal = Number(input.time);
  if (!Number.isFinite(timeVal) || timeVal < 0.5 || timeVal > MAX_TIME_CS / 100) return null;
  const timeCs = Math.round(timeVal * 100);
  const driftVal = Math.max(0, Math.min(999999, Math.round(Number(input.drift || 0))));

  const n = rec.s.length;
  const limit = Math.min(MAX_FRAMES, Math.max(13, Math.floor(maxFrames)));
  if (!Number.isFinite(limit)) return null;
  const stride = Math.ceil((n - 1) / (limit - 1));
  const count = Math.ceil((n - 1) / stride) + 1;
  const dtCs = Math.round(timeCs / (count - 1));
  // Distribute the final partial interval across all samples. Even a long
  // ghost now reaches the end of its trace at the time printed on the card.
  const sq = [], lq = [], hq = [];
  for (let j = 0; j < count; j++) {
    const pos = (n - 1) * j / (count - 1);
    const i = Math.min(n - 2, Math.floor(pos));
    const at = arr => arr[i] + (arr[i + 1] - arr[i]) * (pos - i);
    const s = at(rec.s), lane = at(rec.lane), h = at(rec.h);
    if (![s, lane, h].every(Number.isFinite) || s < -200 || s > ROUTES[input.route].length + 250) return null;
    sq.push(Math.round(s * S_SCALE));
    lq.push(Math.round(Math.max(-11.5, Math.min(11.5, lane)) * L_SCALE));
    hq.push(Math.round(Math.max(-1.1, Math.min(1.1, h)) * H_SCALE));
  }

  const u = input.upgrades || {};
  const clampLv = v => Math.max(0, Math.min(3, Math.floor(Number(v || 0))));
  const upgradeByte = clampLv(u.motor) | (clampLv(u.brake) << 2) | (clampLv(u.tyre) << 4) | (clampLv(u.aero) << 6);
  const modeBit = input.mode === 'full' ? 1 : 0;
  const [pr, pg, pb] = parseHexRgb(input.paint || VEHICLES[input.vehicle]?.color);
  const nameBytes = enc.encode(readDriverName(input.name, '神秘车手'));

  const out = [
    MAGIC,
    (routeIdx & 0x0f) | ((vehicleIdx & 0x07) << 4) | (modeBit << 7),
    (eventIdx & 0x03) | ((weatherIdx & 0x03) << 2) | ((diffIdx & 0x03) << 4) | ((sectorIdx & 0x03) << 6),
    (tuneIdx & 0x03) | ((dmodeIdx & 0x03) << 2) | EVEN_TIMING,
    upgradeByte,
    pr, pg, pb,
    nameBytes.length,
    ...nameBytes
  ];
  pushUVar(out, timeCs);
  pushUVar(out, driftVal);
  pushUVar(out, dtCs);
  pushUVar(out, sq.length);

  // Second-order delta for longitudinal distance s; first-order delta for lane & heading
  pushSVar(out, sq[0]);
  pushSVar(out, lq[0]);
  pushSVar(out, hq[0]);
  let prevDs = 0;
  for (let i = 1; i < sq.length; i++) {
    const ds = sq[i] - sq[i - 1];
    pushSVar(out, i === 1 ? ds : ds - prevDs);
    prevDs = ds;
    pushSVar(out, lq[i] - lq[i - 1]);
    pushSVar(out, hq[i] - hq[i - 1]);
  }
  const token = toBase64Url(new Uint8Array(out));
  return decodeChallenge(token) ? token : null;
}

export function decodeChallenge(rawInput) {
  const token = parseChallengeToken(rawInput);
  if (!token) return null;
  try {
    const bytes = fromBase64Url(token);
    if (bytes.length < 16) return null;
    const r = makeReader(bytes);
    if (r.u8() !== MAGIC) return null;
    const b1 = r.u8(), b2 = r.u8(), b3 = r.u8(), uByte = r.u8();
    const route = ROUTE_IDS[b1 & 0x0f];
    const vehicle = VEHICLE_IDS[(b1 >> 4) & 0x07];
    const mode = (b1 >> 7) ? 'full' : 'sprint';
    const eventType = EVENT_IDS[b2 & 0x03];
    const weather = WEATHER_IDS[(b2 >> 2) & 0x03];
    const difficulty = DIFF_IDS[(b2 >> 4) & 0x03];
    const sector = SECTOR_IDS[(b2 >> 6) & 0x03];
    const tune = TUNE_IDS[b3 & 0x03];
    const driveMode = DMODE_IDS[(b3 >> 2) & 0x03];
    if (!route || !vehicle || !weather || !eventType || !difficulty || !sector || !tune || !driveMode) return null;
    if (!Object.hasOwn(ROUTES, route) || !Object.hasOwn(VEHICLES, vehicle) ||
        !Object.hasOwn(WEATHERS, weather) || !Object.hasOwn(TUNES, tune) || !Object.hasOwn(DRIVE_MODES, driveMode)) return null;

    const paint = formatHexRgb(r.u8(), r.u8(), r.u8());
    const nameLen = r.u8();
    if (nameLen > 40) return null;
    const name = readDriverName(dec.decode(r.slice(nameLen)), '神秘车手');

    const timeCs = r.uvar();
    const drift = r.uvar();
    const dtCs = r.uvar();
    const count = r.uvar();
    if (timeCs < 50 || timeCs > MAX_TIME_CS || drift > 999999 || dtCs < 5 || count < 2 || count > MAX_FRAMES) return null;
    const evenTiming = Boolean(b3 & EVEN_TIMING);
    if (evenTiming && dtCs !== Math.round(timeCs / (count - 1))) return null;
    // Older long-lap links also work. Their last stride can be partial,
    // but every preceding sample must fit inside the recorded run.
    if (!evenTiming && dtCs > 500 && (dtCs > timeCs || (count - 2) * dtCs > timeCs + GHOST_DT * 100)) return null;

    const sArr = new Float32Array(count);
    const laneArr = new Float32Array(count);
    const hArr = new Float32Array(count);
    const peak = new Float32Array(count);

    let sq = r.svar(), lq = r.svar(), hq = r.svar(), prevDs = 0;
    const maxS = ROUTES[route].length + 250;
    const checkBounds = (sVal, lVal, hVal) => (
      Number.isFinite(sVal) && sVal >= -200 && sVal <= maxS &&
      Number.isFinite(lVal) && Math.abs(lVal) <= 12 &&
      Number.isFinite(hVal) && Math.abs(hVal) <= 1.2
    );
    sArr[0] = sq / S_SCALE;
    laneArr[0] = lq / L_SCALE;
    hArr[0] = hq / H_SCALE;
    peak[0] = sArr[0];
    if (!checkBounds(sArr[0], laneArr[0], hArr[0])) return null;

    for (let i = 1; i < count; i++) {
      const ds = i === 1 ? r.svar() : prevDs + r.svar();
      prevDs = ds;
      sq += ds;
      lq += r.svar();
      hq += r.svar();
      sArr[i] = sq / S_SCALE;
      laneArr[i] = lq / L_SCALE;
      hArr[i] = hq / H_SCALE;
      if (!checkBounds(sArr[i], laneArr[i], hArr[i])) return null;
      peak[i] = Math.max(peak[i - 1], sArr[i]);
    }
    if (!r.done()) return null;

    const upgrades = {
      motor: uByte & 0x03,
      brake: (uByte >> 2) & 0x03,
      tyre:  (uByte >> 4) & 0x03,
      aero:  (uByte >> 6) & 0x03
    };
    const time = timeCs / 100;
    const dt = evenTiming ? time / (count - 1) : dtCs / 100;
    return {
      token,
      name,
      paint,
      route,
      vehicle,
      weather,
      eventType,
      mode,
      sector,
      difficulty,
      tune,
      driveMode,
      upgrades,
      time,
      drift,
      ghost: {dt, n: count, s: sArr, lane: laneArr, h: hArr, peak}
    };
  } catch {
    return null;
  }
}

export function compareChallenge(challenge, myTime, myDrift = 0) {
  if (!challenge || !Number.isFinite(myTime)) return {won: false, draw: false, diffText: '未完赛'};
  if (challenge.eventType === 'drift') {
    const mine = Math.round(myDrift), target = Math.round(challenge.drift);
    if (mine !== target) {
      const won = mine > target;
      return {won, draw: false, diffText: (won ? '超出 ' : '相差 ') + Math.abs(mine - target) + ' 分'};
    }
  }
  const myCs = Math.round(myTime * 100), targetCs = Math.round(challenge.time * 100);
  if (myCs === targetCs) return {won: false, draw: true, diffText: '0.00 s 毫厘打平'};
  const won = myCs < targetCs;
  return {won, draw: false, diffText: (won ? '快 ' : '慢 ') + (Math.abs(myCs - targetCs) / 100).toFixed(2) + ' s'};
}

export function challengeShareText(challenge, timeString, baseUrl = 'https://cy642.github.io/su7-max-nordschleife/?v=3.5.3') {
  const routeName = ROUTES[challenge.route]?.name || challenge.route;
  const carName = VEHICLES[challenge.vehicle]?.name || challenge.vehicle;
  const mark = challenge.eventType === 'drift'
    ? `刷出 ${challenge.drift} 漂移分（${timeString(challenge.time)}）`
    : `跑出 ${timeString(challenge.time)}`;
  return `【北环竞速·幽灵战书】${challenge.name} 在「${routeName}」驾驶 ${carName} ${mark}，点开链接直接同车迎战幽灵纪录：${baseUrl}#challenge=${challenge.token}`;
}
