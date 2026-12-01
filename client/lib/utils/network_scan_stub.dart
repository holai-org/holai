import 'found_server.dart';

/// Default stub — replaced by a real implementation through the conditional
/// exports in `network_scan.dart`.
class NetworkScanner {
  static Future<List<FoundServer>> scan({
    void Function(int percent)? onProgress,
  }) async =>
      throw UnsupportedError(
        'Wi-Fi scanning is only available in the mobile apps — please enter the server address manually.',
      );
}
