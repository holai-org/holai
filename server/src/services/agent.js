const { HttpError } = require('../core/HttpError');
const { EXTERNAL_PROVIDERS } = require('../core/consent');
const i18n = require('../core/i18n');
const userProvider = require('../core/userProvider');

/**
 * AI Agent layer (pipeline step 3): matches the transcript against the
 * tools available to the current user and returns { tool, args } or a reply.
 *
 * Providers:
 *   - mock      : keyword matcher, no external service (default, works offline)
 *   - openai    : OpenAI Chat Completions with function calling
 *   - openrouter: OpenRouter (OpenAI-compatible protocol, vendor/model ids)
 *   - ollama    : Ollama's OpenAI-compatible endpoint
 *   - llamacpp  : Llama.cpp server's OpenAI-compatible endpoint
 *   - anthropic : Anthropic Messages API with tool use
 */

const BASE_URLS = {
  openai: 'https://api.openai.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  ollama: 'http://localhost:11434/v1',
  llamacpp: 'http://localhost:8081/v1',
  anthropic: 'https://api.anthropic.com/v1',
};

const DEFAULT_MODELS = {
  openai: 'gpt-4o-mini',
  openrouter: 'openai/gpt-4o-mini',
  anthropic: 'claude-3-5-haiku-latest',
  ollama: 'llama3',
  llamacpp: 'local',
};

const STOPWORDS = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'please', 'what', 'which']);

/**
 * Second-chance prompt (answerDirect): a tool already ran and found
 * NOTHING — the provider answers general knowledge from its own weights
 * and must stay honest about everything else.
 */
const ANSWER_SYSTEM = (context) => `You are the assistant of a local smart home. A tool was already consulted for the user's request and found NOTHING${context ? ` — the tool answered: "${context}"` : ''}. If the question is general knowledge (famous people, history, science, geography), answer it briefly in the user's language from your own knowledge. If it needs real-time or home-specific data you do not have, say honestly in the user's language that you do not know. NEVER invent weather, device readings or other live data.`;

// the pipeline language is authoritative — models (especially small free
// ones) otherwise drift to English on garbled voice transcripts
const LANGUAGE_NAMES = {
  en: 'English', de: 'German', es: 'Spanish', pl: 'Polish', ru: 'Russian', fr: 'French', nl: 'Dutch',
};

function languageDirective(lang) {
  const name = LANGUAGE_NAMES[lang];
  return name ? ` ALWAYS reply in ${name} (${lang}), no matter which language the question is written in.` : '';
}

/**
 * One provider's config from the settings shape. Several providers can be
 * kept at once (providers.{type}: model, baseUrl, apiKey …) with ONE of them
 * the default that answers requests. Legacy stores keep the active
 * provider's fields flat on the top level — they fill in when the per-type
 * entry is missing.
 */
function providerEntry(settings, type) {
  const s = settings || {};
  const entry = { ...((s.providers || {})[type] || {}) };
  if (type === (s.type || 'mock')) {
    for (const k of ['model', 'baseUrl', 'apiKey', 'apiKeyEnv', 'temperature']) {
      if (entry[k] === undefined && s[k] !== undefined) entry[k] = s[k];
    }
  }
  return { type, ...entry };
}

