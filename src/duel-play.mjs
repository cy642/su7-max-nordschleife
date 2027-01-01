import {carContact} from './friend-contact.mjs';
import {getVehicle} from './vehicles.mjs';
// Two-driver events use the green-light clock. Only the host issues events.
// No local physics step or rewound camera position can award a second pickup.
export const DUELS={
  race:['极速对决','同车竞速，先冲线获胜。可开启 AI 补位，最多六车同场。'],
  drift:['漂移对决','完赛后比拼漂移总分，同分时用时短的车手获胜。'],
  bumper:['碰碰车','双人碰撞竞速。按 E 或点「强撞」突进，撞开对手。冷却 6 秒，先冲线获胜。'],
  items:['道具赛','双人竞速。穿过光带领取道具，按 E 或点道具使用。护盾可挡脉冲，每人持有一件，先冲线获胜。'],
  bomb:['炸弹传递','双人赛。第 4 秒领先者携弹，碰撞传给对方，倒计时 12 秒后持有者减速。按 E 或点「强撞」追击，先冲线获胜。'],
  radar:['测速对决','三道金色测速门，过门瞬间的车速相加。总和越高越好，同分比完赛时间。'],
  slalom:['精准穿门','七道目标门。车身中心对准靶心得 100 分，擦边得 60 分，漏门不得分。同分比完赛时间。'],
  sectors:['分段争夺','全程分五段，每段用时最短的车手夺得该段。并列都得分，赢段数相同比完赛时间。']
};
export const POWER={dash:'强撞',surge:'氮气冲刺',pulse:'电磁脉冲',shield:'能量护盾'};
export const contactMode=rule=>rule==='bumper'||rule==='bomb';
export const isArcade=rule=>contactMode(rule)||rule==='items';
export const gateAt=index=>90+index*300;
const slotOK=n=>n===0||n===1;
const clamp=(n,min,max)=>Math.min(max,Math.max(min,n));

export function newPlay(rule,round,total,vehicle='max'){
  if(!isArcade(rule))return null;
  const driver=()=>({next:0,token:0,item:contactMode(rule)?'dash':'',ready:0,
    boost:0,shield:0,shieldFrom:0,incoming:0,grace:0,slow:0,kick:0,hits:0,uses:0});
  return {rule,round,total,vehicle,cars:[driver(),driver()],seq:0,contactAt:0,previous:null,
    bomb:rule==='bomb'?{owner:null,at:4,passes:[0,0],bursts:[0,0]}:null};
}

// Each pair gets attack/defence and then a sprint, swapping sides every cycle.
export function prize(round,slot,index){
  if(index%3===2)return 'surge';
  return (round+slot+Math.floor(index/3)+index%3)%2?'pulse':'shield';
}
const blocks=car=>car.shieldFrom<=car.incoming&&car.shield>=car.incoming;

export function applyEvent(play,e){
  if(!play||!e||e.seq!==play.seq+1||!slotOK(e.slot)||!Number.isFinite(e.t)||e.t<0)return false;
  const {type,slot,t}=e,me=play.cars[slot],other=play.cars[1-slot];
  if(type==='gate'&&play.rule==='items'){
    if(e.index!==me.next||gateAt(me.next)>=play.total)return false;
    if(!me.item){
      me.item=prize(play.round,slot,me.next);
      me.token++;
    }
    me.next++;
  }else if(type==='use'){
    if(!me.item||e.power!==me.item||e.token!==me.token||t<me.ready)return false;
    if(me.item==='dash'){me.ready=t+6;me.boost=t+1.35;}
    if(me.item==='surge')me.boost=t+3.2;
    if(me.item==='shield'){
      if(!Number.isFinite(e.activated)||e.activated>t||e.activated<t-1.2)return false;
      me.shieldFrom=e.activated;
      me.shield=e.activated+5;
    }
    if(me.item==='pulse'){
      if(!Number.isFinite(e.grace)||e.grace<0||e.grace>1.2)return false;
      // Account for the trip to the defender, then allow the button press
      // to reach the host. A press after the visible deadline never blocks.
      other.incoming=t+1.9+e.grace;
      other.grace=e.grace;
    }
    me.uses++;me.token++;
    if(play.rule==='items')me.item='';
  }else if(type==='zap'&&play.rule==='items'){
    if(!me.incoming||t<me.incoming+me.grace||e.blocked!==blocks(me))return false;
    if(e.blocked)me.shield=0;
    else{me.slow=t+1.8;other.hits++;}
    me.incoming=me.grace=0;
  }else if(type==='arm'&&play.bomb){
    if(play.bomb.owner!==null||t<play.bomb.at)return false;
    play.bomb.owner=slot;
    play.bomb.at=t+12;
  }else if(type==='burst'&&play.bomb){
    if(play.bomb.owner!==slot||t<play.bomb.at)return false;
    play.bomb.bursts[slot]++;
    play.bomb.owner=null;
    play.bomb.at=t+5;
    me.boost=0;me.slow=t+2;
  }else if(type==='hit'&&contactMode(play.rule)){
    if(![1,-1].includes(e.side)||![0,1,2].includes(e.strength)||t<play.contactAt)return false;
    // slot is the attacker. Opposite short lateral impulses separate the cars.
    me.impact=other.impact=e.seq;
    me.kick=-e.side*(e.strength?2.8:5.5);
    other.kick=e.side*(5.5+e.strength*2.8);
    if(e.strength){me.hits++;other.slow=t+.34+e.strength*.24;}
    if(play.bomb?.owner!=null&&t<play.bomb.at){
      play.bomb.passes[play.bomb.owner]++;
      play.bomb.owner=1-play.bomb.owner;
    }
    play.contactAt=t+(play.bomb?1.6:1.05);
  }else return false;
  play.seq=e.seq;
  return true;
}

