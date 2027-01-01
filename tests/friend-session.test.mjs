import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {setImmediate as flush} from 'node:timers/promises';
import {FriendRoom} from '../src/friend-room.mjs';
import {MqttRelayConn} from '../src/ws-relay.mjs';
import {makeMockMqttBroker} from './helpers/mock-mqtt.mjs';

// Keep the real handshake, virtual guest connections, roster and race clocks.
// Only the sockets, PeerJS service and passage of time are simulated.
function session(t, {maxPlayers=2, split=false}={}) {
  let now=1000;
  const players=[];
  const brokers=new Map(['primary','backup'].map(id=>[id,makeMockMqttBroker()]));
  class Peer extends EventEmitter {
    destroy(){this.removeAllListeners();}
  }
  function relay(options) {
    class Socket {
      constructor(id) {
        if(split && options.host && id==='primary')throw new Error('No route to primary');
        return new (brokers.get(id).MockWS)(id);
      }
    }
    return new MqttRelayConn({...options,brokers:[...brokers.keys()],WebSocketImpl:Socket});
  }
  function open(options) {
    const offset=players.length*30000;
    const room=new FriendRoom({Peer,relay,now:()=>now+offset,prepare(){},change(){},...options});
    players.push(room);
    room.open();
    return room;
  }
  t.after(()=>{for(const room of players)room.close(false);});
  const setup={route:'cyber',vehicle:'ultra',mode:'sprint',weather:'clear'};
  // The UI omits maxPlayers for a two-person duel.
  if(maxPlayers>2)setup.maxPlayers=maxPlayers;
  const host=open({host:true,setup});
  async function join(peerError) {
    const guest=open({host:false,code:host.code,name:'G'+players.length});
    if (peerError) guest.peer.emit('error',{type:peerError});
    else guest.switchToRelay();
    await flush();
    return guest;
  }
  async function tick() {
    now+=700;
    for(const room of players)if(!room.closed)room.tick();
    await flush();
  }
  return {host,players,join,tick};
}

test('a two-player relay room keeps its virtual guest through the start',async t=>{
  const {host,join}=session(t);
  await flush();
  const guest=await join();
  for(const room of [host,guest]) {
    assert.equal(room.phase,'lobby');
    assert.equal(room.transport,'relay');
    assert.equal(room.playerCount(),2);
    room.ready();
  }
  await flush();
  assert.equal(host.phase,'racing');
  assert.equal(guest.phase,'racing');
  assert.equal(host.seconds(),guest.seconds());
});

test('a guest finds a host on the backup broker before the join timeout',async t=>{
  const {host,join,tick}=session(t,{maxPlayers:4,split:true});
  await flush();
  const guest=await join();
  for(let i=0;i<26 && guest.phase==='connecting';i++)await tick();
  assert.equal(host.phase,'lobby');
  assert.equal(guest.phase,'lobby');
  assert.equal(guest.transport,'relay');
});

test('a guest without WebRTC can still join the relay',async t=>{
  const {host,join}=session(t);
  await flush();
  const guest=await join('browser-incompatible');
  assert.equal(host.phase,'lobby');
  assert.equal(guest.phase,'lobby');
  assert.equal(guest.transport,'relay');
});

for(const order of ['before','after']) {
  test('host survives a signalling error '+order+' the relay opens',async t=>{
    const {host,join}=session(t,{maxPlayers:4});
    if(order==='after')await flush();
    host.peer.emit('error',{type:'network'});
    await flush();
    assert.equal(host.phase,'waiting');
    const guest=await join();
    assert.equal(host.phase,'lobby');
    assert.equal(guest.phase,'lobby');
  });
}

test('a new player joining cancels earlier readiness still in flight',async t=>{
  const {host,players,join}=session(t,{maxPlayers:4});
  await flush();
  const first=await join();
  const send=first.conn.send.bind(first.conn);
  let inFlight;
  first.conn.send=packet=>{
    if(packet.kind==='ready')inFlight=packet;
    else send(packet);
  };
  first.ready();
  assert.ok(inFlight);
  first.conn.send=send;
  const newcomer=await join();
  assert.equal(first.mine,false);
  send(inFlight);
  await flush();
  host.ready();
  newcomer.ready();
  await flush();
  assert.equal(host.phase,'lobby');
  first.ready();
  await flush();
  for(const room of players)assert.equal(room.phase,'racing');
});

