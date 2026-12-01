/// Desktop/mobile default (fallback that reports a clear error).
import 'dart:typed_data';

Future<Uint8List> readRecordingBytes(String path) {
  throw UnsupportedError('reading recordings is unsupported on this platform: $path');
}
