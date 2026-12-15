// Realistic EV thermal & electronic driving-aid simulation (tyre window, brake heat, KERS regen, drive modes, rewind ring buffer)
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export const DRIVE_MODES = {
  sport:  { id:'sport',  name:'SPORT',  label:'运动电控', desc:'均衡牵引力控制，高速稳健',   grip:1.00, driftBonus:1.00, driftAngle:1.00, kersRate:1.00, color:'#6be8e7' },
  track:  { id:'track',  name:'TRACK',  label:'赛道模式', desc:'弱化介入，强动能回收与极限抓地', grip:1.03, driftBonus:1.10, driftAngle:1.08, kersRate:1.35, color:'#ffbe66' },
  master: { id:'master', name:'MASTER', label:'大师全关', desc:'关闭 ESC，车尾灵动，漂移+25%', grip:0.97, driftBonus:1.25, driftAngle:1.24, kersRate:1.15, color:'#ff6b78' }
};
export const DRIVE_MODE_ORDER = ['sport', 'track', 'master'];

export function getDriveMode(id) {
  return Object.hasOwn(DRIVE_MODES, id) ? DRIVE_MODES[id] : DRIVE_MODES.sport;
}

export function createSimState() {
  return {
    // FL, FR, RL, RR tyre temperatures in Celsius (ambient ~44C, optimal 72..98C, overheat >112C)
    tyres: [46, 46, 48, 48],
    brakeTemp: 65,      // 60C..720C
    kersCharge: 0,      // 0..100% kinetic energy recovered -> shortens boost cooldown
    launchZone: 0,      // 0..1 throttle readiness during countdown
    launchGrade: null,  // 'perfect' | 'good' | 'wheelspin' | null
    launchBoostTimer: 0,
    shake: 0,           // camera vibration impulse 0..1
    rewindsLeft: 3,
    rewindBuf: [],      // recent samples, including the last three rewind windows
    rewindAcc: 0
  };
}

// Compute grip multiplier from average tyre temperature (cold <65, sweet spot 72..98, overheated >112)
export function tyreGripFactor(tyres, upgradeGripLevel = 0) {
  const avg = (tyres[0] + tyres[1] + tyres[2] + tyres[3]) * 0.25;
  const maxOpt = 100 + upgradeGripLevel * 6; // semi-slicks tolerate higher temp
  if (avg < 68) return 0.96 + 0.04 * clamp((avg - 42) / 26, 0, 1);
  if (avg <= maxOpt) return 1.0 + 0.05 * Math.sin(((avg - 68) / (maxOpt - 68)) * Math.PI);
  return clamp(1.0 - (avg - maxOpt) * 0.0045, 0.86, 1.0);
}

// Brake fade factor (carbon-ceramic upgrade resists heat fade up to higher temp)
export function brakeFadeFactor(brakeTemp, upgradeBrakeLevel = 0) {
  const threshold = 480 + upgradeBrakeLevel * 75;
  if (brakeTemp <= threshold) return 1.0;
  return clamp(1.0 - (brakeTemp - threshold) * 0.00075, 0.80, 1.0);
}

