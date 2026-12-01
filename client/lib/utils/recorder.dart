
import 'package:flutter/foundation.dart';
import 'package:path_provider/path_provider.dart';
import 'package:record/record.dart';

import 'audio_bytes.dart';
import '../api/holai_api.dart';

/// Voice recording (pipeline step 1): wav, 16 kHz, mono — the format the
/// holai pipeline expects. Works on Android/iOS (mic permission) and web
/// (browser mic), converting to the same wav format client-side.
class VoiceRecorder {
  final AudioRecorder _recorder = AudioRecorder();
  bool _recording = false;

  bool get isRecording => _recording;

  Future<bool> _permissionGranted() async {
    try {
      final dynamic result = await _recorder.hasPermission();
      if (result is bool) return result;
      return result.toString().contains('granted');
    } catch (_) {
      // Defer to record.start(); the error surfaces there on real denials.
      return true;
    }
  }

  Future<void> start() async {
    if (_recording) return;
    if (!await _permissionGranted()) {
      throw ApiException('microphone permission denied');
    }
    const config = RecordConfig(
      encoder: AudioEncoder.wav,
      numChannels: 1,
      sampleRate: 16000,
    );
    if (kIsWeb) {
      // web: records to an in-browser blob; path is ignored
      await _recorder.start(config, path: '');
    } else {
      final dir = await getTemporaryDirectory();
      await _recorder.start(config, path: '${dir.path}/holai-speech.wav');
    }
    _recording = true;
  }

  /// Stops and returns the wav bytes, or null when nothing was recorded.
  Future<Uint8List?> stopAndRead() async {
    if (!_recording) return null;
    final path = await _recorder.stop();
    _recording = false;
    if (path == null || path.isEmpty) return null;
    try {
      return await readRecordingBytes(path);
    } catch (_) {
      return null;
    }
  }

  Future<void> dispose() => _recorder.dispose();
}
