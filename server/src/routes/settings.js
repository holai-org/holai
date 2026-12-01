const express = require('express');
const { authenticate, requireScope } = require('../middleware/auth');
const { getHome, setHome } = require('../core/home');
const { wrap } = require('../core/util');
const { speechSettings } = require('../services/speech');

const MASK = '••••••';

/**: AI provider settings + env variables (secrets are write-only). */
module.exports = function settingsRoutes({ settingsStore, envStore }) {
  const router = express.Router();
  router.use(authenticate);

  // Home identity (name + color) — readable by every signed-in user (the
  // client paints its background with it), editable by admins only.
  router.get('/home', (req, res) => res.json(getHome()));

  router.put(
    '/home',
    requireScope('settings:home'),
    wrap(async (req, res) => {
      const body = req.body || {};
      res.json(setHome({ name: body.name, color: body.color }));
    })
  );

  router.get(
    '/speech',
    requireScope('settings:speech'),
    (req, res) => res.json(speechSettings(settingsStore))
  );

  // Multi-language speech config: "auto" (default) or a fixed STT language,
  // plus the language → piper voice map used for spoken answers.
  router.put(
    '/speech',
    requireScope('settings:speech'),
    wrap(async (req, res) => {
      const body = req.body || {};
      const current = speechSettings(settingsStore);
      const next = {
        sttLanguage:
          typeof body.sttLanguage === 'string' && body.sttLanguage.trim()
            ? body.sttLanguage.trim().toLowerCase()
            : current.sttLanguage,
        ttsVoices:
          body.ttsVoices && typeof body.ttsVoices === 'object' && !Array.isArray(body.ttsVoices)
            ? body.ttsVoices
            : current.ttsVoices,
      };
      settingsStore.set('speech', next);
      res.json(next);
    })
  );

  router.get('/ai-provider', requireScope('settings:ai-provider'), (req, res) => {
    res.json(maskProvider(foldLegacy(settingsStore.data.aiProvider || {})));
  });

  router.put('/ai-provider', requireScope('settings:ai-provider'), (req, res) => {
    const body = req.body || {};
    const current = foldLegacy(settingsStore.data.aiProvider || {});
    const type = body.type || current.type || 'mock';
    const saved = current.providers[type] || {};
    const entry = {
      ...saved,
      model: body.model !== undefined ? body.model : saved.model,
      baseUrl: body.baseUrl !== undefined ? body.baseUrl : saved.baseUrl,
      temperature:
        typeof body.temperature === 'number' ? body.temperature
        : typeof saved.temperature === 'number' ? saved.temperature
        : 0.2,
    };
    // keep the stored key unless a NEW one is sent (the browser echoes the mask)
    if (body.apiKey && body.apiKey !== MASK) entry.apiKey = body.apiKey;
    else if (saved.apiKey) entry.apiKey = saved.apiKey;
    else if (type === current.type && current.apiKey) entry.apiKey = current.apiKey;
    // env-variable keys stay supported (older configs); the dashboard no longer offers the field
    if (body.apiKeyEnv !== undefined) entry.apiKeyEnv = body.apiKeyEnv || undefined;
    const next = {
      type,
      providers: { ...current.providers, [type]: entry },
      fallback: body.fallback !== undefined ? body.fallback : current.fallback,
    };
    settingsStore.data.aiProvider = next;
    settingsStore.persist();
    res.json(maskProvider(next));
  });

  router.get('/env', requireScope('env:read'), (req, res) => {
    res.json(Object.fromEntries(Object.keys(envStore.data).map((k) => [k, MASK])));
  });

  router.put('/env', requireScope('env:write'), (req, res) => {
    const body = req.body || {};
    if (typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ error: 'body must be an object of key/value pairs' });
    }
    Object.assign(envStore.data, body);
    envStore.persist();
    res.json(Object.fromEntries(Object.keys(envStore.data).map((k) => [k, MASK])));
  });

  // removal is destructive (plugins may read the key on their next start) and
  // the dashboard asks the admin to type the env name as a confirmation
  router.delete('/env/:key', requireScope('env:write'), (req, res) => {
    const key = String(req.params.key || '').trim();
    if (!(key in envStore.data)) return res.status(404).json({ error: `environment variable "${key}" is not set` });
    delete envStore.data[key];
    envStore.persist();
    res.json({ ok: true });
  });

  return router;
};

/**
 * Multi-provider settings shape: `providers.{type}` holds every provider's
 * own settings (model, baseUrl, key …), `type` names the DEFAULT one that
 * answers requests. Older stores kept the active provider's fields flat —
 * fold them into a per-type entry so both the agent and the dashboard see
 * the same view (the agent's providerEntry does the same merge).
 */
function foldLegacy(provider) {
  const out = { ...provider, providers: { ...(provider.providers || {}) } };
  const t = out.type || 'mock';
  if (!out.providers[t]) {
    const entry = {};
    for (const k of ['model', 'baseUrl', 'temperature', 'apiKey', 'apiKeyEnv']) {
      if (out[k] !== undefined) entry[k] = out[k];
    }
    out.providers[t] = entry;
  }
  return out;
}

function maskProvider(provider) {
  const providers = {};
  for (const [t, cfg] of Object.entries(provider.providers || {})) {
    const { apiKey, ...rest } = cfg;
    providers[t] = {
      ...rest,
      apiKey: apiKey ? MASK : undefined, // dropped from the JSON response when unset
      hasApiKey: Boolean(apiKey || cfg.apiKeyEnv),
    };
  }
  return {
    type: provider.type || 'mock',
    fallback: provider.fallback || null,
    providers,
  };
}
