import {ROUTES} from './routes.mjs';
import {VEHICLES} from './vehicles.mjs';
import {WEATHERS} from './weather.mjs';

const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const channel='nordrun-duel-1';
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
  const {route,vehicle,weather,mode,rule}=data;
  if(![route,vehicle,weather,mode].every(x=>typeof x==='string')||
    !Object.hasOwn(ROUTES,route)||!Object.hasOwn(VEHICLES,vehicle)||!Object.hasOwn(WEATHERS,weather)||
    !['sprint','full'].includes(mode))return null;
  if(rule!==undefined&&(typeof rule!=='string'||!['race','drift'].includes(rule)))return null;
  return rule==='drift'?{route,vehicle,weather,mode,rule}:{route,vehicle,weather,mode};
}
export function gridLane(host,round){
  return host===(round%2===1)?-2.2:2.2;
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

const connectError='连接超时。确认房间码和两端版本，或换用同一个 Wi-Fi 再试。';
const dropped='与好友的连接已断开，本局不计成绩。';
export class FriendRoom {
  constructor({Peer,config,relay=null,relayDelay=5500,host,code,setup,paint=null,change,prepare,onEvent=null,now=()=>performance.now()}){
    this.host=host;
    this.code=host?roomCode():parseRoom(code);
    this.setup=host?readSetup(setup):null;
    this.paint=readPaint(paint);
    this.otherPaint=null;
    this.change=change;
    this.prepare=prepare;
    this.onEvent=onEvent;
    this.now=now;
    this.Peer=Peer;this.config=config;
    this.relayFactory=relay;
    this.relayDelay=relayDelay;
    this.phase='connecting';
    this.transport='p2p';
    this.round=0;
    this.frames=[];
    this.mine=this.theirs=false;
    this.rtt=null;
    this.pings=[];
    this.outbox=[];
    this.closed=false;
    this.reconnects=0;
    this.relayFallbackUsed=false;
    this.localFinish=this.otherFinish=null;
    this.localDrift=this.otherDrift=0;
    this.wins={mine:0,theirs:0,draws:0};
    this.lastEmote=null;
    this.lastEmoteSent=0;
    this.lastHornSent=0;
    this.lastScoreSent=0;
  }
  open(){
    if(!this.code||this.host&&!this.setup)return this.fail('房间设置无效。');
    this.until=this.now()+22000;
    this.relayAt=this.host||!this.relayFactory?Infinity:this.now()+this.relayDelay;
    this.timer=setInterval(()=>this.tick(),700);
    if(this.host&&this.relayFactory)this.openHostRelay();
    try{
      // Explicit IDs avoid the cloud ID lookup over HTTP on Android.
      const id=this.host?'room-'+this.code:'player-'+roomCode()+roomCode();
      const options={secure:true,debug:0};
      if(this.config)options.config=this.config;
      const peer=this.peer=new this.Peer(channel+'-'+id,options);
      // PeerJS 1.5.5 forcibly tears down open WebRTC DataConnections upon receiving
      // a signalling LEAVE message when the other side's WebSocket briefly drops.
      // Guard live direct connections and let our own heartbeat + leave packet decide.
      if(typeof peer._cleanupPeer==='function'){
        const origCleanup=peer._cleanupPeer.bind(peer);
        peer._cleanupPeer=peerId=>{
          if(this.conn&&!this.conn.isRelay&&this.conn.open&&this.conn.peer===peerId)return;
          origCleanup(peerId);
        };
      }
      peer.on('open',()=>{
        if(this.closed||this.peer!==peer)return;
        this.reconnects=0;
        if(this.host){
          if(this.phase==='connecting'){this.phase='waiting';this.until=Infinity;this.change();}
        }else if(!this.relayFallbackUsed){
          this.attach(peer.connect(channel+'-room-'+this.code,{label:channel,serialization:'json',reliable:true}));
        }
      });
      peer.on('connection',conn=>{
        if(!this.host||this.closed||this.peer!==peer||conn.label!==channel||conn.serialization!=='json'){
          conn.close?.();return;
        }
        // Only reject as full when another player is actually occupying the room.
        // If still waiting (e.g. stale half-open attempt from a retry), replace it cleanly.
        if(this.conn&&(this.phase!=='waiting'||this.conn.open)){
          conn.on?.('error',()=>{});
          const sendFull=()=>{try{conn.send({kind:'full'});}catch{}setTimeout(()=>conn.close?.(),500);};
          if(conn.open)sendFull();
          else conn.on?.('open',sendFull);
          return;
        }
        if(this.conn)this.detachPending();
        this.attach(conn);
      });
      peer.on('call',call=>call.close());
      peer.on('error',error=>{
        // A working direct or relay channel is independent of the signalling socket.
        if(this.closed||this.peer!==peer||this.conn?.open)return;
        if(this.host&&this.standbyRelay?.open){
          if(this.phase==='connecting'){this.phase='waiting';this.until=Infinity;this.change();}
          return;
        }
        if(!this.host&&this.relayFactory&&!this.relayFallbackUsed&&
          ['peer-unavailable','network','server-error','socket-error','socket-closed','webrtc'].includes(error?.type)){
          this.switchToRelay();return;
        }
        const messages={
          'peer-unavailable':'找不到房间，请核对房间码，并确认房主仍在等待。',
          'unavailable-id':'房间码已被占用，请重新建房。',
          'browser-incompatible':'此浏览器不支持实时联机，请用新版浏览器打开。',
          'network':'无法连接匹配服务，请检查网络后重试。'
        };
        this.fail(messages[error.type]||connectError);
      });
      peer.on('disconnected',()=>{
        if(this.closed||this.peer!==peer||this.conn?.open)return;
        // Switching to WeChat/QQ to share the invite code can pause the WS heartbeat.
        // Try reconnecting automatically before giving up.
        if(this.phase==='waiting'&&typeof peer.reconnect==='function'&&!peer.destroyed&&this.reconnects<6){
          this.reconnects++;
          setTimeout(()=>{
            if(!this.closed&&this.peer===peer&&!this.conn?.open&&peer.disconnected&&!peer.destroyed){
              try{peer.reconnect();}catch{}
            }
          },600*this.reconnects);
          return;
        }
        if(this.host&&this.standbyRelay?.open)return;
        if(!this.host&&this.relayFactory&&!this.relayFallbackUsed){this.switchToRelay();return;}
        this.fail(connectError);
      });
    }catch{
      if(this.host&&this.standbyRelay?.open)return;
      if(!this.host&&this.relayFactory&&!this.relayFallbackUsed){this.switchToRelay();return;}
      this.fail('此设备无法建立联机连接，请换用新版浏览器。');
    }
  }
  resume(){
    if(this.closed||this.isConnOpen())return;
    if(this.peer?.disconnected&&!this.peer.destroyed&&typeof this.peer.reconnect==='function'){
      try{this.peer.reconnect();}catch{}
    }
    if(this.host&&this.phase==='waiting'&&this.relayFactory&&!this.standbyRelay&&!this.conn){
      this.openHostRelay();
    }
  }
  openHostRelay(){
    try{
      const r=this.standbyRelay=this.relayFactory({host:true,code:this.code});
      r.on('open',()=>{
        if(this.closed||this.standbyRelay!==r)return;
        if(this.phase==='connecting'){this.phase='waiting';this.until=Infinity;this.change();}
      });
      r.on('data',packet=>{
        if(this.closed)return;
        if(this.conn===r){this.receive(packet);return;}
        if(packet?.kind==='relay-join'&&this.phase==='waiting'&&(!this.conn||!this.conn.open)){
          if(this.conn)this.detachPending();
          this.standbyRelay=null;
          this.attachRelay(r,true);
          return;
        }
        if(packet?.kind==='relay-join'&&this.phase!=='waiting'){
          try{r.send({kind:'full'});}catch{}
        }
      });
      r.on('error',()=>{if(this.standbyRelay===r)this.standbyRelay=null;});
      r.on('close',()=>{if(this.standbyRelay===r)this.standbyRelay=null;});
    }catch{}
  }
  switchToRelay(){
    if(this.closed||this.relayFallbackUsed||!this.relayFactory||this.conn?.open)return;
    this.relayFallbackUsed=true;
    this.relayAt=Infinity;
    this.detachPending();
    const oldPeer=this.peer;this.peer=null;
    try{oldPeer?.destroy();}catch{}
    this.until=this.now()+18000;
    try{
      const r=this.relayFactory({host:false,code:this.code});
      this.attachRelay(r,false);
    }catch{this.fail(connectError);}
  }
  attachRelay(r,alreadyOpen){
    this.conn=r;
    this.transport='relay';
    this.outbox=[];
    this.until=this.now()+18000;
    if(this.host&&this.peer){const oldPeer=this.peer;this.peer=null;try{oldPeer.destroy();}catch{}}
    const onReady=()=>{
      if(this.closed||this.conn!==r)return;
      this.lastHeard=this.now();
      this.flushOutbox();
      if(this.host){
        this.send('offer',{setup:this.setup,paint:this.paint});
        this.ping();
      }else{
        this.send('relay-join');
      }
    };
    if(!alreadyOpen)r.on('data',packet=>{if(this.conn===r)this.receive(packet);});
    r.on('close',()=>{if(this.conn===r)this.fail(this.phase==='connecting'?connectError:dropped);});
    r.on('error',()=>{if(this.conn===r)this.fail(this.phase==='connecting'?connectError:dropped);});
    if(alreadyOpen||r.open)onReady();
    else r.on('open',onReady);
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
  flushOutbox(){
    if(!this.outbox.length||!this.isConnOpen())return;
    const pending=this.outbox;this.outbox=[];
    for(const item of pending){
      if(!this.send(item.kind,item.fields))return;
    }
  }
  attach(conn){
    if(!conn)return this.fail(connectError);
    this.conn=conn;
    this.transport='p2p';
    this.outbox=[];
    this.until=this.now()+20000;
    let opened=false;
    const onOpen=()=>{
      if(opened||this.closed||this.conn!==conn)return;
      opened=true;
      this.relayAt=Infinity;
      this.lastHeard=this.now();
      this.flushOutbox();
      if(this.host)this.send('offer',{setup:this.setup,paint:this.paint});
      this.ping();
    };
    const onBroken=isError=>{
      if(this.closed||this.conn!==conn)return;
      // While host is still waiting (before reaching lobby), a failed incoming attempt
      // should not destroy the room; clear the failed link and keep waiting for retry.
      if(this.host&&this.phase==='waiting'){
        this.conn=null;this.outbox=[];this.until=Infinity;
        try{conn.close?.();}catch{}
        return;
      }
      if(!this.host&&this.phase==='connecting'&&this.relayFactory&&!this.relayFallbackUsed){
        this.switchToRelay();return;
      }
      this.fail(this.phase==='connecting'?connectError:dropped);
    };
    conn.on('open',onOpen);
    conn.on('data',packet=>{
      if(this.conn!==conn)return;
      if(!opened&&this.isConnOpen(conn))onOpen();
      this.receive(packet);
    });
    conn.on('close',()=>onBroken(false));
    conn.on('error',()=>onBroken(true));
    if(this.isConnOpen(conn))onOpen();
  }
  send(kind,fields={}){
    if(this.closed)return false;
    if(!this.conn){this.fail(dropped);return false;}
    if(!this.isConnOpen()){
      // During initial handshake, incoming data can beat the local open flag by a few ms.
      // Buffer handshake replies until open instead of tearing down the room immediately.
      if(this.phase==='connecting'||this.phase==='waiting'){
        if(this.outbox.length<12)this.outbox.push({kind,fields});
        return true;
      }
      this.fail(dropped);return false;
    }
    try{this.conn.send({kind,round:this.round,...fields});return true;}
    catch{this.fail(dropped);return false;}
  }
  ping(){
    const sent=this.now();
    this.pings.push(sent);if(this.pings.length>6)this.pings.shift();
    this.send('ping',{sent});
  }
  tick(){
    if(this.closed)return;
    const now=this.now();
    if(!this.host&&this.phase==='connecting'&&!this.isConnOpen()&&now>=this.relayAt){
      this.switchToRelay();return;
    }
    if(now>this.until)return this.fail(this.phase==='loading'?'赛道加载超时，请重新建房。':connectError);
    if(!this.isConnOpen())return;
    if(this.lastHeard!=null&&now-this.lastHeard>(this.phase==='loading'?35000:14000))return this.fail(dropped);
    if(this.transport==='relay'&&this.phase==='connecting'&&!this.host)this.send('relay-join');
    else this.ping();
    if(this.phase==='racing'&&this.host&&this.deadline&&now>=this.deadline)this.settle();
  }
  receive(m){
    if(this.closed||!m||typeof m!=='object')return;
    const now=this.now();
    this.lastHeard=now;
    if(m.kind==='leave')return this.fail('好友已离开房间。');
    if(!this.host&&this.phase==='connecting'&&m.kind==='full')return this.fail('这个房间已经满员，请另建房间。');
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
      this.maybeGo();
      return;
    }
    if(!this.host&&m.kind==='offer'&&this.phase==='connecting'){
      this.setup=readSetup(m.setup);
      if(!this.setup)return this.fail('赛道或车型不兼容，请更新后再试。');
      this.otherPaint=readPaint(m.paint);
      if(!this.send('hello',{paint:this.paint}))return;
      this.phase='lobby';this.until=Infinity;this.relayAt=Infinity;this.change();return;
    }
    if(this.host&&m.kind==='relay-join'&&this.phase==='waiting'){
      this.send('offer',{setup:this.setup,paint:this.paint});
      this.ping();
      return;
    }
    if(this.host&&m.kind==='hello'&&this.phase==='waiting'){
      this.otherPaint=readPaint(m.paint);
      // Direct P2P succeeded; release idle standby relay.
      if(this.standbyRelay&&this.standbyRelay!==this.conn){
        try{this.standbyRelay.close();}catch{}
        this.standbyRelay=null;
      }
      this.phase='lobby';this.until=Infinity;this.change();return;
    }
    if(m.kind==='emote'&&typeof m.id==='string'&&Object.hasOwn(emoteMap,m.id)&&['lobby','result','racing'].includes(this.phase)){
      this.lastEmote={from:'them',id:m.id,text:emoteMap[m.id],at:now};
      this.onEvent?.({type:'emote',from:'them',id:m.id,text:emoteMap[m.id]});
      return;
    }
    if(m.kind==='horn'&&this.phase==='racing'){
      this.onEvent?.({type:'horn'});
      return;
    }
    if(!this.host&&m.kind==='setup'&&['lobby','result'].includes(this.phase)){
      const next=readSetup(m.setup);
      if(!next)return;
      this.setup=next;
      this.mine=this.theirs=false;
      this.onEvent?.({type:'setup',setup:next});
      this.change();
      return;
    }
    if(m.round!==this.round)return;
    if(m.kind==='ready'&&['lobby','result'].includes(this.phase)){
      this.theirs=true;this.change();this.maybeLoad();return;
    }
    if(m.kind==='load'&&!this.host&&this.theirs&&this.mine&&['lobby','result'].includes(this.phase)){
      this.load();return;
    }
    if(m.kind==='loaded'&&this.host&&this.phase==='loading'&&!this.otherLoaded){
      this.otherLoaded=true;this.syncGrid();return;
    }
    if(m.kind==='go'&&!this.host&&this.localLoaded&&this.phase==='loading'&&finite(m.at,now-500,now+6000)){
      this.go(m.at);return;
    }
    if(this.phase!=='racing')return;
    if(m.kind==='pose'&&this.otherFinish==null){
      const p=unpackPose(m.p,this.total),prev=this.frames.at(-1);
      if(!p||p.t<=prev.t||p.t>this.seconds()+1||Math.abs(p.s-prev.s)>135*(p.t-prev.t)+7)return;
      this.frames.push(p);
      if(this.frames.length>20)this.frames.shift();
    }
    if(m.kind==='score'&&this.otherFinish==null&&Number.isSafeInteger(m.drift)&&finite(m.drift,0,999999)){
      this.otherDrift=m.drift;
    }
    if(m.kind==='finish'&&this.otherFinish==null&&this.validTime(m.time)){
      this.otherFinish=m.time;
      if(Number.isSafeInteger(m.drift)&&finite(m.drift,0,999999))this.otherDrift=m.drift;
      this.checkFinish();
    }
    if(m.kind==='result'&&!this.host){
      if(m.host!==this.otherFinish||m.guest===undefined)return;
      // Allow for the last finish packet crossing a timeout notification.
      if((m.host===null||m.guest===null)&&(!this.deadline||this.seconds()<(m.host??m.guest)+29))return;
      if(m.host!=null&&!this.validTime(m.host)||m.guest!=null&&m.guest!==this.localFinish)return;
      if(m.host==null&&m.guest==null)return;
      this.localFinish=m.guest;this.otherFinish=m.host;
      if(Number.isSafeInteger(m.hostDrift)&&finite(m.hostDrift,0,999999))this.otherDrift=m.hostDrift;
      if(Number.isSafeInteger(m.guestDrift)&&finite(m.guestDrift,0,999999))this.localDrift=m.guestDrift;
      this.result();
    }
  }
  updateSetup(nextSetup){
    if(!this.host||this.closed||!['lobby','result'].includes(this.phase))return false;
    const valid=readSetup(nextSetup);
    if(!valid)return false;
    this.setup=valid;
    this.mine=this.theirs=false;
    if(!this.send('setup',{setup:valid}))return false;
    this.change();
    return true;
  }
  emote(id){
    if(this.closed||!Object.hasOwn(emoteMap,id)||!['lobby','result','racing'].includes(this.phase))return false;
    const now=this.now();
    if(now-this.lastEmoteSent<900)return false;
    this.lastEmoteSent=now;
    this.lastEmote={from:'me',id,text:emoteMap[id],at:now};
    if(!this.send('emote',{id}))return false;
    this.onEvent?.({type:'emote',from:'me',id,text:emoteMap[id]});
    return true;
  }
  horn(){
    if(this.closed||this.phase!=='racing')return false;
    const now=this.now();
    if(now-this.lastHornSent<1000)return false;
    this.lastHornSent=now;
    return this.send('horn');
  }
  score(driftPoints){
    if(this.closed||this.phase!=='racing'||this.localFinish!=null)return;
    const val=Math.max(0,Math.round(driftPoints||0));
    this.localDrift=val;
    const now=this.now();
    if(now-this.lastScoreSent<250)return;
    this.lastScoreSent=now;
    if(this.conn?.dataChannel?.bufferedAmount>8192||this.conn?.bufferSize>0)return;
    this.send('score',{drift:val});
  }
  ready(){
    if(this.closed||this.mine||!['lobby','result'].includes(this.phase))return;
    this.mine=true;
    if(this.send('ready')){this.change();this.maybeLoad();}
  }
  maybeLoad(){
    if(!this.host||!this.mine||!this.theirs||this.closed||!['lobby','result'].includes(this.phase))return;
    if(this.send('load'))this.load();
  }
  load(){
    this.round++;
    this.phase='loading';this.until=this.now()+35000;
    this.localLoaded=this.otherLoaded=false;this.deadline=0;
    this.localFinish=this.otherFinish=null;
    this.localDrift=this.otherDrift=0;
    this.lastScoreSent=0;
    this.best=null;this.pings=[];
    const route=ROUTES[this.setup.route];
    this.total=this.setup.mode==='full'?route.length:route.sprint;
    this.frames=[unpackPose([0,0,Math.round(gridLane(!this.host,this.round)*100),0,0,0,0,0,0,0],this.total)];
    this.history=[{t:0,s:0}];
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
    if(!this.localLoaded||!this.otherLoaded)return;
    // Only packets sent after both first frames may set the countdown clock.
    this.pings=[];this.best=null;this.ping();
  }
  maybeGo(){
    if(!this.host||this.phase!=='loading'||!this.localLoaded||!this.otherLoaded||!this.best)return;
    const at=this.now()+Math.min(3200,650+2*this.best.rtt);
    if(this.send('go',{at:at+this.best.offset}))this.go(at);
  }
  go(start){
    this.start=start;this.phase='racing';this.until=Infinity;
    this.change();
  }
  seconds(){return (this.now()-this.start)/1000-3;}
  sample(t){
    const displayTime=Math.max(0,t-.085);
    // Allow for one-way transit and a frame of jitter on slower links.
    // This affects the rendered car only. Scoring uses actual crossing times.
    const coast=Math.max(.15,Math.min(.45,(this.rtt||0)/2000+.09));
    const pose=poseAt(this.frames,displayTime,this.total,coast);
    if(!pose)return null;
    // Smooth steering and suspension without showing a side-by-side car
    // several metres behind at high speed. Keep the same prediction limit.
    const advance=Math.max(0,Math.min(t,this.frames.at(-1).t+coast)-displayTime);
    pose.s=Math.min(this.total,pose.s+pose.v*Math.cos(pose.h)*advance);
    return pose;
  }
  position(p,t,wing,brake){
    if(this.phase!=='racing'||this.localFinish!=null||t<this.nextSend)return;
    if(t>this.history.at(-1).t)this.history.push({t,s:p.s});
    if(this.history.length>24)this.history.shift();
    this.nextSend=t+.05;
    if(this.conn?.dataChannel?.bufferedAmount>8192||this.conn?.bufferSize>0)return;
    this.send('pose',{p:packPose(p,t,wing,brake)});
  }
  validTime(t){
    return finite(t,this.total/130,this.seconds()+1);
  }
  finish(t,driftPoints=0){
    if(this.phase!=='racing'||this.localFinish!=null)return;
    this.localFinish=t;
    this.localDrift=Math.max(0,Math.round(driftPoints||0));
    const payload=this.setup?.rule==='drift'?{time:t,drift:this.localDrift}:{time:t};
    if(this.send('finish',payload))this.checkFinish();
  }
  checkFinish(){
    if(this.host&&this.localFinish!=null&&this.otherFinish!=null)return this.settle();
    if(!this.deadline)this.deadline=this.now()+30000;
    this.change();
  }
  settle(){
    const payload=this.setup?.rule==='drift'
      ?{host:this.localFinish,guest:this.otherFinish,hostDrift:this.localDrift,guestDrift:this.otherDrift}
      :{host:this.localFinish,guest:this.otherFinish};
    if(this.send('result',payload))this.result();
  }
  outcome(){
    const me=this.localFinish,them=this.otherFinish;
    if(this.setup?.rule==='drift'){
      if(me===null&&them!==null)return 'lose';
      if(me!==null&&them===null)return 'win';
      if(this.localDrift!==this.otherDrift)return this.localDrift>this.otherDrift?'win':'lose';
    }
    const gap=me!==null&&them!==null?Math.round(me*100)-Math.round(them*100):null;
    if(gap===0)return 'draw';
    return me!==null&&(them===null||me<them)?'win':'lose';
  }
  result(){
    this.phase='result';this.mine=this.theirs=false;
    const out=this.outcome();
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
    if(notify&&this.isConnOpen()&&!this.send('leave'))return;
    this.closed=true;clearInterval(this.timer);
    const standby=this.standbyRelay;this.standbyRelay=null;
    const conn=this.conn;
    const release=()=>{
      try{standby?.close();}catch{}
      if(conn?.isRelay)try{conn.close();}catch{}
      try{this.peer?.destroy();}catch{}
    };
    if(notify&&this.isConnOpen())setTimeout(release,100);
    else release();
  }
}
