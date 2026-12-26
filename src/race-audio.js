import {defaultMix,readMix,drivingMix,trafficMix,seamless} from './audio-mix.mjs';
import motor from './audio/motor.mp3';
import skid from './audio/skid.mp3';
import road from './audio/road.mp3';
import gravel from './audio/gravel.mp3';
import rain from './audio/rain.mp3';
import pass from './audio/flyby.mp3';
import hit from './audio/hit.mp3';
import rail from './audio/rail.mp3';
import boost from './audio/boost.mp3';
import start from './audio/start.mp3';
import finish from './audio/finish.mp3';
import confirm from './audio/confirm.mp3';
import horn from './audio/horn.mp3';

const encoded={start,confirm,motor,road,skid,rain,gravel,boost,hit,rail,pass,horn,finish};
const beds=new Set(['motor','road','rain','skid','gravel']);
const storageKey='nordrun.audio.v1';
const groups=['drive','traffic','road','cues'];
const follow=(param,target,t,time=.045)=>param.setTargetAtTime(target,t,time);

function loopBuffer(ctx,raw) {
  const pcm=seamless(raw.getChannelData(0),raw.sampleRate);
  const buffer=ctx.createBuffer(1,pcm.length,raw.sampleRate);
  buffer.copyToChannel(pcm,0);
  return buffer;
}

function reversed(ctx,raw) {
  const copy=ctx.createBuffer(1,raw.length,raw.sampleRate);
  copy.copyToChannel(raw.getChannelData(0).slice().reverse(),0);
  return copy;
}

