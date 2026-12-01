const express = require('express');
const { authenticate } = require('../middleware/auth');
const { wrap } = require('../core/util');
const tts = require('../services/tts');
const { voiceForLanguage } = require('../services/speech');
const i18n = require('../core/i18n');

/**
 * POST /tts — synthesize arbitrary client-side text through the piper
 * pipeline (returns audio/wav bytes). The Flutter client's long-press on a
 * chat message replays the message text this way; the voice is picked the
 * same way as for saved replies (per-language map via /settings/speech).
 */
module.exports = function ttsRoutes({ settingsStore }) {
  const router = express.Router();
  router.use(authenticate);

  router.post('/', wrap(async (req, res) => {
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: 'text is required' });
    const explicit = req.body?.language ? String(req.body.language).toLowerCase() : null;
    const language = i18n.detectLanguage(text, explicit);
    const voice = req.body?.voice || voiceForLanguage(settingsStore, language);
    const wav = await tts.synthesize(text, voice); // spoken() strips markdown
    res.set('content-type', 'audio/wav');
    res.send(wav);
  }));

  return router;
};
