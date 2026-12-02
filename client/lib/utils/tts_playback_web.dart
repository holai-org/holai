// just_audio's web streaming API (StreamAudioSource/StreamAudioResponse) is
// still experimental — the only streaming path for TTS playback on the web.
// ignore_for_file: experimental_member_use
import 'dart:typed_data';

import 'package:just_audio/just_audio.dart';

/// TTS wav playback on the web: just_audio loads [StreamAudioSource]s as an
/// in-memory data url.
class BytesAudioSourceTts extends StreamAudioSource {
  BytesAudioSourceTts(this.bytes);

  final Uint8List bytes;

  @override
  Future<StreamAudioResponse> request([int? start, int? end]) async {
    return StreamAudioResponse(
      sourceLength: bytes.length,
      contentLength: bytes.length,
      contentType: 'audio/wav',
      offset: start ?? 0,
      stream: Stream.value(bytes.sublist(start ?? 0, end ?? bytes.length)),
    );
  }
}

Future<AudioSource> ttsSource(Uint8List bytes) async => BytesAudioSourceTts(bytes);
