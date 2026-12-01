/**
 * Ollama plugin — the assistant's internal LLM.
 *
 * One tool named "ollama" exactly like the plugin folder: the agent's
 * action-switch calls execute({action, ...args}, ctx). Beyond the tool this
 * plugin exposes a `chat(text, ctx)` module export which the HOST wires as
 * the no-tool fallback: every request that matched no tool
 * is answered locally instead of "sorry, no tool" — small talk, "what is the
 * weather", explanations.
 *
 * Model lifecycle (default qwen3:1.7b, admin may switch):
 *   - the sidecar `ollama` container comes from THIS plugin's
 * docker-compose.yml: the installer/doctor merges it into
 *     the main stack via COMPOSE_FILE (~http://ollama-local:11434); in
 *     bare-metal mode ("npm start") this module runs
 *     `docker compose -f <this folder>/docker-compose.yml up -d` itself;
 *   - models are pulled through the Ollama API (/api/pull) with progress
 *     events (+ published to the home event bus);
 *   - the model choice is persisted in the plugin data dir (survives
 * updates/restarts).
 *
 * Uses ONLY the host plugin API: ctx.dataDir / ctx.env /
 * ctx.logger / ctx.publish. Degrades everywhere: no ollama yet → a status
 * saying exactly how to start it (no crash, never blocks the other tools).
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

/** Display names for languages the model is told explicitly; unknown codes
 *  are passed as-is ("bg"). */
const LANG_NAMES = { en: 'English', ru: 'Russian', es: 'Spanish', de: 'German', pl: 'Polish' };

/** Tiny language hint (cyrillic + diacritics, mirrors the core rules) —
 * small local models follow EXPLICIT language names far better than
 * "answer in the same language" instructions. */
function languageHint(text) {
  const s = String(text || '');
  if (/[а-яё]/i.test(s)) return 'Russian';
  if (/[ąćęłńóśźż]/i.test(s)) return 'Polish';
  if (/[äöüß]/i.test(s)) return 'German';
  if (/[áéíóúñü¿¡]/i.test(s)) return 'Spanish';
  return 'English';
}

const DEFAULT_MODEL = 'qwen3:1.7b';
/** The admin-facing menu (any other ollama.com tag stays installable). */
const SUGGESTED_MODELS = ['qwen3:1.7b', 'gemma3:1b', 'llama3.2:1b', 'llama3.2:3b', 'qwen3:0.6b', 'tinyllama'];

// ---- per-user session memory + profiles ------------------
// The model context window is finite (qwen3:1.7b → 4 096 tokens; prompt + tools
// + messages + answer must ALL fit). History older than HISTORY_BUDGET chars is
// therefore COMPACTED: the model summarizes itself and the summary replaces the
// verbatim turns. A "/compact" command forces it; the newest 2 messages always
// stay verbatim so no exchange is cut mid-sentence.
const HISTORY_BUDGET = 6000;   // chars, fits comfortably in a 4k-token window
const HOP_LIMIT = 3;

