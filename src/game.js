import {impactDriver,stepContact,holdContact} from './friend-contact.mjs';
import {trialGates,readGate,trialPoints,trialUnit,legTime} from './duel-trials.mjs';
import {POWER,drivePower,gateAt,contactMode} from './duel-play.mjs';
import {duelEffects} from './duel-fx.js';
import {directUpdates} from './relay-direct.mjs';
import {Peer} from 'peerjs';
import {DUEL_EMOTES,FriendRoom,gridLane,parseRoom,raceGap} from './friend-room.mjs';
import {createMqttRelay} from './ws-relay.mjs';
import {roomPrivacy} from './relay-privacy.mjs';
import {friendScreens} from './friend-screens.js';
import {createFriendCar} from './friend-car.js';
import {encodeChallenge,decodeChallenge,compareChallenge,challengeShareText,readDriverName,escapeHtml} from './ghost-challenge.mjs';
import {createAirfieldScene,placeOnRunway} from './airfield.js';
import {pursuitPlan,stepPursuitTarget,racingLinePlan,judgeLineGate,MISS_SECONDS} from './club-events.mjs';
import {RUNWAY,runwaySample,newRunwayTrial,stepRunwayTrial} from './airfield-run.mjs';
import {checkpointPlan,speedTraps,speedTrapTarget,crossingFraction,eliminationRounds,recordEliminationCrossings,cutOrder} from './challenges.mjs';
import {createRaceAudio} from './race-audio.js';
import {passCue} from './audio-mix.mjs';
import {paceSettings,stepRacePack,driverStyle,competitionRecordGroup} from './competition.mjs';
import * as T from 'three';
import {carModel,setupStage,place,section,trackPosts} from './scene.js';
import {ROUTES,selectTrack,sample,curvature,LENGTH,STEP} from './track.mjs';
import {getRouteTheme} from './route-themes.mjs';
import {createRouteWorlds} from './route-worlds.js';
import {createMap} from './route-map.js';
import {makeGuide,planApproach,nearbyCars} from './pace-notes.mjs';
import {createFX} from './fx.js';
import {createContacts,footprint} from './contact.mjs';
import {driveCar,analogSteer} from './driving.mjs';
import {newBoost,toggleBoost,endBoost,supportsBoost,BOOST_SECONDS,BOOST_COOLDOWN} from './boost.mjs';
import {createTelemetry,sampleTelemetry,resetTransient} from './test-drive.mjs';
import {testReport} from './test-drive-report.mjs';
import {createTestDriveControls} from './test-drive-controls.js';
import {getVehicle,VEHICLES} from './vehicles.mjs';
import {createRecorder,recordGhost,encodeGhost,decodeGhost,ghostPose,ghostTimeAt} from './ghost.mjs';
import {draftFactor} from './slipstream.mjs';
import {getCupRounds,POINTS,PLAYER,newChampionship,scoreRound,standings,isComplete,parseChampionship} from './championship.mjs';
import {localDateKey,dailyChallenge,nextStreak} from './daily.mjs';
import {medalTargets,medalFor} from './medals.mjs';
import {WEATHERS,getWeather} from './weather.mjs';
import {PAINTS,TUNES,getTune,getPaint} from './tuning.mjs';
import {createDrift,stepDrift,bankDrift,driftTarget} from './drift.mjs';
import {ACHIEVEMENTS,parseProfile,recordCareer} from './achievements.mjs';
import {createTrace,sampleTrace,renderTraceSVG} from './telemetry-chart.mjs';
import {DRIVE_MODES,DRIVE_MODE_ORDER,getDriveMode,createSimState,stepSimState,evaluateLaunch,pushRewindSnapshot,popRewindSnapshot} from './sim-telemetry.mjs';
import {UPGRADE_PARTS,MAX_UPGRADE_LEVEL,CONTRACT_POOL,parseProgression,vehicleUpgrades,upgradeMultipliers,buyUpgrade,settleRaceRewards,levelFromXp,rankForLevel} from './progression.mjs';
import modelBytes from './model-data.js';

const $=id=>document.getElementById(id),clamp=T.MathUtils.clamp,lerp=T.MathUtils.lerp;
function haptic(ms){try{if(window.NordrunNative?.vibrate)window.NordrunNative.vibrate(ms);else navigator.vibrate?.(ms);}catch{}}
function showAppUpdate(info){
 if(!info?.current)return;
 const link=$('appUpdate');
 link.hidden=false;
 link.textContent=info.available?'更新到 '+info.available:'检查更新';
 link.title='当前版本 '+info.current;
 link.classList.toggle('available',Boolean(info.available));
}
window.addEventListener('nordrun-update',event=>showAppUpdate(event.detail));
showAppUpdate(window.nordrunUpdate);

const touchDevice=matchMedia('(pointer: coarse)').matches||(matchMedia('(hover: none)').matches&&navigator.maxTouchPoints>0);
if(touchDevice)document.documentElement.classList.add('touch-device');
const graphicsProfiles={
 smooth:{dpr:1,minScale:.65,maxScale:.86,pixels:1400000,detailDistance:20},
 balanced:{dpr:1.65,minScale:.72,maxScale:1,pixels:2750000,detailDistance:38},
 high:{dpr:2.4,minScale:.80,maxScale:1,pixels:4800000,detailDistance:65}
};
let quality='balanced';
try{
 const saved=localStorage.getItem('nordrun.quality');
 if(Object.hasOwn(graphicsProfiles,saved))quality=saved;
 else if(localStorage.getItem('nordrun.smooth')==='on')quality='smooth';
}catch{}
function displayRatio(){
 const profile=graphicsProfiles[quality],area=Math.max(1,app.clientWidth*app.clientHeight);
 return Math.min(window.devicePixelRatio||1,profile.dpr,Math.sqrt(profile.pixels/area))*pixelScale;
}

const buttons=[...document.querySelectorAll('[data-mode]')],inputs={gas:false,brake:false,handbrake:false,steerAxis:0,draft:0};
const pad={steer:0,gas:0,brake:0,handbrake:0,connected:false,prev:[]};
const carNames=['M. Weber','A. Vogel','L. Fischer','K. Hartmann','J. Roth'];
let smoothLane=0,viewPitch=0,viewYaw=0,smoothFov=54,pixelScale=1,pressureTime=0,recoveryTime=0,lastRank=0;
const PHYSICS_DT=1/100;
let resolveContacts;
const damp=(a,b,rate,dt)=>lerp(a,b,-Math.expm1(-rate*dt));
function turnToward(a,b,rate,dt){return a+Math.atan2(Math.sin(b-a),Math.cos(b-a))*(-Math.expm1(-rate*dt));}
const poseKeys=['s','v','lane','h','steer','roll','pitch'];
function remember(car){const prev=car.previous??={};for(const key of poseKeys)prev[key]=car[key]||0;}
function present(car,alpha){const out=car.presentation??={};for(const key of poseKeys)out[key]=lerp(car.previous?.[key]??(car[key]||0),car[key]||0,alpha);return out;}
const colors=[0xf2b661,0xd15c48,0x91b4a2,0xd0d8df,0x5d7191];
const sectorKeys=['carousel','garden','finale'];
let routeInfo=ROUTES.nord,mapRoute='',roadMap,worlds,raceScene,fx;
const raceLength=()=>mode==='full'?routeInfo.length:routeInfo.sprint;
let eventType='race',difficulty='sport',sector='carousel',startDistance=0,weatherId='clear',tuneId='balanced',paintMap={};
try{const w=localStorage.getItem('nordrun.weather');if(Object.hasOwn(WEATHERS,w))weatherId=w;}catch{}
try{const t=localStorage.getItem('nordrun.tune');if(Object.hasOwn(TUNES,t))tuneId=t;}catch{}
try{const p=JSON.parse(localStorage.getItem('nordrun.paints'));if(p&&typeof p==='object')paintMap=p;}catch{}
let splits=[],previousSplits=[];
let runwayScene,runwayTrial;
const onRunway=()=>eventType==='airfield';
const freeDrive=()=>eventType==='freedrive';
const inTestDrive=()=>freeDrive()||onRunway();
const isCupEvent=()=>eventType==='championship'||eventType==='grandtour';
const cupType=()=>eventType==='grandtour'?'grand':'classic';
const cupStorageKey=()=>eventType==='grandtour'?'nordrun.grandtour':'nordrun.championship';
const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)').matches;
let driveStats=createTelemetry(),demoControls,previewCabin=false,autoOrbit=!reducedMotion,lampsOn=false;
let driftState=createDrift(),driftGoal=0,runTopSpeed=0,careerRecorded=false,raceTrace=createTrace();
let profile=parseProfile(null);
try{profile=parseProfile(localStorage.getItem('nordrun.profile'));}catch{}
let prog=parseProgression(null);
try{prog=parseProgression(localStorage.getItem('nordrun.prog'));}catch{}
let driveMode='sport',showLine=true,simState=createSimState();
try{const dm=localStorage.getItem('nordrun.driveMode');if(Object.hasOwn(DRIVE_MODES,dm))driveMode=dm;}catch{}
try{const sl=localStorage.getItem('nordrun.line');if(sl==='off')showLine=false;}catch{}
let skillScore=0,skillFeedTimer=0,runNearMisses=0,runApexHits=0,runPerfectLaunches=0,runRewindsUsed=0,lastSpeedTier=0,apexCooldown=0,rewardsSettled=false;
const nearMissSet=new Set();

// Showroom camera inertia, zoom & presets + Optical Photo Mode state
let garageAngle=.72,garagePitch=.21,garageZoom=1,targetCam=null,orbitVel=0,studioTime=0;
const CAM_PRESETS={
 iso:{angle:.72,pitch:.21,zoom:1},
 front:{angle:.16,pitch:.10,zoom:.82},
 rear:{angle:2.82,pitch:.15,zoom:.84},
 side:{angle:1.57,pitch:.12,zoom:.92}
};
const PHOTO_FILTERS={
 none:'',
 cinema:'contrast(1.12) saturate(1.18) hue-rotate(-6deg)',
 mono:'grayscale(1) contrast(1.24) brightness(1.04)',
 cyber:'contrast(1.15) saturate(1.42) hue-rotate(14deg)',
 warm:'sepia(.26) contrast(1.08) saturate(1.16) brightness(1.03)'
};
let modeBeforePhoto='garage',photoYaw=.7,photoPitch=.18,photoDist=6.8,photoFov=44,photoRoll=0,photoFilter='none',photoGridOn=true;
const photoTarget=new T.Vector3();
let driverNick='';
try{driverNick=readDriverName(localStorage.getItem('nordrun.nick')||'','');}catch{}
function setDriverNick(v){
 driverNick=readDriverName(v,'');
 try{localStorage.setItem('nordrun.nick',driverNick);}catch{}
}
let activeChallenge=null,challengeSoloSetup=null,challengeCar=null;

const EVENT_CATS={
 versus:[['race','六车竞速'],['pursuit','追击赛'],['elimination','淘汰赛'],['championship','五站锦标'],['grandtour','九城满贯']],
 skill:[['drift','漂移大师'],['racingline','弯道走线'],['checkpoint','限时闯关'],['speedtrap','测速挑战'],['time','个人计时']],
 drive:[['practice','弯道练习'],['airfield','机场测试'],['freedrive','自由试驾']]
};
let activeCat='versus';

const challengeBriefs={
 get pursuit(){return '对手领先 '+pursuitPlan(vehicle,difficulty).lead+' 米发车。在终点前追上并超过对手。';},
 get racingline(){
   const plan=racingLinePlan(raceLength(),difficulty);
   return '按提示速度穿过黄门，蓝门预告下一处。'+plan.gates.length+' 门中至少命中 '+plan.required+' 门，每次失手加 '+MISS_SECONDS+' 秒。';
 },
 checkpoint:'在倒计时归零前过门，每过一门补时，撑到终点。',
 elimination:'两道淘汰线各淘汰末两名，最后两车争冠。',
 speedtrap:'冲过三道测速门，挑战更高的三门平均速度。',
 get drift(){return '在冲线前通过连续侧滑累积 '+driftTarget(raceLength(),difficulty)+' 漂移分，高倍连击同步缩短 Boost 冷却。';}
};
const hasRivals=()=>eventType==='race'||eventType==='elimination'||eventType==='pursuit'||isCupEvent();
let pursuit,racingLine;
let gates=[],gateIndex=0,deadline=0,gateBonuses=[],radarSpeeds=[],radarTarget=0,rounds=[];
function nextGate(){
 if(eventType==='elimination')return rounds.find((round,i)=>i>=gateIndex&&!round.passed.has(player))?.line??total;
 return gates[gateIndex]??total;
}
const carPool=[];
function timeString(t){
 const ticks=Math.round(t*100);
 return Math.floor(ticks/6000)+':'+(ticks%6000/100).toFixed(2).padStart(5,'0');
}
let vehicle=getVehicle('max');
try{vehicle=getVehicle(localStorage.getItem('nordrun.vehicle'));}catch{}
const titleParts={su7:['SU7',''],max:['SU7','Max'],yu7gt:['YU7','GT'],ultra:['SU7','Ultra'],visiongt:['Vision','GT']};
const player={vehicleId:vehicle.id,s:-42,lane:-2.45,v:0,h:0,steer:0,finish:null,contact:0};
const rivals=[],carRoot=new T.Group(),eye=new T.PerspectiveCamera(48,1,.12,7500),desired=new T.Vector3(),look=new T.Vector3();
let stage,model,renderer,mode='sprint',state='garage',modeBeforeModal='',total=3200,remaining=3.4,elapsed=0,wingOpen=false,wing=0,viewMode=0,drag=null,camFresh=true,alertText='',alertLife=0,wasOff=false,ready=false,rafTime=0,simAcc=0,uiTick=0;
let ghostCar,ghostData=null,ghostRec=null,ghostOn=true,season=null;
try{ghostOn=localStorage.getItem('nordrun.ghost')!=='off';}catch{}
const gameCanvas=$('view'),app=$('app');
const lightPodEls=[...$('lightPods').children];
let boost=newBoost();

function boostStatus(){
 const active=Math.max(0,boost.end-elapsed),cooldown=active?0:Math.max(0,boost.ready-elapsed);
 return {equipped:supportsBoost(vehicle.id),active,cooldown,uses:boost.uses};
}
function paintBoost(){
 const button=$('boostControl'),status=boostStatus();
 if(isDuel()&&room?.play)return paintPower(button);
 $('duelWarning').hidden=true;
 if(button.dataset.power){
   delete button.dataset.power;
   button.querySelector('b').innerHTML='<kbd>B</kbd> BOOST';
   button.title='开启或结束一键 Boost';
 }
 button.hidden=!status.equipped;
 if(button.hidden)return;
 const driving=state==='race'&&player.gear===1;
 button.disabled=!driving||status.cooldown>0;
 button.setAttribute('aria-pressed',String(status.active>0));
 button.dataset.phase=status.active?'active':status.cooldown?'cooldown':'ready';
 const fraction=status.active?status.active/BOOST_SECONDS:1-status.cooldown/BOOST_COOLDOWN;
 button.style.setProperty('--charge',(fraction*100).toFixed(1)+'%');
 $('boostReadout').textContent=status.active?'剩 '+Math.ceil(status.active)+'s':status.cooldown?'冷却 '+Math.ceil(status.cooldown)+'s':player.gear===-1?'倒挡':state==='countdown'?'发车后':'就绪';
}
function paintPower(button){
 const play=room.play,me=play.cars[room.host?0:1];
 const time=Math.max(0,me.ready-elapsed),gate=gateAt(me.next);
 const waiting=play.pending===me.token&&elapsed<play.retryAt;
 const label=POWER[me.item]||'道具';
 button.hidden=room.anyHumanFinished();
 button.disabled=state!=='race'||!me.item||waiting||time>0;
 const key=me.item||'empty';
 if(button.dataset.power!==key){
   button.dataset.power=key;
   button.querySelector('b').innerHTML='<kbd>E</kbd> '+label;
   button.title=label+' · 按 E 或点击使用';
 }
 button.setAttribute('aria-pressed',String(me.boost>elapsed||me.shield>elapsed));
 const next=gate>=play.total?'末段':Math.max(0,Math.ceil(gate-player.s))+' m';
 $('boostReadout').textContent=waiting?'已发送':time>0?'冷却 '+time.toFixed(1)+'s':
   me.item?'点击使用':me.shield>elapsed?'防护 '+(me.shield-elapsed).toFixed(1)+'s':
   me.boost>elapsed?'冲刺中':'补给 '+next;
 button.style.setProperty('--charge',(100*(me.item?1-time/6:0)).toFixed(1)+'%');
 const warning=$('duelWarning');
 const bomb=play.bomb,carrier=bomb?.owner===(room.host?0:1);
 warning.classList.toggle('fuse',!!bomb);
 warning.classList.toggle('danger',!!carrier);
 if(bomb){
   const left=Math.max(0,bomb.at-elapsed);
   warning.hidden=button.hidden||state!=='race';
   if(!warning.hidden){
     const label=bomb.owner===null?'领先者将携弹':carrier?'你携弹 · 撞对手传出':'对方携弹 · 躲避';
     warning.textContent=label+' '+left.toFixed(1)+' s';
     if(carrier&&left<=3&&lastFuseBeep!==Math.ceil(left)){
       lastFuseBeep=Math.ceil(left);beep(false);haptic(16);
     }
   }
   return;
 }
 warning.hidden=!me.incoming||button.hidden;
 if(!warning.hidden)warning.textContent=elapsed>=me.incoming?'脉冲判定中…':(me.shield>=me.incoming?'护盾已就绪':waiting&&me.item==='shield'?'正在开启护盾':me.item==='shield'?'快开护盾！':'脉冲来袭')+' · '+Math.max(0,me.incoming-elapsed).toFixed(1)+'s';
}
function useBoost(){
 if(isDuel()&&room?.play){
   if(state==='race'&&room.activatePower())paintBoost();
   return;
 }
 if(state!=='race'||!toggleBoost(boost,elapsed,vehicle.id,player.gear))return;
 paintBoost();
 if(boost.end>elapsed){audio.play('boost',{group:'drive',level:.38,rate:.97});haptic(28);}
 else beep(false);
}
$('boostControl').addEventListener('pointerdown',e=>{if(e.button===0){e.preventDefault();useBoost();}});
$('boostControl').addEventListener('click',e=>{if(e.detail===0)useBoost();});

const lookDirection=new T.Vector3(0,-.072,1);
let tunnelCover=0;
const audio=createRaceAudio(paintSound);
const mixLabels={master:'主音量',drive:'电驱与车身',traffic:'对手与超车',road:'路面与天气',cues:'赛事提示'};
function paintSound(){
 const button=$('audio'),on=audio.active;
 button.setAttribute('aria-pressed',String(on));
 button.title=audio.failed?'音频不可用':(on?'静音':'开启声音')+' (M)';
 $('audioState').textContent=audio.failed?'不可用':on?'开':'关';
 if($('mixMute')){
   $('mixMute').textContent=on?'静音':'开启声音';
   $('mixMute').setAttribute('aria-pressed',String(!on));
 }
}
function toggleSound(){
 const enable=!audio.active;
 audio.set({enabled:enable,master:audio.settings.master||72});
 if(enable)audio.audition('cues');
}
function mixPanel(){
 return '<div class="mixPanel"><div class="mixHeader"><strong>声音设置</strong>'+
   '<button id="mixMute"></button><button id="mixReset">恢复默认</button></div>'+
   Object.entries(mixLabels).map(([key,label])=>'<label>'+label+'<input type="range" min="0" max="100" value="'+
     audio.settings[key]+'" data-mix="'+key+'"><output>'+audio.settings[key]+'%</output></label>').join('')+'</div>';
}
function bindMixer(){
 paintSound();
 const sliders=document.querySelectorAll('[data-mix]');
 $('mixMute').onclick=()=>{toggleSound();sync();};
 $('mixReset').onclick=()=>{audio.reset();sync();audio.audition('cues');};
 function sync(){
   for(const el of sliders){
     el.value=audio.settings[el.dataset.mix];
     el.nextElementSibling.textContent=el.value+'%';
   }
 }
 for(const el of sliders){
   el.oninput=()=>{
     audio.set({[el.dataset.mix]:Number(el.value)});
     el.nextElementSibling.textContent=el.value+'%';
   };
   el.onchange=()=>audio.audition(el.dataset.mix);
 }
}
function openMixer(){
 if(isDuel())return;
 if(!ready||!['garage','race','countdown'].includes(state))return;
 modeBeforeModal=state;state='help';
 dialog('调音台',mixPanel()+'<p>松开滑块试听。驾驶席会隔绝一部分风噪，驶入隧道时能听见回声。</p>',
   [[modeBeforeModal==='garage'?'返回车库':'继续驾驶',overlayResume]]);
 bindMixer();
}
$('audio').onclick=toggleSound;
$('mixBtn').onclick=openMixer;
paintSound();
// Warm the decoder on an actual interaction, never on page load.
document.addEventListener('pointerdown',e=>{
 if(e.isTrusted&&!e.target.closest('#audio'))audio.wake();
},{capture:true});
document.addEventListener('keydown',e=>{if(e.isTrusted&&!e.repeat)audio.wake();},{capture:true});
$('garageInfo').addEventListener('click',e=>{if(e.target.closest('[data-vid]'))beep(true);});
$('raceDock').addEventListener('click',e=>{
 if(e.target.closest('[data-rid],[data-panel],[data-ev],[data-cat],[data-diff],[data-weather],[data-mode],[data-tune],[data-paint]'))beep(false);
});
function brakeLights(){return inputs.handbrake||(player.gear===-1?inputs.gas:inputs.brake);}
function tractionInput(){return player.gear===-1?inputs.brake:inputs.gas;}
function audioUpdate(){
 if(state!=='race'){
   if(state!=='countdown'&&state!=='finished')audio.quiet();
   return;
 }
 if(!audio.active)return;
 const runway=onRunway(),lane=Math.abs(player.lane);
 const bend=!runway&&lane>4.58&&lane<5.8?curvature(player.s,16):0;
 const kerb=routeInfo.id==='nord'?Math.abs(bend)>.00065:
   Math.abs(bend)>.0072&&(bend*player.lane>0||Math.abs(bend)>.012)&&tunnelCover<.5;
 audio.drive(player,inputs,visibleOpponents(),{
   wet:weatherId==='rain',cover:tunnelCover,runway,drift:driftState.active,
   cabin:viewMode===3&&!lookingBack,kerb,rear:lookingBack||player.gear===-1&&viewMode>=2
 });
}
function beep(high=false){audio.play('confirm',{rate:high?1:.69,level:high ? .24 : .18});}
function playSkillChime(){audio.play('confirm',{rate:1.24,level:.23,cooldown:.32});}
function finishAudio(success,completed){
 audio.quiet();
 if(success)audio.play('finish',{level:.42});
 else beep(completed);
}
function bind(id,fn){$(id).addEventListener('click',fn);}

