// Lightweight zero-dependency MQTT 3.1.1 over WebSocket relay for symmetric NAT / firewall fallback.
// Supports 1-to-1 guest links, multi-guest host star hubs, and transparent WebSocket drop auto-recovery.
export const GUANGZHOU = 'wss://8.148.229.17/race/v1';
// Stop advertising the address before the current server lease expires.
export const activeRelays = (now=Date.now()) => now<Date.UTC(2027,5,29)
  ? [GUANGZHOU,...BROKERS] : [...BROKERS];
const BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt'
];
const TOPIC_PREFIX = 'nordrun/duel/v1/';
const TELEMETRY = new Set(['pose', 'ai', 'score']);
const EPHEMERAL = new Set([...TELEMETRY, 'frame', 'ping', 'pong']);
// MQTT QoS 0 may lose a control message even if the socket stays open.
// Confirm ordered state transitions per peer; never replay old telemetry.
const CONTROL = new Set(['offer','hello','setup','roster','ready','load','loaded','go','finish','result','shortcut','duel-use','duel-event','contact','trial-marks']);
const enc = new TextEncoder();
const dec = new TextDecoder();

function encodeVarInt(n) {
  const out = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 128;
    out.push(b);
  } while (n > 0);
  return out;
}

function strField(s) {
  const b = enc.encode(s);
  return [(b.length >> 8) & 255, b.length & 255, ...b];
}

function mqttPacket(type, body) {
  return new Uint8Array([type, ...encodeVarInt(body.length), ...body]);
}

function randId() {
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    return Array.from(crypto.getRandomValues(new Uint8Array(6)), x => x.toString(36).padStart(2, '0')).join('').slice(0, 10);
  }
  return Math.random().toString(36).slice(2, 12);
}

class RelayPeerConn {
  constructor(hub, peerSid) {
    this.hub = hub;
    this.peer = peerSid;
    this.open = true;
    this.isRelay = true;
    this.listeners = new Map();
  }
  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, []);
    this.listeners.get(event).push(fn);
    return this;
  }
  emit(event, ...args) {
    for (const fn of [...(this.listeners.get(event) || [])]) fn(...args);
  }
  get bufferSize() { return this.hub.bufferSize; }
  get isGuangzhou() { return this.hub.currentUrl===GUANGZHOU; }
  send(data) {
    if (!this.open || this.hub.closed) throw new Error('relay channel unavailable');
    if (!this.hub.sendTo(this.peer, data)) throw new Error('relay queue full');
  }
  close() {
    if (!this.open) return;
    this.open = false;
    this.hub.peers.delete(this.peer);
    this.hub.controls.delete(this.peer);
    this.emit('close');
  }
}

