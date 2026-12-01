// Fakes for the tuya QR-bind tests: the apigw.iotbing.com login channel
// (plain REST) + a sharing-mode OpenAPI endpoint implementing Tuya's
// AES-GCM-envelope + HMAC-header-sign protocol. Both recompute every
// signature the way the server corner is specified in the sharing SDK.
'use strict';

const http = require('http');
const crypto = require('crypto');

const NONCES = 'ABCDEFGHJKMNPQRSTWXYZabcdefhijkmnprstwxyz2345678';

function secretGen(rid, hashKey) {
  const mac = crypto.createHmac('sha256', Buffer.from(rid, 'utf8')).update(Buffer.from(hashKey, 'utf8')).digest('hex');
  return mac.slice(0, 16);
}

function gcmEnc(raw, secret) {
  let nonce = '';
  for (let i = 0; i < 12; i++) nonce += NONCES[Math.floor(Math.random() * NONCES.length)];
  const ci = crypto.createCipheriv('aes-128-gcm', Buffer.from(secret, 'utf8'), Buffer.from(nonce, 'utf8'));
  const ct = Buffer.concat([ci.update(Buffer.from(raw, 'utf8')), ci.final(), ci.getAuthTag()]);
  return Buffer.from(nonce, 'utf8').toString('base64') + ct.toString('base64');
}

function gcmDec(cipherData, secret) {
  const s = String(cipherData);
  const nonce = Buffer.from(s.slice(0, 16), 'base64');
  const tail = s.slice(16).replace(/=+$/, '');
  const pad = (4 - (tail.length % 4)) % 4;
  const ct = Buffer.from(tail + '='.repeat(pad), 'base64');
  const tag = ct.subarray(ct.length - 16);
  const enc = ct.subarray(0, ct.length - 16);
  const di = crypto.createDecipheriv('aes-128-gcm', Buffer.from(secret, 'utf8'), nonce);
  di.setAuthTag(tag);
  return Buffer.concat([di.update(enc), di.final()]).toString('utf8');
}

const qrDevices = [
  {
    id: 'dev-light', name: 'Chamber light', category: 'dj', online: 'true', product_name: 'Bulb',
    status: [{ code: 'switch_led', value: true }, { code: 'brightness_value', value: 500 }],
  },
  {
    id: 'dev-lock', name: 'Side door', category: 'mk', online: true,
    status: [{ code: 'lock', value: true }],
  },
];

const qrSpecs = {
  'dev-light': { functions: [{ code: 'switch_led', type: 'Boolean', values: {} }, { code: 'brightness_value', type: 'INTEGER', values: { min: 10, max: 1000 } }] },
  'dev-lock': { functions: [{ code: 'lock', type: 'Boolean', values: {} }] },
};

/** fake apigw.iotbing.com — the Home-Assistant QR login channel (plain REST) */
function fakeQrLogin(sharingBase) {
  const state = { bound: false, scanned: 0, created: 0 };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://iotbing');
    res.writeHead(200, { 'content-type': 'application/json' });
    if (url.pathname === '/v1.0/m/life/home-assistant/qrcode/tokens') {
      state.created += 1;
      res.end(JSON.stringify({ success: true, result: { qrcode: 'Q1' } }));
    } else if (/^\/v1.0\/m\/life\/home-assistant\/qrcode\/tokens\/Q[0-9]+$/.test(url.pathname)) {
      state.scanned += 1;
      if (!state.bound) {
        res.end(JSON.stringify({ success: false, code: 8201, msg: 'QR code not scanned yet' }));
        return;
      }
      res.end(JSON.stringify({
        success: true,
        t: Date.now(),
        result: {
          access_token: 'stok', refresh_token: 'sref', expire_time: 3600,
          uid: 'qrl-uid', terminal_id: 'term-1', endpoint: sharingBase, username: 'Alice',
        },
      }));
    } else {
      res.end(JSON.stringify({ success: false, code: 404, msg: `no fake qrl route ${url.pathname}` }));
    }
  });
  return { server, state, listen: () => new Promise((r) => server.listen(0, '127.0.0.1', r)) };
}