const keyMap={KeyW:'gas',ArrowUp:'gas',KeyS:'brake',ArrowDown:'brake',KeyA:'left',ArrowLeft:'left',KeyD:'right',ArrowRight:'right',Space:'handbrake'};
const heldKeys=new Set(),fingers=new Map();
const steerPad=$('steerPad'),pedals=[...document.querySelectorAll('[data-key]')];
let steerPointer=null,touchAxis=0;
function syncKeys(){
 const actions=new Set([...heldKeys].map(code=>keyMap[code]));
 for(const pedal of fingers.values())if(pedal)actions.add(pedal.dataset.key);
 const keySteer=Number(actions.has('right'))-Number(actions.has('left'));
 inputs.steerAxis=steerPointer!==null?touchAxis:(keySteer||pad.steer);
 steerPad.style.setProperty('--wheel-pos',(50+42*inputs.steerAxis)+'%');
 steerPad.setAttribute('aria-valuenow',String(Math.round(inputs.steerAxis*100)));
 for(const button of pedals){
   const key=button.dataset.key;inputs[key]=actions.has(key)?1:(pad[key]||0);
   button.classList.toggle('down',inputs[key]>0);
 }
}
function paintGhostToggle(){
 const button=$('ghostToggle');
 button.textContent=(touchDevice?'':'G ')+'幽灵 · '+(ghostOn?'开':'关');
 button.setAttribute('aria-pressed',String(ghostOn));
}
function toggleGhost(){
 if(state!=='race'&&state!=='countdown')return;
 if(!['time','practice','drift'].includes(eventType))return;
 ghostOn=!ghostOn;
 try{if(!activeChallenge)localStorage.setItem('nordrun.ghost',ghostOn?'on':'off');}catch{}
 paintGhostToggle();
 announce((activeChallenge?'战书幽灵 · ':'幽灵车 · ')+(ghostOn?'开':'关'),1.1);
}
bind('ghostToggle',toggleGhost);
function paintLamps(){
 const btn=$('lampBtn');
 btn.textContent=(touchDevice?'':'L ')+'车灯 · '+(lampsOn?'开':'关');
 btn.setAttribute('aria-pressed',String(lampsOn));
}
function setLamps(on){
 lampsOn=Boolean(on);
 demoControls?.setRaceBeam(lampsOn);
 paintLamps();
}
bind('lampBtn',()=>{if(state==='race'||state==='countdown'){setLamps(!lampsOn);announce('车灯 · '+(lampsOn?'开':'关'),1);}});
let lookingBack=false;
function rearView(active){
 lookingBack=active&&['race','countdown'].includes(state);
 $('rearView').setAttribute('aria-pressed',String(lookingBack));
 if(lookingBack){$('leftWarning').hidden=$('rightWarning').hidden=true;}
}
$('rearView').addEventListener('pointerdown',event=>{
 if(event.button!==0)return;
 event.preventDefault();
 $('rearView').setPointerCapture(event.pointerId);
 rearView(true);
});
for(const type of ['lostpointercapture','pointercancel','pointerup']){
 $('rearView').addEventListener(type,()=>rearView(false));
}
$('rearView').addEventListener('contextmenu',e=>e.preventDefault());
function resetKeys(){rearView(false);heldKeys.clear();fingers.clear();steerPointer=null;touchAxis=0;syncKeys();}

// 5-Axis SVG Pentagon Radar (Top Speed, Accel, Braking, Grip, Aero)
const RADAR_AXES=[-90,-18,54,126,198].map(d=>d*Math.PI/180);
function radarPoints(vals){
 return vals.map((v,i)=>{
   const r=40*clamp(v,.2,1.08),a=RADAR_AXES[i];
   return (56+Math.cos(a)*r).toFixed(1)+','+(54+Math.sin(a)*r).toFixed(1);
 }).join(' ');
}
 function updateRadar(){
  const baseTop=clamp((vehicle.topSpeed-175)/190,.34,1);
  const baseAcc=clamp((6.2-vehicle.zeroTo100)/4.3,.34,1);
  const baseBrk=clamp((vehicle.physics.brakes-11)/5,.36,1);
  const baseGrp=clamp((vehicle.physics.grip-10.8)/4.2,.36,1);
  const baseAer=clamp(.36+vehicle.physics.aeroGrip*.13+(vehicle.wing==='active'?(wingOpen?.28:.14):vehicle.wing==='fixed'?.22:0),.34,1);
  $('radarBase').setAttribute('points',radarPoints([baseTop,baseAcc,baseBrk,baseGrp,baseAer]));
  const tune=getTune(tuneId),w=getWeather(weatherId);
  const u=activeChallenge?activeChallenge.upgrades:vehicleUpgrades(prog,vehicle.id),um=upgradeMultipliers(u);
  const modTop=baseTop*tune.top*um.topScale;
  const modAcc=baseAcc*(w.grip<.95?.94:1)*um.powerScale;
  const modBrk=baseBrk*tune.brake*w.brake*um.brakeScale;
  const modGrp=baseGrp*tune.grip*w.grip*um.gripScale;
  const modAer=baseAer*(tuneId==='aero'?1.15:tuneId==='speed'?.88:1)*(1+u.aero*.08);
  $('radarPoly').setAttribute('points',radarPoints([modTop,modAcc,modBrk,modGrp,modAer]));
 }

 function saveProg(){try{localStorage.setItem('nordrun.prog',JSON.stringify(prog));}catch{}}
 function paintProgressionUI(){
  const lvInfo=levelFromXp(prog.xp),rk=rankForLevel(lvInfo.level);
  const pill=$('driverPill');
  if(pill)pill.innerHTML=rk.badge+' Lv.'+lvInfo.level+' <b>'+prog.cr+' CR</b>';
  const u=vehicleUpgrades(prog,vehicle.id),tot=u.motor+u.brake+u.tyre+u.aero;
  const sb=$('shopBadge');
  if(sb)sb.textContent='Lv.'+tot+'/12 · '+prog.cr+' CR';
 }
 function openShop(tab='upgrades'){
  if(isDuel()||state==='friends')return;
  if(!ready)return;
  if(!$('modal').hidden&&state!=='shop')return;
  if(state!=='shop')modeBeforeModal=state;
  state='shop';
  const lvInfo=levelFromXp(prog.xp),rk=rankForLevel(lvInfo.level);
  const u=vehicleUpgrades(prog,vehicle.id);
  const tabsHtml='<div class="shopTabs"><button class="shopTab'+(tab==='upgrades'?' on':'')+'" id="tabUp">🔧 性能改装 · '+vehicle.name+'</button><button class="shopTab'+(tab==='contracts'?' on':'')+'" id="tabCt">📋 悬赏合约 ('+prog.contracts.length+')</button></div>';
  const headHtml='<div class="rewardBanner"><div class="rewardHead"><span>'+rk.badge+' '+rk.title+' · Lv.'+lvInfo.level+'</span><b>'+prog.cr+' CR</b></div><div class="xpTrack"><i style="width:'+Math.round(lvInfo.pct*100)+'%"></i></div><div class="micro" style="margin-top:4px">XP '+lvInfo.currentXp+' / '+lvInfo.nextXp+' · 已完成悬赏 '+prog.completedContracts+' 项</div></div>';
  let bodyHtml='';
  if(tab==='upgrades'){
    bodyHtml=UPGRADE_PARTS.map(part=>{
      const lv=u[part.id],maxed=lv>=MAX_UPGRADE_LEVEL,cost=maxed?0:part.costs[lv];
      const pips=[0,1,2].map(i=>'<i class="'+(i<lv?'on':'')+'"></i>').join('');
      const btnLabel=maxed?'已满级':cost+' CR 升级';
      return '<div class="shopCard"><span class="sIcon">'+part.icon+'</span><div class="sInfo"><b>'+part.name+' · Lv.'+lv+'/'+MAX_UPGRADE_LEVEL+'</b><small>'+part.desc+'</small><div class="lvPips">'+pips+'</div></div><button class="buyBtn" data-buy="'+part.id+'"'+(maxed||prog.cr<cost?' disabled':'')+'>'+btnLabel+'</button></div>';
    }).join('');
  }else{
    bodyHtml=prog.contracts.map(cid=>{
      const c=CONTRACT_POOL.find(x=>x.id===cid);if(!c)return '';
      return '<div class="shopCard"><span class="sIcon">📋</span><div class="sInfo"><b>'+c.title+'</b><small>'+c.desc+'</small></div><b class="mono" style="color:#ffd878;font-size:12px">+'+c.rewardCr+' CR</b></div>';
    }).join('')+'<p style="margin:6px 0 0;font-size:11.5px;color:#99b3bb">任意正式赛事达标即自动结算奖金并刷新新合约。</p>';
  }
  dialog('性能改装工坊与悬赏',tabsHtml+headHtml+bodyHtml,[['返回车库',()=>{state=modeBeforeModal==='shop'?'garage':modeBeforeModal;closeDialog();if(state==='garage'){paintVehicleInfo();updateGarage();}}]]);
  $('tabUp').onclick=()=>openShop('upgrades');
  $('tabCt').onclick=()=>openShop('contracts');
  for(const btn of $('dialogBody').querySelectorAll('[data-buy]')){
    btn.onclick=()=>{
      const res=buyUpgrade(prog,vehicle.id,btn.dataset.buy);
      if(!res.ok)return;
      prog=res.prog;saveProg();playSkillChime();haptic(25);
      paintProgressionUI();updateRadar();openShop('upgrades');
    };
  }
 }
 bind('driverPill',()=>openShop('upgrades'));
 bind('openShopBtn',()=>openShop('upgrades'));

 function paintDriveMode(){
  const m=getDriveMode(driveMode),chip=$('modeChip');
  if(!chip)return;
  chip.textContent=m.name;
  chip.style.color=m.color;
  chip.style.borderColor=m.color;
 }
 function cycleDriveMode(){
  const idx=(DRIVE_MODE_ORDER.indexOf(driveMode)+1)%DRIVE_MODE_ORDER.length;
  driveMode=DRIVE_MODE_ORDER[idx];
  try{if(!isDuel()&&!activeChallenge)localStorage.setItem('nordrun.driveMode',driveMode);}catch{}
  paintDriveMode();
  const m=getDriveMode(driveMode);
  announce('电控模式 · '+m.name+' ('+m.label+')',1.4);beep(true);
 }
 bind('modeChip',cycleDriveMode);

 function paintLineToggle(){
  const b=$('lineBtn');if(!b)return;
  b.textContent=(touchDevice?'':'I ')+'走线 · '+(showLine?'开':'关');
  b.classList.toggle('active',showLine);
  b.setAttribute('aria-pressed',String(showLine));
 }
 function toggleLine(){
  showLine=!showLine;
  try{localStorage.setItem('nordrun.line',showLine?'on':'off');}catch{}
  paintLineToggle();
  announce('动态走线 · '+(showLine?'开':'关'),1.0);
 }
 bind('lineBtn',toggleLine);

 function awardSkill(label,pts){
  if(inTestDrive()||state!=='race')return;
  skillScore+=pts;
  $('skillLabel').textContent=label;
  $('skillPts').textContent='+'+pts;
  $('skillFeed').hidden=false;
  skillFeedTimer=1.85;
  playSkillChime();
 }

// Store physics and competition state together, after the gate and scoring
// logic has finished for this tick. Keep render objects and input devices live.
const carSnapshot = ({racecraft,brakeTime,s,lane,v,h,slip,gear,reverseHold,steer,yawRate,roll,pitch,contact,finish}) =>
 ({racecraft:racecraft?{...racecraft}:null,brakeTime,s,lane,v,h,slip,gear,reverseHold,steer,yawRate,roll,pitch,contact,finish});

function captureRace(){
 const {rewindBuf,rewindAcc,rewindsLeft,...thermal}=simState;
 return {
   elapsed,wing,wingOpen,wasOff,lastRank,player:carSnapshot(player),
   field:rivals.map(car=>({car,pose:carSnapshot(car)})),
   thermal:{...thermal,tyres:thermal.tyres.slice()},boost:{...boost},
   drift:{...driftState},stats:{...driveStats},runTopSpeed,
   skillScore,runNearMisses,runApexHits,apexCooldown,lastSpeedTier,near:[...nearMissSet],
   gateIndex,deadline,splits:splits.slice(),radar:radarSpeeds.slice(),
   line:racingLine&&{hits:racingLine.hits,misses:racingLine.misses},
   crossings:rounds.map(r=>new Map(r.passed)),
   // The trace replaces its arrays on compaction. Hold the old pair so a
   // rewind across that boundary still has the correct sample interval.
   trace:{...raceTrace},points:raceTrace.speeds.length,ghostLength:ghostRec?.s.length
 };
}

function triggerRewind(){
 if(isDuel())return;
 if(state!=='race'||onRunway())return;
 const snap=popRewindSnapshot(simState);
 if(!snap){announce(simState.rewindsLeft<=0?'本场回溯次数已用完':'起步阶段暂不可回溯',1.1);return;}
 const jump=elapsed-snap.elapsed;
 runRewindsUsed++;
 ({elapsed,wing,wingOpen,wasOff,lastRank,gateIndex,deadline,runTopSpeed,skillScore,
   runNearMisses,runApexHits,apexCooldown,lastSpeedTier}=snap);
 Object.assign(player,snap.player);
 rivals.length=0;
 for(const {car,pose} of snap.field){
   Object.assign(car,pose,{racecraft:pose.racecraft?{...pose.racecraft}:null});
   rivals.push(car);
 }
 for(const car of [player,...rivals])remember(car);
 Object.assign(simState,snap.thermal,{tyres:snap.thermal.tyres.slice()});
 boost={...snap.boost};driftState={...snap.drift};driveStats={...snap.stats};
 nearMissSet.clear();for(const name of snap.near)nearMissSet.add(name);
 splits=snap.splits.slice();radarSpeeds=snap.radar.slice();
 if(racingLine)Object.assign(racingLine,snap.line);
 rounds.forEach((round,i)=>round.passed=new Map(snap.crossings[i]));
 raceTrace={...snap.trace};
 raceTrace.speeds.length=raceTrace.flags.length=snap.points;
 if(ghostRec)ghostRec.s.length=ghostRec.lane.length=ghostRec.h.length=snap.ghostLength;
 inputs.boost=elapsed<boost.end&&player.gear===1;
 inputs.draft=hasRivals()?draftFactor(player,rivals):0;
 skillFeedTimer=0;$('skillFeed').hidden=true;
 simAcc=0;camFresh=true;rafTime=0;fx?.reset();
 moveChallengeMarker();showWing();haptic(30);
 audio.quiet();audio.play('rewind',{rate:1.5,level:.37});
 announce('已回溯 '+jump.toFixed(1)+' 秒  ·  剩余 '+simState.rewindsLeft+' 次',1.35);
 updateHUD();audioUpdate();
}
 bind('rewindBtn',triggerRewind);

function showWing(){
 const active=vehicle.wing==='active';
 for(const id of ['garageWing','raceWing']){
   const b=$(id);b.disabled=!active;
   b.hidden=id==='raceWing'&&!active;
   b.textContent=active?((id==='raceWing'&&!touchDevice?'R ':'')+'尾翼 · '+(wingOpen?'展开':'收起')):vehicle.aero;
   if(active)b.setAttribute('aria-pressed',String(wingOpen));else b.removeAttribute('aria-pressed');
 }
 updateRadar();
}
function setCabinPreview(enabled){
 previewCabin=enabled;
 app.classList.toggle('cabinPreview',enabled);$('previewCabin').textContent=enabled?'返回外观':'看座舱';
 $('previewCabin').setAttribute('aria-pressed',String(enabled));drag=null;
}
bind('previewCabin',()=>{if(ready&&state==='garage')setCabinPreview(!previewCabin);});
bind('orbitToggle',()=>{
 autoOrbit=!autoOrbit;targetCam=null;
 $('orbitToggle').textContent='自动展示 · '+(autoOrbit?'开':'关');
 $('orbitToggle').setAttribute('aria-pressed',String(autoOrbit));
});
function changeWing(){if(vehicle.wing!=='active'||!ready||!['garage','race','countdown'].includes(state))return;wingOpen=!wingOpen;showWing();}

// Generate miniature inline SVG track silhouettes for each of the 9 track cards
function trackMiniSVG(r){
 let ptsList;
 if(r.knots){
   ptsList=r.knots.map(([x,z])=>({x,z}));
 }else{
   selectTrack('nord');
   ptsList=Array.from({length:56},(_,i)=>sample(r.length*i/56));
 }
 const minX=Math.min(...ptsList.map(p=>p.x)),maxX=Math.max(...ptsList.map(p=>p.x));
 const minZ=Math.min(...ptsList.map(p=>p.z)),maxZ=Math.max(...ptsList.map(p=>p.z));
 const w=26,h=22,pad=2.5;
 const sc=Math.min((w-pad*2)/Math.max(1,maxX-minX),(h-pad*2)/Math.max(1,maxZ-minZ));
 const d=ptsList.map((p,i)=>{
   const x=((p.x-(minX+maxX)/2)*sc+w/2).toFixed(1);
   const y=((p.z-(minZ+maxZ)/2)*sc+h/2).toFixed(1);
   return (i?'L':'M')+x+' '+y;
 }).join(' ')+' Z';
 return `<svg viewBox="0 0 ${w} ${h}" aria-hidden="true"><path d="${d}" fill="none" stroke="${r.accent||'#6be8e7'}" stroke-width="1.8" stroke-linejoin="round"/></svg>`;
}

function applyPaint(){
 const chosen=getPaint(paintMap[vehicle.id]||'stock',vehicle);
 $('paintName').textContent=chosen.name;
 $('paintSwatch').style.backgroundColor=chosen.hex;
 $('paintHint').textContent=chosen.id==='stock'?'原厂':'定制 · '+chosen.name;
 if(model)model.setPaint(chosen.hex);
 for(const dot of $('paintSwatches').children)dot.classList.toggle('on',dot.dataset.paint===(paintMap[vehicle.id]||'stock'));
}

function renderEventChips(){
 for(const [cat,items] of Object.entries(EVENT_CATS)){
   if(items.some(([id])=>id===eventType)){activeCat=cat;break;}
 }
 for(const tab of $('eventTabs').children){
   tab.classList.toggle('on',tab.dataset.cat===activeCat);
   tab.setAttribute('aria-pressed',String(tab.dataset.cat===activeCat));
 }
 const box=$('eventChips');box.innerHTML='';
 for(const [id,label] of EVENT_CATS[activeCat]){
   const b=document.createElement('button');
   b.type='button';b.className='eChip'+(id===eventType?' on':'');
   b.dataset.ev=id;b.textContent=label;b.setAttribute('aria-pressed',String(id===eventType));
   b.onclick=()=>selectEvent(id);
   box.append(b);
 }
}
function paintDifficulty(){
 for(const b of document.querySelectorAll('[data-diff]'))b.classList.toggle('on',b.dataset.diff===difficulty);
}

function selectGaragePanel(id){
 for(const tab of document.querySelectorAll('[data-panel]')){
   const active=tab.dataset.panel===id;
   tab.setAttribute('aria-pressed',String(active));
   $(tab.dataset.panel).hidden=!active;
 }
 $(id).scrollTop=0;
}
function buildShowroomControls(){
 if(!autoOrbit){$('orbitToggle').textContent='自动展示 · 关';$('orbitToggle').setAttribute('aria-pressed','false');}
 for(const tab of document.querySelectorAll('[data-panel]'))tab.onclick=()=>selectGaragePanel(tab.dataset.panel);
 bind('changeTrack',()=>selectGaragePanel('circuits'));
 const vStrip=$('vehicleStrip');vStrip.innerHTML='';
 for(const v of Object.values(VEHICLES)){
   const b=document.createElement('button');
   b.type='button';b.className='vChip';b.dataset.vid=v.id;
   b.innerHTML='<i style="background:'+v.color+';color:'+v.color+'"></i>'+titleParts[v.id].filter(Boolean).join(' ');
   b.onclick=()=>{if(state!=='garage')return;$('vehicle').value=v.id;$('vehicle').dispatchEvent(new Event('change'));};
   vStrip.append(b);
 }
 const pBar=$('paintSwatches');pBar.innerHTML='';
 for(const p of PAINTS){
   const b=document.createElement('button');
   b.type='button';b.className='pDot';b.dataset.paint=p.id;b.title=p.name;b.setAttribute('aria-label',p.name);
   if(p.hex)b.style.background=p.hex;
   b.onclick=()=>{
     paintMap[vehicle.id]=p.id;
     try{localStorage.setItem('nordrun.paints',JSON.stringify(paintMap));}catch{}
     applyPaint();
   };
   pBar.append(b);
 }
 const tBar=$('tuneStrip');tBar.innerHTML='';
 for(const t of Object.values(TUNES)){
   const b=document.createElement('button');
   b.type='button';b.className='tChip';b.dataset.tune=t.id;b.textContent=t.label;b.title=t.desc;
   b.onclick=()=>{
     tuneId=t.id;try{localStorage.setItem('nordrun.tune',tuneId);}catch{}
     paintTune();
   };
   tBar.append(b);
 }
 const grid=$('trackGrid');grid.innerHTML='';
 for(const r of Object.values(ROUTES)){
   const b=document.createElement('button');
   b.type='button';b.className='tCard';b.dataset.rid=r.id;b.style.setProperty('--c',r.accent||'#6be8e7');
   b.innerHTML='<div><b>'+r.name+'</b><small>'+(r.tag||'')+' · '+(r.length/1000).toFixed(1)+'k</small></div>'+trackMiniSVG(r);
   b.onclick=()=>{
     if(isCupEvent()||onRunway())selectEvent('race');
     routeInfo=r;selectGaragePanel('raceSetup');$('route').value=r.id;updateGarage();saveRaceSetup();
   };
   grid.append(b);
 }
 for(const tab of $('eventTabs').children){
   tab.onclick=()=>{
     activeCat=tab.dataset.cat;
     const list=EVENT_CATS[activeCat];
     if(!list.some(([id])=>id===eventType))selectEvent(list[0][0]);
     else renderEventChips();
   };
 }
 for(const d of document.querySelectorAll('[data-diff]')){
   d.onclick=()=>{
     $('difficulty').value=d.dataset.diff;
     $('difficulty').dispatchEvent(new Event('change'));
   };
 }
 for(const w of document.querySelectorAll('[data-weather]')){
   w.onclick=()=>{
     weatherId=w.dataset.weather;
     try{localStorage.setItem('nordrun.weather',weatherId);}catch{}
     paintWeather();
   };
 }
 for(const c of document.querySelectorAll('[data-cam]')){
   c.onclick=()=>{
     if(state!=='garage')return;
     setCabinPreview(false);
     const preset=CAM_PRESETS[c.dataset.cam];
     if(!preset)return;
     autoOrbit=false;$('orbitToggle').textContent='自动展示 · 关';$('orbitToggle').setAttribute('aria-pressed','false');
     targetCam={...preset};orbitVel=0;
     for(const x of document.querySelectorAll('[data-cam]'))x.classList.toggle('on',x===c);
   };
 }
 for(const m of document.querySelectorAll('[data-mood]')){
   m.onclick=()=>{
     stage?.showroom.setMood(m.dataset.mood);
     stage?.showroom.setAccent(routeInfo.accent||'#6be8e7');
     for(const x of document.querySelectorAll('[data-mood]'))x.classList.toggle('on',x===m);
   };
 }
}
function paintTune(){
 const t=getTune(tuneId);
 $('tuneDesc').textContent=t.desc;
 for(const b of $('tuneStrip').children)b.classList.toggle('on',b.dataset.tune===t.id);
 updateRadar();
}
function paintWeather(){
 const w=getWeather(weatherId);
 $('weatherHud').textContent=onRunway()?'☀ 晴朗':w.icon+' '+w.label;
 for(const b of document.querySelectorAll('[data-weather]'))b.classList.toggle('on',b.dataset.weather===w.id);
 updateRadar();
}
function paintCareerBtn(){
 $('careerBtn').textContent='🏆 成就 '+profile.unlocked.length+'/'+ACHIEVEMENTS.length;
}
function openCareer(){
 if(isDuel()||state==='friends')return;
 if(!$('modal').hidden||!ready)return;
 modeBeforeModal=state;state='help';
 const statsHtml='<div class="rows">'+
   resultRow('累计里程',profile.distanceKm.toFixed(1)+' km')+
   resultRow('完赛 / 胜场',profile.races+' / '+profile.wins)+
   resultRow('最高车速',profile.topSpeed?profile.topSpeed+' km/h':'—')+
   resultRow('最佳单次漂移',profile.bestDrift?profile.bestDrift+' 分':'—')+
   resultRow('已征服赛道',profile.tracks.length+' / '+Object.keys(ROUTES).length)+
   resultRow('最长每日连胜',profile.maxStreak+' 天')+
   '</div>';
 const gridHtml='<div class="achGrid">'+ACHIEVEMENTS.map(a=>{
   const ok=profile.unlocked.includes(a.id);
   return '<div class="achCard'+(ok?' unlocked':'')+'"><span class="ic">'+a.icon+'</span><div><b>'+a.title+'</b><small>'+a.desc+'</small></div></div>';
 }).join('')+'</div>';
 dialog('车手档案与成就 ('+profile.unlocked.length+'/'+ACHIEVEMENTS.length+')',statsHtml+gridHtml,[['返回',overlayResume]]);
}
bind('careerBtn',openCareer);

