/**
 * The OpenRouter provider: OpenAI-compatible protocol (vendor/model ids),
 * routed through openAiDecide. Fake endpoint, no network needed:
 *   node tests/openrouter.js
 */
const http = require('http');
const { Agent, providerEntry } = require('../src/services/agent');

let failures = 0;
const check = (n, c, x) => (c ? console.log(`ok   ${n}`) : (failures++, console.log(`FAIL ${n}${x ? ` — ${JSON.stringify(x).slice(0, 260)}` : ''}`)));

// providerEntry: per-type entries + legacy flat fields of the ACTIVE type
const multi = {
  type: 'openrouter',
  providers: {
    openrouter: { model: 'anthropic/claude-3.5-haiku', apiKey: 'k1' },
    ollama: { model: 'qwen3:1.7b' },
  },
};
check('entry from providers map', providerEntry(multi, 'openrouter').apiKey === 'k1');
check('entry for another provider', providerEntry(multi, 'ollama').model === 'qwen3:1.7b');
check('unknown provider → type only', Object.keys(providerEntry(multi, 'openai')).join(',') === 'type');
const legacy = { type: 'ollama', model: 'qwen3:1.7b', baseUrl: 'http://x:11434/v1' };
check('legacy flat fields fill the active type', providerEntry(legacy, 'ollama').model === 'qwen3:1.7b');
check('legacy flat NOT applied to other types', providerEntry(legacy, 'openai').model === undefined);
check('providers map beats legacy flat', providerEntry({ type: 'openai', model: 'legacy', providers: { openai: { model: 'new' } } }, 'openai').model === 'new');

// defaults resolve to the OpenRouter endpoint
const agent0 = new Agent({ settingsStore: { get: () => ({}) }, envStore: { data: {} }, pluginManager: { toolsForUser: () => [] } });
const dflt = agent0.providerConfig({ type: 'openrouter' });
check('default base url', dflt.baseUrl === 'https://openrouter.ai/api/v1', dflt);
check('default model', dflt.model === 'openai/gpt-4o-mini', dflt);

(async () => {
  const calls = [];
  const srv = http.createServer(async (req, res) => {
    const body = await new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => r(b)); });
    calls.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
    if (calls.length === 1) {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({
        choices: [{ message: { tool_calls: [{ function: { name: 'manage_light', arguments: JSON.stringify({ action: 'off', device: 'kitchen' }) } }] } }],
      }));
    } else {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: 'The kitchen light is off.' } }] }));
    }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/v1`;

  const agent = new Agent({
    settingsStore: { get: () => ({ type: 'openrouter', model: 'anthropic/claude-3.5-haiku', baseUrl: base, apiKey: 'sk-or-test' }) },
    envStore: { data: {} },
    pluginManager: { toolsForUser: () => [{ name: 'manage_light', description: 'light control', parameters: {} }] },
  });

  const d1 = await agent.decide('turn off the kitchen light', { role: 'admin' });
  check('tool call returned', d1.tool === 'manage_light' && d1.args.device === 'kitchen', d1);
  check('rationale names openrouter', d1.rationale.includes('openrouter'), d1);
  check('bearer key sent', calls[0].auth === 'Bearer sk-or-test', calls[0]);
  check('chat/completions path', calls[0].url === '/v1/chat/completions', calls[0]);
  check('vendor/model id sent', calls[0].body.model === 'anthropic/claude-3.5-haiku', calls[0]);
  check('tools passed as openai functions', calls[0].body.tools?.[0]?.function?.name === 'manage_light', calls[0]);

  const d2 = await agent.decide('hello there', { role: 'admin' });
  check('plain reply returned', d2.tool === null && d2.reply === 'The kitchen light is off.', d2);

  // multi-provider settings: the saved entry of the DEFAULT type answers,
  // the fallback uses its OWN saved entry
  const agentMulti = new Agent({
    settingsStore: {
      get: () => ({
        type: 'openrouter',
        providers: {
          openrouter: { model: 'anthropic/claude-3.5-haiku', apiKey: 'sk-multi', baseUrl: base },
          ollama: { model: 'qwen3:1.7b', baseUrl: `${base}/nope` },
        },
        fallback: { type: 'ollama' },
      }),
    },
    envStore: { data: {} },
    pluginManager: { toolsForUser: () => [] },
  });
  const d3 = await agentMulti.decide('hello', { role: 'admin' });
  check('multi-provider default entry used', calls[2]?.body?.model === 'anthropic/claude-3.5-haiku' && calls[2]?.auth === 'Bearer sk-multi', calls[2]);
  check('fallback decided when primary ok', d3.tool === null && d3.rationale.includes('openrouter'), d3);

  // primary down → fallback's own entry decides
  const agentFb = new Agent({
    settingsStore: {
      get: () => ({
        type: 'openrouter',
        providers: {
          openrouter: { model: 'm', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'x' },
          openai: { model: 'gpt-4o-mini', baseUrl: base, apiKey: 'sk-fb' },
        },
        fallback: { type: 'openai' },
      }),
    },
    envStore: { data: {} },
    pluginManager: { toolsForUser: () => [] },
  });
  const d4 = await agentFb.decide('hello', { role: 'admin' });
  check('down primary → fallback entry used', d4.rationale.includes('openai') && calls[3]?.auth === 'Bearer sk-fb', { d4, call: calls[3] });

  // one-shot INLINE override: meta.providerOverride wins over the DEFAULT
  // provider (settings say ollama) for THIS request only
  const agentShot = new Agent({
    settingsStore: { get: () => ({ type: 'ollama', providers: { openrouter: { model: 'shot/model', apiKey: 'sk-shot', baseUrl: base } } }) },
    envStore: { data: {} },
    pluginManager: { toolsForUser: () => [] },
  });
  const d5 = await agentShot.decide('hello', { role: 'admin' }, { providerOverride: 'openrouter' });
  check('one-shot override routes to the provider', d5.rationale.includes('openrouter') && calls[4]?.body?.model === 'shot/model', { d5, call: calls[4] });

  srv.close();
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall openrouter provider checks passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
