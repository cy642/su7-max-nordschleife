import {carContact} from './friend-contact.mjs';
import {newTrial,acceptMarks,trialPoints,isTrial} from './duel-trials.mjs';
import {DUELS,isArcade,contactMode,newPlay,usePower,applyEvent,advancePlay} from './duel-play.mjs';
import {ROUTES} from './routes.mjs';
import {VEHICLES} from './vehicles.mjs';
import {WEATHERS} from './weather.mjs';
import {readDriverName} from './ghost-challenge.mjs';

const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const channel='nordrun-duel-1';
const AI_TIERS=['club','sport','expert','master'];
const AI_NAMES=['M. Weber','A. Vogel','L. Fischer','K. Hartmann','J. Roth'];
const finite=(v,min,max)=>Number.isFinite(v)&&v>=min&&v<=max;
export const DUEL_EMOTES=[
  {id:'ready',   text:'快准备发车！'},
  {id:'rematch', text:'再来一把！'},
  {id:'nice',    text:'这弯太极限了'},
  {id:'map',     text:'换张赛道？'},
  {id:'lead',    text:'吸我尾流！'},
  {id:'gg',      text:'承让承让'}
];
const emoteMap=Object.fromEntries(DUEL_EMOTES.map(e=>[e.id,e.text]));

export function roomCode(){
  return Array.from(crypto.getRandomValues(new Uint8Array(8)),x=>alphabet[x%32]).join('');
}
export function parseRoom(text){
  const code=String(text).trim().split('#room=').pop().toUpperCase().replace(/[\s-]/g,'');
  return code.length===8&&[...code].every(x=>alphabet.includes(x))?code:'';
}
export function readPaint(hex){
  return typeof hex==='string'&&/^#[0-9a-f]{6}$/i.test(hex)?hex.toLowerCase():null;
}
export function readSetup(data){
  if(!data||typeof data!=='object')return null;
  const {route,vehicle,weather,mode,rule,maxPlayers,ai}=data;
  if(![route,vehicle,weather,mode].every(x=>typeof x==='string')||
    !Object.hasOwn(ROUTES,route)||!Object.hasOwn(VEHICLES,vehicle)||!Object.hasOwn(WEATHERS,weather)||
    !['sprint','full'].includes(mode))return null;
  if(rule!==undefined&&(typeof rule!=='string'||!Object.hasOwn(DUELS,rule)))return null;
  if(maxPlayers!==undefined&&(!Number.isInteger(maxPlayers)||maxPlayers<2||maxPlayers>4))return null;
  if(ai!==undefined&&ai!==''&&(typeof ai!=='string'||!AI_TIERS.includes(ai)))return null;
  if(isArcade(rule)&&(maxPlayers>2||ai))return null;
  const out={route,vehicle,weather,mode};
  if(rule&&rule!=='race')out.rule=rule;
  if(maxPlayers&&maxPlayers>2)out.maxPlayers=maxPlayers;
  if(ai&&(!rule||rule==='race'))out.ai=ai;
  return out;
}
export function gridLane(host,round){
  return host===(round%2===1)?-2.2:2.2;
}
export function partyLane(slot,count,round){
  if(count<=2)return gridLane(slot===0,round);
  const presets=count===3?[-2.8,0,2.8]:[-3.3,-1.1,1.1,3.3];
  const idx=((slot+Math.max(0,round-1))%presets.length+presets.length)%presets.length;
  return presets[idx];
}
export function packPose(p,t,wing,brake){
  return [Math.round(t*1000),Math.round(p.s*100),Math.round(p.lane*100),Math.round(p.v*100),
    Math.round(p.h*1000),Math.round(p.steer*100),Math.round(p.roll*1000),Math.round(p.pitch*1000),
    Math.round(wing*100),Number(!!brake)];
}
export function unpackPose(data,total){
  if(!Array.isArray(data)||data.length!==10||!data.every(Number.isSafeInteger))return null;
  const [ms,s,x,v,h,steer,roll,pitch,wing,brake]=data;
  if(!finite(ms,0,86400000)||!finite(s,-total*100,total*100+150)||Math.abs(x)>950||
    !finite(v,-850,13000)||Math.abs(h)>800||Math.abs(steer)>100||Math.abs(roll)>200||
    Math.abs(pitch)>200||!finite(wing,0,100)||!finite(brake,0,1))return null;
  return {t:ms/1000,s:s/100,lane:x/100,v:v/100,h:h/1000,steer:steer/100,
    roll:roll/1000,pitch:pitch/1000,wing:wing/100,brake:!!brake,grid:0,brakeTime:brake};
}

export function packAiPose(car){
  return [
    Math.round(car.s*100),
    Math.round(car.lane*100),
    Math.round(car.v*100),
    Math.round((car.h||0)*1000),
    Number((car.brakeTime||0)>0),
    car.finish!=null?Math.round(car.finish*1000):-1
  ];
}
export function unpackAiPose(ms,row,total,grid=0){
  if(!Array.isArray(row)||row.length!==6||!row.every(Number.isSafeInteger))return null;
  const [s,x,v,h,brake,finMs]=row;
  if(!finite(ms,0,86400000)||!finite(s,-total*100,total*100+600)||Math.abs(x)>950||
    !finite(v,-850,13000)||Math.abs(h)>800||!finite(brake,0,1)||!finite(finMs,-1,86400000))return null;
  return {
    t:ms/1000,s:s/100,lane:x/100,v:v/100,h:h/1000,
    steer:0,roll:0,pitch:0,wing:v>3000?1:0,brake:!!brake,
    brakeTime:brake?.16:0,grid,finish:finMs>=0?finMs/1000:null
  };
}

// Bound prediction when a sample is missing. Never infer a finish from it.
export function poseAt(frames,t,total,coast=.15){
  if(!frames.length)return null;
  let i=frames.length-1;
  while(i>0&&frames[i].t>t)i--;
  const a=frames[i],b=frames[i+1];
  if(t<=a.t)return {...a};
  if(!b)return {...a,s:Math.min(total,a.s+a.v*Math.cos(a.h)*Math.min(t-a.t,coast))};
  const f=(t-a.t)/(b.t-a.t),pose={...a};
  for(const k of ['s','lane','v','h','steer','pitch','roll','wing'])pose[k]+=f*(b[k]-a[k]);
  return pose;
}

// Compare both stations at the same race time. Subtracting a delayed
// packet from the live position would tell both drivers they were leading.
export function raceGap(local,remote){
  const a=local.at(-1),b=remote.at(-1);
  if(!a||!b||Math.abs(a.t-b.t)>1)return null;
  if(a.t===b.t)return a.s-b.s;
  const newer=a.t>b.t?local:remote,older=a.t>b.t?b:a;
  let i=newer.length-1;
  while(i>0&&newer[i].t>older.t)i--;
  const left=newer[i],right=newer[i+1];
  if(left.t>older.t)return null;
  const match=left.s+(right.s-left.s)*(older.t-left.t)/(right.t-left.t);
  return (a.t>b.t?1:-1)*(match-older.s);
}

function defaultSlotName(slot){
  return slot===0?'房主':'车手 '+(slot+1);
}

const connectError='房主未回应，请核对房间码，确认双方已更新并保持游戏在前台。';
const serviceError='直连和中继都未能建立，请检查网络后重新建房。';
const dropped='与好友的连接已断开，本局不计成绩。';

export class FriendRoom {
  constructor({Peer,config,direct=null,relay=null,relayDelay=5500,host,code,setup,paint=null,name='',change,prepare,onEvent=null,now=()=>performance.now()}){
    this.host=host;
    this.slot=host?0:1;
    this.code=host?roomCode():parseRoom(code);
    this.setup=host?readSetup(setup):null;
    this.paint=readPaint(paint);
    this.name=readDriverName(name,'');
    this.change=change;
    this.prepare=prepare;
    this.onEvent=onEvent;
    this.now=now;
    this.Peer=Peer;this.config=config;
    this.relayFactory=relay;
    this.direct=direct;
    this.play=null;this.trial=null;this.fast=null;
    this.relayDelay=relayDelay;
    this.phase='connecting';
    this.transport='p2p';
    this.round=0;
    this.revision=0;
    this.awaitingRoster=false;
    this.relayRetryAt=0;
    this.directFailed=false;
    this.mine=false;
    this._theirs=false;
    this.rtt=null;
    this.pings=[];
    this.outbox=[];
    this.closed=false;
    this.reconnects=0;
    this.relayFallbackUsed=false;
    this.localFinish=null;
    this.localDrift=0;
    this.wins={mine:0,theirs:0,draws:0};
    this.lastEmote=null;
    this.lastEmoteSent=0;
    this.lastHornSent=0;
    this.lastScoreSent=0;
    this.nextAiSend=0;
    this.conn=null;

    // Multi-peer state:
    // On Host: this.guests maps slot (1..3) -> guest link & race state.
    // On Guest: this.opponents maps slot (0..3, !== this.slot) -> remote player state.
    this.guests=new Map();
    this.opponents=new Map();
    this.activeSlots=[];
    this.gridSize=0;
    this.aiStreams=[];
    this.aiResults=[];
    this.finalBoard=[];
    this.lastResult=null;
    this._primaryFrames=[];
  }

