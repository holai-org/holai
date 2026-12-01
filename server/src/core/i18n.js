/**
 * Server i18n: every text the server RETURNS to a person —
 * agent replies, service messages ("Done", "Sorry: …") and spoken answers —
 * is produced in the language of the question.
 *
 * Rules:
 * - the request may carry an explicit `language` (BCP-47-ish, e.g. "de"); if
 *   absent, the language is detected from the question text (script + stopword
 *   heuristics — good enough for at least "which scripts does this question use").
 * - translation is a lookup: full catalog → catalog['en'] → the key itself
 *   (so tools/plugins returning free-form English still work, they just stay
 *   untranslated until they adopt ctx i18n).
 * - plugins (docs/plugins-api.md): tool messages may include a language-agnostic
 *   wording today; when more i18n is needed use ctx: publish stays as is and
 *   the server wraps THEIR message with localized prefixes.
 */

const CATALOG = {
  en: {
    DID_NOT_UNDERSTAND: 'I did not understand that.',
    NO_TOOL: 'Sorry, I could not match your request to any available tool.',
    DONE: 'Done.',
    SORRY_ERROR: 'Sorry: {error}',
    TOOL_FAILED: 'The tool "{tool}" failed: {error}',
    DICTATION_STARTED: 'Dictation started. Say the wake word again or press stop to finish.',
    DICTATION_SAVED_MESSAGE: 'Dictation saved: {minutes} minutes. The recording is in the conversation.',
    DICTATION_SAVED_DOCS: 'Dictation of {minutes} minutes written to the Google Doc "{doc}".',
    DICTATION_SAVED_OBSIDIAN: 'Dictation of {minutes} minutes appended to the note "{doc}".',
    DICTATION_SAVED_FAILED: 'The dictation ({minutes} min) could not be delivered ({error}) — the text is kept in the conversation.',
    DICTATION_CAP: 'Dictation limit of {minutes} minutes reached — the dictation is finalized.',
  },
  ru: {
    DID_NOT_UNDERSTAND: 'Я не понял это.',
    NO_TOOL: 'Простите, я не нашёл подходящего инструмента для вашего запроса.',
    DONE: 'Готово.',
    SORRY_ERROR: 'Извините: {error}',
    TOOL_FAILED: 'Инструмент «{tool}» не сработал: {error}',
    DICTATION_STARTED: 'Диктовка началась. Скажите слово пробуждения ещё раз или нажмите стоп, чтобы закончить.',
    DICTATION_SAVED_MESSAGE: 'Диктовка сохранена: {minutes} мин. Запись — в разговоре.',
    DICTATION_SAVED_DOCS: 'Диктовка на {minutes} мин записана в Google-документ «{doc}».',
    DICTATION_SAVED_OBSIDIAN: 'Диктовка на {minutes} мин добавлена в заметку «{doc}».',
    DICTATION_SAVED_FAILED: 'Диктовку ({minutes} мин) не удалось доставить ({error}) — текст сохранён в разговоре.',
    DICTATION_CAP: 'Достигнут предел диктовки в {minutes} минут — диктовка завершена.',
  },
  es: {
    DID_NOT_UNDERSTAND: 'No lo entendí.',
    NO_TOOL: 'Lo siento, no encontré ninguna herramienta para tu solicitud.',
    DONE: 'Hecho.',
    SORRY_ERROR: 'Lo siento: {error}',
    TOOL_FAILED: 'La herramienta «{tool}» falló: {error}',
    DICTATION_STARTED: 'Dictado iniciado. Di la palabra de activación de nuevo o pulsa parar para terminar.',
    DICTATION_SAVED_MESSAGE: 'Dictado guardado: {minutes} minutos. La grabación está en la conversación.',
    DICTATION_SAVED_DOCS: 'Dictado de {minutes} minutos escrito en el documento de Google "{doc}".',
    DICTATION_SAVED_OBSIDIAN: 'Dictado de {minutes} minutos añadido a la nota "{doc}".',
    DICTATION_SAVED_FAILED: 'El dictado ({minutes} min) no se pudo entregar ({error}) — el texto queda en la conversación.',
    DICTATION_CAP: 'Límite de dictado de {minutes} minutos alcanzado — el dictado se finaliza.',
  },
  de: {
    DID_NOT_UNDERSTAND: 'Das habe ich nicht verstanden.',
    NO_TOOL: 'Entschuldigung, ich habe kein passendes Werkzeug für deine Anfrage gefunden.',
    DONE: 'Erledigt.',
    SORRY_ERROR: 'Sorry: {error}',
    TOOL_FAILED: 'Das Werkzeug „{tool}“ ist gescheitert: {error}',
    DICTATION_STARTED: 'Diktat gestartet. Sage das Weckwort erneut oder drücke Stopp, um zu beenden.',
    DICTATION_SAVED_MESSAGE: 'Diktat gespeichert: {minutes} Minuten. Die Aufnahme liegt im Gespräch.',
    DICTATION_SAVED_DOCS: 'Diktat von {minutes} Minuten in das Google-Dokument „{doc}“ geschrieben.',
    DICTATION_SAVED_OBSIDIAN: 'Diktat von {minutes} Minuten an die Notiz „{doc}“ angehängt.',
    DICTATION_SAVED_FAILED: 'Das Diktat ({minutes} Min) konnte nicht zugestellt werden ({error}) — der Text bleibt im Gespräch.',
    DICTATION_CAP: 'Diktat-Limit von {minutes} Minuten erreicht — das Diktat wird abgeschlossen.',
  },
  pl: {
    DID_NOT_UNDERSTAND: 'Nie zrozumiałem tego.',
    NO_TOOL: 'Przepraszam, nie znalazłem narzędzia dla twojej prośby.',
    DONE: 'Gotowe.',
    SORRY_ERROR: 'Przepraszam: {error}',
    TOOL_FAILED: 'Narzędzie „{tool}“ nie zadziałało: {error}',
    DICTATION_STARTED: 'Dyktowanie rozpoczęte. Powierz słowo aktywacji jeszcze raz albo naciśnij stop, aby zakończyć.',
    DICTATION_SAVED_MESSAGE: 'Dyktowanie zapisane: {minutes} min. Nagranie jest w rozmowie.',
    DICTATION_SAVED_DOCS: 'Dyktowanie ({minutes} min) zapisano w dokumencie Google „{doc}”.',
    DICTATION_SAVED_OBSIDIAN: 'Dyktowanie ({minutes} min) dodano do notatki „{doc}”.',
    DICTATION_SAVED_FAILED: 'Nie udało się dostarczyć dyktowania ({minutes} min) ({error}) — tekst pozostał w rozmowie.',
    DICTATION_CAP: 'Osiągnięto limit dyktowania ({minutes} min) — dyktowanie zostało zakończone.',
  },
  fr: {
    DID_NOT_UNDERSTAND: "Je n'ai pas compris.",
    NO_TOOL: "Désolé, je n'ai trouvé aucun outil correspondant à votre demande.",
    DONE: 'C’est fait.',
    SORRY_ERROR: 'Désolé : {error}',
    TOOL_FAILED: 'L’outil « {tool} » a échoué : {error}',
    DICTATION_STARTED: 'Dictée lancée. Redites le mot d’éveil ou appuyez sur stop pour terminer.',
    DICTATION_SAVED_MESSAGE: 'Dictée enregistrée : {minutes} minutes. L’enregistrement est dans la conversation.',
    DICTATION_SAVED_DOCS: 'Dictée de {minutes} minutes écrite dans le document Google « {doc} ».',
    DICTATION_SAVED_OBSIDIAN: 'Dictée de {minutes} minutes ajoutée à la note « {doc} ».',
    DICTATION_SAVED_FAILED: 'La dictée ({minutes} min) n’a pas pu être livrée ({error}) — le texte reste dans la conversation.',
    DICTATION_CAP: 'Limite de dictée de {minutes} minutes atteinte — la dictée est finalisée.',
  },
  nl: {
    DID_NOT_UNDERSTAND: 'Dat heb ik niet begrepen.',
    NO_TOOL: 'Sorry, ik heb geen geschikte tool gevonden voor je verzoek.',
    DONE: 'Klaar.',
    SORRY_ERROR: 'Sorry: {error}',
    TOOL_FAILED: 'De tool “{tool}” is mislukt: {error}',
    DICTATION_STARTED: 'Dictaat gestart. Zeg het wekwoord opnieuw of druk op stop om te eindigen.',
    DICTATION_SAVED_MESSAGE: 'Dictaat opgeslagen: {minutes} minuten. De opname staat in het gesprek.',
    DICTATION_SAVED_DOCS: 'Dictaat van {minutes} minuten geschreven naar het Google-document “{doc}”.',
    DICTATION_SAVED_OBSIDIAN: 'Dictaat van {minutes} minuten toegevoegd aan de notitie “{doc}”.',
    DICTATION_SAVED_FAILED: 'Het dictaat ({minutes} min) kon niet worden afgeleverd ({error}) — de tekst blijft in het gesprek.',
    DICTATION_CAP: 'Dictaatlimiet van {minutes} minuten bereikt — het dictaat wordt afgerond.',
  },
};

