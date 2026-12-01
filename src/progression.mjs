// Player progression: CR currency, Driver Level/Rank, 4-part Performance Upgrade Shop, and Dynamic Race Contracts
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export const UPGRADE_PARTS = [
  { id:'motor', name:'碳化硅电驱', icon:'⚡', desc:'提升加速功率与极速上限', costs:[600, 1400, 2600] },
  { id:'brake', name:'碳陶制动',   icon:'🔥', desc:'提升制动力与抗热衰减上限', costs:[500, 1200, 2200] },
  { id:'tyre',  name:'半热熔胎',   icon:'🛞', desc:'提升过弯抓地与宽工作温区', costs:[550, 1300, 2400] },
  { id:'aero',  name:'碳纤空力',   icon:'🪽', desc:'增强高速下压力并降低风阻', costs:[500, 1200, 2300] }
];
export const MAX_UPGRADE_LEVEL = 3;

export const DRIVER_RANKS = [
  { minLv:1,  title:'赛道新秀', badge:'🌱' },
  { minLv:4,  title:'街头车手', badge:'🏁' },
  { minLv:8,  title:'俱乐部车手', badge:'⚡' },
  { minLv:13, title:'职业车手', badge:'🏆' },
  { minLv:20, title:'纽北专家', badge:'🔥' },
  { minLv:30, title:'传奇车神', badge:'👑' }
];

export const CONTRACT_POOL = [
  { id:'perfect_launch', title:'完美弹射',   desc:'在任意赛事触发 1 次完美弹射起步',     metric:'perfectLaunches', target:1,    rewardCr:450, rewardXp:180 },
  { id:'near_miss_3',    title:'贴身掠影',   desc:'单场累计完成 3 次近身超车',           metric:'nearMisses',      target:3,    rewardCr:550, rewardXp:220 },
  { id:'drift_600',      title:'烟雾舞者',   desc:'单场累计漂移得分达到 600 分',         metric:'driftTotal',      target:600,  rewardCr:500, rewardXp:200 },
  { id:'speed_260',      title:'贴地飞行',   desc:'单场最高车速突破 260 km/h',           metric:'topSpeed',        target:260,  rewardCr:480, rewardXp:190 },
  { id:'clean_win',      title:'干净夺冠',   desc:'在任意对抗赛中赢得第 1 名',           metric:'won',             target:1,    rewardCr:650, rewardXp:260 },
  { id:'skill_1000',     title:'特技大师',   desc:'单场特技连击总分达到 1000 分',        metric:'skillScore',      target:1000, rewardCr:600, rewardXp:240 },
  { id:'rain_finish',    title:'破雨前行',   desc:'在暴雨天气完成 1 场正式赛事',         metric:'rainFinish',      target:1,    rewardCr:580, rewardXp:230 },
  { id:'apex_3',         title:'弯心艺术家', desc:'单场达成 3 次精准弯心判定',           metric:'apexHits',        target:3,    rewardCr:520, rewardXp:210 }
];

export function xpForLevel(level) {
  return Math.round(350 + (level - 1) * 180 + (level - 1) * (level - 1) * 28);
}

export function levelFromXp(totalXp) {
  let lv = 1, rem = Math.max(0, Math.floor(totalXp || 0));
  while (lv < 50) {
    const need = xpForLevel(lv);
    if (rem < need) return { level: lv, currentXp: rem, nextXp: need, pct: clamp(rem / need, 0, 1) };
    rem -= need;
    lv++;
  }
  return { level: 50, currentXp: rem, nextXp: xpForLevel(50), pct: 1 };
}

export function rankForLevel(level) {
  let out = DRIVER_RANKS[0];
  for (const r of DRIVER_RANKS) if (level >= r.minLv) out = r;
  return out;
}

export function pickContracts(seed = 1, excludeIds = []) {
  const avail = CONTRACT_POOL.filter(c => !excludeIds.includes(c.id));
  const pool = avail.length >= 3 ? [...avail] : [...CONTRACT_POOL];
  const chosen = [];
  let s = Math.abs(Math.floor(seed)) || 1337;
  while (chosen.length < 3 && pool.length) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const idx = s % pool.length;
    chosen.push(pool.splice(idx, 1)[0].id);
  }
  return chosen;
}