  // 1v1 backward-compatible properties bridged to primary opponent
  primaryPeer(){
    if(this.host){
      for(const g of this.guests.values())if(g.welcomed||this.guests.size===1)return g;
      return null;
    }
    return this.opponents.get(0)||[...this.opponents.values()][0]||null;
  }
  get theirs(){
    if(this.host){
      const welcomed=[...this.guests.values()].filter(g=>g.welcomed);
      return welcomed.length>0&&welcomed.every(g=>g.ready);
    }
    const list=[...this.opponents.values()];
    return list.length>0?list.every(p=>p.ready):this._theirs;
  }
  set theirs(val){
    const b=Boolean(val);
    this._theirs=b;
    if(this.host){for(const g of this.guests.values())g.ready=b;}
    else{for(const p of this.opponents.values())p.ready=b;}
  }
  get otherPaint(){return this.primaryPeer()?.paint??null;}
  set otherPaint(v){const p=this.primaryPeer();if(p)p.paint=v;}
  get otherFinish(){return this.primaryPeer()?.finish??null;}
  set otherFinish(v){const p=this.primaryPeer();if(p)p.finish=v;}
  get otherDrift(){return this.primaryPeer()?.drift??0;}
  set otherDrift(v){const p=this.primaryPeer();if(p)p.drift=v;}
  get otherLoaded(){
    if(!this.host)return false;
    const racingGuests=this.racingGuests();
    return racingGuests.length>0&&racingGuests.every(g=>g.loaded);
  }
  set otherLoaded(v){
    for(const g of this.racingGuests())g.loaded=Boolean(v);
  }
  get frames(){
    const p=this.primaryPeer();
    return p?p.frames:this._primaryFrames;
  }
  set frames(arr){
    const p=this.primaryPeer();
    if(p)p.frames=arr;
    else this._primaryFrames=arr;
  }

  capacity(){return this.setup?.maxPlayers||2;}
  welcomedGuests(){return [...this.guests.values()].filter(g=>g.welcomed);}
  racingGuests(){
    if(!this.activeSlots.length)return this.welcomedGuests();
    return this.activeSlots.filter(s=>s!==0).map(s=>this.guests.get(s)).filter(Boolean);
  }
  playerCount(){
    return this.host?1+this.welcomedGuests().length:1+this.opponents.size;
  }
  aiCount(){
    if(!this.setup?.ai||this.setup?.rule==='drift')return 0;
    // Leaving mid-race must not create a new AI car or change grid slots.
    const humans=this.gridSize||this.playerCount();
    return Math.max(0,6-humans);
  }
  displayName(slot,rawName){
    return readDriverName(rawName,'')||defaultSlotName(slot);
  }
  roster(){
    const me={
      slot:this.slot,me:true,host:this.host,
      name:this.displayName(this.slot,this.name),
      paint:this.paint,ready:this.mine,
      finish:this.localFinish,drift:this.localDrift
    };
    const others=this.host
      ?this.welcomedGuests().map(g=>({
          slot:g.slot,me:false,host:false,
          name:this.displayName(g.slot,g.name),
          paint:g.paint,ready:g.ready,
          finish:g.finish,drift:g.drift,transport:g.transport,rtt:g.rtt
        }))
      :[...this.opponents.values()].map(p=>({
          slot:p.slot,me:false,host:p.slot===0,
          name:this.displayName(p.slot,p.name),
          paint:p.paint,ready:p.ready,
          finish:p.finish,drift:p.drift
        }));
    return [me,...others].sort((a,b)=>a.slot-b.slot);
  }
  remoteRacers(){
    const list=this.host?this.racingGuests():[...this.opponents.values()];
    return list.map(p=>({
      slot:p.slot,
      name:this.displayName(p.slot,p.name),
      paint:p.paint,
      finish:p.finish,
      drift:p.drift,
      frames:p.frames
    }));
  }
  myGridLane(){
    const slots=this.activeSlots.length?this.activeSlots:this.roster().map(r=>r.slot);
    const idx=Math.max(0,slots.indexOf(this.slot));
    return partyLane(idx,Math.max(2,slots.length),this.round);
  }
  slotGridLane(slot){
    const slots=this.activeSlots.length?this.activeSlots:[0,1];
    const idx=slots.indexOf(slot);
    return partyLane(idx>=0?idx:(slot===0?0:1),Math.max(2,slots.length),this.round);
  }

  open(){
    if(!this.code||this.host&&!this.setup)return this.fail('房间设置无效。');
    this.until=this.now()+22000;
    this.relayAt=this.host||!this.relayFactory?Infinity:this.now()+this.relayDelay;
    this.timer=setInterval(()=>this.tick(),700);
    if(this.host&&this.relayFactory)this.openHostRelay();
    if(!this.Peer){this.directUnavailable();return;}
    try{
      const id=this.host?'room-'+this.code:'player-'+roomCode()+roomCode();
      const options={secure:true,debug:0};
      if(this.config)options.config=this.config;
      const peer=this.peer=new this.Peer(channel+'-'+id,options);
      if(typeof peer._cleanupPeer==='function'){
        const origCleanup=peer._cleanupPeer.bind(peer);
        peer._cleanupPeer=peerId=>{
          if(!this.host){
            if(this.conn&&!this.conn.isRelay&&this.conn.open&&this.conn.peer===peerId)return;
          }else{
            for(const g of this.guests.values()){
              if(g.conn&&!g.conn.isRelay&&this.isConnOpen(g.conn)&&g.conn.peer===peerId)return;
            }
          }
          origCleanup(peerId);
        };
      }
      peer.on('open',()=>{
        if(this.closed||this.peer!==peer)return;
        this.reconnects=0;
        this.directFailed=false;
        if(this.host){
          if(this.phase==='connecting'){this.phase='waiting';this.until=Infinity;this.change();}
        }else if(!this.relayFallbackUsed){
          try{
            const link=peer.connect(channel+'-room-'+this.code,{label:channel,serialization:'json',reliable:true});
            if(link)this.attachGuestLink(link,'p2p');
            else this.directUnavailable();
          }catch{this.directUnavailable();}
        }
      });
      peer.on('connection',conn=>{
        if(!this.host||this.closed||this.peer!==peer||conn.label!==channel||conn.serialization!=='json'){
          conn.close?.();return;
        }
        this.acceptIncomingOnHost(conn,'p2p');
      });
      peer.on('call',call=>call.close());
      peer.on('error',error=>{
        if(this.closed||this.peer!==peer||this.hasLiveLinks())return;
        if(error?.type==='unavailable-id')return this.fail('房间码已被占用，请重新建房。');
        this.directUnavailable(error?.type==='peer-unavailable'?connectError:serviceError);
      });
      peer.on('disconnected',()=>{
        if(this.closed||this.peer!==peer||this.hasLiveLinks())return;
        if(['waiting','lobby','result'].includes(this.phase)&&typeof peer.reconnect==='function'&&!peer.destroyed&&this.reconnects<6){
          this.reconnects++;
          setTimeout(()=>{
            if(!this.closed&&this.peer===peer&&peer.disconnected&&!peer.destroyed){
              try{peer.reconnect();}catch{}
            }
          },600*this.reconnects);
          return;
        }
        this.directUnavailable();
      });
    }catch{
      this.directUnavailable();
    }
  }

  directUnavailable(reason=serviceError){
    if(this.closed||this.hasLiveLinks())return;
    this.directFailed=true;
    if(this.host){
      // Signalling can fail before the relay finishes its own handshake.
      // Keep the original overall timeout while either route is still viable.
      if(this.standbyRelay)return;
      if(this.relayFactory&&this.phase==='waiting'){
        if(this.until===Infinity)this.until=this.now()+22000;
        this.openHostRelay();
        if(this.standbyRelay)return;
      }
    }else if(this.relayFactory){
      if(!this.relayFallbackUsed)this.switchToRelay();
      return;
    }
    this.fail(reason);
  }

  hasLiveLinks(){
    if(!this.host)return this.isConnOpen(this.conn);
    for(const g of this.guests.values())if(this.isConnOpen(g.conn))return true;
    return false;
  }

  // Only peers which both opted into direct connections exchange ICE data.
  openFast(entry){
    if(!this.direct)return null;
    return this.direct({host:this.host,config:this.config,now:this.now,
      signal:sdp=>{if(!this.closed){
        if(entry)this.sendToGuest(entry,'shortcut',{sdp});
        else this.send('shortcut',{sdp});
      }},
      receive:m=>entry?this.receiveFromGuest(entry,m):this.receiveOnGuest(m)
    });
  }

