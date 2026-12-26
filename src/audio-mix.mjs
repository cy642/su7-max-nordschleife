// Pure mix rules in metres, seconds and normalised gain. The browser graph
// smooths these targets independently of render and simulation frame rates.
const clamp = (n, min=0, max=1) => Math.min(max, Math.max(min, n));
const ramp = (value, a, b) => clamp((value-a)/(b-a));

export const defaultMix = Object.freeze({
  enabled:true, master:72, drive:82, road:74, traffic:81, cues:72
});

export function readMix(data) {
  const mix={...defaultMix};
  if(typeof data?.enabled==='boolean')mix.enabled=data.enabled;
  for(const key of Object.keys(mix)){
    if(key!=='enabled' && Number.isFinite(data?.[key]))mix[key]=clamp(Math.round(data[key]),0,100);
  }
  return mix;
}

// Slightly different gearing, motor character and body insulation per car.
// These are design choices, not recordings or measurements of production cars.
const cars={
  su7:      {ratio:1.00, tone:2070, body:1.04, twin:0},
  max:      {ratio:.93,  tone:2850, body:.97, twin:.085},
  ultra:    {ratio:1.08, tone:3600, body:1.08, twin:.145},
  yu7gt:    {ratio:.83,  tone:2450, body:1.22, twin:.075},
  visiongt: {ratio:1.18, tone:3900, body:.86, twin:.175}
};

export function drivingMix(p, controls, {wet,cover,runway,drift,cabin,kerb}) {
  const car=cars[p.vehicleId] || cars.max;
  const v=Math.abs(p.v), moving=ramp(v,0,6), air=clamp(v/75,0,1.35);
  const reverse=p.gear===-1;
  const brake=Number(reverse?controls.gas:controls.brake) || 0;
  const hand=Number(controls.handbrake)||0;
  const load=brake||hand ? 0 : Number(reverse?controls.brake:controls.gas)||0;
  const boosted=!!(controls.boost && load && !reverse);
  const regen=reverse || load || hand ? 0 : ramp(v,4,19)*(.35+.65*brake);
  const off=runway?0:ramp(Math.abs(p.lane),5.4,6.7);
  const slip=clamp((Math.abs(p.roll||0)-.012)*18 + hand*.68 + brake*.15 +
    (drift ? .47 : 0)+ramp(Math.abs(p.slip||0),3,9)*.4);
  const shelter=clamp(cover);
  const wind=air**1.22*(1-.38*(controls.draft||0))*(1-.42*shelter);
  return {
    filter:cabin?2700:15500, echo:shelter*(cabin ? .14 : .38),
    motor:{
      rate:clamp(car.ratio*(.24+v*.0126+(boosted ? .047 : 0)),.18,1.68),
      level:moving*(.10+.186*load+.07*regen+(boosted ? .08 : 0)),
      cutoff:car.tone*(.5+load*.5+regen*.21)
    },
    // A second, higher reducer under load distinguishes the AWD models.
    twin:{rate:clamp(.37+v*.017,.33,1.8),level:car.twin*load*moving,cutoff:car.tone*.72},
    chassis:{rate:.48+air*.52,level:moving*car.body*(.105+air*.168),cutoff:255+v*3},
    regen:{rate:.41+v*.015,level:.165*regen,cutoff:1950},
    wind:{rate:.72+air*.42,level:.28*wind*(cabin ? .54 : 1),cutoff:1500+v*54},
    skid:{rate:.83+v*.003,level:.39*slip*ramp(v,5,20)*(1-.9*off)*(wet ? .68 : 1),cutoff:3250},
    rain:{rate:1+.08*air,level:wet&&!runway?(.135+.056*air)*(1-.97*shelter):0,cutoff:cabin?2550:7300},
    gravel:{
      rate:.57+air*.69,level:ramp(v,2,20)*Math.max(.51*off,(kerb&&!runway) ? .29 : 0),
      cutoff:kerb?900:4300,pan:Math.sign(p.lane)*.6
    }
  };
}

export function trafficMix(player, rival, rear=false) {
  const dz=rival.s-player.s, dx=rival.lane-player.lane;
  const d=Math.hypot(dz,dx), velocity=rival.v-player.v;
  const approaching=-velocity*dz/Math.max(1,d);
  const proximity=(1-ramp(d,9,54))/(1+(d/13)**1.65);
  const pan=clamp(dx/Math.hypot(3,dz*.39),-.93,.93)*(rear?-1:1);
  const rate=(.28+.012*rival.v)*(1+.015*(rival.grid||0));
  return {
    pan,rate:clamp(rate*343/(343-clamp(approaching,-72,72)),.2,1.8),
    level:proximity*ramp(rival.v,0,12)*(rival.brakeTime>0 ? .126 : .196),
    cutoff:1200+proximity*2000
  };
}

// Trigger just before the cars meet so the swell peaks beside the player.
// The test uses one physics crossing rather than a poll of the standings.
export function passCue(player,rival) {
  const oldGap=rival.previous.s-player.previous.s, gap=rival.s-player.s;
  const dv=Math.abs(rival.v-player.v), separation=Math.abs(player.lane-rival.lane);
  if(dv<4 || separation<1.65 || separation>8 || Math.max(player.v,rival.v)<17)return null;
  const trigger=clamp(.43*dv,1.8,15);
  if(!(Math.abs(oldGap)>trigger && Math.abs(gap)<=trigger))return null;
  return {
    pan:clamp((rival.lane-player.lane)/4,-.95,.95),
    rate:.95+Math.min(dv,44)*.015,
    level:(.13+.34*ramp(dv,4,29))*(1-ramp(separation,3,9)*.7)
  };
}

// Trim encoder padding. Wrap the end onto the beginning so that a loop's
// final sample is followed by the next sample of the same recording.
export function seamless(samples,rate) {
  const trim=Math.round(rate*.09), fade=Math.round(rate*.16);
  const size=samples.length-2*trim-fade;
  if(size<fade)throw new Error('Loop too short');
  const result=samples.slice(trim,trim+size);
  for(let i=0;i<fade;i++){
    const angle=i/(fade-1)*Math.PI/2;
    result[i]=samples[trim+size+i]*Math.cos(angle)+result[i]*Math.sin(angle);
  }
  return result;
}
