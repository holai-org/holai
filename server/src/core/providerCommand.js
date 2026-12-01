/**
 * The spoken dynamic-provider command: "for response use openrouter",
 * ru «отвечай через openrouter», de «antworte mit openrouter» … — overrides
 * the DEFAULT provider for THIS user until "use the default provider"
 * clears it. Pure logic, no server needed:
 *   matchProviderCommand('for response use openrouter') → { action:'set', provider:'openrouter' }
 *   matchProviderCommand('use the default provider')    → { action:'default', provider:null }
 * Provider preferences themselves live in the caller (per user, db-backed,
 * see userProvider.js) — the Agent picks them up on the next request.
 */

const ALIASES = {
  // order matters: the longest / most specific token first ('ollama'
  // CONTAINS 'llama' — llamacpp's aliases carry the dot/space separator)
  openrouter: ['openrouter', 'open router', 'опенроутер', 'опен роутер'],
  openai: ['openai', 'open ai', 'опенай', 'опен аи'],
  anthropic: ['anthropic', 'клод', 'антропик'],
  llamacpp: ['llama.cpp', 'llama cpp', 'llamacpp'],
  ollama: ['ollama', 'оллама', 'олама'],
  mock: ['mock', 'мок'],
};

/** providers that are answerable WITHOUT an api key */
const KEYLESS = new Set(['mock', 'ollama', 'llamacpp']);

/**
 * Command verbs in every shipped language ("use/answer via/switch …",
 * ru «отвечай/используй/переключи», de «antworte/nutze/wechsle» …).
 * A command = an alias token + a verb (or the word "provider") — a bare
 * mention of a provider name in a normal question never matches.
 * NOTE: \w does NOT match cyrillic — explicit letter classes everywhere.
 */
const VERB_RE = [
  /\buse\b|\busing\b|\bvia\b|\bthrough\b|\banswer\b|\brespond\b|\breplies\b|\bresponses\b|\bswitch\b|\bset\b/i,
  /(?:отвеча|использ|переключ|для\s+ответ|смен)[а-яё]*/i,
  /antworte|nutze|benutze|wechsle|fur die antworten|fur antworten/i,
  /responde|usa\b|utiliza|para responder|cambia el proveedor/i,
  /reponds|utilise|pour repondre|change le fournisseur/i,
  /odpowiadaj|uzyj|do odpowiedzi|zmien dostawce/i,
  /antwoord met|gebruik|wissel|voor de antwoorden/i,
  /\bprovider\b|\bпровайдер\b|\banbieter\b|\bproveedor\b|\bfournisseur\b|\bdostawca\b/i,
];

/** "back to the default provider" phrasings (clears the override). */
const DEFAULT_RE = [
  /\bdefault\b[^.!?]*\b(provider|use)\b|\buse\b[^.!?]*\bdefault\b/i,
  /(?:по\s+умолчанию|стандартн)[а-яё]*/i,
  /standard(?:\s|-)?provider|als standard/i,
  /proveedor\s+(?:predeterminado|por defecto)|por defecto/i,
  /fournisseur\s+par\s+d[eé]faut|par\s+d[eé]faut/i,
  /dostawc[ay]\s+domysln|domyslny\s+(?:provider|dostawc)/i,
  /standaardprovider|als standaard/i,
];

/**
 * INLINE (one-shot) provider directive: the question itself carries it —
 * "Когда день рождения Пушкина? Для ответа используй openrouter". The
 * directive applies to THIS request only, nothing is stored. Markers are
 * the "for the answer"-style phrases; a provider alias must follow.
 */
const INLINE_MARKERS = [
  'for the answer', 'for the response', 'for this question', 'for this answer', 'for answer',
  'для ответа', 'для ответов', 'для этого вопроса', 'для этого ответа',
  'ответ через', 'отвечай через', 'ответь через',
  'antworte mit', 'fur die antwort', 'fur diese antwort',
  'responde con', 'responde usando', 'para responder',
  'reponds avec', 'pour repondre',
  'odpowiadaj przez', 'do odpowiedzi',
  'antwoord met', 'voor het antwoord',
  'answer with', 'answer via', 'answer using', 'respond with', 'respond via', 'respond using',
];