/** fake sharing endpoint — device/commands/scenes behind the AES-GCM envelope */
function fakeSharingApi(auth) {
  const state = { refreshRef: 'sref', commands: [], scenesTriggered: [], tokenRefreshes: 0, expired: [] };
  const server = http.createServer((req, res) => {
    const raw = [];
    req.on('data', (c) => raw.push(c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://sharing');
      const rid = req.headers['x-requestid'];
      const time = req.headers['x-time'];
      const appKey = req.headers['x-appkey'];
      const token = req.headers['x-token'] || '';
      const hashKey = crypto.createHash('md5').update(rid + state.refreshRef).digest('hex');
      const secret = secretGen(rid, hashKey);
      // X-sign verification (X-sid is empty and thus not signed)
      const parts = [];
      for (const [k, v] of [['X-appKey', appKey], ['X-requestId', rid], ['X-time', time], ['X-token', token]]) {
        if (v !== '' && v !== undefined) parts.push(`${k}=${v}`);
      }
      let signStr = parts.join('||');
      const uq = url.searchParams.get('encdata');
      if (uq) signStr += uq;
      let body = null;
      if (raw.join('') && JSON.parse(raw.join('')).encdata) {
        body = JSON.parse(gcmDec(JSON.parse(raw.join('')).encdata, secret));
        signStr += JSON.parse(raw.join('')).encdata;
      }
      const wantRaw = crypto.createHmac('sha256', Buffer.from(hashKey, 'utf8')).update(Buffer.from(signStr, 'utf8')).digest('hex');
      auth.push(`sharing ${url.pathname}: ${req.headers['x-sign'] === wantRaw ? 'ok' : `MISMATCH (want ${wantRaw})`}`);
      let params = null;
      if (uq) params = JSON.parse(gcmDec(uq, secret));

      const reply = (payload) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: true, t: 555, result: gcmEnc(JSON.stringify(payload), secret) }));
      };

      if (url.pathname === '/v1.0/m/life/users/homes') {
        reply([{ ownerId: 'h1', name: 'Home' }]);
      } else if (url.pathname === '/v1.0/m/life/ha/home/devices') {
        reply(qrDevices);
      } else if (/^\/v1.1\/m\/life\/[^/]+\/specifications$/.test(url.pathname)) {
        const id = url.pathname.split('/')[4];
        reply(qrSpecs[id] || { functions: [] });
      } else if (/^\/v1.1\/m\/thing\/[^/]+\/commands$/.test(url.pathname)) {
        state.commands.push(body.commands);
        reply(true);
      } else if (url.pathname === '/v1.0/m/life/ha/devices/detail') {
        const want = String(params.devIds || '').split(',');
        reply(qrDevices.filter((d) => want.includes(d.id)).map((d) => ({ ...d, status: d.status.map((s) => ({ ...s })) })));
      } else if (url.pathname === '/v1.0/m/scene/ha/home/scenes') {
        reply([{ id: 'sc-night', name: 'Night', enabled: true, actions: [1] }]);
      } else if (url.pathname === '/v1.0/m/scene/ha/trigger') {
        state.scenesTriggered.push(body);
        reply(true);
      } else if (/^\/v1.0\/m\/token\/[^/]+$/.test(url.pathname)) {
        state.tokenRefreshes += 1;
        state.expired.push(state.refreshRef);
        state.refreshRef = 'sref2';
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: true, t: Date.now(), result: gcmEnc(JSON.stringify({ expireTime: 7200, uid: 'qrl-uid', accessToken: 'stok2', refreshToken: 'sref2' }), secret) }));
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: false, code: 404, msg: `no fake sharing route ${url.pathname}` }));
      }
    });
  });
  return { server, state, listen: () => new Promise((r) => server.listen(0, '127.0.0.1', r)) };
}

module.exports = { fakeQrLogin, fakeSharingApi };
