/**
 * The second chance: a tool ran but found NOTHING (result.data.noData) —
 * the configured provider answers general knowledge directly ("birthday
 * Pushkin" is not in the household list), the mock matcher honestly
 * declines:
 *   node tests/second-chance.js
 */
const http = require('http');
const { Agent } = require('../src/services/agent');

let failures = 0;
const check = (n, c, x) => (c ? console.log(`ok   ${n}`) : (failures++, console.log(`FAIL ${n}${x ? ` — ${JSON.stringify(x).slice(0, 260)}` : ''}`)));

(async () => {
  const calls = [];
  const srv = http.createServer(async (req, res) => {
    const body = await new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => r(b)); });
    calls.push({ url: req.url, body: JSON.parse(body) });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: '6 июня 1799 года.' } }] }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/v1`;

  const agent = new Agent({
    settingsStore: { get: () => ({ type: 'openrouter', providers: { openrouter: { model: 'anthropic/claude-3.5-haiku', baseUrl: base, apiKey: 'sk' } } }) },
    envStore: { data: {} },
    pluginManager: { toolsForUser: () => [] },
  });

  const reply = await agent.answerDirect('Когда день рождения Пушкина?', { language: 'ru' }, 'дней рождения нет');
  check('provider answers general knowledge', reply === '6 июня 1799 года.', reply);
  check('no tools attached', calls[0].body.tools?.length === 0 || !calls[0].body.tools, calls[0]);
  check('second-chance system prompt used', /found NOTHING/.test(calls[0].body.messages?.[0]?.content || ''), calls[0]);
  check('tool context rides along', /дней рождения нет/.test(calls[0].body.messages?.[0]?.content || ''), calls[0]);

  // the mock matcher has no knowledge → null (the honest "not found" stays)
  const agentMock = new Agent({
    settingsStore: { get: () => ({ type: 'mock' }) },
    envStore: { data: {} },
    pluginManager: { toolsForUser: () => [] },
  });
  const none = await agentMock.answerDirect('birthday Pushkin?', {}, 'no birthdays');
  check('mock matcher declines', none === null, none);

  // a down provider throws — the routes catch it and keep the tool phrase
  const agentDown = new Agent({
    settingsStore: { get: () => ({ type: 'openrouter', providers: { openrouter: { model: 'm', baseUrl: 'http://127.0.0.1:1/v1' } } }) },
    envStore: { data: {} },
    pluginManager: { toolsForUser: () => [] },
  });
  let threw = false;
  try { await agentDown.answerDirect('q?', {}, 'x'); } catch { threw = true; }
  check('down provider throws (routes catch)', threw, threw);

  srv.close();
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall second-chance checks passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
