// The MQTT room remains in charge of lifecycle and results. Use its encrypted
// channel to negotiate a second chance at direct, low-latency race updates.
export function directUpdates({host,config,signal,receive,now=()=>performance.now()}){
  let pc,channel,timer,timeout,closed=false,started=false,last=0,probe=null;
  let rtt=null;
  const stop=()=>{
    if(closed)return;
    closed=true;clearTimeout(timeout);clearInterval(timer);
    try{channel?.close();pc?.close();}catch{}
  };
  const write=data=>{
    if(closed||channel?.readyState!=='open'||channel.bufferedAmount>4096)return false;
    try{channel.send(JSON.stringify(data));return true;}catch{return false;}
  };
  function attach(dc){
    if(closed||channel||dc.label!=='nordrun-fast'){dc.close();return;}
    channel=dc;
    const ping=()=>{
      if(last&&now()-last>5200)return stop();
      probe=now();
      write({kind:'q',at:probe});
    };
    dc.onmessage=event=>{
      if(closed||typeof event.data!=='string'||event.data.length>2048)return;
      let data;
      try{data=JSON.parse(event.data);}catch{return;}
      if(!data||typeof data.kind!=='string')return;
      if(data.kind==='q'&&Number.isFinite(data.at))write({kind:'a',at:data.at});
      else if(data.kind==='a'&&probe!==null&&data.at===probe){
        last=now();rtt=Math.max(1,Math.round(last-probe));probe=null;
        clearTimeout(timeout);
      }else if(['pose','score','ai','duel-use','duel-event','contact'].includes(data.kind))receive(data);
    };
    dc.onopen=()=>{if(closed||timer)return;ping();timer=setInterval(ping,650);};
    dc.onclose=dc.onerror=stop;
    if(dc.readyState==='open')dc.onopen();
  }
  async function describe(offer){
    await pc.setLocalDescription(offer);
    if(pc.iceGatheringState!=='complete')await new Promise(resolve=>{
      const done=()=>{clearTimeout(id);pc.onicegatheringstatechange=null;resolve();};
      const id=setTimeout(done,1700);
      pc.onicegatheringstatechange=()=>{if(pc.iceGatheringState==='complete')done();};
    });
    if(!closed)signal(pc.localDescription.sdp);
  }
  async function accept(sdp){
    if(closed||started||typeof sdp!=='string'||sdp.length>10500)return;
    started=true;
    try{
      await pc.setRemoteDescription({type:host?'answer':'offer',sdp});
      if(!host&&!closed)await describe(await pc.createAnswer());
    }catch{stop();}
  }
  try{
    pc=new RTCPeerConnection(config);
    timeout=setTimeout(stop,14000);
    if(host){
      attach(pc.createDataChannel('nordrun-fast',{ordered:false,maxRetransmits:0}));
      pc.createOffer().then(describe).catch(stop);
    }else pc.ondatachannel=event=>attach(event.channel);
  }catch{stop();return null;}
  return {
    accept,close:stop,
    get rtt(){return !closed&&rtt!=null&&now()-last<1400?rtt:null;},
    send(data,relayRtt){
      return this.rtt!=null&&rtt<(relayRtt??600)&&write(data);
    }
  };
}
