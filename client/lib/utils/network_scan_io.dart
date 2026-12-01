import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'found_server.dart';

/// Scans the local /24 Wi-Fi network for holai cores by probing
/// /api/v1/health and matching the `app: "holai-core"` signature. Returns the
/// found instances together with their home name + color, so the UI can
/// present them and the user can pick one when several houses are online.
class NetworkScanner {
  static const _port = 8080;

  static Future<List<FoundServer>> scan({
    void Function(int percent)? onProgress,
  }) async {
    final targets = <String>{};
    final interfaces = await NetworkInterface.list(type: InternetAddressType.IPv4);
    for (final iface in interfaces) {
      for (final addr in iface.addresses) {
        if (addr.isLoopback || addr.address.startsWith('169.254.')) continue;
        final parts = addr.address.split('.');
        if (parts.length != 4) continue;
        final prefix = parts.sublist(0, 3).join('.');
        for (var i = 1; i <= 254; i++) {
          targets.add('$prefix.$i:$_port');
        }
      }
    }

    final client = HttpClient()..connectionTimeout = const Duration(milliseconds: 900);
    final found = <FoundServer>[];
    final list = targets.toList()..sort();
    const batchSize = 24;

    for (var start = 0; start < list.length; start += batchSize) {
      final end = (start + batchSize).clamp(0, list.length);
      await Future.wait(list.sublist(start, end).map((t) => _probe(client, t, found)));
      onProgress?.call(((end * 100) / list.length).round());
    }
    client.close(force: true);
    return found;
  }

  static Future<void> _probe(HttpClient client, String target, List<FoundServer> found) async {
    try {
      final host = target.split(':').first;
      // Fast pre-filter: a raw TCP connect kills most non-holai hosts.
      final socket = await Socket.connect(
        host,
        _port,
        timeout: const Duration(milliseconds: 250),
      );
      socket.destroy();

      final req = await client
          .getUrl(Uri.parse('http://$target/api/v1/health'))
          .timeout(const Duration(milliseconds: 1200));
      final res = await req.close().timeout(const Duration(milliseconds: 1200));
      if (res.statusCode != 200) return;
      final body = await utf8.decoder.bind(res).join();
      final json = jsonDecode(body);
      if (json is! Map || json['app'] != 'holai-core') return;
      final home = json['home'] is Map ? json['home'] as Map : null;
      found.add(FoundServer(
        url: 'http://$target',
        name: home?['name'] as String?,
        color: home?['color'] as String?,
      ));
    } catch (_) {
      // not a holai host (or offline) — ignore
    }
  }
}