  network(){
    const links=this.host?this.welcomedGuests():[this];
    let direct=0,rtt=null,guangzhou=0;
    for(const link of links){
      const fast=link.fast?.rtt;
      const active=fast!=null&&fast<(link.rtt??600);
      if(link.transport==='p2p'||active)direct++;
      else if(link.conn?.isGuangzhou)guangzhou++;
      const ms=active?fast:link.rtt;
      if(ms!=null)rtt=Math.max(rtt||0,ms);
    }
    const label=this.transport==='p2p'?'直连':!direct?(guangzhou&&guangzhou===links.length?'广州中继':guangzhou?'混合':'中继'):direct===links.length?'直连加速':'混合';
    return {label,rtt};
  }

  syncPrimaryHostConn(){
    if(!this.host)return;
    const first=this.guests.get(1)||[...this.guests.values()][0]||null;
    this.conn=first?first.conn:null;
    const rtts=[...this.guests.values()].map(g=>g.rtt).filter(Number.isFinite);
    this.rtt=rtts.length?Math.round(Math.max(...rtts)):null;
    const anyRelay=[...this.guests.values()].some(g=>g.transport==='relay');
    this.transport=anyRelay?'relay':'p2p';
  }

  resume(){
    if(this.closed)return;
    if(this.peer?.disconnected&&!this.peer.destroyed&&typeof this.peer.reconnect==='function'){
      try{this.peer.reconnect();}catch{}
    }
    if(this.canOpenRelay()){
      this.openHostRelay();
    }
  }

  canOpenRelay(){
    return !this.closed&&this.host&&['waiting','lobby','result'].includes(this.phase)&&
      this.guests.size<this.capacity()-1&&this.relayFactory&&!this.standbyRelay&&this.now()>=this.relayRetryAt;
  }

  openHostRelay(){
    if(this.closed||this.standbyRelay)return;
    const lost=()=>{
      this.standbyRelay=null;
      this.relayRetryAt=this.now()+4000;
      if(this.closed||this.hasLiveLinks())return;
      if(this.directFailed&&this.phase==='connecting')this.fail(serviceError);
      else if(this.phase==='waiting'&&(this.directFailed||this.peer?.disconnected)&&this.until===Infinity){
        this.until=this.now()+22000;
      }
    };
    try{
      const r=this.standbyRelay=this.relayFactory({host:true,code:this.code});
      r.on('open',()=>{
        if(this.closed||this.standbyRelay!==r)return;
        this.relayRetryAt=0;
        if(this.phase==='connecting'){this.phase='waiting';this.until=Infinity;this.change();}
        else if(this.phase==='waiting'&&!this.guests.size)this.until=Infinity;
      });
      // Multi-peer virtual connections from MqttRelayConn
      r.on('connection',vconn=>{
        if(this.closed||this.standbyRelay!==r)return;
        this.acceptIncomingOnHost(vconn,'relay');
      });
      // 1-to-1 fallback for simple mock relay streams that emit 'data' directly without 'connection'
      r.on('data',packet=>{
        if(this.closed)return;
        for(const g of this.guests.values()){
          if(g.conn===r){this.receiveFromGuest(g,packet);return;}
        }
        if(packet?.kind==='relay-join'){
          if(!this.canHostAccept('relay')){
            try{r.send({kind:'full'});}catch{}
            return;
          }
          this.standbyRelay=null;
          const entry=this.acceptIncomingOnHost(r,'relay',true);
          if(entry)this.receiveFromGuest(entry,packet);
        }
      });
      r.on('error',()=>{if(this.standbyRelay===r)lost();});
      r.on('close',()=>{if(this.standbyRelay===r)lost();});
    }catch{lost();}
  }

  canHostAccept(transport){
    if(!this.host||this.closed||!['waiting','lobby','result'].includes(this.phase))return false;
    // Preserve concurrent negotiations. A completed relay fallback can reclaim
    // the last slot from a direct link that has never opened, not a live player.
    if(transport==='relay'&&this.guests.size>=this.capacity()-1){
      const pending=[...this.guests.values()].find(g=>g.transport==='p2p'&&!g.opened&&!g.welcomed&&!this.isConnOpen(g.conn));
      if(pending)this.handleGuestDrop(pending,dropped);
    }
    return this.guests.size<this.capacity()-1;
  }

  nextFreeSlot(){
    const maxGuests=this.capacity()-1;
    for(let s=1;s<=maxGuests;s++){
      if(!this.guests.has(s))return s;
    }
    return null;
  }

  acceptIncomingOnHost(conn,transport,alreadyOpen=false){
    if(!this.canHostAccept(transport)){
      conn.on?.('error',()=>{});
      const sendFull=()=>{try{conn.send({kind:'full'});}catch{}setTimeout(()=>conn.close?.(),500);};
      if(this.isConnOpen(conn)||alreadyOpen)sendFull();
      else conn.on?.('open',sendFull);
      return null;
    }
    const slot=this.nextFreeSlot();
    if(!slot){conn.close?.();return null;}
    const entry={
      slot,conn,transport,welcomed:false,opened:false,joinedAt:this.now(),
      name:'',paint:null,ready:false,loaded:false,
      finish:null,drift:0,frames:[],pings:[],best:null,rtt:null,
      lastHeard:this.now(),outbox:[]
    };
    this.guests.set(slot,entry);
    this.syncPrimaryHostConn();
    if(this.phase==='waiting')this.until=Infinity;

    const onOpen=()=>{
      if(entry.opened||this.closed||this.guests.get(slot)!==entry)return;
      entry.opened=true;
      entry.lastHeard=this.now();
      this.flushGuestOutbox(entry);
      this.sendToGuest(entry,'offer',{
        setup:this.setup,revision:this.revision,paint:this.paint,name:this.name,
        slot,roster:this.serializeRoster()
      });
      this.pingGuest(entry);
    };
    const onBroken=()=>{
      if(this.closed||this.guests.get(slot)!==entry)return;
      this.handleGuestDrop(entry,dropped);
    };
    conn.on('open',onOpen);
    conn.on('data',packet=>{
      if(this.guests.get(slot)!==entry)return;
      if(!entry.opened&&this.isConnOpen(conn))onOpen();
      this.receiveFromGuest(entry,packet);
    });
    conn.on('close',onBroken);
    conn.on('error',onBroken);
    if(alreadyOpen||this.isConnOpen(conn))onOpen();
    return entry;
  }

  handleGuestDrop(entry,reason){
    if(this.closed||this.guests.get(entry.slot)!==entry)return;
    const wasWelcomed=entry.welcomed;
    entry.fast?.close();
    this.guests.delete(entry.slot);
    try{entry.conn?.close?.();}catch{}
    this.syncPrimaryHostConn();

    // Unwelcomed failed handshake attempt: stay waiting/lobby without tearing down room
    if(!wasWelcomed){
      if(this.guests.size===0&&this.phase==='waiting')this.until=Infinity;
      return;
    }
    const leftName=this.displayName(entry.slot,entry.name);
    if(!this.welcomedGuests().length){
      // A pending handshake must not keep an empty race alive.
      this.fail(reason==='leave'?'好友已离开房间。':reason);
      return;
    }
    // Party room still has other live human players!
    this.activeSlots=this.activeSlots.filter(s=>s!==entry.slot);
    this.broadcastRoster();
    this.onEvent?.({type:'peer-left',slot:entry.slot,name:leftName});
    if(this.phase==='loading')this.syncGrid();
    else if(this.phase==='racing'){
      if(this.allHumansFinished())return this.settle();
      this.refreshDeadline();
    }
    else if(['lobby','result'].includes(this.phase))this.maybeLoad();
    this.change();
  }

  switchToRelay(){
    if(this.closed||this.host||this.relayFallbackUsed||!this.relayFactory||this.isConnOpen())return;
    this.relayFallbackUsed=true;
    this.onEvent?.({type:'relay-connecting'});
    this.relayAt=Infinity;
    this.detachPending();
    const oldPeer=this.peer;this.peer=null;
    try{oldPeer?.destroy();}catch{}
    this.until=this.now()+24000;
    try{
      const r=this.relayFactory({host:false,code:this.code});
      this.attachGuestLink(r,'relay');
    }catch{this.fail(connectError);}
  }

  detachPending(){
    const old=this.conn;
    this.conn=null;
    this.outbox=[];
    if(!old)return;
    try{old.close?.();}catch{}
  }

  isConnOpen(c=this.conn){
    return Boolean(c&&(c.open||c.dataChannel?.readyState==='open'));
  }

  attachGuestLink(conn,transport){
    if(!conn)return this.fail(connectError);
    this.conn=conn;
    this.transport=transport;
    this.outbox=[];
    this.until=this.now()+(transport==='relay'?24000:20000);
    let opened=false;
    const onOpen=()=>{
      if(opened||this.closed||this.conn!==conn)return;
      opened=true;
      this.relayAt=Infinity;
      this.lastHeard=this.now();
      this.flushOutbox();
      if(transport==='relay')this.send('relay-join',{name:this.name,paint:this.paint});
      else this.ping();
    };
    const onBroken=()=>{
      if(this.closed||this.conn!==conn)return;
      if(this.phase==='connecting'&&transport==='p2p'&&this.relayFactory&&!this.relayFallbackUsed){
        this.detachPending();this.switchToRelay();return;
      }
      this.fail(this.phase==='connecting'?connectError:dropped);
    };
    conn.on('open',onOpen);
    conn.on('data',packet=>{
      if(this.conn!==conn)return;
      if(!opened&&this.isConnOpen(conn))onOpen();
      this.receiveOnGuest(packet);
    });
    conn.on('close',onBroken);
    conn.on('error',onBroken);
    if(this.isConnOpen(conn))onOpen();
  }