/** Localized service replies of the session feature. */
const PHRASES = {
  en: {
    PROFILE_SET: 'Understood — from now on I answer as "{name}".',
    PROFILE_RESET: 'Back to the usual holai assistant.',
    FORGOTTEN: 'Ok, I forgot the whole conversation.',
    COMPACT_DONE: 'Conversation compacted: older turns are now a summary.',
    TOOLS_INTRO: 'Available tools (address one by its exact name):',
    TOOL_HINT: 'Say the tool name in your request and I will run it for you.',
    NO_TOOLS: 'No tools are installed yet.',
    DOC_SAVED: 'Saved in the document "{title}" (the account I use by default).',
    DOC_SAVED_FAIL: 'I could not save that. {error}',
    PROFILES_INTRO: 'Your saved profiles (← current):',
    PROFILES_NONE: 'No custom profiles yet. Say "you are …" to create one.',
    PROFILES_HINT: 'Switch with "switch profile: <name>".',
    PROFILES_NOT_FOUND: 'No profile "{name}". Saved: {list}. Create a new one with "you are …".',
    PROFILES_SWITCHED: 'Switched to profile "{name}". The conversation context is new.',
    PROFILES_CURRENT: ' ← current',
    PROFILES_ACTIVE: 'Current profile: "{name}" — {prompt}',
    PROFILES_ACTIVE_DEFAULT: 'No custom profile active — the usual holai assistant is answering. Switch with "switch profile: <name>".',
    PROFILES_HOW: 'Commands I answer to directly:\n• "you are <instruction>" or "create profile <instruction>" — create a persona profile (starts with a FRESH context)\n• "switch profile: <name>" — move to a saved profile (its remembered context is kept)\n• "list profiles" — show saved profiles\n• "current profile" — which one is active now\n• "forget everything" — clear this conversation history\n• "reset profile" — back to the default assistant\n• "compact" — summarize the history right now\n• "write to <document>: <text>" — append the text to a Google Doc (auto-created, your default account)\n• "list of tools" — what tools I can run for you',
  },
  ru: {
    PROFILE_SET: 'Понял — теперь я отвечаю как «{name}».',
    PROFILE_RESET: 'Вернулся к обычному ассистенту holai.',
    FORGOTTEN: 'Хорошо, я забыл весь наш разговор.',
    COMPACT_DONE: 'Разговор сжат: старые реплики заменены кратким описанием.',
    TOOLS_INTRO: 'Доступные инструменты (обращайтесь к любому по точному имени):',
    TOOL_HINT: 'Скажите имя инструмента в запросе — я его вызову.',
    NO_TOOLS: 'Инструментов пока нет.',
    DOC_SAVED: 'Записал в документ «{title}» (аккаунт — тот, что задан по умолчанию).',
    DOC_SAVED_FAIL: 'Не получилось записать. {error}',
    PROFILES_INTRO: 'Ваши сохранённые профили (← текущий):',
    PROFILES_NONE: 'Своих профилей пока нет. Скажите «ты теперь …», чтобы создать.',
    PROFILES_HINT: 'Переключитесь так: «смени профиль на <имя>».',
    PROFILES_NOT_FOUND: 'Профиля «{name}» нет. Сохранены: {list}. Новый создайте фразой «ты теперь …».',
    PROFILES_SWITCHED: 'Переключился на профиль «{name}». Контекст разговора новый.',
    PROFILES_CURRENT: ' ← текущий',
    PROFILES_ACTIVE: 'Текущий профиль: «{name}» — {prompt}',
    PROFILES_ACTIVE_DEFAULT: 'Свой профиль не активен — отвечаю как обычный ассистент holai. Переключитесь: «смени профиль на <имя>».',
    PROFILES_HOW: 'Команды, которые я понимаю:\n• «ты теперь <инструкция>» или «создай профиль <инструкция>» — создать профиль-персонаж (контекст начинается заново)\n• «смени профиль на <имя>» — перейти к сохранённому (его контекст истории сохраняется)\n• «список профилей» — показать сохранённые профили\n• «какой профиль» — какой активен сейчас\n• «забудь всё» — очистить историю разговора\n• «сбрось профиль» — вернуться к обычному ассистенту\n• «сожми контекст» — сжать историю прямо сейчас\n• «запиши в <документ>: <текст>» — дописать текст в Google Doc (создастся сам, ваш аккаунт по умолчанию)\n• «список инструментов» — какие инструменты я могу вызывать',
  },
  es: {
    PROFILE_SET: 'Entendido — desde ahora respondo como "{name}".',
    PROFILE_RESET: 'De vuelta al asistente holai normal.',
    FORGOTTEN: 'Ok, olvidé toda la conversación.',
    COMPACT_DONE: 'Conversación compactada: los turnos antiguos son ahora un resumen.',
    TOOLS_INTRO: 'Herramientas disponibles (diríjete a una por su nombre exacto):',
    TOOL_HINT: 'Di el nombre de la herramienta en tu petición y la ejecutaré.',
    NO_TOOLS: 'Aún no hay herramientas.',
    DOC_SAVED: 'Guardado en el documento "{title}" (la cuenta por defecto).',
    DOC_SAVED_FAIL: 'No pude guardarlo. {error}',
    PROFILES_INTRO: 'Perfiles guardados (← actual):',
    PROFILES_NONE: 'Aún no hay perfiles propios. Di "you are …" para crear uno.',
    PROFILES_HINT: 'Cambia con "use profile: <nombre>".',
    PROFILES_NOT_FOUND: 'No existe el perfil "{name}". Guardados: {list}. Crea uno con "you are …".',
    PROFILES_SWITCHED: 'Cambiado al perfil "{name}". El contexto es nuevo.',
    PROFILES_CURRENT: ' ← actual',
    PROFILES_ACTIVE: 'Perfil actual: "{name}" — {prompt}',
    PROFILES_ACTIVE_DEFAULT: 'Sin perfil propio activo — el asistente holai normal responde. Cambia con "use profile: <nombre>".',
    PROFILES_HOW: 'Comandos que entiendo:\n• "you are <instrucción>" o "create profile <instrucción>" — crear un perfil de personaje (contexto NUEVO)\n• "use profile: <nombre>" — ir a un perfil guardado (se conserva su contexto)\n• "list profiles" — ver los perfiles guardados\n• "current profile" — cuál está activo\n• "forget everything" — borrar el historial de esta conversación\n• "reset profile" — volver al asistente normal\n• "compact" — resumir el historial ahora\n• "write to <documento>: <texto>" — añadir el texto a un Google Doc (se crea solo, tu cuenta por defecto)\n• "list of tools" — qué herramientas puedo usar',
  },
  de: {
    PROFILE_SET: 'Verstanden — ab jetzt antworte ich als "{name}".',
    PROFILE_RESET: 'Zurück zum normalen holai-Assistenten.',
    FORGOTTEN: 'Ok, ich habe das ganze Gespräch vergessen.',
    COMPACT_DONE: 'Gespräch kompakt: ältere Runden sind jetzt eine Zusammenfassung.',
    TOOLS_INTRO: 'Verfügbare Werkzeuge (sprich eines mit seinem genauen Namen an):',
    TOOL_HINT: 'Nenne den Werkzeugnamen in deiner Anfrage — ich führe es aus.',
    NO_TOOLS: 'Noch keine Werkzeuge installiert.',
    DOC_SAVED: 'Im Dokument "{title}" gespeichert (Standard-Konto).',
    DOC_SAVED_FAIL: 'Speichern fehlgeschlagen. {error}',
    PROFILES_INTRO: 'Gespeicherte Profile (← aktuell):',
    PROFILES_NONE: 'Noch keine eigenen Profile. Sage "you are …", um eines zu erstellen.',
    PROFILES_HINT: 'Wechsle mit "use profile: <Name>".',
    PROFILES_NOT_FOUND: 'Profil "{name}" gibt es nicht. Gespeichert: {list}. Neu: "you are …".',
    PROFILES_SWITCHED: 'Zum Profil "{name}" gewechselt. Der Kontext ist neu.',
    PROFILES_CURRENT: ' ← aktuell',
    PROFILES_ACTIVE: 'Aktuelles Profil: "{name}" — {prompt}',
    PROFILES_ACTIVE_DEFAULT: 'Kein eigenes Profil aktiv — der normale holai-Assistent antwortet. Wechsle mit "use profile: <Name>".',
    PROFILES_HOW: 'Befehle, die ich verstehe:\n• "you are <Instruktion>" oder "create profile <Instruktion>" — einen Charakter-Profile erstellen (NEUER Kontext)\n• "use profile: <Name>" — zu einem gespeicherten Profil wechseln (Kontext bleibt)\n• "list profiles" — gespeicherte Profile zeigen\n• "current profile" — welches aktiv ist\n• "forget everything" — den Gesprächsverlauf löschen\n• "reset profile" — zurück zum normalen Assistenten\n• "compact" — den Verlauf jetzt zusammenfassen\n• "write to <Dokument>: <Text>" — den Text an ein Google Doc anhängen (entsteht automatisch, dein Standard-Konto)\n• "list of tools" — welche Werkzeuge ich nutzen kann',
  },
  pl: {
    PROFILE_SET: 'Zrozumiałem — odtąd odpowiadam jako „{name}".',
    PROFILE_RESET: 'Powrót do zwykłego asystenta holai.',
    FORGOTTEN: 'Ok, zapomniałem całej rozmowy.',
    COMPACT_DONE: 'Rozmowa skompresowana: starsze wypowiedzi to teraz streszczenie.',
    TOOLS_INTRO: 'Dostępne narzędzia (zwracaj się do nich po dokładnej nazwie):',
    TOOL_HINT: 'Powiedz nazwę narzędzia w poleceniu — wywołam je.',
    NO_TOOLS: 'Narzędzi jeszcze nie ma.',
    DOC_SAVED: 'Zapisano w dokumencie „{title}" (konto domyślne).',
    DOC_SAVED_FAIL: 'Nie udało się zapisać. {error}',
    PROFILES_INTRO: 'Zapisane profile (← bieżący):',
    PROFILES_NONE: 'Brak własnych profili. Powiedz "you are …", aby utworzyć.',
    PROFILES_HINT: 'Zmiana: "use profile: <nazwa>".',
    PROFILES_NOT_FOUND: 'Profilu „{name}" nie ma. Zapisane: {list}. Nowy: "you are …".',
    PROFILES_SWITCHED: 'Przełączono na profil „{name}". Kontekst jest nowy.',
    PROFILES_CURRENT: ' ← bieżący',
    PROFILES_ACTIVE: 'Bieżący profil: „{name}" — {prompt}',
    PROFILES_ACTIVE_DEFAULT: 'Brak własnego profilu — odpowiada zwykły asystent holai. Zmiana: "use profile: <nazwa>".',
    PROFILES_HOW: 'Polecenia, które rozumiem:\n• "you are <instrukcja>" lub "create profile <instrukcja>" — utworzyć profil-personę (NOWY kontekst)\n• "use profile: <nazwa>" — przejść do zapisanego (jego kontekst zostaje)\n• "list profiles" — pokazać zapisane profile\n• "current profile" — który jest aktywny\n• "forget everything" — wyczyścić historię rozmowy\n• "reset profile" — powrót do zwykłego asystenta\n• "compact" — streścić historię teraz\n• "write to <dokument>: <tekst>" — dopisać tekst do Google Doc (tworzy się samo, konto domyślne)\n• "list of tools" — jakich narzędzi mogę używać',
  },
};

