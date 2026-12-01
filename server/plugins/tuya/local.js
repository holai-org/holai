/**
 * local.js — LAN (no-cloud) control for the tuya plugin.
 *
 * Implements the Tuya local protocol (3.1 / 3.3 / 3.4 / 3.5) the way
 * tinytuya and tuya-local do it: TCP/6668 with AES-ECB (3.1-3.4) or
 * AES-GCM (3.5), the 3.4/3.5 session-key handshake, CRC32 (≤3.3) vs
 * HMAC-SHA256 (3.4) vs GCM tag (3.5) integrity, and the device22
 * "data unvalid" override. Discovery combines UDP broadcasts (6666
 * plaintext / 6667 shared-key) with a TCP sweep of the local /24 —
 * the sweep is what works from a Docker bridge network, where
 * broadcasts from the LAN never arrive.
 *
 * DP code → numeric dp id mapping comes from the cloud specifications
 * (v1.1 …/specifications carries dp_id); when it doesn't, an exact
 * value match between the cloud status and a live local status query
 * resolves unambiguous codes.
 *
 * Pure Node crypto — no dependencies.
 */
'use strict';

const crypto = require('crypto');
const net = require('net');

// ---------- framing ----------

const PREFIX_55 = Buffer.from([0x00, 0x00, 0x55, 0xaa]);
const SUFFIX_55 = Buffer.from([0x00, 0x00, 0xaa, 0x55]);
const PREFIX_66 = Buffer.from([0x00, 0x00, 0x66, 0x99]);
const SUFFIX_66 = Buffer.from([0x00, 0x00, 0x99, 0x66]);

const CMD = {
  SESS_START: 0x03,
  SESS_RESP: 0x04,
  SESS_FINISH: 0x05,
  CONTROL: 0x07,
  HEARTBEAT: 0x09,
  DP_QUERY: 0x0a,
  CONTROL_NEW: 0x0d,
  DP_QUERY_NEW: 0x10,
  UPDATEDPS: 0x12,
};
/** version header ("3.x" + 12 zero bytes) is prepended to the plaintext of
 *  every data command EXCEPT these (device firmware convention) */
const NO_HEADER_CMDS = new Set([
  CMD.SESS_START, CMD.SESS_RESP, CMD.SESS_FINISH,
  CMD.DP_QUERY, CMD.DP_QUERY_NEW, CMD.UPDATEDPS, CMD.HEARTBEAT, 0x40,
]);
/** the shared discovery key (MD5 of a well-known string) — decrypts UDP
 *  6667 broadcasts and 3.1-era raw ECB blobs */
const BCAST_KEY = crypto.createHash('md5').update('yGAdlopoPVldABfn').digest();

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function ecbEnc(key, data) {
  const c = crypto.createCipheriv('aes-128-ecb', key, null);
  return Buffer.concat([c.update(data), c.final()]); // PKCS7 padding on by default
}

function ecbDec(key, data) {
  const d = crypto.createDecipheriv('aes-128-ecb', key, null);
  return Buffer.concat([d.update(data), d.final()]);
}

function ecbEncNoPad(key, data) {
  const c = crypto.createCipheriv('aes-128-ecb', key, null);
  c.setAutoPadding(false);
  return Buffer.concat([c.update(data), c.final()]);
}

function gcmEnc(key, iv, plain, aad) {
  const c = crypto.createCipheriv('aes-128-gcm', key, iv);
  if (aad) c.setAAD(aad);
  return { ct: Buffer.concat([c.update(plain), c.final()]), tag: c.getAuthTag() };
}

function gcmDec(key, iv, ct, tag, aad) {
  const d = crypto.createDecipheriv('aes-128-gcm', key, iv);
  if (aad) d.setAAD(aad);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]);
}

function xorBuf(a, b) {
  const out = Buffer.alloc(Math.min(a.length, b.length));
  for (let i = 0; i < out.length; i++) out[i] = a[i] ^ b[i];
  return out;
}

function hmac256(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function u32(v) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(v >>> 0);
  return b;
}

/** client → device 55AA frame (no retcode). integrity = CRC32, or HMAC-SHA256
 *  with `key` when the session is 3.4 */
