import test from 'node:test';
import assert from 'node:assert/strict';
import {MqttRelayConn,createMqttRelay,GUANGZHOU,activeRelays} from '../src/ws-relay.mjs';
import {makeMockMqttBroker} from './helpers/mock-mqtt.mjs';

const wait = ms => new Promise(r => setTimeout(r, ms));

test('MqttRelayConn multiplexes multiple guests onto virtual connections on one host socket', async t => {
  const {MockWS} = makeMockMqttBroker();
  const opts = {code: 'PARTY234', brokers: ['wss://b1.test/mqtt'], retryDelayMs: 10, WebSocketImpl: MockWS};
  const hostHub = new MqttRelayConn({...opts, host: true});
  const accepted = [];
  hostHub.on('connection', vc => accepted.push(vc));

  const g1 = new MqttRelayConn({...opts, host: false});
  const g2 = new MqttRelayConn({...opts, host: false});
  t.after(() => { hostHub.close(); g1.close(); g2.close(); });

  await wait(25);
  assert.ok(hostHub.open && g1.open && g2.open);

  const g1Inbox = [], g2Inbox = [], h1Inbox = [], h2Inbox = [];
  g1.on('data', d => g1Inbox.push(d));
  g2.on('data', d => g2Inbox.push(d));
  hostHub.on('connection', vc => {
    const bucket = accepted.length === 1 ? h1Inbox : h2Inbox;
    vc.on('data', d => bucket.push(d));
  });

  g1.send({kind: 'relay-join', name: 'P2'});
  g2.send({kind: 'relay-join', name: 'P3'});
  await wait(25);

  assert.equal(accepted.length, 2);
  accepted[0].send({kind: 'offer', slot: 1});
  accepted[1].send({kind: 'offer', slot: 2});
  await wait(25);

  // Isolated routing: each guest only receives packets addressed to its sid
  assert.deepEqual(g1Inbox, [{kind: 'offer', slot: 1}]);
  assert.deepEqual(g2Inbox, [{kind: 'offer', slot: 2}]);
});

test('MqttRelayConn recovers transparently from transient WebSocket drop and flushes control packets', async t => {
  const {MockWS} = makeMockMqttBroker();
  const opts = {code: 'RECOV789', brokers: ['wss://b1.test/mqtt', 'wss://b2.test/mqtt'], retryDelayMs: 12, WebSocketImpl: MockWS};
  const host = new MqttRelayConn({...opts, host: true});
  const guest = new MqttRelayConn({...opts, host: false});
  t.after(() => { host.close(); guest.close(); });

  let guestClosed = false, hostReceived = [];
  guest.on('close', () => { guestClosed = true; });
  guest.on('error', () => { guestClosed = true; });
  host.on('data', d => hostReceived.push(d));

  await wait(25);
  guest.send({kind: 'relay-join'});
  await wait(25);
  assert.equal(hostReceived.length, 1);

  // Simulate sudden 4G/Wi-Fi WebSocket drop on guest mid-race
  guest.ws.drop();
  assert.equal(guestClosed, false, 'transient WS drop must trigger silent recovery instead of terminating');
  // Ephemeral pose is dropped while control packet finish is queued during reconnect
  guest.send({kind: 'pose', p: [1, 2, 3]});
  guest.send({kind: 'finish', time: 58.42});

  await wait(45);
  assert.equal(guestClosed, false);
  assert.ok(guest.open && guest.ws?.readyState === 1);
  assert.ok(hostReceived.some(m => m.kind === 'finish' && m.time === 58.42), 'queued finish packet delivered after reconnect');
  assert.ok(!hostReceived.some(m => m.kind === 'pose'), 'ephemeral pose not backlogged during reconnect');
});

const settled = () => new Promise(resolve => setImmediate(resolve));