const DECIDE_SYSTEM = (tools) => `You are the assistant of a local smart home. Choose exactly ONE tool (state its exact name as the function call) that fits the user's request, or answer briefly in the user's language ONLY for general questions. You have NO access to real rooms or sensor readings — for anything about devices, rooms, temperature, humidity, energy, power, media or time ALWAYS call the matching tool. NEVER invent a numeric reading, device state or room name. For the current time or date NEVER answer from memory — ALWAYS call "orbit" ('now' for the time, 'date' for the date); the date you know is wrong. Weather or temperature outside (any place, "какая погода", "what's the weather") is "orbit" action 'weather' — never 'now' or 'date'. The orbit 'birthdays' action is ONLY for people of this household (managed with birthday_add/birthday_import) — a famous person's birthday is a general question: answer it briefly in the user's language from your own knowledge, do NOT call any tool. Routing: devices, rooms and their sensors (temperature, humidity, energy) belong to the "tuya" tool; sensor readings pushed by ESPHome devices (flashed ESP32 boards — temperature, humidity, pressure, battery) belong to the "esphome" tool with action 'readings'; a temperature/humidity question that names a room or a device is ALWAYS a device sensor reading (tuya or esphome), never weather; time and date to "orbit"; music to "media_library"; documents to "google_docs" or "obsidian"; flashing or configuring ESPHome devices also goes to "esphome"; backups to "backup"; cameras to "cameras"; web app actions to "composio"; the assistant's own model to "ollama".

The earlier dialogue rides along as the previous messages, INCLUDING your own previous answers (spoken tool results count) — when the user asks to repeat, quote or continue ("repeat the last message"), use those previous messages; you DO have them.

Tools:
${tools.map((t) => `- ${t.name}: ${String(t.description || '').slice(0, 150).replace(/\s+/g, ' ')}`).join('\n')}

Copy the device, room or media names the user mentions into the arguments (very often the "device" argument) and ALWAYS provide the arguments the tool needs (most tools expect an "action" and a "device").`;

class Agent {
  constructor({ settingsStore, envStore, pluginManager, consent }) {
    this.settings = settingsStore;
    this.env = envStore;
    this.pluginManager = pluginManager;
    // AI permission gate (docs/architecture.md "AI permissions & consent"):
    // external providers may answer only with the user's consent —
    // allow / ask each time / deny, per user + provider
    this.consent = consent || null;
    // voice-first context: voice clients do not send chat history, so the
    // canonical route keeps a short server-side rolling memory per user
    // ("repeat the last message" must work without any client change)
    this.memory = new Map(); // userId -> [{ mine, text, at }]
  }

  static MEMORY_KEEP = 12;
  static MEMORY_TTL = 6 * 3600 * 1000;

  rememberExchange(userId, mine, text) {
    const id = String(userId || '');
    if (!id || !text) return;
    const now = Date.now();
    const rows = (this.memory.get(id) || []).filter((r) => now - r.at < Agent.MEMORY_TTL);
    rows.push({ mine: !!mine, text: String(text).slice(0, 2000), at: now });
    this.memory.set(id, rows.slice(-Agent.MEMORY_KEEP));
  }

  memoryFor(userId) {
    const rows = this.memory.get(String(userId || '')) || [];
    const now = Date.now();
    return rows.filter((r) => now - r.at < Agent.MEMORY_TTL).map(({ mine, text }) => ({ mine, text }));
  }

  providerConfig(cfg = {}) {
    const apiKey = (cfg.apiKeyEnv && (this.env.data[cfg.apiKeyEnv] || process.env[cfg.apiKeyEnv])) || cfg.apiKey || '';
    return {
      type: cfg.type || 'mock',
      model: cfg.model || DEFAULT_MODELS[cfg.type] || '',
      baseUrl: (cfg.baseUrl || BASE_URLS[cfg.type] || '').replace(/\/$/, ''),
      temperature: typeof cfg.temperature === 'number' ? cfg.temperature : 0.2,
      apiKey,
    };
  }

  /** Display names for the consent question ("…external service OpenRouter?"). */
  static PROVIDER_NAMES = {
    openrouter: 'OpenRouter', openai: 'OpenAI', anthropic: 'Anthropic',
    ollama: 'Ollama', llamacpp: 'llama.cpp', mock: 'mock',
  };

  /**
   * The consent gate for ONE provider attempt (docs/architecture.md "AI
   * permissions & consent"): external services (EXTERNAL_PROVIDERS) may be
   * reached only with the user's permission — allow / ask each time / deny,
   * per user + provider. A denial throws, so the normal fallback chain
   * (next provider → local LLM → phrase guard) takes over exactly like a
   * network failure. Local providers never pass through here.
   */
  async gateProvider(user, type) {
    if (!EXTERNAL_PROVIDERS.includes(type)) return; // local — nothing leaves the home
    if (!this.consent) return; // core wired without the gate (tests, legacy)
    await this.consent.confirm({
      user,
      kind: 'provider',
      key: type,
      name: Agent.PROVIDER_NAMES[type] || type,
    });
  }