// Optical 3D Photo Mode Studio + High-DPI Poster Exporter
function applyPhotoFilter(){
 gameCanvas.style.filter=state==='photo'?(PHOTO_FILTERS[photoFilter]||''):'';
}
function openPhoto(){
 if(isDuel()||state==='friends')return;
 if(!ready||state==='photo')return;
 if(!$('modal').hidden)closeDialog();
 modeBeforePhoto=state==='paused'||state==='help'?modeBeforeModal:state;
 if(!['garage','race','countdown'].includes(modeBeforePhoto))modeBeforePhoto='garage';
 state='photo';resetKeys();audioUpdate();
 const inGar=modeBeforePhoto==='garage';
 if(inGar){
   setCabinPreview(false);
   photoYaw=garageAngle;photoPitch=garagePitch;photoDist=7.2*garageZoom;
 }else{
   const baseYaw=Math.atan2(carRoot.quaternion.y,carRoot.quaternion.w)*2||0;
   photoYaw=baseYaw+.55;photoPitch=.18;photoDist=6.8;
 }
 photoFov=44;photoRoll=0;
 $('photoFov').value='44';$('photoRoll').value='0';
 app.classList.add('photoMode');$('photoOverlay').hidden=false;
 applyPhotoFilter();
}
function closePhoto(){
 if(state!=='photo')return;
 state=modeBeforePhoto;
 app.classList.remove('photoMode');$('photoOverlay').hidden=true;
 eye.up.set(0,1,0);gameCanvas.style.filter='';
 camFresh=true;rafTime=0;audioUpdate();
}
bind('garagePhoto',openPhoto);
bind('racePhoto',openPhoto);
bind('photoExit',closePhoto);
$('photoFov').oninput=e=>{photoFov=Number(e.target.value);};
$('photoRoll').oninput=e=>{photoRoll=Number(e.target.value);};
for(const b of $('filterStrip').children){
 b.onclick=()=>{
   photoFilter=b.dataset.filter;
   for(const x of $('filterStrip').children)x.classList.toggle('on',x===b);
   applyPhotoFilter();
 };
}
bind('photoGridBtn',()=>{
 photoGridOn=!photoGridOn;
 $('photoGrid').hidden=!photoGridOn;
 $('photoGridBtn').classList.toggle('active',photoGridOn);
});
bind('snapBtn',()=>{
 if(state!=='photo'||!renderer)return;
 renderFrame(0,1);
 const w=gameCanvas.width,h=gameCanvas.height;
 const out=document.createElement('canvas');out.width=w;out.height=h;
 const c=out.getContext('2d');
 if(PHOTO_FILTERS[photoFilter])c.filter=PHOTO_FILTERS[photoFilter];
 c.drawImage(gameCanvas,0,0,w,h);
 c.filter='none';
 // Telemetry Poster Watermark Strip
 const barH=Math.max(44,Math.round(h*.068));
 const grad=c.createLinearGradient(0,h-barH*1.6,0,h);
 grad.addColorStop(0,'rgba(5,12,18,0)');grad.addColorStop(1,'rgba(5,12,18,.86)');
 c.fillStyle=grad;c.fillRect(0,h-barH*1.6,w,barH*1.6);
 const padX=Math.round(w*.03),cy=h-Math.round(barH*.36);
 c.fillStyle=routeInfo.accent||'#6be8e7';
 c.fillRect(padX,cy-Math.round(barH*.42),4,Math.round(barH*.52));
 c.fillStyle='#f2f9fb';
 c.font='800 '+Math.round(barH*.36)+'px "Segoe UI","Microsoft YaHei",sans-serif';
 const carLabel='XIAOMI '+titleParts[vehicle.id].filter(Boolean).join(' ');
 c.fillText(carLabel,padX+14,cy);
 c.fillStyle='#9ebbc4';
 c.font='600 '+Math.round(barH*.24)+'px Consolas,"Microsoft YaHei",monospace';
 const meta=(modeBeforePhoto==='garage'?'PERFORMANCE SHOWROOM':routeInfo.name+' · '+Math.round(Math.abs(player.v)*3.6)+' KM/H · '+getWeather(weatherId).label);
 c.textAlign='right';
 c.fillText(meta+'  |  NORDRUN 3.5.6',w-padX,cy);
 // Shutter flash + download
 const flash=document.createElement('div');flash.className='shutterFlash';app.append(flash);
 setTimeout(()=>flash.remove(),450);
 beep(true);haptic(25);
 try{
   const a=document.createElement('a');
   a.download='nordrun-'+vehicle.id+'-'+Date.now()+'.png';
   a.href=out.toDataURL('image/png');a.click();
 }catch{}
});

function paintVehicleInfo(){
 const [name,trim]=titleParts[vehicle.id];
 $('vehicle').value=vehicle.id;
 $('modelName').textContent=name;$('modelTrim').textContent=trim;
 $('driveBadge').textContent=vehicle.id==='su7'?'RWD':vehicle.id==='ultra'?'3-MOTOR AWD':vehicle.concept?'CONCEPT':'AWD';
 $('paintEnglish').textContent=vehicle.concept?'概念展车':vehicle.year+' 款';
 $('vehiclePower').textContent=vehicle.powerKw??'概念车';
 $('vehiclePower').parentElement.querySelector('small').hidden=vehicle.concept===true;
 $('motorLabel').textContent=vehicle.concept?'主动尾流控制':vehicle.drive;
 $('vehicleAccel').textContent=vehicle.zeroTo100.toFixed(2);$('vehicleTopSpeed').textContent=vehicle.topSpeed;
 $('accelLabel').textContent=vehicle.concept?'零百 · 设定':'零百加速';
 $('speedLabel').textContent=vehicle.concept?'极速 · 设定':'最高车速';
 $('barPower').style.width=(vehicle.powerKw?clamp(vehicle.powerKw/1150*100,18,100):98)+'%';
 $('barAccel').style.width=clamp((6.5-vehicle.zeroTo100)/4.8*100,18,100)+'%';
 $('barSpeed').style.width=clamp(vehicle.topSpeed/365*100,20,100)+'%';
 for(const b of $('vehicleStrip').children)b.classList.toggle('on',b.dataset.vid===vehicle.id);
 applyPaint();
 paintProgressionUI();
 showWing();
}
$('vehicle').onchange=e=>{
 if(state!=='garage'||!Object.hasOwn(VEHICLES,e.target.value))return;
 vehicle=getVehicle(e.target.value);player.vehicleId=vehicle.id;
 wing=0;wingOpen=false;demoControls?.setVehicle(vehicle.id);if(model){model.setVehicle(vehicle.id);model.updateWing(0);}
 camFresh=true;paintVehicleInfo();updateGarage();try{localStorage.setItem('nordrun.vehicle',vehicle.id);}catch{}
};
bind('garageWing',changeWing);bind('raceWing',changeWing);
bind('camera',()=>{viewMode=(viewMode+1)%4;camFresh=true;announce(['追尾视角','远追视角','引擎盖视角','驾驶席视角'][viewMode],1.2);});

function loadSeason(){try{return parseChampionship(localStorage.getItem(cupStorageKey()));}catch{return null;}}
function activeSeason(){const s=loadSeason();return s&&!isComplete(s)&&s.vehicleId===vehicle.id&&s.difficulty===difficulty&&(s.cup||'classic')===cupType()?s:null;}
function saveSeason(s){try{localStorage.setItem(cupStorageKey(),JSON.stringify(s));}catch{}}
function loadStreak(){
 try{const d=JSON.parse(localStorage.getItem('nordrun.daily'));return d&&typeof d.last==='string'&&Number.isInteger(d.count)?d:null;}catch{return null;}
}
function isTodayDaily(){
 const d=dailyChallenge(localDateKey());
 return eventType===d.eventType&&routeInfo.id===d.route&&vehicle.id===d.vehicleId&&difficulty===d.difficulty&&mode===d.mode&&weatherId===d.weather;
}
function paintDaily(){
 const d=dailyChallenge(localDateKey()),streak=loadStreak(),done=streak?.last===d.date;
 const btn=$('dailyBtn');
 btn.textContent=(done?'每日挑战 ✓':'每日挑战')+(streak&&streak.count>=2?' · '+streak.count+'天':'');
 btn.classList.toggle('active',done);
 const eventOption=[...$('event').options].find(o=>o.value===d.eventType);
 btn.title='今日：'+ROUTES[d.route].name+' · '+(eventOption?eventOption.textContent:d.eventType)+' · '+getVehicle(d.vehicleId).name+' · '+paceSettings[d.difficulty].label+' · '+getWeather(d.weather).label;
}
function startDaily(){
 if(!ready||state!=='garage')return;
 const d=dailyChallenge(localDateKey());
 eventType=d.eventType;$('event').value=eventType;
 routeInfo=ROUTES[d.route];mode=d.mode;weatherId=d.weather;
 try{localStorage.setItem('nordrun.weather',weatherId);}catch{}
 paintWeather();
 $('vehicle').value=d.vehicleId;$('vehicle').dispatchEvent(new Event('change'));
 difficulty=d.difficulty;$('difficulty').value=difficulty;paintDifficulty();
 try{localStorage.setItem('nordrun.difficulty',difficulty);}catch{}
 selectEvent(d.eventType);
 startRace();
}
bind('dailyBtn',startDaily);

function updateGarage(){
 if(!ready)return;
 const isChamp=isCupEvent(),activeChamp=isChamp?activeSeason():null;
 const cupRounds=isChamp?getCupRounds({cup:cupType()}):null;
 if(isChamp){
   routeInfo=ROUTES[cupRounds[activeChamp?activeChamp.round:0]];
   mode='sprint';
 }
 $('route').disabled=isChamp;
 const pb=best();
 $('personalMark').hidden=isChamp||inTestDrive();
 $('personalMark').textContent=pb?'个人最佳  '+(eventType==='drift'?Math.round(pb)+' 分':
   eventType==='speedtrap'?pb.toFixed(1)+' km/h':timeString(pb)):'个人最佳  —';
 $('routeTip').textContent=isChamp||onRunway()?'选择赛道将切换到六车竞速':'选择赛道  /  全圈里程';
 $('changeTrack').disabled=isChamp;
 $('changeTrack').title=isChamp?'杯赛自动安排赛道':'更换赛道';
 const accent=routeInfo.accent||'#6be8e7';
 document.documentElement.style.setProperty('--accent',accent);
 stage?.showroom.setAccent(accent);
 if(mapRoute!==routeInfo.id){
   selectTrack(routeInfo.id);mapRoute=routeInfo.id;roadMap=createMap(routeInfo);
   roadMap.draw($('routeTrace').getContext('2d'),6,accent);
   $('routeTrace').title=routeInfo.name+'路线图，橙色为隧道路段';
   for(const [i,option] of [...$('sector').options].entries()){
     const segment=routeInfo.practice[i];
     option.textContent=segment.name+' · '+((segment.end-segment.start)/1000).toFixed(2)+' km';
   }
   for(const b of buttons)b.querySelector('span').textContent=
     (b.dataset.mode==='full'?routeInfo.length:routeInfo.sprint)/1000+' KM';
 }
 $('route').value=routeInfo.id;$('routeField').hidden=onRunway();
 $('routeTitle').querySelector('span').textContent=routeInfo.name;
 $('routeBadge').hidden=!profile.tracks.includes(routeInfo.id);
 const stars='★'.repeat(routeInfo.stars||3)+'☆'.repeat(5-(routeInfo.stars||3));
 $('routeMeta').textContent=(routeInfo.region||'')+' · '+(routeInfo.length/1000).toFixed(1)+' km · '+stars;
 for(const card of $('trackGrid').children){
   card.classList.toggle('on',card.dataset.rid===routeInfo.id);
   card.setAttribute('aria-pressed',String(card.dataset.rid===routeInfo.id&&!onRunway()));
 }
 renderEventChips();
 paintDifficulty();
 buttons.forEach(b=>{const active=mode===b.dataset.mode;b.classList.toggle('on',active);b.setAttribute('aria-pressed',String(active));});
 $('difficultyField').hidden=!['race','elimination','checkpoint','speedtrap','pursuit','racingline','championship','grandtour','drift'].includes(eventType);
 const testDrive=onRunway()||eventType==='freedrive';
 $('weatherField').hidden=onRunway();
 $('testVenue').hidden=!testDrive;$('quickAirfield').hidden=testDrive;
 for(const button of document.querySelectorAll('[data-test-venue]')){const active=button.dataset.testVenue===eventType;button.classList.toggle('on',active);button.setAttribute('aria-pressed',String(active));}
 $('venueName').textContent=onRunway()?'East Apron · 测试跑道':routeInfo.name;
 const brief=onRunway()?'测零百、跑 400 米，再停在 600 米黄框内。':freeDrive()?'沿'+routeInfo.name+'自由驾驶，暂停可查看本次试驾报告。':challengeBriefs[eventType];
 $('challengeBrief').hidden=!brief;$('challengeBrief').textContent=brief||'';
 if(eventType==='speedtrap'){
   $('challengeBrief').textContent='三道测速门取平均，本次达标线 '+speedTrapTarget(raceLength(),difficulty,vehicle.id)+' km/h。';
 }else if(eventType==='checkpoint'){
   const plan=checkpointPlan(raceLength(),difficulty,vehicle.id);
   $('challengeBrief').textContent='起步有 '+plan.allowance.toFixed(1)+' 秒，每过一门补时。剩余时间可以带入下一段。';
 }else if(isChamp){
   $('challengeBrief').hidden=false;
   const totalR=cupRounds.length;
   if(activeChamp){
     const board=standings(activeChamp),pos=board.findIndex(e=>e.name===PLAYER)+1,pts=activeChamp.table[PLAYER]??0;
     $('challengeBrief').textContent='第 '+(activeChamp.round+1)+'/'+totalR+' 站 · '+routeInfo.name+'　当前积分 '+pts+'（第 '+pos+' 名）';
   }else{
     $('challengeBrief').textContent=totalR===9
       ?'九城大满贯积分赛：征战全部 9 条赛道（含秋名云海、碧海樱岬、霓虹都会、熔岩秘境）。'
       :'五站经典巡回赛：北环→独库→海底→丹霞→夜港。更换车型或难度将开启新赛季。';
   }
 }else if(eventType==='time'){
   const [g,s,b]=medalTargets(raceLength(),vehicle.id);
   $('challengeBrief').hidden=false;
   $('challengeBrief').textContent='金 '+timeString(g.time)+' / 银 '+timeString(s.time)+' / 铜 '+timeString(b.time)+'，按车型与赛程计算。幽灵车会重现你的最佳圈。';
 }
 $('courses').hidden=eventType==='practice'||testDrive||isChamp;$('sectorField').hidden=eventType!=='practice';
 $('eventNote').textContent={race:'六车竞速 / 同级对抗',pursuit:'双车追击 / 抢先冲线',racingline:'走线训练 / 入弯、弯心、出弯',championship:'五站巡回 / 积分争冠',grandtour:'九城大满贯 / 全图积分赛',drift:'漂移大师 / 连续侧滑刷分',time:'单人计时 / 三段计时点',practice:'指定路段 / 单人练习',checkpoint:'限时闯关',elimination:'六车发车 / 两车决胜',speedtrap:'测速挑战',airfield:'机场 / 直线加速与精确停车',freedrive:'公路 / 自由试驾'}[eventType];
 if(ready)$('startLabel').textContent=isChamp?'第 '+((activeChamp?activeChamp.round:0)+1)+' 站 · 发车':{race:'开始比赛',pursuit:'开始追击',racingline:'挑战走线',championship:'锦标赛发车',grandtour:'大满贯发车',drift:'开始漂移挑战',time:'开始计时',practice:'练习这段弯道',checkpoint:'开始闯关',elimination:'开始淘汰赛',speedtrap:'开始测速',airfield:'开始测试',freedrive:'开始试驾'}[eventType];
}

function saveRaceSetup(){
 try{localStorage.setItem('nordrun.raceSetup',JSON.stringify({eventType,mode,sector,route:routeInfo.id}));}catch{}
}
for(const route of Object.values(ROUTES))$('route').add(new Option(route.name,route.id));
buildShowroomControls();
selectTrack(routeInfo.id);
paintVehicleInfo();
paintTune();
paintWeather();
paintCareerBtn();
try{
 const saved=JSON.parse(localStorage.getItem('nordrun.raceSetup'));
 if(saved){
   if([...$('event').options].some(option=>option.value===saved.eventType))eventType=saved.eventType;
   if(['sprint','full'].includes(saved.mode))mode=saved.mode;
   if(sectorKeys.includes(saved.sector))sector=saved.sector;
   if(Object.hasOwn(ROUTES,saved.route))routeInfo=ROUTES[saved.route];
   $('event').value=eventType;$('sector').value=sector;
 }
}catch{}
const linkedRoute=new URLSearchParams(location.search);
if(Object.hasOwn(ROUTES,linkedRoute.get('route'))){
 routeInfo=ROUTES[linkedRoute.get('route')];
 if(linkedRoute.get('event')==='practice'){eventType='practice';sector=sectorKeys[0];}
 else if(onRunway()||isCupEvent())eventType='race';
 $('route').value=routeInfo.id;$('event').value=eventType;$('sector').value=sector;
}
$('route').onchange=e=>{routeInfo=ROUTES[e.target.value];updateGarage();saveRaceSetup();};
buttons.forEach(b=>b.onclick=()=>{mode=b.dataset.mode;saveRaceSetup();updateGarage();});
function selectEvent(value){eventType=value;$('event').value=value;saveRaceSetup();updateGarage();}
$('event').onchange=e=>selectEvent(e.target.value);
bind('quickAirfield',()=>{selectGaragePanel('raceSetup');selectEvent('airfield');});
for(const b of document.querySelectorAll('[data-test-venue]'))b.onclick=()=>selectEvent(b.dataset.testVenue);
$('sector').onchange=e=>{sector=e.target.value;saveRaceSetup();updateGarage();};
try{const saved=localStorage.getItem('nordrun.difficulty');if(Object.hasOwn(paceSettings,saved))difficulty=saved;}catch{}
$('difficulty').value=difficulty;paintDifficulty();
$('difficulty').onchange=e=>{difficulty=e.target.value;paintDifficulty();try{localStorage.setItem('nordrun.difficulty',difficulty);}catch{}updateGarage();};
renderEventChips();

