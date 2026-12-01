const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const config = require('../config');
const { authenticate } = require('../middleware/auth');
const { wrap } = require('../core/util');
const tts = require('../services/tts');
const { voiceForLanguage } = require('../services/speech');
const i18n = require('../core/i18n');
const langCommand = require('../core/langCommand');
const providerCommand = require('../core/providerCommand');
const userLang = require('../core/userLang');
const { mediaStore } = require('./media');

/** Store + index from the media service — media files go to data/media/ */
const { MediaStore, saveMedia } = mediaStore;

/**
 * /chat: text variant of the voice pipeline — STT is skipped, the Agent
 * gets the raw text. Used by the client's long-press chat field and the quick
 * command buttons. Multi-language: the request may carry a `language` code
 * (BCP-47-ish, e.g. "de") to speak the answer with the matching piper voice.
 *
 * Attachments: the request may be multipart with a `media` field
 * (image/video). The file is stored + audited; the Agent's context notes it.
 */
module.exports = function chatRoutes({ pluginManager, agent, settingsStore, audit, publish }) {
  const store = new MediaStore();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

  const router = express.Router();
  router.use(authenticate);

  // multipart (media + text) and plain-JSON bodies both land here; multer on
  // a JSON request passes the body through untouched.
  router.post('/', upload.single('media'), wrap(async (req, res) => {
    const t0 = Date.now();
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: 'text is required' });
    const explicitLang = req.body?.language ? String(req.body.language).toLowerCase() : null;
    /** The ANSWER language = the question language — priority: the explicit
     *  request `language` field > the user's session language
     * > text detection. The session language is set by the spoken
     *  "change language" command below and lives per user id in the db. */
    const userSessionLang = userLang.get(req.user.id);
    const language = i18n.detectLanguage(text, explicitLang || userSessionLang);
    const voice = req.body?.voice || voiceForLanguage(settingsStore, language);

    // the spoken "change language" command — handled HERE,
    // before any tool/LLM: persists + answers confirmation in the NEW language
    const langCmd = langCommand.matchLangCommand(text);
    if (langCmd) {
      const applied = await langCommand.applyLanguageCommand(req.user, langCmd, language);
      let cmdAudioId = null;
      try {
        const cmdVoice = voiceForLanguage(settingsStore, applied.language);
        const wav = await tts.synthesize(applied.reply, cmdVoice);
        cmdAudioId = crypto.randomUUID();
        fs.mkdirSync(config.audioDir, { recursive: true });
        fs.writeFileSync(path.join(config.audioDir, `${cmdAudioId}.wav`), wav);
      } catch { /* without the TTS container, the reply stays text-only */ }
      return res.json({
        transcript: text,
        language: applied.language,
        media: null,
        tool: 'language',
        args: { action: langCmd.action, lang: langCmd.lang },
        rationale: langCmd.action === 'unknown' ? 'language command (unrecognized)' : 'language command',
        result: { success: true, language: applied.language },
        reply: applied.reply,
        audioId: cmdAudioId,
      });
    }

    // the DYNAMIC PROVIDER command — handled HERE, before any tool/LLM:
    // "for response use openrouter" overrides the DEFAULT provider for this
    // user until "use the default provider" clears it
    const provCmd = providerCommand.matchProviderCommand(text);
    if (provCmd) {
      const applied = await providerCommand.applyProviderCommand(req.user, provCmd, language, settingsStore.get('aiProvider') || {});
      let cmdAudioId = null;
      try {
        const cmdVoice = voiceForLanguage(settingsStore, language);
        const wav = await tts.synthesize(applied.reply, cmdVoice);
        cmdAudioId = crypto.randomUUID();
        fs.mkdirSync(config.audioDir, { recursive: true });
        fs.writeFileSync(path.join(config.audioDir, `${cmdAudioId}.wav`), wav);
      } catch { /* without the TTS container, the reply stays text-only */ }
      return res.json({
        transcript: text,
        language,
        media: null,
        tool: 'provider',
        args: { action: provCmd.action, provider: provCmd.provider },
        rationale: 'provider command',
        result: { success: true, language },
        reply: applied.reply,
        audioId: cmdAudioId,
      });
    }

    // attachment: raw multipart or base64 (tunnel requests arrive as JSON)
    let media = null;
    if (req.file) {
      media = saveMedia(store, req.user, req.file.buffer, req.file.mimetype, req.file.originalname, audit);
    } else if (req.body?.mediaBase64) {
      media = saveMedia(store, req.user, Buffer.from(String(req.body.mediaBase64), 'base64'),
        String(req.body.mediaMime || 'application/octet-stream'),
        String(req.body.mediaName || 'attachment'), audit);
    }
    if (media && (!media.kind || media.kind === 'file')) {
      return res.status(400).json({ error: 'unsupported media type — images and videos only' });
    }

    // conversation context from the client's open chat: recent turns
    // (oldest first, `[{'mine', 'text'}]`) ride to the Agent so LLM
    // providers see the ongoing dialogue, not only the current message.
    const history = Array.isArray(req.body?.history)
      ? req.body.history
        .filter((t) => t && typeof t.text === 'string' && t.text.trim())
        .slice(-20)
        .map((t) => ({ mine: !!t.mine, text: String(t.text).trim().slice(0, 2000) }))
      : null;

    // INLINE one-shot provider mention ("question … for the answer use
    // openrouter"): the directive is stripped from the question and applies
    // to THIS request only; unconfigured providers are ignored
    let question = text;
    let inlineProvider = null;
    const inline = providerCommand.splitInline(text);
    if (inline && providerCommand.isConfigured(inline.provider, settingsStore.get('aiProvider') || {})) {
      question = inline.question;
      inlineProvider = inline.provider;
    }

    let decision;
    // the pipeline language rides along — the fallback LLM is told the
    // answer language explicitly instead of guessing from the transcript
    if (media) {
      decision = await agent.decide(
        `${question}\n[context: the user attached a ${media.kind} ("${media.name || media.id}")]`,
        req.user,
        { language, history, providerOverride: inlineProvider },
      );
    } else {
      decision = await agent.decide(question, req.user, { language, history, providerOverride: inlineProvider });
    }
    let result = null;
    if (decision.tool) {
      try {
        result = await pluginManager.callTool(decision.tool, {
          ...(decision.args || {}),
          // THE LOCALIZATION RULE: tools speak in the user's language — the
          // pipeline language is authoritative and rides with EVERY tool
          // call; a plugin without phrases for it falls back to en
          language,
        }, req.user);
      } catch (err) {
        result = { success: false, error: err.message };
      }
      // SECOND CHANCE: the tool ran but found nothing (a famous person is
      // not in the household birthday list …) — general knowledge must still
      // be answered, so the configured provider gets a direct shot; its
      // reply replaces the "not found" phrase when it has one
      if (result?.data?.noData) {
        try {
          const alt = await agent.answerDirect(text, { language, history, userId: req.user.id, providerOverride: inlineProvider }, String(result.message || ''));
          if (alt) result = { ...result, message: alt, secondChance: true };
        } catch { /* the tool's "not found" phrase stays */ }
      }
    }

    const spoken = result?.message || result?.data?.message || decision.reply
      || (result?.error ? i18n.t(language, 'SORRY_ERROR', { error: result.error })
        : i18n.t(language, 'DONE'));

    // AUDIT: the agent step is an audited action too — WHICH provider
    // decided and answered (external LLM usage is visible here, e.g.
    // "openrouter/nvidia/…"), with the question, the tool it called and
    // the answer that came back
    audit.append({
      userId: req.user.id,
      username: req.user.username,
      role: req.user.role,
      tool: 'agent',
      args: {
        provider: decision.rationale || null,
        question: String(text).slice(0, 200),
        language,
        calledTool: decision.tool || null,
        providerOverride: inlineProvider || undefined,
        answer: String(spoken || '').slice(0, 300),
      },
      success: true,
      durationMs: Date.now() - t0,
    });
    // rolling server memory: follow-up asks ("repeat the last message") keep
    // their context even when the client does not send its chat history
    agent.rememberExchange(req.user.id, true, text);
    if (spoken) agent.rememberExchange(req.user.id, false, spoken);
    let audioId = null;
    try {
      const wav = await tts.synthesize(spoken, voice);
      audioId = crypto.randomUUID();
      fs.mkdirSync(config.audioDir, { recursive: true });
      fs.writeFileSync(path.join(config.audioDir, `${audioId}.wav`), wav);
    } catch {
      /* TTS optional */
    }

    res.json({
      transcript: text,
      language,
      media: media ? { id: media.id, kind: media.kind, mime: media.mime, url: `/api/v1/media/${media.id}` } : null,
      tool: decision.tool || null,
      args: decision.args || null,
      rationale: decision.rationale || null,
      result,
      reply: decision.tool ? undefined : decision.reply,
      audioId,
    });

    // this event reaches LAN clients (ws /events) and remote phones
    // (hub push); audioId turns it into a voice notification on the client.
    publish('chat', {
      by: req.user.username,
      transcript: text,
      tool: decision.tool || null,
      provider: decision.rationale || null,
      reply: spoken,
      audioId,
      media: media ? { id: media.id, kind: media.kind } : null,
    });
  }));

  return router;
};