/** confirmations of the "change language" command — each spoken in
 *  its own (the NEW) language, so no names/variables are needed. */
const LANGUAGE_SET = {
  en: 'From now on I answer in English.',
  ru: 'Теперь отвечаю по-русски.',
  es: 'De ahora en adelante respondo en español.',
  de: 'Von jetzt an antworte ich auf Deutsch.',
  pl: 'Od teraz odpowiadam po polsku.',
  fr: 'Désormais je réponds en français.',
  nl: 'Vanaf nu antwoord ik in het Nederlands.',
};
const LANGUAGE_AUTO = {
  en: 'Back to automatic language detection.',
  ru: 'Снова автоматическое определение языка.',
  es: 'De nuevo detección automática del idioma.',
  de: 'Wieder automatische Spracherkennung.',
  pl: 'Ponownie automatyczne wykrywanie języka.',
  fr: 'Retour à la détection automatique de la langue.',
  nl: 'Weer automatische taaldetectie.',
};
const LANGUAGE_UNKNOWN = {
  en: "I didn't recognize that language — the language is unchanged.",
  ru: 'Я не распознал этот язык — язык остался прежним.',
  es: 'No reconocí ese idioma — el idioma no cambió.',
  de: 'Ich habe diese Sprache nicht erkannt — die Sprache blieb gleich.',
  pl: 'Nie rozpoznałem tego języka — język bez zmian.',
  fr: "Je n'ai pas reconnu cette langue — la langue reste inchangée.",
  nl: 'Ik heb die taal niet herkend — de taal blijft ongewijzigd.',
};