export function defaultProgression() {
  return {
    cr: 800,           // starter grant so player can buy their first upgrade right away or save up!
    xp: 0,
    upgrades: {},      // { [vehicleId]: { motor:0..3, brake:0..3, tyre:0..3, aero:0..3 } }
    contracts: pickContracts(2026),
    contractSeed: 2026,
    completedContracts: 0
  };
}

export function parseProgression(raw) {
  const base = defaultProgression();
  try {
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return base;
    if (typeof obj.cr === 'number' && Number.isFinite(obj.cr) && obj.cr >= 0) base.cr = Math.floor(obj.cr);
    if (typeof obj.xp === 'number' && Number.isFinite(obj.xp) && obj.xp >= 0) base.xp = Math.floor(obj.xp);
    if (typeof obj.contractSeed === 'number' && Number.isFinite(obj.contractSeed)) base.contractSeed = Math.floor(obj.contractSeed);
    if (typeof obj.completedContracts === 'number' && obj.completedContracts >= 0) base.completedContracts = Math.floor(obj.completedContracts);
    if (obj.upgrades && typeof obj.upgrades === 'object') {
      for (const [vid, map] of Object.entries(obj.upgrades)) {
        if (!map || typeof map !== 'object') continue;
        base.upgrades[vid] = {
          motor: clamp(Math.floor(map.motor || 0), 0, MAX_UPGRADE_LEVEL),
          brake: clamp(Math.floor(map.brake || 0), 0, MAX_UPGRADE_LEVEL),
          tyre:  clamp(Math.floor(map.tyre  || 0), 0, MAX_UPGRADE_LEVEL),
          aero:  clamp(Math.floor(map.aero  || 0), 0, MAX_UPGRADE_LEVEL)
        };
      }
    }
    if (Array.isArray(obj.contracts) && obj.contracts.length) {
      const valid = obj.contracts.filter(id => CONTRACT_POOL.some(c => c.id === id));
      if (valid.length === 3) base.contracts = valid;
    }
    return base;
  } catch {
    return base;
  }
}

export function vehicleUpgrades(prog, vehicleId) {
  const u = prog?.upgrades?.[vehicleId];
  return {
    motor: clamp(u?.motor || 0, 0, MAX_UPGRADE_LEVEL),
    brake: clamp(u?.brake || 0, 0, MAX_UPGRADE_LEVEL),
    tyre:  clamp(u?.tyre  || 0, 0, MAX_UPGRADE_LEVEL),
    aero:  clamp(u?.aero  || 0, 0, MAX_UPGRADE_LEVEL)
  };
}

// Translate installed upgrade levels into balanced physics multipliers
export function upgradeMultipliers(u) {
  const motor = clamp(u?.motor || 0, 0, MAX_UPGRADE_LEVEL);
  const brake = clamp(u?.brake || 0, 0, MAX_UPGRADE_LEVEL);
  const tyre  = clamp(u?.tyre  || 0, 0, MAX_UPGRADE_LEVEL);
  const aero  = clamp(u?.aero  || 0, 0, MAX_UPGRADE_LEVEL);
  return {
    topScale:   1 + motor * 0.025 + aero * 0.008,
    powerScale: 1 + motor * 0.05,
    brakeScale: 1 + brake * 0.06,
    gripScale:  1 + tyre  * 0.045 + aero * 0.018,
    dragScale:  1 - aero  * 0.035,
    totalLevel: motor + brake + tyre + aero
  };
}

