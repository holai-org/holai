import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:http_parser/http_parser.dart';
import 'package:web_socket_channel/web_socket_channel.dart';


import 'package:cryptography/cryptography.dart';

import '../i18n.dart';

/// AES-256-GCM end-to-end framing: the `ek` that comes in the
/// QR code is the shared key between the phone and the home core — it is
/// **never sent to the hub**, so the hub stays hub-blind even on ws://. Every
/// request/response/push frame rides inside
/// `{"c":"enc","v":1,"n":<nonce>,"ct":<ciphertext‖tag>}` with a fresh nonce.
class _E2e {
  _E2e(String raw) : key = _decode(raw);

  final Uint8List key;
  bool get enabled => key.isNotEmpty;
  static final _algo = AesGcm.with256bits();

  static Uint8List _decode(String ek) {
    if (ek.isEmpty) return Uint8List(0);
    var s = ek.replaceAll('-', '+').replaceAll('_', '/');
    while (s.length % 4 != 0) {
      s += '=';
    }
    try {
      return Uint8List.fromList(base64.decode(s));
    } catch (_) {
      return Uint8List(0);
    }
  }

  Future<Map<String, dynamic>> wrap(Map<String, dynamic> frame) async {
    final plain = utf8.encode(jsonEncode(frame));
    final nonce = await _algo.newNonce();
    final box = await _algo.encrypt(plain, secretKey: SecretKey(key), nonce: nonce);
    final ct = <int>[...box.cipherText, ...box.mac.bytes];
    return <String, dynamic>{
      'c': 'enc',
      'v': 1,
      'n': base64UrlEncode(box.nonce),
      'ct': base64UrlEncode(ct),
    };
  }

  /// Returns the inner frame (or the message unchanged when already plain),
  /// or null on tamper/wrong-key — callers must drop those frames.
  Future<Map<String, dynamic>?> unwrap(Map<String, dynamic> msg) async {
    if (msg['c'] != 'enc') return msg;
    try {
      // base64url → base64: '-'→'+', '_'→'/' (both steps, both fields)
      var n = (msg['n'] as String).replaceAll('-', '+').replaceAll('_', '/');
      var ct = (msg['ct'] as String).replaceAll('-', '+').replaceAll('_', '/');
      while (n.length % 4 != 0) {
        n += '=';
      }
      while (ct.length % 4 != 0) {
        ct += '=';
      }
      final iv = base64.decode(n);
      final bytes = base64.decode(ct);
      final cipher = bytes.sublist(0, bytes.length - 16);
      final mac = bytes.sublist(bytes.length - 16);
      final plain = await _algo.decrypt(
        SecretBox(cipher, nonce: iv, mac: Mac(mac)),
        secretKey: SecretKey(key),
      );
      final inner = jsonDecode(utf8.decode(plain));
      return inner is Map ? Map<String, dynamic>.from(inner) : null;
    } catch (_) {
      return null;
    }
  }
}

/// Persistent tunnel through the public hub to a home core behind NAT.
/// The hub pairs this socket with
/// the home's session when homeId + pairKey match the QR code. When `ek` is
/// present, all frames are additionally encrypted end-to-end — the
/// hub (even a plain ws:// VPS IP) sees nothing readable.
class TunnelTransport {
  TunnelTransport({required this.hubUrl, required this.homeId, required this.key, this.ek = ''});

  /// e.g. `wss://vps.example.com:8091` (ws:// is allowed on pure LAN setups)
  final String hubUrl;
  final String homeId;
  final String key;
  /// Hub-blind E2E AES key from the QR; empty = plaintext frames.
  final String ek;

  late _E2e _e2e;

  WebSocketChannel? _socket;
  WebSocketChannel? get socket => _socket;
  bool connected = false;
  int _seq = 0;
  final Map<int, Completer<Map<String, dynamic>>> _pending = {};