test('a newcomer on the results screen can ready up and run round two',async t=>{
  const {host,players,join,tick}=session(t,{maxPlayers:4});
  await flush();
  await join();
  await join();
  const leaving=await join();
  for(const room of players)room.ready();
  await flush();
  assert.ok(players.every(room=>room.phase==='racing'));
  // Countdown plus 55 s of racing, with regular heartbeats.
  for(let elapsed=0;elapsed<60000;elapsed+=700)await tick();
  for(const [i,room] of players.entries())room.finish(50+i);
  await flush();
  assert.ok(players.every(room=>room.phase==='result'));
  const firstRace=host.finalStandings().map(row=>row.shortName);
  leaving.close(true);
  await flush();
  const replacement=await join();
  assert.equal(host.playerCount(),4);
  assert.equal(replacement.round,host.round);
  assert.deepEqual(host.finalStandings().map(row=>row.shortName),firstRace);
  assert.ok(host.roster().some(row=>row.name===replacement.name));
  const active=players.filter(room=>!room.closed);
  for(const room of active)room.ready();
  await flush();
  for(const room of active) {
    assert.equal(room.phase,'racing');
    assert.equal(room.round,2);
    assert.equal(room.seconds(),host.seconds());
  }
});

test('a guest cannot ready up until the host confirms their slot', t=>{
  const sent=[];
  const guest=new FriendRoom({host:false,code:'ABCD2345',change(){}});
  t.after(()=>guest.close(false));
  guest.conn={open:true,send:m=>sent.push(m)};
  const setup={route:'cyber',vehicle:'ultra',mode:'sprint',weather:'clear',maxPlayers:4};
  guest.receive({kind:'offer',round:1,slot:2,revision:3,setup,roster:[{slot:0},{slot:1}]});
  guest.ready();
  assert.deepEqual(sent.map(m=>m.kind),['hello']);
  guest.receive({kind:'roster',round:1,revision:3,roster:[{slot:0},{slot:1}]});
  assert.equal(guest.awaitingRoster,true);
  guest.receive({kind:'roster',round:1,revision:4,resetReady:true,roster:[{slot:0},{slot:1},{slot:2}]});
  guest.ready();
  assert.equal(sent.at(-1).kind,'ready');
  assert.equal(sent.at(-1).revision,4);
});

test('party telemetry shares one relay publish and skips the sender',async t=>{
  const {host,players,join,tick}=session(t,{maxPlayers:4});
  await flush();
  const first=await join();
  const second=await join();
  const third=await join();
  for(const room of players)room.ready();
  await flush();
  for(let i=0;i<8;i++)await tick();
  const hub=host.standbyRelay;
  const send=hub.sendTo.bind(hub);
  const sent=[];
  hub.sendTo=(targets,packet)=>{
    sent.push(packet);
    return send(targets,packet);
  };
  const car={s:12,lane:0,v:15,h:0,steer:0,pitch:0,roll:0};
  host.position(car,1,0,false);
  first.position({...car,s:10},1,0,false);
  await flush();
  host.position({...car,s:14},1.1,0,false);
  hub.flushFrame();
  await flush();
  assert.equal(sent.length,1);
  assert.equal(sent[0].kind,'frame');
  assert.deepEqual(sent[0].items.map(row=>row.ids),[[first.conn.sid,second.conn.sid,third.conn.sid],[second.conn.sid,third.conn.sid]]);
  for(const guest of [first,second,third])assert.equal(guest.opponents.get(0).frames.at(-1).s,14);
  for(const guest of [second,third])assert.equal(guest.opponents.get(first.slot).frames.at(-1).s,10);
});

test('a missing relay leave is retried before the disconnect timeout',async t=>{
  const {host,join}=session(t);
  await flush();
  const guest=await join();
  const hub=host.standbyRelay;
  const send=hub.sendTo.bind(hub);
  let attempts=0;
  hub.sendTo=(targets,packet)=>{
    if(packet.kind==='leave' && ++attempts===1)return true;
    return send(targets,packet);
  };
  host.close();
  await flush();
  assert.equal(guest.phase,'lobby');
  await new Promise(resolve=>setTimeout(resolve,450));
  assert.equal(guest.phase,'error');
  assert.match(guest.error,/解散/);
  assert.equal(attempts,2);
});