  flushGuestOutbox(entry){
    if(!entry.outbox.length||!this.isConnOpen(entry.conn))return;
    const pending=entry.outbox;entry.outbox=[];
    for(const item of pending){
      if(!this.sendToGuest(entry,item.kind,item.fields))return;
    }
  }
  flushOutbox(){
    if(!this.outbox.length||!this.isConnOpen())return;
    const pending=this.outbox;this.outbox=[];
    for(const item of pending){
      if(!this.send(item.kind,item.fields))return;
    }
  }

  sendToGuest(entry,kind,fields={}){
    if(this.closed)return false;
    if(!entry?.conn){this.handleGuestDrop(entry,dropped);return false;}
    if(!this.isConnOpen(entry.conn)){
      if(!entry.welcomed||this.phase==='waiting'||this.phase==='connecting'){
        if(entry.outbox.length<16)entry.outbox.push({kind,fields});
        return true;
      }
      this.handleGuestDrop(entry,dropped);return false;
    }
    try{entry.conn.send({kind,round:this.round,...fields});return true;}
    catch{this.handleGuestDrop(entry,dropped);return false;}
  }

  broadcast(kind,fields={},excludeSlot=null){
    let ok=true;
    for(const g of [...this.guests.values()]){
      if(g.slot===excludeSlot||!g.welcomed)continue;
      if(!this.sendToGuest(g,kind,fields))ok=false;
    }
    return ok;
  }

  // Send helper: on Guest sends to Host; on Host broadcasts to all welcomed guests (or primary pending guest)
  send(kind,fields={}){
    if(this.closed)return false;
    if(this.host){
      const targets=this.welcomedGuests();
      const list=targets.length?targets:[...this.guests.values()];
      if(!list.length){this.fail(dropped);return false;}
      let ok=true;
      for(const g of list)if(!this.sendToGuest(g,kind,fields))ok=false;
      return !this.closed&&ok;
    }
    if(!this.conn){this.fail(dropped);return false;}
    if(!this.isConnOpen()){
      if(this.phase==='connecting'||this.phase==='waiting'){
        if(this.outbox.length<16)this.outbox.push({kind,fields});
        return true;
      }
      this.fail(dropped);return false;
    }
    try{this.conn.send({kind,round:this.round,...fields});return true;}
    catch{this.fail(dropped);return false;}
  }

  pingGuest(entry){
    const sent=this.now();
    entry.pings.push(sent);if(entry.pings.length>6)entry.pings.shift();
    this.sendToGuest(entry,'ping',{sent});
  }
  ping(){
    if(this.host){
      for(const g of this.guests.values())if(this.isConnOpen(g.conn))this.pingGuest(g);
      return;
    }
    const sent=this.now();
    this.pings.push(sent);if(this.pings.length>6)this.pings.shift();
    this.send('ping',{sent});
  }

  tick(){
    if(this.closed)return;
    const now=this.now();
    // Self-heal Host's standby relay listener if closed while slots remain open
    if(this.canOpenRelay())this.openHostRelay();
    if(!this.host&&this.phase==='connecting'&&!this.isConnOpen()&&now>=this.relayAt){
      this.switchToRelay();return;
    }
    if(now>this.until)return this.fail(this.phase==='loading'?'赛道加载超时，请重新建房。':this.host?serviceError:connectError);

    if(this.host){
      const timeout=this.phase==='loading'?35000:14000;
      for(const g of [...this.guests.values()]){
        if(!g.welcomed&&now-g.joinedAt>14000){
          this.handleGuestDrop(g,dropped);
          continue;
        }
        if(!this.isConnOpen(g.conn))continue;
        if(g.lastHeard!=null&&now-g.lastHeard>timeout){
          this.handleGuestDrop(g,dropped);
          if(this.closed)return;
          continue;
        }
        this.pingGuest(g);
      }
      if(this.phase==='racing'&&this.deadline&&now>=this.deadline)this.settle();
      return;
    }

    if(!this.isConnOpen())return;
    if(this.lastHeard!=null&&now-this.lastHeard>(this.phase==='loading'?35000:14000))return this.fail(dropped);
    if(this.transport==='relay'&&this.phase==='connecting'){
      this.relayJoinTries=(this.relayJoinTries||0)+1;
      if(this.relayJoinTries%6===0&&typeof this.conn?.hopBroker==='function')this.conn.hopBroker();
      else this.send('relay-join',{name:this.name,paint:this.paint});
    }else this.ping();
  }

  serializeRoster(){
    return this.roster().map(p=>({
      slot:p.slot,name:p.name,paint:p.paint,ready:Boolean(p.ready)
    }));
  }
  broadcastRoster(resetReady=false){
    if(!this.host)return;
    this.broadcast('roster',{roster:this.serializeRoster(),resetReady,revision:this.revision});
  }
  applyRosterOnGuest(list){
    if(!Array.isArray(list))return;
    const seen=new Set();
    for(const item of list){
      if(!item||!Number.isInteger(item.slot)||item.slot<0||item.slot>3||item.slot===this.slot)continue;
      seen.add(item.slot);
      const prev=this.opponents.get(item.slot);
      const entry=prev||{slot:item.slot,name:'',paint:null,ready:false,finish:null,drift:0,frames:[]};
      entry.name=readDriverName(item.name,'');
      entry.paint=readPaint(item.paint);
      entry.ready=Boolean(item.ready);
      this.opponents.set(item.slot,entry);
      if(!prev&&this.phase!=='connecting'){
        this.onEvent?.({type:'peer-joined',slot:item.slot,name:this.displayName(item.slot,entry.name)});
      }
    }
    for(const [slot,old] of [...this.opponents.entries()]){
      if(!seen.has(slot)){
        this.opponents.delete(slot);
        this.activeSlots=this.activeSlots.filter(s=>s!==slot);
        this.onEvent?.({type:'peer-left',slot,name:this.displayName(slot,old.name)});
      }
    }
  }

  // Backward-compatible direct receive(m) entrypoint used by unit tests
  receive(m){
    if(this.host){
      const first=this.primaryPeer();
      if(first)this.receiveFromGuest(first,m);
    }else{
      this.receiveOnGuest(m);
    }
  }