function issue(play,fields,send){
  const e={seq:play.seq+1,...fields};
  if(!applyEvent(play,e))return false;
  send(e);
  return true;
}
export function usePower(play,slot,token,t,send,latency=0,pressed=t){
  if(!play||!slotOK(slot))return false;
  const car=play.cars[slot];
  const fields={type:'use',slot,t,token,power:car.item};
  if(car.item==='pulse')fields.grace=slot===0?clamp(latency,0,1.2):0;
  if(car.item==='shield'){
    const allowance=slot===1?Math.min(1.2,Math.max(car.grace,latency)):0;
    fields.activated=Number.isFinite(pressed)?clamp(pressed,t-allowance,t):t;
  }
  return issue(play,fields,send);
}

export function advancePlay(play,poses,t,send){
  if(!play||t<0)return;
  if(play.rule==='items'){
    for(const slot of [0,1]){
      const car=play.cars[slot];
      if(car.incoming&&car.incoming+car.grace<=t){
        issue(play,{type:'zap',slot,t,blocked:blocks(car)},send);
      }
      const marker=gateAt(car.next);
      if(marker<play.total&&poses[slot]?.s>=marker){
        issue(play,{type:'gate',slot,t,index:car.next,full:!!car.item},send);
      }
    }
    return;
  }
  const [a,b]=poses;
  const bomb=play.bomb;
  if(bomb&&t>=bomb.at){
    if(bomb.owner!==null)issue(play,{type:'burst',slot:bomb.owner,t},send);
    else if(a&&b){
      const slot=Math.abs(a.s-b.s)<.1?(play.round+bomb.bursts[0]+bomb.bursts[1])%2:Number(b.s>a.s);
      issue(play,{type:'arm',slot,t},send);
    }
  }
  if(!a||!b||t<.6)return;
  const now={x:b.lane-a.lane,z:b.s-a.s,t};
  const prev=play.previous;
  play.previous=now;
  if(t<play.contactAt)return;
  const contact=carContact(a,b,getVehicle(play.vehicle),prev&&t-prev.t<.25?prev:null);
  if(!contact)return;
  const charged=play.cars.map(c=>c.boost>t);
  const push=p=>Math.abs(p.v*Math.sin(p.h||0));
  const delta=a.v-b.v;
  const slot=charged[0]!==charged[1]?Number(charged[1]):Math.abs(delta)>2?Number(delta<0):Number(push(b)>push(a));
  const side=(Math.sign(prev?.x)||Math.sign(now.x)||1)*(slot===0?1:-1);
  const strength=charged[0]&&charged[1]?0:charged[slot]?2:Math.abs(delta)>2||Math.max(push(a),push(b))>1?1:0;
  issue(play,{type:'hit',slot,side,strength,t,nx:contact.nx,nz:contact.nz,closing:contact.closing},send);
}

export function drivePower(car,p,inputs,dt,t,bumper,trailing){
  if(t<car.boost&&p.gear===1){
    inputs.powerScale*=1.32;inputs.topScale*=1.105;
    if(inputs.gas&&!inputs.brake)p.v+=dt*(bumper?11:6);
  }
  if(trailing>18&&p.gear===1){
    const help=clamp((trailing-18)/90,0,1);
    inputs.dragScale*=1-.15*help;inputs.powerScale*=1+.12*help;
  }
  if(t<car.slow&&p.v>0){
    p.v*=Math.exp(-(bumper?.42:.24)*dt);
    inputs.powerScale*=.86;
  }
  // Keep a driver's locally decaying impulse out of the shared event state.
  if(car.impact&&p.lastImpact!==car.impact){
    p.lastImpact=car.impact;
    p.pushSpeed=car.kick;
  }
  if(Math.abs(p.pushSpeed)>.02){
    const k=Math.exp(-5*dt);
    p.lane+=p.pushSpeed*(1-k)/5;
    p.pushSpeed*=k;
  }
}
