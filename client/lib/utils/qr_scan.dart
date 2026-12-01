/// Platform dispatcher: the real camera scanner where dart:io is available
/// (Android/iOS/macOS via barcode_scan2), the paste-field stub on web.
export 'qr_scan_stub.dart'
    if (dart.library.io) 'qr_scan_io.dart';
