export function makeMockMqttBroker() {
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