function frame55(seq, cmd, payload, key, useHmac) {
  const head = Buffer.concat([PREFIX_55, u32(seq), u32(cmd)]);
  const len = payload.length + (useHmac ? 32 : 4) + 4;
  const data = Buffer.concat([head, u32(len), payload]);
  const ic = useHmac ? hmac256(key, data) : u32(crc32(data));
  return Buffer.concat([data, ic, SUFFIX_55]);
}

/** client → device 6699 (3.5) frame: header + IV + GCM(key, plain) + tag + footer */
function frame66(seq, cmd, plain, key, iv) {
  const ivBuf = iv || crypto.randomBytes(12);
  const len = 12 + plain.length + 16;
  const head = Buffer.concat([PREFIX_66, Buffer.alloc(2), u32(seq), u32(cmd), u32(len)]);
  const { ct, tag } = gcmEnc(key, ivBuf, plain, head.subarray(4, 18));
  return Buffer.concat([head, ivBuf, ct, tag, SUFFIX_66]);
}

/** "3.x" + 12 zero bytes (or the source-header variant) occupies 15 bytes
 *  before the JSON; strip whichever is present */
function stripHeader(plain) {
  if (plain.length > 15 && plain[0] === 0x33 && plain[1] === 0x2e) return plain.subarray(15);
  return plain;
}

function parseJson(plain) {
  const start = plain.indexOf(0x7b); // '{' — tolerant to any leading junk
  if (start < 0) throw new Error('payload has no JSON');
  let s = plain.toString('utf8', start);
  // some firmwares pad the tail; trim back until it parses
  while (s.length) {
    try {
      return JSON.parse(s);
    } catch (err) {
      const last = s.lastIndexOf('}');
      if (last <= 0) throw err;
      s = s.slice(0, last + 1);
    }
  }
  throw new Error('payload JSON unreadable');
}

/** normalize a status/control answer into a flat dps map (unwraps data.dps) */
function dpsOf(obj) {
  if (!obj || typeof obj !== 'object') return null;
  return obj.data?.dps ? obj.data.dps : (obj.dps ?? null);
}

/** decrypt a UDP discovery broadcast (all three historical formats) */
function decryptBcast(buf) {
  if (buf.length < 20) return null;
  try {
    if (buf.subarray(0, 4).compare(PREFIX_66) === 0) {
      // 6699 GCM frame keyed with the shared discovery key
      const iv = buf.subarray(18, 30);
      const body = buf.subarray(30, buf.length - 4);
      const plain = gcmDec(BCAST_KEY, iv, body.subarray(0, body.length - 16), body.subarray(body.length - 16), buf.subarray(4, 18));
      return parseJson(stripHeader(plain.subarray(plain[0] === 0x7b ? 0 : 4)));
    }
    if (buf.subarray(0, 4).compare(PREFIX_55) === 0) {
      const len = buf.readUInt32BE(12);
      const payload = buf.subarray(16, 16 + len - 8);
      try {
        return parseJson(payload);
      } catch { /* ECB blob */ }
      return parseJson(ecbDec(BCAST_KEY, payload));
    }
    // raw 3.1-era ECB blob
    return parseJson(ecbDec(BCAST_KEY, buf));
  } catch {
    return null;
  }
}

/** device → client 55AA frame for the mock-device tests (with retcode) */
function frame55Reply(seq, cmd, retcode, payload, key, useHmac) {
  const head = Buffer.concat([PREFIX_55, u32(seq), u32(cmd)]);
  const len = 4 + payload.length + (useHmac ? 32 : 4) + 4;
  const data = Buffer.concat([head, u32(len), u32(retcode), payload]);
  const ic = useHmac ? hmac256(key, data) : u32(crc32(data));
  return Buffer.concat([data, ic, SUFFIX_55]);
}

/** device → client 6699 frame for the mock-device tests (retcode inside) */
function frame66Reply(seq, cmd, plain, key, iv) {
  return frame66(seq, cmd, Buffer.concat([u32(0), plain]), key, iv);
}

// ---------- connection ----------

class Conn {
  constructor(ip, { port = 6668, timeoutMs = 1200 } = {}) {
    this.ip = ip;
    this.port = port;
    this.timeoutMs = timeoutMs;
    this.socket = null;
    this.buf = Buffer.alloc(0);
    this.seq = 0;
  }