  Future<void> connect({Duration timeout = const Duration(seconds: 12)}) {
    _e2e = _E2e(ek);
    final scheme = hubUrl.startsWith('https') ? 'wss' : 'ws';
    final base = hubUrl.replaceFirst(RegExp('^https?'), scheme).replaceAll(RegExp('/+\$'), '');
    final uri = Uri.parse('$base/tunnel?home=${Uri.encodeComponent(homeId)}&key=${Uri.encodeComponent(key)}');
    final c = Completer<void>();
    final ws = WebSocketChannel.connect(uri);
    _socket = ws;
    // handshake first: failures (timeout, refused, TLS) land here as a caught
    // error instead of an unhandled internal connect exception
    () async {
      try {
        await ws.ready;
      } catch (e) {
        connected = false;
        if (!c.isCompleted) c.completeError(ApiException(t('tunnelFailed', {'error': '$e'})));
        return;
      }
      ws.stream.listen(
        (raw) async {
          // tolerate garbage delivery: some relays/proxies emit binary
          // frames — decode bytes defensively instead of crashing the
          // stream listener (that became an unresolvable connect)
          final text = raw is String ? raw : utf8.decode((raw as List<int>).toList());
          var msg = jsonDecode(text) as Map<String, dynamic>;
          if (_e2e.enabled) {
            final inner = await _e2e.unwrap(msg);
            if (inner == null) return; // tampered / wrong key — drop
            msg = inner;
          }
          final id = msg['id'] as int?;
          final waiter = id == null ? null : _pending.remove(id);
          if (waiter != null && !waiter.isCompleted) waiter.complete(msg);
          if (!c.isCompleted) {
            connected = true;
            c.complete();
          }
        },
        onError: (Object e) {
          if (!c.isCompleted) c.completeError(ApiException(t('tunnelFailed', {'error': '$e'})));
          connected = false;
        },
        onDone: () {
          connected = false;
          // fail every in-flight request so callers do not hang
          for (final p in _pending.values) {
            if (!p.isCompleted) p.completeError(ApiException(t('tunnelClosed'), 502));
          }
          _pending.clear();
        },
      );
      // announce E2E support after the handshake: the home switches this
      // dial to `enc` frames
      if (_e2e.enabled) ws.sink.add(jsonEncode(<String, dynamic>{'c': 'helo', 'enc': 1}));
    }();
    return c.future.timeout(timeout);
  }

  /// Serialized HTTP request frame → the home core → hRes envelope. Encrypted
  /// end-to-end when `ek` came from the QR.
  ///
  /// One SILENT resend: a tunnel flap (hub restarted, network blip, a
  /// handshake that completes before the home session attaches) kills the
  /// in-flight frame — reconnect and try once more before surfacing an
  /// error, the user must never see "tunnel closed" for a transient gap.
  Future<http.Response> send(
    String method,
    String path, {
    Map<String, String> headers = const {},
    Object? body,
    Duration timeout = const Duration(seconds: 90),
    bool retried = false,
  }) async {
    if (_socket == null || !connected) await connect();
    final id = ++_seq;
    var frame = <String, dynamic>{
      'c': 'hReq',
      'id': id,
      'method': method,
      'path': path,
      'headers': headers,
      if (body != null) 'body': base64Encode(_encodeBody(body)),
    };
    if (_e2e.enabled) frame = await _e2e.wrap(frame);
    _socket!.sink.add(jsonEncode(frame));
    final completer = Completer<Map<String, dynamic>>();
    _pending[id] = completer;
    try {
      final res = await completer.future.timeout(timeout);
      return http.Response.bytes(
        base64Decode((res['body'] ?? '') as String),
        (res['status'] ?? 502) as int,
        headers: {
          for (final e in ((res['headers'] ?? {}) as Map).entries) '${e.key}': '${e.value}',
        },
      );
    } catch (e) {
      _pending.remove(id);
      if (retried) rethrow;
      connected = false;
      await connect(); // fresh socket — the old one is dead or half-open
      return send(method, path, headers: headers, body: body, timeout: timeout, retried: true);
    }
  }