export class MqttRelayConn {
  constructor({host, code, codec = null, brokers = activeRelays(), maxRecoveries = 4, retryDelayMs = 320, WebSocketImpl = globalThis.WebSocket}) {
    this.host = host;
    this.code = code;
    this.codec = codec;
    // open is the logical link. A replacement socket cannot carry traffic
    // until it has completed both CONNECT and SUBSCRIBE.
    this.subscribed = false;
    this.sending = null;
    this.brokers = brokers;
    this.maxRecoveries = maxRecoveries;
    this.retryDelayMs = retryDelayMs;
    this.WebSocketImpl = WebSocketImpl;
    this.sid = (host ? 'h' : 'g') + randId();
    this.peerSid = null;
    this.peers = new Map();
    this.controls = new Map();
    this.frame = new Map();
    this.frameTimer = null;
    this.pending = [];
    this.open = false;
    this.closed = false;
    this.isRelay = true;
    this.listeners = new Map();
    this.brokerIdx = 0;
    this.currentUrl = null;
    this.recoveries = 0;
    this.ws = null;
    this.keepalive = null;
    this.connectTimer = null;
    this.reconnectTimer = null;
    this.pubTopic = TOPIC_PREFIX + code + (host ? '/h' : '/g');
    this.subTopic = TOPIC_PREFIX + code + (host ? '/g' : '/h');
    this.dial();
  }
  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, []);
    this.listeners.get(event).push(fn);
    return this;
  }
  get bufferSize() {
    // One host publishes to several virtual peers in the same frame.
    // A single in-flight encode must not starve the remaining peers.
    return !this.subscribed || this.ws?.bufferedAmount > 8192 || this.pending.length >= 8 ? 1 : 0;
  }
  listenerCount(event) {
    return this.listeners.get(event)?.length || 0;
  }
  emit(event, ...args) {
    for (const fn of [...(this.listeners.get(event) || [])]) fn(...args);
  }
  paired() {
    return !!this.peerSid || this.peers.size > 0;
  }
  hopBroker() {
    if (this.closed || !this.subscribed || this.paired() || this.brokers.length < 2) return;
    // dial() alone advances the cursor. Ignore repeated hops during a handshake.
    this.resetSocket();
    this.dial(true, true);
  }
  resetSocket() {
    this.clearTimers();
    this.subscribed = false;
    this.sending = null;
    this.frame.clear();
    clearTimeout(this.frameTimer);
    this.frameTimer = null;
    this.pending = this.pending.filter(item => !item.ephemeral);
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try { ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null; ws.close(); } catch {}
    }
  }
  scheduleRecovery() {
    if (this.closed || this.reconnectTimer) return;
    if (this.recoveries >= this.maxRecoveries || !this.brokers.length) {
      this.terminate(true);
      return;
    }
    // Paired drivers must stay on the same broker. During discovery retry
    // the alternative if a new socket fails before its subscription opens.
    const advance = !this.subscribed && !this.paired();
    this.resetSocket();
    const delay = this.retryDelayMs * ++this.recoveries;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.dial(true, advance);
    }, delay);
  }
  dial(recovering = false, advanceBroker = false) {
    if (this.closed) return;
    if (!recovering && this.brokerIdx >= this.brokers.length) {
      // A constructor can fail synchronously, before listeners are attached.
      queueMicrotask(() => this.terminate(true));
      return;
    }
    if (!recovering || advanceBroker || !this.currentUrl) {
      this.currentUrl = this.brokers[this.brokerIdx++ % this.brokers.length];
    }
    const nativeRelay=this.currentUrl===GUANGZHOU;
    let ws;
    const retry = () => {
      if (this.closed || this.ws !== ws) return;
      if (this.open) this.scheduleRecovery();
      else { this.resetSocket(); this.dial(); }
    };
    try {
      ws = this.ws = new this.WebSocketImpl(this.currentUrl, nativeRelay?'nordrun.v1':'mqtt');
      ws.binaryType = 'arraybuffer';
    } catch {
      if (this.open) this.scheduleRecovery();
      else { this.resetSocket(); this.dial(); }
      return;
    }
    let connected = false;
    let incoming = Promise.resolve();
    const write = bytes => {
      try { ws.send(bytes); } catch { retry(); }
    };
    this.connectTimer = setTimeout(retry, 7500);
    ws.onopen = () => {
      if (this.closed || ws !== this.ws) return;
      if(nativeRelay){
        if(!this.codec||!/^v2-[a-f0-9]{32}$/.test(this.code)){retry();return;}
        write((this.host?'h:':'g:')+this.code);
        return;
      }
      // MQTT 3.1.1 CONNECT: protocol MQTT(4), cleanSession(0x02), keepAlive=30s
      const clientId = 'nr-' + this.code.slice(0, 4) + '-' + this.sid + (this.recoveries ? '-' + this.recoveries : '');
      write(mqttPacket(0x10, [...strField('MQTT'), 4, 2, 0, 30, ...strField(clientId)]));
    };
    ws.onerror = ws.onclose = retry;
    const subscribed = () => {
      this.subscribed = true;
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
      const wasOpen = this.open;
      this.open = true;
      this.recoveries = 0;
      if(!nativeRelay)this.keepalive = setInterval(() => {
        if (ws === this.ws && ws.readyState === 1) write(new Uint8Array([0xC0, 0x00]));
      }, 18000);
      this.flushPending();
      if (!wasOpen && ws === this.ws) this.emit('open');
    };
    const deliver = raw => {
      if (!this.codec) this.receiveText(dec.decode(raw));
      else {
        // Use one ordered decode chain per socket. A discarded packet
        // must never block or reorder the following control packets.
        incoming = incoming.then(async () => {
          if (ws !== this.ws) return;
          let text;
          try { text = await this.codec.decode(raw); } catch { return; }
          if (ws === this.ws) this.receiveText(text);
        });
      }
    };
    ws.onmessage = ev => {
      if (this.closed || ws !== this.ws) return;
      if(nativeRelay){
        if(!this.subscribed){
          if(ev.data!=='ready'){retry();return;}
          subscribed();
        }else if(ev.data instanceof ArrayBuffer)deliver(new Uint8Array(ev.data));
        return;
      }
      const u = new Uint8Array(ev.data);
      let off = 0;
      while (ws === this.ws && off < u.length) {
        const hdr = u[off++];
        let mult = 1, rem = 0, b;
        do {
          if (off >= u.length) return;
          b = u[off++];
          rem += (b & 127) * mult;
          mult *= 128;
        } while (b & 128);
        if (off + rem > u.length) return;
        const payload = u.subarray(off, off + rem);
        off += rem;
        const kind = hdr >> 4;
        if (kind === 2) { // CONNACK
          if (connected || payload.length !== 2 || payload[1] !== 0) { retry(); return; }
          connected = true;
          write(mqttPacket(0x82, [0, 1, ...strField(this.subTopic), 0]));
        } else if (kind === 9) { // SUBACK
          if (this.subscribed) continue;
          if (!connected || payload.length !== 3 || payload[0] !== 0 || payload[1] !== 1 || payload[2] !== 0) {
            retry(); return;
          }
          subscribed();
        } else if (kind === 3) { // PUBLISH
          const tlen = (payload[0] << 8) | payload[1];
          const qos = (hdr >> 1) & 3;
          const start = 2 + tlen + (qos ? 2 : 0);
          if (!connected || (hdr & 1) || start >= payload.length) continue;
          const raw = payload.subarray(start);
          deliver(raw);
        }
      }
    };
  }
  stream(id) {
    if (!this.controls.has(id)) this.controls.set(id,{sent:0,received:0,pending:[]});
    return this.controls.get(id);
  }
  receiveText(text) {
    let env;
    try { env = JSON.parse(text); } catch { return; }
    if (!env || typeof env !== 'object' || typeof env.f !== 'string' || env.f === this.sid) return;
    if (!env.d || typeof env.d !== 'object') return;
    if (env.t && env.t !== '*' && env.t !== this.sid) return;
    // Route checks never allocate a driver slot or bind a remote peer.
    if (env.d.kind === 'route-check') {
      if (this.host && this.subscribed && Number.isFinite(env.d.at)) {
        this.sendTo(env.f, {kind:'route-reply', at:env.d.at});
      }
      return;
    }
    if (env.d.kind === 'route-reply') {
      if (!this.host && env.t === this.sid) this.emit('route-reply', env.d.at);
      return;
    }
    if (env.d.kind === 'frame') {
      if (this.host || env.f !== this.peerSid || !Array.isArray(env.d.items)) return;
      for (const item of env.d.items.slice(0, 9)) {
        if (this.closed) return;
        if (Array.isArray(item?.ids) && item.ids.includes(this.sid) && TELEMETRY.has(item.d?.kind)) {
          this.deliver({f:env.f, d:item.d});
        }
      }
      return;
    }
    if (this.host && this.listenerCount('connection') && !this.peers.has(env.f) && env.d.kind !== 'relay-join') return;
    if (this.peerSid && env.f !== this.peerSid) return;
    if (env.t === this.sid) {
      const stream=this.stream(env.f);
      if (Number.isSafeInteger(env.ack) && env.ack>0 && env.ack<=stream.sent) {
        while (stream.pending.length && stream.pending[0].n<=env.ack) stream.pending.shift();
      }
      if (env.d.kind==='ping' && Array.isArray(env.retry)) {
        for (const item of env.retry.slice(0,8)) {
          if (this.closed) return;
          if (item?.n!==stream.received+1 || !CONTROL.has(item.d?.kind)) continue;
          stream.received=item.n;
          this.deliver({f:env.f,d:item.d});
        }
      }
      if (env.n!=null) {
        if (!CONTROL.has(env.d.kind) || env.n!==stream.received+1) return;
        stream.received=env.n;
      }
    }
    if (!this.closed) this.deliver(env);
  }
  deliver(env) {
    if (this.host && this.listenerCount('connection') > 0) {
      let vconn = this.peers.get(env.f);
      if (!vconn) {
        if (env.d.kind !== 'relay-join') return;
        vconn = new RelayPeerConn(this, env.f);
        this.peers.set(env.f, vconn);
        this.emit('connection', vconn);
      }
      if (vconn.open) vconn.emit('data', env.d);
      return;
    }
    if (this.host) {
      if (this.peerSid && env.f !== this.peerSid) {
        if (env.d.kind === 'relay-join') this.sendTo(env.f, {kind: 'full'});
        return;
      }
      if (!this.peerSid && env.d.kind === 'relay-join') this.peerSid = env.f;
    } else if (!this.peerSid) {
      this.peerSid = env.f;
    } else if (env.f !== this.peerSid) {
      return;
    }
    this.emit('data', env.d);
  }
  async flushPending() {
    const ws = this.ws;
    if (!this.subscribed || this.sending === ws || !this.pending.length) return;
    this.sending = ws;
    try {
      while (this.pending.length && this.ws === ws) {
        const {text} = this.pending[0];
        let payload;
        try {
          payload = this.codec ? await this.codec.encode(text) : enc.encode(text);
        } catch {
          if (this.ws === ws) this.terminate(true);
          return;
        }
        // A replacement socket owns the unflushed controls and re-encodes
        // them. Never publish an old socket's result on the new connection.
        if (this.ws !== ws) return;
        if (ws.readyState !== 1) { this.scheduleRecovery(); return; }
        try {
          ws.send(this.currentUrl===GUANGZHOU?payload:mqttPacket(0x30, [...strField(this.pubTopic), ...payload]));
        } catch {
          this.scheduleRecovery();
          return;
        }
        if (this.ws !== ws) return;
        this.pending.shift();
      }
    } finally {
      if (this.sending === ws) this.sending = null;
    }
  }
  // Group the latest pose/score for each driver and the AI pack into one
  // publish per 50 ms. Critical commands never wait on this timer.
  sendTelemetry(ids, data) {
    if (!this.host || !this.subscribed || !ids.length || !TELEMETRY.has(data.kind)) return;
    if (this.peers.size < 2) return this.sendTo(ids[0], data);
    this.frame.set(data.kind + ':' + (data.slot ?? 0), {ids, d:data});
    if (this.frameTimer === null) this.frameTimer = setTimeout(() => this.flushFrame(), 50);
  }
  flushFrame() {
    clearTimeout(this.frameTimer);
    this.frameTimer = null;
    if (!this.frame.size) return;
    const items = [...this.frame.values()];
    this.frame.clear();
    this.sendTo('*', {kind:'frame', items});
  }
  sendTo(targetSid, data) {
    if (this.closed) return false;
    const ephemeral = EPHEMERAL.has(data?.kind);
    if (ephemeral && (!this.subscribed || this.pending.length >= 8)) return true;
    if (this.pending.length >= 64) return false;
    const packet={f:this.sid, t:targetSid || '*', d:data};
    if (targetSid && targetSid!=='*' && (CONTROL.has(data.kind) || data.kind==='ping' || data.kind==='pong')) {
      const stream=this.stream(targetSid);
      packet.ack=stream.received;
      if (CONTROL.has(data.kind)) {
        if (stream.pending.length>=32) return false;
        packet.n=++stream.sent;
        stream.pending.push({n:packet.n,d:data});
      } else if (data.kind==='ping' && stream.pending.length) {
        // Heartbeats already run every 700 ms, so no extra timers or traffic
        // are needed when both peers have the same state.
        packet.retry=stream.pending.slice(0,8);
      }
    }
    const text = JSON.stringify(packet);
    this.pending.push({text, ephemeral});
    this.flushPending();
    return true;
  }
  send(data) {
    if (!this.open || this.closed) throw new Error('relay channel unavailable');
    if (!this.sendTo(this.peerSid || '*', data)) throw new Error('relay queue full');
  }
  clearTimers() {
    clearTimeout(this.connectTimer);
    clearTimeout(this.reconnectTimer);
    clearInterval(this.keepalive);
    this.connectTimer = this.reconnectTimer = this.keepalive = null;
  }
  terminate(isError) {
    if (this.closed) return;
    const wasOpen = this.open;
    this.closed = true;
    this.open = false;
    this.pending = [];
    this.resetSocket();
    const activePeers = [...this.peers.values()];
    this.peers.clear();
    this.controls.clear();
    for (const p of activePeers) {
      if (!p.open) continue;
      p.open = false;
      p.emit(isError ? 'error' : 'close', isError ? new Error('relay disconnected') : undefined);
    }
    if (isError) this.emit('error', new Error('relay disconnected'));
    else if (wasOpen) this.emit('close');
  }
  close() {
    if (this.closed) return;
    if (this.currentUrl!==GUANGZHOU && this.subscribed && this.ws?.readyState === 1) {
      try { this.ws.send(new Uint8Array([0xE0, 0x00])); } catch {}
    }
    this.terminate(false);
  }
}

