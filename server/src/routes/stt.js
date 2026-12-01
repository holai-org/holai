const express = require('express');
const multer = require('multer');
const { authenticate } = require('../middleware/auth');
const { wrap } = require('../core/util');
const stt = require('../services/stt');

/**
 * POST /stt — bare transcription for the local bridge thin clients
 * (the speaker's spoken consent answers): wav in, `{ text, language }`
 * out. No agent, no tools — the pipeline's STT step as a plain service.
 */
module.exports = function sttRoutes() {
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });
  const router = express.Router();
  router.use(authenticate);

  router.post('/', upload.single('audio'), wrap(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'audio file is required in the "audio" field (wav, 16kHz PCM)' });
    try {
      const { text, language } = await stt.transcribe(req.file.buffer, {
        languageHint: req.body?.language ? String(req.body.language) : null,
      });
      res.json({ text, language });
    } catch (err) {
      res.status(502).json({ error: `STT unavailable: ${err.message}` });
    }
  }));

  return router;
};
