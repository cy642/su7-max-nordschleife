import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {FriendRoom, gridLane, packPose, parseRoom, poseAt, raceGap, readSetup, roomCode, unpackPose} from '../src/friend-room.mjs';
import {ROUTES} from '../src/routes.mjs';

const setup = {route:'nord', vehicle:'max', mode:'sprint', weather:'rain'};
const car = {s:10, lane:1.25, v:20, h:0, steer:.15, roll:-.012, pitch:.021};

test('room codes round trip as typed codes and invitation links', () => {
  const code = roomCode();
  assert.match(code, /^[A-HJ-NP-Z2-9]{8}$/);
  assert.equal(parseRoom(code), code);
  assert.equal(parseRoom('  abcd- ef23 '), 'ABCDEF23');
  assert.equal(parseRoom('https://example.test/game/?v=3.3#room=abcd-ef23'), 'ABCDEF23');
  for (const value of [null, '', 'ABCDEF2', 'ABCDEFG23', 'ABCDEFIO', 'ABCDEF01', 'ABCDEF2!']) {
    assert.equal(parseRoom(value), '');
  }
});

test('peer setup accepts only known settings, dropping unrelated fields', () => {
  assert.deepEqual(readSetup({...setup, credits:9000}), setup);
  for (const override of [{route:'__proto__'}, {vehicle:'constructor'}, {mode:'solo'},
    {weather:'unknown'}, {route:['nord']}, {mode:null}]) {
    assert.equal(readSetup({...setup, ...override}), null);
  }
});

test('pose encoding preserves units and rejects malformed or out-of-range frames', () => {
  const p = packPose(car, .625, .72, true);
  assert.deepEqual(p, [625, 1000, 125, 2000, 0, 15, -12, 21, 72, 1]);
  const decoded = unpackPose(p, 100);
  for (const [key,value] of Object.entries({...car,t:.625,wing:.72,brake:true})) {
    assert.equal(decoded[key], value);
  }
  for (const bad of [null, {}, p.slice(1), [...p,0], p.with(1,NaN), p.with(3,'300'), p.with(4,.5)]) {
    assert.equal(unpackPose(bad, 100), null);
  }
  [-1,11000,-1000,14000,801,101,-201,201,101,2].forEach((value,i) => {
    assert.equal(unpackPose(p.with(i,value), 100), null, 'out of range field '+i);
  });
});

test('interpolation holds discrete inputs and bounds extrapolation by time and finish', () => {
  const a = unpackPose(packPose(car, 1, 0, false), 100);
  const b = {...a, t:2, s:30, lane:-car.lane, wing:1, brake:true};
  assert.equal(poseAt([], 0, 100), null);
  assert.deepEqual(poseAt([a,b], .5, 100), a);
  const mid = poseAt([a,b], 1.5, 100);
  assert.equal(mid.s, 20);
  assert.equal(mid.lane, 0);
  assert.equal(mid.wing, .5);
  assert.equal(mid.brake, false);
  assert.equal(poseAt([a,b], 2, 100).brake, true);
  assert.equal(poseAt([a,b], 5, 100).s, 33);
  assert.equal(poseAt([a,b], 5, 31).s, 31);
  assert.equal(b.s, 30);
});

test('a delayed opponent cannot make both drivers appear to be leading', () => {
  const records = (t,speed) => Array.from({length:21},(_,i)=>{
    const time=t-(20-i)*.05;
    return {t:time,s:time*speed};
  });
  const local=records(5,40),delayed=records(4.67,40);
  assert.ok(Math.abs(raceGap(local,delayed))<.001);
  assert.ok(Math.abs(raceGap(delayed,local))<.001);
  const faster=records(5,45);
  assert.ok(Math.abs(raceGap(faster,delayed)-4.67*5)<.001);
  assert.equal(raceGap(faster,delayed),-raceGap(delayed,faster));
  assert.equal(raceGap(local,records(3,40)),null);
  assert.equal(raceGap(local,[]),null);
});

