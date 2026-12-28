import test from 'node:test';
import assert from 'node:assert/strict';
import {MqttRelayConn} from '../src/ws-relay.mjs';

function makeMockMqttBroker() {
  const subs = new Map(); // topic -> Set<MockWS>
  const sockets = new Set();

  function encodeVar(n) {
    const out = [];
    do {
      let b = n % 128;
      n = Math.floor(n / 128);
      if (n > 0) b |= 128;
      out.push(b);
    } while (n > 0);
    return out;
  }
  function pkt(type, body) {
    return new Uint8Array([type, ...encodeVar(body.length), ...body]).buffer;
  }

  class MockWS {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.topics = new Set();
      sockets.add(this);
      queueMicrotask(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.onopen?.();
      });
    }
    send(bytes) {
      if (this.readyState !== 1) throw new Error('ws not open');
      const u = new Uint8Array(bytes);
      const kind = u[0] >> 4;
      let off = 1, mult = 1, rem = 0, b;
      do { b = u[off++]; rem += (b & 127) * mult; mult *= 128; } while (b & 128);
      const payload = u.subarray(off, off + rem);
      if (kind === 1) { // CONNECT -> CONNACK
        queueMicrotask(() => { if (this.readyState === 1) this.onmessage?.({data: pkt(0x20, [0, 0])}); });
      } else if (kind === 8) { // SUBSCRIBE -> SUBACK
        const tlen = (payload[2] << 8) | payload[3];
        const topic = new TextDecoder().decode(payload.subarray(4, 4 + tlen));
        this.topics.add(topic);
        if (!subs.has(topic)) subs.set(topic, new Set());
        subs.get(topic).add(this);
        queueMicrotask(() => {
          if (this.readyState === 1) this.onmessage?.({data: pkt(0x90, [payload[0], payload[1], 0])});
        });
      } else if (kind === 3) { // PUBLISH -> route to topic subscribers
        const tlen = (payload[0] << 8) | payload[1];
        const topic = new TextDecoder().decode(payload.subarray(2, 2 + tlen));
        const rawCopy = u.slice().buffer;
        for (const peer of subs.get(topic) || []) {
          queueMicrotask(() => {
            if (peer.readyState === 1) peer.onmessage?.({data: rawCopy});
          });
        }
      } else if (kind === 12) { // PINGREQ -> PINGRESP
        queueMicrotask(() => { if (this.readyState === 1) this.onmessage?.({data: pkt(0xD0, [])}); });
      }
    }
    drop() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      for (const t of this.topics) subs.get(t)?.delete(this);
      sockets.delete(this);
      this.onclose?.();
    }
    close() {
      this.readyState = 3;
      for (const t of this.topics) subs.get(t)?.delete(this);
      sockets.delete(this);
    }
  }
  return {MockWS, sockets};
}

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
