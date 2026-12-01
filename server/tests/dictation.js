/**
 * The dictation pipeline: chunked POST /dictation uploads transcribe per
 * chunk, the final chunk delivers the transcript as DATA (media entry for
 * the conversation target, honest fallback when the target plugin is not
 * available), sessions survive status queries, and the /voice start phrase
 * matcher short-circuits before the agent. Fake STT server, no containers:
 *   node tests/dictation.js
 */
process.env.DB_PATH = require('path').join(require('os').tmpdir(), `holai-dict-${process.pid}.db`);
process.env.DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'holai-dict-data-'));

let failures = 0;
const check = (name, cond, extra) =>
  cond ? console.log(`ok   ${name}`) : (failures++, console.log(`FAIL ${name}${extra ? ` — ${extra}` : ''}`));

(async () => {
const http = require('http');
const express = require('express');

// ---- fake STT: deterministic text per call, language on the first ----
let sttCalls = 0;
const sttSrv = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    sttCalls += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ text: `chunk-${sttCalls}`, language: sttCalls === 1 ? 'ru' : null }));
  });
});
await new Promise((r) => sttSrv.listen(0, '127.0.0.1', () => r()));
process.env.STT_URL = `http://127.0.0.1:${sttSrv.address().port}`;
process.env.STT_DETECT_LANGUAGE = 'true';

// ---- fake plugin manager / settings / audit ----
const pluginCalls = [];
let pluginThrows = false;
const pluginManager = {
  callTool: async (name, args, user) => {
    if (pluginThrows) throw new Error('plugin "obsidian" not found');
    pluginCalls.push([name, args, user?.username]);
    return { success: true, message: `stored via ${name}` };
  },
};
const settingsStore = { get: () => ({}) };
const audit = { append() {} };

// ---- the app under test: auth + dictation + media ----
const app = express();
app.use(express.json({ limit: '25mb' })); // base64 dictation chunks ride JSON
app.disable('x-powered-by');
app.use('/api/v1/auth', require('../src/routes/auth')());
app.use('/api/v1/dictation', require('../src/routes/dictation')({ pluginManager, settingsStore, audit }));
app.use('/api/v1/media', require('../src/routes/media')({ audit }));
const appSrv = http.createServer(app);
await new Promise((r) => appSrv.listen(0, '127.0.0.1', () => r()));
const port = appSrv.address().port;

async function call(method, url, { token, body, headers } = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${url}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(headers || {}) },
    body,
  });
  const ct = res.headers.get('content-type') || '';
  return { status: res.status, json: ct.includes('json') ? await res.json() : null, buf: ct.includes('json') ? null : Buffer.from(await res.arrayBuffer()) };
}

// login (default admin) → token
const { ensureDefaultAdmin } = require('../src/core/auth');
ensureDefaultAdmin();
const login = await call('POST', '/api/v1/auth/login', {
  body: JSON.stringify({ username: 'admin', password: 'admin' }),
  headers: { 'content-type': 'application/json' },
});
const token = login.json?.token;
check('admin login', Boolean(token));