// Two JSON endpoints with independent clock origins and 20 ms of one-way latency.
function pair(t, settings = setup) {
  let now = 1000;
  const queue = [];
  const prepared = [];
  function advance(ms) {
    const end = now + ms;
    while (queue.length && queue[0].at <= end) {
      const {at, deliver} = queue.shift();
      now = at;
      deliver();
    }
    now = end;
  }
  function link(target, options) {
    return Object.assign(new EventEmitter(), options, {
      open:true,
      send(packet) {
        const data = JSON.stringify(packet);
        queue.push({at:now+20, deliver:()=>target.conn.emit('data', JSON.parse(data))});
      }
    });
  }
  class Peer extends EventEmitter {
    constructor(id) { super(); this.id = id; }
    connect(id, options) {
      assert.equal(id, host.peer.id);
      host.peer.emit('connection', link(guest, options));
      return link(host, options);
    }
    destroy() { this.removeAllListeners(); }
  }
  const callbacks = {Peer, change(){}, prepare:s=>prepared.push(s)};
  const host = new FriendRoom({...callbacks, host:true, setup:settings, now:()=>now});
  const guest = new FriendRoom({...callbacks, host:false, code:host.code, now:()=>now+90000});
  t.after(()=>{ host.close(false); guest.close(false); });
  host.open();
  host.peer.emit('open');
  assert.equal(host.phase, 'waiting');
  guest.open();
  guest.peer.emit('open');
  host.conn.emit('open');
  guest.conn.emit('open');
  advance(100);
  assert.equal(host.phase, 'lobby');
  assert.equal(guest.phase, 'lobby');
  assert.deepEqual(guest.setup, settings);

  function start() {
    const phase = host.phase;
    guest.ready();
    guest.ready();
    advance(100);
    assert.equal(host.phase, phase);
    assert.ok(host.theirs && !host.mine);
    host.ready();
    advance(100);
    assert.equal(host.phase, 'racing');
    assert.equal(guest.phase, 'racing');
    assert.equal(prepared.length, 2*host.round);
    assert.equal(host.seconds(), guest.seconds());
    assert.ok(host.seconds() < -3);
    advance(host.start + 3000 - now);
    assert.equal(host.seconds(), 0);
    assert.equal(guest.seconds(), 0);
  }
  function drive(seconds) {
    for (let i=0; i<seconds; i++) {
      advance(1000);
      guest.tick();
      host.tick();
    }
  }
  return {host,guest,advance,start,drive};
}

test('an extra guest cannot displace a connected driver', t => {
  const {host,guest,start} = pair(t);
  const occupant = host.conn;
  let notice;
  const extra = Object.assign(new EventEmitter(), {
    label:occupant.label, serialization:occupant.serialization,
    close(){}, send(data){notice=data.kind;}
  });
  host.peer.emit('connection',extra);
  extra.emit('open');
  assert.equal(notice,'full');
  assert.equal(host.conn,occupant);
  start();
  assert.equal(guest.phase,'racing');
});

test('invalid invitations fail locally before contacting the matching service', () => {
  let attempts = 0;
  const Peer = class { constructor(){ attempts++; } };
  const room = new FriendRoom({Peer,host:false,code:'O0I1',change(){}});
  room.open();
  assert.equal(room.phase,'error');
  assert.ok(room.closed);
  assert.equal(attempts,0);
});

test('a player can cancel before the matching service is ready', () => {
  let closed = false;
  const Peer = class extends EventEmitter {
    destroy(){ closed = true; }
    connect(){ assert.fail('late connection'); }
  };
  const room = new FriendRoom({Peer,host:false,code:'ABCDEF23',change(){}});
  room.open();
  room.close();
  room.peer.emit('open');
  assert.ok(room.closed && closed);
});

test('both players start together, see mirrored times, then swap lanes on rematch', t => {
  const {host,guest,advance,start,drive} = pair(t);
  assert.equal(host.rtt, 40);
  guest.receive({kind:'load',round:0});
  assert.equal(guest.phase, 'lobby');
  start();
  assert.equal(host.total, ROUTES.nord.sprint);
  assert.equal(host.sample(0).lane, gridLane(false,1));
  assert.equal(guest.sample(0).lane, gridLane(true,1));
  assert.equal(host.sample(0).lane, -guest.sample(0).lane);
  drive(60);
  guest.finish(60);
  guest.finish(61);
  advance(2000);
  assert.equal(host.phase, 'racing');
  assert.equal(host.otherFinish, 60);
  host.finish(62);
  advance(100);
  for (const room of [host,guest]) {
    assert.equal(room.phase, 'result');
    assert.ok(!room.mine && !room.theirs);
  }
  assert.deepEqual([guest.localFinish,guest.otherFinish], [60,62]);
  assert.deepEqual([host.localFinish,host.otherFinish], [62,60]);
  start();
  assert.equal(host.round, 2);
  assert.equal(guest.round, 2);
  assert.equal(host.sample(0).lane, gridLane(true,1));
  assert.equal(guest.sample(0).lane, gridLane(false,1));
  drive(62);
  guest.receive({kind:'result',round:1,host:62,guest:null});
  host.receive({kind:'finish',round:1,time:60});
  guest.receive({kind:'result',round:2,host:62,guest:null});
  for (const room of [host,guest]) {
    assert.equal(room.phase, 'racing');
    assert.equal(room.otherFinish, null);
    assert.equal(room.localFinish, null);
  }
});

