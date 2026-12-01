const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { HttpError } = require('../core/HttpError');
const stt = require('./stt');
const i18n = require('../core/i18n');

/**
 * Long dictation — voice recorded for MINUTES to HOURS and delivered as
 * DATA, not as a command: the transcript never reaches the agent, it goes
 * to a target (conversation feed, Google Doc, Obsidian note).
 *
 * The recording is uploaded in wav chunks (the clients record continuously
 * and send a segment every ~2 minutes); each chunk is transcribed right
 * away, so the STT load stays flat and a crashed session keeps the text of
 * everything transcribed before. Sessions live on disk under
 * data/dictation/<id>/ (meta.json + transcript.txt + seg-*.wav) and survive
 * a core restart.
 */

const MAX_SECONDS = 2 * 3600;       // hard cap per dictation session
const STT_TIMEOUT_MS = 5 * 60000;   // a 2-min chunk on a slow CPU needs more than /voice's 30 s
const EVENT_TEXT_LIMIT = 4000;      // the ws event carries the head; the full text is fetchable

class DictationStore {
  constructor({ pluginManager, audit, settingsStore, publish }) {
    this.pluginManager = pluginManager;
    this.audit = audit;
    this.settingsStore = settingsStore;
    this.publish = publish || ((type, payload) => {}); // injected — goes through the priority wrapper
    this.dir = path.join(config.dataDir, 'dictation');
    fs.mkdirSync(this.dir, { recursive: true });
  }