  nextSeq() {
    this.seq = (this.seq + 1) >>> 0;
    return this.seq;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const s = net.connect({ host: this.ip, port: this.port }, () => resolve(s));
      s.setTimeout(this.timeoutMs);
      s.on('error', reject);
      s.on('timeout', () => { s.destroy(); reject(new Error('connection timeout')); });
      this.socket = s;
    });
  }

  write(frame) {
    return new Promise((resolve, reject) => {
      this.socket.write(frame, (err) => (err ? reject(err) : resolve()));
    });
  }

  /** read one frame; returns { cmd, seq, retcode, payload, decrypted } —
   *  payload excludes the retcode (55AA) / is fully decrypted (6699, where
   *  the retcode is inside the ciphertext and already stripped). The frame
   *  integrity is verified with `icKey` when `hmac` (3.4) or `gcm` (3.5). */
  recv({ hmac = false, gcm = false, icKey = null, wantCmd = null, timeoutMs } = {}) {
    const t = timeoutMs ?? this.timeoutMs;
    return new Promise((resolve, reject) => {
      let timer = null;
      const fail = (err) => { cleanup(); reject(err); };
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        this.socket.off('data', onData);
        this.socket.off('error', fail);
        this.socket.off('close', onClose);
      };
      timer = setTimeout(() => fail(new Error('device response timeout')), t);
      const onData = (chunk) => {
        this.buf = Buffer.concat([this.buf, chunk]);
        for (;;) {
          let frame;
          try {
            frame = this.readFrame({ hmac, gcm, icKey });
          } catch (err) {
            cleanup();
            reject(err);
            return;
          }
          if (!frame) return; // need more bytes
          if (wantCmd != null && frame.cmd !== wantCmd) continue; // drain async updates
          cleanup();
          resolve(frame);
          return;
        }
      };
      const onClose = () => fail(new Error('device closed the connection'));
      this.socket.on('data', onData);
      this.socket.on('error', fail);
      this.socket.on('close', onClose);
    });
  }

  readFrame({ hmac, gcm, icKey }) {
    const b = this.buf;
    if (b.length < 4) return null;
    const is66 = b.subarray(0, 4).compare(PREFIX_66) === 0;
    const is55 = b.subarray(0, 4).compare(PREFIX_55) === 0;
    if (!is55 && !is66) {
      this.buf = b.subarray(1); // resync past junk
      return null;
    }
    const headLen = is66 ? 18 : 16;
    if (b.length < headLen) return null;
    const len = b.readUInt32BE(is66 ? 14 : 12);
    if (len > 65535) throw new Error(`frame length too big (${len}) — wrong key or desynced stream`);
    const total = headLen + len + (is66 ? 4 : 0);
    if (b.length < total) return null;
    const cmd = b.readUInt32BE(is66 ? 10 : 8);
    const seq = b.readUInt32BE(is66 ? 6 : 4);
    if (is66) {
      const region = b.subarray(headLen, headLen + len);
      const suffix = b.subarray(total - 4);
      if (suffix.compare(SUFFIX_66) !== 0) throw new Error('frame suffix mismatch — wrong key or desynced stream');
      if (region.length < 28) throw new Error('6699 frame too short');
      const iv = region.subarray(0, 12);
      const ct = region.subarray(12, region.length - 16);
      const tag = region.subarray(region.length - 16);
      const plain = gcmDec(icKey, iv, ct, tag, b.subarray(4, 18));
      this.buf = b.subarray(total);
      if (plain.length < 4) throw new Error('6699 plaintext too short');
      return { cmd, seq, retcode: plain.readUInt32BE(0), payload: plain.subarray(4), decrypted: true };
    }
    const region = b.subarray(headLen, headLen + len);
    const icLen = hmac ? 32 : 4;
    if (region.length < 4 + icLen + 4) throw new Error('55AA frame too short');
    // 55AA length counts retcode + payload + integrity + footer (footer is inside)
    const suffix = region.subarray(region.length - 4);
    if (suffix.compare(SUFFIX_55) !== 0) throw new Error('frame suffix mismatch — wrong key or desynced stream');
    const retcode = region.readUInt32BE(0);
    const payload = region.subarray(4, region.length - icLen - 4);
    const gotIc = region.subarray(region.length - icLen - 4, region.length - 4);
    const covered = b.subarray(0, headLen + len - icLen - 4);
    const wantIc = hmac ? hmac256(icKey, covered) : u32(crc32(covered));
    if (!gotIc.equals(wantIc)) {
      throw new Error(hmac ? 'HMAC mismatch — wrong session key' : 'CRC mismatch — desynced stream');
    }
    this.buf = b.subarray(total);
    return { cmd, seq, retcode, payload, decrypted: false };
  }

  close() {
    try { this.socket?.destroy(); } catch { /* already gone */ }
    this.socket = null;
  }
}