test('two guests can collide after the host finishes without hitting a third driver',async t=>{
  const {host,players,join,tick}=session(t,{maxPlayers:4});
  await flush();
  const one=await join(),two=await join();
  await join();
  const hits=players.map(()=>[]);
  players.forEach((p,i)=>{
    p.onEvent=ev=>{if(ev.type==='contact')hits[i].push(ev.hit);};
    p.ready();
  });
  await flush();
  for(let i=0;i<80;i++)await tick();
  host.finish(50);
  await flush();
  const ts=host.seconds();
  const car={s:1500,lane:0,v:40,h:0,steer:0,roll:0,pitch:0};
  one.position(car,ts,0,false);
  two.position({...car,lane:1.92},ts,0,false);
  await flush();
  assert.deepEqual(hits.map(list=>list.length),[0,1,1,0]);
  assert.equal(hits[1][0].slot,two.slot);
  assert.equal(hits[2][0].slot,one.slot);
  assert.equal(hits[1][0].nx,-hits[2][0].nx);
});


async function grid(t,rule,guests=2){
  const team=session(t,{maxPlayers:4});
  const {host,players,join,tick}=team;
  await flush();
  for(let i=0;i<guests;i++)await join();
  if(rule)assert.ok(host.updateSetup({...host.setup,rule}));
  await flush();
  for(const room of players)room.ready();
  await flush();
  while(host.seconds()<50)await tick();
  return team;
}

for(const rule of ['race','drift']){
  test(rule+' party awards a shared first place on every device',async t=>{
    const {players}=await grid(t,rule);
    players[0].finish(49.001,120);
    players[1].finish(49.004,120);
    players[2].finish(49.1,85);
    await flush();
    assert.deepEqual(players.map(r=>r.outcome()),['draw','draw','lose']);
    for(const room of players)assert.deepEqual(room.finalStandings().map(r=>r.rank),[1,1,3]);
  });
}

test('a departing first finisher cannot strand the last driver at settlement',async t=>{
  const {host,players,tick}=await grid(t,'race');
  const [,leader,last]=players;
  leader.finish(host.seconds());
  await flush();
  for(let i=0;i<9;i++)await tick();
  host.finish(host.seconds());
  await flush();
  leader.close(true);
  await flush();
  for(let i=0;i<36;i++)await tick();
  assert.equal(host.phase,'racing','remaining finisher gets the full grace period');
  for(let i=0;i<9;i++)await tick();
  assert.equal(host.phase,'result');
  assert.equal(last.phase,'result');
  assert.equal(last.outcome(),'lose');
});

test('two simultaneous party joins do not close the first connection during negotiation',async t=>{
  const {host}=session(t,{maxPlayers:4});
  await flush();
  const channel=()=>Object.assign(new EventEmitter(),{open:false,close(){this.closed=true;}});
  const a=channel(),b=channel();
  host.acceptIncomingOnHost(a,'p2p');
  host.acceptIncomingOnHost(b,'p2p');
  assert.equal(host.guests.size,2);
  assert.ok(!a.closed);
});


for(const [rule,marks,points] of [
  ['radar',[[100,180,120],[230,210,170],[100,184,250],[123,200,180]],[400,610,534,503]],
  ['slalom',[[0,0,100,60,60,0,100],[100,100,60,60,0,100,60],[60,60,60,60,60,60,60],[100,0,100,0,100,0,100]],[320,480,420,400]],
  ['sectors',[[900,1800,2700,3900,4700],[950,1660,2440,3440,4800],[1100,2000,3100,4100,4900],[1300,2200,3100,4000,5000]],[2,2,1,1]]
]){
  test(rule+' relays a four-player scorecard, breaks ties by finish time and clears it on rematch',async t=>{
    const {host,players}=await grid(t,rule,3);
    for(const [slot,room] of players.entries()){
      for(const value of marks[slot])assert.equal(room.recordGate(value),true);
      assert.equal(room.recordGate(marks[slot][0]),false);
    }
    await flush();
    for(const room of players)assert.deepEqual(room.trial.marks,marks);
    for(const [i,room] of players.entries())room.finish(47+i);
    await flush();
    for(const room of players){
      assert.equal(room.phase,'result');
      const rows=room.finalStandings();
      assert.deepEqual(rows.map(r=>r.slot),host.finalStandings().map(r=>r.slot));
      for(const row of rows){
        assert.equal(row.points,points[row.slot]);
        assert.deepEqual(row.marks,marks[row.slot]);
      }
      assert.equal(rows[0].slot,rule==='sectors'?0:1);
    }
    assert.ok(host.updateSetup({...host.setup,rule:'drift'}));
    await flush();
    for(const room of players){
      assert.equal(room.lastResult.trial,rule);
      assert.equal(room.finalStandings()[0].points,Math.max(...points));
      room.ready();
    }
    await flush();
    for(const room of players){
      assert.equal(room.phase,'racing');
      assert.equal(room.trial,null);
      assert.equal(room.round,2);
      assert.equal(room.lastResult,null);
    }
  });
}

