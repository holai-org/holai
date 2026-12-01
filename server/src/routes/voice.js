const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const config = require('../config');
const { authenticate } = require('../middleware/auth');
const { wrap } = require('../core/util');
const stt = require('../services/stt');
const tts = require('../services/tts');
const { voiceForLanguage } = require('../services/speech');
const i18n = require('../core/i18n');
const langCommand = require('../core/langCommand');
const providerCommand = require('../core/providerCommand');
const dictationCommand = require('../core/dictationCommand');
const userLang = require('../core/userLang');

/** POST /voice — full pipeline: STT → Agent → Tool → TTS. */
module.exports = function voiceRoutes({ pluginManager, agent, settingsStore, audit }) {
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });
  const router = express.Router();
  router.use(authenticate);

  router.post('/', upload.single('audio'), wrap(async (req, res) => {
    const t0 = Date.now();
    if (!req.file) return res.status(400).json({ error: 'audio file is required in the "audio" field (wav, 16kHz PCM)' });

    // Multi-language: faster-whisper detects the language of the recording;
    // the reply is spoken with the piper voice configured for that language.
    const speechSettings = (settingsStore && settingsStore.get('speech')) || {};
    const hint = speechSettings.sttLanguage;
    // a named speaker bridge announces itself (multipart `speaker` field) —
    // media play defaults to THAT speaker's player ("play some jazz" said
    // in the kitchen plays in the kitchen, not on another room's speaker)
    const voiceSpeaker = String(req.body?.speaker || '').trim().slice(0, 60);
    if (voiceSpeaker && req.user) req.user = { ...req.user, voiceSpeaker };
    // a pinned STT setting wins; with "auto" the user's SESSION
    // language (set via the spoken "change language" command) anchors the
    // transcript language so misdetections like "what" → "Що" disappear
    const sessionLang = userLang.get(req.user.id);
    const { text: transcript, language } = await stt.transcribe(req.file.buffer, {
      languageHint: hint && hint !== 'auto' ? hint : sessionLang,
    });
    // an explicit `language` form field overrides both (request > session)
    const explicitLanguage = req.body?.language ? String(req.body.language).toLowerCase().split(/[-_]/)[0] : null;
    const voice = voiceForLanguage(settingsStore, language);

    // the spoken language command — before any tool/LLM
    const languageCmd = langCommand.matchLangCommand(transcript);
    if (languageCmd) {
      const currentLang = i18n.detectLanguage(transcript, language);
      const applied = await langCommand.applyLanguageCommand(req.user, languageCmd, currentLang);
      let audioId = null;
      try {
        const cmdVoice = voiceForLanguage(settingsStore, applied.language);
        audioId = crypto.randomUUID();
        const wav = await tts.synthesize(applied.reply, cmdVoice);
        fs.mkdirSync(config.audioDir, { recursive: true });
        fs.writeFileSync(path.join(config.audioDir, `${audioId}.wav`), wav);
      } catch {
        audioId = null; // TTS optional
      }
      return res.json({
        transcript,
        language: applied.language,
        tool: 'language',
        args: { action: languageCmd.action, lang: languageCmd.lang },
        rationale: languageCmd.action === 'unknown' ? 'language command (unrecognized)' : 'language command',
        result: { success: true, language: applied.language },
        reply: applied.reply,
        audioId,
      });
    }

    // the DYNAMIC PROVIDER command — before any tool/LLM ("for response
    // use openrouter" overrides the DEFAULT provider for this user)
    const provCmd = providerCommand.matchProviderCommand(transcript);
    if (provCmd) {
      const applied = await providerCommand.applyProviderCommand(req.user, provCmd, language, (settingsStore && settingsStore.get('aiProvider')) || {});
      let cmdAudioId = null;
      try {
        cmdAudioId = crypto.randomUUID();
        const wav = await tts.synthesize(applied.reply, voice);
        fs.mkdirSync(config.audioDir, { recursive: true });
        fs.writeFileSync(path.join(config.audioDir, `${cmdAudioId}.wav`), wav);
      } catch {
        cmdAudioId = null; // TTS optional
      }
      return res.json({
        transcript,
        language,
        tool: 'provider',
        args: { action: provCmd.action, provider: provCmd.provider },
        rationale: 'provider command',
        result: { success: true, language },
        reply: applied.reply,
        audioId: cmdAudioId,
      });
    }

    // the answer language BEFORE deciding: an explicit field wins, then the
    // user's session language, then STT/catalog detection; the fallback LLM
    // is told the language explicitly instead of re-guessing
    const questionLang = i18n.detectLanguage(transcript, explicitLanguage || sessionLang || language);
    // the DICTATION command — before any tool/LLM: a long dictation is
    // DATA, not a command; the session runs until the wake word (speaker)
    // or the stop button (client) and its chunks go to POST /dictation
    const dictationStart = dictationCommand.matchDictationStart(transcript);
    if (dictationStart) {
      const reply = i18n.t(questionLang, 'DICTATION_STARTED');
      let dictAudioId = null;
      try {
        dictAudioId = crypto.randomUUID();
        const wav = await tts.synthesize(reply, voice);
        fs.mkdirSync(config.audioDir, { recursive: true });
        fs.writeFileSync(path.join(config.audioDir, `${dictAudioId}.wav`), wav);
      } catch {
        dictAudioId = null; // TTS optional
      }
      return res.json({
        transcript,
        language: questionLang,
        sttLanguage: language,
        tool: 'dictation',
        args: { action: 'start', target: dictationStart.target },
        rationale: 'dictation command',
        result: { success: true, action: 'start', target: dictationStart.target },
        reply,
        audioId: dictAudioId,
      });
    }
    // the client may ride its open chat along (multipart 'history' field,
    // same {mine,text} shape as /chat) — it wins over the rolling memory
    let clientHistory = null;
    if (req.body?.history) {
      try {
        const parsed = typeof req.body.history === 'string' ? JSON.parse(req.body.history) : req.body.history;
        if (Array.isArray(parsed)) {
          clientHistory = parsed
            .filter((t) => t && typeof t.text === 'string' && t.text.trim())
            .slice(-20)
            .map((t) => ({ mine: !!t.mine, text: String(t.text).trim().slice(0, 2000) }));
        }
      } catch {
        clientHistory = null; // malformed history rides alone, memory takes over
      }
    }
    // INLINE one-shot provider mention (stripped from the transcript,
    // applies to THIS request only; unconfigured providers are ignored)
    let question = transcript;
    let inlineProvider = null;
    const inline = providerCommand.splitInline(transcript);
    if (inline && providerCommand.isConfigured(inline.provider, (settingsStore && settingsStore.get('aiProvider')) || {})) {
      question = inline.question;
      inlineProvider = inline.provider;
    }
    const decision = await agent.decide(question, req.user, { language: questionLang, history: clientHistory, providerOverride: inlineProvider });

    let result = null;
    if (decision.tool) {
      try {
        result = await pluginManager.callTool(decision.tool, {
          ...(decision.args || {}),
          // THE LOCALIZATION RULE: tools speak in the user's language — the
          // pipeline language is authoritative and rides with EVERY tool
          // call; a plugin without phrases for it falls back to en
          language: questionLang,
        }, req.user);
      } catch (err) {
        result = { success: false, error: err.message }; // permission/validation errors become spoken errors
      }
      // SECOND CHANCE: the tool ran but found nothing — the configured
      // provider answers general knowledge directly (see chat.js); without
      // an answer the tool's honest "not found" phrase stays
      if (result?.data?.noData) {
        try {
          const alt = await agent.answerDirect(transcript, { language: questionLang, history: clientHistory, userId: req.user.id, providerOverride: inlineProvider }, String(result.message || ''));
          if (alt) result = { ...result, message: alt, secondChance: true };
        } catch { /* the tool's "not found" phrase stays */ }
      }
    }

    const spoken =
      result?.message ||
      result?.data?.message ||
      decision.reply ||
      (result?.error ? i18n.t(questionLang, 'SORRY_ERROR', { error: result.error })
        : i18n.t(questionLang, 'DONE'));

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
        question: String(transcript).slice(0, 200),
        language: questionLang,
        calledTool: decision.tool || null,
        providerOverride: inlineProvider || undefined,
        answer: String(spoken || '').slice(0, 300),
      },
      success: true,
      durationMs: Date.now() - t0,
    });
    // rolling server memory — voice clients send no chat history, so the
    // canonical route remembers the exchange itself ("what did you say
    // before?" / "repeat the last message" keep their context)
    agent.rememberExchange(req.user.id, true, transcript);
    if (spoken) agent.rememberExchange(req.user.id, false, spoken);

    let audioId = null;
    try {
      fs.mkdirSync(config.audioDir, { recursive: true });
      const wav = await tts.synthesize(spoken, voice);
      audioId = crypto.randomUUID();
      fs.writeFileSync(path.join(config.audioDir, `${audioId}.wav`), wav);
    } catch {
      /* TTS is optional for the response — the JSON payload is still returned */
    }

    res.json({
      transcript,
      language: questionLang, // the EFFECTIVE pipeline language (priority)
      sttLanguage: language,  // the raw STT guess (for diagnostics/badges)
      tool: decision.tool || null,
      args: decision.args || null,
      rationale: decision.rationale || null,
      result,
      // canonical spoken text — the same string that was synthesized, for
      // tool calls too (voice terminals read this single field)
      reply: spoken,
      audioId,
    });
  }));

  return router;
};