  receiveFromGuest(entry,m){
    if(this.closed||!m||typeof m!=='object'||this.guests.get(entry.slot)!==entry)return;
    const now=this.now();
    entry.lastHeard=now;
    if(m.kind==='leave'){this.handleGuestDrop(entry,'leave');return;}
    if(m.kind==='ping'&&Number.isFinite(m.sent)){
      this.sendToGuest(entry,'pong',{sent:m.sent,at:now});return;
    }
    if(m.kind==='pong'&&entry.pings.includes(m.sent)&&Number.isFinite(m.at)){
      const rtt=now-m.sent;
      if(!finite(rtt,0,10000))return;
      if(!entry.best||rtt<entry.best.rtt||now-entry.best.at>15000){
        entry.best={rtt,offset:m.at-(m.sent+now)/2,at:now};
      }
      entry.rtt=Math.round(rtt);
      this.syncPrimaryHostConn();
      this.maybeGo();
      return;
    }
    if(m.kind==='relay-join'&&!entry.welcomed){
      if(m.paint)entry.paint=readPaint(m.paint);
      if(m.name)entry.name=readDriverName(m.name,'');
      this.sendToGuest(entry,'offer',{
        setup:this.setup,revision:this.revision,paint:this.paint,name:this.name,
        slot:entry.slot,roster:this.serializeRoster()
      });
      this.pingGuest(entry);
      return;
    }
    if(m.kind==='hello'&&!entry.welcomed){
      // The current drivers may have started while the offer was in flight.
      if(!['waiting','lobby','result'].includes(this.phase)||this.playerCount()>=this.capacity()||m.round!==this.round){
        this.sendToGuest(entry,'full');
        this.handleGuestDrop(entry,dropped);
        return;
      }
      const needsSetup=m.revision!==this.revision;
      entry.welcomed=true;
      entry.revisionAware=Number.isSafeInteger(m.revision);
      entry.trials=m.trials===true;
      entry.paint=readPaint(m.paint);
      entry.name=readDriverName(m.name,'');
      entry.ready=false;
      const resetReady=this.phase==='lobby'||this.phase==='result';
      if(resetReady){
        // A ready packet for the previous roster cannot start this grid.
        this.revision++;
        this.mine=false;
        for(const g of this.guests.values())g.ready=false;
      }
      // Close standby relay only if room is strictly 2-player and now full over P2P
      if(this.capacity()===2&&entry.transport==='p2p'&&this.standbyRelay){
        try{this.standbyRelay.close();}catch{}
        this.standbyRelay=null;
      }
      if(this.phase==='waiting')this.phase='lobby';
      this.until=Infinity;
      this.syncPrimaryHostConn();
      // A host may have edited the next race between offer and hello.
      if(needsSetup){
        this.sendToGuest(entry,'setup',{setup:this.setup,revision:this.revision});
      }
      this.broadcastRoster(resetReady);
      if(m.direct===true&&entry.transport==='relay')entry.fast=this.openFast(entry);
      this.onEvent?.({type:'peer-joined',slot:entry.slot,name:this.displayName(entry.slot,entry.name)});
      this.change();
      return;
    }
    if(!entry.welcomed)return;
    if(m.kind==='shortcut'){entry.fast?.accept(m.sdp);return;}

    if(m.kind==='emote'&&typeof m.id==='string'&&Object.hasOwn(emoteMap,m.id)&&['lobby','result','racing'].includes(this.phase)){
      const sender=this.displayName(entry.slot,entry.name);
      this.lastEmote={from:'them',slot:entry.slot,name:sender,id:m.id,text:emoteMap[m.id],at:now};
      this.broadcast('emote',{id:m.id,slot:entry.slot,name:sender},entry.slot);
      this.onEvent?.({type:'emote',from:'them',slot:entry.slot,name:sender,id:m.id,text:emoteMap[m.id]});
      return;
    }
    if(m.kind==='horn'&&this.phase==='racing'){
      this.broadcast('horn',{slot:entry.slot},entry.slot);
      this.onEvent?.({type:'horn',slot:entry.slot});
      return;
    }
    if(m.round!==this.round)return;
    if(m.kind==='ready'&&['lobby','result'].includes(this.phase)){
      if((entry.revisionAware||m.revision!=null)&&m.revision!==this.revision)return;
      entry.ready=true;
      this.broadcast('ready',{slot:entry.slot,revision:this.revision},entry.slot);
      this.change();
      this.maybeLoad();
      return;
    }
    if(m.kind==='loaded'&&this.phase==='loading'&&!entry.loaded){
      entry.loaded=true;
      this.syncGrid();
      return;
    }
    if(this.phase!=='racing')return;
    if(m.kind==='duel-use'&&this.play&&!this.anyHumanFinished()){
      usePower(this.play,1,m.token,this.seconds(),e=>this.publishPlay(e),this.inputGrace(),m.pressed);return;
    }
    if(m.kind==='pose'&&entry.finish==null){
      const p=unpackPose(m.p,this.total),prev=entry.frames.at(-1);
      if(!p||!prev||p.t<=prev.t||p.t>this.seconds()+1||Math.abs(p.s-prev.s)>135*(p.t-prev.t)+7)return;
      entry.frames.push(p);
      if(entry.frames.length>20)entry.frames.shift();
      this.checkContacts();
      // Relay pose to other guests in 3-4 player party rooms
      this.sendTelemetry('pose',{slot:entry.slot,p:m.p},entry.slot);
      return;
    }
    if(m.kind==='trial-marks'&&entry.finish==null&&this.seconds()>=0){
      if(acceptMarks(this.trial,entry.slot,m.marks,this.seconds(),this.total))
        this.broadcast('trial-marks',{slot:entry.slot,marks:m.marks},entry.slot);
      return;
    }
    if(m.kind==='score'&&entry.finish==null&&Number.isSafeInteger(m.drift)&&finite(m.drift,0,999999)){
      entry.drift=m.drift;
      this.sendTelemetry('score',{slot:entry.slot,drift:m.drift},entry.slot);
      return;
    }
    if(m.kind==='finish'&&entry.finish==null&&this.validTime(m.time)){
      if(this.trial&&!acceptMarks(this.trial,entry.slot,m.marks,this.seconds(),this.total,m.time))return;
      entry.finish=m.time;
      if(Number.isSafeInteger(m.drift)&&finite(m.drift,0,999999))entry.drift=m.drift;
      const payload=this.setup?.rule==='drift'
        ?{slot:entry.slot,time:m.time,drift:entry.drift}
        :{slot:entry.slot,time:m.time};
      if(this.trial)payload.marks=this.trial.marks[entry.slot];
      this.broadcast('finish',payload,entry.slot);
      this.checkFinish();
    }
  }