export function stepSimState(sim, ctx, dt) {
  if (dt <= 0) return { gripMult: 1, brakeMult: 1, kersBoostRefund: 0 };
  const speed = Math.abs(ctx.speed || 0);
  const latLoad = Math.abs(ctx.latAcc || 0);
  const braking = Number(ctx.brake || 0);
  const handbrake = Number(ctx.handbrake || 0);
  const throttle = Number(ctx.gas || 0);
  const drifting = Boolean(ctx.drifting);
  const wet = Boolean(ctx.wet);
  const mode = getDriveMode(ctx.driveMode);
  const brakeLv = ctx.brakeLevel || 0;
  const tyreLv = ctx.tyreLevel || 0;

  // Ambient cooling scales with airflow speed and rain
  const ambient = wet ? 32 : 42;
  const airflow = 0.055 + speed * 0.0042 + (wet ? 0.045 : 0);

  // Lateral load shifts heat onto outer tyres; throttle heats rear tyres more; braking heats front tyres
  const steer = ctx.steer || 0;
  const leftBias = steer > 0 ? 1.28 : 0.78;
  const rightBias = steer < 0 ? 1.28 : 0.78;
  const driftHeat = drifting ? 11.5 : 0;
  const speedHeat = speed * 0.14;
  const frontBrakeHeat = braking * speed * 0.55;
  const rearDriveHeat = throttle * speed * 0.28 + handbrake * speed * 0.9;

  const heats = [
    (latLoad * 1.15 * leftBias + frontBrakeHeat + speedHeat + driftHeat * 0.6),
    (latLoad * 1.15 * rightBias + frontBrakeHeat + speedHeat + driftHeat * 0.6),
    (latLoad * 1.05 * leftBias + rearDriveHeat + speedHeat + driftHeat * 1.3),
    (latLoad * 1.05 * rightBias + rearDriveHeat + speedHeat + driftHeat * 1.3)
  ];
  for (let i = 0; i < 4; i++) {
    const cool = (sim.tyres[i] - ambient) * airflow;
    sim.tyres[i] = clamp(sim.tyres[i] + (heats[i] * 0.22 - cool) * dt, ambient, 138);
  }

  // Brake disc temperature
  const brakeHeatIn = (braking * 1.0 + handbrake * 0.55) * speed * (8.2 - brakeLv * 0.8);
  const brakeCool = (sim.brakeTemp - 55) * (0.12 + speed * 0.0085 + (wet ? 0.08 : 0));
  sim.brakeTemp = clamp(sim.brakeTemp + (brakeHeatIn - brakeCool) * dt, 55, 740);

  // KERS regenerative energy recovery during braking or coasting
  let kersBoostRefund = 0;
  const regenNow = speed > 6 && (braking > 0.1 || (!throttle && !handbrake));
  if (regenNow) {
    const gain = (braking > 0.1 ? 14.5 : 4.2) * mode.kersRate * clamp(speed / 45, 0.25, 1.4) * dt;
    sim.kersCharge = clamp(sim.kersCharge + gain, 0, 100);
    if (sim.kersCharge >= 100) {
      sim.kersCharge = 0;
      kersBoostRefund = 4.5; // full KERS bar refunds 4.5s of Boost cooldown!
    }
  }

  // Launch boost decay
  if (sim.launchBoostTimer > 0) sim.launchBoostTimer = Math.max(0, sim.launchBoostTimer - dt);

  // Decay camera shake smoothly
  sim.shake = Math.max(0, sim.shake - dt * 3.8);

  return {
    gripMult: tyreGripFactor(sim.tyres, tyreLv) * mode.grip,
    brakeMult: brakeFadeFactor(sim.brakeTemp, brakeLv),
    kersBoostRefund
  };
}

// Evaluate launch timing when lights go green (launchZone: 0..1 accumulated throttle sweet spot)
export function evaluateLaunch(sim, gasHeld) {
  if (!gasHeld && sim.launchZone < 0.15) {
    sim.launchGrade = null;
    return null;
  }
  if (sim.launchZone >= 0.45 && sim.launchZone <= 0.86) {
    sim.launchGrade = 'perfect';
    sim.launchBoostTimer = 2.6;
    return 'perfect';
  }
  if (sim.launchZone > 0.86) {
    sim.launchGrade = 'wheelspin';
    sim.launchBoostTimer = 0.6;
    return 'wheelspin';
  }
  sim.launchGrade = 'good';
  sim.launchBoostTimer = 1.1;
  return 'good';
}

// Build the snapshot only on a sampling tick. Ten samples per second keep the
// three-second jump accurate to within one tenth of a second at any frame rate.
export const REWIND_INTERVAL = .1;
export function pushRewindSnapshot(sim, capture, dt) {
  sim.rewindAcc += dt;
  if (sim.rewindAcc < REWIND_INTERVAL - 1e-9) return;
  sim.rewindAcc = Math.max(0, sim.rewindAcc - REWIND_INTERVAL);
  sim.rewindBuf.push(typeof capture === 'function' ? capture() : capture);
  if (sim.rewindBuf.length > 92) sim.rewindBuf.shift();
}

export function popRewindSnapshot(sim, secondsBack = 3) {
  const buffer = sim.rewindBuf;
  if (sim.rewindsLeft <= 0 || buffer.length < 4) return null;
  const steps = Math.max(1, Math.round((secondsBack - sim.rewindAcc) / REWIND_INTERVAL));
  buffer.length = Math.max(1, buffer.length - steps);
  sim.rewindAcc = 0;
  sim.rewindsLeft--;
  return buffer[buffer.length - 1];
}