  async decide(transcript, user, meta = {}) {
    const tools = this.pluginManager.toolsForUser(user);
    const settings = this.settings.get('aiProvider') || {};
    // the dynamic per-user override (the spoken "for response use
    // openrouter" command) wins over the DEFAULT provider; an INLINE
    // one-shot mention ("question … for the answer use openrouter") wins
    // over BOTH and applies to this request only
    const activeType = meta.providerOverride || userProvider.get(user?.id) || settings.type || 'mock';
    const primary = this.providerConfig(providerEntry(settings, activeType));
    // the client's own chat history wins; without it (voice) the rolling
    // server memory steps in so follow-up questions keep their context
    if (!Array.isArray(meta.history) || !meta.history.length) {
      meta = { ...meta, history: this.memoryFor(user?.id) };
    }
    let decision = null;
    let primaryErr = null;
    try {
      await this.gateProvider(user, primary.type);
      decision = await this.decideWith(primary, transcript, tools, meta);
    } catch (err) {
      const fallback = settings.fallback;
      if (fallback && fallback.type) {
        // a silent takeover is exactly how "the dashboard says openrouter
        // but ollama answers" happens — say it out loud in the logs
        console.warn(`[agent] primary "${primary.type}" failed → fallback "${fallback.type}": ${err.message}`);
        try {
          await this.gateProvider(user, fallback.type);
          decision = await this.decideWith(this.providerConfig(providerEntry(settings, fallback.type)), transcript, tools, meta);
        } catch {
          primaryErr = err; // report the primary error (below, after the plugin fallback)
        }
      } else {
        primaryErr = err;
      }
    }
    // deterministic guard: naming an ESPHome device in the question routes
    // straight to its readings — tiny models scatter these questions across
    // tuya / orbit / no answer at all, although the device pushes exactly
    // these sensor values to the esphome tool
    const espDev = esphomeDeviceNamed(transcript, this.pluginManager);
    if (espDev) {
      return { tool: 'esphome', args: { action: 'readings', device: espDev }, rationale: `device-name guard → esphome (${espDev})` };
    }
    // No tool? The internal LLM (ollama plugin) tries to answer before we
    // report failure — covers "mock matched nothing", "provider down" AND
    // the provider being unable to answer with tool schemas attached (tiny
    // models return an empty message for general knowledge; the fallback's
    // short facts-grounded prompt lets them answer — "birthday Pushkin").
    // A REAL provider's own successful replies are never replaced.
    const needsFallback = !decision?.tool
      && (primaryErr
        || (decision && (String(decision.rationale || '').startsWith('mock') || decision.empty)));
    if (needsFallback && decision && decision.empty) {
      console.warn(`[agent] primary "${decision.rationale}" returned no answer → plugin fallback`);
    }
    if (needsFallback && typeof this.pluginManager.chatFallback === 'function') {
      try {
        const chat = await this.pluginManager.chatFallback(transcript, { ...meta, userId: user?.id || null, username: user?.username || null });
        if (chat && chat.reply) {
          return { tool: null, reply: chat.reply, rationale: chat.model ? `ollama/${chat.model}` : 'plugin fallback' };
        }
      } catch (err) {
        console.warn(`[agent] chat fallback failed: ${err.message}`);
      }
    }
    if (primaryErr) throw primaryErr;
    // safety net: tiny local models answer a time/date question from memory
    // (an invented date) or pick the wrong orbit action — route the obvious
    // phrasings deterministically; for weather they also drop the place
    // (it stays in the transcript) — recover it from the question
    const ask = timeDateAsk(transcript) || weatherAsk(transcript);
    if (ask === 'weather' && !decision.args?.place) {
      const place = placeFromTranscript(transcript);
      if (place) decision = { ...decision, args: { ...decision.args, place } };
    }
    if (decision.tool !== 'orbit') {
      if (ask) return { tool: 'orbit', args: { action: ask, ...(decision.args?.place ? { place: decision.args.place } : {}) }, rationale: `phrase guard → ${ask}` };
    } else if (ask) {
      decision = { ...decision, args: { ...decision.args, action: ask } };
    }
    return decision;
  }