  receiveOnGuest(m){
    if(this.closed||!m||typeof m!=='object')return;
    const now=this.now();
    this.lastHeard=now;
    if(m.kind==='leave')return this.fail('房主已解散房间。');
    if((this.phase==='connecting'||this.awaitingRoster)&&m.kind==='full')return this.fail('房间已满或比赛已开始，请联系房主。');
    if(m.kind==='ping'&&Number.isFinite(m.sent)){
      this.send('pong',{sent:m.sent,at:now});return;
    }
    if(m.kind==='pong'&&this.pings.includes(m.sent)&&Number.isFinite(m.at)){
      const rtt=now-m.sent;
      if(!finite(rtt,0,10000))return;
      if(!this.best||rtt<this.best.rtt||now-this.best.at>15000){
        this.best={rtt,offset:m.at-(m.sent+now)/2,at:now};
      }
      this.rtt=Math.round(rtt);
      return;
    }
    if(m.kind==='shortcut'){this.fast?.accept(m.sdp);return;}
    if(m.kind==='offer'&&this.phase==='connecting'){
      if(!Number.isSafeInteger(m.round)||m.round<0||m.round>=Number.MAX_SAFE_INTEGER)return;
      this.round=m.round;
      this.revision=Number.isSafeInteger(m.revision)&&m.revision>=0?m.revision:0;
      this.setup=readSetup(m.setup);
      if(!this.setup)return this.fail('赛道、车型或玩法不兼容，请更新游戏资源后重新加入。');
      if(Number.isInteger(m.slot)&&m.slot>=1&&m.slot<=3)this.slot=m.slot;
      if(Array.isArray(m.roster))this.applyRosterOnGuest(m.roster);
      else{
        this.opponents.set(0,{
          slot:0,name:readDriverName(m.name,''),paint:readPaint(m.paint),
          ready:false,finish:null,drift:0,frames:[]
        });
      }
      // An offer describes the previous grid. Only enable Ready once the
      // host has accepted this slot and confirmed the latest revision.
      this.awaitingRoster=Number.isSafeInteger(m.revision);
      if(this.transport==='relay')this.fast=this.openFast(null);
      if(!this.send('hello',{paint:this.paint,name:this.name,revision:this.revision,direct:!!this.fast,trials:true}))return;
      this.phase='lobby';this.until=Infinity;this.relayAt=Infinity;this.change();return;
    }
    if(m.kind==='roster'&&Array.isArray(m.roster)&&['lobby','result','racing','loading'].includes(this.phase)){
      const beforeReady=this.theirs;
      if(m.round!==this.round)return;
      if(m.revision!=null){
        if(!Number.isSafeInteger(m.revision)||m.revision<this.revision)return;
        if(m.resetReady)this.revision=m.revision;
      }
      if(this.awaitingRoster){
        if(!m.roster.some(p=>p?.slot===this.slot))return;
        this.awaitingRoster=false;
      }
      this.applyRosterOnGuest(m.roster);
      if(this.phase==='racing')this.refreshDeadline();
      if(m.resetReady&&['lobby','result'].includes(this.phase))this.mine=false;
      if(['lobby','result'].includes(this.phase)||this.theirs!==beforeReady)this.change();
      return;
    }
    if(m.kind==='emote'&&typeof m.id==='string'&&Object.hasOwn(emoteMap,m.id)&&['lobby','result','racing'].includes(this.phase)){
      const slot=Number.isInteger(m.slot)?m.slot:0;
      const peer=this.opponents.get(slot);
      const sender=this.displayName(slot,m.name||peer?.name);
      this.lastEmote={from:'them',slot,name:sender,id:m.id,text:emoteMap[m.id],at:now};
      this.onEvent?.({type:'emote',from:'them',slot,name:sender,id:m.id,text:emoteMap[m.id]});
      return;
    }
    if(m.kind==='horn'&&this.phase==='racing'){
      const slot=Number.isInteger(m.slot)?m.slot:0;
      this.onEvent?.({type:'horn',slot});
      return;
    }
    if(m.kind==='setup'&&['lobby','result'].includes(this.phase)){
      const next=readSetup(m.setup);
      if(!next||m.round!==this.round)return;
      if(m.revision!=null){
        if(!Number.isSafeInteger(m.revision)||m.revision<=this.revision)return;
        this.revision=m.revision;
      }
      this.setup=next;
      this.mine=this.theirs=false;
      this.onEvent?.({type:'setup',setup:next});
      this.change();
      return;
    }
    if(m.round!==this.round)return;
    if((m.kind==='ready'||m.kind==='load')&&m.revision!=null&&m.revision!==this.revision)return;
    if(m.kind==='ready'&&['lobby','result'].includes(this.phase)){
      const slot=Number.isInteger(m.slot)?m.slot:0;
      const peer=this.opponents.get(slot);
      if(peer)peer.ready=true;
      this._theirs=true;
      this.change();
      return;
    }
    if(m.kind==='load'&&this.mine&&['lobby','result'].includes(this.phase)){
      this.theirs=true;
      if(Array.isArray(m.slots)&&m.slots.every(s=>Number.isInteger(s)&&s>=0&&s<=3)){
        this.activeSlots=m.slots;
      }
      this.load();return;
    }
    if(m.kind==='go'&&this.localLoaded&&this.phase==='loading'&&finite(m.at,now-3000,now+6000)){
      this.go(m.at);return;
    }
    if(this.phase!=='racing')return;
    if(m.kind==='contact'){
      this.receiveContact(m.hit);
      return;
    }
    if(m.kind==='duel-event'&&this.play){
      const e=m.event;
      if(e&&e.t<=this.seconds()+1&&applyEvent(this.play,e)){
        this.onEvent?.({type:'play',event:e});
      }
      return;
    }
    if(m.kind==='pose'){
      const slot=Number.isInteger(m.slot)?m.slot:0;
      const peer=this.opponents.get(slot);
      if(!peer||peer.finish!=null)return;
      const p=unpackPose(m.p,this.total),prev=peer.frames.at(-1);
      if(!p||!prev||p.t<=prev.t||p.t>this.seconds()+1||Math.abs(p.s-prev.s)>135*(p.t-prev.t)+7)return;
      peer.frames.push(p);
      if(peer.frames.length>20)peer.frames.shift();
      return;
    }
    if(m.kind==='ai'&&Array.isArray(m.cars)&&Number.isSafeInteger(m.t)){
      const count=this.aiCount();
      if(m.cars.length!==count)return;
      for(let i=0;i<count;i++){
        const pose=unpackAiPose(m.t,m.cars[i],this.total,i);
        if(!pose)continue;
        const stream=this.aiStreams[i]??=[];
        const prev=stream.at(-1);
        if(prev&&pose.t<=prev.t)continue;
        stream.push(pose);
        if(stream.length>18)stream.shift();
        if(pose.finish!=null&&this.aiResults[i]==null)this.aiResults[i]=pose.finish;
      }
      return;
    }
    if(m.kind==='trial-marks'){
      const p=this.opponents.get(m.slot);
      if(p&&p.finish==null)acceptMarks(this.trial,m.slot,m.marks,this.seconds(),this.total);
      return;
    }
    if(m.kind==='score'&&Number.isSafeInteger(m.drift)&&finite(m.drift,0,999999)){
      const slot=Number.isInteger(m.slot)?m.slot:0;
      const peer=this.opponents.get(slot);
      if(peer&&peer.finish==null)peer.drift=m.drift;
      return;
    }
    if(m.kind==='finish'&&this.validTime(m.time)){
      const slot=Number.isInteger(m.slot)?m.slot:0;
      const peer=this.opponents.get(slot);
      if(peer&&peer.finish==null){
        if(this.trial&&!acceptMarks(this.trial,slot,m.marks,this.seconds(),this.total,m.time))return;
        peer.finish=m.time;
        if(Number.isSafeInteger(m.drift)&&finite(m.drift,0,999999))peer.drift=m.drift;
        this.checkFinish();
      }
      return;
    }
    if(m.kind==='result'){
      const hostPeer=this.opponents.get(0);
      const expectedHost=hostPeer?hostPeer.finish:null;
      if(m.host!==expectedHost||m.guest===undefined)return;
      const anyFin=[m.host,m.guest,...(Array.isArray(m.standings)?m.standings.map(s=>s?.finish):[])].filter(Number.isFinite);
      const firstFin=anyFin.length?Math.min(...anyFin):null;
      if((m.host===null||m.guest===null)&&(!this.deadline||(firstFin!=null&&this.seconds()<firstFin+29)))return;
      if(m.host!=null&&!this.validTime(m.host)||m.guest!=null&&m.guest!==this.localFinish)return;
      if(m.host==null&&m.guest==null&&!anyFin.length)return;
      // A guest may have crossed one more gate after the host closed scoring.
      // Only trim unconfirmed local marks, never accept replacement values.
      if(this.trial&&m.guest===null&&Number.isInteger(m.counted)&&m.counted>=0){
        this.trial.marks[this.slot]=this.trial.marks[this.slot].slice(0,m.counted);
      }
      this.localFinish=m.guest;
      if(hostPeer)hostPeer.finish=m.host;
      if(hostPeer&&Number.isSafeInteger(m.hostDrift)&&finite(m.hostDrift,0,999999))hostPeer.drift=m.hostDrift;
      if(Number.isSafeInteger(m.guestDrift)&&finite(m.guestDrift,0,999999))this.localDrift=m.guestDrift;
      if(Array.isArray(m.standings)){
        for(const row of m.standings){
          if(!row||!Number.isInteger(row.slot)||row.slot===this.slot||row.slot===0)continue;
          const p=this.opponents.get(row.slot);
          if(!p)continue;
          if(row.finish===null||this.validTime(row.finish))p.finish=row.finish;
          if(Number.isSafeInteger(row.drift)&&finite(row.drift,0,999999))p.drift=row.drift;
        }
      }
      if(Array.isArray(m.aiStandings)){
        this.aiResults=m.aiStandings.slice(0,this.aiCount()).map(t=>Number.isFinite(t)&&t>0?t:null);
      }
      this.result();
    }
  }

  supportsRule(rule){
    return !(isTrial(rule)||rule==='bomb')||this.welcomedGuests().every(g=>g.trials);
  }

  updateSetup(nextSetup){
    if(!this.host||this.closed||!['lobby','result'].includes(this.phase))return false;
    const valid=readSetup(nextSetup);
    if(!valid||!this.supportsRule(valid.rule))return false;
    if((valid.maxPlayers||2)<this.playerCount())return false;
    this.setup=valid;
    this.mine=this.theirs=false;
    this.revision++;
    if(!this.send('setup',{setup:valid,revision:this.revision}))return false;
    this.broadcastRoster();
    this.change();
    return true;
  }

  emote(id){
    if(this.closed||!Object.hasOwn(emoteMap,id)||!['lobby','result','racing'].includes(this.phase))return false;
    const now=this.now();
    if(now-this.lastEmoteSent<900)return false;
    this.lastEmoteSent=now;
    const sender=this.displayName(this.slot,this.name);
    this.lastEmote={from:'me',slot:this.slot,name:sender,id,text:emoteMap[id],at:now};
    if(!this.send('emote',{id,slot:this.slot,name:sender}))return false;
    this.onEvent?.({type:'emote',from:'me',slot:this.slot,name:sender,id,text:emoteMap[id]});
    return true;
  }

  horn(){
    if(this.closed||this.phase!=='racing')return false;
    const now=this.now();
    if(now-this.lastHornSent<1000)return false;
    this.lastHornSent=now;
    return this.send('horn',{slot:this.slot});
  }

  score(driftPoints){
    if(this.closed||this.phase!=='racing'||this.localFinish!=null)return;
    const val=Math.max(0,Math.round(driftPoints||0));
    this.localDrift=val;
    const now=this.now();
    if(now-this.lastScoreSent<250)return;
    this.lastScoreSent=now;
    if(this.host){
      this.sendTelemetry('score',{slot:0,drift:val});
      return;
    }
    if(this.conn?.dataChannel?.bufferedAmount>8192||this.conn?.bufferSize>0)return;
    if(!this.fast?.send({kind:'score',round:this.round,slot:this.slot,drift:val},this.rtt))this.send('score',{slot:this.slot,drift:val});
  }

  ready(){
    if(this.closed||this.awaitingRoster||this.mine||!['lobby','result'].includes(this.phase))return;
    this.mine=true;
    if(this.send('ready',{slot:this.slot,revision:this.revision})){
      this.change();
      this.maybeLoad();
    }
  }

  maybeLoad(){
    if(!this.host||!this.mine||!this.theirs||this.closed||!['lobby','result'].includes(this.phase))return;
    const slots=[0,...this.welcomedGuests().map(g=>g.slot)].sort((a,b)=>a-b);
    this.activeSlots=slots;
    const payload={slots,revision:this.revision};
    if(this.send('load',payload))this.load();
  }

