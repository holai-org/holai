/**
 * The STT language hint must arrive as a FORM field (Speaches/FastAPI ignores
 * query params on the transcription endpoint) — protection
 * against "what"→"Що"-style misdetections. Fake STT server, no containers:
 *   node tests/stt-hint.js
 */
process.env.DB_PATH = require('path').join(require('os').tmpdir(), `holai-stthint-${process.pid}.db`);

let failures = 0;
const check = (name, cond, extra) =>
  cond ? console.log(`ok   ${name}`) : (failures++, console.log(`FAIL ${name}${extra ? ` — ${extra}` : ''}`));

(async () => {
const http = require('http');
const seen = [];
const srv = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    seen.push({ url: req.url, hasFormLanguage: /name="language"\r?\n\r?\n([^\r]+)/.test(body), formLang: (body.match(/name="language"\r?\n\r?\n([^\r]+)/) || [])[1] || null });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ text: 'ok', language: 'xx' }));
  });
});
await new Promise((r) => srv.listen(0, '127.0.0.1', () => r()));
process.env.STT_URL = `http://127.0.0.1:${srv.address().port}`;
process.env.STT_DETECT_LANGUAGE = 'true';

const stt = require('../src/services/stt');
const wav = Buffer.alloc(1024);

await stt.transcribe(wav, { languageHint: 'ru' });
check('hint=ru → form field language=ru', seen[0].hasFormLanguage && seen[0].formLang === 'ru', JSON.stringify(seen[0]));
check('…no query param on the transcriptions endpoint', !seen[0].url.includes('language='), seen[0].url);

await stt.transcribe(wav, { languageHint: null });
check('no hint → no field, no query param', !seen[1].hasFormLanguage && !seen[1].url.includes('language='), JSON.stringify(seen[1]));

srv.close();
try { require('fs').rmSync(process.env.DB_PATH, { force: true }); } catch { }
console.log(failures ? `\n${failures} check(s) FAILED` : '\nall stt-hint checks passed');
process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