/** profile/behavior commands, a pragmatic subset per language. */
const PROFILE_RE = /^\s*(?:\/profile\s+|\/?create(?:\s+a)?(?:\s+new)?\s+profile(?:\s+|$)|\/?new profile(?:\s+|$)|make(?:\s+a)?(?:\s+new)?\s+profile(?:\s+|$)|add(?:\s+a)?(?:\s+new)?\s+profile(?:\s+|$)|(?:создай|создать|созда\w*)\s+(?:новый\s+)?профил[а-яё]*(?:\s+|$)|новый профил[а-яё]*\s+|crea(?:r)?(?:\s+un)?\s+perfil(?:\s+|$)|perfil nuevo\s+|erstell\w*\s+(?:ein\s+)?(?:neues\s+)?profil(?:\s+|$)|utwórz\s+profil(?:\s+|$)|nowy profil\s+|added? (?:a )?profile\s+|you(?:'re|re) now\s+|you are\s+|act as\s+|behave as\s+|ты теперь\s+|теперь ты\s+|веди себя как\s+|ты\s+—\s*)/i;
const PROFILE_RESET_RE = /^\s*\/?(?:reset(?: the)? profile|drop the profile|back to normal(?: assistant)?|сбрось профиль|вернись к обычному|обычный режим)/i;
const FORGET_RE = /^\s*\/?(?:forget(?: everything| the context)?|clear (?:the )?(?:context|history)|забудь(?: всё)?|сбрось контекст|забудь всю историю)/i;
const COMPACT_RE = /^\s*\/?(?:\/?compact(?: the| context| history)?|сожми (?:контекст|историю|разговор))/i;

/** "give me the tool list" intent: answered deterministically from the
 *  real catalog — the catalog changes with installed plugins, so a scripted
 *  list beats hoping the model knows. NB: no \b anchors on non-Latin patterns —
 *  JS word boundaries only work for ASCII, Cyrillic never matched. */
const TOOL_LIST_RE = /\b(?:tool list|tools list|list (?:the )?tools|which tools|what tools|available tools)\b|what (?:can|may|could|will)\s+(?:you|u)[?!\s]|what\s+(?:you|u)\s+(?:can|may|could|do|will)[?!\s]|what are you able to|what do you do|your capabilities/i;
/** generic "what can you do?" — tools AND the command list */
const CAPABILITY_RE = /what (?:can|may|could|will)\s+(?:you|u)[?!\s]|what\s+(?:you|u)\s+(?:can|may|could|do|will)[?!\s]|what are you able to|what do you do|your capabilities|что (?:ты\s+)?(?:умеешь|можешь)[а-яё]*/i;
const TOOL_LIST_RE_RU = /(?:список инструментов|лист инструментов|какие (?:есть |у тебя |у дома )?инструменты|какие команды|что ты умеешь|что ты можешь|перечисли инструменты)/i;
const TOOL_LIST_RE_ES = /(?:lista de herramientas|qué herramientas|qué puedes hacer|qué sabes hacer)/i;
const TOOL_LIST_RE_DE = /(?:werkzeugliste|liste der werkzeuge|welche werkzeuge|welche befehle|was kannst du)/i;
const TOOL_LIST_RE_PL = /(?:lista narzędzi|jakie narzędzia|jakie polecenia|co potrafisz|co umiesz|co możesz)/i;

/** profile list / switch commands: "list profiles", "switch profile: pirate". */
const PROFILES_LIST_RE = /(?:^|\s)(?:list|show|my|which|all|what)\s+(?:my\s+)?profiles?|^\/?profiles?\b/i;
const PROFILES_LIST_RE_RU = /(?:^|\s)(?:спис[а-яё]*|лист[а-яё]*|покаж[а-яё]*|выда[а-яё]*|какие|мои|перечисл[а-яё]*)\s+(?:мои\s+)?профил[а-яё]*|^(?:\/?профил[а-яё]*\s*\??)$/i;
/** "which profile is active now" — answers the CURRENT/inferred one (name + prompt). */
const PROFILES_CURRENT_RE = /(?:current|active) profile|какой\s+(?:сейчас\s+)?(?:у\s+(?:меня|тебя)\s+)?профил\w*/i;
/** meta-questions ("what commands are available", "how do I create a profile")
 *  → answered with the localized command list; NOT a create/switch action. */
const COMMANDS_RE = /(?:available|supported|known)?\s*commands(?:\s+list)?|list (?:of )?commands|what (?:can i say|commands)|how (?:to|do i|can i|should i)\s+(?:create|make|add|set|switch|change|use|list|view|check)[\s\S]{0,20}profile|(?:какие|what|что за|назови|перечисли|покажи)[а-яё]*\s+команд[а-яё]*|список[а-яё]*\s+команд[а-яё]*|как(?:[а-яё]|ие|ой)?\s+(?:мне\s+)?(?:можно\s+|быстро\s+)?(?:созда|задать|сделать|поставить|сменить|поменять|переключ|использ|посмотр|узн|увидеть)[а-яё]*[\s\S]{0,14}профил/i;
/** a create command WITHOUT any instruction ("create profile", "создай профиль") */
const COMMANDS_BARE_RE = /^(?:create|new|make|add|созда[а-яё]*|новый)\s*(?:a\s+|the\s+|new\s+|новый\s+)?(?:профил[а-яё]*|profile)$|^(?:create\s+profile|профил[а-яё]*)[\s?.!]*$/i;

/** "write to notes …" → google_docs action 'save' (close integration):
 *  title + text are extracted LOCALLY (no model hop — small models flub
 *  argument extraction); the account is deliberately NOT passed — the
 *  google_docs plugin then uses its DEFAULT (first connected) account and
 *  creates the document when it does not exist yet. */
const WRITE_VERB_RE = /^\s*(?:write\s+(?:down\s+)?(?:to|in(?:to)?)|save\s+(?:to|in)|note\s+(?:down\s+)?(?:to|in)|add\s+(?:in)?to)\s+(?:the\s+)?["«']?/i;
const WRITE_VERB_RE_RU = /^\s*(?:запиши|записать|добавь|добавить|сохрани|сохранить)\s+(?:во|в|у|внутрь)\s*(?:сво[а-яё]*|нашу?)?\s*["«]?/i;
const WRITE_FILLER_RE = /\s+(?:the\s+)?(?:next\s+text|following\s+text|next\s+note|текст\w*|такой\s+текст|следующ[а-яё]*\s+текст)\s*[\s:,\-—]*/i;
/** "write to me a poem" — 'me/мне' is not a document; pass those to the model */
const WRITE_BAD_TITLE_RE = /^(?:me|my|reply|answer|мне|себе|себя|ответ|нас)$/i;

/** @returns {{ title: string, text: string }} or null when not a write-to-doc */
function parseWriteIntent(raw) {
  const verb = raw.match(WRITE_VERB_RE) || raw.match(WRITE_VERB_RE_RU);
  if (!verb) return null;
  let rest = String(raw.slice(verb[0].length)).trim();
  if (!rest) return null;
  let title, text;
  // 1) explicit filler between title and text ("write to notes the next text buy …")
  const filler = rest.match(WRITE_FILLER_RE);
  if (filler && filler.index > 0) {
    title = rest.slice(0, filler.index);
    text = rest.slice(filler.index + filler[0].length);
  } else {
    // 2) "write to shopping list: milk" / "запиши в заметки: молоко"
    const colon = rest.indexOf(':');
    if (colon === -1) {
      // 3) no delimiter — single-word document name assumed:
      //    "write to notes buy two tomatoes" → title 'notes', text the rest
      const firstSpace = rest.search(/\s/);
      if (firstSpace === -1) return null; // "write to notes" — nothing to store
      title = rest.slice(0, firstSpace);
      text = rest.slice(firstSpace + 1);
    } else {
      title = rest.slice(0, colon);
      text = rest.slice(colon + 1);
    }
  }
  title = title.replace(/["»'«]+/g, '').trim();
  text = String(text || '').replace(/^[\s:,\-—]+/, '').trim();
  if (!title || !text) return null;
  if (WRITE_BAD_TITLE_RE.test(title.toLowerCase())) return null;
  return { title: title.slice(0, 60), text: text.slice(0, 4000) };
}
/** profile switch, tolerant matching by id/name; "/profile pirate" is a switch
 *  when the profile exists, a create otherwise. */
const SWITCH_PROFILE_RE = /^(?:\/profile|\/?профиль|use (?:the )?profile|switch to (?:the )?profile|switch profile(?: to| on)?|смени профиль на|сменить профиль на)[:\s]+["«']?([^"»'".,;]+)/i;

/** Where to look for the sidecar; first reachable wins and is remembered. */
function candidateUrls(ctx) {
  const saved = pluginStore(ctx).url;
  const envUrl = ctx.env.OLLAMA_URL || process.env.OLLAMA_URL || '';
  return [
    saved || null,
    envUrl || null,
    'http://ollama-local:11434',        // merged into the homelite compose project
    'http://host.docker.internal:11434', // core in a container, sidecar published on the host
    'http://localhost:11434',           // bare-metal ollama install
  ].filter(Boolean);
}

function pluginStore(ctx) {
  const store = ctx.sqlStore('settings');
  const legacy = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(ctx.dataDir, 'ollama.json'), 'utf8'));
    } catch { return null; }
  };
  if (store.get('settings') === undefined) {
    // pre-registry builds kept ollama.json in the data dir — import once and
    // drop the file (old format-1 backups restore it, so re-import on read)
    const data = legacy();
    if (data && typeof data === 'object' && Object.keys(data).length) {
      store.set('settings', data);
      fs.rmSync(path.join(ctx.dataDir, 'ollama.json'), { force: true });
    }
  }
  return store.get('settings') || { url: null, default: DEFAULT_MODEL, pulls: {} };
}

function writeStore(ctx, store) {
  ctx.sqlStore('settings').set('settings', store);
}

// ---- session & profile stores: live in the CENTRAL SQLite holai.db —
// rows `plugin-ollama-sessions` / `plugin-ollama-profiles`). Pre-DB builds kept
// JSON files in the data dir; first access migrates them and removes the file.

function sessionsStore(ctx) {
  const store = ctx.sqlStore('sessions');
  if (store.get('migrated') !== true) {
    try {
      const legacy = JSON.parse(fs.readFileSync(path.join(ctx.dataDir, 'sessions.json'), 'utf8'));
      if (legacy && typeof legacy === 'object' && Object.keys(legacy).length && !store.get('data')) {
        store.set('data', legacy);
        fs.rmSync(path.join(ctx.dataDir, 'sessions.json'), { force: true });
      }
    } catch { /* no legacy file — fine */ }
    store.set('migrated', true);
  }
  return store.get('data') || {};
}

function writeSessions(ctx, s) {
  ctx.sqlStore('sessions').set('data', s);
}

function profilesStore(ctx) {
  const store = ctx.sqlStore('profiles');
  if (store.get('migrated') !== true) {
    try {
      const legacy = JSON.parse(fs.readFileSync(path.join(ctx.dataDir, 'profiles.json'), 'utf8'));
      if (legacy && typeof legacy === 'object' && Object.keys(legacy).length && !store.get('data')) {
        store.set('data', legacy);
        fs.rmSync(path.join(ctx.dataDir, 'profiles.json'), { force: true });
      }
    } catch { /* no legacy file — fine */ }
    store.set('migrated', true);
  }
  return store.get('data') || {};
}

function writeProfiles(ctx, p) {
  ctx.sqlStore('profiles').set('data', p);
}

/** Profile id from its first words ("ancient poetic writer" → the slug). */
function profileIdOf(name) {
  return String(name).toLowerCase().trim().split(/\s+/).slice(0, 4).join('-').replace(/[^a-zа-я0-9\-]/gi, '') || 'default';
}

async function fetchJson(url, { method = 'GET', body, timeoutMs = 15000 } = {}) {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`ollama ${url.split('/api')[1] || url} -> ${res.status}: ${detail.slice(0, 160)}`);
  }
  return res;
}

/** Grounding line from the orbit plugin (place, local time, weather,
 *  holidays, birthdays) — EMPTY when the tool is not installed or fails.
 *  orbit caches the line itself (10 min TTL), so this stays cheap per turn. */
async function buildOrbitFacts(ctx) {
  try {
    const installed = ctx.listTools ? ctx.listTools().some((tl) => tl.name === 'orbit') : false;
    if (!installed || typeof ctx.callTool !== 'function') return '';
    const res = await ctx.callTool('orbit', { action: 'facts' });
    return res && res.success && res.data && res.data.facts ? res.data.facts : '';
  } catch {
    return '';
  }
}

/** Consume the NDJSON /api/pull stream; resolve when the pull is done. */
async function consumePull(res, ctx, model) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let lastPct = -10;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      let chunk;
      try { chunk = JSON.parse(line); } catch { continue; }
      const pct = chunk.total ? Math.round((chunk.completed || 0) * 100 / chunk.total) : null;
      if (chunk.error) throw new Error(`model pull failed: ${chunk.error}`);
      if (pct !== null && pct >= lastPct + 10) { // throttle: every ~10%
        ctx.publish('ollama.pull', { model, pct });
        ctx.logger.info(`pull ${model}: ${pct}%`);
        lastPct = pct;
      }
    }
  }
  ctx.publish('ollama.pull', { model, pct: 100 });
}