  load(){
    this.round++;
    this.phase='loading';this.until=this.now()+35000;
    this.localLoaded=false;this.deadline=0;
    this.localFinish=null;
    this.localDrift=0;
    this.lastScoreSent=0;
    this.nextAiSend=0;
    this.best=null;this.pings=[];
    this.finalBoard=[];this.lastResult=null;
    if(!this.activeSlots.length)this.activeSlots=this.roster().map(r=>r.slot);
    this.gridSize=this.activeSlots.length;
    const route=ROUTES[this.setup.route];
    this.total=this.setup.mode==='full'?route.length:route.sprint;
    this.play=newPlay(this.setup.rule,this.round,this.total,this.setup.vehicle);
    this.trial=newTrial(this.setup.rule);
    this.contactPairs=new Map();
    this.lastContactTimes=new Map();

    const list=this.host?this.racingGuests():[...this.opponents.values()];
    for(const p of list){
      p.loaded=false;p.finish=null;p.drift=0;
      if(p.pings)p.pings=[];
      if('best' in p)p.best=null;
      const lane=this.slotGridLane(p.slot);
      p.frames=[unpackPose([0,0,Math.round(lane*100),0,0,0,0,0,0,0],this.total)];
    }
    const nAi=this.aiCount();
    this.aiStreams=Array.from({length:nAi},(_,i)=>{
      const s=(i+1)*6.5,lane=i%2?2.25:-2.25;
      return [unpackAiPose(0,[Math.round(s*100),Math.round(lane*100),0,0,0,-1],this.total,i)];
    });
    this.aiResults=Array(nAi).fill(null);
    this.history=[{t:0,s:0,lane:this.myGridLane(),h:0,v:0}];
    this.nextSend=0;
    const failed=error=>{console.error(error);this.fail('赛道加载失败，请回车库重新尝试。');};
    try{
      const firstFrame=this.prepare(this.setup);
      this.change();
      if(firstFrame?.then)firstFrame.then(()=>this.gridReady(),failed);
      else this.gridReady();
    }catch(error){failed(error);}
  }

  gridReady(){
    if(this.closed||this.phase!=='loading')return;
    this.localLoaded=true;
    if(this.host)this.syncGrid();
    else this.send('loaded');
  }

  syncGrid(){
    if(!this.host||!this.localLoaded||!this.otherLoaded)return;
    for(const g of this.racingGuests()){
      g.pings=[];g.best=null;
      this.pingGuest(g);
    }
  }

  maybeGo(){
    if(!this.host||this.phase!=='loading'||!this.localLoaded||!this.otherLoaded)return;
    const guests=this.racingGuests();
    if(!guests.length||guests.some(g=>!g.best))return;
    const maxRtt=Math.max(...guests.map(g=>g.best.rtt));
    const at=this.now()+Math.min(3200,650+2*maxRtt);
    for(const g of guests){
      if(!this.sendToGuest(g,'go',{at:at+g.best.offset}))return;
    }
    this.go(at);
  }

  go(start){
    this.start=start;this.phase='racing';this.until=Infinity;
    this.change();
  }

  seconds(){return (this.now()-this.start)/1000-3;}

  sampleFrames(frames,t){
    const displayTime=Math.max(0,t-.085);
    const coast=Math.max(.15,Math.min(.45,(this.rtt||0)/2000+.09));
    const pose=poseAt(frames,displayTime,this.total,coast);
    if(!pose)return null;
    const advance=Math.max(0,Math.min(t,frames.at(-1).t+coast)-displayTime);
    pose.s=Math.min(this.total,pose.s+pose.v*Math.cos(pose.h)*advance);
    // A coast at constant velocity lags an accelerating car and overshoots
    // under braking. Correct only recent, closely spaced samples. Never
    // extrapolate an entire lane change or feed this estimate into results.
    const last=frames.at(-1),prev=frames.at(-2);
    const span=last.t-prev?.t,age=Math.min(coast,t-last.t);
    if(age>0&&span>=.025&&span<=.16){
      const acc=Math.min(18,Math.max(-22,(last.v-prev.v)/span));
      const dx=Math.min(6,Math.max(-6,(last.lane-prev.lane)/span));
      pose.s=Math.min(this.total,pose.s+.5*acc*age*age);
      pose.lane=Math.min(8.8,Math.max(-8.8,pose.lane+dx*Math.min(age,.16)));
    }
    return pose;
  }
  sampleSlot(slot,t){
    const p=this.host?this.guests.get(slot):this.opponents.get(slot);
    return p?this.sampleFrames(p.frames,t):null;
  }
  sampleAi(idx,t){
    const stream=this.aiStreams[idx];
    return stream?this.sampleFrames(stream,t):null;
  }
  sample(t){
    const p=this.primaryPeer();
    return p?this.sampleFrames(p.frames,t):this.sampleFrames(this._primaryFrames,t);
  }

  receiveContact(hit){
    if(this.closed||this.phase!=='racing'||this.localFinish!=null||!hit)return;
    const {slot,t,nx,nz,closing}=hit;
    const other=this.host?this.guests.get(slot):this.opponents.get(slot);
    const now=this.seconds();
    if(!other||other.finish!=null||!finite(t,now-1.6,now+.35)||
      !finite(nx,-1,1)||!finite(nz,-1,1)||!finite(closing,0,70)||
      Math.abs(nx*nx+nz*nz-1)>.002||t<=(this.lastContactTimes.get(slot)??-1))return;
    this.lastContactTimes.set(slot,t);
    this.onEvent?.({type:'contact',hit:{slot,t,nx,nz,closing}});
  }

  // Use overlapping *recorded* history, including between two guests. Run
  // on packet arrival as well so guest pairs still collide after host finish.
  checkContacts(){
    if(!this.host||this.phase!=='racing'||contactMode(this.setup.rule)||!this.contactPairs)return;
    const now=this.seconds();
    if(now<=0)return;
    const drivers=this.racingGuests().filter(g=>g.finish==null);
    if(this.localFinish==null)drivers.unshift({slot:0,frames:this.history});
    for(let i=0;i<drivers.length;i++)for(let j=i+1;j<drivers.length;j++){
      const a=drivers[i],b=drivers[j];
      const t=Math.min(a.frames.at(-1)?.t,b.frames.at(-1)?.t);
      if(!finite(t,Math.max(.02,now-.85),now+.15)||t<a.frames[0].t||t<b.frames[0].t)continue;
      const key=a.slot*4+b.slot;
      const prev=this.contactPairs.get(key);
      if(prev&&t<=prev.t)continue;
      const p=poseAt(a.frames,t,this.total,0),q=poseAt(b.frames,t,this.total,0);
      const pair={x:q.lane-p.lane,z:q.s-p.s,t,ready:prev?.ready??0};
      this.contactPairs.set(key,pair);
      if(t<pair.ready)continue;
      const touch=carContact(p,q,VEHICLES[this.setup.vehicle],prev&&t-prev.t<=.25?prev:null);
      if(!touch)continue;
      // Sustained rubbing uses the previous impulse, not repeated hit awards.
      if(prev?.ready&&t-prev.ready<.48&&touch.closing<1.5)continue;
      pair.ready=t+.65;
      const sendHit=(driver,slot,sign)=>{
        const hit={slot,t,nx:sign*touch.nx,nz:sign*touch.nz,closing:touch.closing};
        if(driver.slot===0)this.receiveContact(hit);
        else{
          driver.fast?.send({kind:'contact',round:this.round,hit},driver.rtt);
          this.sendToGuest(driver,'contact',{hit});
        }
      };
      sendHit(a,b.slot,1);
      sendHit(b,a.slot,-1);
    }
  }

  publishPlay(event){
    const peer=this.primaryPeer();
    peer?.fast?.send({kind:'duel-event',round:this.round,event},peer.rtt);
    this.send('duel-event',{event});
    this.onEvent?.({type:'play',event});
  }
  inputGrace(){
    const ms=this.network().rtt??200;
    return Math.min(1.2,ms/2000+Math.min(.25,ms/3000));
  }
  activatePower(){
    if(!this.play||this.phase!=='racing'||this.seconds()<0||this.anyHumanFinished())return false;
    const t=this.seconds(),car=this.play.cars[this.host?0:1];
    if(!car.item||t<car.ready)return false;
    if(this.host)return usePower(this.play,0,car.token,t,e=>this.publishPlay(e),this.inputGrace());
    if(this.play.pending===car.token&&t<this.play.retryAt)return false;
    this.play.pending=car.token;this.play.retryAt=t+1.6;
    this.fast?.send({kind:'duel-use',round:this.round,token:car.token,pressed:t},this.rtt);
    return this.send('duel-use',{token:car.token,pressed:t});
  }
  updatePlay(player,t){
    if(!this.play||!this.host||this.phase!=='racing'||this.anyHumanFinished())return;
    const guest=this.primaryPeer(),last=guest?.frames.at(-1);
    // Judge contact at the same race time on both devices. Projection is
    // reserved for rendering, not hits or pickups.
    const valid=last&&t-last.t<.85&&last.t<=t+.1;
    if(contactMode(this.play.rule)){
      if(!valid||last.t<=0||this.play.judged===last.t){
        // An armed fuse keeps ticking even when a position update stalls.
        if(this.play.bomb?.owner!=null&&t>=this.play.bomb.at)
          advancePlay(this.play,[],t,e=>this.publishPlay(e));
        return;
      }
      this.play.judged=last.t;
      const mine=poseAt([...this.history,{...player,t}],last.t,this.total,0);
      advancePlay(this.play,[mine,last],t,e=>this.publishPlay(e));
    }else advancePlay(this.play,[player,valid?last:null],t,e=>this.publishPlay(e));
  }