  async decideWith(cfg, transcript, tools, meta = {}) {
    if (cfg.type === 'mock') return this.mockDecide(transcript, tools);
    if (cfg.type === 'anthropic') return this.anthropicDecide(cfg, transcript, tools, meta);
    if (cfg.type === 'ollama' && !cfg.baseUrl) cfg = { ...cfg, baseUrl: await this.ollamaAutoUrl() };
    if (cfg.type === 'ollama') return this.ollamaDecide(cfg, transcript, tools, meta);
    return this.openAiDecide(cfg, transcript, tools, meta); // openai | openrouter | llamacpp
  }

  /**
   * Second chance after a tool found nothing ("birthday Pushkin" is not in
   * the household list): a direct answer from the configured provider with
   * NO tools attached — general knowledge must still be answered. Returns
   * null for the mock matcher or on failure, so the tool's own "not found"
   * phrase stays as the honest last word.
   */
  async answerDirect(transcript, meta = {}, context = '') {
    const settings = this.settings.get('aiProvider') || {};
    // the per-user dynamic override / the inline one-shot apply here too
    const activeType = meta.providerOverride || userProvider.get(meta.userId) || settings.type || 'mock';
    const cfg = this.providerConfig(providerEntry(settings, activeType));
    if (!cfg.type || cfg.type === 'mock') return null;
    const meta2 = { ...meta, system: ANSWER_SYSTEM(context) };
    let decision;
    try {
      await this.gateProvider({ id: meta.userId }, cfg.type);
      decision = await this.decideWith(cfg, transcript, [], meta2);
    } catch (err) {
      // the primary may be down/rate-limited — the fallback's own entry gets
      // the same direct shot before the tool's "not found" phrase wins
      const fb = settings.fallback;
      if (!fb || !fb.type || fb.type === cfg.type) throw err;
      console.warn(`[agent] direct answer: primary "${cfg.type}" failed → fallback "${fb.type}": ${err.message}`);
      await this.gateProvider({ id: meta.userId }, fb.type);
      decision = await this.decideWith(this.providerConfig(providerEntry(settings, fb.type)), transcript, [], meta2);
    }
    return decision?.reply ? String(decision.reply) : null;
  }

