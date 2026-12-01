/// Parses the admin "Remote access" QR string:
///   holai://connect?hub=wss://vps:8091&home=<id>&key=<pairKey>&ek=<e2e-key>
/// `ek` is the hub-blind AES key — it never travels to the hub.
class ParsedConnect {
  ParsedConnect({required this.hubUrl, required this.homeId, required this.key, this.ek = ''});

  final String hubUrl;
  final String homeId;
  final String key;
  final String ek;

  static ParsedConnect? parse(String raw) {
    var code = raw.trim();
    if (code.isEmpty) return null;
    // accept scanner output and manual input alike
    code = code.replaceFirst('holai://connect', 'http://x/connect');
    final uri = Uri.tryParse(code);
    if (uri == null) return null;
    final hub = uri.queryParameters['hub'];
    final home = uri.queryParameters['home'];
    final key = uri.queryParameters['key'];
    if (hub == null || hub.isEmpty || home == null || key == null || key.isEmpty) return null;
    return ParsedConnect(hubUrl: hub, homeId: home, key: key, ek: uri.queryParameters['ek'] ?? '');
  }
}