/** politeness leftovers that do not make a residual a real question */
const POLITENESS = ['please', 'пожалуйста', 'bitte', 'por favor', 'prosze', 'alstublieft', "s'il te plait", "s'il vous plait"];

/**
 * Split an inline directive off the question. Returns
 * { question, provider } when a real question carries the directive, or
 * null (no directive, or the directive IS the whole utterance — that is
 * the PERSISTENT command's shape, matchProviderCommand handles it).
 */
function splitInline(text) {
  const raw = String(text || '');
  const s = norm(raw);
  if (!s) return null;
  for (const marker of INLINE_MARKERS) {
    let idx = s.lastIndexOf(norm(marker));
    while (idx > 0) {
      const alias = findAlias(s.slice(idx));
      if (alias) {
        const residual = s.slice(0, idx).trim().replace(/[,;:—-]+$/, '');
        const words = residual
          .split(/\s+/)
          .filter((w) => w && !POLITENESS.some((p) => w === norm(p)));
        // a real question rides along → one-shot; otherwise this is the
        // whole utterance = the persistent command (or politeness + command)
        if (words.length >= 2 && residual.replace(/\s/g, '').length >= 6) {
          return { question: raw.slice(0, idx).trim().replace(/[,;:—-]+$/, ''), provider: alias };
        }
        return null;
      }
      idx = idx > 0 ? s.lastIndexOf(norm(marker), idx - 1) : -1;
    }
  }
  return null;
}

/** Is the provider actually answerable with the given aiProvider settings? */
function isConfigured(provider, settings) {
  if (!provider) return false;
  const entry = (settings && settings.providers && settings.providers[provider]) || null;
  return entry
    ? Boolean(entry.model || entry.apiKey || entry.apiKeyEnv || KEYLESS.has(provider))
    : KEYLESS.has(provider); // keyless types answer with their defaults
}

/** latin-only words and words with variable diacritics match case-insensitively */
function norm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, ''); // español→espanol, für→fur, odpowiadam ok
}

function findAlias(lower) {
  for (const [name, list] of Object.entries(ALIASES)) {
    if (list.some((a) => lower.includes(norm(a)))) return name;
  }
  return null;
}

/**
 * Identify a provider-command utterance in the transcript.
 * Returns { action:'set', provider } | { action:'default', provider:null }
 * | null (null = NOT a provider command — run the normal pipeline).
 */
function matchProviderCommand(text) {
  const s = norm(String(text || '').trim()); // diacritics off
  if (!s) return null;
  // an inline directive WITH a real question is NOT the persistent command
  // — the route strips it and answers one-shot instead
  const inline = splitInline(text);
  if (inline && inline.question) return null;
  if (DEFAULT_RE.some((re) => re.test(s)) && VERB_RE.some((re) => re.test(s))) {
    return { action: 'default', provider: null };
  }
  const alias = findAlias(s);
  if (alias && VERB_RE.some((re) => re.test(s))) return { action: 'set', provider: alias };
  return null;
}

/**
 * Apply a matched command: persists the per-user override (when the target
 * provider is actually configured) and builds the localized confirmation.
 * `settings` is the aiProvider settings object (dashboard-configured
 * providers with their keys). Imports stay in core only.
 */
async function applyProviderCommand(user, cmd, currentLang, settings) {
  const { PROVIDER_SET, PROVIDER_DEFAULT, PROVIDER_UNKNOWN } = require('./i18n');
  const userProvider = require('./userProvider');
  const lang = currentLang || 'en';
  if (!cmd || cmd.action === 'default') {
    userProvider.set(user.id, null);
    return { reply: PROVIDER_DEFAULT[lang] || PROVIDER_DEFAULT.en, changed: true };
  }
  const provider = cmd.provider;
  if (!isConfigured(provider, settings)) {
    return { reply: (PROVIDER_UNKNOWN[lang] || PROVIDER_UNKNOWN.en).replace('{provider}', provider), changed: false };
  }
  userProvider.set(user.id, provider);
  return { reply: (PROVIDER_SET[lang] || PROVIDER_SET.en).replace('{provider}', provider), changed: true };
}

module.exports = { matchProviderCommand, applyProviderCommand, splitInline, isConfigured };
