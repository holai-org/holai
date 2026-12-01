/**
 * The dictation command — spoken start of a long dictation session.
 *
 * Dictation is DATA, not a command: the user speaks for minutes or hours
 * and the transcript is delivered to a target (conversation feed, Google
 * Doc, Obsidian note) instead of going through the agent. The start phrase
 * is matched BEFORE the agent (same slot as the language/provider commands);
 * the dictation ENDS with the wake word (speaker) or the stop button
 * (client), so there is no stop phrase here.
 */

const STEMS = [
  // language-agnostic stems — a dictation keyword is distinctive enough
  // that one list across languages stays unambiguous
  'диктовк', 'диктую', 'диктовать',
  'dictation', 'dictating', 'dictate',
  'dictado', 'dictar', 'dictaré',
  'diktat', 'diktier',
  'dyktowan', 'dyktuj',
  'dictée', 'dictee', 'dicter',
  'dictaat', 'dicteer',
];

const OBSIDIAN_HINTS = ['obsidian', 'обсидиан', 'заметк', 'note'];
const DOCS_HINTS = ['документ', 'document', 'google', 'докс', 'гугл'];

/** Normalize: lowercase, strip punctuation except the letters. */
function norm(text) {
  return String(text || '').toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ');
}

/** transcript → { target: 'message'|'docs'|'obsidian' } | null.
 *  The target rides in the phrase ("dictation to my document"); the
 *  document/note NAME is chosen in the client UI or the default is used. */
function matchDictationStart(transcript) {
  const s = norm(transcript);
  if (!STEMS.some((stem) => s.includes(stem))) return null;
  if (OBSIDIAN_HINTS.some((h) => s.includes(h))) return { target: 'obsidian' };
  if (DOCS_HINTS.some((h) => s.includes(h))) return { target: 'docs' };
  return { target: 'message' };
}

module.exports = { matchDictationStart };
