import 'dart:async';
import 'dart:typed_data';

import 'package:record/record.dart';

import '../api/holai_api.dart';
import '../i18n.dart';

const _rate = 16000; // the /voice pipeline contract: 16 kHz mono 16-bit PCM

/// Long dictation capture (docs/client.md "Dictation"): streams raw PCM from
/// the mic and folds it into complete wav SEGMENTS of [chunkSeconds] each —
/// the segments upload to POST /dictation while the user keeps talking, so
/// a 40-minute recording never sits whole in memory and transcription runs
/// server-side in step with the speech. The partial segment (if any) is
/// flushed by [stopFinal].
class DictationRecorder {
  final AudioRecorder _recorder = AudioRecorder();
  StreamSubscription<Uint8List>? _sub;
  final _segments = StreamController<Uint8List>();
  BytesBuilder? _pending;
  int _pendingBytes = 0;

  bool _recording = false;
  bool get isRecording => _recording;

  /// Seconds of audio recorded so far (for the timer UI).
  int recordedSeconds = 0;

  /// Completed wav segments ready for upload.
  Stream<Uint8List> get segments => _segments.stream;

  Future<void> start({int chunkSeconds = 120}) async {
    if (_recording) return;
    try {
      final dynamic result = await _recorder.hasPermission();
      final granted = result is bool ? result : result.toString().contains('granted');
      if (!granted) throw ApiException(t('micDenied'));
    } catch (_) {
      // defer to startStream — real denials surface there
    }
    final stream = await _recorder.startStream(const RecordConfig(
      encoder: AudioEncoder.pcm16bits,
      numChannels: 1,
      sampleRate: _rate,
    ));
    _recording = true;
    final chunkBytes = chunkSeconds * _rate * 2;
    _pending = BytesBuilder(copy: false);
    _pendingBytes = 0;
    recordedSeconds = 0;
    _sub = stream.listen((pcm) {
      recordedSeconds += (pcm.length ~/ 2) ~/ _rate;
      _pending!.add(pcm);
      _pendingBytes += pcm.length;
      if (_pendingBytes >= chunkBytes) {
        _emit();
      }
    }, onError: (Object e) {
      _recording = false;
      _segments.addError(e);
    }, onDone: () {
      _recording = false;
    });
  }

  void _emit() {
    final data = _pending!.takeBytes();
    _pendingBytes = 0;
    _pending = BytesBuilder(copy: false);
    _segments.add(_wav(data));
  }

  /// Stops the stream and flushes the partial segment; null when the
  /// recording ended exactly on a segment boundary (the final chunk then
  /// goes out without audio — the server finalizes the transcript as is).
  Future<Uint8List?> stopFinal() async {
    if (!_recording) return null;
    _recording = false;
    await _sub?.cancel();
    _sub = null;
    await _recorder.stop();
    final partial = _pendingBytes > 0 ? _wav(_pending!.takeBytes()) : null;
    _pending = null;
    _pendingBytes = 0;
    await _segments.close();
    return partial;
  }

  Future<void> dispose() async {
    if (_recording) await stopFinal();
    await _segments.close();
    await _recorder.dispose();
  }
}

/// Canonical 44-byte wav header around raw 16 kHz mono 16-bit PCM.
Uint8List _wav(Uint8List pcm) {
  final dataLen = pcm.length;
  final out = BytesBuilder();
  final header = ByteData(44)
    ..setUint8(0, 0x52)..setUint8(1, 0x49)..setUint8(2, 0x46)..setUint8(3, 0x46) // RIFF
    ..setUint32(4, 36 + dataLen, Endian.little)
    ..setUint8(8, 0x57)..setUint8(9, 0x41)..setUint8(10, 0x56)..setUint8(11, 0x45) // WAVE
    ..setUint8(12, 0x66)..setUint8(13, 0x6d)..setUint8(14, 0x74)..setUint8(15, 0x20) // fmt
    ..setUint32(16, 16, Endian.little)
    ..setUint16(20, 1, Endian.little) // PCM
    ..setUint16(22, 1, Endian.little) // mono
    ..setUint32(24, _rate, Endian.little)
    ..setUint32(28, _rate * 2, Endian.little)
    ..setUint16(32, 2, Endian.little)
    ..setUint16(34, 16, Endian.little)
    ..setUint8(36, 0x64)..setUint8(37, 0x61)..setUint8(38, 0x74)..setUint8(39, 0x61) // data
    ..setUint32(40, dataLen, Endian.little);
  out.add(header.buffer.asUint8List());
  out.add(pcm);
  return out.toBytes();
}