export function buyUpgrade(prev, vehicleId, partId) {
  const part = UPGRADE_PARTS.find(p => p.id === partId);
  if (!part) return { ok:false, reason:'invalid_part', prog:prev };
  const current = vehicleUpgrades(prev, vehicleId);
  const lv = current[partId];
  if (lv >= MAX_UPGRADE_LEVEL) return { ok:false, reason:'max_level', prog:prev };
  const cost = part.costs[lv];
  if ((prev.cr || 0) < cost) return { ok:false, reason:'insufficient_cr', cost, prog:prev };
  const next = {
    ...prev,
    cr: prev.cr - cost,
    upgrades: {
      ...prev.upgrades,
      [vehicleId]: { ...current, [partId]: lv + 1 }
    }
  };
  return { ok:true, cost, newLevel: lv + 1, prog: next };
}

// Compute post-race rewards (CR + XP) & evaluate active contracts
export function settleRaceRewards(prev, summary = {}) {
  const distKm = Math.max(0, Number(summary.distanceKm || 0));
  const skillScore = Math.max(0, Math.round(summary.skillScore || 0));
  const diffMult = { club:0.9, sport:1.0, expert:1.25, master:1.55 }[summary.difficulty] || 1.0;

  let baseCr = Math.round((160 + distKm * 45) * diffMult);
  let baseXp = Math.round((110 + distKm * 30) * diffMult);
  if (summary.won) { baseCr += Math.round(280 * diffMult); baseXp += Math.round(160 * diffMult); }
  else if (summary.podium) { baseCr += Math.round(140 * diffMult); baseXp += Math.round(85 * diffMult); }
  if (summary.medalId === 'gold') { baseCr += 320; baseXp += 180; }
  else if (summary.medalId === 'silver') { baseCr += 180; baseXp += 100; }
  else if (summary.medalId === 'bronze') { baseCr += 90; baseXp += 50; }
  if (summary.rewindsUsed === 0 && summary.finished) { baseCr += 80; baseXp += 45; } // clean no-rewind bonus

  const skillCr = Math.round(skillScore * 0.16);
  const skillXp = Math.round(skillScore * 0.09);

  const metrics = {
    perfectLaunches: summary.perfectLaunches || 0,
    nearMisses:      summary.nearMisses || 0,
    driftTotal:      summary.driftTotal || 0,
    topSpeed:        summary.topSpeed || 0,
    won:             summary.won ? 1 : 0,
    skillScore,
    rainFinish:      summary.weather === 'rain' && summary.finished ? 1 : 0,
    apexHits:        summary.apexHits || 0
  };

  const cleared = [];
  let contractCr = 0, contractXp = 0;
  const remaining = [];
  for (const cid of prev.contracts || []) {
    const def = CONTRACT_POOL.find(c => c.id === cid);
    if (!def) continue;
    if ((metrics[def.metric] || 0) >= def.target) {
      cleared.push(def);
      contractCr += def.rewardCr;
      contractXp += def.rewardXp;
    } else {
      remaining.push(cid);
    }
  }

  let nextSeed = (prev.contractSeed || 2026) + cleared.length * 37;
  let nextContracts = [...remaining];
  if (nextContracts.length < 3) {
    const fresh = pickContracts(nextSeed, [...nextContracts, ...cleared.map(c => c.id)]);
    for (const id of fresh) {
      if (nextContracts.length < 3 && !nextContracts.includes(id)) nextContracts.push(id);
    }
  }

  const totalCr = baseCr + skillCr + contractCr;
  const totalXp = baseXp + skillXp + contractXp;
  const beforeLv = levelFromXp(prev.xp).level;
  const nextProg = {
    ...prev,
    cr: (prev.cr || 0) + totalCr,
    xp: (prev.xp || 0) + totalXp,
    contracts: nextContracts,
    contractSeed: nextSeed,
    completedContracts: (prev.completedContracts || 0) + cleared.length
  };
  const afterInfo = levelFromXp(nextProg.xp);

  return {
    prog: nextProg,
    earnedCr: totalCr,
    earnedXp: totalXp,
    breakdown: { baseCr, skillCr, contractCr },
    clearedContracts: cleared,
    leveledUp: afterInfo.level > beforeLv,
    beforeLevel: beforeLv,
    afterLevel: afterInfo.level
  };
}
