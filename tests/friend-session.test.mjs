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