  /**
   * Ollama's NATIVE /api/chat for the decide step: unlike the OpenAI-compatible
   * endpoint it takes `options`, so num_ctx can be raised above the 4096
   * default — with ~10 tool schemas the default truncates qwen3 mid-schema and
   * it answers with an empty message.
   */
  async ollamaDecide(cfg, transcript, tools, meta = {}) {
    if (!cfg.baseUrl || !cfg.model) {
      throw new HttpError(500, 'provider "ollama" requires baseUrl and model (or a reachable sidecar)');
    }
    const base = `${cfg.baseUrl}`.replace(/\/v1\/?$/, '');
    const body = JSON.stringify({
      model: cfg.model,
      stream: false,
      // qwen3-style models reason by default — for a one-shot tool decision
      // that is minutes of CPU tokens; dismiss it
      think: false,
      options: { temperature: cfg.temperature, num_ctx: 8192 },
      messages: [
        { role: 'system', content: (meta.system || DECIDE_SYSTEM(tools)) + languageDirective(meta.language) },
        ...historyMessages(meta),
        { role: 'user', content: transcript },
      ],
      tools: tools.map((m) => ({
        type: 'function',
        function: { name: m.name, description: m.description, parameters: m.parameters },
      })),
    });
    // same empty-message retry as the OpenAI-compatible path
    for (let attempt = 1; ; attempt++) {
      const res = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        signal: AbortSignal.timeout(60000),
      });
      if (!res.ok) {
        const detail = (await res.text().catch(() => '')).slice(0, 200);
        throw new HttpError(502, `LLM provider "ollama" error ${res.status}: ${detail}`);
      }
      const data = await res.json();
      const message = data.message || {};
      const call = message.tool_calls?.[0]?.function;
      if (call) {
        // Ollama's native /api/chat returns `arguments` as an object (the
        // OpenAI-compatible path as a JSON string) — accept both
        const args = typeof call.arguments === 'string' ? safeJson(call.arguments) : (call.arguments || {});
        return { tool: call.name, args, rationale: `ollama/${cfg.model}${attempt > 1 ? ` (retry ${attempt})` : ''}` };
      }
      const reply = String(message.content || '').trim();
      if (reply) {
        const textCall = parseTextToolCall(reply);
        if (textCall) return { tool: textCall.name, args: textCall.args, rationale: `ollama/${cfg.model} (text tool call)` };
        return { tool: null, reply, rationale: `ollama/${cfg.model}` };
      }
      if (attempt >= 2) {
        return { tool: null, reply: i18n.t(i18n.detectLanguage(transcript), 'DID_NOT_UNDERSTAND'), rationale: `ollama/${cfg.model}`, empty: true };
      }
    }
  }

  /**
   * The ollama sidecar lives in its own compose service (reachable from the
   * core container as ollama-local:11434) or on the host for bare-metal
   * installs — a bare hostname default keeps dying with ECONNREFUSED. Find
   * the reachable one once per process; OLLAMA_URL (env variable or store)
   * always wins when set.
   */
  async ollamaAutoUrl() {
    if (this._ollamaAuto) return this._ollamaAuto;
    const envUrl = this.env?.data?.OLLAMA_URL || process.env.OLLAMA_URL || '';
    const candidates = [
      envUrl.replace(/\/$/, ''),
      'http://ollama-local:11434', // plugin sidecar merged into the compose project
      'http://host.docker.internal:11434', // published on the host loopback
      'http://localhost:11434', // bare-metal ollama
    ].filter(Boolean);
    for (const c of candidates) {
      try {
        const r = await fetch(`${c}/v1/models`, { signal: AbortSignal.timeout(1200) });
        if (r.ok) {
          this._ollamaAuto = c;
          return this._ollamaAuto;
        }
      } catch { /* try the next candidate */ }
    }
    return 'http://localhost:11434'; // nothing reachable — keep the honest 5xx
  }

  async openAiDecide(cfg, transcript, tools, meta = {}) {
    if (!cfg.baseUrl || !cfg.model) {
      throw new HttpError(500, `provider "${cfg.type}" requires baseUrl and model in settings`);
    }
    const headers = { 'content-type': 'application/json' };
    if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;
    const body = JSON.stringify({
      model: cfg.model,
      temperature: cfg.temperature,
      messages: [
        {
          role: 'system',
          content: (meta.system || DECIDE_SYSTEM(tools)) + languageDirective(meta.language),
        },
        ...historyMessages(meta),
        { role: 'user', content: transcript },
      ],
      tools: tools.map((m) => ({
        type: 'function',
        function: { name: m.name, description: m.description, parameters: m.parameters },
      })),
    });
    // small local models sometimes answer with an EMPTY message when long
    // tool schemas are attached — one silent retry is much cheaper than a
    // "did not understand" to the user
    for (let attempt = 1; ; attempt++) {
      const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body,
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) {
        const detail = (await res.text().catch(() => '')).slice(0, 200);
        throw new HttpError(502, `LLM provider "${cfg.type}" error ${res.status}: ${detail}`);
      }
      const data = await res.json();
      const message = data.choices?.[0]?.message;
      const call = message?.tool_calls?.[0]?.function;
      if (call) return { tool: call.name, args: safeJson(call.arguments), rationale: `${cfg.type}/${cfg.model}` };
      const reply = message?.content?.trim();
      if (reply) {
        const textCall = parseTextToolCall(reply);
        if (textCall) return { tool: textCall.name, args: textCall.args, rationale: `${cfg.type}/${cfg.model} (text tool call)` };
        return { tool: null, reply, rationale: `${cfg.type}/${cfg.model}` };
      }
      if (attempt >= 2) {
        return { tool: null, reply: i18n.t(i18n.detectLanguage(transcript), 'DID_NOT_UNDERSTAND'), rationale: `${cfg.type}/${cfg.model}`, empty: true };
      }
    }
  }

  async anthropicDecide(cfg, transcript, tools, meta = {}) {
    if (!cfg.apiKey || !cfg.model) {
      throw new HttpError(500, 'provider "anthropic" requires an API key (apiKeyEnv) and a model');
    }
    const res = await fetch(`${cfg.baseUrl || BASE_URLS.anthropic}/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': cfg.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: cfg.model,
        max_tokens: 1024,
        temperature: cfg.temperature,
        system: (meta.system || DECIDE_SYSTEM(tools)) + languageDirective(meta.language),
        messages: [...historyMessages(meta), { role: 'user', content: transcript }],
        tools: tools.map((m) => ({ name: m.name, description: m.description, input_schema: m.parameters })),
      }),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new HttpError(502, `LLM provider "anthropic" error ${res.status}`);
    const data = await res.json();
    const call = (data.content || []).find((b) => b.type === 'tool_use');
    if (call) return { tool: call.name, args: call.input || {}, rationale: `anthropic/${cfg.model}` };
    const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join(' ').trim() || i18n.t(i18n.detectLanguage(transcript), 'DID_NOT_UNDERSTAND');
    const textCall = parseTextToolCall(text);
    if (textCall) return { tool: textCall.name, args: textCall.args, rationale: `anthropic/${cfg.model} (text tool call)` };
    return { tool: null, reply: text, rationale: `anthropic/${cfg.model}` };
  }

  /** Offline fallback: keyword scoring against name + description, enum/example arg extraction. */
  mockDecide(transcript, tools) {
    const text = transcript.toLowerCase();
    let best = null;
    for (const manifest of tools) {
      const words = `${manifest.name} ${manifest.description}`
        .toLowerCase()
        .match(/[a-z_]{3,}/g)
        .filter((w) => !STOPWORDS.has(w));
      let score = 0;
      for (const w of words) {
        const root = w.replace(/ing$/, ''); // lighting -> light
        if (text.includes(root) || text.includes(`${root}s`)) score += 1;
      }
      if (score > 0 && (!best || score > best.score)) best = { manifest, score };
    }
    if (!best) {
      const lang = i18n.detectLanguage(transcript);
      return { tool: null, reply: i18n.t(lang, 'NO_TOOL'), rationale: `mock keyword matcher (${lang})` };
    }
    return {
      tool: best.manifest.name,
      args: extractArgs(text, best.manifest),
      rationale: `mock keyword matcher (score ${best.score})`,
    };
  }
}

function safeJson(value) {
  try { return JSON.parse(value); } catch { return {}; }
}

/**
 * Obvious "what time / what date is it" phrasings, across the UI languages —
 * returns 'now' (time), 'date' or null. Deliberately narrow: only
 * question-shaped asks, so general talk ("time zones in europe") passes through.
 */
const TIME_RE = /what(’|')?s the time|what time|tell me the time|current time|который час|сколько.{0,12}времени|какое время|quelle heure|qué hora|hoe laat|wie sp(ä|ae)t|kt(o|ó)ra.{0,12}godzin/i;
// "какой день" must NOT fire on "когда день рождения Пушкина" — a birthday
// (or any named day) question is NOT today's date
const DATE_RE = /what(’|')?s the date|what is the date|what date|what day\b|какое.{0,12}(число|дата)|какая.{0,12}дата|какой.{0,12}день(?!\s+рожден)|какой сегодня день|quelle est la date|quelle date|quel jour|welches datum|welch\w* tag|welke (dag|datum)|qué (d(i|í)a|fecha)|jaka.{0,20}dat|jaki.{0,20}dzie(ń|n)(?!\s+urodzin)/i;

function timeDateAsk(text) {
  if (DATE_RE.test(text)) return 'date';
  if (TIME_RE.test(text)) return 'now';
  return null;
}

/**
 * Same guard for weather phrasings — small models route "какая погода сейчас
 * в Нью-Йорке?" to the time action ('now') because of "сейчас". Deliberately
 * narrow: weather/meteo words only, never bare "temperature" (that is a home
 * sensor question, tuya's domain). Runs AFTER timeDateAsk so "qué hora" etc.
 * always wins over any coincidental word overlap.
 */
const WEATHER_RE = /weather|forecast|погод|wetter|pogod|m[ée]t[ée]o|quel temps|temps (qu'il|fera)|qué tiempo|c[oó]mo est[áa] el tiempo|el tiempo (en|hace)|het weer|weer (in|vandaag|morgen)/i;

function weatherAsk(text) {
  return WEATHER_RE.test(text) ? 'weather' : null;
}

/**
 * Place extraction for the weather guard: the capitalized run after the
 * question's place preposition (в/во, in, im, en, à, au, w, for …) —
 * "Какая погода сейчас в Нью-Йорке?" → "Нью-Йорке". The LAST match wins;
 * articles/possessives ("in the morning") are rejected. Returns null when
 * no place phrase is present (home weather is a valid answer then).
 */
const PLACE_RE = /(?:^|[\s(])(?:в|во|in|im|en|à|au|w|for|pour|für|dla|voor)\s+([A-ZА-ЯЁ][\p{L}\p{N}'’\-]*(?:\s+[A-ZА-ЯЁ][\p{L}\p{N}'’\-]*)*)/gu;
const PLACE_STOP = new Set(['the', 'a', 'an', 'la', 'le', 'les', 'der', 'die', 'das', 'his', 'her', 'my', 'our']);

function placeFromTranscript(text) {
  const matches = [...String(text || '').matchAll(PLACE_RE)];
  if (!matches.length) return null;
  const place = matches[matches.length - 1][1].replace(/[?!.…,:;]+$/, '').trim();
  if (!place || PLACE_STOP.has(place.toLowerCase())) return null;
  return place;
}

/**
 * Small/local models sometimes emit the tool call as PLAIN TEXT in the
 * message content (a JSON object with name/arguments, optionally wrapped
 * in a special tool-call tag or a code fence) instead of the structured
 * tool_calls field — recover it so the pipeline still runs the tool
 * instead of speaking the raw JSON to the user.
 */
function parseTextToolCall(text) {
  // qwen-style tool_call tags; built from parts so no special token
  // appears verbatim in this source file
  const TAG = 'tool_call';
  const s = String(text || '')
    .split(`<${TAG}>`).join('\n')
    .split(`</${TAG}>`).join('\n')
    .replace(/```(?:json)?/g, ' ');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let obj;
  try { obj = JSON.parse(s.slice(start, end + 1)); } catch { return null; }
  if (typeof obj !== 'object' || obj === null) return null;
  // accepted shapes: bare {name, arguments}, a {function_call|function: {…}}
  // wrapper and an echoed {tool_calls: [{function: {…}}]} array form
  const candidates = [obj, obj.function_call, obj.function, obj.tool_calls?.[0]?.function];
  for (const fc of candidates) {
    if (typeof fc !== 'object' || fc === null) continue;
    const name = typeof fc.name === 'string' ? fc.name.trim() : (typeof fc.tool === 'string' ? fc.tool.trim() : '');
    if (!name) continue;
    let args = fc.arguments ?? fc.parameters ?? fc.args ?? {};
    if (typeof args === 'string') args = safeJson(args);
    if (typeof args !== 'object' || args === null) args = {};
    return { name, args };
  }
  return null;
}