test('pose delivery skips congested, out-of-order, impossible and future frames', t => {
  const {host,guest,advance,start} = pair(t);
  start();
  advance(500);
  guest.position(car, .5, .25, false);
  guest.position({...car,s:11}, .51, .25, true);
  advance(100);
  guest.conn.bufferSize = 1;
  guest.position({...car,s:12}, .6, .25, true);
  advance(100);
  guest.conn.bufferSize = 0;
  guest.conn.dataChannel = {bufferedAmount: 16000};
  guest.position({...car,s:14}, .7, .25, true);
  advance(100);
  assert.equal(host.frames.length, 2);
  for (const p of [null, packPose(car,.4,0,false), packPose({...car,s:500},.6,0,false),
    packPose(car,4,0,false)]) {
    host.receive({kind:'pose',round:1,p});
  }
  assert.equal(host.frames.length, 2);
  assert.ok(Math.abs(host.sample(.585).s - 11.7) < .001);
  assert.equal(host.sample(1).s, 13);
  guest.conn.dataChannel.bufferedAmount = 0;
  guest.position({...car,s:16}, .8, .25, true);
  advance(100);
  assert.ok(Math.abs(host.sample(.735).s - 14.7) < .001);
  assert.equal(host.sample(.9).brake, true);
  for (const time of [-1, 0, 2, 50, '60', NaN]) host.receive({kind:'finish',round:1,time});
  assert.equal(host.otherFinish, null);
});

test('remote rendering accounts for a long round trip without unbounded prediction', t => {
  const {host,start} = pair(t);
  start();
  host.frames = [{...car,t:5,s:200,v:40}];
  host.rtt = 600;
  assert.ok(Math.abs(host.sample(5.3).s - 212) < .001);
  host.rtt = 2000;
  assert.ok(Math.abs(host.sample(10).s - 218) < .001);
  assert.equal(host.frames[0].s, 200);
  assert.equal(host.otherFinish, null);
});

test('a mismatched result cannot replace a recorded finish, even on the same round', t => {
  const {host,guest,advance,drive} = pair(t);
  host.ready();
  advance(100);
  assert.equal(guest.theirs, true);
  guest.ready();
  advance(200);
  assert.equal(host.phase, 'racing');
  advance(host.start + 3000 - host.now());
  drive(56);
  host.finish(56);
  advance(100);
  assert.equal(guest.otherFinish, 56);
  guest.receive({kind:'result',round:1,host:54,guest:null});
  guest.receive({kind:'result',round:1,host:56,guest:55});
  guest.receive({kind:'result',round:1,host:56});
  guest.receive({kind:'result',round:1,host:56,guest:null});
  assert.equal(guest.phase, 'racing');
  drive(3);
  guest.finish(59.1);
  advance(100);
  assert.equal(host.phase, 'result');
  assert.equal(guest.phase, 'result');
  guest.conn.emit('close');
  assert.ok(guest.endedAfterResult);
  assert.deepEqual([guest.localFinish,guest.otherFinish], [59.1,56]);
});

for (const kind of ['load','go','result']) {
  test('a failed '+kind+' send keeps the room closed in the error state', t => {
    const {host,guest,advance,start,drive} = pair(t);
    const send = host.conn.send;
    host.conn.send = packet => {
      if (packet.kind === kind) throw new Error('channel unavailable');
      send(packet);
    };
    if (kind === 'result') {
      start();
      drive(60);
      guest.finish(60);
      advance(200);
      host.finish(60.2);
    } else {
      guest.ready();
      advance(100);
      host.ready();
    }
    advance(200);
    assert.ok(host.closed);
    assert.equal(host.phase, 'error');
  });
}

for (const remaining of [30, 10]) {
  test('both devices agree on a finish sent '+remaining+' ms before timeout', t => {
    const {host,guest,advance,start,drive} = pair(t);
    start();
    drive(60);
    host.finish(60);
    drive(29);
    advance(1000 - remaining);
    const time = guest.seconds();
    guest.finish(time);
    advance(remaining);
    host.tick();
    advance(100);
    assert.equal(host.phase, 'result');
    assert.equal(guest.phase, 'result');
    assert.equal(guest.otherFinish, 60);
    // At 10 ms remaining, the host has already settled by the time the finish arrives.
    const expected = remaining > 20 ? time : null;
    assert.equal(host.otherFinish, expected);
    assert.equal(guest.localFinish, expected);
  });
}

for (const slow of ['host','guest']) {
  test('waits for the first rendered frame of the '+slow+' before setting the start time', async t => {
    const pairState = pair(t);
    const {host,guest,advance} = pairState;
    let render;
    pairState[slow].prepare = () => new Promise(done => { render = done; });
    host.ready();
    guest.ready();
    advance(5000);
    host.tick();
    guest.tick();
    advance(100);
    assert.equal(host.phase, 'loading');
    assert.equal(guest.phase, 'loading');
    render();
    await Promise.resolve();
    advance(200);
    assert.equal(host.phase, 'racing');
    assert.equal(guest.phase, 'racing');
    assert.equal(host.seconds(), guest.seconds());
    assert.ok(host.seconds() < -3);
  });
}