function wavChunk(seconds = 1) {
  const data = Buffer.alloc(seconds * 32000, 0);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

function multipart(fields, fileBuf, boundary) {
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`);
  }
  parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="audio"; filename="chunk.wav"\r\nContent-Type: audio/wav\r\n\r\n`);
  const head = Buffer.from(parts.join(''), 'utf8');
  return Buffer.concat([head, fileBuf, Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')]);
}

// ---- docs target: two chunks, delivery through the google_docs plugin ----
pluginCalls.length = 0;
sttCalls = 0;
const idDocs = 'dictdocs0000000001';
let r = await call('POST', '/api/v1/dictation', {
  token,
  body: multipart({ id: idDocs, target: 'docs', doc: 'Notes', final: '0' }, wavChunk(95), 'b1'),
  headers: { 'content-type': 'multipart/form-data; boundary=b1' },
});
check('chunk 1 accepted', r.status === 200 && r.json?.final === false, JSON.stringify(r.json));
check('chunk 1 language detected', r.json?.language === 'ru', JSON.stringify(r.json));
r = await call('POST', '/api/v1/dictation', {
  token,
  body: multipart({ id: idDocs, final: '1' }, wavChunk(95), 'b2'),
  headers: { 'content-type': 'multipart/form-data; boundary=b2' },
});
check('final chunk delivers', r.status === 200 && r.json?.final === true, JSON.stringify(r.json));
check('transcript is per-chunk STT concatenated', r.json?.text === 'chunk-1 chunk-2', JSON.stringify(r.json));
check('google_docs save called with the doc name', pluginCalls.length === 1 && pluginCalls[0][0] === 'google_docs' && pluginCalls[0][1].title === 'Notes' && pluginCalls[0][1].action === 'save', JSON.stringify(pluginCalls));
check('reply names minutes + doc', r.json?.minutes === 3 && /Notes/.test(String(r.json?.reply)), String(r.json?.reply));

r = await call('GET', `/api/v1/dictation/${idDocs}`, { token });
check('status survives + final', r.json?.final === true && r.json?.text === 'chunk-1 chunk-2', JSON.stringify(r.json));

// ---- message target: media entry with the merged recording ----
sttCalls = 0;
const idMsg = 'dictmsg00000000001';
await call('POST', '/api/v1/dictation', {
  token,
  body: multipart({ id: idMsg, target: 'message', final: '0' }, wavChunk(95), 'b3'),
  headers: { 'content-type': 'multipart/form-data; boundary=b3' },
});
r = await call('POST', '/api/v1/dictation', {
  token,
  body: multipart({ id: idMsg, final: '1' }, wavChunk(95), 'b4'),
  headers: { 'content-type': 'multipart/form-data; boundary=b4' },
});
const mediaId = r.json?.audioId;
check('message target keeps a media id', typeof mediaId === 'string' && mediaId.length > 10, JSON.stringify(r.json));
const media = await call('GET', `/api/v1/media/${mediaId}`, { token });
check('merged recording plays', media.status === 200 && media.buf?.length === 44 + 2 * 95 * 32000, `status ${media.status} bytes ${media.buf?.length}`);
check('merged wav header size correct', media.buf?.readUInt32LE(40) === 2 * 95 * 32000);

// ---- obsidian target with a missing plugin → honest fallback to the feed ----
sttCalls = 0;
pluginThrows = true;
const idObs = 'dictobs0000000001';
r = await call('POST', '/api/v1/dictation', {
  token,
  body: JSON.stringify({ id: idObs, target: 'obsidian', audioBase64: wavChunk(95).toString('base64'), final: true }),
  headers: { 'content-type': 'application/json' },
});
check('JSON base64 chunk accepted', r.status === 200 && r.json?.final === true, JSON.stringify(r.json));
check('failed delivery degrades to the conversation', r.json?.delivered?.target === 'message' && /obsidian/.test(String(r.json?.delivered?.error)), JSON.stringify(r.json?.delivered));
check('text is kept anyway', r.json?.text === 'chunk-1', JSON.stringify(r.json));
pluginThrows = false;

// ---- no-audio final (stop exactly on a segment boundary) ----
sttCalls = 0;
const idEmpty = 'dictempty00000001';
await call('POST', '/api/v1/dictation', {
  token,
  body: multipart({ id: idEmpty, final: '0' }, wavChunk(95), 'b5'),
  headers: { 'content-type': 'multipart/form-data; boundary=b5' },
});
r = await call('POST', '/api/v1/dictation', {
  token,
  body: multipart({ id: idEmpty, final: '1' }, Buffer.alloc(0), 'b6'),
  headers: { 'content-type': 'multipart/form-data; boundary=b6' },
});
check('final without a segment finalizes as is', r.status === 200 && r.json?.final === true && r.json?.text === 'chunk-1', JSON.stringify(r.json));

// ---- the spoken start phrase (same matcher /voice uses) ----
const { matchDictationStart } = require('../src/core/dictationCommand');
check('ru phrase → docs target', matchDictationStart('Диктовка в документ')?.target === 'docs');
check('ru phrase → obsidian target', matchDictationStart('начать диктовку в заметку')?.target === 'obsidian');
check('en phrase default', matchDictationStart('start dictation please')?.target === 'message');
check('en phrase → docs target', matchDictationStart('dictation to my document')?.target === 'docs');
check('a normal question never matches', matchDictationStart('what time is it') === null);

appSrv.close();
sttSrv.close();
try { require('fs').rmSync(process.env.DB_PATH, { force: true }); require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true }); } catch { }
console.log(failures ? `\n${failures} check(s) FAILED` : '\nall dictation checks passed');
process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