// One gesture-unlocked context shared by the race, showroom and test-drive
// horn. Decoding is asynchronous; WebGL and the race clock never wait for it.
export function createRaceAudio(onStatus) {
  let settings={...defaultMix};
  try{settings=readMix(JSON.parse(localStorage.getItem(storageKey)));}catch{}
  let ctx,master,filter,echo,loading,failed=false,live=false,mutedByPage=false;
  const buses={},buffers={},voices=new Map(),shots=new Set(),lastCue=new Map();

  function setup() {
    ctx=new (window.AudioContext||window.webkitAudioContext)({latencyHint:'interactive'});
    master=ctx.createGain();
    const limiter=ctx.createDynamicsCompressor();
    limiter.threshold.value=-9;limiter.knee.value=7;limiter.ratio.value=12;
    limiter.attack.value=.003;limiter.release.value=.15;
    master.connect(limiter).connect(ctx.destination);
    filter=ctx.createBiquadFilter();filter.type='lowpass';
    filter.frequency.value=15500;filter.Q.value=-2;
    filter.connect(master);
    echo=ctx.createGain();echo.gain.value=0;
    // Two reflection paths provide a stereo tunnel return without a large IR.
    for(const [pan,delayTime] of [[-.68,.073],[.68,.113]]){
      const delay=ctx.createDelay(.2),repeat=ctx.createGain(),side=ctx.createStereoPanner();
      delay.delayTime.value=delayTime;repeat.gain.value=.24;side.pan.value=pan;
      filter.connect(delay).connect(side).connect(echo);
      delay.connect(repeat).connect(delay);
    }
    echo.connect(master);
    for(const group of groups){
      const bus=buses[group]=ctx.createGain();
      bus.connect(group==='cues'?master:filter);
    }
    apply();
    loading=Promise.allSettled(Object.entries(encoded).map(async([name,data])=>{
      const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
      const decoded=await ctx.decodeAudioData(bytes.buffer);
      buffers[name]=beds.has(name)?loopBuffer(ctx,decoded):decoded;
      if(name==='boost')buffers.rewind=reversed(ctx,decoded);
    })).then(results=>{
      failed=results.every(r=>r.status==='rejected');
      onStatus();
    });
  }

  function apply(){
    if(!master||!buses.cues)return;
    const t=ctx.currentTime;
    follow(master.gain,audible()?settings.master/100:0,t,.009);
    for(const key of groups)follow(buses[key].gain,settings[key]/100,t,.018);
  }
  function audible(){return settings.enabled && settings.master>0 && !mutedByPage && !failed;}
  function wake(){
    if(!audible())return;
    try{
      if(!ctx)setup();
      if(ctx.state!=='running')ctx.resume().catch(()=>{});
    }catch{ failed=true;onStatus(); }
  }
  function set(values){
    settings=readMix({...settings,...values});
    try{localStorage.setItem(storageKey,JSON.stringify(settings));}catch{}
    if(audible())wake();else stop();
    apply();onStatus();
  }

  function fadeOut(voice){
    const t=ctx.currentTime;
    voice.gain.gain.cancelScheduledValues(t);
    follow(voice.gain.gain,0,t,.009);
    voice.src.stop(t+.075);
  }
  let previewRevision=0;
  function stop(){
    previewRevision++;
    for(const voice of voices.values())fadeOut(voice);
    for(const shot of shots)fadeOut(shot);
    voices.clear();shots.clear();lastCue.clear();
    if(echo)follow(echo.gain,0,ctx.currentTime,.008);
    live=false;
  }
  function voice(name,group,loop){
    const src=ctx.createBufferSource(),gain=ctx.createGain(),pan=ctx.createStereoPanner();
    src.buffer=buffers[name];src.loop=loop;
    const eq=loop?ctx.createBiquadFilter():null;
    if(eq){
      eq.type='lowpass';eq.Q.value=-3;
      src.connect(eq).connect(gain);
    }else src.connect(gain);
    gain.connect(pan).connect(buses[group]);
    const node={src,gain,pan,eq};
    src.onended=()=>{
      shots.delete(node);
      src.disconnect();eq?.disconnect();gain.disconnect();pan.disconnect();
    };
    return node;
  }

  // Sparse one-shots use a separate bus for informational cues. Throttle
  // repeated contacts and keep a hard upper bound on simultaneous voices.
  function play(name,{group='cues',level=.28,rate=1,pan=0,cooldown=.09,offset=0,duration}={}){
    if(!ctx||!audible()||!buffers[name]||settings[group]===0||shots.size>=12)return false;
    const t=ctx.currentTime;
    if(t-(lastCue.get(name)??-1e4)<cooldown)return false;
    lastCue.set(name,t);
    const shot=voice(name,group,false);
    shot.src.playbackRate.value=rate;
    shot.gain.gain.value=level;shot.pan.pan.value=pan;
    if(offset>0){
      shot.gain.gain.setValueAtTime(0,t);
      shot.gain.gain.linearRampToValueAtTime(level,t+.018);
    }
    shots.add(shot);
    if(duration){
      shot.gain.gain.setValueAtTime(level,t+duration*.56);
      shot.gain.gain.linearRampToValueAtTime(0,t+duration);
      shot.src.start(t,offset,duration*rate);
    }else shot.src.start(t,offset);
    return true;
  }

  function bed(key,name,group,params,phase=0){
    let node=voices.get(key);
    if(!params||params.level<.002||!settings[group]){
      if(node){fadeOut(node);voices.delete(key);}
      return;
    }
    if(!buffers[name])return;
    const t=ctx.currentTime;
    if(!node){
      node=voice(name,group,true);
      node.gain.gain.value=0;node.src.playbackRate.value=params.rate;
      node.eq.frequency.value=params.cutoff;node.pan.pan.value=params.pan||0;
      node.src.start(t,node.src.buffer.duration*phase);
      voices.set(key,node);
    }
    follow(node.gain.gain,params.level,t,group==='road' ? .085 : .045);
    follow(node.src.playbackRate,params.rate,t,.055);
    follow(node.eq.frequency,params.cutoff,t,.083);
    follow(node.pan.pan,params.pan||0,t,.048);
  }

  function drive(player,controls,rivals,env){
    if(!ctx||!audible())return;
    live=true;
    const t=ctx.currentTime,levels=drivingMix(player,controls,env);
    follow(filter.frequency,levels.filter,t,.08);
    follow(echo.gain,levels.echo,t,.09);
    bed('motor','motor','drive',levels.motor);
    bed('twin','motor','drive',levels.twin,.72);
    bed('regen','motor','drive',levels.regen,.47);
    bed('chassis','road','drive',levels.chassis,.15);
    bed('skid','skid','road',levels.skid);
    bed('rain','rain','road',levels.rain);
    bed('gravel','gravel','road',levels.gravel);
    // The two window microphones use independent phases for stereo width.
    for(const side of [-1,1])bed('wind'+side,'road','road',{
      ...levels.wind,pan:side*.72,level:levels.wind.level*.64,rate:levels.wind.rate+side*.012
    },side===1 ? .68 : .34);
    // Use stable grid identities so an overtake or cut never swaps positions
    // between two playing voices. Cars more than 54 m away have no source.
    for(let i=0;i<5;i++){
      const r=rivals.find(car=>car.grid===i);
      bed('car'+i,'motor','traffic',r?trafficMix(player,r,env.rear):null,(i+1)*.14);
    }
  }

  function grid(){
    stop();wake();
  }
  function count(green){
    play('start',{rate:green ? .55 : .34,level:green ? .43 : .35,duration:green ? .55 : .25});
  }
  function background(hidden){
    mutedByPage=hidden;
    if(hidden)stop();
    apply();
  }
  function audition(group){
    wake();
    if(!audible()||!loading)return;
    const sample={drive:'motor',road:'road',traffic:'pass',cues:'confirm',master:'confirm'}[group];
    const request=++previewRevision;
    loading.then(()=>{
      if(request!==previewRevision||live||!sample)return;
      play(sample,{group:group==='master'?'cues':group,level:.35,rate:group==='drive' ? .68 : 1,
        duration:group==='traffic'?1.25:.52,offset:group==='traffic' ? .48 : 0});
    });
  }
  return {
    get settings(){return {...settings};},
    get failed(){return failed;},
    get active(){return audible();},
    wake,set,play,drive,grid,count,quiet:stop,background,audition,
    reset:()=>set(defaultMix),
    inspect:()=>({context:ctx?.state??'idle',clips:Object.keys(buffers),voices:[...voices.keys()],shots:shots.size})
  };
}
