import {activeRouteId, curvature, LENGTH, mod, sample} from './track.mjs';
import {getVehicle} from './vehicles.mjs';

// The field runs in the selected car's performance class. Each driver follows
// a fixed braking profile, independent of the player's position or speed.
export const paceSettings = {
  club:   {label:'入门', corner:.83, power:.73, brake:.66, top:.82, line:.10},
  sport:  {label:'运动', corner:1.08, power:.87, brake:.80, top:.92, line:.28},
  expert: {label:'专家', corner:1.43, power:.96, brake:.90, top:.97, line:.65},
  master: {label:'大师', corner:1.80, power:1, brake:.98, top:1, line:.85}
};
const surveys = new Map();
function currentSurvey() {
  if (!surveys.has(activeRouteId)) {
    const nodeCount = Math.ceil(LENGTH / 8), spacing = LENGTH / nodeCount;
    const turns = Float32Array.from({length:nodeCount}, (_, i) => Math.abs(curvature(i * spacing, 15)));
    const slopes = Float32Array.from({length:nodeCount}, (_, i) => sample(i * spacing).grade);
    surveys.set(activeRouteId, {length:LENGTH, nodeCount, spacing, turns, slopes, profiles:new Map()});
  }
  return surveys.get(activeRouteId);
}

export function rivalProfile(tier, vehicleId) {
  const vehicle = getVehicle(vehicleId);
  const key = vehicle.id + '.' + tier;
  const survey = currentSurvey();
  const {profiles, turns, slopes, nodeCount, spacing} = survey;
  if (profiles.has(key)) return profiles.get(key);
  const skill = paceSettings[tier] ?? paceSettings.sport;
  const car = vehicle.physics;
  const top = vehicle.topSpeed / 3.6 * skill.top;
  const braking = car.brakes * skill.brake;
  const limits = turns.map(turn => Math.min(top, Math.sqrt(car.grip * skill.corner / Math.max(.0001, turn))));
  // Work backwards from every apex, including corners across the lap seam.
  // v_entry² <= v_apex² + 2 * braking * distance.
  for (let i = nodeCount * 2 - 1; i >= 0; i--) {
    const index = i % nodeCount, next = (index + 1) % nodeCount;
    const decel = Math.max(2, braking + slopes[index] * 9.81);
    limits[index] = Math.min(limits[index], Math.sqrt(limits[next] ** 2 + 2 * decel * spacing));
  }
  const profile = {
    skill, limits, braking, survey,
    acceleration(speed, grade) {
      const motor = Math.min(car.launch, car.specificPower / Math.max(1, speed));
      return motor * skill.power - car.drag * speed ** 2 - .14 - 9.81 * grade;
    }
  };
  profiles.set(key, profile);
  return profile;
}

export function rivalRoad(profile, distance) {
  const {length, slopes, nodeCount, spacing} = profile.survey;
  const t = mod(distance, length) / spacing, i = Math.floor(t) % nodeCount, f = t - Math.floor(t), next = (i + 1) % nodeCount;
  return {
    target:profile.limits[i] * (1 - f) + profile.limits[next] * f,
    grade:slopes[i] * (1 - f) + slopes[next] * f
  };
}

export function rivalSpeed(profile, speed, target, grade, grid, dt) {
  const talent = 1 - grid * .008;
  const braking = Math.max(2, profile.braking + 9.81 * grade);
  const power = profile.acceleration(speed, grade) * talent;
  const change = Math.max(-braking * dt, Math.min(target - speed, power * dt));
  return Math.max(0, speed + change);
}

// A solo standing start sets achievable benchmarks for each car. Integrate
// along the track once per profile, then interpolate at the actual gate lines.
function referenceAt(profile, distance) {
  const {slopes, nodeCount, spacing} = profile.survey;
  if (!profile.times) {
    const times = new Float64Array(nodeCount + 1), speeds = new Float32Array(nodeCount + 1);
    for (let i = 0; i < nodeCount; i++) {
      const v = speeds[i], goal = profile.limits[(i + 1) % nodeCount];
      const available = profile.acceleration(v, slopes[i]);
      speeds[i + 1] = Math.min(goal, Math.sqrt(Math.max(1, v * v + 2 * available * spacing)));
      times[i + 1] = times[i] + 2 * spacing / (v + speeds[i + 1]);
    }
    Object.assign(profile, {times, speeds});
  }
  const t = Math.min(nodeCount, Math.max(0, distance / spacing)), i = Math.min(nodeCount - 1, Math.floor(t)), f = t - i;
  return {
    time:profile.times[i] * (1 - f) + profile.times[i + 1] * f,
    speed:profile.speeds[i] * (1 - f) + profile.speeds[i + 1] * f
  };
}

export function gateBenchmarks(lines, tier, vehicleId) {
  const profile = rivalProfile(tier, vehicleId);
  return lines.map(s => referenceAt(profile, s));
}

export function competitionRecordGroup(eventType, difficulty) {
  if (eventType === 'checkpoint' || eventType === 'speedtrap') {
    // Before difficulty selection these two events used the solo record slot.
    return difficulty === 'sport' ? 'solo' : difficulty;
  }
  return ['race','elimination','pursuit','racingline','drift'].includes(eventType) ? difficulty : 'solo';
}

// Check the adjacent lane both now and at the expected merge time.
export function planTraffic(car, field, lane, target, brake) {
  let ahead, gap = Infinity;
  for (const other of field) {
    const dz = other.s - car.s;
    if (dz <= 0 || dz >= gap || Math.abs(other.lane-car.lane) > 2.25) continue;
    ahead = other;
    gap = dz;
  }
  if (ahead && gap < 30 + Math.max(0, car.v-ahead.v)*.7) {
    const closing = car.v-ahead.v;
    const candidate = ahead.lane > 0 ? -2.8 : 2.8;
    let clear = true;
    for (const other of field) {
      if (other === car || other === ahead) continue;
      const dz = other.s-car.s;
      const future = dz + (other.v-car.v)*.85;
      if (Math.min(dz,future) > 8 || Math.max(dz,future) < -7) continue;
      if (Math.abs(other.lane-candidate) < 2.4 ||
          (other.lane-car.lane)*(other.lane-candidate) < 0) clear=false;
    }
    if (clear && (closing > .4 || target < car.v || gap < 11)) lane=candidate;
    if (gap < 12 || closing > .4) {
      const room = Math.max(0,gap - 5.9 - Math.max(0,closing)*.26);
      target = Math.min(target, Math.sqrt(Math.max(0,ahead.v)**2+2*brake*room));
    }
  }
  // Hold space for a side-by-side rival through the apex.
  for (const other of field) {
    if (other === car || Math.abs(other.s-car.s) > 6) continue;
    if (other.lane < car.lane) lane=Math.max(lane,other.lane+2.32);
    else lane=Math.min(lane,other.lane-2.32);
  }
  return {lane:Math.max(-4.15, Math.min(4.15,lane)),target};
}
