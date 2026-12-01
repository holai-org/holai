/// Dispatcher: dart:io file reads on mobile/desktop, XHR blob reads on web.
export 'audio_bytes_stub.dart'
    if (dart.library.io) 'audio_bytes_io.dart'
    if (dart.library.js_interop) 'audio_bytes_web.dart';