const garageStage={};
function fitStage(){
 const rect=$('garageInfo').getBoundingClientRect();
 if(rect.width&&rect.height)Object.assign(garageStage,{
   width:rect.width,height:rect.height,centerX:rect.left+rect.width*.5,centerY:rect.top+rect.height*.54
 });
}
new ResizeObserver(fitStage).observe($('garageInfo'));
let overlayDrawn=false;
// Keep the WebView at its real size so Android hit testing and the soft keyboard
// agree with the picture. Convert back to unscaled dp before adjusting the page.
if(window.NordrunNative&&window.visualViewport){
 const viewport=document.querySelector('meta[name=viewport]'),vp=window.visualViewport;
 const original=viewport.content;
 let lastScale=1;
 function fitWindow(){
   const w=Math.round(vp.width*vp.scale),h=Math.round(vp.height*vp.scale);
   if(!w||!h)return;
   const wide=w>h;
   const fit=Math.min(w/(wide?560:390),h/(wide?300:560));
   const scale=clamp(Math.floor(fit*1000)/1000,.25,1);
   if(scale===lastScale)return;
   lastScale=scale;
   viewport.content=scale===1?original:
     'width=device-width,initial-scale='+scale+',minimum-scale='+scale+',maximum-scale='+scale+',viewport-fit=cover';
 }
 window.addEventListener('resize',fitWindow);
 fitWindow();
}
function resize(){
 overlayDrawn=false;fitStage();
 if(!renderer)return;const w=app.clientWidth,h=app.clientHeight;
 if(!w||!h)return;
 renderer.setPixelRatio(displayRatio());renderer.setSize(w,h,false);
 eye.aspect=w/h;eye.updateProjectionMatrix();camFresh=true;
}
window.addEventListener('resize',resize);
function setMoreTools(open){
 $('secondaryTools').classList.toggle('expanded',open);
 $('moreTools').setAttribute('aria-expanded',String(open));
 $('moreTools').textContent=open?'收起':'更多';
}
bind('moreTools',()=>setMoreTools(!$('secondaryTools').classList.contains('expanded')));
$('secondaryTools').addEventListener('click',()=>setMoreTools(false));
function toggleShell(racing){
 setMoreTools(false);
 for(const id of ['shade','garageInfo','raceDock','garageFoot','camDock'])$(id).hidden=racing;
 $('hud').hidden=!racing;$('pauseBtn').hidden=!racing;app.classList.toggle('racing',racing);
}
function lockBackdrop(locked){
 for(const child of app.children)if(child!==$('modal')&&child.id!=='error')child.inert=locked;
}
function closeDialog(){ $('modal').hidden=true;lockBackdrop(false);overlayDrawn=false; }
function dialog(title,html,acts){
 $('dialogTitle').textContent=title;$('dialogBody').innerHTML=html;
 ['primary','secondary','tertiary'].forEach((id,i)=>{let b=$(id),a=acts[i];b.disabled=false;b.hidden=!a;if(a){b.textContent=a[0];b.onclick=a[1];}});
 lockBackdrop(true);$('modal').hidden=false;$('dialogBody').scrollTop=0;resetKeys();audio.quiet();$('primary').focus({preventScroll:true});
}
function overlayResume(){state=modeBeforeModal;closeDialog();rafTime=0;audioUpdate();}
function help(){
 if(isDuel())return;
 if(!$('modal').hidden||!ready)return;modeBeforeModal=state;state='help';
  dialog('驾驶操作','<div class="rows"><div>加速 / 刹车<b>W / S　或 ↑ / ↓</b></div><div>倒车<b>停稳后继续按住 S 或 ↓</b></div><div>左转 / 右转<b>A / D　或 ← / →</b></div><div>手刹 / 起漂<b>空格</b></div><div>电控模式 / 走线引导<b>T 切换 / I 开关</b></div><div>时空回溯（3 秒）<b>Backspace（每场 3 次）</b></div><div>后视 / 静音<b>按住 Q / M</b></div><div>尾翼 / 车灯 / 视角<b>R / L / C</b></div><div>光学摄影模式<b>F（展厅与赛中均可定格）</b></div><div>幽灵车<b>G 显示 / 隐藏</b></div><div>暂停 / 继续<b>Esc 或 P</b></div><div>手柄<b>RT 油门 · LT 刹车 · A 手刹 · X Boost · Y 视角 · RB 尾翼 · Start 暂停</b></div></div><p>倒计时踩油门进入绿区可触发完美弹射起步；暖胎后抓地更强，过热会衰减；刹车与滑行可充能 KERS 缩短 Boost 冷却；赚取 CR 可在车库改装升级爱车。</p><details><summary>车辆与赛道资料</summary><p>2024 Xiaomi SU7 Max 三维模型由 <a href="https://sketchfab.com/3d-models/2024-xiaomi-su7-max-db30dd1e254243b4ba002c6ce65df052" target="_blank" rel="noopener">Ddiaz Design</a> 制作，依 <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/" target="_blank" rel="noopener">CC BY-NC-SA 4.0</a> 使用。其余原创赛道、天气、漂移、光学摄影与遥测系统均为本游戏原创扩展。</p><p>纽北线路据 <a href="https://github.com/maciejb2k/nurburgring-nordschleife-geojson" target="_blank" rel="noopener">maciejb2k</a> 轨迹，环境素材来自 <a href="https://polyhaven.com/a/kloppenheim_03" target="_blank" rel="noopener">Poly Haven</a> 与 <a href="https://opengameart.org/content/high-res-tree-textures" target="_blank" rel="noopener">rubberduck</a>（CC0）。</p></details>',[['返回',overlayResume]]);
}
bind('help',()=>{
 help();
 if(touchDevice&&state==='help'){
   const rows=$('dialogBody').querySelector('.rows');
   rows.innerHTML='<div>转向<b>左手按住或横滑方向条</b></div><div>转向幅度<b>靠近中间微调，靠近两端打满</b></div><div>加速 / 刹车 / 手刹<b>右手按住踏板</b></div><div>倒车<b>停稳后继续按住刹车</b></div><div>摄影模式<b>点击 📷 摄影 自由运镜导出海报</b></div>';
 }
 if(state==='help')$('dialogBody').querySelector('.rows').insertAdjacentHTML('afterend',
   '<p>走线箭头由青色变橙色时准备减速，红色时刹车。侧边箭头表示后方有车靠近，变红时注意并排车辆。按住后视查看身后，松开恢复原视角。</p>');
 if(state==='help'&&supportsBoost(vehicle.id)){
   $('dialogBody').querySelector('.rows').insertAdjacentHTML('beforeend','<div>一键 Boost<b>'+(touchDevice?'轻点 BOOST':'按 B')+'，再按结束</b></div>');
   $('dialogBody').querySelector('.rows').insertAdjacentHTML('afterend','<p>出弯时开启 Boost 再踩油门加快提速；干净漂移结算可加速 Boost 冷却。</p>');
 }
});
function recoverCar(){
 const occupied=rivals.map(r=>footprint(sample,r));
 for(let back=0;back<=96;back+=8)for(const lane of [0,-2.8,2.8]){
   const s=player.s-back,box=footprint(sample,{s,lane,vehicleId:vehicle.id});
   if(occupied.some(r=>Math.hypot(r.x-box.x,r.z-box.z)<7))continue;
   Object.assign(player,{s,lane,h:0,v:0,gear:1,reverseHold:0,slip:0,steer:0,yawRate:0,pitch:0,roll:0,contact:0});
   resetTransient(driveStats);sampleTelemetry(driveStats,player,0,inputs);remember(player);simAcc=0;camFresh=true;overlayResume();announce('已回到赛道');return;
 }
}
function pause(){
 if(state==='friends'||isDuel()){
   if(!['race','countdown'].includes(state)||performance.now()<leaveUntil)leaveFriends();
   else leaveUntil=performance.now()+2500;
   return;
 }
 if(state==='photo'){closePhoto();return;}
 if(state==='paused'){overlayResume();return;}
 if(!['race','countdown'].includes(state))return;
 modeBeforeModal=state;state='paused';
 dialog(inTestDrive()?'试驾已暂停':'比赛已暂停','<p>'+(onRunway()?'机场性能测试':routeInfo.name+' · '+section(player.s)[1])+'　·　'+timeString(elapsed)+'</p><p><label>画质　<select id="qualityPause" class="quality"></select></label></p>'+(modeBeforeModal==='race'&&!onRunway()?'<button class="small" id="recover">移回赛道</button>':'')+'<button class="small" id="pausePhoto">📷 打开光学摄影模式</button>'+
   '<details class="mixDetails"><summary>声音设置</summary>'+mixPanel()+'</details>'+opponentList(),[['继续驾驶',overlayResume],['重新发车',startRace],inTestDrive()?['结束并查看报告',()=>resultDialog('试驾报告',[])]:['返回车库',garage]]);
 bindMixer();
 if($('recover'))$('recover').onclick=recoverCar;
 if($('pausePhoto'))$('pausePhoto').onclick=openPhoto;
 const select=$('qualityPause');select.innerHTML=$('qualityGarage').innerHTML;select.value=quality;select.onchange=changeQuality;
}
function changeQuality(event){
 quality=event.target.value;$('qualityGarage').value=quality;
 try{localStorage.setItem('nordrun.quality',quality);}catch{}
 if(renderer)applyGraphics();
}
$('qualityGarage').value=quality;$('qualityGarage').onchange=changeQuality;
function applyGraphics(){
 overlayDrawn=false;
 const profile=graphicsProfiles[quality];
 pixelScale=profile.maxScale;pressureTime=0;recoveryTime=0;
 renderer.setPixelRatio(displayRatio());
 const lod=touchDevice&&quality!=='high'?profile.detailDistance*.65:profile.detailDistance;
 for(const r of carPool)r.object.levels[1].distance=lod;
}
bind('pauseBtn',pause);

// Friend rooms are temporary. Neither player borrows the other's garage or records.
let room=null,soloSetup=null,duelTicks=0,leaveUntil=0;
let duelTimer,lastDuelFrame=0,playFX=null,trialLines=null,waitingAiTime=0;
const friendCars=new Map(),friendPoses=new Map();
const SLOT_ACCENTS=['#6ef8eb','#ffb36b','#d98bff','#7aff9e'];
const TEAM_FALLBACK=['#15b9d2','#ff8d32','#b97aff','#48e58c'];
const isDuel=()=>eventType==='duel';
function primaryFriendPose(){
 if(!room)return null;
 const first=room.remoteRacers()[0];
 return first?friendPoses.get(first.slot)||null:null;
}
function visibleOpponents(){
 if(!isDuel())return rivals;
 const list=[];
 if(room){
   for(const r of room.remoteRacers()){
     const pose=friendPoses.get(r.slot);
     if(pose&&r.finish===null)list.push({...pose,name:r.name,isFriend:true,grid:(r.slot+1)%5});
   }
 }
 for(const r of rivals)if(r.finish===null)list.push(r);
 return list;
}
function syncFriendCars(){
 if(!room||!worlds)return;
 const racers=room.remoteRacers();
 const active=new Set(racers.map(r=>r.slot));
 for(const [slot,car] of [...friendCars.entries()]){
   if(!active.has(slot)){car.dispose();friendCars.delete(slot);friendPoses.delete(slot);}
 }
 for(const r of racers){
   const accent=SLOT_ACCENTS[r.slot%SLOT_ACCENTS.length];
   let car=friendCars.get(r.slot);
   if(!car){
     car=createFriendCar(model,{label:r.name,accent});
     worlds.actors.add(car.object);
     friendCars.set(r.slot,car);
   }
   car.setVehicle(vehicle.id,r.paint||TEAM_FALLBACK[r.slot%TEAM_FALLBACK.length]);
   car.setLabel(r.name,accent);
   if(!friendPoses.has(r.slot))friendPoses.set(r.slot,room.sampleSlot(r.slot,elapsed));
 }
}
function clearActiveChallenge(){
 activeChallenge=null;
 if(challengeCar){challengeCar.dispose();challengeCar=null;}
 if(challengeSoloSetup){
   ({routeInfo,vehicle,weatherId,eventType,mode,sector,difficulty,tuneId,driveMode,wing,wingOpen,ghostOn}=challengeSoloSetup);
   challengeSoloSetup=null;mapRoute='';player.vehicleId=vehicle.id;
   $('event').value=eventType;$('sector').value=sector;$('difficulty').value=difficulty;
   demoControls?.setVehicle(vehicle.id);model?.setVehicle(vehicle.id);model?.updateWing(wing);
   paintVehicleInfo();paintWeather();paintTune();paintDriveMode();paintDifficulty();paintGhostToggle();
 }
 if(location.hash.startsWith('#challenge=')){
   try{history.replaceState(null,'',location.pathname+location.search);}catch{}
 }
}
function startChallengeRace(chal){
 if(!ready||!chal)return;
 challengeSoloSetup??={routeInfo,vehicle,weatherId,eventType,mode,sector,difficulty,tuneId,driveMode,wing,wingOpen,ghostOn};
 activeChallenge=chal;
 routeInfo=ROUTES[chal.route];
 vehicle=getVehicle(chal.vehicle);player.vehicleId=vehicle.id;
 weatherId=chal.weather;
 eventType=chal.eventType;
 mode=chal.mode;
 sector=chal.sector||'carousel';
 difficulty=chal.difficulty||'sport';
 tuneId=chal.tune||'balanced';
 mapRoute='';
 selectTrack(routeInfo.id);roadMap=createMap(routeInfo);
 demoControls.setVehicle(vehicle.id);model.setVehicle(vehicle.id);
 applyPaint();
 ghostOn=true;
 startRace();
}
function openChallengeInvite(chal){
 if(!ready||!chal||isDuel())return;
 if(state!=='garage'&&state!=='friends')garage();
 setCabinPreview(false);setMoreTools(false);state='friends';
 friends.challengePreview(chal,()=>startChallengeRace(chal),()=>{
   if(location.hash.startsWith('#challenge=')){
     try{history.replaceState(null,'',location.pathname+location.search);}catch{}
   }
   garage();
 });
}
const friends=friendScreens({
 dialog,exit:leaveFriends,connect:connectFriend,openChallenge:openChallengeInvite,
 getNick:()=>driverNick,setNick:setDriverNick,timeString
});
function openFriends(invitation='',tab=''){
 if(!ready||state!=='garage')return;
 setCabinPreview(false);setMoreTools(false);state='friends';
 friends.entry({route:routeInfo.id,vehicle:vehicle.id,weather:weatherId,mode},invitation,tab);
}
bind('friendsBtn',()=>openFriends());
function invited(){
 if(state!=='garage')return;
 if(location.hash.startsWith('#room=')){
   const code=parseRoom(location.hash);
   if(code)openFriends(code);
 }else if(location.hash.startsWith('#challenge=')){
   const chal=decodeChallenge(location.hash);
   if(chal)openChallengeInvite(chal);
 }
}
window.addEventListener('hashchange',invited);
let friendContactCount=0,lastFriendContact=null,lastFuseBeep=null;
function friendImpact(hit,bumperText=''){
 if(!room||state!=='race'||player.finish!=null)return;
 const {nx,nz,closing}=hit;
 if(![nx,nz,closing].every(Number.isFinite)||Math.abs(nx*nx+nz*nz-1)>.002||closing<0||closing>70)return;
 impactDriver(player,hit,!!bumperText);
 friendContactCount++;
 lastFriendContact={nx,nz,closing,t:elapsed,slot:hit.slot};
 const strength=clamp(closing/13+.16,0,1);
 const side=Math.abs(nx)>.65;
 const at=player.s+(side?-.9:Math.sign(nz)*vehicle.length*.49);
 const lane=player.lane+(side?Math.sign(nx)*vehicle.width*.5:0);
 const road=sample(at);
 fx?.burstSparks({x:road.x-road.tz*lane,y:road.y,z:road.z+road.tx*lane},Math.round(20+strength*20));
 simState.shake=Math.max(simState.shake,.25+strength*.5);
 audio.play('hit',{group:'drive',level:.32+strength*.45,rate:1.08-strength*.24,
   pan:nx*(lookingBack?-1:1)*.72,cooldown:.25});
 haptic(Math.round(17+strength*26));
 announce(bumperText||(side?'车身擦碰':nz>0?'追尾碰撞':'后车撞击'),.9);
}
function playFeedback(e){
 if(!room?.play||state!=='race')return;
 const mine=e.slot===(room.host?0:1);
 if(e.type==='gate'){
   if(!mine||e.full)return;
   playSkillChime();haptic(12);
   announce('获得 '+POWER[room.play.cars[e.slot].item]+' · '+(touchDevice?'点击使用':'按 E 使用'),1.2);
 }else if(e.type==='use'){
   if(mine||e.power==='pulse'){
     audio.play(e.power==='pulse'?'rewind':e.power==='shield'?'confirm':'boost',{group:'cues',level:.36,rate:1.15});
     haptic(18);
   }
   announce((mine?'已发动 ':'对方使用 ')+POWER[e.power],1.2);
 }else if(e.type==='arm'){
   lastFuseBeep=null;
   beep(!mine);haptic(mine?30:12);
   announce(mine?'炸弹上车 · 撞到对方即可传出':'对方携弹，保持距离',1.8);
 }else if(e.type==='burst'){
   playFX?.flash(elapsed,false,e.slot);
   if(mine){simState.shake=Math.max(simState.shake,.55);haptic(55);}
   audio.play('hit',{group:'drive',level:mine?.85:.38,rate:.72,cooldown:.25});
   announce(mine?'炸弹引爆 · 减速 2 秒':'对方引爆 · 趁机超越',1.45);
 }else if(e.type==='hit'){
   playFX?.flash(elapsed,false);
   const sign=room.host?1:-1;
   friendImpact({slot:room.remoteRacers()[0]?.slot,nx:sign*e.nx,nz:sign*e.nz,closing:e.closing},
     room.play.bomb?.owner!=null?(room.play.bomb.owner===(room.host?0:1)?'接到炸弹！':'炸弹已传出！'):
     !e.strength?'车身相撞':mine?'强撞命中':'受到撞击');
 }else{
   const blocked=!!e.blocked;
   playFX?.flash(elapsed,blocked);
   simState.shake=Math.max(simState.shake,blocked?.14:.29);
   haptic(blocked?16:38);
   audio.play(blocked?'confirm':'hit',{group:'drive',level:blocked?.32:.58,rate:1.2,cooldown:.25});
   announce(blocked?(mine?'护盾格挡':'对方成功格挡'):mine?'脉冲减速':'脉冲命中',1.25);
 }
 paintBoost();
}
function handleFriendEvent(ev){
 if(ev.type==='contact'){friendImpact(ev.hit);return;}
 if(ev.type==='play'){playFeedback(ev.event);return;}
 if(ev.type==='relay-connecting'){
   const node=$('connectProgress');
   if(node)node.textContent='正在通过中继加入…请让房主保持游戏在前台。';
   return;
 }
 if(!room)return;
 if(ev.type==='emote'){
   friends.showEmote(ev.from,ev.text,ev.name);
   if(ev.from==='them'){
     beep(true);haptic(14);
     if(state==='race'||state==='countdown')announce((ev.name||'好友')+'：'+ev.text,1.6);
   }else if(state==='race'||state==='countdown'){
     beep(false);
     announce('你：'+ev.text,1.3);
   }
 }else if(ev.type==='setup'){
   beep(true);haptic(12);
 }else if(ev.type==='peer-joined'){
   beep(true);
 }else if(ev.type==='peer-left'){
   syncFriendCars();
   if(state==='race'||state==='countdown')announce((ev.name||'有车手')+' 已离开房间',1.6);
 }else if(ev.type==='horn'&&state==='race'){
   const pose=friendPoses.get(ev.slot??0)||primaryFriendPose();
   const dz=pose?pose.s-player.s:0,dx=pose?pose.lane-player.lane:0;
   const dist=Math.hypot(dz,dx);
   const level=clamp(1-dist/160,.16,.78);
   const pan=clamp(dx/7,-1,1)*(lookingBack?-1:1);
   const rate=clamp(1+((pose?.v||0)-player.v)*.004,.86,1.16);
   audio.play('horn',{group:'traffic',level,rate,pan,cooldown:.55});
   haptic(16);
   const who=room.roster().find(r=>r.slot===ev.slot)?.name||'好友';
   if(alertLife<.4)announce('📯 '+who+' 向你鸣笛',1.2);
 }
}
function honkFriend(){
 if(!isDuel()||state!=='race'||!room)return;
 if(!room.horn())return;
 audio.play('horn',{group:'cues',level:.62,rate:1,pan:0,cooldown:.75});
 haptic(12);
}
bind('hornBtn',honkFriend);