test('host validates the sender, round and prefix of trial records before accepting a finish',async t=>{
  const {host,players}=await grid(t,'radar');
  const entry=host.guests.get(1);
  const packet={kind:'trial-marks',round:1,slot:2,marks:[100]};
  host.receiveFromGuest(entry,{...packet,round:0});
  host.receiveFromGuest(entry,{...packet,marks:[500]});
  assert.deepEqual(host.trial.marks[1],[]);
  host.receiveFromGuest(entry,packet);
  host.receiveFromGuest(entry,{...packet,marks:[250,120]});
  assert.deepEqual(host.trial.marks[1],[100]);
  assert.deepEqual(host.trial.marks[2],[]);
  host.receiveFromGuest(entry,{kind:'finish',round:1,time:49,marks:[100]});
  assert.equal(entry.finish,null);
  host.receiveFromGuest(entry,{kind:'finish',round:1,time:49,marks:[100,191,260]});
  await flush();
  assert.deepEqual(players[2].trial.marks[1],[100,191,260]);
  assert.equal(players[2].opponents.get(1).finish,49);
});

test('a legacy guest cannot silently miss a change to a new rule',async t=>{
  const {host,join}=session(t);
  await flush();
  await join();
  host.guests.get(1).trials=false;
  for(const rule of ['bomb','slalom','sectors','radar'])assert.equal(host.updateSetup({...host.setup,rule}),false);
  assert.equal(host.updateSetup({...host.setup,rule:'items'}),true);
});

test('a pending handshake times out without ejecting the waiting host',async t=>{
  const {host,tick}=session(t);
  await flush();
  const a=Object.assign(new EventEmitter(),{open:false,close(){this.closed=true;}});
  host.acceptIncomingOnHost(a,'p2p');
  for(let i=0;i<23;i++)await tick();
  assert.equal(a.closed,true);
  assert.equal(host.phase,'waiting');
  assert.equal(host.canHostAccept(),true);
});

test('relay fallback reclaims an occupied two-player slot only if direct never opened',async t=>{
  const {host,join}=session(t);
  await flush();
  const direct=Object.assign(new EventEmitter(),{open:false,close(){this.closed=true;}});
  host.acceptIncomingOnHost(direct,'p2p');
  const guest=await join();
  assert.equal(direct.closed,true);
  assert.equal(host.phase,'lobby');
  assert.equal(guest.phase,'lobby');
  assert.equal(host.canHostAccept('relay'),false);
  assert.equal(host.playerCount(),2);
});

test('a gate in flight at the deadline is excluded from both final scorecards',async t=>{
  const {host,players,tick}=await grid(t,'radar',1);
  const guest=players[1];
  for(const speed of [214,199,220])host.recordGate(speed);
  guest.recordGate(210);
  await flush();
  host.finish(50);
  await flush();
  const send=guest.conn.send.bind(guest.conn);
  guest.conn.send=m=>{if(m.kind!=='trial-marks')send(m);};
  guest.recordGate(198);
  for(let i=0;i<44;i++)await tick();
  assert.equal(guest.phase,'result');
  assert.equal(guest.localFinish,null);
  assert.deepEqual(guest.finalStandings().map(r=>r.marks),host.finalStandings().map(r=>r.marks));
});