// ---------- device client ----------

function versionHeader(v) {
  const b = Buffer.alloc(15);
  b.write(`3.${v}`, 0, 'ascii');
  return b;
}

class LocalDevice {
  /**
   * @param {object} o { id, ip, key (Buffer|string), version (3.1|3.3|3.4|3.5), port, timeoutMs }
   */
  constructor(o) {
    this.id = String(o.id || '');
    this.ip = o.ip;
    this.key = typeof o.key === 'string' ? Buffer.from(o.key, 'utf8') : (o.key || Buffer.alloc(0));
    this.version = Number(o.version) || 3.3;
    this.port = o.port || 6668;
    this.timeoutMs = o.timeoutMs || 1200;
    this.sessionKey = null;
    this.conn = null;
  }

  async open() {
    this.conn = new Conn(this.ip, { port: this.port, timeoutMs: this.timeoutMs });
    await this.conn.connect();
    if (this.version === 3.4 || this.version === 3.5) await this.negotiate();
    return this;
  }

  close() {
    this.conn?.close();
    this.conn = null;
  }

  /** 3-way session key handshake (3.4: 55AA + ECB + HMAC; 3.5: 6699 + GCM) */
  async negotiate() {
    const is35 = this.version === 3.5;
    const key = this.key;
    const clientNonce = crypto.randomBytes(16);
    await this.conn.write(is35
      ? frame66(this.conn.nextSeq(), CMD.SESS_START, clientNonce, key)
      : frame55(this.conn.nextSeq(), CMD.SESS_START, ecbEnc(key, clientNonce), key, true));
    const resp = await this.conn.recv({
      hmac: !is35,
      gcm: is35,
      icKey: key,
      timeoutMs: Math.max(this.timeoutMs, 2000),
      wantCmd: CMD.SESS_RESP,
    });
    const respPlain = is35 ? resp.payload : ecbDec(key, resp.payload);
    const deviceNonce = respPlain.subarray(0, 16);
    if (!respPlain.subarray(16, 48).equals(hmac256(key, clientNonce))) {
      throw new Error('handshake HMAC mismatch — wrong local_key');
    }
    await this.conn.write(is35
      ? frame66(this.conn.nextSeq(), CMD.SESS_FINISH, hmac256(key, deviceNonce), key)
      : frame55(this.conn.nextSeq(), CMD.SESS_FINISH, ecbEnc(key, hmac256(key, deviceNonce)), key, true));
    if (is35) {
      // session key = bytes [12:28] of AES-GCM(real key, iv = clientNonce[:12],
      // plaintext = deviceNonce XOR clientNonce), output = IV+ct+tag
      const { ct, tag } = gcmEnc(key, clientNonce.subarray(0, 12), xorBuf(deviceNonce, clientNonce));
      this.sessionKey = Buffer.concat([clientNonce.subarray(0, 12), ct, tag]).subarray(12, 28);
    } else {
      this.sessionKey = ecbEncNoPad(key, xorBuf(deviceNonce, clientNonce));
    }
  }

