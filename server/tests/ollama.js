/**
 * Ollama plugin: model install/choose/ask + the AGENT no-tool
 * fallback. Runs a fake ollama HTTP server — no containers, no downloads:
 *   node tests/ollama.js
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

let failures = 0;
const check = (name, cond, extra) =>
  cond ? console.log(`ok   ${name}`) : (failures++, console.log(`FAIL ${name}${extra ? ` — ${JSON.stringify(extra).slice(0, 240)}` : ''}`));

// ---------- fake ollama ----------
const models = new Set();
function fakeOllama() {
  return new Promise((resolve) => {
    const srv = http.createServer(async (req, res) => {
      const readBody = () => new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => r(JSON.parse(b || '{}'))); });
      if (req.url === '/api/tags') {
        res.end(JSON.stringify({ models: [...models].map((name) => ({ name, size: 1e9, modified_at: 'now' })) }));
      } else if (req.url === '/api/pull') {
        const { model } = await readBody();
        res.setHeader('content-type', 'application/x-ndjson');
        for (let done = 0; done <= 100000; done += 25000) {
          res.write(JSON.stringify({ status: 'pulling', digest: 'sha', total: 100000, completed: done }) + '\n');
        }
        models.add(model);
        res.end(JSON.stringify({ status: 'success' }));
      } else if (req.url === '/api/generate') {
        const { model, prompt } = await readBody();
        await new Promise((r) => setTimeout(r, 40));
        if (!models.has(model)) {
          res.writeHead(404); res.end('model not present'); return;
        }
        res.end(JSON.stringify({ response: `echo[${model}]: ${String(prompt).slice(-40)}` }));
      } else if (req.url === '/api/chat') {
        // the plugin's chat fallback rides the native /api/chat now; a
        // PERSONA system prompt answers with EMPTY content — the retry
        // without the persona line (the plugin's no-persona fallback) gets
        // the normal echo
        const { model, messages } = await readBody();
        await new Promise((r) => setTimeout(r, 40));
        if (!models.has(model)) {
          res.writeHead(404); res.end('model not present'); return;
        }
        const sys = (messages || []).find((m) => m.role === 'system');
        const persona = sys && /persona instruction/.test(sys.content || '');
        if (persona) {
          res.end(JSON.stringify({ message: { role: 'assistant', content: '' } }));
          return;
        }
        const lastUser = [...(messages || [])].reverse().find((m) => m.role === 'user');
        res.end(JSON.stringify({ message: { role: 'assistant', content: `echo[${model}]: ${String(lastUser?.content || '').slice(-40)}` } }));
      } else {
        res.writeHead(404); res.end('nope');
      }
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

(async () => {
const srv = await fakeOllama();
const url = `http://127.0.0.1:${srv.address().port}`;

// ---------- plugin with a temp data dir + fake ctx ----------
const plugin = require('../plugins/ollama');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'holai-ollama-'));
const events = [];
const stores = {};
const ctx = {
  plugin: 'ollama',
  dataDir,
  env: { OLLAMA_URL: url },
  logger: { info: () => { }, warn: () => { } },
  sqlStore: (sub) => {
    stores[sub] = stores[sub] || { data: {}, get(k, f) { return this.data[k] ?? f; }, set(k, v) { this.data[k] = v; } };
    return stores[sub];
  },
  publish: (type, payload) => events.push({ type, payload }),
};

check('manifest: name matches folder + UI entry exists', (() => {
  const m = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'plugins', 'ollama', 'manifest.json'), 'utf8'));
  return m.name === 'ollama' && Array.isArray(m.parameters.properties.action.enum)
    && fs.existsSync(path.join(__dirname, '..', 'plugins', 'ollama', m.ui.entry));
})());

// fresh store → default qwen3:1.7b
const still = await plugin.execute({ action: 'models' }, ctx);
check('defaults: qwen3:1.7b + suggestions list', still.success && still.data.default === 'qwen3:1.7b'
  && still.data.suggested.includes('gemma3:1b') && still.data.suggested.includes('llama3.2:1b'), still);

// disable the env url for one test: docker-less ensure must degrade with a hint
const noEnvCtx = { ...ctx, env: {} };
const down = await plugin.execute({ action: 'models' }, { ...noEnvCtx, publish: ctx.publish });
// NOTE: on a dev machine with a real ollama (or the sidecar) running, this
// would find it — the check below tolerates both outcomes.
check('ensure degrades or finds the server — never throws', down.success === false ? Boolean(down.message.includes('compose')) : true, down);

// install gemma3:1b through the tool, await the pull job, then ask
const inst = await plugin.execute({ action: 'install', model: 'gemma3:1b' }, ctx);
check('install fires a pull job', inst.success && plugin.pullJobs.has('gemma3:1b'), inst);
await plugin.pullJobs.get('gemma3:1b');
const afterPull = await plugin.execute({ action: 'models' }, ctx);
check('installed model appears in models', afterPull.data.models.some((m) => m.name === 'gemma3:1b'), afterPull);
check('pull progress events published', events.some((e) => e.type === 'ollama.pull' && e.payload.pct >= 50), events.slice(0, 4));

// ask → chat fallback answer
const chat = await plugin.chat('any request', ctx);
check('chat fallback answers with the default model', chat?.reply === 'echo[qwen3:1.7b]: any request' && chat.model === 'qwen3:1.7b', chat);

// set default + ask uses it
await plugin.execute({ action: 'set', model: 'llama3.2:1b' }, ctx);
const chat2 = await plugin.chat('two', ctx);
check('set switches the fallback model', chat2?.model === 'llama3.2:1b' && chat2.reply === 'echo[llama3.2:1b]: two', chat2);

// persona profile: the model answers EMPTY under the persona → the chat
// retries WITHOUT the persona line and still answers ("birthday Pushkin"
// must not die because of an active profile)
const profSet = await plugin.chat('create profile строгий учитель', ctx);
check('profile command activates the persona', profSet.reply && /строгий учитель/.test(profSet.reply), profSet);
const chat3 = await plugin.chat('any request under persona', ctx);
check('empty persona answer → no-persona retry', chat3?.reply === 'echo[llama3.2:1b]: any request under persona' && chat3.profile === 'строгий-учитель', chat3);
const reset = await plugin.chat('reset profile', ctx);
check('profile reset replies', reset && reset.reply && /usual|обычн/.test(reset.reply), reset);

// -------- agent integration: no-tool → plugin fallback --------
const { Agent } = require('../src/services/agent');
const agent = new Agent({
  settingsStore: { get: () => ({ type: 'mock' }) },
  envStore: { data: {} },
  pluginManager: {
    toolsForUser: () => [],
    chatFallback: (t) => plugin.chat(t, ctx),
  },
});
const decided = await agent.decide('вільне запитання про погоду', { role: 'admin' });
check('agent no-tool → ollama reply', decided.tool === null && decided.reply.startsWith('echo[llama3.2:1b]'), decided);
check('agent rationale names the fallback model', /^ollama\//.test(decided.rationale), decided);

// fallback plugin failing / missing → localized NO_TOOL stays
const agentNoFallback = new Agent({
  settingsStore: { get: () => ({ type: 'mock' }) },
  envStore: { data: {} },
  pluginManager: { toolsForUser: () => [], chatFallback: async () => null },
});
// ("какая погода?" is claimed by the weather phrase guard → orbit; a
// generic unmatched phrase must be used here)
const decidedNo = await agentNoFallback.decide('расскажи что-нибудь интересное', { role: 'admin' });
check('no fallback answer → localized NO_TOOL stays', decidedNo.reply.includes('нашёл') && decidedNo.reply.includes('инструмента'), decidedNo);

check('plugins use no core-internal require ', !fs.readFileSync(path.join(__dirname, '..', 'plugins', 'ollama', 'index.js'), 'utf8').includes("require('../src"));

srv.close();
console.log(failures ? `\n${failures} check(s) FAILED` : '\nall ollama plugin checks passed');
process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