async function connectFriend(host,code,setup,relayOnly=false){
 if(room||state!=='friends')return;
 dialog(host?'正在创建房间…':'正在连接好友…','<p id="connectProgress" role="status">正在建立连接，请保持游戏在前台。</p>',[['取消连接',leaveFriends]]);
 // PeerJS's built-in eu-0/us-0 TURN servers are offline (NXDOMAIN), which caused ICE stalls.
 // Use live domestic-first STUN servers for P2P, backed by automatic WSS relay fallback.
 const config={
   iceServers:[
     {urls:'stun:stun.chat.bilibili.com:3478'},
     {urls:'stun:stun.cloudflare.com:3478'},
     {urls:'stun:stun.voip.blackberry.com:3478'},
     {urls:'stun:stun.nextcloud.com:443'},
     {urls:'stun:stun.l.google.com:19302'}
   ],
   sdpSemantics:'unified-plan'
 };
 const forceRelay=relayOnly||new URLSearchParams(location.search).get('relay')==='1';
 const myPaint=getPaint(paintMap[vehicle.id]||'stock',vehicle).hex;
 const session=room=new FriendRoom({Peer:forceRelay?null:Peer,direct:forceRelay?null:directUpdates,config,host,code,setup,paint:myPaint,name:driverNick,prepare:prepareDuel,
   onEvent:ev=>{if(room===session)handleFriendEvent(ev);},
   change:()=>{if(room===session)showRoom();}});
 try{
   const {topic,codec}=await roomPrivacy(session.code);
   session.relayFactory=opts=>createMqttRelay({...opts,code:topic,codec});
 }catch{
   if(forceRelay)return session.fail('当前环境无法启用加密中继，请用最新版浏览器打开 HTTPS 网页。');
 }
 // The user can cancel and create a different room while keys are prepared.
 if(room===session&&!session.closed)session.open();
}
function showRoom(){
 if(room.phase!=='racing'||(room.localFinish!==null&&(!room.host||!rivals.length)))clearInterval(duelTimer);
 switch(room.phase){
   case 'waiting':friends.waiting(room);break;
   case 'lobby':
     friends.connected(room);
     if(!room.mine&&!room.theirs){beep(true);haptic(20);}
     break;
   case 'loading':
     state='staging';
     dialog('正在同步发车','<p>等待全员加载完赛道（'+room.playerCount()+' 位车手'+(room.aiCount()?' + '+room.aiCount()+' 辆 AI':'')+'）。请保持游戏在前台，联机比赛无法暂停。</p>',[['离开房间',leaveFriends]]);
     break;
   case 'racing':
     if(state==='staging'){
       closeDialog();state='countdown';rafTime=simAcc=duelTicks=leaveUntil=0;
       lastDuelFrame=performance.now();
       duelTimer=setInterval(()=>{
         if(document.hidden)return;
         if(state==='friendWait'){advanceWaitingPack();return;}
         if(performance.now()-lastDuelFrame<50)return;
         advanceDuel();
         if(performance.now()-lastDuelFrame>160){updateHUD();audioUpdate();lastDuelFrame=performance.now();}
       },50);
     }else if(room.localFinish!==null){
       if(state!=='friendWait')waitingAiTime=elapsed;
       state='friendWait';
       dialog('已冲线　'+timeString(room.localFinish),'<p>等待其他车手完赛，最多 30 秒。离开房间会退出本局。</p>',[['离开房间',leaveFriends]]);
     }else if(room.deadline){
       announce('头车已冲线 · 还有 '+Math.max(1,Math.ceil((room.deadline-performance.now())/1000))+' 秒',2.4);
     }
     break;
   case 'result':{
     const first=state!=='finished';
     state='finished';friends.connected(room,true);
     if(first)finishAudio(room.outcome()==='win',true);
     break;
   }
   case 'error':
     state=soloSetup?'finished':'friends';
     if(room.endedAfterResult)friends.connected(room,true);
     else dialog('好友赛已中断','<p>'+room.error+'</p>',[['重新匹配',()=>{
       const previous=room.host?'':room.code;leaveFriends();openFriends(previous);
     }],['返回车库',leaveFriends]]);
     break;
 }
}
function prepareDuel(setup){
 friendContactCount=0;lastFriendContact=null;lastFuseBeep=null;
 soloSetup??={routeInfo,vehicle,weatherId,eventType,mode,tuneId,wing,wingOpen,driveMode};
 eventType='duel';mode=setup.mode;tuneId='balanced';weatherId=setup.weather;driveMode='sport';
 routeInfo=ROUTES[setup.route];mapRoute='';selectTrack(routeInfo.id);roadMap=createMap(routeInfo);
 vehicle=getVehicle(setup.vehicle);player.vehicleId=vehicle.id;wing=0;wingOpen=false;
 demoControls.setVehicle(vehicle.id);model.setVehicle(vehicle.id);model.updateWing(0);
 const myColor=room.paint||getPaint(paintMap[vehicle.id]||'stock',vehicle).hex||TEAM_FALLBACK[room.slot%TEAM_FALLBACK.length];
 model.setPaint(myColor);
 friendPoses.clear();
 syncFriendCars();
 document.body.classList.add('duel');
 playFX?.dispose();playFX=room.play?duelEffects(worlds.actors):null;
 startRace();
 return new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())));
}
function leaveFriends(){
 clearInterval(duelTimer);
 const current=room;room=null;current?.close();
 for(const car of friendCars.values())car.dispose();
 friendCars.clear();friendPoses.clear();
 playFX?.dispose();playFX=null;trialLines=null;
 document.body.classList.remove('duel');
 if(soloSetup){
   ({routeInfo,vehicle,weatherId,eventType,mode,tuneId,wing,wingOpen,driveMode}=soloSetup);
   soloSetup=null;mapRoute='';player.vehicleId=vehicle.id;
   demoControls.setVehicle(vehicle.id);model.setVehicle(vehicle.id);model.updateWing(wing);
   paintVehicleInfo();paintWeather();paintTune();paintDriveMode();
 }
 garage();
}
function duelLiveRank(){
 const aheadHuman=room.remoteRacers().filter(r=>{
   const pose=friendPoses.get(r.slot);
   return r.finish!==null||(pose&&pose.s>player.s);
 }).length;
 const aheadAi=rivals.filter(r=>r.finish!==null||r.s>player.s).length;
 return 1+aheadHuman+aheadAi;
}
function duelHUD(){
 const net=room.network();
 $('clockLabel').textContent=net.label+' · '+(net.rtt??'—')+' ms';
 if(trialLines?.[gateIndex]){
   const gate=trialLines[gateIndex];
   const label=gate.halfWidth?(gate.lane>0?'靠右 →':gate.lane<0?'← 靠左':'正中'):room.trial.rule==='radar'?'测速门':gate.s===total?'终点':'分段线';
   $('distanceLabel').textContent=label+' / M';
   $('remain').textContent=Math.ceil(Math.max(0,gate.s-player.s));
 }
 if(room.deadline){
   $('metricLabel').textContent='完赛倒计时';
   $('position').textContent=Math.max(0,Math.ceil((room.deadline-performance.now())/1000))+' s';
   return;
 }
 if(room.trial){
   const trial=room.trial,rule=trial.rule,slots=room.activeSlots;
   const score=trialPoints(trial,room.slot,slots);
   const best=Math.max(...slots.filter(s=>s!==room.slot).map(s=>trialPoints(trial,s,slots)),0);
   const name=rule==='radar'?'测速':rule==='slalom'?'穿门':'夺段';
   $('metricLabel').textContent=name+' '+gateIndex+'/'+trial.count+' · 对手 '+best;
   $('position').textContent=score+' '+trialUnit(rule);
   if(score!==best)$('position').classList.add(score>best?'ahead':'behind');
   return;
 }
 if(room.setup?.rule==='drift'){
   const myPts=Math.round(driftState.total+driftState.current*driftState.mult);
   const others=room.remoteRacers();
   if(others.length>1){
     const place=1+others.filter(r=>(r.drift||0)>myPts).length;
     const topOther=Math.max(0,...others.map(r=>r.drift||0));
     $('metricLabel').textContent='漂移 P'+place+'/'+room.playerCount()+' · 最高 '+Math.max(myPts,topOther);
     $('position').textContent=String(myPts);
     $('position').classList.add(place===1?'ahead':'behind');
     return;
   }
   const diff=myPts-room.otherDrift;
   $('metricLabel').textContent='漂移 '+(diff>0?'领先':diff<0?'落后':'平局')+' / 好友 '+room.otherDrift;
   $('position').textContent=String(myPts);
   if(diff)$('position').classList.add(diff>0?'ahead':'behind');
   return;
 }
 if(room.isPartyMode()){
   const pos=duelLiveRank(),tot=room.playerCount()+rivals.length;
   $('metricLabel').textContent='派对排名 / POS';
   $('position').textContent=pos+'/'+tot;
   $('position').classList.add(pos===1?'ahead':pos>Math.ceil(tot/2)?'behind':'ahead');
   return;
 }
 const delta=raceGap(room.history,room.frames);
 const diff=Math.round(Math.abs(delta));
 if(delta===null){
   $('metricLabel').textContent='好友赛';
   $('position').textContent='同步中';
 }else{
   $('metricLabel').textContent=!diff?'好友赛':delta>0?'领先 / M':'落后 / M';
   $('position').textContent=diff?String(diff):'并排';
   if(diff)$('position').classList.add(delta>0?'ahead':'behind');
 }
}
function advanceWaitingPack(){
 // The host still owns the AI after its own finish. Its lap time and car
 // must stay frozen while the remaining drivers continue to race.
 if(!room?.host||room.phase!=='racing'||!rivals.length)return;
 const target=Math.min(room.seconds(),waitingAiTime+1),dt=PHYSICS_DT;
 const traffic=room.remoteRacers().filter(r=>r.finish===null)
   .map(r=>room.sampleSlot(r.slot,target)).filter(Boolean);
 const first=traffic.shift()||{s:-1000,lane:0,v:0,slip:0};
 const weather=getWeather(weatherId);
 while(waitingAiTime+dt<=target&&rivals.some(r=>r.finish===null)){
   for(const r of rivals)remember(r);
   stepRacePack(rivals,first,dt,room.setup.ai,vehicle.id,weather,traffic);
   for(const r of rivals){
     r.brakeTime=r.v<r.previous.v-3*dt?.16:Math.max(0,r.brakeTime-dt);
     if(r.finish===null&&r.s>=total)r.finish=waitingAiTime+crossingFraction(r,total)*dt;
   }
   waitingAiTime+=dt;
 }
 room.syncAiPack(rivals,waitingAiTime);
 if(rivals.every(r=>r.finish!==null))clearInterval(duelTimer);
}
function advanceDuel(){
 const target=Math.max(0,(performance.now()-room.start)/1000);
 if(target-duelTicks*PHYSICS_DT>14){room.fail('比赛中断时间过长，请重新建房。');return;}
 const previous={s:player.s};
 while((duelTicks+1)*PHYSICS_DT<=target&&(state==='race'||state==='countdown')){
   step(PHYSICS_DT);duelTicks++;
 }
 simAcc=target-duelTicks*PHYSICS_DT;
 if(state!=='race')return;
 for(const r of room.remoteRacers()){
   const old=friendPoses.get(r.slot);
   const next=room.sampleSlot(r.slot,elapsed);
   friendPoses.set(r.slot,next);
   if(audio.active&&r.finish===null&&next&&old){
     const cue=passCue({...player,previous},{...next,previous:old});
     if(cue)audio.play('pass',{...cue,pan:cue.pan*(lookingBack?-1:1),group:'traffic',offset:.42,cooldown:.65});
   }
 }
 if(rivals.length){
   if(room.host){
     room.syncAiPack(rivals,elapsed);
   }else{
     for(let i=0;i<rivals.length;i++){
       const r=rivals[i],oldS=r.s;
       const aiPose=room.sampleAi(i,elapsed);
       if(!aiPose)continue;
       remember(r);
       r.s=aiPose.s;r.lane=aiPose.lane;r.v=aiPose.v;r.h=aiPose.h;r.brakeTime=aiPose.brakeTime;
       if(room.aiResults[i]!=null)r.finish=room.aiResults[i];
       if(audio.active&&r.finish===null){
         const cue=passCue({...player,previous},{...r,previous:{s:oldS}});
         if(cue)audio.play('pass',{...cue,pan:cue.pan*(lookingBack?-1:1),group:'traffic',offset:.42,cooldown:.65});
       }
     }
   }
 }
 room.updatePlay(player,elapsed);
 room.position(player,elapsed,wing,brakeLights());
 if(room.setup?.rule==='drift')room.score(driftState.total+driftState.current*driftState.mult);
}

function garage(){
 if(activeChallenge)clearActiveChallenge();
 selectGaragePanel('raceSetup');
 if(state==='photo')closePhoto();
 demoControls?.reset();setLamps(false);fx?.reset();closeDialog();resetKeys();
 state='garage';if(ghostCar)ghostCar.visible=false;toggleShell(false);fitStage();
 stage.garage.add(carRoot);carRoot.position.set(0,.015,0);carRoot.rotation.set(0,0,0);
 eye.up.set(0,1,0);eye.clearViewOffset();camFresh=true;
 if(ready){updateGarage();paintDaily();paintCareerBtn();paintProgressionUI();}
 audioUpdate();
}

function startRace(){
 if(!ready)return;
 if(state==='photo')closePhoto();
 if(activeChallenge){
   // Restarts use the original invitation's setup as well.
   driveMode=activeChallenge.driveMode;
   wing=0;wingOpen=false;model.updateWing(0);
 }
 audio.grid();tunnelCover=0;
 setCabinPreview(false);closeDialog();resetKeys();toggleShell(true);
 if(isCupEvent()){
   season=activeSeason()??newChampionship(difficulty,vehicle.id,carNames,cupType());
   saveSeason(season);
   updateGarage();
 }
 const route=eventType==='practice'?routeInfo.practice[sectorKeys.indexOf(sector)]:
   {start:0,end:onRunway()?RUNWAY.target:freeDrive()?LENGTH:raceLength()};
 if(onRunway()){runwayScene??=createAirfieldScene(stage.world);runwayTrial=newRunwayTrial();}
 raceScene=onRunway()?runwayScene:worlds.select(routeInfo,weatherId);
 startDistance=route.start;total=route.end;splits=[];previousSplits=[];
 gateIndex=0;deadline=0;gateBonuses=[];radarSpeeds=[];radarTarget=0;rounds=[];gates=[];
 boost=newBoost();inputs.boost=false;inputs.draft=0;inputs.gripScale=inputs.brakeScale=1;
 driftState=createDrift();driftGoal=eventType==='drift'?driftTarget(total-startDistance,difficulty):0;
 raceTrace=createTrace();
 simState=createSimState();skillScore=0;skillFeedTimer=0;runNearMisses=0;runApexHits=0;runPerfectLaunches=0;runRewindsUsed=0;lastSpeedTier=0;apexCooldown=0;rewardsSettled=false;nearMissSet.clear();
 $('skillFeed').hidden=true;paintDriveMode();paintLineToggle();
 runTopSpeed=0;careerRecorded=false;fx?.reset();
 pursuit=eventType==='pursuit'?pursuitPlan(vehicle,difficulty):null;
 racingLine=eventType==='racingline'?racingLinePlan(total,difficulty):null;
 trialLines=isDuel()&&room.trial?trialGates(room.trial,total,room.trial.rule==='radar'?speedTraps(total):null):null;
 if(trialLines)gates=trialLines.map(gate=>gate.s);
 else if(racingLine)gates=racingLine.gates.map(gate=>gate.s);
 else if(eventType==='checkpoint'){
   const plan=checkpointPlan(total,difficulty,vehicle.id);gates=plan.gates;deadline=plan.allowance;gateBonuses=plan.bonuses;
 }else if(eventType==='speedtrap'){
   gates=speedTraps(total);radarTarget=speedTrapTarget(total,difficulty,vehicle.id);
 }else if(eventType==='elimination'){rounds=eliminationRounds(total);gates=rounds.map(r=>r.line);}
 guide=onRunway()?null:makeGuide(racingLine?.gates??(room?.trial?.rule==='slalom'?trialLines:undefined));
 cacheMap();moveChallengeMarker();
 if(eventType==='time'&&!activeChallenge){try{const saved=JSON.parse(localStorage.getItem(bestKey()+'.splits'));if(Array.isArray(saved)&&saved.length===3&&saved.every(Number.isFinite))previousSplits=saved;}catch{}}
 const duelAiCount=isDuel()?(room?.aiCount()||0):0;
 rivals.length=0;
 for(const [idx,car] of carPool.entries()){
   const show=isDuel()?idx<duelAiCount:(hasRivals()&&(!pursuit||rivals.length===0));
   car.object.visible=show;
   if(show)rivals.push(car);
 }
 state='countdown';remaining=3;elapsed=0;viewMode=freeDrive()?3:0;alertLife=0;wasOff=false;
 Object.assign(player,{contactLock:null,friendTouch:0,friendPush:0,lastImpact:0,pushSpeed:0,s:hasRivals()?-42:startDistance,lane:isDuel()?room.myGridLane():hasRivals()?2.25:0,v:0,gear:1,reverseHold:0,h:0,steer:0,roll:0,pitch:0,yawRate:0,slip:0,finish:null,contact:0});
 sampleTrace(raceTrace,0,0,{});
 (onRunway()?runwayScene:worlds.actors).add(carRoot);
 stage.sprintFinish.visible=!onRunway()&&total<LENGTH;
 if(stage.sprintFinish.visible)place(stage.sprintFinish,total,0);
 const posts=(routeInfo.id==='nord'?trackPosts:trackPosts.filter(post=>post.sprintOnly))
   .map(post=>post.sprintOnly?{...post,s:total}:post);
 driveStats=createTelemetry();sampleTelemetry(driveStats,player,0,inputs);demoControls?.reset();
 const theme=getRouteTheme(routeInfo.id);
 $('lampBtn').hidden=inTestDrive();
 setLamps(!onRunway()&&(theme.night||weatherId==='rain'));
 setMoreTools(false);
 $('pauseBtn').textContent=isDuel()?'退出':inTestDrive()?'试驾菜单':'暂停';
 resolveContacts=onRunway()?null:createContacts(sample,STEP,LENGTH,posts);simAcc=0;
 rivals.forEach((r,i)=>Object.assign(r,{grid:i,racecraft:null,brakeTime:0,s:isDuel()?(i+1)*6.5:-(i+1)*7,lane:i%2?2.25:-2.25,targetLane:i%2?2.25:-2.25,v:0,slip:0,h:0,finish:null}));
 if(pursuit){player.s=startDistance;Object.assign(rivals[0],{s:startDistance+pursuit.lead,lane:-1.7});}
 lastRank=rivals.length+1;
 const ghostEvent=['time','practice','drift'].includes(eventType);
 if(ghostEvent){
   ghostRec=createRecorder();recordGhost(ghostRec,0,player);
   if(activeChallenge){
     ghostData=activeChallenge.ghost;
     challengeCar??=createFriendCar(model,{alwaysGhost:true,label:'⚔ '+activeChallenge.name,accent:'#ffd26e'});
     worlds.actors.add(challengeCar.object);
     challengeCar.setVehicle(vehicle.id,activeChallenge.paint,{allowSamePaint:true});
     challengeCar.setLabel('⚔ '+activeChallenge.name,'#ffd26e');
   }else if(eventType==='time'||eventType==='practice'){
     if(challengeCar)challengeCar.object.visible=false;
     try{ghostData=decodeGhost(JSON.parse(localStorage.getItem(bestKey()+'.ghost')));}catch{ghostData=null;}
   }else{
     if(challengeCar)challengeCar.object.visible=false;
     ghostData=null;
   }
 }else{ghostRec=null;ghostData=null;if(challengeCar)challengeCar.object.visible=false;}
 $('lineBtn').hidden=onRunway();$('ghostToggle').hidden=!ghostEvent||(!activeChallenge&&eventType==='drift');paintGhostToggle();if(ghostCar)ghostCar.visible=false;
 $('driftHud').hidden=true;$('speedWarp').style.opacity='0';
 for(const car of [player,...rivals])remember(car);
 eye.up.set(0,1,0);camFresh=true;eye.clearViewOffset();eye.updateProjectionMatrix();rafTime=0;uiTick=1;showWing();paintWeather();updateHUD();renderFrame(0,1);
}
bind('startBtn',startRace);

function announce(text,life=1){alertText=text;alertLife=life;}
function bestKey(){
 const course=eventType==='practice'?sector:eventType==='airfield'?'runway':mode;
 const venue=routeInfo.id==='nord'||onRunway()?'':'.'+routeInfo.id;
 const key=['nordrun.su7.v3',eventType,course,competitionRecordGroup(eventType,difficulty)].join('.')+venue;
 return vehicle.id==='max'?key:key+'.'+vehicle.id;
}
function best(){try{return parseFloat(localStorage.getItem(bestKey()))||0;}catch{return 0;}}
function rank(){
 if(player.finish!==null)return 1+rivals.filter(r=>r.finish!==null&&r.finish<=player.finish).length;
 return 1+rivals.filter(r=>r.finish!==null||r.s>player.s).length;
}
function crossingTime(car,line,dt){
 const fraction=crossingFraction(car,line);
 return elapsed-(1-fraction)*dt;
}
const resultRow=(label,value)=>'<div>'+label+'<b>'+value+'</b></div>';

function logCareer(extra={}){
 if(careerRecorded||inTestDrive())return '';
 careerRecorded=true;
 const distKm=Math.max(0,(Math.min(total,player.s)-startDistance)/1000);
 const {profile:next,newlyUnlocked}=recordCareer(profile,{
   finished:Boolean(extra.finished),
   won:Boolean(extra.won),
   distanceKm:distKm,
   topSpeed:runTopSpeed,
   bestDrift:driftState.bestCombo,
   medalId:extra.medalId||null,
   routeId:routeInfo.id,
   weather:weatherId,
   champWon:Boolean(extra.champWon),
   nordFull:Boolean(extra.finished&&routeInfo.id==='nord'&&mode==='full'&&total>=ROUTES.nord.length),
   streak:extra.streak||0
 });
 profile=next;
 try{localStorage.setItem('nordrun.profile',JSON.stringify(profile));}catch{}
 paintCareerBtn();
 if(!newlyUnlocked.length)return '';
 haptic(30);
 return '<div class="unlocked" role="status">成就解锁　'+newlyUnlocked.map(item=>item.icon+' '+item.title).join('　')+'</div>';
}

function settleRewardBanner(summary){
 if(rewardsSettled||inTestDrive())return '';
 rewardsSettled=true;
 const res=settleRaceRewards(prog,{
   finished:Boolean(summary.finished),won:Boolean(summary.won),podium:Boolean(summary.podium),
   distanceKm:Math.max(0,(Math.min(total,player.s)-startDistance)/1000),
   difficulty,skillScore,medalId:summary.medalId||null,
   perfectLaunches:runPerfectLaunches,nearMisses:runNearMisses,driftTotal:driftState.total,
   topSpeed:runTopSpeed,apexHits:runApexHits,rewindsUsed:runRewindsUsed,weather:weatherId
 });
 prog=res.prog;saveProg();paintProgressionUI();
 const lv=levelFromXp(prog.xp),rk=rankForLevel(lv.level);
 const clearedHtml=res.clearedContracts.map(c=>'<div class="contractCleared">📋 悬赏达成 · '+c.title+'（+'+c.rewardCr+' CR）</div>').join('');
 const levelText=res.leveledUp?' · <b>晋升 Lv.'+res.afterLevel+'</b>':' Lv.'+lv.level;
 return '<div class="rewardBanner"><div class="rewardHead"><span>'+rk.badge+' '+rk.title+levelText+'</span><b>+'+res.earnedCr+' CR · +'+res.earnedXp+' XP</b></div><div class="xpTrack"><i style="width:'+Math.round(lv.pct*100)+'%"></i></div>'+clearedHtml+'</div>';
}

function resultDialog(title,rows,promote=false,won=promote,meta={}){
 state='finished';updateHUD();
 const careerRun=!inTestDrive()&&!activeChallenge;
 let streakCount=0;
 if(careerRun&&isTodayDaily()){
   const today=localDateKey();
   if(won){
     const streak=nextStreak(loadStreak(),today);streakCount=streak.count;
     try{localStorage.setItem('nordrun.daily',JSON.stringify(streak));}catch{}
     rows.push(resultRow('每日挑战','完成 ✓ · 连续 '+streak.count+' 天'));
   }else{
     rows.push(resultRow('每日挑战','未达成，再试一次'));
   }
   paintDaily();
 }
 const unlocks=careerRun?logCareer({finished:meta.finished??true,won,medalId:meta.medalId,streak:streakCount}):'';
 const rewardHtml=careerRun?settleRewardBanner({finished:meta.finished??true,won,podium:hasRivals()&&rank()<=3,medalId:meta.medalId}):'';
 let comparison='';
 if(inTestDrive()){
   const venue=freeDrive()&&routeInfo.id!=='nord'?eventType+'.'+routeInfo.id:eventType;
   const report=testReport(venue,vehicle.id,driveStats);comparison=report.comparison;
   rows.push(...report.rows.map(([label,v])=>resultRow(label,v)));
 }
 if(skillScore>0&&!inTestDrive())rows.push(resultRow('特技连击总分',skillScore+' 分'));
 if(driftState.total>0&&eventType!=='drift')rows.push(resultRow('本场漂移分',driftState.total+' 分'));
 if(boost.uses)rows.push(resultRow('Boost 使用',boost.uses+' 次'));
 let chalBannerHtml='',chalShareHtml='';
 const canShareChal=(meta.finished??true)&&['time','practice','drift'].includes(eventType)&&ghostRec?.s.length>=2;
 if(activeChallenge&&(meta.finished??true)){
   const cmp=compareChallenge(activeChallenge,elapsed,driftState.total);
   won=cmp.won;
   const theirMark=activeChallenge.eventType==='drift'
     ?(activeChallenge.drift+' 分 · '+timeString(activeChallenge.time))
     :timeString(activeChallenge.time);
   const myMark=eventType==='drift'?(driftState.total+' 分 · '+timeString(elapsed)):timeString(elapsed);
   const verdict=cmp.won?'🏆 战书挑战成功 · '+cmp.diffText:cmp.draw?'⚔ 旗鼓相当 · '+cmp.diffText:'⚔ 惜败于对手 · '+cmp.diffText;
   chalBannerHtml='<div class="chalVsBanner'+(cmp.won?' won':'')+'"><div class="chalVsHead"><span>'+verdict+'</span><b>VS '+escapeHtml(activeChallenge.name)+'</b></div>'+
     '<div class="chalVsSub">你：'+myMark+'　/　'+escapeHtml(activeChallenge.name)+'：'+theirMark+'</div></div>';
 }
 if(canShareChal){
   const btnText=activeChallenge?'🔥 生成反杀战书链接':'⚔ 生成幽灵战书链接';
   chalShareHtml='<div class="chalShareBox"><input id="chalNickInput" type="text" maxlength="10" autocomplete="off" spellcheck="false" placeholder="署名昵称" value="'+escapeHtml(driverNick)+'">'+
     '<button type="button" class="small chalCopyBtn" id="copyChalBtn">'+btnText+'</button></div><div id="chalCopyHint" class="micro" style="margin-top:4px"></div>';
 }
 const chartHtml=renderTraceSVG(raceTrace,routeInfo.accent||'#6be8e7');
 const actions=[[activeChallenge?'再战一次':'再跑一次',startRace],[inTestDrive()?'回车库换车':'返回车库',garage]];
 const selector=$('difficulty'),next=selector.options[selector.selectedIndex+1];
 if(!activeChallenge&&promote&&next){
   actions.push(['挑战'+next.textContent+'难度',()=>{
     selector.value=next.value;selector.dispatchEvent(new Event('change'));startRace();
   }]);
 }else if(!inTestDrive()&&!activeChallenge){
   actions.push(['🔧 改装升级 ('+prog.cr+' CR)',()=>{garage();openShop('upgrades');}]);
 }
 dialog(title,chalBannerHtml+rewardHtml+unlocks+'<div class="rows">'+rows.join('')+'</div>'+chalShareHtml+chartHtml+comparison,actions);
 if(canShareChal&&$('copyChalBtn')){
   $('copyChalBtn').onclick=()=>{
     const nick=readDriverName($('chalNickInput').value,'')||'神秘车手';
     setDriverNick(nick==='神秘车手'&&!$('chalNickInput').value.trim()?'':nick);
     const usedUpgrades=activeChallenge?activeChallenge.upgrades:vehicleUpgrades(prog,vehicle.id);
     const chosenPaint=getPaint(paintMap[vehicle.id]||'stock',vehicle).hex;
     const token=encodeChallenge({
       name:nick,paint:chosenPaint,route:routeInfo.id,vehicle:vehicle.id,weather:weatherId,
       eventType,mode,sector,difficulty,tune:tuneId,driveMode,upgrades:usedUpgrades,
       time:elapsed,drift:driftState.total,recorder:ghostRec
     });
     if(!token){$('chalCopyHint').textContent='战书生成失败，请重跑一局再试。';return;}
     const text=challengeShareText({
       token,name:nick,route:routeInfo.id,vehicle:vehicle.id,
       eventType,time:elapsed,drift:driftState.total
     },timeString);
     friends.copyText(text,$('chalCopyHint'),'幽灵战书链接');
     beep(true);haptic(18);
   };
 }
 if(!inTestDrive())finishAudio(won||Boolean(meta.medalId),meta.finished!==false);
}