  Uint8List _encodeBody(Object body) {
    if (body is Uint8List) return body;
    if (body is String) return utf8.encode(body);
    return utf8.encode(jsonEncode(body));
  }
}

/// Client for the holai core REST API.
class HolaiApi {
  /// Public constructor — `url` must already be normalized via [normalize].
  /// `tunnel` (optional) routes every call through the remote-access hub.
  HolaiApi(this.baseUrl, {this.tunnel});

  /// e.g. `http://192.168.1.42:8080`
  final String baseUrl;
  /// Non-null when this profile is reached through the hub (remote access); the
  /// baseUrl is then only a label — frames carry the real API calls.
  TunnelTransport? tunnel;
  String? token;

  final http.Client _client = http.Client();

  /// Normalizes user input into a base URL: adds the scheme, strips
  /// trailing slashes and an existing /api/v1 suffix.
  static String normalize(String raw) {
    var url = raw.trim();
    if (url.isEmpty) throw ApiException(t('addrEmpty'));
    if (!url.startsWith('http://') && !url.startsWith('https://')) {
      url = 'http://$url';
    }
    while (url.endsWith('/')) {
      url = url.substring(0, url.length - 1);
    }
    if (url.endsWith('/api/v1')) url = url.substring(0, url.length - 7);
    final uri = Uri.tryParse(url);
    if (uri == null || !uri.hasScheme || uri.host.isEmpty) {
      throw ApiException(t('addrInvalid'));
    }
    return url;
  }

  Uri _uri(String path) => Uri.parse('$baseUrl/api/v1$path');

  Map<String, String> get _headers =>
      token == null ? const {} : {'Authorization': 'Bearer $token'};

  /// Inside tunnels, requests ride the hub as frames; only headers really used
  /// by the core travel (JWT + content type) — the frame handles the rest.
  bool get _viaTunnel => tunnel != null;

  dynamic _decode(http.Response res) {
    dynamic json;
    if (res.body.isNotEmpty) {
      try {
        json = jsonDecode(res.body);
      } catch (_) {
        json = null;
      }
    }
    if (res.statusCode >= 400) {
      throw ApiException(
        (json is Map && json['error'] != null) ? json['error'] : 'HTTP ${res.statusCode}',
        res.statusCode,
      );
    }
    return json;
  }

  Future<dynamic> _get(String path, {Duration timeout = const Duration(seconds: 8)}) async {
    final http.Response res;
    if (_viaTunnel) {
      res = await tunnel!.send('GET', path, headers: _headers, timeout: timeout);
    } else {
      res = await _client.get(_uri(path), headers: _headers).timeout(timeout);
    }
    return _decode(res);
  }

  Future<dynamic> _post(
    String path,
    Object? body, {
    Duration timeout = const Duration(seconds: 60),
  }) async {
    final http.Response res;
    if (_viaTunnel) {
      res = await tunnel!.send(
        'POST',
        path,
        headers: {..._headers, 'content-type': 'application/json'},
        body: body,
        timeout: timeout,
      );
    } else {
      res = await _client
          .post(
            _uri(path),
            headers: {..._headers, 'content-type': 'application/json'},
            body: body == null ? null : jsonEncode(body),
          )
          .timeout(timeout);
    }
    return _decode(res);
  }

  /// The discovery signature lives in GET /api/v1/health (`app: "holai-core"`).
  Future<Map<String, dynamic>> health() async {
    final json = await _get('/health');
    if (json is Map && json['app'] != 'holai-core') {
      throw ApiException(t('notCore'));
    }
    return Map<String, dynamic>.from(json as Map);
  }

  /// Returns true when the given base URL answers with the holai signature.
  static Future<bool> probe(String url) async {
    try {
      final base = normalize(url);
      final res = await http
          .get(Uri.parse('$base/api/v1/health'))
          .timeout(const Duration(seconds: 3));
      if (res.statusCode != 200) return false;
      final json = jsonDecode(res.body);
      return json is Map &&
          (json['app'] == 'holai-core' ||
              (json['status'] == 'ok' && json['services'] is Map));
    } catch (_) {
      return false;
    }
  }

