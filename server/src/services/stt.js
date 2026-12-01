const { stt } = require('../config');
const { HttpError } = require('../core/HttpError');

/**
 * Client for the faster-whisper container (pipeline step 2).
 *
 * Multi-language support: when detection is enabled (default) the wav is sent
 * to the OpenAI-compatible `/v1/audio/transcriptions` endpoint with
 * `response_format=verbose_json`, which returns the detected language code
 * together with the text. If that endpoint is unavailable the plain `/asr`
 * path is used (text only, language null).
 */
async function transcribe(wavBuffer, { languageHint = null, timeoutMs = null } = {}) {
  // remember WHY the primary attempt failed so the error surfaced to the
  // caller is the real cause — the legacy /asr fallback often does not exist
  // (Speaches) and would only mask it with a misleading 404
  const signal = AbortSignal.timeout(timeoutMs || stt.timeoutMs);
  let primaryError = null;
  if (stt.detectLanguage) {
    try {
      const form = new FormData();
      form.append('file', new Blob([wavBuffer], { type: 'audio/wav' }), 'speech.wav');
      form.append('model', stt.model); // required by the OpenAI/Speaches API
      form.append('response_format', 'verbose_json');
      // Speaches (FastAPI) reads `language` from the FORM body — a query
      // parameter is silently ignored, so the hint goes into the form
      if (languageHint && languageHint !== 'auto') form.append('language', languageHint);
      const res = await fetch(`${stt.baseUrl}${stt.transcriptionsPath}`, {
        method: 'POST',
        body: form,
        signal,
      });
      if (res.ok) {
        const contentType = res.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
          const data = await res.json();
          const text = String(data.text || '').trim();
          if (text) return { text, language: data.language || null };
        }
        primaryError = new HttpError(502, 'STT returned an empty transcript');
      } else {
        primaryError = new HttpError(502, `STT service error: HTTP ${res.status}`);
      }
    } catch (err) {
      primaryError = new HttpError(
        502, `STT service unreachable at ${stt.baseUrl} (${err.message})`
      );
    }
  }

  const form = new FormData();
  form.append('audio_file', new Blob([wavBuffer], { type: 'audio/wav' }), 'speech.wav');
  const path = addLanguageHint(stt.asrPath, languageHint);
  let res;
  try {
    res = await fetch(`${stt.baseUrl}${path}`, {
      method: 'POST',
      body: form,
      signal,
    });
  } catch (err) {
    throw primaryError || new HttpError(
      502, `STT service unreachable at ${stt.baseUrl} (${err.message})`
    );
  }
  if (!res.ok) {
    throw primaryError || new HttpError(502, `STT service error: HTTP ${res.status}`);
  }
  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : { text: await res.text() };
  return { text: String(data.text || '').trim(), language: null };
}

/** A fixed language (settings "sttLanguage" ≠ auto) is passed as a query hint. */
function addLanguageHint(path, languageHint) {
  if (!languageHint || languageHint === 'auto') return path;
  return `${path}${path.includes('?') ? '&' : '?'}language=${encodeURIComponent(languageHint)}`;
}

module.exports = { transcribe };