test('leaving while the track loads never starts a late countdown', async t => {
  const {host,guest,advance} = pair(t);
  let render;
  host.prepare = () => new Promise(done => { render = done; });
  host.ready();
  guest.ready();
  advance(100);
  host.close();
  render();
  await Promise.resolve();
  advance(100);
  assert.ok(host.closed);
  assert.equal(host.start, undefined);
  assert.equal(guest.phase, 'error');
});

test('loading times out if the second device never confirms the track is ready', t => {
  const {host,guest,advance} = pair(t);
  host.ready();
  advance(100);
  const send = guest.conn.send;
  guest.conn.send = packet => { if (packet.kind !== 'loaded') send(packet); };
  guest.ready();
  advance(200);
  assert.equal(host.phase, 'loading');
  assert.equal(guest.phase, 'loading');
  advance(36000);
  host.tick();
  assert.equal(host.phase, 'error');
  assert.ok(host.closed);
});

test('full race settles unfinished player after the grace period while connected', t => {
  const {host,guest,advance,start,drive} = pair(t, {...setup,mode:'full'});
  start();
  assert.equal(guest.total, ROUTES.nord.length);
  drive(300);
  guest.finish(300);
  advance(20);
  drive(29);
  assert.equal(guest.phase, 'racing');
  assert.equal(host.phase, 'racing');
  drive(1);
  advance(100);
  assert.equal(host.phase, 'result');
  assert.equal(guest.phase, 'result');
  assert.deepEqual([host.localFinish,host.otherFinish], [null,300]);
  assert.deepEqual([guest.localFinish,guest.otherFinish], [300,null]);
});

test('a delayed finish packet cannot keep the guest racing after the host timeout', t => {
  const {host,guest,start,advance,drive} = pair(t);
  start();
  drive(60);
  const send = host.conn.send;
  let delayed;
  host.conn.send = packet => {
    if (packet.kind === 'finish') delayed = packet;
    else send(packet);
  };
  host.finish(60);
  advance(2000);
  send(delayed);
  drive(28);
  advance(100);
  assert.equal(host.phase, 'result');
  assert.equal(guest.phase, 'result');
  assert.equal(guest.otherFinish, 60);
  assert.equal(guest.localFinish, null);
});

test('an unresponsive peer stops a race without awarding a finish', t => {
  const {host,guest,advance,start} = pair(t);
  start();
  advance(15000);
  host.tick();
  guest.conn.emit('close');
  for (const room of [host,guest]) {
    assert.ok(room.closed);
    assert.equal(room.phase, 'error');
    assert.equal(room.localFinish, null);
    assert.equal(room.otherFinish, null);
  }
});

test('incoming offer arriving before local conn.open buffers hello instead of dropping', t => {
  let now = 1000;
  const sent = [];
  const conn = Object.assign(new EventEmitter(), {
    open: false, label: 'nordrun-duel-1', serialization: 'json',
    send(pkt) { assert.ok(this.open, 'must not send before open'); sent.push(pkt); },
    close() {}
  });
  class Peer extends EventEmitter {
    connect() { return conn; }
    destroy() {}
  }
  const guest = new FriendRoom({Peer, host:false, code:'ABCDEF23', change(){}, now:()=>now});
  t.after(() => guest.close(false));
  guest.open();
  guest.peer.emit('open');
  // Simulate DataChannel delivering host offer a few ms before PeerJS flips conn.open
  conn.emit('data', {kind:'offer', round:0, setup});
  assert.equal(guest.phase, 'lobby');
  assert.equal(guest.closed, false);
  assert.equal(sent.length, 0);
  conn.open = true;
  conn.emit('open');
  assert.ok(sent.some(p => p.kind === 'hello'), 'buffered hello flushes on open');
});

test('waiting host survives a failed join attempt and accepts a retry instead of closing', t => {
  let now = 1000;
  const sent = [];
  class Peer extends EventEmitter { destroy() {} }
  const host = new FriendRoom({Peer, host:true, setup, change(){}, now:()=>now});
  t.after(() => host.close(false));
  host.open();
  host.peer.emit('open');
  assert.equal(host.phase, 'waiting');

  // First attempt fails ICE before opening
  const badConn = Object.assign(new EventEmitter(), {
    open: false, label: 'nordrun-duel-1', serialization: 'json', send() {}, close() {}
  });
  host.peer.emit('connection', badConn);
  badConn.emit('error', new Error('NegotiationFailed'));
  assert.equal(host.phase, 'waiting', 'host must stay waiting after failed join attempt');
  assert.equal(host.closed, false);

  // Second attempt succeeds
  const goodConn = Object.assign(new EventEmitter(), {
    open: false, label: 'nordrun-duel-1', serialization: 'json',
    send(pkt) { sent.push(pkt); }, close() {}
  });
  host.peer.emit('connection', goodConn);
  goodConn.open = true;
  goodConn.emit('open');
  goodConn.emit('data', {kind:'hello', round:0});
  assert.equal(host.phase, 'lobby');
  assert.ok(sent.some(p => p.kind === 'offer'));
});

