const { tts } = require('../config');
const { HttpError } = require('../core/HttpError');

/**
 * Voice-text sanitization: the LLM answers (e.g. the ollama fallback with * ** *)
 * arrive as Markdown — piper would READ the markup characters aloud ("asterisk
 * asterisk..."). Strips the speech-meaningless markup here, once, so both the
 * /chat and /voice pipelines speak clean text while the client keeps the
 * original (still-marked-up) reply in the UI.
 */
function spoken(text) {
  return String(text == null ? '' : text)
    .replaceAll('**', '')
    .replaceAll('__', '')
    .replaceAll('~~', '')
    .replaceAll('`', '')
    .replaceAll('*', '')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/[ \t]+([.,!?;:())/\\])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * Client for the piper TTS container (pipeline step 5).
 * `voice` selects a per-language model: sent in the JSON body (piper1-gpl
 * /synthesize API) and as a `?voice=` query parameter (older piper servers) —
 * the core maps a detected STT language (e.g. "de") to a voice
 * (e.g. "de_DE-thorsten-medium") through GET/PUT /api/v1/settings/speech.
 */
async function synthesize(text, voice = null) {
  const url = new URL(tts.path, tts.baseUrl.endsWith('/') ? tts.baseUrl : `${tts.baseUrl}/`);
  if (voice) url.searchParams.set('voice', voice);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(voice ? { text: spoken(text), voice } : { text: spoken(text) }),
      signal: AbortSignal.timeout(tts.timeoutMs),
    });
  } catch (err) {
    throw new HttpError(502, `TTS service unreachable at ${tts.baseUrl} (${err.message})`);
  }
  if (!res.ok) throw new HttpError(502, `TTS service error: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

module.exports = { synthesize, spoken };
