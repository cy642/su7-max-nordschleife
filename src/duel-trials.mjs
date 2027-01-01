// Fixed-point gate records are ordered by each driver's own race clock.
// They never depend on a remote car's interpolated screen position.
const counts={radar:3,slalom:7,sectors:5};
export const isTrial=rule=>Object.hasOwn(counts,rule);
export function newTrial(rule){
  if(!isTrial(rule))return null;
  return {rule,count:counts[rule],marks:Array.from({length:4},()=>[])};
}
export function trialGates(trial,total,radars){
  const {rule,count}=trial;
  if(rule==='radar')return radars.map(s=>({s}));
  if(rule==='sectors')return Array.from({length:count},(_,i)=>({s:total*(i+1)/count}));
  // Alternating chicanes, with a shared centre gate before the last pair.
  return [-2.45,2.45,-2.45,0,2.45,-2.45,2.45].map((lane,i)=>({
    s:Math.round(total*(i+1)/(count+1)),lane,halfWidth:1.55
  }));
}
export function readGate(rule,gate,car,elapsed,dt){
  const a=car.previous;
  if(!gate||a.s>=gate.s||car.s<gate.s)return null;
  const u=(gate.s-a.s)/(car.s-a.s);
  if(rule==='sectors')return Math.round((elapsed-(1-u)*dt)*100);
  if(rule==='radar')return Math.max(0,Math.round((a.v+(car.v-a.v)*u)*3.6));
  const miss=Math.abs(a.lane+(car.lane-a.lane)*u-gate.lane);
  return miss<=.65?100:miss<=gate.halfWidth?60:0;
}

// Every update carries its short prefix so one dropped packet cannot lose a gate.
// A completed gate cannot be changed, even when reversing and crossing again.
export function acceptMarks(trial,slot,marks,seconds,total,finish=null){
  const prior=trial?.marks[slot];
  if(!prior||!Array.isArray(marks)||marks.length>trial.count||
      (finish===null?marks.length<=prior.length:marks.length!==trial.count))return false;
  for(let i=0;i<marks.length;i++){
    const n=marks[i];
    if(!Number.isSafeInteger(n)||n<0||(i<prior.length&&prior[i]!==n))return false;
    if(trial.rule==='radar'&&n>468)return false;
    if(trial.rule==='slalom'&&![0,60,100].includes(n))return false;
    if(trial.rule==='sectors'){
      const duration=n-(marks[i-1]||0);
      if(duration<Math.floor(total/trial.count/130*100)||n>(seconds+1)*100)return false;
    }
  }
  if(finish!==null&&trial.rule==='sectors'&&marks.at(-1)!==Math.round(finish*100))return false;
  trial.marks[slot]=marks.slice();
  return true;
}
export const legTime=(marks,i)=>marks[i]-(marks[i-1]||0);
export function trialPoints(trial,slot,slots){
  const mine=trial.marks[slot];
  if(trial.rule!=='sectors')return mine.reduce((a,b)=>a+b,0);
  if(!slots.includes(slot))return 0;
  // Only award a split when every contender has completed it.
  let points=0;
  for(let i=0;i<mine.length;i++){
    const time=legTime(mine,i);
    if(slots.every(s=>legTime(trial.marks[s],i)>=time))points++;
  }
  return points;
}
export function trialUnit(rule){
  return rule==='radar'?'km/h':rule==='sectors'?'段':'分';
}