class OllamaPlugin {
  constructor() { /** model tag -> in-flight pull promise */ this.pullJobs = new Map(); }

  /** Persisted settings for the UI/status routes. */
  static storeOf(ctx) { return pluginStore(ctx); }

  /** Is an ollama HTTP server answering at url? */
  static async reachable(url, timeoutMs = 3000) {
    try {
      await fetchJson(`${url.replace(/\/+$/, '')}/api/tags`, { timeoutMs });
      return true;
    } catch {
      return false;
    }
  }

  /** Discover the URL: saved → env → known service names; returns null when none. */
  static async discoverUrl(ctx) {
    for (const url of candidateUrls(ctx)) {
      if (await OllamaPlugin.reachable(url)) return url;
    }
    return null;
  }

  /** Best-effort sidecar start for BARE-METAL cores (docker CLI on the host). */
  static async startOwnCompose(ctx) {
    const composeFile = path.join(__dirname, 'docker-compose.yml');
    return new Promise((resolve) => {
      const proc = spawn('docker', ['compose', '-f', composeFile, '-p', 'holai-ollama', 'up', '-d'], { stdio: 'ignore', timeout: 300000 });
      proc.on('error', () => resolve(false));   // no docker CLI (core container)
      proc.on('close', (code) => resolve(code === 0));
      setTimeout(() => { proc.kill(); resolve(false); }, 300000).unref();
    });
  }