  Future<Map<String, dynamic>> login(String username, String password) async {
    // remember: true → long-lived token (JWT_LONG_TTL, 90 days) so the
    // persisted session survives across app restarts without re-login.
    // Fresh, strict timeout: auth answers in well under a second when the
    // home is alive — 20 s means "it is not going to answer" → fail fast
    // instead of a spinner the user reads as "infinite login".
    return _asUserMap(await _post(
        '/auth/login',
        {'username': username, 'password': password, 'remember': true},
        timeout: const Duration(seconds: 20)));
  }

  /// Passwordless guest session created by the core.
  Future<Map<String, dynamic>> loginGuest() async {
    return _asUserMap(
        await _post('/auth/guest', {'remember': true}, timeout: const Duration(seconds: 20)));
  }

  /// Validates a persisted token; throws on 401 (expired).
  Future<Map<String, dynamic>> me() async {
    final json = await _get('/auth/me');
    return Map<String, dynamic>.from(json as Map);
  }

  /// Generic authenticated GET for the dashboard endpoints (`/dashboard/widgets`,
  /// `/dashboard/layout`): any logged-in role may read them, works via the
  /// tunnel frames too.
  Future<dynamic> getJson(String path) => _get(path);

  /// GET /relay/status (scope `settings:remote-access`, admin) — the hub
  /// session state incl. the full connection code. The LAN client uses it
  /// to save the hub twin of the active house by itself (no QR scan).
  Future<Map<String, dynamic>> relayStatus() async {
    final json = await _get('/relay/status', timeout: const Duration(seconds: 5));
    return Map<String, dynamic>.from(json as Map);
  }

  /// GET /events/alarms?since=…&deep=1 — moderate/alarm events missed while
  /// no live listener existed (the app being updated / backgrounded /
  /// the phone rebooted): the catch-up feed for the home screen.
  Future<List<dynamic>> alarmsSince(String since) async {
    final json = await _get(
        '/events/alarms?since=${Uri.encodeComponent(since)}&deep=1',
        timeout: const Duration(seconds: 10));
    final events = (json as Map)['events'];
    return events is List ? events : const [];
  }

  /// POST /consent/respond — answer a pending AI permission request
  /// (docs/architecture.md "AI permissions & consent"). `always` upgrades
  /// the subject's mode to "always allow" for this user.
  Future<void> consentRespond(String id, {required bool allow, bool always = false}) async {
    await _post('/consent/respond',
        {'id': id, 'allow': allow, 'always': always},
        timeout: const Duration(seconds: 10));
  }

  /// GET /audit — one page of audit entries, newest first (scope
  /// `audit:read`; admin by default). `from`/`to` are ISO timestamps,
  /// `user`/`tool` matches (`toolExclude: true` drops the tool's entries
  /// instead of showing only them), `limit` ≤ 1000, `offset` pagination.
  Future<List<dynamic>> audit({
    String? user,
    String? tool,
    bool toolExclude = false,
    String? from,
    String? to,
    int limit = 100,
    int offset = 0,
  }) async {
    final q = <String>['limit=$limit', 'offset=$offset'];
    if (user != null && user.trim().isNotEmpty) {
      q.add('user=${Uri.encodeQueryComponent(user.trim())}');
    }
    if (tool != null && tool.trim().isNotEmpty) {
      q.add('tool=${Uri.encodeQueryComponent(tool.trim())}');
      if (toolExclude) q.add('toolExclude=1');
    }
    if (from != null && from.isNotEmpty) q.add('from=${Uri.encodeQueryComponent(from)}');
    if (to != null && to.isNotEmpty) q.add('to=${Uri.encodeQueryComponent(to)}');
    final json = await _get('/audit?${q.join('&')}', timeout: const Duration(seconds: 15));
    if (json is List) return json;
    throw ApiException(t('unexpectedAudit'));
  }