  /** session dir for a client-generated id (traversal-safe). */
  sessionDir(id) {
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(String(id || ''))) {
      throw new HttpError(400, 'dictation id must be 8-64 chars of [a-zA-Z0-9_-]');
    }
    return path.join(this.dir, id);
  }

  _meta(dir) {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    } catch {
      return null;
    }
  }

  _saveMeta(dir, meta) {
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 1));
  }

  _transcript(dir) {
    try {
      return fs.readFileSync(path.join(dir, 'transcript.txt'), 'utf8').trim();
    } catch {
      return '';
    }
  }

  /**
   * One chunk in, transcription out. On the final chunk the transcript is
   * delivered to the target and the confirmation is returned. `final` may
   * also be FORCED when the session crosses the duration cap.
   */
  async chunk({ id, wav, target, doc, final, user }) {
    const dir = this.sessionDir(id);
    fs.mkdirSync(dir, { recursive: true });
    const meta = this._meta(dir) || {
      id,
      target: target || 'message',
      doc: doc || null,
      language: null,
      username: user.username,
      userId: user.id,
      startedAt: new Date().toISOString(),
      segments: 0,
      seconds: 0,
      chars: 0,
      final: false,
    };
    if (meta.final) throw new HttpError(409, 'dictation already finalized');
    // the first chunk fixes target/doc — later overrides are ignored
    if (!meta.segments) {
      meta.target = target || meta.target;
      meta.doc = doc || meta.doc;
      meta.username = user.username;
      meta.userId = user.id;
    }

    let chunkSeconds = 0;
    if (wav) {
      const data = wavData(wav);
      chunkSeconds = data.length / 2 / 16000;
      meta.segments += 1;
      meta.seconds += chunkSeconds;
      fs.writeFileSync(path.join(dir, `seg-${String(meta.segments).padStart(4, '0')}.wav`), wav);
    }

    // transcribe THIS chunk now (faster-whisper per chunk keeps latency and
    // memory flat); the detected language of the first chunk pins the hint
    // for the rest so mid-recording language flips do not garble the text
    let chunkText = '';
    let language = null;
    if (wav) {
      const sttOut = await stt.transcribe(wav, {
        languageHint: meta.language,
        timeoutMs: STT_TIMEOUT_MS,
      });
      chunkText = sttOut.text;
      language = sttOut.language;
    }
    if (!meta.language && language) meta.language = language;
    if (chunkText) {
      fs.appendFileSync(path.join(dir, 'transcript.txt'), `${(meta.chars ? ' ' : '') + chunkText}`);
      meta.chars += chunkText.length + (meta.chars ? 1 : 0);
    }

    let forced = false;
    if (final || meta.seconds >= MAX_SECONDS) {
      if (!final) forced = true;
      meta.final = true;
    }
    this._saveMeta(dir, meta);

    const out = {
      id,
      seconds: Math.round(meta.seconds),
      minutes: Math.round(meta.seconds / 60),
      chars: meta.chars,
      language: meta.language || null,
      final: meta.final,
      forced: forced || undefined,
    };
    if (meta.final) {
      const delivery = await this._deliver(dir, meta, user);
      Object.assign(out, delivery); // text, reply, confirmAudioId, audioId, delivered
    }
    return out;
  }

  status(id) {
    const dir = this.sessionDir(id);
    const meta = this._meta(dir);
    if (!meta) return null;
    return {
      id,
      target: meta.target,
      doc: meta.doc,
      language: meta.language,
      username: meta.username,
      startedAt: meta.startedAt,
      seconds: Math.round(meta.seconds),
      chars: meta.chars,
      final: meta.final,
      text: this._transcript(dir),
    };
  }

  /** Deliver the finished transcript to the target; never throws — a
   *  failed docs/obsidian delivery degrades to the conversation feed. */
  async _deliver(dir, meta, user) {
    const text = this._transcript(dir);
    const minutes = Math.round(meta.seconds / 60);
    const lang = meta.language || 'en';
    let reply = null;
    let audioId = null;     // media entry — the full recording replay (message target)
    let confirmAudioId = null; // TTS wav — the spoken confirmation
    let delivered = null;

    if (meta.target === 'docs' || meta.target === 'obsidian') {
      const plugin = meta.target === 'docs' ? 'google_docs' : 'obsidian';
      const args = meta.target === 'docs'
        ? { action: 'save', text, title: meta.doc || 'holai notes' }
        : { action: 'append', path: withMd(meta.doc || 'Dictation'), content: text };
      try {
        const result = await this.pluginManager.callTool(plugin, args, user);
        if (result?.success) {
          delivered = { target: meta.target, doc: meta.doc || null, info: result.message || null };
          reply = i18n.t(lang, meta.target === 'docs' ? 'DICTATION_SAVED_DOCS' : 'DICTATION_SAVED_OBSIDIAN', {
            minutes, doc: meta.doc || (meta.target === 'docs' ? 'holai notes' : 'Dictation'),
          });
        } else {
          throw new Error(result?.error || 'delivery failed');
        }
      } catch (err) {
        // the plugin is missing/disabled/not connected — the TEXT must not
        // be lost: degrade to a conversation card
        meta.target = 'message';
        this._saveMeta(dir, meta);
        reply = i18n.t(lang, 'DICTATION_SAVED_FAILED', { minutes, error: err.message });
        delivered = { target: 'message', error: err.message };
      }
    }

    if (meta.target === 'message') {
      audioId = meta.segments ? this._storeAudio(dir, meta, user) : null;
      if (!reply) {
        reply = i18n.t(lang, 'DICTATION_SAVED_MESSAGE', { minutes });
      }
    }

    try {
      const { tts } = require('./tts');
      const { voiceForLanguage } = require('./speech');
      const wav = await tts.synthesize(reply, voiceForLanguage(this.settingsStore, lang));
      confirmAudioId = crypto.randomUUID();
      fs.mkdirSync(config.audioDir, { recursive: true });
      fs.writeFileSync(path.join(config.audioDir, `${confirmAudioId}.wav`), wav);
    } catch {
      confirmAudioId = null; // TTS optional — the JSON payload still works
    }

    // segments are merged into the media file (message) or discarded
    // (docs/obsidian) — keep meta + transcript for status/GET
    for (const f of fs.readdirSync(dir)) {
      if (f.startsWith('seg-')) fs.rmSync(path.join(dir, f), { force: true });
    }

    this.audit.append({
      userId: user.id,
      username: user.username,
      role: user.role,
      tool: 'dictation',
      args: { id: meta.id, target: meta.target, doc: meta.doc, minutes, chars: meta.chars },
      success: true,
    });

    this.publish('dictation', {
      by: user.username,
      id: meta.id,
      minutes,
      chars: meta.chars,
      target: meta.target,
      doc: meta.doc || null,
      audioId,
      text: text.slice(0, EVENT_TEXT_LIMIT),
      truncated: text.length > EVENT_TEXT_LIMIT || undefined,
    });

    return { text, reply, audioId, confirmAudioId, delivered, minutes };
  }

  /** Stream-merge the segment wavs into ONE media file (the full recording
   *  for replay) and register it in the media index — same storage the chat
   *  attachments use, so the clients' existing media plumbing plays it. */
  _storeAudio(dir, meta, user) {
    const { MediaStore } = require('../routes/media').mediaStore;
    const media = new MediaStore();
    const id = crypto.randomUUID();
    const file = path.join(media.dir, `${id}.wav`);
    const fd = fs.openSync(file, 'w');
    try {
      fs.writeSync(fd, wavHeader(0)); // placeholder sizes, patched below
      let size = 0;
      for (const f of fs.readdirSync(dir).filter((n) => n.startsWith('seg-')).sort()) {
        const data = dataOf(fs.readFileSync(path.join(dir, f)));
        fs.writeSync(fd, data);
        size += data.length;
      }
      const patch = Buffer.alloc(4);
      patch.writeUInt32LE(36 + size, 0);
      fs.writeSync(fd, patch, 0, 4, 4);  // RIFF size
      patch.writeUInt32LE(size, 0);
      fs.writeSync(fd, patch, 0, 4, 40); // data size
    } finally {
      fs.closeSync(fd);
    }
    const entry = {
      id,
      file: `${id}.wav`,
      kind: 'audio',
      mime: 'audio/wav',
      size: fs.statSync(file).size,
      name: `dictation ${Math.round(meta.seconds / 60)} min`,
      by: user.username,
      at: new Date().toISOString(),
    };
    const idx = media.index();
    idx.push(entry);
    fs.writeFileSync(media.indexFile, JSON.stringify(idx, null, 1));
    this.publish('media', { id: entry.id, kind: 'audio', name: entry.name, mime: entry.mime, by: user.username });
    return id;
  }
}

// ---- wav helpers (44-byte canonical header, 16 kHz mono 16-bit) -----------

/** The PCM payload of a wav buffer (everything past the canonical header). */
function dataOf(buf) {
  if (buf.length <= 44) return Buffer.alloc(0);
  return buf.subarray(44);
}
const wavData = dataOf;

/** Canonical 44-byte wav header for 16 kHz mono 16-bit with data size `n`. */
function wavHeader(n) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + n, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);  // PCM
  h.writeUInt16LE(1, 22);  // mono
  h.writeUInt32LE(16000, 24);
  h.writeUInt32LE(32000, 28); // byte rate
  h.writeUInt16LE(2, 32);  // block align
  h.writeUInt16LE(16, 34); // bits
  h.write('data', 36);
  h.writeUInt32LE(n, 40);
  return h;
}

function withMd(name) {
  const n = String(name || '').trim().replace(/\.md$/i, '');
  return n ? `${n}.md` : 'Dictation.md';
}

module.exports = { DictationStore, MAX_SECONDS };
