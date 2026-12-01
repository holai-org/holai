const express = require('express');
const multer = require('multer');
const { authenticate } = require('../middleware/auth');
const { wrap } = require('../core/util');
const { DictationStore } = require('../services/dictation');

/**
 * Long dictation — chunked voice upload delivered as DATA (never a command).
 *
 * POST /dictation   multipart: audio (wav chunk), id (session id,
 *                   client-generated), target (message|docs|obsidian,
 *                   honored on the FIRST chunk), doc (document/note name,
 *                   first chunk), final ("1" on the last chunk).
 *                   JSON body alternative for the hub tunnel:
 *                   { id, audioBase64, target, doc, final }.
 * GET  /dictation/:id  session status + transcript so far.
 */
module.exports = function dictationRoutes({ pluginManager, settingsStore, audit, publish }) {
  const store = new DictationStore({ pluginManager, settingsStore, audit, publish });
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });
  const router = express.Router();
  router.use(authenticate);

  router.post('/', upload.single('audio'), wrap(async (req, res) => {
    let wav = req.file?.buffer || null;
    if (wav && !wav.length) wav = null; // an empty file part counts as no audio
    let body = req.body || {};
    // hub tunnel path: JSON with base64 audio (multipart frames stay on LAN)
    if (!wav && req.get('content-type')?.includes('application/json')) {
      const raw = Buffer.from(String(req.body?.audioBase64 || ''), 'base64');
      wav = raw.length ? raw : null;
      body = req.body;
    }
    if (!wav && !(body.final === '1' || body.final === 'true' || body.final === true)) {
      return res.status(400).json({ error: 'audio chunk is required in the "audio" field (wav, 16kHz PCM)' });
    }
    if (!body.id) return res.status(400).json({ error: 'session id is required' });
    const out = await store.chunk({
      id: body.id,
      wav,
      target: body.target,
      doc: body.doc,
      final: body.final === '1' || body.final === 'true' || body.final === true,
      user: req.user,
    });
    res.json(out);
  }));

  router.get('/:id', wrap(async (req, res) => {
    const status = store.status(req.params.id);
    if (!status) return res.status(404).json({ error: 'dictation session not found' });
    res.json(status);
  }));

  return router;
};