  Map<String, dynamic> _asUserMap(dynamic json) {
    if (json is! Map || json['token'] == null) {
      throw ApiException(t('unexpectedAuth'));
    }
    token = json['token'] as String;
    return Map<String, dynamic>.from((json['user'] ?? {}) as Map);
  }

  /// Builds the exact multipart body the LAN branch would send (history
  /// field + `audio` file) — tunneled /voice must look identical server-side
  /// or the core answers "audio file is required".
  Uint8List _voiceMultipart(Uint8List wav, List<Map<String, dynamic>>? history, String boundary) {
    final b = BytesBuilder();
    if (history != null && history.isNotEmpty) {
      b.add(utf8.encode('--$boundary\r\nContent-Disposition: form-data; name="history"\r\n\r\n'));
      b.add(utf8.encode(jsonEncode(history)));
      b.add(utf8.encode('\r\n'));
    }
    b.add(utf8.encode(
        '--$boundary\r\nContent-Disposition: form-data; name="audio"; filename="speech.wav"\r\n'));
    b.add(const AsciiEncoder().convert('Content-Type: audio/wav\r\n\r\n'));
    b.add(wav); // raw wav bytes (not UTF-8 — added after all text parts)
    b.add(utf8.encode('\r\n--$boundary--\r\n'));
    return b.takeBytes();
  }

  /// POST /voice with a 16 kHz mono PCM wav recording.
  /// `history` rides along like /chat so the assistant keeps the dialogue
  /// (repeat/continue questions) even in the voice pipeline.
  Future<Map<String, dynamic>> voice(Uint8List wav, {List<Map<String, dynamic>>? history}) async {
    if (_viaTunnel) {
      // multipart IN A TUNNEL: the http.MultipartRequest would bypass the
      // tunnel and punch the LAN URL — build the body manually and carry it
      // through frames (the core replays it verbatim, headers included)
      final boundary = 'holai-voice-${DateTime.now().microsecondsSinceEpoch.toRadixString(36)}';
      final res1 = await tunnel!.send(
        'POST',
        '/voice',
        headers: {..._headers, 'content-type': 'multipart/form-data; boundary=$boundary'},
        body: _voiceMultipart(wav, history, boundary),
      );
      return _asResult(_decode(res1));
    }
    final req = http.MultipartRequest('POST', _uri('/voice'))..headers.addAll(_headers);
    if (history != null && history.isNotEmpty) {
      req.fields['history'] = jsonEncode(history);
    }
    req.files.add(http.MultipartFile.fromBytes('audio', wav, filename: 'speech.wav'));
    final streamed = await _client.send(req).timeout(const Duration(seconds: 60));
    final res = await http.Response.fromStream(streamed);
    return _asResult(_decode(res));
  }

  /// POST /dictation — one wav chunk of a long dictation session (docs/
  /// client.md "Dictation"): the recording is uploaded in ~2-minute
  /// segments while it is being recorded; `isFinal` ends the session and
  /// returns the delivered transcript. A null `wav` finalizes without a
  /// segment (stop exactly on a chunk boundary).
  Future<Map<String, dynamic>> dictationChunk(
    String id,
    Uint8List? wav, {
    String target = 'message',
    String? doc,
    bool isFinal = false,
  }) async {
    if (_viaTunnel) {
      // tunneling mirrors the multipart branch as JSON fields (same
      // pattern as chatMedia): audio rides base64
      final res = await tunnel!.send(
        'POST',
        '/dictation',
        headers: {..._headers, 'content-type': 'application/json'},
        body: utf8.encode(jsonEncode(<String, dynamic>{
          'id': id,
          'target': target,
          if (doc != null && doc.isNotEmpty) 'doc': doc,
          'final': isFinal,
          if (wav != null) 'audioBase64': base64Encode(wav),
        })),
      );
      return _asResult(_decode(res));
    }
    final req = http.MultipartRequest('POST', _uri('/dictation'))..headers.addAll(_headers);
    req.fields['id'] = id;
    req.fields['target'] = target;
    if (doc != null && doc.isNotEmpty) req.fields['doc'] = doc;
    req.fields['final'] = isFinal ? '1' : '0';
    if (wav != null) {
      req.files.add(http.MultipartFile.fromBytes('audio', wav, filename: 'chunk.wav'));
    }
    // the server transcribes the chunk synchronously — a slow STT pass on
    // a full segment can take minutes
    final streamed = await _client.send(req).timeout(const Duration(seconds: 330));
    final res = await http.Response.fromStream(streamed);
    return _asResult(_decode(res));
  }