function finishChampionship(){
 const field=[{name:PLAYER,t:player.finish,s:total},...rivals.map(r=>({name:r.name,t:r.finish??Infinity,s:r.s}))]
   .sort((a,b)=>(a.t-b.t)||(b.s-a.s));
 const place=field.findIndex(e=>e.name===PLAYER)+1,roundNum=season.round+1,ptsEarned=POINTS[place-1]??0;
 const cupRounds=getCupRounds(season);
 season=scoreRound(season,field.map(e=>e.name));
 saveSeason(season);
 const board=standings(season);
 const rows=[
   resultRow('本站名次','第 '+place+' 名'),
   resultRow('本站积分','+'+ptsEarned),
   ...board.map((entry,i)=>resultRow(entry.name===PLAYER?'<b>'+(i+1)+'. 你</b>':(i+1)+'. '+entry.name,entry.points+' 分'))
 ];
 state='finished';updateHUD();
 const actions=[];let title,champWon=false;
 if(isComplete(season)){
   const finalPos=board.findIndex(e=>e.name===PLAYER)+1;
   champWon=finalPos===1;
   title=champWon?'赛季总冠军！':'赛季结束 · 总第 '+finalPos+' 名';
   const clearAndStart=()=>{try{localStorage.removeItem(cupStorageKey());}catch{}startRace();};
   actions.push(['开启新赛季',clearAndStart],['返回车库',garage]);
   const selector=$('difficulty'),next=selector.options[selector.selectedIndex+1];
   if(champWon&&next){
     actions.push(['挑战'+next.textContent+'难度新赛季',()=>{
       selector.value=next.value;selector.dispatchEvent(new Event('change'));clearAndStart();
     }]);
   }
 }else{
   const nextRoute=ROUTES[cupRounds[season.round]];
   title='第 '+roundNum+'/'+cupRounds.length+' 站完成 · 第 '+place+' 名';
   actions.push(['下一站 · '+nextRoute.name,startRace],['返回车库',garage]);
 }
 const unlocks=logCareer({finished:true,won:place===1,champWon});
 const rewardHtml=settleRewardBanner({finished:true,won:place===1,podium:place<=3});
 dialog(title,rewardHtml+unlocks+'<div class="rows">'+rows.join('')+'</div>'+renderTraceSVG(raceTrace,routeInfo.accent||'#6be8e7'),actions);
 finishAudio(place<=3||champWon,true);
}

function finish(){
 player.finish=elapsed;
 bankDrift(driftState);
 sampleTrace(raceTrace,elapsed+.5,player.v,{});
 // Borrowed upgrades are valid only against the sender. Do not enter the
 // solo PB, sector, drift record or saved replay settlement paths below.
 if(activeChallenge){
   const rows=[resultRow('赛程',((total-startDistance)/1000).toFixed(3)+' KM')];
   if(eventType==='time')splits.forEach((t,i)=>rows.push(resultRow('第 '+(i+1)+' 段',timeString(t-(splits[i-1]||0)))));
   if(eventType==='drift')rows.push(resultRow('最高单次连击',driftState.bestCombo+' 分'),resultRow('有效漂移次数',driftState.count+' 次'));
   rows.push(resultRow('战书挑战','不计入个人纪录和生涯'));
   resultDialog('幽灵战书结算',rows);
   return;
 }
 if(pursuit||racingLine){
   const qualified=!racingLine||racingLine.hits>=racingLine.required;
   const score=elapsed+(racingLine?racingLine.misses*MISS_SECONDS:0);
   let record=best();
   if(qualified&&(!record||score<record)){record=score;try{localStorage.setItem(bestKey(),String(record));}catch{}}
   const rows=[];
   if(racingLine){
     rows.push(resultRow('命中 / 全部',racingLine.hits+' / '+gates.length+'（达标 '+racingLine.required+'）'),
       resultRow('用时 / 加罚',timeString(elapsed)+' / +'+racingLine.misses*MISS_SECONDS+' 秒'),
       resultRow('最终用时',timeString(score)));
   }else{
     rows.push(resultRow('追回发车差距',pursuit.lead+' m'),resultRow('冲线用时',timeString(score)));
   }
   rows.push(resultRow('本级个人最佳',record?timeString(record):'—'));
   resultDialog(pursuit?'追击成功':qualified?'走线达标':'走线未达标',rows,!!pursuit||racingLine.misses===0,qualified);
   return;
 }
 if(isCupEvent()){finishChampionship();return;}
 if(eventType==='drift'){
   const old=best(),score=driftState.total,improved=!old||score>old,won=score>=driftGoal;
   if(improved){try{localStorage.setItem(bestKey(),String(score));}catch{}}
   const rows=[
     resultRow('总漂移分',score+' 分'),
     resultRow(paceSettings[difficulty].label+'目标',driftGoal+' 分'),
     resultRow('最高单次连击',driftState.bestCombo+' 分'),
     resultRow('有效漂移次数',driftState.count+' 次'),
     resultRow('个人最高',(improved?score:old)+' 分'),
     resultRow('完赛用时',timeString(elapsed))
   ];
   resultDialog(won?'漂移达标！':'漂移未达标',rows,won,won);
   return;
 }
 const old=best(),isRadar=eventType==='speedtrap';
 const score=isRadar?radarSpeeds.reduce((sum,v)=>sum+v,0)/radarSpeeds.length:elapsed;
 const improved=!old||(isRadar?score>old:score<old);
 if(improved){try{localStorage.setItem(bestKey(),String(score));if(eventType==='time')localStorage.setItem(bestKey()+'.splits',JSON.stringify(splits));}catch{}}
 if(ghostRec&&(eventType==='time'||eventType==='practice')){
   try{const gKey=bestKey()+'.ghost';if(improved||!localStorage.getItem(gKey))localStorage.setItem(gKey,JSON.stringify(encodeGhost(ghostRec)));}catch{}
 }
 const rows=[resultRow('赛程',((total-startDistance)/1000).toFixed(3)+' KM')];
 if(eventType==='race'||eventType==='elimination'){
   const firstFinish=Math.min(...rivals.map(r=>r.finish??Infinity));
   if(firstFinish<=elapsed)rows.push(resultRow('落后头车',(elapsed-firstFinish).toFixed(2)+' 秒'));
   else if(rivals.length)rows.push(resultRow('冲线领先',Math.max(0,Math.round(total-Math.max(...rivals.map(r=>r.s))))+' 米'));
 }
 let timeTitle='计时完成',medalId=null;
 if(eventType==='time'){
   splits.forEach((t,i)=>{
     const duration=t-(splits[i-1]||0);
     const delta=duration-(previousSplits[i]-(previousSplits[i-1]||0));
     const diff=!Number.isFinite(delta)?'':Math.abs(delta)<.005?'<em>持平</em>':
       '<em class="'+(delta>0?'lost':'gained')+'">'+(delta>0?'+':'−')+Math.abs(delta).toFixed(2)+' s</em>';
     rows.push(resultRow('第 '+(i+1)+' 段',timeString(duration)+diff));
   });
   const targets=medalTargets(total-startDistance,vehicle.id),medal=medalFor(elapsed,targets);
   medalId=medal?.id??null;
   rows.push(resultRow('奖牌',medal?medal.label:'—（铜牌线 '+timeString(targets[2].time)+'）'));
   if(medal)timeTitle='计时完成 · '+medal.label;
 }
 if(isRadar){
   radarSpeeds.forEach((v,i)=>rows.push(resultRow('测速门 '+(i+1),v.toFixed(1)+' km/h')));
   rows.push(resultRow(paceSettings[difficulty].label+'目标',radarTarget+' km/h'),resultRow('三门均速',score.toFixed(1)+' km/h'),resultRow('个人最高',(improved?score:old).toFixed(1)+' km/h'));
 }else{
   if(eventType==='checkpoint')rows.push(resultRow('剩余时间',timeString(Math.max(0,deadline-elapsed))));
   rows.push(resultRow('本次用时',timeString(elapsed)),resultRow(improved&&old?'刷新个人最佳':'个人最佳',timeString(improved?score:old)));
   if(old&&improved)rows.push(resultRow('快于原纪录',(old-score<.005?'< 0.01':(old-score).toFixed(2))+' 秒'));
 }
 const titles={time:timeTitle,practice:'练习段完成',checkpoint:'限时闯关成功',speedtrap:score>=radarTarget?'测速达标':'测速未达标'};
 const won=hasRivals()&&rank()===1||eventType==='checkpoint'||isRadar&&score>=radarTarget;
 resultDialog(hasRivals()?'冲线！第 '+rank()+' 名':titles[eventType],rows,won,won,{finished:true,medalId});
}

function advanceRunway(dt){
 const hadHundred=runwayTrial.hundred!==null,hadSplit=runwayTrial.quarter!==null;
 const result=stepRunwayTrial(runwayTrial,player,elapsed,dt);
 if(!hadHundred&&runwayTrial.hundred!==null)announce('0–100 km/h　'+runwayTrial.hundred.toFixed(2)+' 秒',2);
 if(!hadSplit&&runwayTrial.quarter!==null)announce('400 m　'+runwayTrial.quarter.toFixed(2)+' 秒',2);
 if(!result)return;
 const key=bestKey()+'.metrics',stages=[['hundred','0–100 km/h',' s'],['quarter','400 m',' s'],['error','偏离靶心',' m']];
 let best={};
 try{const data=JSON.parse(localStorage.getItem(key));if(data&&typeof data==='object')best=data;}catch{}
 const valid=runwayTrial.error!==null;
 const rows=stages.map(([metric,label,unit])=>{
   const value=runwayTrial[metric],last=best[metric];
   const saved=Number.isFinite(last)&&last>=0?last:null;
   if(valid)best[metric]=Math.min(value,saved??value);
   const record=valid?best[metric]:saved;
   return resultRow(label,(value===null?'—':value.toFixed(2)+unit)+' / '+(record===null?'—':record.toFixed(2)+unit));
 });
 if(valid){try{localStorage.setItem(key,JSON.stringify(best));}catch{}}
 resultDialog(result,[resultRow('测试项目','本次 / 车型最佳'),...rows]);
}

function advanceChallenge(dt){
 if(trialLines){
   const rule=room.trial.rule;
   const value=readGate(rule,trialLines[gateIndex],player,elapsed,dt);
   if(value===null||!room.recordGate(value))return;
   const detail=rule==='sectors'?'第 '+(gateIndex+1)+' 段 · '+(legTime(room.trial.marks[room.slot],gateIndex)/100).toFixed(2)+' s':
     rule==='radar'?'测速 '+value+' km/h':value===100?'正中靶心 +100':value?'穿门 +60':'错过目标门';
   gateIndex++;moveChallengeMarker();announce(detail,1.7);
   beep(value>0);haptic(value>0?16:30);
   return;
 }
 if(pursuit){
   const finishTime=rivals[0].finish;
   if(finishTime!==null&&(player.s<total||finishTime<=crossingTime(player,total,dt))){
     const fraction=clamp(1-(elapsed-finishTime)/dt,0,1);
     const gap=Math.max(0,total-lerp(player.previous.s,player.s,fraction));
     elapsed=finishTime;
     resultDialog('对手率先冲线',[resultRow('冲线时落后',gap.toFixed(1)+' m'),
       resultRow('对手用时',timeString(finishTime)),resultRow('发车差距',pursuit.lead+' m')],false,false,{finished:false});
   }
 }else if(racingLine){
   const gate=racingLine.gates[gateIndex];
   const mark=judgeLineGate(gate,player);
   if(mark){
     const hit=mark==='命中';
     if(hit)racingLine.hits++;else racingLine.misses++;
     gateIndex++;moveChallengeMarker();
     announce(gate.phase+' · '+mark+(hit?'':'　+4 秒'),1.35);beep(hit);if(hit)haptic(15);
   }
 }else if(eventType==='elimination'&&gateIndex<rounds.length){
   const field=[player,...rivals];
   const previousTarget=nextGate();
   recordEliminationCrossings(rounds,field,elapsed,dt);
   if(nextGate()!==previousTarget)moveChallengeMarker();
   const round=rounds[gateIndex],order=cutOrder(round,field);
   if(!order)return;
   const out=order.slice(round.qualifiers);
   if(out.includes(player)){
     resultDialog('在淘汰线止步',[resultRow('名次','第 '+(order.indexOf(player)+1)+' 名'),resultRow('淘汰线',(round.line/1000).toFixed(2)+' KM')],false,false,{finished:false});return;
   }
   for(const car of out){car.object.visible=false;rivals.splice(rivals.indexOf(car),1);}
   gateIndex++;moveChallengeMarker();announce(gateIndex===2?'进入决赛　两车争冠':'晋级　场上剩余四车',2.0);beep(true);haptic(25);
 }else if(eventType==='checkpoint'){
   const line=nextGate();
   const crossed=player.previous.s<line&&player.s>=line;
   if((crossed?crossingTime(player,line,dt):elapsed)>deadline){
     elapsed=deadline;
     resultDialog('时间耗尽',[resultRow('通过计时门',gateIndex+' / '+gates.length),resultRow('距下一目标',Math.ceil(Math.max(0,line-player.s))+' m')],false,false,{finished:false});return;
   }
   if(crossed&&gateIndex<gates.length){
     const bonus=gateBonuses[gateIndex++];deadline+=bonus;moveChallengeMarker();announce('通过计时门　+'+bonus.toFixed(1)+' 秒',1.8);beep(true);haptic(18);
   }
 }else if(eventType==='speedtrap'&&gateIndex<gates.length){
   const line=gates[gateIndex];
   if(player.previous.s<line&&player.s>=line){
     const speed=lerp(player.previous.v,player.v,crossingFraction(player,line))*3.6;
     radarSpeeds.push(speed);gateIndex++;moveChallengeMarker();announce('测速 '+gateIndex+' / 3　'+speed.toFixed(1)+' km/h',2.1);beep(true);haptic(18);
   }
 }
}

function step(dt){
 remember(player);for(const rival of rivals)remember(rival);
 wing=damp(wing,wingOpen?1:0,4.2,dt);
 if(skillFeedTimer>0){skillFeedTimer=Math.max(0,skillFeedTimer-dt);if(skillFeedTimer<=0)$('skillFeed').hidden=true;}
 if(state==='countdown'){
   // Launch Control Mini-Game: hold gas to build launchZone into the 0.45..0.86 green sweet spot
   if(inputs.gas>0&&!inputs.brake&&!inputs.handbrake)simState.launchZone=clamp(simState.launchZone+dt*.52*inputs.gas,0,1);
   else simState.launchZone=clamp(simState.launchZone-dt*.75,0,1);
   let prev=Math.ceil(remaining);remaining=Math.max(0,remaining-dt);
   if(isDuel()&&remaining<1e-8)remaining=0;
   if(remaining<=2.86&&remaining+dt>2.86)audio.count(false);
   if(Math.ceil(remaining)!==prev){audio.count(remaining===0);if(remaining===0)haptic(40);}
   if(remaining===0){
     state='race';
     const grade=evaluateLaunch(simState,inputs.gas>.2&&!inputs.brake&&!inputs.handbrake);
     if(grade==='perfect'){runPerfectLaunches++;simState.shake=.42;awardSkill('⚡ 完美弹射起步',150);announce('⚡ 完美弹射！加速脉冲',1.4);}
     else if(grade==='wheelspin'){simState.shake=.22;announce('轮胎空转 · 起步',1.0);}
     else if(grade==='good'){announce('良好起步',1.0);}
     else announce('发车',1.05);
     if(!onRunway()&&!isDuel())simState.rewindBuf.push(captureRace());
   }
   return;
 }
 if(state!=='race')return;
 elapsed+=dt;alertLife=Math.max(0,alertLife-dt);player.contact=Math.max(0,player.contact-dt);
 apexCooldown=Math.max(0,apexCooldown-dt);
 const p=player,road=onRunway()?runwaySample(p.s):sample(p.s);
 const w=onRunway()?WEATHERS.clear:getWeather(weatherId),tune=getTune(tuneId);
 const u=activeChallenge?activeChallenge.upgrades:vehicleUpgrades(isDuel()?null:prog,vehicle.id),um=upgradeMultipliers(u),dm=getDriveMode(driveMode);
 const simOut=stepSimState(simState,{
   speed:p.v,latAcc:(p.roll||0)*140,brake:inputs.brake,handbrake:inputs.handbrake,
   gas:inputs.gas,steer:p.steer,drifting:driftState.active,wet:!onRunway()&&weatherId==='rain',
   driveMode,brakeLevel:u.brake,tyreLevel:u.tyre
 },dt);
 if(simOut.kersBoostRefund>0&&boost.ready>elapsed){
   boost.ready=Math.max(elapsed,boost.ready-simOut.kersBoostRefund);
   awardSkill('🔋 KERS 满充减冷却',80);
 }
 inputs.boost=elapsed-dt<boost.end&&p.gear===1;
 inputs.draft=(isDuel()||hasRivals())?draftFactor(p,visibleOpponents()):0;
 inputs.gripScale=w.grip*tune.grip*um.gripScale*simOut.gripMult;
 inputs.brakeScale=w.brake*tune.brake*um.brakeScale*simOut.brakeMult;
 inputs.dragScale=w.drag*tune.drag*um.dragScale;
 inputs.topScale=tune.top*um.topScale;
 inputs.powerScale=um.powerScale*(simState.launchBoostTimer>0?1.18:1);
 inputs.driftScale=tune.drift*dm.driftAngle;
 if(isDuel())stepContact(p,dt);
 if(isDuel()&&room?.play&&!room.anyHumanFinished()){
   const play=room.play,me=play.cars[room.host?0:1];
   drivePower(me,p,inputs,dt,elapsed,contactMode(play.rule),(primaryFriendPose()?.s??p.s)-p.s);
 }
 const bendNow=onRunway()?0:curvature(p.s,12);
 const grass=driveCar(p,inputs,road.grade,bendNow,wing,dt,onRunway());
 if(isDuel()&&p.contactLock){
   const slot=p.contactLock.slot;
   const other=room.host?room.guests.get(slot):room.opponents.get(slot);
   const fresh=other&&other.finish==null&&elapsed-other.frames.at(-1)?.t<.8;
   holdContact(p,fresh?room.sampleSlot(slot,elapsed):null,dt);
 }
 const kphNow=Math.abs(p.v)*3.6;
 runTopSpeed=Math.max(runTopSpeed,kphNow);
 // Speed Milestone skills
 if(!inTestDrive()){
   for(const tier of [250,300,350]){
     if(kphNow>=tier&&lastSpeedTier<tier){lastSpeedTier=tier;awardSkill('🚀 极速突破 '+tier+' KM/H',150);}
   }
   // Apex Master detection on sharp bends without off-road
   if(!grass&&apexCooldown<=0&&kphNow>95&&Math.abs(bendNow)>.015&&Math.sign(bendNow)*p.lane>1.2){
     apexCooldown=4.5;runApexHits++;awardSkill('🎯 精准弯心',100);
   }
 }
 if(ghostRec)recordGhost(ghostRec,elapsed,p);
 if(p.gear===-1)endBoost(boost,elapsed);
 if(onRunway()){
   sampleTelemetry(driveStats,p,dt,inputs);
   sampleTrace(raceTrace,elapsed,p.v,{boost:inputs.boost,brake:brakeLights()});
   advanceRunway(dt);return;
 }
 if(grass&&Math.abs(p.v)>10)simState.shake=Math.max(simState.shake,.16);
 if(grass&&!wasOff&&p.v>8)announce('驶离赛道',.85);wasOff=grass;
 if(isDuel()){
   if(room?.host&&rivals.length){
     const extra=room.remoteRacers()
       .filter(r=>r.finish===null&&friendPoses.has(r.slot))
       .map(r=>{const fp=friendPoses.get(r.slot);return {s:fp.s,lane:fp.lane,v:fp.v,slip:0};});
     stepRacePack(rivals,player,dt,room.setup.ai||'sport',vehicle.id,w,extra);
     for(const r of rivals)r.brakeTime=r.v<r.previous.v-3*dt?.16:Math.max(0,r.brakeTime-dt);
   }
 }else if(pursuit){
   stepPursuitTarget(rivals[0],pursuit,dt);
 }else{
   stepRacePack(rivals,player,dt,difficulty,vehicle.id,w);
   for(const r of rivals)r.brakeTime=r.v<r.previous.v-3*dt?.16:Math.max(0,r.brakeTime-dt);
 }
 const hit=resolveContacts(isDuel()?[p]:[p,...rivals],stage.sprintFinish.visible);
 if(freeDrive())sampleTelemetry(driveStats,p,dt,inputs,hit);
 if(hit.wall)p.h=damp(p.h,0,12,dt);
 // Let a sustained rub sound once. Only a fresh impact should retrigger
 // a thump, haptics and sparks while the cars are pressed together.
 if(hit.touched||hit.wall){
   if(!p.contact){
     p.contact=.8;
     const speed=hit.touched?hit.impactSpeed:hit.wallSpeed;
     const impact=clamp(speed/10+.18*Math.abs(p.v)/65,0,1);
     haptic(Math.round(12+28*impact));
     audio.play(hit.touched?'hit':'rail',{group:'drive',level:.10+.66*impact,rate:1.1-impact*.27,
       pan:hit.touched?hit.impactSide*.72:Math.sign(p.lane)*.83,cooldown:.5});
     simState.shake=Math.max(simState.shake,.16+impact*.55);
     fx?.burstSparks(carRoot.position,hit.touched?26:16);
     announce(hit.touched?'车身接触':'擦碰护栏',.75);
   }
   p.contact=Math.max(p.contact,.22);
 }
 if(audio.active&&!hit.touched){
   for(const r of rivals){
     const cue=passCue(p,r);
     if(cue)audio.play('pass',{...cue,pan:cue.pan*(lookingBack?-1:1),group:'traffic',offset:.42,cooldown:.65});
   }
 }
 // Near Miss / Clean Pass detection
 if(!inTestDrive()&&!p.contact&&kphNow>110){
   for(const r of rivals){
     const ds=p.s-r.s,dl=Math.abs(p.lane-r.lane);
     if(ds>1.5&&ds<6.5&&dl<2.8&&!nearMissSet.has(r.name)){
       nearMissSet.add(r.name);runNearMisses++;awardSkill('🔥 贴身超车 · '+r.name,120);
     }else if(ds<-12||ds>45){nearMissSet.delete(r.name);}
   }
 }
 inputs.driftBonus=dm.driftBonus;
 stepDrift(driftState,p,inputs,grass,isDuel()&&p.friendTouch>0?{...hit,touched:true}:hit,dt);
 sampleTrace(raceTrace,elapsed,p.v,{boost:inputs.boost&&inputs.gas,drift:driftState.active,brake:brakeLights()});
 if(driftState.boostCredit>0&&boost.ready>elapsed){
   boost.ready=Math.max(elapsed,boost.ready-driftState.boostCredit);
 }
 if(driftState.event?.type==='bank'){
   haptic(22);beep(true);
   const bonusPts=driftState.event.points;
   if(bonusPts>120)awardSkill('💨 漂移连击',Math.min(500,Math.round(bonusPts*.5)));
   if(alertLife<.45)announce('漂移 +'+bonusPts+(driftState.event.mult>=1.5?'　×'+driftState.event.mult:''),1.15);
 }else if(driftState.event?.type==='lost'&&(eventType==='drift'||driftState.event.points>200)){
   announce('漂移中断',.85);
 }
 if(['race','elimination','championship','grandtour'].includes(eventType)&&elapsed>2){
   const now=rank();
   if(now!==lastRank&&alertLife<.4){
     const swapped=rivals.find(r=>(r.previous.s>p.previous.s)!==(r.s>p.s));
     if(swapped){
       if(now<lastRank){announce('超越 '+swapped.name+'　P'+now,1.1);beep(true);haptic(18);}
       else announce('被 '+swapped.name+' 超越　P'+now,.9);
     }
   }
   lastRank=now;
 }
 if(!isDuel()||room?.host){
   for(const r of rivals)if(r.finish===null&&r.s>=total)r.finish=crossingTime(r,total,dt);
 }
 if(eventType==='time'&&splits.length<3){
   const mark=total*(splits.length+1)/3;
   if(p.s>=mark){
     const stamp=crossingTime(p,mark,dt),reference=previousSplits[splits.length];
     splits.push(stamp);
     if(splits.length<3)announce('计时点 '+splits.length+' / 3　'+(reference===undefined?timeString(stamp):((stamp>=reference?'+':'−')+Math.abs(stamp-reference).toFixed(2)+' 秒')),2.4);
   }
 }
 advanceChallenge(dt);
 if(state==='finished')return;
 if(!freeDrive()&&p.s>=total){
   elapsed=crossingTime(p,total,dt);
   if(isDuel()){
     if(room.host&&rivals.length)room.syncAiPack(rivals,elapsed);
     bankDrift(driftState);player.finish=elapsed;room.finish(elapsed,driftState.total);
   }
   else finish();
   return;
 }
 if(!isDuel())pushRewindSnapshot(simState,captureRace,dt);
}

