const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const config = require('../config');
const { authenticate } = require('../middleware/auth');
const { wrap } = require('../core/util');

/**
 * Chat attachments: photos / videos the client attaches to a
 * chat message. Stored under data/media/ with a metadata index (media.json);
 * uploads are audited by chat.js / here.
 */
class MediaStore {
  constructor() {
    this.dir = path.join(config.dataDir, 'media');
    fs.mkdirSync(this.dir, { recursive: true });
    this.indexFile = path.join(this.dir, 'media.json');
  }

  index() {
    try {
      return JSON.parse(fs.readFileSync(this.indexFile, 'utf8'));
    } catch {
      return [];
    }
  }

  get(id) {
    return this.index().find((m) => m.id === id) || null;
  }
}

const MIME_KIND = [
  ['image/', 'image'],
  ['video/', 'video'],
  ['audio/', 'audio'],
];

const EXT_OF = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/heic': 'heic',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
};

function saveMedia(store, user, buffer, mimetype, originalName, audit) {
  const kind = (MIME_KIND.find(([p]) => mimetype.startsWith(p))?.[1]) || 'file';
  const ext = EXT_OF[mimetype] || (originalName?.includes('.') ? originalName.split('.').pop().toLowerCase() : 'bin');
  const id = crypto.randomUUID();
  fs.writeFileSync(path.join(store.dir, `${id}.${ext}`), buffer);

  const entry = {
    id,
    file: `${id}.${ext}`,
    kind,
    mime: mimetype || 'application/octet-stream',
    size: buffer.length,
    name: originalName || null,
    by: user.username,
    at: new Date().toISOString(),
  };
  const idx = store.index();
  idx.push(entry);
  fs.writeFileSync(store.indexFile, JSON.stringify(idx, null, 1));
  if (audit) audit.append({ userId: user.id, username: user.username, role: user.role, tool: 'media.upload', args: { kind: entry.kind, mime: entry.mime, size: entry.size }, success: true });
  publish('media', { id: entry.id, kind: entry.kind, name: entry.name, mime: entry.mime, by: user.username }); // push
  return entry;
}

/** Mounted at /api/v1/media. */
module.exports = function mediaRoutes({ audit, publish }) {
  const store = new MediaStore();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

  const router = express.Router();
  router.use(authenticate);

  router.post('/', upload.single('file'), wrap(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'file is required in the "file" field' });
    const entry = saveMedia(store, req.user, req.file.buffer, req.file.mimetype, req.file.originalname, audit);
    res.json({ ok: true, ...entry, url: `/api/v1/media/${entry.id}` });
  }));

  router.get('/:id', wrap(async (req, res) => {
    const entry = store.get(req.params.id);
    if (!entry) return res.status(404).json({ error: 'media not found' });
    const file = path.join(store.dir, entry.file);
    if (!fs.existsSync(file)) return res.status(404).json({ error: 'media not found' });
    res.type(entry.mime).set('Cache-Control', 'public, max-age=31536000');
    res.send(fs.readFileSync(file));
  }));

  return router;
};

module.exports.mediaStore = { MediaStore, saveMedia, MIME_KIND };