  /** JSON → wire payload per version (version-header rules, 3.1 md5 envelope) */
  encode(cmd, json) {
    let plain = Buffer.from(JSON.stringify(json), 'utf8');
    if (this.version === 3.1 && cmd === CMD.CONTROL) {
      const b64 = ecbEnc(this.key, plain).toString('base64');
      const md5 = crypto.createHash('md5').update(`data=${b64}||lpv=3.1||${this.key.toString('utf8')}`).digest('hex');
      return Buffer.concat([Buffer.from('3.1', 'ascii'), Buffer.from(md5.slice(8, 24), 'ascii'), Buffer.from(b64, 'ascii')]);
    }
    if (this.version === 3.3) {
      if (!NO_HEADER_CMDS.has(cmd)) plain = Buffer.concat([versionHeader(3), plain]);
      return ecbEnc(this.key, plain);
    }
    if (this.version === 3.4) {
      if (!NO_HEADER_CMDS.has(cmd)) plain = Buffer.concat([versionHeader(4), plain]);
      return ecbEnc(this.sessionKey, plain);
    }
    if (this.version === 3.5) {
      if (!NO_HEADER_CMDS.has(cmd)) plain = Buffer.concat([versionHeader(5), plain]);
      return plain; // frame66 encrypts with the session key
    }
    return plain; // 3.1 status/query stays plaintext
  }

  async sendRecv(cmd, json, { wantCmd } = {}) {
    const payload = this.encode(cmd, json);
    const frame = this.version === 3.5
      ? frame66(this.conn.nextSeq(), cmd, payload, this.sessionKey)
      : frame55(this.conn.nextSeq(), cmd, payload, this.version === 3.4 ? this.sessionKey : null, this.version === 3.4);
    await this.conn.write(frame);
    return this.conn.recv({
      hmac: this.version === 3.4,
      gcm: this.version === 3.5,
      icKey: this.version === 3.4 || this.version === 3.5 ? this.sessionKey : null,
      wantCmd,
    });
  }

  /** decrypt/parse a response payload into JSON, per version. The device22
   *  error answer is a plain "data unvalid" string — surfaced as a string. */
  decode(resp) {
    const attempt = (buf) => {
      try {
        return parseJson(stripHeader(buf));
      } catch (err) {
        const s = stripHeader(buf).toString('utf8');
        if (s.includes('data unvalid')) return 'data unvalid';
        throw err;
      }
    };
    if (this.version === 3.5) return attempt(resp.payload);
    if (this.version === 3.4) return attempt(ecbDec(this.sessionKey, resp.payload));
    if (this.version === 3.1) return attempt(resp.payload);
    // 3.3: the response may carry a clear "3.3" header before the ciphertext
    const p = resp.payload;
    if (p.length > 15 && p[0] === 0x33 && p[1] === 0x2e) return attempt(ecbDec(this.key, p.subarray(15)));
    return attempt(ecbDec(this.key, p));
  }

  async status() {
    const id = this.id;
    const ts = String(Math.floor(Date.now() / 1000));
    const is34 = this.version === 3.4 || this.version === 3.5;
    const queryCmd = is34 ? CMD.DP_QUERY_NEW : CMD.DP_QUERY;
    const json = is34 ? { devId: id, uid: id, t: ts } : { gwId: id, devId: id, uid: id, t: ts };
    const resp = await this.sendRecv(queryCmd, json, { wantCmd: queryCmd });
    let out;
    try {
      out = this.decode(resp);
    } catch (err) {
      throw new Error(`status decode failed: ${err.message}`);
    }
    if (typeof out === 'string' && out.includes('data unvalid')) return this.statusDevice22();
    if (resp.retcode !== 0) throw new Error(`status retcode ${resp.retcode}: ${JSON.stringify(out).slice(0, 120)}`);
    const dps = dpsOf(out);
    if (!dps || typeof dps !== 'object') throw new Error('status answer has no dps');
    return dps;
  }

  /** device22 override: 0x0d query with an explicit (null) dps list */
  async statusDevice22() {
    const json = { devId: this.id, uid: this.id, t: String(Math.floor(Date.now() / 1000)) };
    const want = {};
    for (let i = 1; i <= 30; i++) want[String(i)] = null;
    json.dps = want;
    const resp = await this.sendRecv(CMD.CONTROL_NEW, json, { wantCmd: CMD.CONTROL_NEW });
    const out = this.decode(resp);
    if (resp.retcode !== 0) throw new Error(`device22 status retcode ${resp.retcode}`);
    const dps = dpsOf(out);
    if (!dps || typeof dps !== 'object') throw new Error('device22 status answer has no dps');
    return dps;
  }