  /// POST /chat — the same pipeline with text instead of audio.
  /// `history` is the client's open chat (recent turns); the Agent uses it
  /// as conversation context (docs/client.md "AI context").
  Future<Map<String, dynamic>> chat(String text, {List<Map<String, dynamic>>? history}) async =>
      _asResult(
        await _post(
          '/chat',
          {
            'text': text,
            if (history != null && history.isNotEmpty) 'history': history,
          },
          timeout: const Duration(seconds: 60),
        ),
      );

  /// POST /tts — synthesize arbitrary text (long-press message playback);
  /// returns the wav bytes. Throws [ApiException] when TTS is unavailable.
  Future<Uint8List> tts(String text, {String? language}) async {
    if (_viaTunnel) {
      final res = await tunnel!.send(
        'POST',
        '/tts',
        headers: {..._headers, 'content-type': 'application/json'},
        body: utf8.encode(jsonEncode({
          'text': text,
          if (language != null && language.isNotEmpty) 'language': language,
        })),
      );
      return res.bodyBytes;
    }
    final res = await _client
        .post(
          _uri('/tts'),
          headers: {..._headers, 'content-type': 'application/json'},
          body: jsonEncode({
            'text': text,
            if (language != null && language.isNotEmpty) 'language': language,
          }),
        )
        .timeout(const Duration(seconds: 60));
    if (res.statusCode != 200) {
      dynamic json;
      try {
        json = jsonDecode(res.body);
      } catch (_) {}
      throw ApiException(
        (json is Map && json['error'] != null) ? json['error'] : 'HTTP ${res.statusCode}',
        res.statusCode,
      );
    }
    return res.bodyBytes;
  }

  /// POST /chat with an attached photo/video — multipart.
  /// `mimeType` is optional; the server also derives it from the extension.
  Future<Map<String, dynamic>> chatMedia(
    String text,
    Uint8List bytes,
    String filename, {
    String? mimeType,
    String? language,
  }) async {
    if (_viaTunnel) {
      // tunneling mirrors the multipart branch as JSON fields; the core
      // accepts this shape for tunnel requests (media arrives base64)
      final res = await tunnel!.send(
        'POST',
        '/chat',
        headers: {..._headers, 'content-type': 'application/json'},
        body: utf8.encode(jsonEncode(<String, dynamic>{
          'text': text,
          if (language != null && language.isNotEmpty) 'language': language,
          'mediaBase64': base64Encode(bytes),
          'mediaMime': mimeType ?? 'application/octet-stream',
          'mediaName': filename,
        })),
      );
      return _asResult(_decode(res));
    }
    final req = http.MultipartRequest('POST', _uri('/chat'))..headers.addAll(_headers);
    req.fields['text'] = text;
    if (language != null && language.isNotEmpty) req.fields['language'] = language;
    final ext = filename.contains('.') ? filename.split('.').last.toLowerCase() : '';
    final type = mimeType ?? (ext == 'png' ? 'image/png' : ext == 'webm' ? 'video/webm' : ext == 'mov' || ext == 'mov-' ? 'video/quicktime' : '');
    req.files.add(http.MultipartFile.fromBytes(
      'media',
      bytes,
      filename: filename,
      contentType: type.isEmpty ? null : MediaType.parse(type),
    ));
    final streamed = await _client.send(req).timeout(const Duration(seconds: 90));
    final res = await http.Response.fromStream(streamed);
    return _asResult(_decode(res));
  }

