/**
 * Multi-language speech helper. Maps a language code detected by STT to the
 * piper voice configured for it (settings "speech" → "ttsVoices", editable
 * via GET/PUT /api/v1/settings/speech). Empty map / unknown language → null,
 * which keeps the piper startup (default) voice.
 */
function voiceForLanguage(settingsStore, language) {
  const speech = (settingsStore && settingsStore.get('speech')) || {};
  const voices = speech.ttsVoices || {};
  if (!language) return null;
  const key = String(language).toLowerCase();
  if (voices[key]) return voices[key];
  // try the base language ("en_US" → "en")
  const base = key.split(/[-_]/)[0];
  return voices[base] || null;
}

/** Normalized speech settings shape (never stored partial). */
function speechSettings(settingsStore) {
  const speech = (settingsStore && settingsStore.get('speech')) || {};
  return {
    sttLanguage: speech.sttLanguage || 'auto',
    ttsVoices: speech.ttsVoices || {},
  };
}

module.exports = { voiceForLanguage, speechSettings };
