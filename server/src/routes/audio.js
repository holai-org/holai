const fs = require('fs');
const path = require('path');
const express = require('express');
const config = require('../config');
const { authenticate } = require('../middleware/auth');

/**: fetches a generated TTS response by id. */
module.exports = function audioRoutes() {
  const router = express.Router();
  router.use(authenticate);

  router.get('/audio/:id', (req, res) => {
    const id = String(req.params.id);
    if (!/^[\w-]+$/.test(id)) return res.status(400).json({ error: 'invalid audio id' });
    const file = path.join(config.audioDir, `${id}.wav`);
    if (!fs.existsSync(file)) return res.status(404).json({ error: 'audio not found' });
    res.type('audio/wav').sendFile(file);
  });

  return router;
};