test('signalling disconnect while waiting triggers reconnect and LEAVE never kills open P2P', t => {
  let now = 1000, reconnected = 0, cleaned = 0;
  class Peer extends EventEmitter {
    constructor() { super(); this.disconnected = false; this.destroyed = false; }
    reconnect() { reconnected++; }
    _cleanupPeer() { cleaned++; }
    destroy() { this.destroyed = true; }
  }
  const host = new FriendRoom({Peer, host:true, setup, change(){}, now:()=>now});
  t.after(() => host.close(false));
  host.open();
  host.peer.emit('open');

  // Host briefly backgrounds app to share room code -> signalling drops
  host.peer.disconnected = true;
  host.peer.emit('disconnected');
  assert.equal(host.phase, 'waiting');
  assert.equal(host.closed, false);
  host.resume();
  assert.equal(reconnected, 1);

  // Once P2P channel is open, PeerJS signalling LEAVE must not tear it down
  const conn = Object.assign(new EventEmitter(), {
    open: true, peer: 'guest-peer', label: 'nordrun-duel-1', serialization: 'json',
    send() {}, close() {}
  });
  host.peer.emit('connection', conn);
  host.peer._cleanupPeer('guest-peer');
  assert.equal(cleaned, 0, 'open P2P connection must be protected from signalling LEAVE');
});

test('automatic WSS relay fallback completes handshake and race when P2P ICE fails', t => {
  let now = 1000;
  const relays = {}, queue = [];
  function flush(ms = 100) {
    const end = now + ms;
    while (queue.length && queue[0].at <= end) {
      const {at, deliver} = queue.shift();
      now = at;
      deliver();
    }
    now = end;
  }
  function makeRelay({host, code}) {
    const r = Object.assign(new EventEmitter(), {
      open: true, isRelay: true, host, code,
      send(pkt) {
        const data = JSON.stringify(pkt);
        queue.push({at: now + 20, deliver: () => {
          const other = relays[host ? 'guest' : 'host'];
          if (other?.open) other.emit('data', JSON.parse(data));
        }});
      },
      close() { this.open = false; }
    });
    relays[host ? 'host' : 'guest'] = r;
    return r;
  }
  class BrokenP2P extends EventEmitter {
    connect() {
      const c = Object.assign(new EventEmitter(), {open:false, send(){}, close(){}});
      this._c = c;
      return c;
    }
    destroy() {}
  }
  const prepared = [];
  const host = new FriendRoom({
    Peer: BrokenP2P, relay: makeRelay, host: true, setup,
    prepare: s => prepared.push(s), change() {}, now: () => now
  });
  const guest = new FriendRoom({
    Peer: BrokenP2P, relay: makeRelay, relayDelay: 5000, host: false, code: host.code,
    prepare: s => prepared.push(s), change() {}, now: () => now + 5000
  });
  t.after(() => { host.close(false); guest.close(false); });

  host.open();
  host.peer.emit('open');
  assert.equal(host.phase, 'waiting');

  guest.open();
  guest.peer.emit('open');
  // Simulate P2P ICE negotiation failure on guest
  guest.peer._c.emit('error', new Error('NegotiationFailed'));
  flush(100);

  assert.equal(guest.transport, 'relay');
  assert.equal(host.transport, 'relay');
  assert.equal(host.phase, 'lobby');
  assert.equal(guest.phase, 'lobby');
  assert.deepEqual(guest.setup, setup);

  // Ready & race over relay
  guest.ready();
  flush(50);
  host.ready();
  flush(200);
  assert.equal(host.phase, 'racing');
  assert.equal(guest.phase, 'racing');
  assert.equal(prepared.length, 2);
});

test('host lobby setup updates sync to guest and reset ready states', t => {
  const {host,guest,advance} = pair(t);
  guest.ready();
  advance(100);
  assert.equal(host.theirs, true);
  assert.equal(guest.mine, true);

  const next = {route:'fuji', vehicle:'ultra', weather:'sunset', mode:'sprint', rule:'drift'};
  assert.equal(host.updateSetup(next), true);
  advance(100);
  assert.deepEqual(guest.setup, next);
  assert.equal(host.mine, false);
  assert.equal(host.theirs, false);
  assert.equal(guest.mine, false);
  assert.equal(guest.theirs, false);
  // Guest cannot mutate setup
  assert.equal(guest.updateSetup(setup), false);
});

