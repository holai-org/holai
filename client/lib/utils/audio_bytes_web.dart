import 'dart:async';
import 'dart:html' as html;
import 'dart:typed_data';

/// Reads the blob: URL that the `record` package produced on the web.
Future<Uint8List> readRecordingBytes(String path) {
  final completer = Completer<Uint8List>();
  final request = html.HttpRequest();
  request.open('GET', path);
  request.responseType = 'arraybuffer';
  request.onLoad.listen((_) {
    if (request.status == 200) {
      completer.complete((request.response as ByteBuffer).asUint8List());
    } else {
      completer.completeError(StateError('blob read failed: ${request.status}'));
    }
  });
  request.onError.listen((_) {
    completer.completeError(StateError('blob read failed'));
  });
  request.send();
  return completer.future;
}
