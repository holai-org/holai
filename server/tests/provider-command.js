/**
 * The dynamic-provider command: "for response use openrouter" overrides the
 * DEFAULT provider for THIS user (stored per user in the db); "use the
 * default provider" clears it. Fresh temp DB; no server started:
 *   node tests/provider-command.js
 */
process.env.DB_PATH = require('path').join(require('os').tmpdir(), `holai-test-${process.pid}.db`);
process.env.DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'holai-test-prov-'));

const { matchProviderCommand, applyProviderCommand, splitInline, isConfigured } = require('../src/core/providerCommand');
const userProvider = require('../src/core/userProvider');

let failures = 0;
const check = (n, c, x) => (c ? console.log(`ok   ${n}`) : (failures++, console.log(`FAIL ${n}${x ? ` — ${JSON.stringify(x).slice(0, 260)}` : ''}`)));

// --- matching ---
check('en set', matchProviderCommand('for response use openrouter')?.provider === 'openrouter');
check('en set plain', matchProviderCommand('use openai for the answers')?.provider === 'openai');
check('ru set', matchProviderCommand('отвечай через openrouter')?.provider === 'openrouter');
check('ru set 2', matchProviderCommand('используй ollama для ответов')?.provider === 'ollama');
check('de set', matchProviderCommand('antworte mit anthropic')?.provider === 'anthropic');
check('es set', matchProviderCommand('responde con openrouter')?.provider === 'openrouter');
check('fr set', matchProviderCommand('réponds avec openrouter')?.provider === 'openrouter');
check('pl set', matchProviderCommand('odpowiadaj przez openrouter')?.provider === 'openrouter');
check('nl set', matchProviderCommand('antwoord met openrouter')?.provider === 'openrouter');
check('ollama beats llama substring', matchProviderCommand('используй ollama')?.provider === 'ollama');
check('default en', matchProviderCommand('use the default provider')?.action === 'default');
check('default ru', matchProviderCommand('отвечай по умолчанию')?.action === 'default');
check('not a command', matchProviderCommand('what is openrouter known for?') === null);
check('bare mention no verb', matchProviderCommand('openrouter pricing') === null);
check('empty', matchProviderCommand('') === null);

// --- inline one-shot directive ("question" + "for answer use X") ---
let inl = splitInline('Когда день рождения Пушкина? Для ответа используй openrouter');
check('inline ru splits', inl && inl.provider === 'openrouter' && inl.question === 'Когда день рождения Пушкина?', inl);
inl = splitInline("When is Pushkin's birthday? For the answer use openrouter");
check('inline en splits', inl && inl.provider === 'openrouter' && /Pushkin/.test(inl.question), inl);
inl = splitInline('Сколько время? отвечай через openai');
check('inline ru verb splits', inl && inl.provider === 'openai' && /время/.test(inl.question), inl);
// the persistent command is NOT treated as inline (no real question rides along)
check('pure command not inline', splitInline('Для ответов используй openrouter') === null);
check('politeness + command not inline', splitInline('Пожалуйста, для ответов используй openrouter') === null);
// the matcher declines inline questions (they go the one-shot path)
check('matcher declines inline question', matchProviderCommand('Когда день рождения Пушкина? Для ответа используй openrouter') === null);
check('matcher still takes pure command', matchProviderCommand('Для ответов используй openrouter')?.provider === 'openrouter');

// --- applying (per-user store, db-backed) ---
(async () => {
const settings = {
  type: 'ollama',
  providers: {
    ollama: { model: 'qwen3:1.7b' },
    openrouter: { model: 'x', apiKey: 'k' },
    openai: {}, // NOT configured (no model, no key, key required)
  },
};
const user = { id: 'u1', username: 'u', role: 'admin' };

let out = await applyProviderCommand(user, { action: 'set', provider: 'openrouter' }, 'ru', settings);
check('set configured provider', out.changed === true && /openrouter|через/.test(out.reply), out);
check('override persisted', userProvider.get('u1') === 'openrouter');

out = await applyProviderCommand(user, { action: 'set', provider: 'openai' }, 'en', settings);
check('unconfigured provider declined', out.changed === false && /not configured/.test(out.reply), out);
check('override unchanged after decline', userProvider.get('u1') === 'openrouter');

out = await applyProviderCommand(user, { action: 'default' }, 'ru', settings);
check('default clears the override', out.changed === true && userProvider.get('u1') === null, out);

// keyless types are answerable without configuration
out = await applyProviderCommand(user, { action: 'set', provider: 'ollama' }, 'en', settings);
check('keyless provider accepted', out.changed === true && userProvider.get('u1') === 'ollama', out);

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall provider-command checks passed');
process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
