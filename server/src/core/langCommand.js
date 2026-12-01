/**
 * The spoken "change language" command: matches the
 * transcript for change-language phrases in every shipped language and
 * reports the target. Pure logic, no server needed:
 *   matchLangCommand('change language to Spanish') → { action:'set', lang:'es' }
 * Language preferences themselves live in the caller (per user, db-backed).
 */

const ALIASES = {
  en: ['english', 'английский', 'ingles'],
  ru: ['russian', 'russisch', 'ruso', 'русский'],
  es: ['spanish', 'испанский', 'espanol', 'spanisch', 'castellano'],
  de: ['german', 'немецкий', 'aleman', 'deutsch'],
  pl: ['polish', 'польский', 'polaco', 'polnisch', 'polski'],
  fr: ['french', 'francais', 'franzosisch', 'frances', 'frans', 'французский'],
  nl: [
    'dutch', 'nederlands', 'hollands',
    'neerlandais', 'neerlandes', 'hollandais', 'holandes',
    'niederlandisch',
    'голландский', 'нидерландский',
  ],
};
const AUTO_ALIASES = ['auto', 'авто', 'automatic', 'automatique', 'automatisch', 'активатический', 'автоматический', 'автоопределение'];

/** "change/switch the language (to …)", RU «смени/переключи язык», ES «cambia
 *  el idioma», DE «sprache auf/wechseln/ändern», PL «zmień język».
 *  NOTE: \w does NOT match cyrillic or ę in regexes — explicit letter
 *  classes everywhere. */
const COMMAND_RE = [
  /change\s+(the\s+)?language/i, /switch\s+(the\s+)?language/i,
  /(?:смен|измен|поменя|переключ)[а-яё]*\s+язык/i,
  /cambi[a-z]*(?:\s+el)?\s+idioma/i,
  /sprache\s*(wechseln|andern|auf)/i,
  /(?:zmien|jezyk)[a-z]*\s*jezyk/i,
  /chang(?:e|ez?)\w*\s+(?:la\s+|de\s+)?langue/i,
  /(?:verander|wijzig|wissel)[a-z]*\s+(?:de\s+|van\s+)?taal/i,
  /taal\s+(?:wel|wijzig)[a-z]*/i,
  /switch\s+to\s+[a-z]{4}/i,
  /переход[а-яё]*\s+на\s+[\u0400-\u04FFa-z]{4,}/i,
];

/** latin-only words and words with variable diacritics are matched case-insensitively */
function norm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, ''); // strip diacritics: español→espanol, ändere→andere
}

function findTarget(lower) {
  const s = norm(lower);
  if (AUTO_ALIASES.some((a) => s.includes(norm(a)))) return { action: 'auto', lang: null };
  for (const [code, list] of Object.entries(ALIASES)) {
    if (list.some((a) => s.includes(norm(a)))) return { action: 'set', lang: code };
  }
  return { action: 'unknown', lang: null };
}

/**
 * Identify a language-change utterance in the transcript.
 * Returns { action:'set'|'auto', lang } | { action:'unknown', lang:null } | null
 * (null = NOT a language command at all — run the normal pipeline).
 */
function matchLangCommand(text) {
  const s = norm(String(text || '').trim()); // diacritics off: español → espanol, zmień → zmien
  if (!s) return null;
  const isCommand = COMMAND_RE.some((re) => re.test(s));
  if (!isCommand) return null;
  return findTarget(s);
}

module.exports = { matchLangCommand };

/**
 * Apply a matched command: persists the user's language choice and
 * builds the localized confirmation. Imports stay in core only.
 */
const userLang = require('./userLang');
const i18n = require('./i18n');

async function applyLanguageCommand(user, cmd, currentLang) {
  if (!cmd) return null;
  if (cmd.action === 'unknown') {
    return {
      reply: i18n.LANGUAGE_UNKNOWN[currentLang || 'en'] || i18n.LANGUAGE_UNKNOWN.en,
      language: currentLang || 'en',
      changed: false,
    };
  }
  const code = cmd.action === 'auto' ? null : cmd.lang;
  userLang.set(user.id, code /* null = back to auto */);
  const nowLang = code || currentLang || 'en';
  const reply = cmd.action === 'auto'
    ? (i18n.LANGUAGE_AUTO[nowLang] || i18n.LANGUAGE_AUTO.en)
    : (i18n.LANGUAGE_SET[nowLang] || i18n.LANGUAGE_SET.en);
  const { publish } = require('./eventBus');
  publish('event', { type: 'speech.language', language: nowLang, userId: user.id, username: user.username });
  return { reply, language: nowLang, changed: true };
}

/**
 * The effective pipeline language for a request ( priority): explicit
 * request field wins, then the user's persisted (possibly voice-changed)
 * session language, then text heuristic over the transcript.
 */
function requestLanguage(text, explicit, userId) {
  return i18n.detectLanguage(text, explicit || userLang.get?.(userId));
}

module.exports.applyLanguageCommand = applyLanguageCommand;
module.exports.requestLanguage = requestLanguage;