  sendTelemetry(kind,fields,excludeSlot=null){
    // Relay guests share one subscription. Publish a frame only once for
    // the entire group, even in a mixed direct/relay race.
    let relay=null;
    for(const g of this.racingGuests()){
      if(g.slot===excludeSlot||g.conn?.dataChannel?.bufferedAmount>8192||g.conn?.bufferSize>0)continue;
      if(g.fast?.send({kind,round:this.round,...fields},g.rtt))continue;
      if(g.conn?.isRelay&&g.conn.hub?.sendTelemetry){
        relay??=new Map();
        const hub=g.conn.hub;
        if(!relay.has(hub))relay.set(hub,[]);
        relay.get(hub).push(g.conn.peer);
      }else this.sendToGuest(g,kind,fields);
    }
    if(relay)for(const [hub,ids] of relay)hub.sendTelemetry(ids,{kind,round:this.round,...fields});
  }

  position(p,t,wing,brake){
    if(this.phase!=='racing'||this.localFinish!=null||t<this.nextSend)return;
    if(t>this.history.at(-1).t)this.history.push({t,s:p.s,lane:p.lane,h:p.h,v:p.v});
    if(this.history.length>24)this.history.shift();
    if(this.host)this.checkContacts();
    this.nextSend=t+.05;
    const packed=packPose(p,t,wing,brake);
    if(this.host){
      const multi=this.racingGuests().length>1;
      this.sendTelemetry('pose',multi?{slot:0,p:packed}:{p:packed});
      return;
    }
    if(this.conn?.dataChannel?.bufferedAmount>8192||this.conn?.bufferSize>0)return;
    if(!this.fast?.send({kind:'pose',round:this.round,p:packed},this.rtt))this.send('pose',{p:packed});
  }

  syncAiPack(aiCars,t){
    if(!this.host||this.phase!=='racing'||!aiCars.length)return;
    let finished=false;
    for(let i=0;i<aiCars.length;i++){
      if(aiCars[i].finish!=null&&this.aiResults[i]==null){
        this.aiResults[i]=aiCars[i].finish;
        finished=true;
      }
    }
    if(!finished&&t<this.nextAiSend)return;
    this.nextAiSend=t+.10;
    const payload={t:Math.round(Math.max(0,t)*1000),cars:aiCars.map(c=>packAiPose(c.finish==null?c:{...c,s:this.total}))};
    this.sendTelemetry('ai',payload);
  }

  validTime(t){
    return finite(t,this.total/130,this.seconds()+1);
  }

  recordGate(value){
    if(!this.trial||this.phase!=='racing'||this.localFinish!=null||this.seconds()<0)return false;
    const marks=[...this.trial.marks[this.slot],value];
    if(!acceptMarks(this.trial,this.slot,marks,this.seconds(),this.total))return false;
    return this.send('trial-marks',{slot:this.slot,marks});
  }

  finish(t,driftPoints=0){
    if(this.phase!=='racing'||this.localFinish!=null)return;
    this.localFinish=t;
    this.localDrift=Math.max(0,Math.round(driftPoints||0));
    const multi=this.host&&this.racingGuests().length>1;
    const payload=this.setup?.rule==='drift'
      ?(multi?{slot:0,time:t,drift:this.localDrift}:{time:t,drift:this.localDrift})
      :(multi?{slot:0,time:t}:{time:t});
    if(this.trial)payload.marks=this.trial.marks[this.slot];
    if(this.send('finish',payload))this.checkFinish();
  }

  allHumansFinished(){
    if(this.localFinish==null)return false;
    const list=this.host?this.racingGuests():[...this.opponents.values()];
    return list.every(p=>p.finish!=null);
  }

  anyHumanFinished(){
    if(this.localFinish!=null)return true;
    const drivers=this.host?this.racingGuests():[...this.opponents.values()];
    return drivers.some(p=>p.finish!=null);
  }

  refreshDeadline(){
    // Re-anchor the countdown if the driver who started it has left. Otherwise
    // the host can time out a guest before that guest can accept a DNF result.
    const first=Math.min(...this.roster().map(r=>r.finish??Infinity));
    if(!Number.isFinite(first)){this.deadline=0;return;}
    if(!this.deadline){
      this.deadline=this.now()+30000;
      this.firstFinish=first;
    }else if(first>this.firstFinish){
      this.deadline+=(first-this.firstFinish)*1000;
      this.firstFinish=first;
    }
  }

  checkFinish(){
    if(!this.anyHumanFinished())return;
    if(this.host&&this.allHumansFinished())return this.settle();
    this.refreshDeadline();
    this.change();
  }

  settle(){
    if(!this.host||this.phase!=='racing'||!this.anyHumanFinished())return;
    const guests=this.racingGuests();
    const multi=guests.length>1||this.aiCount()>0;
    const standings=this.roster().map(r=>({slot:r.slot,finish:r.finish,drift:r.drift}));
    for(const g of guests){
      const payload=this.setup?.rule==='drift'
        ?{host:this.localFinish,guest:g.finish,hostDrift:this.localDrift,guestDrift:g.drift}
        :{host:this.localFinish,guest:g.finish};
      if(this.trial&&g.finish===null)payload.counted=this.trial.marks[g.slot].length;
      if(multi){
        payload.standings=standings;
        if(this.aiCount()>0)payload.aiStandings=this.aiResults;
      }
      if(!this.sendToGuest(g,'result',payload))return;
    }
    this.result();
  }

  isPartyMode(){
    return this.playerCount()>2||this.aiCount()>0;
  }

  finalStandings(){
    if(this.lastResult)return this.finalBoard;
    const isDrift=this.setup?.rule==='drift';
    const entries=this.roster().map(r=>({
      name:r.me?'你（'+r.name+'）':r.name,
      shortName:r.name,
      me:r.me,
      isAi:false,
      slot:r.slot,
      finish:r.finish,
      drift:r.drift||0
    }));
    const nAi=this.aiCount();
    for(let i=0;i<nAi;i++){
      entries.push({
        name:AI_NAMES[i]+' (AI)',
        shortName:AI_NAMES[i],
        me:false,
        isAi:true,
        slot:10+i,
        finish:this.aiResults[i]??null,
        drift:0
      });
    }
    if(this.trial){
      const finishers=entries.filter(e=>e.finish!=null).map(e=>e.slot);
      for(const row of entries){
        row.marks=this.trial.marks[row.slot].slice();
        row.points=trialPoints(this.trial,row.slot,finishers);
      }
    }
    const compare=(a,b)=>{
      if((a.finish==null)!==(b.finish==null))return a.finish==null?1:-1;
      if(this.trial&&a.points!==b.points)return b.points-a.points;
      if(isDrift&&a.drift!==b.drift)return b.drift-a.drift;
      return Math.round(a.finish*100)-Math.round(b.finish*100);
    };
    entries.sort((a,b)=>compare(a,b)||a.slot-b.slot);
    for(const [i,row] of entries.entries()){
      row.rank=i&&row.finish!=null&&!compare(row,entries[i-1])?entries[i-1].rank:i+1;
    }
    return entries;
  }

  outcome(){
    if(this.lastResult)return this.lastResult.outcome;
    const board=this.finalStandings();
    const me=board.find(row=>row.me);
    if(me?.finish==null||me.rank!==1)return 'lose';
    return board[1]?.rank===1?'draw':'win';
  }

  result(){
    this.phase='result';this.mine=this.theirs=false;
    // Freeze results before the host edits the next event or the roster changes.
    this.finalBoard=this.finalStandings();
    const out=this.outcome();
    this.lastResult={outcome:out,party:this.isPartyMode(),drift:this.setup.rule==='drift',trial:this.trial?.rule};
    this.activeSlots=[];this.gridSize=0;this.deadline=0;
    if(out==='win')this.wins.mine++;
    else if(out==='lose')this.wins.theirs++;
    else this.wins.draws++;
    this.change();
  }

  fail(reason){
    if(this.closed)return;
    this.error=reason;this.endedAfterResult=this.phase==='result';this.close(false);
    this.phase='error';this.change();
  }

  close(notify=true){
    if(this.closed)return;
    if(notify&&this.hasLiveLinks())this.send('leave');
    if(this.closed)return;
    this.closed=true;clearInterval(this.timer);
    this.fast?.close();
    for(const g of this.guests.values())g.fast?.close();
    const standby=this.standbyRelay;this.standbyRelay=null;
    const guestConns=[...this.guests.values()].map(g=>g.conn);
    const singleConn=this.conn;
    const release=()=>{
      try{standby?.close();}catch{}
      for(const c of guestConns)if(c?.isRelay)try{c.close();}catch{}
      if(singleConn?.isRelay)try{singleConn.close();}catch{}
      try{this.peer?.destroy();}catch{}
    };
    if(!notify||(!guestConns.length&&!singleConn))return release();
    // A QoS 0 leave has no subsequent heartbeat to repair it. Repeat on
    // the same relay links after traffic stops, then allow encryption to drain.
    const links=(this.host?guestConns:[singleConn]).filter(c=>c?.isRelay);
    if(!links.length)return setTimeout(release,100);
    const repeat=()=>{
      for(const c of links)if(c.open)try{c.send({kind:'leave',round:this.round});}catch{}
    };
    setTimeout(repeat,350);
    setTimeout(repeat,1100);
    setTimeout(release,1450);
  }
}