  async set(dpsMap) {
    const ts = Math.floor(Date.now() / 1000);
    const is34 = this.version === 3.4 || this.version === 3.5;
    const cmd = is34 ? CMD.CONTROL_NEW : CMD.CONTROL;
    const json = is34
      ? { protocol: 5, t: ts, data: { dps: dpsMap } }
      : { devId: this.id, uid: this.id, t: String(ts), dps: dpsMap };
    const resp = await this.sendRecv(cmd, json, { wantCmd: cmd });
    let out = null;
    try { out = this.decode(resp); } catch { /* some devices ack empty */ }
    if (typeof out === 'string' && out.includes('data unvalid')) return this.setDevice22(dpsMap);
    if (resp.retcode !== 0) throw new Error(`control retcode ${resp.retcode}: ${JSON.stringify(out).slice(0, 120)}`);
    return dpsOf(out) || null;
  }

  async setDevice22(dpsMap) {
    const json = { devId: this.id, uid: this.id, t: String(Math.floor(Date.now() / 1000)), dps: dpsMap };
    const resp = await this.sendRecv(CMD.CONTROL_NEW, json, { wantCmd: CMD.CONTROL_NEW });
    if (resp.retcode !== 0) throw new Error(`device22 control retcode ${resp.retcode}`);
    return null;
  }

  async statusOnce() {
    try {
      await this.open();
      return await this.status();
    } finally {
      this.close();
    }
  }

  async setOnce(dpsMap) {
    try {
      await this.open();
      return await this.set(dpsMap);
    } finally {
      this.close();
    }
  }
}

// ---------- probe / discovery ----------

const PROBE_VERSIONS = [3.4, 3.5, 3.3];

/** try every protocol version against one ip with one local_key.
 *  Returns { version, dps } or throws. 3.1 is probed separately because
 *  a plaintext answer proves the device speaks 3.1 (the key is not verifiable). */
async function probeVersion(ip, key, { timeoutMs = 1200, port } = {}) {
  let lastErr = null;
  for (const version of PROBE_VERSIONS) {
    try {
      const d = new LocalDevice({ id: 'x', ip, key, version, timeoutMs, port });
      const dps = await d.statusOnce();
      return { version, dps };
    } catch (err) {
      lastErr = err;
    }
  }
  try {
    const d = new LocalDevice({ id: 'x', ip, key: key || Buffer.alloc(0), version: 3.1, timeoutMs, port });
    const dps = await d.statusOnce();
    return { version: 3.1, dps };
  } catch (err) {
    lastErr = err;
  }
  throw lastErr || new Error('no protocol version matched');
}

/** TCP connect sweep of a /24 on the control port — the discovery that
 *  actually works from a Docker bridge network (broadcasts never arrive) */
async function sweepPort(base, { port = 6668, timeoutMs = 600, concurrency = 64 } = {}) {
  const m = /^(?:\d{1,3}\.){3}\d{1,3}$/.exec(base || '');
  if (!m) throw new Error(`bad subnet "${base}" — use x.x.x.0/24 or an IP in the range`);
  const prefix = base.split('.').map(Number).slice(0, 3);
  const targets = [];
  for (let last = 1; last <= 254; last++) targets.push([...prefix, last].join('.'));
  const open = [];
  let idx = 0;
  async function worker() {
    while (idx < targets.length) {
      const ip = targets[idx++];
      const ok = await new Promise((resolve) => {
        const s = net.connect({ host: ip, port });
        const done = (v) => { s.destroy(); clearTimeout(to); resolve(v); };
        const to = setTimeout(() => done(false), timeoutMs);
        s.on('connect', () => done(true));
        s.on('error', () => done(false));
      });
      if (ok) open.push(ip);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, worker));
  return open;
}

function localSubnets() {
  const out = [];
  if (process.env.LAN_SUBNET) out.push(process.env.LAN_SUBNET.trim());
  const nets = require('os').networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const n of list || []) {
      if (n.family !== 'IPv4' || n.internal) continue;
      const p = n.address.split('.').map(Number);
      if (!p.slice(0, 3).every((x) => x >= 0 && x <= 255)) continue;
      out.push(`${p.slice(0, 3).join('.')}.0/24`);
    }
  }
  return out;
}