test('a guest hops once and reaches a host on the second broker using its virtual connection', async t => {
  const A = makeMockMqttBroker(), B = makeMockMqttBroker();
  const urls = [];
  const brokers = ['wss://a.test/mqtt', 'wss://b.test/mqtt'];
  class Socket {
    constructor(url) {
      urls.push(url);
      return url === brokers[0] ? new A.MockWS(url) : new B.MockWS(url);
    }
  }
  const guest = new MqttRelayConn({host:false, code:'MOVE789A', brokers, WebSocketImpl:Socket});
  const host = new MqttRelayConn({host:true, code:'MOVE789A', brokers:[brokers[1]], WebSocketImpl:B.MockWS});
  t.after(() => {host.close(); guest.close();});
  const messages = [];
  guest.on('data', packet => messages.push(packet));
  host.on('connection', conn => conn.send({kind:'offer',slot:1}));
  await settled();
  guest.send({kind:'relay-join'});
  await settled();
  assert.deepEqual(messages, []);
  const stale = guest.ws;
  const staleError = stale.onerror, staleClose = stale.onclose, staleMessage = stale.onmessage;
  guest.hopBroker();
  guest.hopBroker(); // a second request during the handshake must not cancel the switch
  await settled();
  staleError();
  staleClose();
  staleMessage({data: new Uint8Array([0x20,2,0,1]).buffer});
  assert.deepEqual(urls, brokers);
  assert.equal(A.sockets.size,0);
  guest.send({kind:'relay-join'});
  await settled();
  assert.deepEqual(messages, [{kind:'offer',slot:1}]);
  guest.hopBroker(); // a late timer after an offer must not detach the player
  assert.deepEqual(urls, brokers);
});

test('a recovery queues virtual-peer control messages until MQTT subscription is confirmed', async t => {
  const {MockWS} = makeMockMqttBroker();
  let resume;
  class PausedSubscribe extends MockWS {
    send(bytes) {
      if ((bytes[0] >> 4) === 8 && this.pause) {
        resume = () => super.send(bytes);
        return;
      }
      super.send(bytes);
    }
  }
  const opts = {code:'QUEUE234',brokers:['wss://a.test/mqtt'],retryDelayMs:1};
  const host = new MqttRelayConn({...opts,host:true,WebSocketImpl:PausedSubscribe});
  const guest = new MqttRelayConn({...opts,host:false,WebSocketImpl:MockWS});
  t.after(() => { host.close(); guest.close(); });
  let connection;
  const inbox = [];
  host.on('connection', conn => {connection=conn;});
  guest.on('data',packet => inbox.push(packet));
  await settled();
  guest.send({kind:'relay-join'});
  await settled();
  assert.ok(connection.open);
  PausedSubscribe.prototype.pause = true;
  host.ws.drop();
  connection.send({kind:'load'});
  await wait(25);
  assert.ok(resume);
  assert.equal(host.ws.readyState,1);
  connection.send({kind:'pose'});
  connection.send({kind:'go'});
  await settled();
  assert.deepEqual(inbox,[]);
  resume();
  await settled();
  assert.deepEqual(inbox,[{kind:'load'},{kind:'go'}]);
  assert.ok(connection.open);
});

test('a declined MQTT subscription skips that broker instead of reporting a ready room', async t => {
  const {MockWS} = makeMockMqttBroker();
  const brokers = ['wss://a.test/mqtt','wss://b.test/mqtt'];
  class Refused extends MockWS {
    send(bytes) {
      if (this.url === brokers[0] && bytes[0] === 0x82) {
        queueMicrotask(() => this.onmessage?.({data:new Uint8Array([0x90,3,0,1,0x80]).buffer}));
        return;
      }
      super.send(bytes);
    }
  }
  const conn = new MqttRelayConn({host:true,code:'FAIL2345',brokers,WebSocketImpl:Refused});
  t.after(()=>conn.close());
  let count = 0;
  conn.on('open',()=>count++);
  await settled();
  assert.equal(count,1);
  assert.equal(conn.currentUrl,brokers[1]);
});

// Use a tagged payload so a missing encode/decode cannot pass by accident.
const tagged = {
  async encode(text) {return new TextEncoder().encode('tag:' + text);},
  async decode(payload) {
    const raw = new TextDecoder().decode(payload);
    if (!raw.startsWith('tag:')) throw new Error('invalid frame');
    return raw.slice(4);
  }
};

function pairWithCodec(t, hostCodec, guestCodec) {
  const {MockWS} = makeMockMqttBroker();
  const opts = {code:'OPAQUE12', brokers:['wss://a.test/mqtt'], WebSocketImpl:MockWS, retryDelayMs:1};
  const host = new MqttRelayConn({...opts,host:true,codec:hostCodec});
  const guest = new MqttRelayConn({...opts,host:false,codec:guestCodec});
  const hostMessages = [], guestMessages = [];
  host.on('connection', conn => {
    conn.on('data', msg => hostMessages.push(msg.kind));
    conn.send({kind:'offer'});
  });
  guest.on('data', msg => guestMessages.push(msg.kind));
  t.after(() => {host.close();guest.close();});
  return {host,guest,hostMessages,guestMessages};
}

