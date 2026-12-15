import {curvature, sample, LENGTH, mod} from './track.mjs';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const ease = x => x*x*(3 - 2*x);
const bendWeight = bend => clamp(bend * 170, -1, 1);

// Ease outside before the turn, clip the inside at the apex, unwind on exit.
// In the line challenge each marked gate takes priority over the natural line.
export function laneAt(s, gates = []) {
  const natural = 2.55*bendWeight(curvature(s, 21))
    - 1.2*bendWeight(curvature(s + 57, 24))
    - .85*bendWeight(curvature(s - 55, 24));
  const lane = clamp(natural, -3.25, 3.25);
  let prev;
  for (const gate of gates) {
    if (gate.s >= s) {
      if (prev && gate.s - prev.s <= 110) {
        return prev.lane + (gate.lane - prev.lane)*ease((s - prev.s)/(gate.s - prev.s));
      }
      const from = prev && s - prev.s < gate.s - s ? prev : gate;
      return lane + (from.lane - lane)*ease(clamp(1 - Math.abs(s - from.s)/55, 0, 1));
    }
    prev = gate;
  }
  return prev ? lane + (prev.lane - lane)*ease(clamp(1 - (s - prev.s)/55, 0, 1)) : lane;
}

// Bake geometry once per event. Fixed distance stations make the arrows
// pass under the wheels, with grade and tangent following the actual road.
export function makeGuide(gates = []) {
  const n = Math.ceil(LENGTH/4), step = LENGTH/n;
  const points = Array.from({length:n}, (_,i) => {
    const s = i*step, p = sample(s), lane = laneAt(s, gates);
    return {x:p.x-p.tz*lane, y:p.y+.063, z:p.z+p.tx*lane, bend:curvature(s,17)};
  });
  for (let i=0; i<n; ++i) {
    const a = points[mod(i-1,n)], b = points[(i+1)%n], point = points[i];
    const dx = b.x-a.x, dz = b.z-a.z;
    point.yaw = Math.atan2(dx,dz);
    point.pitch = -Math.atan2(b.y-a.y, Math.hypot(dx,dz));
  }
  return {points,step};
}

// Walk backwards through the braking envelope. v² = u² + 2as, including
// elevation change and a small margin for combined braking and cornering.
export function planApproach(guide, s, finish, speed, physics, gripScale=1, brakeScale=1, wing=0) {
  const {points,step} = guide;
  const index = Math.ceil(s/step);
  const max = Math.min(Math.floor(finish/step)-index, Math.ceil((205+speed*speed/13)/step));
  const grip = physics.grip*clamp(gripScale,.6,1.25);
  const aero = (physics.aeroGrip+2.4*wing)*gripScale/(74*74);
  const brake = physics.brakes*clamp(brakeScale,.5,1.35)*.84;
  const nodes = [];
  let limitSq = Infinity, next, target, hint;
  for (let i=max; i>=0; --i) {
    const station = (index+i)*step, p = points[mod(index+i,points.length)];
    const k = Math.abs(p.bend);
    const cornerSq = grip / Math.max(.0001,k-aero);
    const decel = next ? Math.max(3,brake+9.81*(next.y-p.y)/step) : brake;
    limitSq += 2*decel*step;
    if (cornerSq < limitSq) {
      limitSq=cornerSq;
      target={bend:p.bend, distance:station-s, speed:Math.sqrt(cornerSq)};
    }
    const allowed = Math.sqrt(limitSq);
    const distance = station-s;
    if (k>=.008 && distance<clamp(speed*3.8,80,260))
      hint={bend:p.bend,distance,speed:Math.sqrt(cornerSq)};
    if (i<42 && distance>5) nodes.push({point:p,allowed,distance});
    next=p;
  }
  const limit=Math.sqrt(limitSq);
  // Allow time to lift and reach the brakes before crossing the speed curve.
  const excess=speed-limit;
  const brakeNow=excess>-3.5 && target && speed>target.speed+1.2;
  if (brakeNow || (target && (excess>-10 || hint && target.distance<hint.distance+90)
      && speed>target.speed-4)) hint=target;
  return {nodes,limit,hint,brakeNow:Boolean(brakeNow)};
}

export function nearbyCars(player, rivals) {
  const warning={left:0,right:0};
  for (const r of rivals) {
    const x=r.lane-player.lane, z=r.s-player.s;
    if (Math.abs(x)<.9 || Math.abs(x)>5.5 || z>3 || z < -9) continue;
    const side=x<0?'left':'right';
    warning[side]=Math.max(warning[side],Math.abs(x)<3.4 && z>=-5 ? 2 : 1);
  }
  return warning;
}