// The host listens on the Guangzhou relay and public fallback services. A guest measures end-to-end
// round trips to this specific room, then sends a single join on the winner.
// Only the selected socket carries that guest's driving data.
class RoomRoutes {
  constructor(opts, brokers) {
    this.listeners = new Map();
    this.routes = [];
    this.timers = [];
    this.isRelay = true;
    this.open = this.closed = false;
    const {host} = opts;
    for (const url of brokers) {
      const link = new MqttRelayConn({...opts, brokers:[url]});
      const route = {link, probes:new Set(), samples:[]};
      this.routes.push(route);
      link.on('open', () => {
        if (this.closed || this.winner) return;
        if (host) {
          if (!this.open) { this.open = true; this.emit('open'); }
          return;
        }
        const probe = () => {
          if (this.closed || this.winner || !link.subscribed || route.samples.length>=3) return;
          const at = performance.now();
          route.probes.add(at);
          link.sendTo('*', {kind:'route-check', at});
        };
        probe();
        this.later(probe, 150);
        this.later(probe, 300);
        // The fastest socket may be reachable by only one player. Recheck
        // when the host is still attaching to the public fallback services.
        for (const delay of [1200,2600,4900]) this.later(probe, delay);
        // Older MQTT clients may not reply to checks. They cannot be on
        // the private relay. Allow time for a slower public handshake.
        if (url!==GUANGZHOU) this.later(() => this.choose(true), 3200);
      });
      if (host) link.on('connection', conn => this.emit('connection', conn));
      else {
        link.on('data', m => { if (link === this.winner) this.emit('data', m); });
        link.on('route-reply', at => {
          if (this.closed || this.winner || !route.probes.delete(at)) return;
          const ms = performance.now() - at;
          route.samples.push(ms);
          if (!this.answered) {
            this.answered = true;
            this.later(() => this.choose(), Math.min(1600, Math.max(450, ms + 450)));
          }
          // Three low-latency replies from the local service are enough;
          // slower public routes shouldn't hold the handshake open.
          if ((url===GUANGZHOU && route.samples.length===3 && Math.max(...route.samples)<220)
            || this.routes.every(r => r.link.closed || r.samples.length === 3)) this.choose();
        });
      }
      const lost = () => {
        if (this.closed) return;
        if (link === this.winner || this.routes.every(r => r.link.closed)) {
          this.close(); this.emit('error', new Error('relay unavailable'));
        }
      };
      link.on('error', lost);
      link.on('close', lost);
    }
  }
  on(kind, fn) {
    if (!this.listeners.has(kind)) this.listeners.set(kind, []);
    this.listeners.get(kind).push(fn);
    return this;
  }
  emit(kind, arg) {
    for (const fn of this.listeners.get(kind) || []) fn(arg);
  }
  later(fn, ms) { this.timers.push(setTimeout(fn, ms)); }
  clear() { for (const id of this.timers) clearTimeout(id); this.timers.length = 0; }
  choose(legacy=false) {
    if (this.winner || this.closed) return;
    const score = r => {
      const arr = [...r.samples].sort((a,b) => a-b);
      return arr.length ? arr[Math.floor(arr.length/2)] + (3-arr.length)*50 : Infinity;
    };
    const available = this.routes.filter(r => r.link.subscribed &&
      (r.samples.length || (legacy && r.link.currentUrl!==GUANGZHOU))).sort((a,b) => score(a)-score(b));
    if (!available.length) return;
    this.winner = available[0].link;
    this.clear();
    for (const {link} of this.routes) if (link !== this.winner) link.close();
    this.open = true;
    this.emit('open');
  }
  get isGuangzhou() { return this.winner?.currentUrl===GUANGZHOU; }
  get bufferSize() { return this.winner?.bufferSize || 0; }
  send(packet) { this.winner.send(packet); }
  close() {
    if (this.closed) return;
    this.closed = true; this.open = false;
    this.clear();
    for (const {link} of this.routes) link.close();
    this.emit('close');
  }
}

export function createMqttRelay(opts) {
  const brokers = opts.brokers || activeRelays();
  return brokers.length > 1 ? new RoomRoutes(opts, brokers) : new MqttRelayConn(opts);
}