  Map<String, dynamic> _asResult(dynamic json) {
    if (json is! Map) throw ApiException(t('unexpectedResponse'));
    return Map<String, dynamic>.from(json);
  }

  /// GET /media/:id — a stored media file (chat attachments and the full
  /// dictation recordings); wav bytes for kind 'audio'.
  Future<Uint8List> media(String id) async {
    if (_viaTunnel) {
      return (await tunnel!.send('GET', '/media/$id', headers: _headers)).bodyBytes;
    }
    final res = await _client.get(_uri('/media/$id'), headers: _headers);
    if (res.statusCode != 200) {
      dynamic json;
      try {
        json = jsonDecode(res.body);
      } catch (_) {}
      throw ApiException(
        (json is Map && json['error'] != null) ? json['error'] : 'HTTP ${res.statusCode}',
        res.statusCode,
      );
    }
    return res.bodyBytes;
  }

  /// Fetches a TTS wav by id (playback "always" mode).
  Future<Uint8List> audio(String id) async {
    if (_viaTunnel) return (await tunnel!.send('GET', '/audio/$id', headers: _headers)).bodyBytes;
    final res = await _client.get(_uri('/audio/$id'), headers: _headers);
    if (res.statusCode != 200) {
      dynamic json;
      try {
        json = jsonDecode(res.body);
      } catch (_) {}
      throw ApiException(
        (json is Map && json['error'] != null) ? json['error'] : 'HTTP ${res.statusCode}',
        res.statusCode,
      );
    }
    return res.bodyBytes;
  }
}

/// Server-initiated push: a **receive-only** second hub
/// tunnel (`&listen=1`) that carries local core events — chat replies with TTS
/// audio (voice notifications), media pointers, notify alerts — to remote
/// profiles. Same event shapes as the LAN websocket. Auto-reconnects;
/// delivers on the broadcast [events] stream.
class TunnelPush {
  TunnelPush({required this.hubUrl, required this.homeId, required this.key, this.ek = ''});

  /// e.g. `wss://vps.example.com:8091`
  final String hubUrl;
  final String homeId;
  final String key;
  /// Hub-blind E2E AES key from the QR: push events arrive encrypted.
  final String ek;

  late final _E2e _e2e = _E2e(ek);

  WebSocketChannel? _socket;
  StreamSubscription<dynamic>? _sub;
  Timer? _retry;
  bool _closed = false;
  final _events = StreamController<Map<String, dynamic>>.broadcast();

  /// Pushed events: `{type: "chat"|"media"|"notify"|…, ts, …}`,
  /// decrypted end-to-end when the QR carried an `ek`.
  Stream<Map<String, dynamic>> get events => _events.stream;

  /// Opens the listen socket (fire-and-forget; the hub requires home+key,
  /// answered `{"c":"listenOk"}` means live). Reconnects every 3 s until
  /// [dispose].
  Future<void> start() async {
    _closed = false;
    await _open();
  }

