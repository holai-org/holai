import 'dart:io';
import 'dart:typed_data';

import 'package:just_audio/just_audio.dart';
import 'package:path_provider/path_provider.dart';

/// TTS wav playback on io platforms: write the bytes to a temp file and let
/// the player open it by uri — the regular, well-supported just_audio path.
Future<AudioSource> ttsSource(Uint8List bytes) async {
  final dir = await getTemporaryDirectory();
  final file = File('${dir.path}/tts-reply.wav');
  await file.writeAsBytes(bytes, flush: true);
  return AudioSource.uri(file.uri);
}