test('the optional codec orders virtual relay traffic and skips rejected frames', async t => {
  const order = [];
  let unblock;
  const hostCodec = {...tagged, async decode(payload) {
    const text = await tagged.decode(payload);
    const {d} = JSON.parse(text);
    order.push(d.kind);
    if (d.kind === 'relay-join') await new Promise(resolve => {unblock=resolve;});
    if (d.kind === 'invalid') throw new Error('bad message');
    return text;
  }};
  const {guest,hostMessages,guestMessages} = pairWithCodec(t,hostCodec,tagged);
  await settled();
  guest.send({kind:'relay-join'});
  guest.send({kind:'invalid'});
  guest.send({kind:'ready'});
  await settled();
  assert.deepEqual(order,['relay-join']);
  assert.deepEqual(hostMessages,[]);
  unblock();
  await settled();
  assert.deepEqual(order,['relay-join','invalid','ready']);
  assert.deepEqual(hostMessages,['relay-join','ready']);
  assert.deepEqual(guestMessages,['offer']);
});

test('an interrupted async encode retries controls once and drops old poses', async t => {
  let unblock,blocked = false;
  const guestCodec = {...tagged, async encode(text) {
    if (!blocked && JSON.parse(text).d.kind === 'finish') {
      blocked=true;
      await new Promise(resolve => {unblock=resolve;});
    }
    return tagged.encode(text);
  }};
  const {guest,hostMessages} = pairWithCodec(t,tagged,guestCodec);
  await settled();
  guest.send({kind:'relay-join'});
  await settled();
  guest.send({kind:'finish'});
  guest.send({kind:'pose'});
  guest.ws.drop();
  guest.send({kind:'ready'});
  await wait(25);
  assert.deepEqual(hostMessages,['relay-join','finish','ready']);
  unblock();
  await settled();
  assert.deepEqual(hostMessages,['relay-join','finish','ready']);
});

test('decodes from a replaced socket cannot affect the recovered session', async t => {
  let unblock;
  const guestCodec = {...tagged, async decode(bytes) {
    const text=await tagged.decode(bytes);
    if (JSON.parse(text).d.kind==='old') await new Promise(resolve => {unblock=resolve;});
    return text;
  }};
  const {host,guest,guestMessages} = pairWithCodec(t,tagged,guestCodec);
  await settled();
  guest.send({kind:'relay-join'});
  await settled();
  const peer=host.peers.get(guest.sid);
  peer.send({kind:'old'});
  await settled();
  guest.ws.drop();
  await wait(25);
  peer.send({kind:'new'});
  await settled();
  unblock();
  await settled();
  assert.deepEqual(guestMessages,['offer','new']);
});

test('a codec does not starve a second driver in a same-frame host broadcast', async t => {
  const {host,guest,guestMessages} = pairWithCodec(t,tagged,tagged);
  const second = new MqttRelayConn({host:false,code:host.code,brokers:host.brokers,
    WebSocketImpl:host.WebSocketImpl,codec:tagged});
  t.after(()=>second.close());
  const received = [];
  second.on('data',p=>received.push(p.kind));
  await settled();
  for (const driver of [guest,second]) driver.send({kind:'relay-join'});
  await settled();
  for (const peer of host.peers.values()) if (!peer.bufferSize) peer.send({kind:'pose'});
  await settled();
  assert.deepEqual(guestMessages,['offer','pose']);
  assert.deepEqual(received,['offer','pose']);
});

test('heartbeats restore a missing roster before later controls, without duplicate delivery', async t=>{
  const {host,guest,guestMessages}=pairWithCodec(t,tagged,tagged);
  await settled();
  guest.send({kind:'relay-join'});
  await settled();
  const link=host.peers.get(guest.sid);
  const send=host.ws.send.bind(host.ws);
  let drop=true;
  host.ws.send=data=>{
    if(drop && data[0]===0x30){drop=false;return;}
    send(data);
  };
  link.send({kind:'roster'});
  link.send({kind:'ready'});
  await settled();
  assert.deepEqual(guestMessages,['offer']);
  link.send({kind:'ping'});
  link.send({kind:'ping'});
  await settled();
  assert.deepEqual(guestMessages,['offer','roster','ready','ping','ping']);
  guest.send({kind:'pong'});
  await settled();
  assert.equal(host.controls.get(guest.sid).pending.length,0);
});

