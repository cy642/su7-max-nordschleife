import {activeRouteId, curvature, LENGTH, mod, sample} from './track.mjs';
import {draftFactor} from './slipstream.mjs';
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

// Drivers trade peak pace in one part of the lap for an advantage elsewhere.
// These factors are fixed for the whole race, including after an elimination.
const styles = [
  {label:'全能', launch:.96, motor:1,    brake:1,    turn:1,    top:1,    attack:15, defend:13},
  {label:'晚刹', launch:.95, motor:.975, brake:1.08, turn:1.04, top:.99,  attack:18, defend:16},
  {label:'尾流', launch:.97, motor:1.04, brake:.975, turn:.98,  top:1,    attack:11, defend:10},
  {label:'守线', launch:.98, motor:.95,  brake:.96,  turn:1.07, top:.985, attack:14, defend:23},
  {label:'弹射', launch:1.1, motor:1.03, brake:.97,  turn:.975, top:.99,  attack:17, defend:12}
];
export const driverStyle = grid => styles[grid] ?? styles[0];

export function rivalProfile(tier, vehicleId, style = null) {
  const vehicle = getVehicle(vehicleId);
  const key = vehicle.id + '.' + tier + '.' + (style?.label ?? 'solo');
  const survey = currentSurvey();
  const {profiles, turns, slopes, nodeCount, spacing} = survey;
  if (profiles.has(key)) return profiles.get(key);
  const skill = paceSettings[tier] ?? paceSettings.sport;
  const car = vehicle.physics;
  const top = vehicle.topSpeed / 3.6 * skill.top * (style?.top ?? 1);
  const braking = car.brakes * Math.min(1, skill.brake * (style?.brake ?? 1));
  const limits = turns.map(turn => Math.min(top, Math.sqrt(car.grip * skill.corner * (style?.turn ?? 1) / Math.max(.0001, turn))));
  // Work backwards from every apex, including corners across the lap seam.
  // v_entry² <= v_apex² + 2 * braking * distance.
  for (let i = nodeCount * 2 - 1; i >= 0; i--) {
    const index = i % nodeCount, next = (index + 1) % nodeCount;
    const decel = Math.max(2, braking + slopes[index] * 9.81);
    limits[index] = Math.min(limits[index], Math.sqrt(limits[next] ** 2 + 2 * decel * spacing));
  }
  const profile = {
    skill, limits, braking, survey,
    acceleration(speed, grade, dragScale = 1) {
      const motor = Math.min(car.launch * (style?.launch ?? 1), car.specificPower * (style?.motor ?? 1) / Math.max(1, speed));
      return motor * skill.power - car.drag * dragScale * speed ** 2 - .14 - 9.81 * grade;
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

export function rivalSpeed(profile, speed, target, grade, grid, dt, dragScale = 1, brakeScale = 1) {
  const talent = 1 - grid * .008;
  const braking = Math.max(2, profile.braking * brakeScale + 9.81 * grade);
  const power = profile.acceleration(speed, grade, dragScale) * talent;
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

const clamp = (n, low, high) => Math.max(low, Math.min(n, high));
const edge = 4.1;
const spacing = 2.85;
const id = car => car.grid ?? -1;

// Reject moves through another driver's lane, including a car that will
// arrive from behind while we are crossing. Longitudinal units are metres.
function clearToMove(car, field, destination, leader) {
  const duration = clamp(Math.abs(destination-car.lane)/3 + .25, .75, 1.65);
  for (const other of field) {
    if (other === car || other === leader) continue;
    const dx = other.lane-car.lane;
    const dz = other.s-car.s;
    const end = dz + (other.v-car.v)*duration;
    if (Math.min(dz,end)>8 || Math.max(dz,end)<-7) continue;
    const predicted = other.lane + clamp((other.slip || 0)*.52,-1.5,1.5);
    if (Math.abs(other.lane-destination)<spacing || Math.abs(predicted-destination)<spacing ||
        dx*(other.lane-destination)<0) return false;
  }
  return true;
}

// All state fits in a flat rewind snapshot. Lock the side of a manoeuvre
// through the pass, then wait before initiating another move.
export function planTraffic(car, field, lane, target, brake, dt = 0, bend = 0) {
  const style = driverStyle(car.grid);
  const freeSpeed = target;
  const state = car.racecraft ?? {action:'line', side:0, hold:0, wait:0, defendWait:0, aim:lane};
  state.wait = Math.max(0,state.wait-dt);
  state.hold = Math.max(0,state.hold-dt);
  state.defendWait = Math.max(0,state.defendWait-dt);
  state.draft = draftFactor(car,field);
  let leader, gap = Infinity, threat, rear = Infinity, opponent, obstacle;
  let low = -edge, high = edge;
  for (const other of field) {
    if (other === car) continue;
    if (id(other) === state.opponent) opponent = other;
    const dz = other.s-car.s, dx = other.lane-car.lane;
    const closing = car.v-other.v;
    // Look well past a moving leader for a stopped vehicle. Initiating this
    // manoeuvre only when it becomes the immediate leader can stop the whole
    // pack behind it, with too little forward speed left to turn.
    if (other.v<5 && (closing>3 || other.grid==null) &&
        (dz>0 || state.obstacle===id(other) && dz>-8) &&
        dz<Math.max(25,closing*2.6) && (!obstacle || other.s<obstacle.s)) {
      obstacle=other;
    }
    // At crawling speeds, cars separated by a full car length can form a
    // single file, even when there is no room for two cars abreast.
    const buffer = 6 + clamp(car.v/5,0,.8);
    const alongside = Math.abs(dz)<buffer || Math.abs(dz-closing*.55)<buffer;
    if (alongside && Math.abs(dx)>1.4) {
      if (dx>0) high = Math.min(high,other.lane-spacing);
      else low = Math.max(low,other.lane+spacing);
    }
    if (dz>0 && Math.abs(dx)<spacing) {
      if (dz<gap) { leader=other; gap=dz; }
      // Brake for all vehicles in our path, not just the immediate leader.
      // An overtaking car may uncover a much slower one just beyond it.
      if (dz<13 || closing>0) {
        // Extra reaction distance at speed keeps short braking chains from
        // turning into bumper contact at the tighter downhill corners.
        const margin=dz-6.45-Math.min(1.8,car.v*.035);
        const room=Math.max(0,margin - Math.max(0,closing)*.3);
        const speed=Math.max(0,other.v);
        const safe=Math.min(Math.sqrt(speed*speed+2*brake*room), Math.max(0,speed+margin*.92));
        target=Math.min(target,safe);
      }
    }
    if (dz<0 && -dz<rear && Math.abs(dx)<3 && closing<-.8) {
      threat=other; rear=-dz;
    }
  }

  if (obstacle) {
    const same=state.obstacle===id(obstacle);
    const side=Math.abs(obstacle.lane)>edge-spacing-.15
      ? -Math.sign(obstacle.lane) : same ? state.bypass : Math.sign(car.lane-obstacle.lane || car.home || 1);
    state.obstacle=id(obstacle); state.bypass=side;
    if (side>0) low=Math.max(low,Math.min(edge,obstacle.lane+3.35));
    else high=Math.min(high,Math.max(-edge,obstacle.lane-3.35));
  } else {
    state.obstacle=null;
  }

  if (state.action==='pass' || state.action==='defend') {
    const passed = !opponent || car.s-opponent.s>8;
    if (!state.hold || (state.action==='pass' && passed)) {
      state.side=0; state.wait=1.1; state.action='line';
    }
  } else {
    state.action='line';
  }

  const dv = leader ? car.v-leader.v : 0;
  const attackDistance = style.attack + Math.max(0,dv)*1.28;
  if (state.action==='line' && !state.wait && gap<attackDistance &&
      (dv>.45 || (gap<10 && car.v>12) || (gap<13 && target>leader.v+2) ||
        (gap<13 && leader.v<12 && car.v>3 && freeSpeed>leader.v+2))) {
    const first = Math.abs(car.lane-leader.lane)>1.1 ? Math.sign(car.lane-leader.lane)
      : Math.abs(leader.lane)>1.1 ? -Math.sign(leader.lane) : Math.sign(bend || car.lane-leader.lane || 1);
    for (const side of [first,-first]) {
      const aim = clamp(leader.lane+side*3.55,-edge,edge);
      if (Math.abs(aim-leader.lane)<spacing || aim<low || aim>high ||
          !clearToMove(car,field,aim,leader)) continue;
      Object.assign(state,{action:'pass',side,aim,hold:4,opponent:id(leader)});
      break;
    }
  }

  if (state.action==='line' && gap>20 && car.v>14 && !state.wait && !state.defendWait &&
      rear<style.defend && rear>9 && Math.abs(bend)>.002) {
    // One move to protect the inside. Leave an open lane to the outside.
    const aim = Math.sign(bend)*2.65;
    if (Math.abs(aim-car.lane)>.85 && aim>=low && aim<=high && clearToMove(car,field,aim,null)) {
      Object.assign(state,{action:'defend',side:Math.sign(aim-car.lane),aim,hold:1.65,defendWait:7,opponent:id(threat)});
    }
  }
  if (state.action==='pass' || state.action==='defend') {
    lane=state.aim;
  } else if (leader && state.draft>.05 && gap>11 && target>=car.v && !state.wait) {
    state.action='draft';
    lane=leader.lane;
  } else if (low>lane || high<lane || leader && target<car.v-.1) {
    state.action='yield';
  }

  lane = low<=high ? clamp(lane,low,high) : clamp(car.lane,-edge,edge);
  return {lane,target,state};
}

// Plan against the same field positions before advancing anyone. The player
// is an ordinary traffic participant and never sets the field's base pace.
export function stepRacePack(rivals, player, dt, tier, vehicleId, weather, extraTraffic = []) {
  if (!rivals.length) return;
  const field = extraTraffic.length ? [...rivals,player,...extraTraffic] : [...rivals,player];
  const wetPace = Math.sqrt(weather.grip);
  for (const car of rivals) {
    if (car.finish!=null) continue;
    const style=driverStyle(car.grid);
    const profile=rivalProfile(tier,vehicleId,style);
    const road=rivalRoad(profile,car.s);
    const apex=curvature(car.s+9,17);
    const entry=curvature(car.s+car.v*.95+20,24);
    const line=profile.skill.line;
    const home=car.home ?? (car.grid%2 ? 1.8 : -1.8);
    const corner=home*(1-line*.62)+line*(clamp(apex*145,-2.7,2.7)-clamp(entry*90,-1.45,1.45));
    const gridLane=Math.sign(home)*2.25;
    const ideal=gridLane+(corner-gridLane)*clamp((car.s+10)/95,0,1);
    const plan=planTraffic(car,field,clamp(ideal,-3.6,3.6),road.target*wetPace,profile.braking*weather.brake,dt,entry);
    car.racecraft=plan.state;
    car.racecraft.lane=plan.lane;
    // Conservative drivers brake earlier on clear road, but can still use
    // the full brakes when a slower car moves into their path.
    const braking=plan.target<road.target*wetPace && car.v>plan.target
      ? getVehicle(vehicleId).physics.brakes/profile.braking : 1;
    car.racecraft.speed=rivalSpeed(profile,car.v,plan.target,road.grade,0,dt,
       weather.drag*(1-.38*car.racecraft.draft), weather.brake*braking);
  }
  for (const car of rivals) {
    if (car.finish!=null) {
      car.s+=car.v*dt;
      car.v=Math.max(0,car.v-1.7*dt);
      if (car.racecraft) car.racecraft.action='finish';
      continue;
    }
    const plan=car.racecraft;
    car.v=plan.speed;
    // At a dead stop behind a blockage allow a slow, bounded shunt to get
    // unstuck. Keep normal lateral speed strictly tied to road speed.
    const recovery=plan.obstacle!=null && Math.abs(plan.lane-car.lane)>.1;
    const lateralMax=Math.min(recovery?Math.max(.85,car.v*.6):car.v*.2,plan.action==='pass'?3.3:2.65)*wetPace;
    const slip=clamp((plan.lane-car.lane)*1.85,-lateralMax,lateralMax);
    car.slip+=(slip-car.slip)*-Math.expm1(-6*dt);
    car.lane+=car.slip*dt;
    car.h+=(Math.atan2(car.slip,Math.max(8,car.v))-car.h)*-Math.expm1(-6*dt);
    car.s+=car.v*dt;
  }
}