function moveChallengeMarker(){
 const marker=stage.challengeMarker;
 const lines=racingLine?.gates??(room?.trial?.rule==='slalom'?trialLines:null);
 for(const [offset,visual] of stage.lineMarkers.entries()){
   const gate=lines?.[gateIndex+offset];
   visual.visible=!!gate;
   if(gate){visual.scale.x=gate.halfWidth+vehicle.width/2;place(visual,gate.s,gate.lane);}
 }
 marker.visible=!lines&&nextGate()<total;
 if(marker.visible){
   marker.userData.ink.color.setHex(eventType==='speedtrap'||room?.trial?.rule==='radar'?0xffc65f:eventType==='elimination'?0xff815e:0x58f3cb);
   place(marker,nextGate(),0);
 }
}

let guide,approach,mapProject;
const mapBase=document.createElement('canvas');
function cacheMap(){
 if(onRunway())return;
 mapBase.width=$('mini').width;mapBase.height=$('mini').height;
 const c=mapBase.getContext('2d');
 const pt=mapProject=roadMap.draw(c,10,routeInfo.accent);
 if(total-startDistance<LENGTH){
   c.beginPath();
   for(let s=startDistance;s<total+28;s+=28){
     const p=sample(Math.min(s,total)),v=pt(p.x,p.z);
     if(s>startDistance)c.lineTo(...v);else c.moveTo(...v);
   }
   c.strokeStyle='#74f0e4';c.lineWidth=4;c.stroke();
 }
}
function drawMap(){
 const c=$('mini').getContext('2d'),w=c.canvas.width,h=c.canvas.height;
 if(onRunway()){
   c.clearRect(0,0,w,h);const y=h*.50,x=s=>15+clamp(s/620,0,1)*(w-30);
   c.fillStyle='#617173';c.fillRect(12,y-12,w-24,24);c.fillStyle='#eadcaa';c.fillRect(x(400),y-12,3,24);
   c.fillStyle='#e7a349';c.fillRect(x(590),y-12,x(610)-x(590),24);
   c.beginPath();c.arc(x(player.s),y+player.lane*1.5,7,0,2*Math.PI);c.fillStyle='#78fff1';c.fill();return;
 }
 const pt=mapProject;
 c.clearRect(0,0,w,h);c.drawImage(mapBase,0,0);
 if(nextGate()<total){const g=sample(nextGate()),[x,y]=pt(g.x,g.z);c.strokeStyle='#ffdc81';c.lineWidth=2.5;c.strokeRect(x-5,y-5,10,10);}
 for(const r of [...visibleOpponents(),player]){const p=sample(r.s),pos=pt(p.x,p.z);c.beginPath();c.arc(...pos,r===player?6:r.isFriend?4.4:3.6,0,2*Math.PI);c.fillStyle=r===player?'#80fff2':r.isFriend?'#ffd26e':'#f7ab72';c.fill();if(r===player){c.strokeStyle='#0c303a';c.lineWidth=2.2;c.stroke();}}
}

function cornerHint(){
 if(state!=='race')return '';
 if(player.gear===-1)return viewMode>=2?'倒车影像':'倒车';
 const targetGate=trialLines?.[gateIndex];
 if(targetGate?.halfWidth&&targetGate.s-player.s<220&&!approach?.brakeNow)return (targetGate.lane===0?'正中':targetGate.lane>0?'靠右 →':'← 靠左')+' · 对准目标门';
 const gate=racingLine?.gates[gateIndex];
 if(gate&&gate.s-player.s<260)return gate.phase+'靠'+(gate.lane>0?'右':'左')+'　≥ '+gate.minKph+' km/h';
 if(onRunway()){
   const distance=RUNWAY.target-player.s,brakingDistance=player.v*player.v/25+player.v*.3;
   if(Math.abs(player.lane)>4)return '向跑道中央靠拢';
   if(distance<18)return '在黄框内停稳';
   if(distance<=brakingDistance+12)return '刹车 · 前方停车区';
   if(runwayTrial.quarter!==null)return '准备制动';
   return '';
 }
 const turn=approach?.hint;
 if(!turn)return '';
 const right=turn.bend>0;
 const direction=(right?'↱ 右':'↰ 左')+(Math.abs(turn.bend)>.019?'急弯':'弯');
 const distance=turn.distance<20?'入弯':Math.round(turn.distance/10)*10+' m';
 if(!showLine)return direction+'  '+distance;
 const target=Math.min(vehicle.topSpeed,Math.round(turn.speed*3.6/5)*5);
 return direction+'  '+distance+'  ·  '+(approach.brakeNow?'刹车至 ':'建议 ')+target+' km/h';
}

function updateGuidance(){
 approach=guide&&player.gear!==-1 ? planApproach(guide,player.s,freeDrive()?Infinity:total,
   player.v,vehicle.physics,inputs.gripScale,inputs.brakeScale,vehicle.wing==='active'?wing:0) : null;
 const hint=lookingBack?'后视':cornerHint();
 const box=$('cornerHint');
 box.hidden=!hint;box.textContent=hint;
 box.classList.toggle('brake',hint.includes('刹车'));
 box.classList.toggle('clear',hint.includes('建议')&&approach.limit-player.v>10);
 const nearby=nearbyCars(player,visibleOpponents());
 for(const side of ['left','right']){
   const marker=$(side+'Warning');
   marker.hidden=state!=='race'||lookingBack||!nearby[side];
   marker.classList.toggle('close',nearby[side]===2);
 }
}

const driverActions={pass:'超车',draft:'跟车',defend:'防守',finish:'冲线'};
function rivalBadge(r){
 if(pursuit)return '追击';
 const plan=r.racecraft,action=driverActions[plan?.action];
 return action?((plan.action==='pass'||plan.action==='defend')?(plan.side<0?'←':'→'):'')+action:driverStyle(r.grid).label;
}
function opponentList(){
 if(!rivals.length||pursuit)return '';
 return '<details class="mixDetails"><summary>对手动态</summary><div class="rows">'+
   rivals.map(r=>'<div>'+r.name+' · '+driverStyle(r.grid).label+
     (driverActions[r.racecraft?.action]?' / '+rivalBadge(r):'')+'<b>'+
     Math.round(r.v*3.6)+' km/h · '+(r.s>=player.s?'前方 ':'后方 ')+Math.abs(r.s-player.s).toFixed(0)+' m</b></div>').join('')+'</div></details>';
}
function updateRaceTower(){
 const tower=$('raceTower');
 const partyDuel=isDuel()&&room?.isPartyMode();
 const show=(hasRivals()||partyDuel)&&(state==='race'||state==='countdown')&&!touchDevice;
 tower.hidden=!show;
 if(!show)return;
 const trial=partyDuel&&room.trial;
 const points=slot=>trial?trialPoints(trial,slot,room.activeSlots):0;
 const peers=partyDuel?room.remoteRacers().map(r=>({
   points:points(r.slot),name:r.name,s:friendPoses.get(r.slot)?.s??0,finish:r.finish,me:false,tag:'玩家'
 })):[];
 const field=[
   {points:points(room?.slot),name:'你',s:player.s,finish:player.finish,me:true,tag:''},
   ...peers,
   ...rivals.map(r=>({name:r.name,s:r.s,finish:r.finish,me:false,tag:partyDuel?'AI':rivalBadge(r)}))
 ].sort((a,b)=>(trial?b.points-a.points:0)||((a.finish??Infinity)-(b.finish??Infinity))||(b.s-a.s));
 const leaderS=field[0].s;
 if(tower.childElementCount!==field.length){
   tower.replaceChildren();
   for(let i=0;i<field.length;++i){
     const row=document.createElement('div');
     row.className='towerRow';
     row.innerHTML='<span class="pos">P'+(i+1)+'</span><span class="drv"></span><span class="tactic"></span><span class="gap"></span>';
     tower.append(row);
   }
 }
 field.forEach((driver,i)=>{
   const row=tower.children[i];
   const gap=trial?driver.points+' '+trialUnit(trial.rule):i===0?'LEAD':'+'+Math.max(0,Math.round(leaderS-driver.s))+'m';
   row.classList.toggle('me',driver.me);
   if(row.children[1].textContent!==driver.name)row.children[1].textContent=driver.name;
   const tactic=driver.tag??'';
   if(row.children[2].textContent!==tactic)row.children[2].textContent=tactic;
   if(row.children[3].textContent!==gap)row.children[3].textContent=gap;
 });
}

function updateStartLights(){
 const show=state==='countdown'||(state==='race'&&elapsed<.82);
 $('startGantry').hidden=!show;
 if(!show)return;
 $('launchGauge').hidden=state!=='countdown';
 if(state==='countdown'){
   $('launchTip').textContent=simState.launchZone>.86?'松开油门，回到绿区':simState.launchZone>=.45?'绿区内发车 · 完美弹射':remaining>1.65?'最后 1.5 秒按住油门':'现在按住油门';
   $('launchNeedle').style.left=(simState.launchZone*100).toFixed(1)+'%';
   const lit=clamp(Math.ceil((3-remaining)/.55),0,5);
   lightPodEls.forEach((el,i)=>{el.className=i<lit?'red':'';});
   $('count').textContent=String(Math.ceil(remaining));
 }else{
   lightPodEls.forEach(el=>{el.className='goLight';});
   $('count').textContent=simState.launchGrade==='perfect'?'PERFECT!':'GO!';
 }
}

function updateHUD(){
 paintBoost();
 updateStartLights();
 updateRaceTower();
 const challenge=Object.hasOwn(challengeBriefs,eventType),timed=eventType==='checkpoint';
 const count=eventType==='time'?Math.min(splits.length+1,3)+'/3':gateIndex+'/'+gates.length;
 $('position').classList.remove('behind','ahead');
 $('metricLabel').textContent=hasRivals()?'排名 / POS':eventType==='practice'?'练习 / SECTOR':eventType==='speedtrap'?'测速门':eventType==='drift'?'漂移分 / 目标 '+driftGoal:'计时点';
 $('position').textContent=hasRivals()?rank()+'/'+(rivals.length+1):eventType==='practice'?Math.round(clamp((player.s-startDistance)/(total-startDistance),0,1)*100)+'%':count;
 if(eventType==='drift'){
   const liveScore=Math.round(driftState.total+driftState.current*driftState.mult);
   $('position').textContent=String(liveScore);
   if(liveScore>=driftGoal)$('position').classList.add('ahead');
 }
 if((eventType==='time'||eventType==='practice')&&ghostData&&ghostOn&&state==='race'){
   const gt=ghostTimeAt(ghostData,player.s);
   if(gt!==null){
     const delta=elapsed-gt;
     $('metricLabel').textContent=activeChallenge?('VS '+activeChallenge.name+' / S'):'对比幽灵 / S';
     $('position').textContent=(delta>=0?'+':'−')+Math.abs(delta).toFixed(2);
     if(delta>.005)$('position').classList.add('behind');
     else if(delta<-.005)$('position').classList.add('ahead');
   }
 }else if(eventType==='drift'&&activeChallenge&&state==='race'){
   $('metricLabel').textContent='漂移 VS '+activeChallenge.name+' ('+activeChallenge.drift+')';
 }
 const radar=eventType==='speedtrap';
 $('clockLabel').textContent=timed?'倒计时 / TIME':radar?'均速 / 目标 '+radarTarget:'用时 / TIME';
 $('clock').classList.toggle('urgent',timed&&deadline-elapsed<=8);
 $('clock').textContent=radar?(radarSpeeds.length?(radarSpeeds.reduce((a,b)=>a+b,0)/radarSpeeds.length).toFixed(1):'—'):timeString(timed?Math.max(0,deadline-elapsed):elapsed);
 const next=challenge&&nextGate()<total;
 $('distanceLabel').textContent=next?(eventType==='elimination'?'淘汰线 / KM':eventType==='speedtrap'?'测速门 / KM':'下道门 / KM'):'终点 / KM';
 $('remain').textContent=(Math.max(0,(next?nextGate():total)-Math.max(startDistance,player.s))/1000).toFixed(2);
 if(pursuit){
   const gap=rivals[0].s-player.s;
   $('metricLabel').textContent=gap>0?'落后 / M':'领先 / M';
   $('position').textContent=Math.round(Math.abs(gap));
 }else if(racingLine){
   $('metricLabel').textContent='命中 / 目标';
   $('position').textContent=racingLine.hits+'/'+racingLine.required;
   $('clockLabel').textContent='含罚时 / TIME';
   $('clock').textContent=timeString(elapsed+racingLine.misses*MISS_SECONDS);
   const gate=racingLine.gates[gateIndex];
   if(gate){$('distanceLabel').textContent=gate.phase+' · '+(gate.lane>0?'右':'左')+' / M';$('remain').textContent=Math.max(0,Math.ceil(gate.s-player.s));}
 }
 const showDrift=state==='race'&&(driftState.active||driftState.current>15);
 $('driftHud').hidden=!showDrift;
 if(showDrift){
   $('driftPts').textContent='+'+Math.round(driftState.current);
   $('driftMult').textContent='×'+driftState.mult.toFixed(1);
   $('driftBar').style.width=clamp(driftState.chainTime/2.8*100,0,100)+'%';
 }
 const braking=brakeLights(),reverse=player.gear===-1;
 $('gear').textContent=reverse?'R':'D';$('gear').classList.toggle('reverse',reverse);
 const peakPower=inputs.boost&&inputs.gas&&!braking&&!reverse;
 const drafting=state==='race'&&inputs.draft>.2;
 $('draftBadge').hidden=!drafting;
 if(drafting)$('draftBadge').textContent='尾流 '+Math.round(inputs.draft*100)+'%';

 // 240° Radial Cockpit Dial + Pedal Bars + G-Sphere
 const kph=Math.round(Math.abs(player.v)*3.6);
 $('speed').textContent=kph;
 const speedFrac=clamp(kph/(vehicle.topSpeed*(inputs.topScale||1)),0,1);
 const sArc=$('speedArc');
 sArc.setAttribute('stroke-dashoffset',String((232*(1-speedFrac)).toFixed(1)));
 sArc.setAttribute('stroke',peakPower?'#ffb25f':braking?'#ff7a59':drafting?'#b79cff':'var(--aqua)');

 const regenActive=!tractionInput()&&!braking&&kph>12;
 const pwrFrac=(braking||peakPower?1:tractionInput()?clamp(1-Math.abs(player.v)*.0048,.35,1):regenActive?.28:.06);
 const pArc=$('powerArc');
 pArc.setAttribute('stroke-dashoffset',String((205*(1-pwrFrac)).toFixed(1)));
 pArc.setAttribute('stroke',peakPower?'#ffb25f':braking?'#ff7a59':drafting&&tractionInput()?'#b79cff':regenActive?'#38e89e':'#5cf2de');

 $('pedGas').style.height=Math.round(Number(inputs.gas||0)*100)+'%';
 $('pedBrake').style.height=Math.round(Math.max(Number(inputs.brake||0),Number(inputs.handbrake||0))*100)+'%';

 const gx=clamp((player.roll||0)*58,-1,1),gy=clamp(-(player.pitch||0)*52,-1,1);
 $('gDot').style.left=(50+gx*36)+'%';$('gDot').style.top=(50+gy*36)+'%';
 $('gVal').textContent=(Math.hypot(gx,gy)*1.4).toFixed(1)+'G';

 // Sim Thermal Strip: 4-wheel tyre color + brake disc temp + KERS bar + Rewind count
 const tyreEls=$('tyreGrid')?.children;
 if(tyreEls){
   for(let i=0;i<4;i++){
     const tc=simState.tyres[i];
     tyreEls[i].style.background=tc<64?'#59c2ff':tc<=104?'#38e89e':tc<=118?'#ffb84d':'#ff4d57';
   }
 }
 const bt=Math.round(simState.brakeTemp),btEl=$('brakeTempVal');
 if(btEl){
   btEl.textContent=bt+'°C';
   btEl.style.color=bt>460?'#ff5252':bt>260?'#ffb84d':'#eef7f8';
 }
 const kb=$('kersBar');if(kb)kb.style.width=simState.kersCharge.toFixed(0)+'%';
 const rw=$('rewindBtn');
 if(rw){
   rw.hidden=onRunway()||isDuel();
   rw.disabled=state!=='race'||simState.rewindsLeft<=0||simState.rewindBuf.length<4;
   rw.textContent='⏪ 回溯 '+simState.rewindsLeft;
 }

 const warp=$('speedWarp');
 warp.classList.toggle('boost',Boolean(peakPower));
 warp.style.opacity=state==='race'?String((peakPower?.84:clamp((kph-195)/155,0,.72)).toFixed(2)):'0';
 $('progress').style.width=clamp((player.s-startDistance)/(total-startDistance)*100,0,100)+'%';
 if(onRunway()){
   $('metricLabel').textContent='零百 / S';$('position').textContent=runwayTrial.hundred===null?'—':runwayTrial.hundred.toFixed(2);
   const runSeconds=runwayTrial.launchTime===null?0:Math.max(0,elapsed-runwayTrial.launchTime);
   $('clockLabel').textContent='400 M / S';$('clock').textContent=(runwayTrial.quarter??runSeconds).toFixed(2);
   $('distanceLabel').textContent='距靶心 / M';$('remain').textContent=Math.max(0,Math.round(RUNWAY.target-player.s));
   $('sectionName').textContent='机场测试跑道';$('sectionCn').textContent=runwayTrial.quarter===null?'加速段':'制动区';
 }else{
   if(freeDrive()){
     $('metricLabel').textContent='最高 / KM/H';$('position').textContent=Math.round(driveStats.topSpeedKph);
     $('distanceLabel').textContent='里程 / KM';$('remain').textContent=(driveStats.distanceM/1000).toFixed(2);
     $('progress').style.width=((player.s%LENGTH+LENGTH)%LENGTH/LENGTH*100)+'%';
   }
   const sc=section(freeDrive()?player.s:Math.max(0,player.s));$('sectionName').textContent=sc[1];$('sectionCn').textContent=sc[2];
 }
 if(isDuel())duelHUD();
 updateGuidance();
 const leaving=isDuel()&&performance.now()<leaveUntil;
 $('alert').hidden=!leaving&&alertLife<=0;
 $('alert').textContent=leaving?'再按一次退出好友赛':alertText;
 drawMap();
}