test('readiness sent before a setup change cannot start the new race', t => {
  const {host,guest,advance} = pair(t);
  guest.ready(); // Still in flight when the host switches weather.
  const next = {...setup, weather:'clear'};
  assert.equal(host.updateSetup(next), true);
  advance(100);
  assert.deepEqual(guest.setup, next);
  assert.equal(guest.mine, false);
  host.ready();
  advance(200);
  assert.equal(host.phase, 'lobby');
  assert.equal(host.theirs, false);
  guest.ready();
  advance(200);
  assert.equal(host.phase, 'racing');
  assert.equal(guest.phase, 'racing');
});

test('paint sync, allowlisted emotes, and horn cooldown work end-to-end', t => {
  let now = 1000;
  const hostEvents = [], guestEvents = [];
  const queue = [];
  function advance(ms) {
    const end = now + ms;
    while (queue.length && queue[0].at <= end) {
      const {at, deliver} = queue.shift();
      now = at; deliver();
    }
    now = end;
  }
  function link(target, options) {
    return Object.assign(new EventEmitter(), options, {
      open:true,
      send(packet) {
        const data = JSON.stringify(packet);
        queue.push({at:now+20, deliver:()=>target.conn.emit('data', JSON.parse(data))});
      }
    });
  }
  class Peer extends EventEmitter {
    constructor(id) { super(); this.id = id; }
    connect(id, options) { host.peer.emit('connection', link(guest, options)); return link(host, options); }
    destroy() {}
  }
  const host = new FriendRoom({Peer, host:true, setup, paint:'#ff4400', change(){}, prepare(){}, onEvent:e=>hostEvents.push(e), now:()=>now});
  const guest = new FriendRoom({Peer, host:false, code:host.code, paint:'#00ccff', change(){}, prepare(){}, onEvent:e=>guestEvents.push(e), now:()=>now+100});
  t.after(() => { host.close(false); guest.close(false); });
  host.open(); host.peer.emit('open');
  guest.open(); guest.peer.emit('open');
  host.conn.emit('open'); guest.conn.emit('open');
  advance(100);
  assert.equal(host.otherPaint, '#00ccff');
  assert.equal(guest.otherPaint, '#ff4400');

  assert.equal(guest.emote('invalid-id'), false);
  assert.equal(guest.emote('ready'), true);
  assert.equal(guest.emote('nice'), false); // anti-spam cooldown
  advance(100);
  assert.ok(hostEvents.some(e => e.type === 'emote' && e.id === 'ready'));

  // Enter race and verify horn
  guest.ready(); host.ready();
  advance(200);
  assert.equal(host.phase, 'racing');
  assert.equal(host.horn(), true);
  assert.equal(host.horn(), false); // 1s horn cooldown
  advance(100);
  assert.ok(guestEvents.some(e => e.type === 'horn'));
});

test('drift duel resolves winner by drift score and updates room scoreboard', t => {
  const driftSetup = {...setup, rule:'drift'};
  const {host,guest,advance,start,drive} = pair(t, driftSetup);
  start();
  drive(55);
  guest.score(1450);
  host.score(920);
  advance(100);
  assert.equal(host.otherDrift, 1450);
  assert.equal(guest.otherDrift, 920);
  // Host crosses slightly earlier, but Guest wins on higher drift score!
  drive(5);
  host.finish(60, 950);
  drive(1);
  guest.finish(61, 1520);
  advance(100);
  assert.equal(host.phase, 'result');
  assert.equal(guest.phase, 'result');
  assert.equal(guest.outcome(), 'win');
  assert.equal(host.outcome(), 'lose');
  assert.deepEqual(guest.wins, {mine:1, theirs:0, draws:0});
  assert.deepEqual(host.wins, {mine:0, theirs:1, draws:0});
});

test('the next race settings cannot reverse the previous drift winner', t => {
  const {host,guest,start,drive,advance} = pair(t, {...setup, rule:'drift'});
  start();
  drive(60);
  host.finish(60, 50);
  drive(1);
  guest.finish(61, 200);
  advance(100);
  assert.equal(host.phase, 'result');
  assert.equal(guest.phase, 'result');
  assert.equal(host.outcome(), 'lose');
  assert.equal(guest.outcome(), 'win');
  assert.equal(host.updateSetup(setup), true);
  advance(100);
  for (const room of [host,guest]) {
    assert.deepEqual(room.setup, setup);
    assert.equal(room.outcome(), room.host ? 'lose' : 'win');
    assert.equal(room.finalStandings()[0].slot, guest.slot);
  }
  // The next sprint really does use finish times instead of drift points.
  start();
  drive(60);
  host.finish(60);
  drive(1);
  guest.finish(61);
  advance(100);
  assert.equal(host.outcome(), 'win');
  assert.equal(guest.outcome(), 'lose');
  assert.deepEqual(host.wins, {mine:1, theirs:1, draws:0});
});