function bcastListen(ms, onDevice) {
  return new Promise((resolve) => {
    const dgram = require('dgram');
    const sockets = [];
    let count = 0;
    const handle = (buf, rinfo) => {
      const info = decryptBcast(buf);
      if (info && info.ip) { count += 1; onDevice(info, rinfo); }
    };
    const done = () => { for (const s of sockets) { try { s.close(); } catch { /* already closed */ } } resolve(count); };
    for (const port of [6666, 6667]) {
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sockets.push(s);
      s.on('message', handle);
      s.on('error', () => { try { s.close(); } catch { /* already closed */ } });
      s.bind(port, () => { /* bound */ });
    }
    setTimeout(done, ms);
  });
}

/** discover candidates on the LAN.
 *  candidates: [{ id, name, key }] (local_key from the cloud device list).
 *  Returns { found: {id → {ip, version, source}}, subnet, broadcast } */
async function discover({ subnet, candidates, deadlineMs = 45000, timeoutMs = 1100 } = {}) {
  const started = Date.now();
  const found = {};
  const want = (candidates || []).filter((c) => c && c.id && c.key);
  const subnetBase = subnet || localSubnets()[0] || '';
  const broadcast = want.length
    ? await bcastListen(2500, (info) => {
        const id = String(info.gwId || info.id || info.devId || '');
        if (!id || found[id]) return;
        const c = want.find((x) => x.id === id);
        if (c && info.ip) found[id] = { ip: info.ip, version: Number(info.ver ?? info.version) || null, source: 'broadcast' };
      })
    : 0;

  const remaining = want.filter((c) => !found[c.id]);
  if (remaining.length && subnetBase) {
    let open = [];
    try {
      open = await sweepPort(subnetBase, { timeoutMs: 600 });
    } catch { /* bad subnet input — leave discovery empty */ }
    for (const ip of open) {
      if (Date.now() > started + deadlineMs) break;
      if (remaining.every((x) => found[x.id])) break;
      for (const c of remaining.filter((x) => !found[x.id])) {
        if (Date.now() > started + deadlineMs) break;
        try {
          const r = await probeVersion(ip, Buffer.from(c.key, 'utf8'), { timeoutMs });
          if (r.version === 3.1) continue; // key not proven; skip (ambiguous)
          found[c.id] = { ip, version: r.version, source: 'sweep' };
          break;
        } catch { /* try the next candidate on this ip */ }
      }
    }
    // 3.1 fallback: one leftover plaintext-speaking ip ↔ one leftover candidate
    const c = remaining.find((x) => !found[x.id]);
    if (c && remaining.filter((x) => !found[x.id]).length === 1) {
      const used = new Set(Object.values(found).map((f) => f.ip));
      const free = open.filter((ip) => !used.has(ip));
      if (free.length === 1) found[c.id] = { ip: free[0], version: null, source: 'sweep-guess' };
    }
  }
  return { found, subnet: subnetBase, broadcast };
}

// ---------- DP code → dp id mapping ----------

/** from cloud specifications (functions/status carry dp_id in v1.1) */
function buildDpMapFromSpec(spec, codes) {
  const map = {};
  const rows = [...(spec?.functions || []), ...(spec?.status || [])];
  for (const row of rows) {
    if (row?.code && row.dp_id !== undefined && (!codes || codes.includes(row.code))) {
      map[row.code] = String(row.dp_id);
    }
  }
  return map;
}

/** fallback when the spec has no dp_id: exact value match between the cloud
 *  status and a live local dps query; ambiguous codes stay unmapped */
function buildDpMapByValues(cloudStatus, localDps) {
  const map = {};
  for (const [code, value] of Object.entries(cloudStatus || {})) {
    const matches = Object.entries(localDps || {}).filter(([, v]) => typeof v === typeof value && String(v) === String(value));
    if (matches.length === 1) map[code] = matches[0][0];
  }
  return map;
}

module.exports = {
  BCAST_KEY,
  CMD,
  NO_HEADER_CMDS,
  Conn,
  LocalDevice,
  crc32,
  ecbEnc,
  ecbDec,
  ecbEncNoPad,
  gcmEnc,
  gcmDec,
  frame55,
  frame55Reply,
  frame66,
  frame66Reply,
  parseJson,
  stripHeader,
  dpsOf,
  decryptBcast,
  probeVersion,
  sweepPort,
  localSubnets,
  discover,
  buildDpMapFromSpec,
  buildDpMapByValues,
  xorBuf,
};
