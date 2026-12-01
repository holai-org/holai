/// Player source for TTS wav bytes: temp file on io platforms, in-memory
/// data source on the web. [AudioSource.uri] does not handle byte arrays and
/// just_audio has no AudioSource.bytes, so this is the shared adapter.
export 'tts_playback_io.dart' if (dart.library.js_interop) 'tts_playback_web.dart';