  /** Make sure a server is answering; starts the sidecar when allowed. */
  static async ensure(ctx, { autostart = true } = {}) {
    const found = await OllamaPlugin.discoverUrl(ctx);
    if (found) {
      const store = pluginStore(ctx);
      if (store.url !== found) { store.url = found; writeStore(ctx, store); }
      return { ok: true, url: found };
    }
    if (autostart && (await OllamaPlugin.startOwnCompose(ctx))) {
      // give the container a moment to boot
      for (let i = 0; i < 20; i++) {
        if (await OllamaPlugin.reachable('http://localhost:11434', 1500)) {
          const url = 'http://localhost:11434';
          const store = pluginStore(ctx); store.url = url; writeStore(ctx, store);
          return { ok: true, url, started: true };
        }
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    return {
      ok: false,
      hint: 'no ollama server found — start the sidecar: docker compose -f server/plugins/ollama/docker-compose.yml up -d (or re-run setup; the installer merges this compose file into the stack)',
    };
  }

  static async listModels(url) {
    const res = await fetchJson(`${url}/api/tags`);
    const data = await res.json();
    return (data.models || []).map((m) => ({ name: m.name, size: m.size, modified: m.modified_at }));
  }

  /** Download a model (blocks until finished — the UI/agent call awaits). */
  static async pullModel(ctx, url, model) {
    ctx.publish('ollama.pull', { model, pct: 0 });
    const res = await fetchJson(`${url}/api/pull`, { method: 'POST', body: { model, stream: true }, timeoutMs: 3600000 });
    await consumePull(res, ctx, model);
    ctx.publish('ollama.pull', { model, status: 'done' });
    return true;
  }

  static async ensureModel(ctx, url, model) {
    const models = await OllamaPlugin.listModels(url);
    if (models.some((m) => m.name === model || m.name === `${model}:latest`)) return false; // already there
    await OllamaPlugin.pullModel(ctx, url, model); // blocking — events published meanwhile
    return true;
  }

  /** Load the model into VRAM and KEEP it there (keep_alive: -1 above has the
   *  same effect for real requests). Cheap: a prompt-less generate just loads
   *  weights and returns. On a small GPU this happens ONCE at startup instead
   *  of on the first voice turn (which used to stall for many seconds). */
  static async warm(ctx, url, model) {
    try {
      await fetchJson(`${url}/api/generate`, { method: 'POST', body: { model, prompt: '', keep_alive: -1 }, timeoutMs: 600000 });
      ctx.logger.info(`warm: ${model} is resident (VRAM)`);
    } catch (err) {
      ctx.logger.info(`warm skipped (non-fatal): ${err.message}`);
    }
  }

  /** Optional lifecycle hook — the core calls it fire-and-forget after load(). */
  warmup(ctx) {
    OllamaPlugin.ensure(ctx, { autostart: false })
      .then(async (state) => {
        if (!state.ok) return;
        const model = pluginStore(ctx).default || DEFAULT_MODEL;
        const have = (await OllamaPlugin.listModels(state.url))
          .some((m) => m.name === model || m.name === `${model}:latest`);
        if (have) await OllamaPlugin.warm(ctx, state.url, model);
      })
      .catch(() => {});
  }

  /** The tool. */
  async execute(args, ctx) {
    const action = args.action;
    if (action === 'ask') return this.ask(args.prompt, ctx);
    if (action === 'models') {
      const state = await OllamaPlugin.ensure(ctx);
      if (!state.ok) return { success: false, message: state.hint };
      const models = await OllamaPlugin.listModels(state.url);
      const store = pluginStore(ctx);
      return {
        success: true,
        data: { url: state.url, default: store.default, suggested: SUGGESTED_MODELS, models },
      };
    }
    if (action === 'install') {
      const model = (args.model || '').trim() || pluginStore(ctx).default;
      const state = await OllamaPlugin.ensure(ctx);
      if (!state.ok) return { success: false, message: state.hint };
      // no await in-flight job twice
      if (this.pullJobs.has(model)) {
        return { success: true, message: `"${model}" is already downloading` };
      }
      const job = OllamaPlugin.pullModel(ctx, state.url, model)
        .catch((err) => { ctx.publish('ollama.pull', { model, status: 'error', error: err.message }); throw err; })
        .finally(() => this.pullJobs.delete(model));
      this.pullJobs.set(model, job.catch(() => { }));
      return { success: true, message: `download of "${model}" started — the model appears in 'models' when finished (events ollama.pull show progress)` };
    }
    if (action === 'set') {
      const model = (args.model || '').trim();
      if (!model) throw new Error('action "set" requires a model name');
      const store = pluginStore(ctx);
      const state = await OllamaPlugin.ensure(ctx);
      if (state.ok) await OllamaPlugin.ensureModel(ctx, state.url, model); // pulls the chosen model on demand
      store.default = model;
      writeStore(ctx, store);
      return { success: true, message: `default model is now "${model}"${state.ok ? '' : ' (stored — server still down)'}` };
    }
    throw new Error(`unknown action "${action}"`);
  }

  /** ask action AND the host chat fallback. */
  async ask(prompt, ctx, meta = {}) {
    if (!prompt || !String(prompt).trim()) throw new Error('action "ask" requires a prompt');
    const state = await OllamaPlugin.ensure(ctx);
    if (!state.ok) return { success: false, message: state.hint };
    const store = pluginStore(ctx);
    const model = store.default || DEFAULT_MODEL;
    await OllamaPlugin.ensureModel(ctx, state.url, model); // first ask auto-installs the default (events published)
    // answer language: the PIPELINE-DETECTED language (meta.language, set
    // by chat/voice routes) names it explicitly; text heuristics are the
    // bare-metal/dev fallback
    const langCode = meta && meta.language && LANG_NAMES[meta.language] ? meta.language : null;
    const langName = (langCode && LANG_NAMES[langCode]) || languageHint(prompt);
    // GROUNDING: the bare model knows nothing about OUR home —
    // feed the few facts of the request context so questions like "which
    // language is set right now?" are answerable instead of "check the
    // settings". ctx.home is refreshed per request by the core.
    const home = ctx.home || {};
    const facts = [
      home.name ? `home name: "${home.name}"` : '',
      `today's date (UTC): ${new Date().toISOString().slice(0, 10)}`,
      `the user's current conversation language is ${langName}${langCode ? ` (code "${langCode}")` : ''}`,
      'this language setting is temporary (set by the "change language" command) unless the user says otherwise',
    ].filter(Boolean);
    // orbit plugin grounding (place/time/weather/holidays/birthdays) —
    // appended when the tool is installed so questions like "what's the
    // weather" are answered from real data without a tool hop
    facts.push(await buildOrbitFacts(ctx));
    const factsText = facts.filter(Boolean).join('; ');
    const answer = await (await fetchJson(`${state.url}/api/generate`, {
      method: 'POST',
      body: {
        model,
        prompt: `${String(prompt)}`,
        system: `You are the assistant of a smart home ("holai"). The user writes in ${langName} — answer STRICTLY in ${langName}. Facts about this home you can rely on: ${factsText}. When asked which language is currently set, answer with it — do not tell the user to check settings. Be short and factual.`,
        stream: false,
        // keep the model in VRAM: with a small GPU (e.g. 4 GB shared with the
        // STT container) a reload after 5 min idle killed every voice turn
        keep_alive: -1,
      },
      timeoutMs: 180000,
    })).json();
    const reply = String(answer.response || '').trim();
    return { success: true, data: { reply, model }, message: reply || `(empty model answer)` };
  }

  /**
   * Compaction: keeps the WHOLE request inside the model's context
   * window. When the history grows past HISTORY_BUDGET chars (or force=true,
   * the "/compact" command), the model summarizes everything except the
   * newest 2 messages; the summary rides as a system note. Never throws —
   * on any failure the history just stays as-is (the caller proceeds).
   * @returns true when the history was compacted
   */
  static async _compact(ctx, thread, url, model, langCode, force = false) {
    try {
      const chars = thread.messages.reduce((s, m) => s + String(m.content || '').length, 0);
      if (thread.messages.length <= 2 || (!force && chars < HISTORY_BUDGET)) return false;
      const old = thread.messages.slice(0, -2);
      const tail = thread.messages.slice(-2);
      const transcript = old
        .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${String(m.content).slice(0, 1200)}`)
        .join('\n')
        .slice(-10000); // summarize the NEWEST part of the old turns
      const langName = langCode ? LANG_NAMES[langCode] : 'the conversation language';
      const answer = await (await fetchJson(`${url}/api/generate`, {
        method: 'POST',
        body: {
          model,
          prompt: `Conversation to summarize:\n${transcript}\n\nReturn ONLY the summary text.`,
          system: `Summarize the conversation for an assistant who will CONTINUE it later. Preserve: stated facts, names, decisions, user preferences and any persona/style rule. Max ~120 words, written in ${langName}.`,
          stream: false,
          keep_alive: -1,
        },
        timeoutMs: 120000,
      })).json();
      const summary = String(answer.response || '').trim();
      if (!summary) return false;
      thread.messages = [
        { role: 'system', content: `Summary of the earlier conversation (auto-compacted): ${summary}` },
        ...tail,
      ];
      return true;
    } catch (err) {
      ctx.logger?.warn?.(`compact failed: ${err.message}`);
      return false;
    }
  }

  /** Host `chat(text)` fallback: fires whenever NO tool matched or the provider
   * failed. Unlike `ask` (plain completion for the admin page),
   *  this is a REAL tool loop: the host tool catalog is exposed to the model as
   *  function definitions (Ollama /api/chat tool calling, qwen3-class models),
   *  so e.g. a future websearch plugin becomes usable from the chat —
   *  "what's the weather in Berlin" → model calls the websearch tool →
   *  results feed back → grounded answer. Permission checks still apply
   * (plugin pseudouser). Max 3 model hops against loops. */
  async chat(text, ctx, meta = {}) {
    const state = await OllamaPlugin.ensure(ctx);
    if (!state.ok) return { reply: state.hint };
    const store = pluginStore(ctx);
    const model = store.default || DEFAULT_MODEL;
    await OllamaPlugin.ensureModel(ctx, state.url, model);

    const userId = String(meta && meta.userId ? meta.userId : 'guest');
    const raw = String(text || '').trim();
    // answer language: the pipeline language (meta.language) wins; text
    // heuristics are the bare-metal fallback (Try-it and internal calls)
    const hintByWord = { English: 'en', Russian: 'ru', Spanish: 'es', German: 'de', Polish: 'pl' };
    const heuristic = languageHint(raw);
    const langCode = meta.language && LANG_NAMES[meta.language] ? meta.language : (hintByWord[heuristic] || null);
    const langName = langCode ? LANG_NAMES[langCode] : heuristic;
    const replyCode = (langCode && PHRASES[langCode]) ? langCode : 'en';
    const say = (key, vars = {}) => {
      let s = (PHRASES[replyCode] || PHRASES.en)[key];
      for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, v == null ? '' : String(v));
      return s;
    };

    const sessions = sessionsStore(ctx);
    const userState = sessions[userId] || (sessions[userId] = { profile: 'default', threads: {} });
    if (!userState.profile) userState.profile = 'default';
    const profiles = profilesStore(ctx);
    const userProfile = (profiles[userId] || {})[userState.profile] || null;
    const thread = userState.threads[userState.profile] || (userState.threads[userState.profile] = { messages: [] });

    // ---- session-level commands BEFORE any model call -----------
    // meta-questions first: "what commands do you have", "how do I create a
    // profile" — the localized command list, deterministic (no model call)
    if (COMMANDS_RE.test(raw)) return { reply: say('PROFILES_HOW'), model, profile: userState.profile };

    const isProfile = PROFILE_RE.test(raw);
    if (isProfile || PROFILE_RESET_RE.test(raw) || FORGET_RE.test(raw) || COMPACT_RE.test(raw)) {
      if (COMPACT_RE.test(raw) && !isProfile) {
        const done = await OllamaPlugin._compact(ctx, thread, state.url, model, langCode, true);
        return done
          ? { reply: say('COMPACT_DONE'), model }
          : { reply: say('FORGOTTEN'), model }; // nothing to compact
      }
      if (FORGET_RE.test(raw) && !isProfile) {
        thread.messages = [];
        userState.threads[userState.profile] = thread;
        writeSessions(ctx, sessions);
        return { reply: say('FORGOTTEN'), model };
      }
      if (PROFILE_RESET_RE.test(raw) && !isProfile) {
        userState.profile = 'default';
        writeSessions(ctx, sessions);
        return { reply: say('PROFILE_RESET'), model };
      }
      if (isProfile) {
        const prompt = raw.replace(PROFILE_RE, '').trim() || raw;
        // "create profile" with NO instruction — answer the command list, don't
        // create a junk persona named "create profile"
        if (COMMANDS_BARE_RE.test(prompt.trim())) return { reply: say('PROFILES_HOW'), model };
        const id = profileIdOf(prompt.split(/[,.!?]/)[0] || prompt);
        const saved = Object.entries(profiles[userId] || {});
        // "/profile <existing name>" or "switch profile: X" = SWITCH; creating is only for NEW ids
        if (saved.some(([sid]) => sid === id)) {
          userState.profile = id; // the profile's thread (its context) stays
          writeSessions(ctx, sessions);
          return { reply: say('PROFILES_SWITCHED', { name: id }), model, profile: id };
        }
        profiles[userId] = profiles[userId] || {};
        profiles[userId][id] = { name: prompt.split(/[,.!?]/)[0].trim() || prompt, prompt, createdAt: new Date().toISOString() };
        // a new persona starts a FRESH context (the old thread belonged to the old persona)
        userState.profile = id;
        userState.threads[id] = { messages: [] };
        writeProfiles(ctx, profiles);
        writeSessions(ctx, sessions);
        return { reply: say('PROFILE_SET', { name: profiles[userId][id].name.slice(0, 40) }), model };
      }
    }

    // ---- profile list / switch commands -------------------------
    const profilesList = PROFILES_LIST_RE.test(raw) || PROFILES_LIST_RE_RU.test(raw);
    const switchMatch = raw.match(SWITCH_PROFILE_RE);
    const wantsCurrent = !profilesList && !switchMatch && PROFILES_CURRENT_RE.test(raw);
    if (profilesList || switchMatch || wantsCurrent) {
      const saved = Object.entries(profiles[userId] || {});
      if (wantsCurrent) {
        const active = saved.find(([id]) => id === userState.profile);
        const reply = active
          ? say('PROFILES_ACTIVE', { name: active[0], prompt: String(active[1].prompt).slice(0, 120) })
          : say('PROFILES_ACTIVE_DEFAULT');
        return { reply, model, profile: userState.profile };
      }
      if (profilesList && !switchMatch) {
        const reply = saved.length
          ? `${say('PROFILES_INTRO')}\n`
            + saved.map(([id, p]) => `• ${id} — ${String(p.prompt).split(/[,.!?]/)[0]}${id === userState.profile ? say('PROFILES_CURRENT') : ''}`).join('\n')
            + `\n${say('PROFILES_HINT')}`
          : say('PROFILES_NONE');
        return { reply, model, profile: userState.profile };
      }
      if (switchMatch) {
        const want = String(switchMatch[1] || '').trim().toLowerCase();
        const hit = saved.find(([id, p]) => id === want || String(p.name).toLowerCase().includes(want) || id.includes(want));
        if (!hit) {
          return { reply: say('PROFILES_NOT_FOUND', { name: want.slice(0, 40), list: saved.map(([id]) => id).join(', ') || '—' }), model };
        }
        userState.profile = hit[0]; // the profile's thread (its context) stays
        writeSessions(ctx, sessions);
        return { reply: say('PROFILES_SWITCHED', { name: hit[0] }), model, profile: hit[0] };
      }
    }

    // "give me the tool list": answered straight from the REAL catalog
    // (name — what it does, which information it provides); no model hop, so
    // no hallucinated entries — this list IS the catalog the user must address
    const wantsToolList = TOOL_LIST_RE.test(raw) || TOOL_LIST_RE_RU.test(raw)
      || TOOL_LIST_RE_ES.test(raw) || TOOL_LIST_RE_DE.test(raw) || TOOL_LIST_RE_PL.test(raw);
    if (wantsToolList) {
      const catalog = ctx.listTools ? ctx.listTools() : [];
      const reply = catalog.length
        ? `${say('TOOLS_INTRO')}\n`
          + catalog.map((tl) => {
            // the first sentence of the manifest description says what it does
            const what = (tl.description || '').split(/(?<=\.)\s/)[0].slice(0, 180);
            return `• ${tl.name} — ${what}`;
          }).join('\n')
        : say('NO_TOOLS');
      // a tool named IN the request gets the detail block: description +
      // parameters ("…и объясни что делает google_docs")
      const named = catalog.filter((tl) => tl.name && raw.toLowerCase().includes(tl.name.toLowerCase()));
      const detail = named.map((tl) => {
        const params = tl.parameters?.properties
          ? Object.entries(tl.parameters.properties)
              .map(([k, p]) => `${k}: ${(p.description || p.type || '').toString().slice(0, 120)}`)
              .join('; ')
          : '';
        return `${tl.name}: ${tl.description || ''}${params ? `\n  parameters — ${params}` : ''}`;
      }).join('\n');
      const tail = catalog.length ? `\n${say('TOOL_HINT')}` : '';
      // "what can you do?" is broader than tool-MANAGEMENT: also answer with
      // the session commands (profiles, forget, compact…)
      const capabilities = CAPABILITY_RE.test(raw) ? `\n\n${say('PROFILES_HOW')}` : '';
      return { reply: (named.length ? `${reply}\n\n${detail}` : reply) + tail + capabilities, model, profile: userState.profile };
    }

    // ---- "write to <doc> <text>" → google_docs save -------------
    // deterministic: title/text parsed locally, the DEFAULT account of
    // google_docs is used (never passed), the document is auto-created.
    // Only engages with the tool installed; otherwise the model answers.
    const writeIntent = parseWriteIntent(raw);
    if (writeIntent && (ctx.listTools ? ctx.listTools().some((tl) => tl.name === 'google_docs') : false)) {
      const result = await ctx.callTool('google_docs', { action: 'save', title: writeIntent.title, text: writeIntent.text });
      if (result?.success) {
        return {
          reply: say('DOC_SAVED', { title: writeIntent.title }) + (result.data?.url ? `\n${result.data.url}` : ''),
          model,
          profile: userState.profile,
        };
      }
      // failure → say exactly what happened (no model spin)
      return { reply: say('DOC_SAVED_FAIL', { error: String(result?.error || 'unknown error').slice(0, 200) }), model };
    }

    const home = ctx.home || {};
    const facts = [
      home.name ? `home name: "${home.name}"` : '',
      `today's date (UTC): ${new Date().toISOString().slice(0, 10)}`,
      `the user's current conversation language is ${langName}${langCode ? ` (code "${langCode}")` : ''}`,
    ].filter(Boolean);
    // orbit grounding (place/local time/weather/holidays/birthdays) rides
    // along when the plugin is installed — cached there for 10 minutes
    facts.push(await buildOrbitFacts(ctx));
    const factsText = facts.filter(Boolean).join('; ');

    // the catalog excludes this plugin's own tool (no recursion) — declared
    // BEFORE the system prompt that lists the exact callable names
    const hasOrbit = facts.length > 3;
    const tools = (ctx.listTools ? ctx.listTools() : [])
      .filter((tl) => tl.name !== 'ollama')
      .map((tl) => ({ type: 'function', function: { name: tl.name, description: tl.description, parameters: tl.parameters } }));
    const systemPersona = userProfile
      ? `The user's persona instruction (write in the style it describes): "${userProfile.prompt}"`
      : '';
    const systemBase = [
      `You are the assistant of a smart home ("holai"). The user writes in ${langName} — answer STRICTLY in ${langName}. Facts about this home you can rely on: ${factsText}. When asked which language is currently set, answer with it directly — NO tool call.`,
      tools.length ? `Tool calling rules: the only callable tools are exactly these names: ${tools.map((tl) => tl.function.name).join(', ')}. Call a tool ONLY when the request clearly needs external data or an action (e.g. creating documents, recording data, setting alarms or reminders, importing birthday lists). NEVER call a tool for questions answerable from the facts above. If a tool call fails, apologise briefly and describe the error exactly as returned.` : '',
      hasOrbit
        ? 'Questions about the weather, the local time, public holidays, alarms or the birthdays of people of THIS home are answered from the facts above — NO tool call for those. The facts describe only THIS home: for famous people, history or any general knowledge answer from your own knowledge instead (their birthdays are NOT in the facts).'
        : 'You know nothing about real-time facts like weather, news or search — for those you MUST use a tool when one is available. Be short and factual.',
    ].filter(Boolean).join(' ');
    const system = systemPersona ? `${systemPersona} ${systemBase}` : systemBase;

    // the saved history rides along (fresh context per profile); compaction
    // keeps the request inside the model's context window
    await OllamaPlugin._compact(ctx, thread, state.url, model, langCode, false);
    const body = {
      model,
      stream: false,
      // keep the model resident in VRAM (see the /api/generate note above) —
      // otherwise ollama unloads after ~5 idle minutes and EVERY voice turn
      // waits for a full model load on a small GPU
      keep_alive: -1,
      // NB: tool-call-done interim messages stay ONLY in this request body —
      // the history keeps user/assistant text pairs
      messages: [{ role: 'system', content: system }, ...thread.messages, { role: 'user', content: raw }],
    };
    if (tools.length) body.tools = tools;

    // one model round-trip with an overridden system prompt — used for the
    // no-persona / minimal retries below
    const askModel = async (sysContent, withThread = true) => {
      const r = await fetchJson(`${state.url}/api/chat`, {
        method: 'POST',
        body: {
          ...body,
          tools: undefined,
          messages: [
            { role: 'system', content: sysContent },
            ...(withThread ? thread.messages : []),
            { role: 'user', content: raw },
          ],
        },
        timeoutMs: 180000,
      });
      return String((await r.json())?.message?.content || '').trim();
    };
    // last resort when even the plain retry comes back empty: a MINIMAL
    // prompt with no facts and no thread history (a poisoned/oversized
    // thread must not make the assistant mute — the bare question works,
    // the direct probe proves it)
    const MINIMAL_SYSTEM = `You are the assistant of a smart home. The user writes in ${langName} — answer STRICTLY in ${langName}. Be short and factual.`;

    for (let hop = 0; hop < HOP_LIMIT; hop++) {
      const answer = await (await fetchJson(`${state.url}/api/chat`, { method: 'POST', body, timeoutMs: 180000 })).json();
      const msg = answer?.message || {};
      const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls.slice(0, 4) : [];
      if (!calls.length) {
        let reply = String(msg.content || '').trim();
        if (!reply && systemPersona) {
          // a persona must never KILL an answer: the same request is retried
          // without the persona line — general knowledge ("birthday
          // Pushkin") must still be answered under an active profile
          reply = await askModel(systemBase);
        }
        if (!reply) reply = await askModel(MINIMAL_SYSTEM, false);
        // empty answers never enter the thread (they would poison the next
        // turns with a broken user/assistant pair)
        if (reply) thread.messages.push({ role: 'user', content: raw.slice(0, 4000) }, { role: 'assistant', content: reply.slice(0, 4000) });
        writeSessions(ctx, sessions);
        return { reply, model, profile: userState.profile };
      }
      // run what the model asked for and hand the results back
      body.messages.push(msg);
      for (const call of calls) {
        const name = call?.function?.name;
        let result;
        try {
          result = ctx.callTool ? await ctx.callTool(name, call.function?.arguments || {}) : { success: false, error: 'tool call unavailable' };
        } catch (err) {
          result = { success: false, error: err.message };
        }
        body.messages.push({ role: 'tool', content: JSON.stringify(result).slice(0, 4000) });
      }
    }
    // too many hops — force a final content-only answer
    delete body.tools;
    const last = await (await fetchJson(`${state.url}/api/chat`, { method: 'POST', body, timeoutMs: 180000 })).json().catch(() => ({}));
    let finalReply = String(last?.message?.content || '').trim();
    if (!finalReply && systemPersona) finalReply = await askModel(systemBase); // persona must not kill the answer
    if (!finalReply) finalReply = await askModel(MINIMAL_SYSTEM, false);
    if (finalReply) thread.messages.push({ role: 'user', content: raw.slice(0, 4000) }, { role: 'assistant', content: finalReply.slice(0, 4000) });
    writeSessions(ctx, sessions);
    return { reply: finalReply, model, profile: userState.profile };
  }

  routes(ctx) {
    return [
      { method: 'GET', path: '/status', role: 'user', handler: async (req, res) => {
        const store = pluginStore(ctx);
        const url = await OllamaPlugin.discoverUrl(ctx);
        let server = null;
        if (url) {
          try { server = { url, models: await OllamaPlugin.listModels(url) }; } catch (err) { server = { url, error: err.message }; }
        }
        res.json({
          server,
          default: store.default,
          suggested: SUGGESTED_MODELS,
          pulling: [...this.pullJobs.keys()],
          hint: server
            ? null
            : 'no ollama server yet — start the sidecar (the installer merges this plugin compose into the stack) or: docker compose -f server/plugins/ollama/docker-compose.yml up -d',
        });
      } },

      // trigger/await a model download (FIRES the pull; poll status/models)
      { method: 'POST', path: '/model', role: 'admin', handler: async (req, res) => {
        const model = String(req.body?.model || '').trim();
        if (!model) return res.status(400).json({ error: 'model name is required, e.g. "qwen3:1.7b"' });
        const state = await OllamaPlugin.ensure(ctx);
        if (!state.ok) return res.status(503).json({ error: 'ollama is not up', hint: state.hint });
        if (this.pullJobs.has(model)) return res.json({ ok: true, already: true, model });
        const job = OllamaPlugin.pullModel(ctx, state.url, model)
          .catch((err) => { ctx.publish('ollama.pull', { model, status: 'error', error: err.message }); return { error: err.message }; })
          .finally(() => this.pullJobs.delete(model));
        this.pullJobs.set(model, job);
        res.json({ ok: true, model });
      } },

      // wait for the in-flight pull (UI polling loop) or validate nothing
      { method: 'GET', path: '/pulling', role: 'admin', handler: (req, res) => res.json({ pulling: [...this.pullJobs.keys()] }) },

      { method: 'PUT', path: '/default', role: 'admin', handler: async (req, res) => {
        const model = String(req.body?.model || '').trim();
        if (!model) return res.status(400).json({ error: 'model name is required' });
        const store = pluginStore(ctx);
        const state = await OllamaPlugin.ensure(ctx);
        if (state.ok) await OllamaPlugin.ensureModel(ctx, state.url, model);
        store.default = model;
        writeStore(ctx, store);
        res.json({ ok: true, default: model });
      } },

      // what the CURRENT user's ollama session looks like (profile + memory size)
      { method: 'GET', path: '/session', role: 'user', handler: (req, res) => {
        const sessions = sessionsStore(ctx);
        const profiles = profilesStore(ctx);
        const st = sessions[String(req.user?.id || 'guest')] || { profile: 'default', threads: {} };
        const prof = (profiles[String(req.user?.id || 'guest')] || {})[st.profile] || null;
        const thread = st.threads[st.profile] || { messages: [] };
        res.json({
          profile: st.profile,
          profileName: prof?.name || 'default',
          profilePrompt: prof?.prompt || null,
          turns: thread.messages.filter((m) => m.role === 'user').length,
          historyChars: thread.messages.reduce((s, m) => s + String(m.content || '').length, 0),
          budget: HISTORY_BUDGET,
          profiles: Object.entries(profiles[String(req.user?.id || 'guest')] || {})
            .map(([id, p]) => ({ id, name: p.name, createdAt: p.createdAt })),
        });
      } },

      // forget the whole conversation (same as the spoken "forget everything")
      { method: 'POST', path: '/session/clear', role: 'user', handler: (req, res) => {
        const sessions = sessionsStore(ctx);
        const key = String(req.user?.id || 'guest');
        const st = sessions[key] || { profile: 'default', threads: {} };
        st.threads = { [st.profile]: { messages: [] } };
        sessions[key] = st;
        writeSessions(ctx, sessions);
        res.json({ ok: true, profile: st.profile });
      } },

      // try a manual prompt from the admin page
      { method: 'POST', path: '/chat', role: 'user', handler: async (req, res) => {
        const text = String(req.body?.text || '').trim();
        if (!text) return res.status(400).json({ error: 'text is required' });
        res.json(await this.chat(text, ctx));
      } },
    ];
  }
}

module.exports = new OllamaPlugin();