test('4-player party room syncs roster, per-guest clock offsets, pose forwarding, AI pack, and mid-race leave survival', t => {
  let now = 2000;
  const queue = [];
  function advance(ms) {
    const end = now + ms;
    while (queue.length && queue[0].at <= end) {
      const {at, deliver} = queue.shift();
      now = at;
      deliver();
    }
    now = end;
  }
  let hostRef;
  function makePairLinks(guestRoom) {
    const hostSide = Object.assign(new EventEmitter(), {
      open: true, label: 'nordrun-duel-1', serialization: 'json',
      send(pkt) {
        const raw = JSON.stringify(pkt);
        queue.push({at: now + 15, deliver: () => { if (!guestRoom.closed) guestRoom.conn.emit('data', JSON.parse(raw)); }});
      },
      close() { this.open = false; }
    });
    const guestSide = Object.assign(new EventEmitter(), {
      open: true, label: 'nordrun-duel-1', serialization: 'json',
      send(pkt) {
        const raw = JSON.stringify(pkt);
        queue.push({at: now + 15, deliver: () => { if (hostSide.open) hostSide.emit('data', JSON.parse(raw)); }});
      },
      close() { this.open = false; hostSide.emit('close'); }
    });
    return {hostSide, guestSide};
  }
  let nextGuest;
  class PartyPeer extends EventEmitter {
    constructor(id) { super(); this.id = id; }
    connect() {
      const {hostSide, guestSide} = makePairLinks(nextGuest);
      hostRef.peer.emit('connection', hostSide);
      return guestSide;
    }
    destroy() { this.removeAllListeners(); }
  }

  const partySetup = {route: 'cyber', vehicle: 'ultra', weather: 'clear', mode: 'sprint', maxPlayers: 4, ai: 'sport'};
  const host = hostRef = new FriendRoom({
    Peer: PartyPeer, host: true, setup: partySetup, name: '房主阿泳', paint: '#17adce',
    prepare() {}, change() {}, now: () => now
  });
  host.open();
  host.peer.emit('open');
  assert.equal(host.phase, 'waiting');

  const guests = [1, 2, 3].map((idx) => {
    const g = new FriendRoom({
      Peer: PartyPeer, host: false, code: host.code, name: '好友' + idx, paint: '#ff440' + idx,
      prepare() {}, change() {}, now: () => now + idx * 30000 // distinct device clocks!
    });
    nextGuest = g;
    g.open();
    g.peer.emit('open');
    advance(60);
    return g;
  });
  t.after(() => { host.close(false); for (const g of guests) g.close(false); });

  // A 5th player must be rejected as full
  let rejectedKind = '';
  const fifth = Object.assign(new EventEmitter(), {
    open: true, label: 'nordrun-duel-1', serialization: 'json',
    send(d) { rejectedKind = d.kind; }, close() {}
  });
  host.peer.emit('connection', fifth);
  assert.equal(rejectedKind, 'full');

  assert.equal(host.playerCount(), 4);
  assert.equal(host.aiCount(), 2); // 4 humans + 2 AI = 6 cars!
  for (const [i, g] of guests.entries()) {
    assert.equal(g.phase, 'lobby');
    assert.equal(g.slot, i + 1);
    assert.equal(g.playerCount(), 4);
    assert.equal(g.aiCount(), 2);
  }

  // Ready all 4 players -> verify synchronized start despite different clock offsets
  host.ready();
  guests[0].ready();
  guests[1].ready();
  advance(60);
  assert.equal(host.phase, 'lobby', 'must wait for 4th player before loading');
  guests[2].ready();
  advance(150);

  for (const r of [host, ...guests]) {
    assert.equal(r.phase, 'racing');
    assert.ok(Math.abs(r.seconds() - host.seconds()) < 1e-6, 'all 4 device clocks aligned');
  }
  // Distinct 4-wide starting lanes
  const startLanes = new Set([host, ...guests].map(r => r.myGridLane()));
  assert.equal(startLanes.size, 4);

  // Advance past countdown, exchange poses & AI pack
  advance(host.start + 3000 - now + 500);
  guests[0].position({...car, s: 28, lane: -1.1}, 0.5, 0, false);
  host.syncAiPack([
    {s: 22, lane: -2.25, v: 30, h: 0, brakeTime: 0, finish: null},
    {s: 15, lane: 2.25, v: 29, h: 0, brakeTime: 0.1, finish: null}
  ], 0.5);
  advance(60);

  // Guest 2 receives Guest 1's forwarded pose AND Host's AI pack!
  assert.ok(guests[1].sampleSlot(1, 0.6).s >= 28);
  assert.ok(guests[1].sampleAi(0, 0.6).s >= 20);

  // Guest 3 leaves mid-race -> remaining 3 humans keep racing instead of aborting room!
  guests[2].close(true);
  advance(60);
  assert.equal(host.phase, 'racing');
  assert.equal(guests[0].phase, 'racing');
  assert.equal(guests[1].phase, 'racing');
  assert.equal(host.playerCount(), 3);

  // Keep ticking beyond the 30 s finish window. A single jump hides premature settlement.
  for (let elapsed=0; elapsed<55000; elapsed+=700) {
    advance(700);
    for (const room of [host,guests[0],guests[1]]) room.tick();
  }
  for (const room of [host,guests[0],guests[1]]) {
    assert.equal(room.phase, 'racing');
    assert.equal(room.deadline, 0);
    assert.equal(room.aiCount(), 2, 'a departure must not spawn an extra AI mid-race');
  }

  // Remaining 3 humans finish + AI #0 finishes -> full leaderboard settles cleanly
  guests[0].finish(52.10);
  host.finish(53.40);
  host.syncAiPack([
    {s: 2600, lane: -2.25, v: 50, h: 0, brakeTime: 0, finish: 52.80},
    {s: 2540, lane: 2.25, v: 48, h: 0, brakeTime: 0, finish: null}
  ], 53.5);
  guests[1].finish(54.20);
  advance(100);

  for (const r of [host, guests[0], guests[1]]) {
    assert.equal(r.phase, 'result');
    const board = r.finalStandings();
    assert.equal(board[0].shortName, '好友1');
    assert.equal(board[1].isAi, true); // AI #0 took P2 at 52.80s ahead of Host (53.40s)!
    assert.equal(board[2].shortName, '房主阿泳');
    assert.equal(board[3].shortName, '好友2');
  }
  assert.equal(guests[0].outcome(), 'win');
  assert.equal(host.outcome(), 'lose');
});