test('room path selection measures the peer without occupying two slots',async t=>{
  const brokers=['slow','fast'];
  const services=brokers.map(()=>makeMockMqttBroker());
  class Socket {
    constructor(url){
      const ws=new services[brokers.indexOf(url)].MockWS(url);
      const real=ws.send.bind(ws);
      ws.send=data=>{
        if(url==='slow'&&data[0]===0x30)setTimeout(()=>{if(ws.readyState===1)real(data);},55);
        else real(data);
      };
      return ws;
    }
  }
  const opts={brokers,code:'ROUTE012',WebSocketImpl:Socket};
  const host=createMqttRelay({...opts,host:true});
  const guest=createMqttRelay({...opts,host:false});
  t.after(()=>{guest.close();host.close();});
  let count=0;
  host.on('connection',link=>{count++;link.send({kind:'offer'});});
  await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(Error('no route')),2500);
    guest.on('open',()=>guest.send({kind:'relay-join'}));
    guest.on('data',()=>{clearTimeout(timeout);resolve();});
  });
  assert.equal(guest.winner.currentUrl,'fast');
  assert.equal(count,1);
  assert.equal(services[0].sockets.size,1);
  guest.close();host.close();
  for(const svc of services)assert.equal(svc.sockets.size,0);
});

test('path selection works with only the secondary service online',async t=>{
  const {MockWS}=makeMockMqttBroker();
  class Socket {
    constructor(url){
      if(url==='offline')throw new Error('unreachable');
      return new MockWS(url);
    }
  }
  const opts={brokers:['offline','other'],code:'NORD2345',WebSocketImpl:Socket};
  const host=createMqttRelay({...opts,host:true});
  const guest=createMqttRelay({...opts,host:false});
  t.after(()=>{guest.close();host.close();});
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('secondary failed')),2000);
    guest.on('open',()=>{clearTimeout(timer);resolve();});
  });
  assert.equal(guest.winner.currentUrl,'other');
});


test('the leased address is disabled before expiry and public routes remain',()=>{
  const before=activeRelays(Date.UTC(2027,0,15));
  assert.equal(before[0],GUANGZHOU);
  assert.deepEqual(activeRelays(Date.UTC(2027,5,29)),before.slice(1));
  assert.equal(before.length,3);
});

test('the regional link only sends an opaque topic and binary packets after ready', async t=>{
  const writes=[];
  class Wire {
    constructor(url,proto){
      this.protocol=proto;
      this.readyState=1;
      queueMicrotask(()=>this.onopen());
    }
    send(packet){writes.push(packet);}
    close(){this.readyState=3;}
  }
  const code='v2-'+('f'.repeat(32));
  const peer=new MqttRelayConn({host:false,codec:tagged,code,brokers:[GUANGZHOU],WebSocketImpl:Wire});
  t.after(()=>peer.close());
  await settled();
  assert.equal(peer.open,false);
  assert.equal(peer.ws.protocol,'nordrun.v1');
  assert.deepEqual(writes,['g:'+code]);
  peer.ws.onmessage({data:'ready'});
  peer.send({kind:'relay-join'});
  await settled();
  assert.equal(writes.length,2);
  const json=JSON.parse(await tagged.decode(writes[1]));
  assert.equal(json.d.kind,'relay-join');
  const incoming=await tagged.encode(JSON.stringify({f:'h',t:peer.sid,d:{kind:'hello'}}));
  let got;
  peer.on('data',d=>{got=d;});
  peer.ws.onmessage({data:incoming.buffer});
  await settled();
  assert.deepEqual(got,{kind:'hello'});
});

test('a regional socket without the host cannot win over a shared public route',async t=>{
  const {MockWS}=makeMockMqttBroker();
  class Socket {
    constructor(url){
      if(url!==GUANGZHOU)return new MockWS(url);
      const ws=new MockWS(url);
      ws.send=packet=>{
        if(typeof packet==='string')queueMicrotask(()=>ws.onmessage?.({data:'ready'}));
      };
      return ws;
    }
  }
  const opts={code:'v2-'+'a'.repeat(32),codec:tagged,WebSocketImpl:Socket};
  const host=new MqttRelayConn({...opts,host:true,brokers:['public']});
  const guest=createMqttRelay({...opts,host:false,brokers:[GUANGZHOU,'public']});
  t.after(()=>{guest.close();host.close();});
  await settled();
  assert.ok(guest.routes[0].link.subscribed);
  guest.choose(true);
  assert.ok(guest.open);
  assert.equal(guest.winner.currentUrl,'public');
});