  Future<void> _open() async {
    final scheme = hubUrl.startsWith('https') ? 'wss' : 'ws';
    final base = hubUrl.replaceFirst(RegExp('^https?'), scheme).replaceAll(RegExp('/+\$'), '');
    final uri = Uri.parse(
      '$base/tunnel?home=${Uri.encodeComponent(homeId)}'
      '&key=${Uri.encodeComponent(key)}&listen=1',
    );
    final ws = WebSocketChannel.connect(uri);
    _socket = ws;
    _sub = ws.stream.listen(
      (raw) async {
        try {
          var msg = jsonDecode(raw as String) as Map<String, dynamic>;
          if (_e2e.enabled) {
            final inner = await _e2e.unwrap(msg);
            if (inner == null) {
              // decryption failed = the QR's ek is not the home's current one
              // (a re-pairing regenerates it) — a SILENT drop here is exactly
              // what made "no notifications on the hub" undiagnosable; the
              // twin heals itself from the core once the phone is back in the
              // home LAN (see AppController._ensureHubTwin)
              debugPrint('tunnel push: decrypt failed — ek mismatch (heals in LAN / rescan as fallback)');
              return;
            }
            msg = inner;
          }
          final event = msg['event'];
          if (msg['c'] == 'push' && event is Map && !_events.isClosed) {
            _events.add(Map<String, dynamic>.from(event));
          }
        } catch (_) {
          // malformed frame — ignore; pushes are best-effort
        }
      },
      onError: (Object e) {
        debugPrint('tunnel push error: $e');
        _reschedule();
      },
      onDone: () {
        debugPrint('tunnel push socket closed — reconnecting');
        _reschedule();
      },
    );
  }

  void _reschedule() {
    _sub = null;
    _socket = null;
    if (_closed) return;
    _retry?.cancel();
    _retry = Timer(const Duration(seconds: 3), _open);
  }

  Future<void> dispose() async {
    if (_closed) return;
    _closed = true;
    _retry?.cancel();
    await _sub?.cancel();
    await _socket?.sink.close();
    await _events.close();
  }
}

/// LAN equivalent: `ws://…/api/v1/events?token=<jwt>` — the same event
/// stream the dashboard uses, so listen screens work the same in and out of
/// the home network.
class LanEvents {
  LanEvents({required this.baseUrl});

  final String baseUrl;

  WebSocketChannel? _socket;
  StreamSubscription<dynamic>? _sub;
  Timer? _retry;
  String? _token;
  int _attempts = 0;
  bool _closed = false;
  final _events = StreamController<Map<String, dynamic>>.broadcast();

  Stream<Map<String, dynamic>> get events => _events.stream;

  Future<void> start(String token) async {
    _token = token;
    _closed = false;
    await _open();
  }

  Future<void> _open() async {
    final wsBase = baseUrl.replaceFirst(RegExp('^http'), 'ws');
    final uri = Uri.parse('$wsBase/api/v1/events?token=${Uri.encodeComponent(_token ?? '')}');
    final ws = WebSocketChannel.connect(uri);
    _socket = ws;
    // `ws.ready` ends when the handshake completes — connection failures
    // (refused, timed out) surface HERE as a caught error; without it a
    // hidden internal future throws unhandled and spams the log forever
    try {
      await ws.ready;
    } catch (_) {
      _reschedule();
      return;
    }
    _attempts = 0; // connected — the backoff resets
    _sub = ws.stream.listen(
      (raw) {
        try {
          final text = raw is String ? raw : utf8.decode((raw as List<int>).toList());
          final event = jsonDecode(text);
          if (event is Map && !_events.isClosed) {
            _events.add(Map<String, dynamic>.from(event));
          }
        } catch (_) {}
      },
      onError: (Object _) => _reschedule(),
      onDone: _reschedule,
    );
  }

  void _reschedule() {
    _sub = null;
    _socket = null;
    if (_closed || (_token ?? '').isEmpty) return;
    _retry?.cancel();
    // exponential backoff (3 → 6 → 12 → capped at ~24 s): a dead LAN server
    // re-tasks quietly instead of hammering every 3 seconds
    final delay = Duration(seconds: 3 << _attempts.clamp(0, 3));
    _attempts += 1;
    _retry = Timer(delay, _open);
  }

  Future<void> dispose() async {
    if (_closed) return;
    _closed = true;
    _retry?.cancel();
    await _sub?.cancel();
    await _socket?.sink.close();
    await _events.close();
  }
}

class ApiException implements Exception {
  ApiException(this.message, [this.status]);

  final String message;
  final int? status;

  @override
  String toString() => message;
}