test('host validates power use, both sides see the same hits, a rematch clears the inventory',t=>{
  const {host,guest,start,advance,drive}=pair(t,{...setup,rule:'items'});
  start();
  drive(4);
  guest.position({...car,s:105},4,0,false);
  advance(100);
  host.updatePlay({...car,s:100},4.1);
  advance(100);
  assert.deepEqual(host.play.cars,guest.play.cars);
  assert.equal(host.play.cars[0].item,'pulse');
  assert.equal(guest.play.cars[1].item,'shield');
  assert.equal(host.activatePower(),true);
  advance(120);
  assert.ok(guest.play.cars[1].incoming);
  assert.equal(guest.activatePower(),true);
  assert.equal(guest.activatePower(),false);
  advance(200);
  host.receive({kind:'duel-use',round:host.round,token:1});
  assert.equal(host.play.cars[1].uses,1);
  drive(3);
  host.updatePlay({...car,s:210},7.5);
  advance(80);
  assert.equal(host.play.cars[1].slow,0);
  assert.deepEqual(host.play.cars,guest.play.cars);
  drive(59);
  host.finish(65);guest.finish(66);advance(200);
  assert.equal(guest.phase,'result');
  assert.equal(host.updateSetup({...setup,rule:'bumper'}),true);
  advance(200);
  start();
  assert.equal(guest.play.rule,'bumper');
  assert.ok(guest.play.cars.every(c=>c.item==='dash'&&c.uses===0));
  host.receive({kind:'duel-use',round:1,token:0});
  assert.equal(host.play.cars[1].uses,0);
  assert.deepEqual(host.play.cars,guest.play.cars);
});

for(const rule of ['race','drift','items']){
  test(rule+' shares one mirrored collision and ignores replay, stale and wrong-round hits',t=>{
    const {host,guest,start,advance}=pair(t,rule==='race'?setup:{...setup,rule});
    const a=[],b=[];
    host.onEvent=e=>{if(e.type==='contact')a.push(e.hit);};
    guest.onEvent=e=>{if(e.type==='contact')b.push(e.hit);};
    start();
    advance(1000);
    host.position({...car,lane:-1.1},1,0,false);
    guest.position({...car,lane:1.1},1,0,false);
    advance(100);
    host.position({...car,s:12,lane:-.65,h:.1},1.1,0,false);
    guest.position({...car,s:12,lane:1.1},1.1,0,false);
    advance(100);
    assert.equal(a.length,1);
    assert.equal(b.length,1);
    assert.ok(a[0].nx>.9);
    assert.equal(a[0].nx,-b[0].nx);
    assert.equal(a[0].closing,b[0].closing);
    const packet={kind:'contact',round:1,hit:{...b[0]}};
    guest.receive(packet);
    guest.receive({...packet,round:0,hit:{...b[0],t:1.2}});
    guest.receive({...packet,hit:{...b[0],t:1.2,nx:1000}});
    guest.receive({...packet,hit:{...b[0],t:11}});
    host.receive({...packet,hit:{...a[0],t:1.2}});
    assert.equal(a.length,1);
    assert.equal(b.length,1);
  });
}