function renderFrame(dt,alpha=1){
 studioTime+=dt;
 const inPhoto=state==='photo';
 const inGarage=state==='garage'||state==='friends'||(state==='help'||state==='shop')&&modeBeforeModal==='garage'||(inPhoto&&modeBeforePhoto==='garage');
 const portrait=eye.aspect<1;

 if(inGarage){
   wing=damp(wing,wingOpen?1:0,4.2,dt);
   stage.showroom.update(dt,studioTime);
   if(!inPhoto){
     if(targetCam){
       garageAngle=turnToward(garageAngle,targetCam.angle,6.5,dt);
       garagePitch=damp(garagePitch,targetCam.pitch,6.5,dt);
       garageZoom=damp(garageZoom,targetCam.zoom,6.5,dt);
     }else if(!drag){
       if(Math.abs(orbitVel)>.001){garageAngle+=orbitVel*dt;orbitVel*=Math.exp(-4.5*dt);}
       else if(autoOrbit&&!previewCabin)garageAngle+=dt*.085;
     }
   }
 }
 demoControls?.update(inTestDrive()&&(state==='race'||state==='countdown'));
 model.updateWing(wing);
 const car=present(player,alpha);
 const reversing=!inGarage&&player.gear===-1;
 model.cockpit(inGarage?(previewCabin&&!inPhoto):(!inPhoto&&!lookingBack&&!reversing&&viewMode===3));
 model.suspension(inGarage?0:car.pitch,inGarage?0:car.roll);
 model.drive(inGarage?0:car.v,inGarage?0:car.steer,state==='race'&&brakeLights(),state==='race'?dt:0,reversing);

 if(inPhoto){
   eye.clearViewOffset();eye.near=.08;eye.fov=photoFov;
   eye.far=inGarage?400:(onRunway()||routeInfo.id==='nord'?1450:7000);
   const rollRad=photoRoll*Math.PI/180;
   if(inGarage)photoTarget.set(0,.65,0);
   else photoTarget.copy(carRoot.position).add(look.set(0,.72,0));
   const horiz=Math.cos(photoPitch)*photoDist;
   eye.position.set(photoTarget.x+Math.sin(photoYaw)*horiz,photoTarget.y+Math.sin(photoPitch)*photoDist,photoTarget.z+Math.cos(photoYaw)*horiz);
   eye.up.set(Math.sin(rollRad),Math.cos(rollRad),0);
   eye.lookAt(photoTarget);
   eye.updateProjectionMatrix();
   renderer.render(inGarage?stage.garage:raceScene,eye);
   return;
 }

 eye.up.set(0,1,0);
 if(inGarage&&previewCabin){
   eye.clearViewOffset();eye.position.copy(model.cockpitEye()).add(carRoot.position);
   look.copy(eye.position).addScaledVector(lookDirection,18);eye.lookAt(look);eye.near=.035;eye.fov=portrait?82:68;
   eye.updateProjectionMatrix();renderer.render(stage.garage,eye);return;
 }
 if(inGarage){
   eye.near=.12;const w=app.clientWidth,h=app.clientHeight;
   // Fit the car to the open stage, independent of the selected settings page.
   const {width,centerX,centerY,height}=garageStage;
   const distance=Math.max(9.5*h/width,4.9*h/height)*garageZoom;
   eye.fov=36;eye.setViewOffset(w,h,w*.5-centerX,h*.5-centerY,w,h);
   eye.position.set(Math.sin(garageAngle)*distance,.56+distance*Math.sin(garagePitch),Math.cos(garageAngle)*distance);eye.lookAt(0,.62,0);
   renderer.render(stage.garage,eye);return;
 }
 if(isDuel()&&room){
   syncFriendCars();
   if(playFX&&room.play){
     const other=primaryFriendPose();
     playFX.update(room.play,room.host?[car,other]:[other,car],room.host?0:1,elapsed);
   }
   for(const r of room.remoteRacers()){
     friendCars.get(r.slot)?.update(r.finish===null?friendPoses.get(r.slot):null,car,viewMode,lookingBack);
   }
 }
 const road=onRunway()?placeOnRunway(carRoot,car.s,car.lane,.018,car.h):place(carRoot,car.s,car.lane,.018,car.h);
 for(const r of rivals){
   const ai=present(r,alpha);place(r.object,ai.s,ai.lane,.016,ai.h);
   r.object.visible=(!isDuel()||r.finish==null)&&r.object.position.distanceToSquared(carRoot.position)<700*700;
   if(r.object.visible){
     const deployment=T.MathUtils.smoothstep(ai.v,24,39);
     const steer=clamp(curvature(ai.s,10)*3.0+ai.h,-.42,.42);
     for(const level of r.object.levels){
       level.object.userData.setWing(deployment);
       level.object.userData.updateMotion?.(ai.s,steer,r.brakeTime>0);
     }
   }
 }
 if(activeChallenge&&challengeCar){
   if(ghostCar)ghostCar.visible=false;
   const pose=!onRunway()&&ghostOn&&ghostData?ghostPose(ghostData,elapsed):null;
   challengeCar.update(pose?{...pose,v:player.v,steer:0,roll:0,pitch:0,wing:wingOpen?1:0,brake:false}:null,car,viewMode,lookingBack);
 }else if(ghostCar){
   if(challengeCar)challengeCar.object.visible=false;
   const pose=!onRunway()&&ghostOn&&ghostData?ghostPose(ghostData,elapsed):null;
   ghostCar.visible=!!pose;
   if(pose){
     place(ghostCar,pose.s,pose.lane,.016,pose.h);
     ghostCar.userData.updateMotion(pose.s,pose.h,false);
   }
 }
 const camDistance=viewMode===1?10.5:6.9;
 const roadSample=onRunway()?runwaySample:sample;
 const rear=roadSample(car.s-8);
 // Look into the next bend from the chase cameras. Cap the preview in tight
 // corners so the camera never swings around before the driver turns.
 const lookAhead=viewMode<2?clamp(car.v*.24,0,13):0;
 const lead=roadSample(car.s+13+car.v*.085+lookAhead);
 const heading=Math.atan2(lead.x-rear.x,lead.z-rear.z)-car.h*(viewMode===2?.55:.16);
 const gradePoint=lookAhead?roadSample(car.s+13+car.v*.085):lead;
 const slope=Math.atan2(gradePoint.y-rear.y,Math.hypot(gradePoint.x-rear.x,gradePoint.z-rear.z));
 viewYaw=camFresh?heading:turnToward(viewYaw,heading,viewMode===2?14:10,dt);
 viewPitch=camFresh?slope:damp(viewPitch,slope,6,dt);
 smoothLane=camFresh?car.lane:damp(smoothLane,car.lane,10,dt);
 const dx=Math.sin(viewYaw),dz=Math.cos(viewYaw);
 if(viewMode===2){
   desired.copy(model.hoodEye()).applyQuaternion(carRoot.quaternion).add(carRoot.position);
 }else{
   desired.set(road.x-road.tz*smoothLane-dx*camDistance,road.y+(viewMode===1?4.35:2.61)-Math.tan(viewPitch)*camDistance,road.z+road.tx*smoothLane-dz*camDistance);
 }
 eye.position.copy(desired);const distance=24;
 if(state==='race'&&!reducedMotion){
   const hiV=.026*clamp((Math.abs(car.v)*3.6-210)/130,0,1);
   const ampShake=simState.shake*.14+hiV;
   if(ampShake>.002){
     eye.position.x+=(Math.random()-.5)*ampShake;
     eye.position.y+=(Math.random()-.5)*ampShake*.7;
   }
 }
 look.set(desired.x+dx*distance,desired.y+distance*(Math.tan(viewPitch)-(viewMode===2?.032:viewMode===1?.189:.143)),desired.z+dz*distance);
 eye.lookAt(look);
 const boostFov=reducedMotion?0:inputs.boost&&inputs.gas&&state==='race'?5.5:(simState.launchBoostTimer>0?3.5:0);
 const fov=(portrait?(viewMode===2?73:75):(viewMode===2?67:54))+Math.abs(car.v)*.068+boostFov;
 smoothFov=camFresh?fov:damp(smoothFov,fov,3.5,dt);camFresh=false;
 eye.fov=smoothFov;eye.far=onRunway()||routeInfo.id==='nord'?1450:7000;eye.near=.12;
 if(lookingBack||(reversing&&viewMode>=2)){
   desired.copy(model.rearEye()).applyQuaternion(carRoot.quaternion).add(carRoot.position);
   look.set(0,lookingBack?-.025:-.11,-1).applyQuaternion(carRoot.quaternion).multiplyScalar(18).add(desired);
   eye.position.copy(desired);eye.lookAt(look);eye.fov=lookingBack?85:76;eye.near=.06;
 }else if(viewMode===3){
   desired.copy(model.cockpitEye()).applyQuaternion(carRoot.quaternion).add(carRoot.position);
   look.set(0,-.072,1).applyQuaternion(carRoot.quaternion).multiplyScalar(18).add(desired);
   eye.position.copy(desired);eye.lookAt(look);eye.fov=portrait?82:68;eye.near=.035;
 }
 eye.updateProjectionMatrix();
 tunnelCover=onRunway()?0:worlds.update(car.s,elapsed);
 const isSkidding=state==='race'&&!onRunway()&&(driftState.active||(inputs.handbrake&&Math.abs(car.v)>8)||(brakeLights()&&Math.abs(car.v)>26&&Math.abs(car.h)>.06));
 fx?.update(dt,eye,carRoot,{
   emitting:state==='race'&&!onRunway()&&(driftState.active||(inputs.handbrake&&Math.abs(car.v)>8)),
   skidding:isSkidding,
   intensity:clamp(Math.abs(car.h)*4+(inputs.handbrake?.5:0),0,1),
   wet:!onRunway()&&weatherId==='rain',
   raining:weatherId==='rain'&&!onRunway(),
   tunnelCover,speed:car.v,
   guide:showLine&&!lookingBack&&(state==='race'||state==='countdown')?approach:null
 });
 renderer.render(raceScene,eye);
}

function pollGamepad(){
 const pads=navigator.getGamepads?.();
 let gp=null;
 if(pads)for(let i=0;i<pads.length;i++)if(pads[i]?.connected){gp=pads[i];break;}
 if(!gp){
   if(pad.connected){if(pad.prev[4])rearView(false);pad.connected=false;pad.steer=pad.gas=pad.brake=pad.handbrake=0;pad.prev=[];syncKeys();}
   return;
 }
 pad.connected=true;
 const btn=i=>gp.buttons[i]?.pressed?1:0;
 const trig=i=>gp.buttons[i]?.value??btn(i);
 if(Boolean(btn(4))!==Boolean(pad.prev[4]))rearView(Boolean(btn(4)));
 const rawX=gp.axes[0]||0;
 let steer=analogSteer(rawX,.12);
 if(steer===0){const dSteer=btn(15)-btn(14);if(dSteer)steer=dSteer;}
 const rawGas=trig(7),rawBrake=trig(6);
 const gas=rawGas<.05?0:rawGas,brake=rawBrake<.05?0:rawBrake,handbrake=btn(0);
 const changed=steer!==pad.steer||gas!==pad.gas||brake!==pad.brake||handbrake!==pad.handbrake;
 pad.steer=steer;pad.gas=gas;pad.brake=brake;pad.handbrake=handbrake;
 if(changed&&['countdown','race'].includes(state))syncKeys();
 const edge=i=>Boolean(btn(i)&&!pad.prev[i]);
 const eA=edge(0),eB=edge(1),eX=edge(2),eY=edge(3),eRB=edge(5),eStart=edge(9);
 for(let i=0;i<gp.buttons.length;i++)pad.prev[i]=Boolean(gp.buttons[i]?.pressed);
 if(state==='photo'){if(eB||eStart)closePhoto();return;}
 if(eStart&&['race','countdown','paused'].includes(state))pause();
 else if(!$('modal').hidden){
   if(eA)$('primary').click();
   else if(eB&&!$('secondary').hidden)$('secondary').click();
 }else if(state==='garage'){
   if(eA)startRace();
 }else if(state==='race'){
   if(eX)useBoost();
   if(eY)$('camera').click();
   if(eRB)changeWing();
 }
}
window.addEventListener('gamepadconnected',()=>{if(state==='race'||state==='countdown')announce('手柄已连接',1.2);});

function frame(t){
 requestAnimationFrame(frame);if(!ready||document.hidden)return;
 pollGamepad();
 const raw=rafTime?Math.max(0,(t-rafTime)/1000):1/60,dt=Math.min(.12,raw);rafTime=t;
 // The modal backdrop is static. Keep input polling alive without redrawing
 // the entire race or advancing the particle systems behind it.
 const overlay=!$('modal').hidden;
 if(overlay&&overlayDrawn)return;
 overlayDrawn=overlay;
 if(['race','countdown'].includes(state)){
   if(isDuel()){lastDuelFrame=performance.now();advanceDuel();}
   else{simAcc+=dt;while(simAcc>=PHYSICS_DT){step(PHYSICS_DT);simAcc-=PHYSICS_DT;}}
   uiTick+=dt;if(uiTick>.06){updateHUD();audioUpdate();uiTick=0;}
   if(raw>.032){pressureTime+=dt;recoveryTime=0;}else{pressureTime=Math.max(0,pressureTime-dt*.5);recoveryTime=raw<.019?recoveryTime+dt:0;}
   const {minScale,maxScale}=graphicsProfiles[quality];
   if(pressureTime>1.8&&pixelScale>minScale){pixelScale=Math.max(minScale,pixelScale-.12);pressureTime=0;renderer.setPixelRatio(displayRatio());}
   else if(recoveryTime>12&&pixelScale<maxScale){pixelScale=Math.min(maxScale,pixelScale+.065);recoveryTime=0;renderer.setPixelRatio(displayRatio());}
 }
 if(state==='garage'||state==='shop'||(state==='photo'&&modeBeforePhoto==='garage'))carRoot.visible=true;
 renderFrame(dt,state==='finished'||state==='photo'?1:clamp(simAcc/PHYSICS_DT,0,1));
}

window.addEventListener('keydown',e=>{
 if(!ready||e.altKey||e.ctrlKey||e.metaKey)return;
 if(e.code!=='Escape'&&e.target.closest?.('input, select, textarea, [contenteditable=true]'))return;
 if(state==='photo'){
   if(e.code==='Escape'||e.code==='KeyF'||e.code==='KeyP'){e.preventDefault();closePhoto();}
   return;
 }
 const key=keyMap[e.code];if(key&&!$('modal').hidden)return;
 if(key&&['countdown','race'].includes(state)){e.preventDefault();if(!e.repeat){heldKeys.add(e.code);syncKeys();}return;}if(e.repeat)return;
 if(e.code==='KeyM'){toggleSound();}
 else if(e.code==='KeyQ'){rearView(true);}
 else if(e.code==='KeyR'){changeWing();}
 else if(e.code==='KeyF'&&['garage','race','countdown'].includes(state)){e.preventDefault();openPhoto();}
 else if(e.code==='KeyT'&&['race','countdown'].includes(state)){e.preventDefault();cycleDriveMode();}
 else if(e.code==='KeyI'&&['race','countdown'].includes(state)){e.preventDefault();toggleLine();}
 else if(e.code==='Backspace'&&state==='race'){e.preventDefault();triggerRewind();}
 else if(e.code==='KeyH'&&isDuel()&&state==='race'){e.preventDefault();honkFriend();}
 else if(/^Digit[1-6]$/.test(e.code)&&isDuel()&&['race','countdown'].includes(state)&&room){
   e.preventDefault();
   const em=DUEL_EMOTES[Number(e.code.slice(5))-1];
   if(em)room.emote(em.id);
 }
 else if(e.code==='KeyC'&&state==='race')$('camera').click();
 else if((e.code==='KeyB'||(e.code==='KeyE'&&isDuel()&&room?.play))&&state==='race'){e.preventDefault();useBoost();}
 else if(e.code==='KeyG')toggleGhost();
 else if(e.code==='KeyL'&&(state==='race'||state==='countdown')&&!inTestDrive()){e.preventDefault();setLamps(!lampsOn);announce('车灯 · '+(lampsOn?'开':'关'),1);}
 else if(e.code==='KeyP'||e.code==='Escape'){if(state==='help'||state==='shop')overlayResume();else if(state==='garage'&&previewCabin)setCabinPreview(false);else pause();}
 else if(e.code==='Enter'&&state==='garage'&&!e.target.closest('button'))startRace();
});
window.addEventListener('keyup',e=>{if(e.code==='KeyQ')rearView(false);if(heldKeys.delete(e.code)){e.preventDefault();syncKeys();}});

function updateTouchSteer(e){
 const rect=steerPad.getBoundingClientRect();
 const x=clamp((e.clientX-rect.left-rect.width/2)/Math.max(1,rect.width*.42),-1,1);
 touchAxis=analogSteer(x,.06);
 syncKeys();
}
steerPad.addEventListener('pointerdown',e=>{
 if(!['countdown','race'].includes(state)||steerPointer!==null||e.button!==0)return;
 e.preventDefault();steerPointer=e.pointerId;steerPad.setPointerCapture(e.pointerId);updateTouchSteer(e);
});
steerPad.addEventListener('pointermove',e=>{if(steerPointer===e.pointerId)updateTouchSteer(e);});
for(const event of ['pointerup','pointercancel','lostpointercapture']){
 steerPad.addEventListener(event,e=>{if(steerPointer===e.pointerId){steerPointer=null;touchAxis=0;syncKeys();}});
}
steerPad.addEventListener('contextmenu',e=>e.preventDefault());
for(const b of pedals){
 b.addEventListener('pointerdown',e=>{
   if(!['countdown','race'].includes(state)||e.button!==0)return;
   e.preventDefault();b.setPointerCapture(e.pointerId);fingers.set(e.pointerId,b);syncKeys();
 });
 b.addEventListener('pointermove',e=>{
   if(!fingers.has(e.pointerId))return;
   const target=document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-key]');
   fingers.set(e.pointerId,target?.parentElement===b.parentElement?target:null);syncKeys();
 });
 const release=e=>{fingers.delete(e.pointerId);syncKeys();};
 for(const event of ['pointerup','pointercancel','lostpointercapture'])b.addEventListener(event,release);
 b.addEventListener('contextmenu',e=>e.preventDefault());
}
if(touchDevice)$('camera').textContent='视角';
window.nordBack=()=>{
 if(state==='friends'||isDuel()){pause();return true;}
 if(state==='photo'){closePhoto();return true;}
 if(state==='help'||state==='paused'||state==='shop'){overlayResume();return true;}
 if(state==='race'||state==='countdown'){pause();return true;}
 if(state==='finished'){garage();return true;}
 if(state==='garage'&&previewCabin){setCabinPreview(false);return true;}
 return false;
};

// Interactive Orbit + Inertia + Wheel Zoom for both Showroom and Photo Studio
gameCanvas.addEventListener('pointerdown',e=>{
 if(state==='photo'){
   drag={x:e.clientX,y:e.clientY,photo:true};gameCanvas.setPointerCapture(e.pointerId);return;
 }
 if(state!=='garage'||previewCabin)return;
 targetCam=null;orbitVel=0;
 drag={x:e.clientX,y:e.clientY,t:performance.now(),photo:false};
 gameCanvas.setPointerCapture(e.pointerId);
});
gameCanvas.addEventListener('pointermove',e=>{
 if(!drag)return;
 const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
 if(drag.photo){
   photoYaw-=dx*.0085;
   photoPitch=clamp(photoPitch+dy*.005,.02,.78);
   drag.x=e.clientX;drag.y=e.clientY;
   return;
 }
 const now=performance.now(),dt=Math.max(.004,(now-drag.t)/1000);
 garageAngle-=dx*.009;
 garagePitch=clamp(garagePitch+dy*.004,.05,.58);
 orbitVel=clamp(-dx*.009/dt,-4,4);
 drag.x=e.clientX;drag.y=e.clientY;drag.t=now;
});
for(const ev of ['pointerup','pointercancel','lostpointercapture'])gameCanvas.addEventListener(ev,()=>drag=null);
gameCanvas.addEventListener('wheel',e=>{
 if(state==='photo'){
   e.preventDefault();photoDist=clamp(photoDist+e.deltaY*.004,3.8,15);
 }else if(state==='garage'&&!previewCabin){
   e.preventDefault();targetCam=null;garageZoom=clamp(garageZoom+e.deltaY*.0006,.68,1.32);
 }
},{passive:false});

document.addEventListener('visibilitychange',()=>{audio.background(document.hidden);if(document.hidden){resetKeys();if(!isDuel()&&(state==='race'||state==='countdown'))pause();}else{room?.resume();}rafTime=0;});
window.addEventListener('blur',()=>{audio.quiet();resetKeys();if(!isDuel()&&(state==='race'||state==='countdown'))pause();});

async function boot(){
 renderer=new T.WebGLRenderer({canvas:gameCanvas,antialias:true,powerPreference:'high-performance'});
 renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=1.05;
 resize();
 [stage,model]=await Promise.all([setupStage(renderer),carModel(modelBytes)]);
 carRoot.add(model.object);
 worlds=createRouteWorlds(stage);
 fx=createFX(worlds.actors);
 model.updateWing(0);
 for(let i=0;i<5;i++){
   const object=new T.LOD();
   object.addLevel(model.makeOpponent(colors[i]),0);
   object.addLevel(model.makeDistant(colors[i]),30,.12);
   worlds.actors.add(object);
   carPool.push({name:carNames[i],object,home:(i%2?1:-1)*(1.5+.22*i)});
 }
 ghostCar=model.makeOpponent(0x9ff6ff);
 ghostCar.traverse(o=>{
   if(!o.isMesh||!o.material)return;
   const apply=m=>{const c=m.clone();c.transparent=true;c.opacity=.3;c.depthWrite=false;return c;};
   o.material=Array.isArray(o.material)?o.material.map(apply):apply(o.material);
 });
 ghostCar.visible=false;
 worlds.actors.add(ghostCar);
 demoControls=createTestDriveControls(carRoot);
 demoControls.setVehicle(vehicle.id);
 demoControls.bindPanel($('driveTools'),audio);
 model.setVehicle(vehicle.id);model.updateWing(0);applyPaint();applyGraphics();
 stage.garage.add(carRoot);ready=true;$('startBtn').disabled=false;
 updateGarage();showWing();garage();paintDaily();paintCareerBtn();paintProgressionUI();paintDriveMode();paintLineToggle();frame(performance.now());
 invited();
 if(location.search.includes('qa=1'))window.__qa={
   friend:()=>room?{phase:room.phase,trial:room.trial,board:room.finalBoard,outcome:room.lastResult?.outcome,transport:room.transport,network:room.network(),play:room.play,error:room.error,host:room.host,slot:room.slot,
     playerCount:room.playerCount(),aiCount:room.aiCount(),roster:room.roster(),
     round:room.round,setup:room.setup,paint:room.paint,otherPaint:room.otherPaint,wins:{...room.wins},lastEmote:room.lastEmote,
     localDrift:room.localDrift,otherDrift:room.otherDrift,
     remote:primaryFriendPose(),remotes:Object.fromEntries(friendPoses),
     contacts:friendContactCount,lastContact:lastFriendContact,opacity:friendCars.values().next().value?.opacity,
     visible:[...friendCars.values()].some(c=>c.object.visible),rtt:room.rtt,mine:room.localFinish,theirs:room.otherFinish}:null,
   challenge:()=>activeChallenge?{name:activeChallenge.name,route:activeChallenge.route,vehicle:activeChallenge.vehicle,
     eventType:activeChallenge.eventType,time:activeChallenge.time,drift:activeChallenge.drift,
     visible:Boolean(challengeCar?.object.visible)}:null,
   state:()=>({state,routeId:onRunway()?'airfield':routeInfo.id,vehicleId:vehicle.id,weatherId,tuneId,boost:boostStatus(),drift:{...driftState},testStats:{...driveStats},s:player.s,lane:player.lane,heading:player.h,speed:player.v,gear:player.gear??1,wing,wingOpen,rank:rank(),total,elapsed,eventType,difficulty,sector,startDistance,gateIndex,rewinds:simState.rewindsLeft,score:skillScore,traceCount:raceTrace.speeds.length,ghostCount:ghostRec?.s.length,kers:simState.kersCharge,gates:[...gates],deadline,runway:onRunway()?{...runwayTrial}:null,radarSpeeds:[...radarSpeeds],splits:[...splits],rivals:rivals.map(r=>({s:r.s,v:r.v,lane:r.lane,finish:r.finish,action:r.racecraft?.action,side:r.racecraft?.side})),viewMode,lookingBack,brakeNow:approach?.brakeNow}),
   advance:(seconds)=>{if(isDuel())return;for(let i=0;i<seconds/PHYSICS_DT;i++)step(PHYSICS_DT);updateHUD();},
   sound:()=>audio.inspect(),
   info:()=>renderer.info.render,render:()=>renderFrame(1/60),
   club:()=>({pursuitLead:pursuit?.lead??null,line:racingLine?{...racingLine,gates:racingLine.gates.map(gate=>({...gate}))}:null})
 };
}
boot().catch(e=>{console.error(e);$('error').hidden=false;$('error').innerHTML='<p>三维画面未能启动。请用支持 WebGL 的新版 Chrome、Edge 或 Safari 打开，并启用图形加速。</p><button class="small" onclick="location.reload()">重新载入</button>';});
