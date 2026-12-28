// Lightweight zero-dependency MQTT 3.1.1 over WebSocket relay for symmetric NAT / firewall fallback.
// Supports 1-to-1 guest links, multi-guest host star hubs, and transparent WebSocket drop auto-recovery.
const BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt'
];
const TOPIC_PREFIX = 'nordrun/duel/v1/';
const EPHEMERAL = new Set(['pose', 'ai', 'score', 'ping', 'pong']);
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
    this.bufferSize = 0;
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
  send(data) {
    if (!this.open || this.hub.closed) throw new Error('relay channel unavailable');
    this.hub.sendTo(this.peer, data);
  }
  close() {
    if (!this.open) return;
    this.open = false;
    this.hub.peers.delete(this.peer);
    this.emit('close');
  }
}

export class MqttRelayConn {
  constructor({host, code, brokers = BROKERS, maxRecoveries = 4, retryDelayMs = 320, WebSocketImpl = globalThis.WebSocket}) {
    this.host = host;
    this.code = code;
    this.brokers = brokers;
    this.maxRecoveries = maxRecoveries;
    this.retryDelayMs = retryDelayMs;
    this.WebSocketImpl = WebSocketImpl;
    this.sid = (host ? 'h' : 'g') + randId();
    this.peerSid = null;
    this.peers = new Map();
    this.pending = [];
    this.open = false;
    this.closed = false;
    this.bufferSize = 0;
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
  listenerCount(event) {
    return this.listeners.get(event)?.length || 0;
  }
  emit(event, ...args) {
    for (const fn of [...(this.listeners.get(event) || [])]) fn(...args);
  }
  hopBroker() {
    if (this.closed || this.brokers.length < 2) return;
    this.clearTimers();
    if (this.ws) {
      try { this.ws.onopen = this.ws.onmessage = this.ws.onerror = this.ws.onclose = null; this.ws.close(); } catch {}
      this.ws = null;
    }
    this.currentUrl = this.brokers[this.brokerIdx++ % this.brokers.length];
    this.dial(true, true);
  }
  scheduleRecovery() {
    if (this.closed || this.reconnectTimer) return;
    if (this.recoveries >= this.maxRecoveries || !this.brokers.length) {
      this.terminate(true);
      return;
    }
    this.recoveries++;
    this.clearTimers();
    if (this.ws) {
      try { this.ws.onopen = this.ws.onmessage = this.ws.onerror = this.ws.onclose = null; this.ws.close(); } catch {}
      this.ws = null;
    }
    const delay = this.retryDelayMs * this.recoveries;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.dial(true, this.recoveries > 2);
    }, delay);
  }
  dial(recovering = false, advanceBroker = false) {
    if (this.closed) return;
    if (!recovering && this.brokerIdx >= this.brokers.length) {
      this.terminate(true);
      return;
    }
    const url = (recovering && !advanceBroker && this.currentUrl)
      ? this.currentUrl
      : (this.currentUrl = this.brokers[this.brokerIdx++ % this.brokers.length]);
    this.clearTimers();
    let ws;
    try {
      ws = this.ws = new this.WebSocketImpl(url, 'mqtt');
      ws.binaryType = 'arraybuffer';
    } catch {
      if (this.open) this.scheduleRecovery();
      else this.dial(false);
      return;
    }
    let settled = false;
    const retry = () => {
      if (settled || this.closed) return;
      settled = true;
      this.clearTimers();
      try { ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null; ws.close(); } catch {}
      if (this.ws === ws) this.ws = null;
      if (this.open) this.scheduleRecovery();
      else this.dial(false);
    };
    this.connectTimer = setTimeout(retry, 7500);
    ws.onopen = () => {
      if (this.closed || ws !== this.ws) return;
      // MQTT 3.1.1 CONNECT: protocol MQTT(4), cleanSession(0x02), keepAlive=30s
      const clientId = 'nr-' + this.code.slice(0, 4) + '-' + this.sid + (this.recoveries ? '-' + this.recoveries : '');
      ws.send(mqttPacket(0x10, [...strField('MQTT'), 4, 2, 0, 30, ...strField(clientId)]));
    };
    ws.onerror = () => {
      if (ws !== this.ws) return;
      if (!settled) retry();
      else if (this.open) this.scheduleRecovery();
      else this.terminate(true);
    };
    ws.onclose = () => {
      if (ws !== this.ws) return;
      if (!settled) retry();
      else if (this.open) this.scheduleRecovery();
      else this.terminate(false);
    };
    ws.onmessage = ev => {
      if (this.closed || ws !== this.ws) return;
      const u = new Uint8Array(ev.data);
      let off = 0;
      while (off < u.length) {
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
          if (payload[1] !== 0) { retry(); return; }
          ws.send(mqttPacket(0x82, [0, 1, ...strField(this.subTopic), 0]));
        } else if (kind === 9) { // SUBACK
          if (settled) continue;
          settled = true;
          clearTimeout(this.connectTimer);
          this.connectTimer = null;
          const wasOpen = this.open;
          this.open = true;
          this.recoveries = 0;
          this.keepalive = setInterval(() => {
            if (this.ws?.readyState === 1) this.ws.send(new Uint8Array([0xC0, 0x00]));
          }, 18000);
          this.flushPending();
          if (!wasOpen) this.emit('open');
        } else if (kind === 3) { // PUBLISH
          const tlen = (payload[0] << 8) | payload[1];
          const qos = (hdr >> 1) & 3;
          const start = 2 + tlen + (qos ? 2 : 0);
          if (start >= payload.length) continue;
          let env;
          try { env = JSON.parse(dec.decode(payload.subarray(start))); } catch { continue; }
          if (!env || typeof env !== 'object' || typeof env.f !== 'string' || env.f === this.sid) continue;
          if (env.t && env.t !== '*' && env.t !== this.sid) continue;
          if (!env.d || typeof env.d !== 'object') continue;
          if (this.host && this.listenerCount('connection') > 0) {
            let vconn = this.peers.get(env.f);
            if (!vconn) {
              if (env.d.kind !== 'relay-join') continue;
              vconn = new RelayPeerConn(this, env.f);
              this.peers.set(env.f, vconn);
              this.emit('connection', vconn);
            }
            vconn.emit('data', env.d);
            continue;
          }
          if (this.host) {
            if (this.peerSid && env.f !== this.peerSid) {
              if (env.d.kind === 'relay-join') this.sendTo(env.f, {kind: 'full'});
              continue;
            }
            if (!this.peerSid && env.d.kind === 'relay-join') this.peerSid = env.f;
          } else if (!this.peerSid) {
            this.peerSid = env.f;
          } else if (env.f !== this.peerSid) {
            continue;
          }
          this.emit('data', env.d);
        }
      }
    };
  }
  flushPending() {
    if (!this.pending.length || this.ws?.readyState !== 1) return;
    const items = this.pending;
    this.pending = [];
    for (const {targetSid, data} of items) {
      this.sendTo(targetSid, data);
    }
  }
  sendTo(targetSid, data) {
    if (!this.open || this.closed) return false;
    if (this.ws?.readyState !== 1) {
      if (data && !EPHEMERAL.has(data.kind) && this.pending.length < 24) {
        this.pending.push({targetSid, data});
      }
      return true;
    }
    const text = JSON.stringify({f: this.sid, t: targetSid || '*', d: data});
    this.ws.send(mqttPacket(0x30, [...strField(this.pubTopic), ...enc.encode(text)]));
    return true;
  }
  send(data) {
    if (!this.open || this.closed) {
      throw new Error('relay channel unavailable');
    }
    this.sendTo(this.peerSid || '*', data);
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
    this.clearTimers();
    if (this.ws) {
      try { this.ws.onopen = this.ws.onmessage = this.ws.onerror = this.ws.onclose = null; this.ws.close(); } catch {}
      this.ws = null;
    }
    const activePeers = [...this.peers.values()];
    this.peers.clear();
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
    if (this.ws?.readyState === 1) {
      try { this.ws.send(new Uint8Array([0xE0, 0x00])); } catch {}
    }
    this.terminate(false);
  }
}

export function createMqttRelay(opts) {
  return new MqttRelayConn(opts);
}