/** confirmations of the dynamic-provider command ("for response use
 *  openrouter") — spoken in the CURRENT pipeline language. */
const PROVIDER_SET = {
  en: 'From now on I answer via {provider}.',
  ru: 'Теперь отвечаю через {provider}.',
  es: 'De ahora en adelante respondo vía {provider}.',
  de: 'Von jetzt an antworte ich über {provider}.',
  pl: 'Od teraz odpowiadam przez {provider}.',
  fr: 'Désormais je réponds via {provider}.',
  nl: 'Vanaf nu antwoord ik via {provider}.',
};
const PROVIDER_DEFAULT = {
  en: 'Back to the default provider.',
  ru: 'Снова провайдер по умолчанию.',
  es: 'De nuevo el proveedor predeterminado.',
  de: 'Wieder der Standard-Provider.',
  pl: 'Ponownie domyślny provider.',
  fr: 'Retour au fournisseur par défaut.',
  nl: 'Weer de standaardprovider.',
};
const PROVIDER_UNKNOWN = {
  en: 'The provider "{provider}" is not configured in the settings — nothing changed.',
  ru: 'Провайдер «{provider}» не настроен — ничего не изменилось.',
  es: 'El proveedor «{provider}» no está configurado — nada cambió.',
  de: 'Der Provider „{provider}“ ist nicht konfiguriert — nichts geändert.',
  pl: 'Provider „{provider}" nie jest skonfigurowany — bez zmian.',
  fr: 'Le fournisseur « {provider} » n’est pas configuré — rien n’a changé.',
  nl: 'De provider “{provider}” is niet geconfigureerd — niets gewijzigd.',
};

const RU_CLUSTERS = /[а-яё]/i;
const FR_HINT = /[àâçéèêëîïôùûœ]/i;
const ES_HINT = /[áéíóúñü¿¡]/i;
const DE_HINT = /[äöüß]/i;
const PL_HINT = /[ąćęłńóśźż]/i;

/** Question language: explicit wins; else script/stopword heuristics; default en. */
function detectLanguage(text, explicit = null) {
  if (explicit) {
    const base = String(explicit).toLowerCase().split(/[-_]/)[0];
    if (CATALOG[base]) return base;
  }
  const s = String(text || '');
  if (RU_CLUSTERS.test(s)) return 'ru';
  // stopword disambiguation for latin languages
  const words = s.toLowerCase();
  const has = (arr) => arr.some((w) => words.includes(` ${w} `) || words.includes(`${w} `));
  if (PL_HINT.test(s) || has(['jest', 'proszę', 'gdzie', 'kiedy', 'chyba', 'dodaj', 'wyłącz', 'włącz'])) return 'pl';
  if (FR_HINT.test(s) || has(['allume', 'éteins', 'merci', 's’il', "s'il", 'svp'])) return 'fr';
  if (DE_HINT.test(s) || has(['bitte', 'schalte', 'lampe', 'küche', 'ndřej', 'zimmer'])) return 'de';
  if (ES_HINT.test(s) || has(['enciende', 'apaga', 'gracias', 'donde', ' cuando', 'por favor'])) return 'es';
  if (has(['gaan', 'zet de', 'doe de', 'lamp', 'keuken', 'alstublieft', 'waar is', 'wanneer', 'bedankt'])) return 'nl';
  return 'en';
}

/** t(lang, 'NO_TOOL', { error: … }) — full catalog → en → the key itself. */
function t(lang, key, vars = {}) {
  const table = CATALOG[String(lang).toLowerCase()] || CATALOG.en;
  let out = table[key] ?? CATALOG.en[key] ?? key;
  for (const [k, v] of Object.entries(vars)) {
    out = out.replaceAll(`{${k}}`, v == null ? '' : String(v));
  }
  return out;
}

module.exports = { CATALOG, detectLanguage, t, LANGUAGE_SET, LANGUAGE_AUTO, LANGUAGE_UNKNOWN, PROVIDER_SET, PROVIDER_DEFAULT, PROVIDER_UNKNOWN };
module.exports.t = t;