/**
 * Client-provided conversation context (`meta.history`, `[{mine, text}, …]`)
 * mapped onto provider chat messages — last ~20 turns, each capped. The
 * Anthropic API rejects consecutive same-role turns, so they are merged.
 */
function historyMessages(meta = {}) {
  const raw = Array.isArray(meta.history) ? meta.history.slice(-20) : [];
  const out = [];
  for (const turn of raw) {
    const text = typeof turn?.text === 'string' ? turn.text.trim().slice(0, 2000) : '';
    if (!text) continue;
    const role = turn.mine ? 'user' : 'assistant';
    const prev = out[out.length - 1];
    if (prev && prev.role === role) prev.content = `${prev.content}\n${text}`;
    else out.push({ role, content: text });
  }
  return out;
}

/** Language-tolerant core of a name/alias/question fragment: keeps letters
 *  and digits of every script (RU/DE/ES…), drops spaces, punctuation, case. */
function devCoreOf(s) {
  return String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** The esphome device the user meant, if any — the deterministic routing
 *  guard reads the live telemetry device list. Matches the device name, its
 *  panel-set aliases, their stems (RU case endings: "в котельной" vs alias
 *  "котельная"), and a leading-segments run of the name next to a sensor
 *  word ("temperature in the boiler room" ⊂ "boiler-room-temprature"). */
const ESPHOME_SENSOR_RE = /temperature|temp\b|humidity|hum\b|pressure|battery|temperatur|feucht|druck|batterie|humedad|presión|batería|température|humidité|pression|pile|temperatuur|vochtig|batterij|температур|влажност|давлени|батар|аккумулятор|temperatur[ay]|wilgotn|ciśnien|bateri/i;

// control intents belong to the switching tools (tuya, relay light) — the
// readings guard must never hijack "switch the boiler room light off"
const ESPHOME_CONTROL_RE = /^(switch\b|turn\b|toggle\b|press\b|dim\b|lock\b|unlock\b|open\b|close\b|set\b|schalt|mach\b|stell\b|éteins|allume|ouvre|ferme|zet\b|doe\b|schakel|włącz|wyłącz|przełącz|otwórz|zamknij|ustaw|wciś|включ|выключ|переключ|откро|закро|подним|опуст|сделай)/i;

function esphomeDeviceNamed(transcript, pluginManager) {
  try {
    if (!pluginManager || pluginManager.enabled?.esphome === false) return null;
    if (ESPHOME_CONTROL_RE.test(String(transcript || '').trim())) return null;
    const inst = pluginManager.instances?.esphome?.instance;
    if (!inst || typeof inst.teleRead !== 'function') return null;
    const devices = inst.teleRead().devices || {};
    if (!Object.keys(devices).length) return null;
    const said = devCoreOf(transcript);
    if (!said) return null;
    const raw = String(transcript || '');
    for (const [n, d] of Object.entries(devices)) {
      // the name and every alias: containment or stem match
      for (const cand of [n, ...((d && d.aliases) || [])]) {
        const core = devCoreOf(cand);
        if (!core) continue;
        if (core.length >= 4 && said.includes(core)) return n;
        if (core.length >= 6 && said.includes(core.slice(0, -2))) return n;
      }
      // leading segments of the name + a sensor word ("temperature in the boiler room")
      const segs = n.split(/[-_\s]+/).filter(Boolean);
      if (segs.length >= 2 && ESPHOME_SENSOR_RE.test(raw)) {
        for (let take = segs.length - 1; take >= 2; take--) {
          const prefix = devCoreOf(segs.slice(0, take).join(' '));
          if (prefix.length >= 5 && said.includes(prefix)) return n;
        }
      }
    }
  } catch { /* the guard never breaks the decide flow */ }
  return null;
}

function extractArgs(text, manifest) {
  const args = {};
  for (const [key, schema] of Object.entries(manifest.parameters?.properties || {})) {
    if (Array.isArray(schema.enum)) {
      const hit = schema.enum.find((v) => text.includes(String(v).toLowerCase()));
      if (hit !== undefined) args[key] = hit;
    } else if (schema.type === 'number' || schema.type === 'integer') {
      const num = text.match(/-?\d+(\.\d+)?/);
      if (num) args[key] = Number(num[0]);
    } else if (schema.type === 'string' && Array.isArray(schema.examples)) {
      const hit = schema.examples.find((v) => text.includes(String(v).toLowerCase()));
      if (hit !== undefined) args[key] = hit;
    }
  }
  return args;
}

module.exports = { Agent, parseTextToolCall, timeDateAsk, weatherAsk, placeFromTranscript, providerEntry, esphomeDeviceNamed };
