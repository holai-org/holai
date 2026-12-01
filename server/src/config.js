const path = require('path');

const SERVER_ROOT = path.join(__dirname, '..');
const PLUGINS_ROOT = path.join(SERVER_ROOT, 'plugins');
const DATA_DIR = process.env.DATA_DIR || path.join(SERVER_ROOT, 'data');

module.exports = {
  port: Number(process.env.PORT || 8080),
  serverRoot: SERVER_ROOT,
  dataDir: DATA_DIR,
  // SQLite home database in the data dir (the only persistent state layer)
  dbPath: process.env.DB_PATH || path.join(DATA_DIR, 'holai.db'),
  audioDir: path.join(DATA_DIR, 'audio'),
  pluginsRoot: PLUGINS_ROOT,
  // Per-plugin persistent data, outside each plugin folder (it
  // survives plugin updates): <data>/plugin-data/<plugin>/
  pluginDataRoot: path.join(DATA_DIR, 'plugin-data'),
  stagingDir: path.join(PLUGINS_ROOT, '.staging'),
  versionsDir: path.join(PLUGINS_ROOT, '.versions'),
  jwtSecret: process.env.JWT_SECRET || 'holai-dev-secret-change-me',
  jwtTtl: process.env.JWT_TTL || '12h',
  // "remember" logins (mobile clients) mint a long-lived token instead
  jwtLongTtl: process.env.JWT_LONG_TTL || '90d',
  stt: {
    baseUrl: process.env.STT_URL || 'http://localhost:5001',
    asrPath: process.env.STT_ASR_PATH || '/asr',
    // OpenAI-compatible transcriptions endpoint (verbose_json) — returns the
    // detected language together with the text (multi-language users).
    // Speaches requires an explicit model id on every transcription request.
    transcriptionsPath: process.env.STT_TRANSCRIPTIONS_PATH || '/v1/audio/transcriptions',
    model: process.env.STT_MODEL || 'Systran/faster-whisper-small',
    detectLanguage: process.env.STT_DETECT_LANGUAGE !== 'false',
    timeoutMs: Number(process.env.STT_TIMEOUT_MS || 30000),
  },
  tts: {
    baseUrl: process.env.TTS_URL || 'http://localhost:5002',
    path: process.env.TTS_TTS_PATH || '/',
    timeoutMs: Number(process.env.TTS_TIMEOUT_MS || 30000),
  },
  npmRegistry: process.env.NPM_REGISTRY || 'https://registry.npmjs.org',
  // must stay ABOVE consentWaitMs: an unanswered consent question holds the
  // tool call open on purpose (docs/architecture.md "AI permissions")
  toolTimeoutMs: Number(process.env.TOOL_TIMEOUT_MS || 60000),
  // how long the AI permission gate waits for the user's confirmation
  // (dialog in the app / spoken yes-no on the speaker) before the request
  // is treated as denied
  consentWaitMs: Number(process.env.CONSENT_WAIT_MS || 45000),
  healthCheckTimeoutMs: Number(process.env.HEALTH_CHECK_TIMEOUT_MS || 5000),
};
