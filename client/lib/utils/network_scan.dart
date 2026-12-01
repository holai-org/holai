/// Platform dispatcher: real scanner where dart:io is available (mobile apps),
/// informative stub on the web (browsers cannot probe the LAN directly).
export 'network_scan_stub.dart'
    if (dart.library.io) 'network_scan_io.dart';
