import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:http/http.dart' as http;
import 'package:just_audio/just_audio.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../api/holai_api.dart';
import '../i18n.dart';
import '../utils/alarm_player.dart';
import '../utils/dictation_recorder.dart';
import '../utils/event_notifications.dart';
import '../utils/parse_connect.dart';
import '../utils/tts_playback.dart';

/// Checks the hub signature at `raw` (public GET /health with `app:
/// "holai-hub"`); the Flutter client only accepts keyed hubs.
/// Probe the hub's public /health. Returns null when the hub answered, or a
/// short REASON string (used verbatim in connect error messages) — a silent
/// catch here is what made "service is unavailable" undiagnosable.
Future<String?> http_probe_hub(String raw) async {
  const probeTimeout = Duration(seconds: 10); // mobile cold-start: DNS+TLS can exceed 5 s
  final base = raw.replaceAll(RegExp('/+\$'), '');
  final url = Uri.parse('$base/health');
  http.Response res;
  try {
    res = await http.get(url).timeout(probeTimeout);
  } catch (e) {
    return e is TimeoutException ? 'probe timed out after 5 s' : '$e';
  }
  if (res.statusCode != 200) return 'health answered HTTP ${res.statusCode}';
  try {
    final json = jsonDecode(res.body);
    if (json is Map && json['app'] == 'holai-hub' && json['ok'] == true)
      return null;
    return 'reachable but not a holai hub (app tag missing)';
  } catch (_) {
    return 'reachable but the answer is not JSON';
  }
}

enum AppPhase { idle, recording, thinking, dictating }

/// Availability of a way into the saved houses (docs/client.md): login and
/// guest ride on whatever transport answers; when NOTHING answers the
/// offline screen replaces the login form (there is no way in at all).
enum Reachability { unknown, alive, dead }

/// One remembered line of a conversation: my command/reply or the server's.
/// Kept on-device per house so past exchanges survive app restarts.
class ChatTurn {
  ChatTurn({
    required this.mine,
    required this.text,
    this.tool,
    this.agent,
    this.args,
    required this.at,
    required this.house,
    this.kind = 'chat',
  });

  final bool mine;
  final String text;
  final String? tool;
  /// Which provider/agent produced this reply (the server's `rationale`,
  /// e.g. "openrouter/nvidia/…") — shown under the text like the tool mark.
  final String? agent;
  final Map<String, dynamic>? args;
  final DateTime at;
  final String house;

  /// 'chat' = the conversational exchange, 'notify' = a server event
  /// (camera detection etc.) shown as an event card in the feed.
  final String kind;

  Map<String, dynamic> toJson() => {
        'mine': mine,
        'text': text,
        if (tool != null) 'tool': tool,
        if (agent != null) 'agent': agent,
        if (args != null) 'args': args,
        'at': at.toIso8601String(),
        'house': house,
        'kind': kind,
      };

  static ChatTurn fromJson(Map<String, dynamic> json) => ChatTurn(
        mine: json['mine'] == true,
        text: json['text'] as String? ?? '',
        tool: json['tool'] as String?,
        agent: json['agent'] as String?,
        args: json['args'] == null
            ? null
            : Map<String, dynamic>.from(json['args'] as Map),
        at: DateTime.tryParse(json['at'] as String? ?? '') ?? DateTime.now(),
        house: json['house'] as String? ?? '',
        kind: json['kind'] as String? ?? 'chat',
      );
}

/// A configured house/server instance. The client can hold several profiles
/// (several houses) and switch between them seamlessly — each profile keeps
/// its own session token, so switching back usually skips the login screen.
class ServerProfile {
  ServerProfile(
      {required this.url,
      this.name,
      this.color,
      this.token,
      this.hub = '',
      this.home = '',
      this.hubKey = '',
      this.ek = ''});

  final String url;
  String? name;
  String? color;
  String? token;

  /// Remote access: when [hub] is set, calls ride the tunnel. Mutable: a
  /// re-pairing may move the hub to a new address — the LAN-based heal
  /// updates it from the core's fresh connection code.
  String hub;

  /// The instance identity (hub-pairing home id) — the ONE chat-history key
  /// shared by the LAN and hub twins of the same house (mutable: the LAN
  /// twin latches it from /health).
  String home;
  String hubKey;

  /// E2E AES key from the QR — hub-blind frame encryption.
  String ek;
  bool get viaHub => hub.isNotEmpty && home.isNotEmpty;

  Map<String, dynamic> toJson() => viaHub
      ? {
          'url': url,
          'name': name,
          'color': color,
          'token': token,
          'hub': hub,
          'home': home,
          'hubKey': hubKey,
          if (ek.isNotEmpty) 'ek': ek
        }
      : {'url': url, 'name': name, 'color': color, 'token': token};

  static ServerProfile fromJson(Map<String, dynamic> json) => ServerProfile(
        url: json['url'] as String,
        name: json['name'] as String?,
        color: json['color'] as String?,
        token: json['token'] as String?,
        hub: json['hub'] as String? ?? '',
        home: json['home'] as String? ?? '',
        hubKey: json['hubKey'] as String? ?? '',
        ek: json['ek'] as String? ?? '',
      );
}

/// A chat session: one conversation started with [AppController.newChat].
/// Sessions persist on-device per house (docs/client.md "Chat history").
class ChatSession {
  ChatSession(
      {required this.id,
      required this.house,
      DateTime? startedAt,
      List<ChatTurn>? turns})
      : startedAt = startedAt ?? DateTime.now(),
        turns = turns ?? [];

  final String id;

  /// The house key this chat rides under: the home identity when known (so
  /// LAN/hub twins share it), else the profile URL (legacy) — mutable for the
  /// one-time url→homeId migration.
  String house;
  DateTime startedAt;
  final List<ChatTurn> turns;

  /// Title for the history list: the first user sentence of the session.
  String get title {
    final first = turns
        .where((t) => t.mine)
        .map((t) => t.text)
        .where((x) => x.isNotEmpty)
        .toList();
    if (first.isEmpty) return t('newChat');
    return first.first.length > 60
        ? '${first.first.substring(0, 60)}…'
        : first.first;
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'house': house,
        'startedAt': startedAt.toIso8601String(),
        'turns': [for (final turn in turns) turn.toJson()],
      };

  static ChatSession fromJson(Map<String, dynamic> json) => ChatSession(
        id: json['id'] as String,
        house: json['house'] as String? ?? '',
        startedAt: DateTime.tryParse(json['startedAt'] as String? ?? '') ??
            DateTime.now(),
        turns: json['turns'] is List
            ? [
                for (final e in json['turns'] as List)
                  ChatTurn.fromJson(Map<String, dynamic>.from(e as Map))
              ]
            : [],
      );
}

/// App-wide state + settings: the server profiles (houses), the active
/// session, the "play responses / mute" preference and the quick commands.
class AppController extends ChangeNotifier with WidgetsBindingObserver {
  /// Quick-command defaults follow the interface language (t() at read time),
  /// so a fresh install in, e.g., Russian shows Russian button labels.
  static List<String> get _defaultQuickLabels => <String>[
        t('qcLightsOn'),
        t('qcLightsOff'),
        t('qcMusic'),
        t('qcWhat'),
      ];
  static List<String> get _defaultQuickTexts => <String>[
        t('qcLightsOnText'),
        t('qcLightsOffText'),
        t('qcMusicText'),
        t('qcWhatText'),
      ];

  static const _kServers = 'server_profiles';
  static const _kActiveUrl = 'active_server';
  static const _kPlayback = 'playback_voice';
  static const _kQuick = 'quick_commands';
  static const _kQuickLabels = 'quick_command_labels';
  static const _kHistory = 'chat_history'; // legacy flat feed (migrated once)
  static const _kSessions = 'chat_sessions';
  static const _kHouseMig = 'house_key_migration';
  static const _kActiveSession = 'active_session';
  static const _kUiLang = 'ui_lang';
  static const _kEventCursor = 'event_cursor';
  static const _historyCap = 200;
  static const _sessionCap = 40;

  final List<ServerProfile> profiles = [];
  ServerProfile? active;

  /// Result of the last full availability sweep (docs/client.md): `dead`
  /// makes main.dart show the offline screen instead of the login form.
  Reachability reachability = Reachability.unknown;
  HolaiApi? api;
  Map<String, dynamic>? user;

  /// True while [init] is restoring the saved house (a hub tunnel handshake
  /// can take seconds) — the UI shows a connecting screen, not setup/login.
  bool restoring = true;

  bool playbackVoice = true;
  List<String> quickLabels = List.unmodifiable(_defaultQuickLabels);
  List<String> quickTexts = List.of(_defaultQuickTexts);

  AppPhase phase = AppPhase.idle;
  String lastTranscript = '';
  String? lastMessage;
  String? lastTool;
  String? lastAgent;
  Map<String, dynamic>? lastArgs;
  String _lastError = '';
  Timer? _errorTimer;

  // ---------- dictation (docs/client.md): long voice → data, not a command.
  // The recorder streams wav segments (~2 min) that upload while the user
  // keeps talking; the final chunk carries the server's delivery back.
  DictationRecorder? _dictRecorder;
  String? _dictId;
  String _dictTarget = 'message';
  String? _dictDoc;
  bool _dictStopping = false;

  /// When the current dictation started (the UI's elapsed timer).
  DateTime? dictStartedAt;
  bool get dictating => phase == AppPhase.dictating;
  String get dictTarget => _dictTarget;
  String? get dictDoc => _dictDoc;
  int get dictSeconds => _dictRecorder?.recordedSeconds ?? 0;

  /// Transient failure text (STT/TTS down, timeout, no hub …). Assigning a
  /// NON-empty value schedules the banner to clear itself after a while —
  /// a recovered service must not keep showing yesterday's error. Reads are
  /// immediate (login/setup copy it right after an operation), so the delay
  /// never races a screen that wants it.
  String get lastError => _lastError;
  set lastError(String value) {
    _errorTimer?.cancel();
    _errorTimer = null;
    _lastError = value;
    if (value.isNotEmpty) {
      _errorTimer = Timer(const Duration(seconds: 10), () {
        if (_lastError.isNotEmpty) {
          _lastError = '';
          notifyListeners();
        }
      });
    }
  }

  final List<ChatSession> _sessions = [];
  final Map<String, String> _activeByHouse = {};

  /// All sessions of the active house, newest first (history screen).
  List<ChatSession> get sessions {
    return _sessions.where((s) => s.house == houseKey).toList()
      ..sort((a, b) => b.startedAt.compareTo(a.startedAt));
  }

  /// History key for the ACTIVE profile: the home identity when known (the
  /// hub-pairing `homeId`, latched by BOTH the QR twin and the LAN twin from
  /// the core's /health) — otherwise the profile URL. LAN and hub profiles of
  /// the same home thus read/write ONE chat history; a URL-only profile keeps
  /// its own lane (legacy, pre-migration data).
  String get houseKey {
    final id = active?.home;
    if (id != null && id.isNotEmpty) return id;
    return active?.url ?? '';
  }

  ChatSession? _sessionFor(String house, String id) {
    for (final s in _sessions) {
      if (s.id == id && s.house == house) return s;
    }
    return null;
  }

  /// The id of the open chat (session) for the active house.
  String? get activeSessionId {
    final house = houseKey;
    _ensureSession(house);
    return _activeByHouse[house];
  }

  /// Makes sure the house has an active session (latest one, or a fresh
  /// empty one) so the feed always renders something to append to.
  void _ensureSession(String house) {
    if (house.isEmpty) return;
    final current = _sessionFor(house, _activeByHouse[house] ?? '');
    if (current != null) return;
    final sessionsOf = _sessions.where((s) => s.house == house).toList();
    if (sessionsOf.isNotEmpty) {
      sessionsOf.sort((a, b) => a.startedAt.compareTo(b.startedAt));
      _activeByHouse[house] = sessionsOf.last.id;
    } else {
      _activeByHouse[house] = _newSession(house).id;
      _persistSessions();
    }
  }

  ChatSession _newSession(String house) {
    final s = ChatSession(
        id: DateTime.now().microsecondsSinceEpoch.toString(), house: house);
    _sessions.add(s);
    return s;
  }

  /// Conversation turns of the active (open) chat, oldest first.
  List<ChatTurn> get history {
    final house = houseKey;
    _ensureSession(house);
    return List.unmodifiable(
        _sessionFor(house, _activeByHouse[house] ?? '')?.turns ??
            const <ChatTurn>[]);
  }

  /// The open chat sent to the core as `history` (AI context): recent turns
  /// of real conversation lines (notify event cards are excluded).
  List<Map<String, dynamic>> chatContext({int max = 20}) {
    final house = houseKey;
    _ensureSession(house);
    final session = _sessionFor(house, _activeByHouse[house] ?? '');
    if (session == null) return [];
    final turns = session.turns
        .where((t) => t.kind == 'chat' && t.text.trim().isNotEmpty)
        .toList();
    final recent =
        turns.length > max ? turns.sublist(turns.length - max) : turns;
    return [
      for (final turn in recent) {'mine': turn.mine, 'text': turn.text}
    ];
  }

  bool scanning = false;
  String scanStatus = '';

  final AudioPlayer _player = AudioPlayer();

  // Server push: remote profiles listen through the hub
  // tunnel; LAN profiles through the events websocket — same event shapes.
  TunnelPush? _push;
  LanEvents? _lan;
  StreamSubscription<Map<String, dynamic>>? _pushSub;
  final _serverEvents = StreamController<Map<String, dynamic>>.broadcast();

  /// Every server-initiated event: `{type: "chat"|"media"|"notify"|…, …}`.
  /// Voice notifications (events with `audioId`) are played when [playbackVoice].
  Stream<Map<String, dynamic>> get serverEvents => _serverEvents.stream;

  bool get hasServer => api != null && active != null;
  String? get serverUrl => active?.url;
  bool get isAuthenticated =>
      api != null && user != null && (api!.token ?? '').isNotEmpty;
  String? get token => api?.token;
  bool get isGuest => user?['role'] == 'guest';

  /// True while an ALARM-priority event is sounding — the home screen shows
  /// a stop-alarm bar until the user acknowledges it.
  bool alarmActive = false;

  /// Open AI permission requests (docs/architecture.md): shown as a dialog
  /// on the home screen; answering resolves the waiting AI call server-side.
  final List<Map<String, dynamic>> consentRequests = [];

  /// User acknowledge: silences the siren and clears the alarm bar.
  Future<void> stopAlarm() async {
    alarmActive = false;
    notifyListeners();
    await AlarmPlayer.instance.stop();
    await EventNotifications.instance.cancelAll();
  }

  /// Answers an AI permission request (docs/architecture.md): resolves the
  /// waiting tool/provider call on the core; `always` upgrades the subject
  /// to "always allow" for this user.
  Future<void> respondConsent(String id, {required bool allow, bool always = false}) async {
    final before = consentRequests.length;
    consentRequests.removeWhere((r) => r['id'] == id);
    if (consentRequests.length != before) notifyListeners();
    try {
      await api?.consentRespond(id, allow: allow, always: always);
    } catch (e) {
      debugPrint('consent respond failed: $e');
    }
  }

  /// May this user read the audit log (GET /audit, scope `audit:read`)?
  /// Admin always can; a custom role with a matching granted scope too —
  /// the wildcard-aware check mirrors the core's scopeMatches.
  bool get canAudit {
    final u = user;
    if (u == null) return false;
    if (u['role'] == 'admin') return true;
    final scopes = (u['scopes'] as List?)?.cast<String>() ?? const <String>[];
    return scopes.any((s) {
      if (s == '*' || s == 'audit:read') return true;
      final parts = s.split(':');
      return parts.length == 2 && parts[0] == 'audit' && parts[1] == '*';
    });
  }

  /// Identity of the active house, shown in the app bar and setup screen.
  String get homeName {
    final n = active?.name;
    return (n == null || n.isEmpty) ? 'holai' : n;
  }

  /// Accent color of the active house — stored server-side in SQLite, random
  /// by default so every instance visually differs without configuration.
  Color? get homeColor {
    final c = active?.color;
    if (c == null || !RegExp(r'^#[0-9a-fA-F]{6}$').hasMatch(c)) return null;
    try {
      return Color(int.parse('0xFF${c.substring(1)}'));
    } catch (_) {
      return null;
    }
  }

  List<({String label, String text})> get quickCommands {
    final out = <({String label, String text})>[];
    for (var i = 0; i < quickLabels.length; i++) {
      final text = i < quickTexts.length ? quickTexts[i] : quickLabels[i];
      // a blank label must never produce a blank button — fall back to the
      // command text itself
      final label = quickLabels[i].trim().isNotEmpty ? quickLabels[i].trim() : text;
      out.add((label: label, text: text));
    }
    return out;
  }

  Future<void> init() async {
    final prefs = await SharedPreferences.getInstance();
    // app resume (background → foreground) re-checks missed events — the
    // observer lives for the whole app life
    WidgetsBinding.instance.addObserver(this);
    await _loadEventCursors();
    // interface language FIRST: everything after may translate defaults
    uiLang = prefs.getString(_kUiLang) ??
        WidgetsBinding.instance.platformDispatcher.locale.languageCode;
    playbackVoice = prefs.getBool(_kPlayback) ?? true;
    quickTexts = prefs.getStringList(_kQuick) ?? List.of(_defaultQuickTexts);
    final savedLabels = prefs.getStringList(_kQuickLabels);
    if (savedLabels != null &&
        savedLabels.length == _defaultQuickLabels.length) {
      quickLabels = List.unmodifiable(savedLabels);
    } else {
      // no saved customizations → language-aware defaults instead of English
      quickLabels = List.unmodifiable(_defaultQuickLabels);
    }

    try {
      final raw = prefs.getString(_kSessions);
      if (raw != null) {
        final list = jsonDecode(raw) as List;
        _sessions.addAll([
          for (final e in list)
            ChatSession.fromJson(Map<String, dynamic>.from(e as Map)),
        ]);
      }
      final activeRaw = prefs.getString(_kActiveSession);
      if (activeRaw != null) {
        final map = jsonDecode(activeRaw) as Map;
        for (final entry in map.entries) {
          if (entry.value is String)
            _activeByHouse[entry.key as String] = entry.value as String;
        }
      }
    } catch (_) {
      _sessions.clear();
      _activeByHouse.clear();
    }

    // migrate the legacy flat feed (pre-sessions versions) once
    if (_sessions.isEmpty) {
      final legacy = prefs.getString(_kHistory);
      if (legacy != null) {
        try {
          final list = jsonDecode(legacy) as List;
          final turns = [
            for (final e in list)
              ChatTurn.fromJson(Map<String, dynamic>.from(e as Map)),
          ];
          final byHouse = <String, List<ChatTurn>>{};
          for (final turn in turns) {
            byHouse[turn.house] = [
              ...(byHouse[turn.house] ?? <ChatTurn>[]),
              turn
            ];
          }
          for (final entry in byHouse.entries) {
            final session = _newSession(entry.key);
            session.turns.addAll(entry.value);
          }
          await prefs.remove(_kHistory);
        } catch (_) {}
      }
    }

    try {
      final raw = prefs.getString(_kServers);
      final list = raw == null ? [] : (jsonDecode(raw) as List);
      profiles.addAll([
        for (final e in list)
          ServerProfile.fromJson(Map<String, dynamic>.from(e as Map))
      ]);
    } catch (_) {
      profiles.clear();
    }

    // ONE history per house across profiles: a session stored under a profile
    // URL (the pre-shared-identity key) moves to that profile's home id once
    // the hub identity is known — LAN and hub twins then share it.
    if ((prefs.getString(_kHouseMig) ?? '') != 'url->homeId') {
      var moved = 0;
      final byHomeId = <String, String>{}; // profile url → homeId
      for (final p in profiles) {
        if (p.home.isNotEmpty) byHomeId[p.url] = p.home;
      }
      if (byHomeId.isNotEmpty) {
        for (final s in _sessions) {
          final home = byHomeId[s.house];
          if (home == null || home == s.house) continue;
          s.house = home;
          moved++;
        }
      }
      if (moved > 0) {
        _persistSessions();
        for (final entry in _activeByHouse.entries.toList()) {
          final home = byHomeId[entry.key];
          if (home != null && home != entry.key) {
            _activeByHouse[home] = entry.value;
            _activeByHouse.remove(entry.key);
          }
        }
      }
      await prefs.setString(_kHouseMig, 'url->homeId');
    }

    // Restore the last active house; reuse its stored token (seamless).
    final activeUrl = prefs.getString(_kActiveUrl) ?? '';
    final found = profiles.where((p) => p.url == activeUrl).toList();
    final selected = found.isNotEmpty
        ? found.first
        : (profiles.isNotEmpty ? profiles.first : null);
    if (selected != null) {
      api = HolaiApi(selected.url);
      active = selected;
      api!.token = selected.token;
      if (selected.viaHub) {
        // restore the hub tunnel of a remote house after app restart —
        // and arm the automatic hub→LAN return: without this the timer
        // only ever starts from connect() (LAN attaches), so a phone that
        // came back into the LAN range while riding the hub never switched
        _ensureLanReturnTimer();
        final tunnel = TunnelTransport(
          hubUrl: selected.hub,
          homeId: selected.home,
          key: selected.hubKey,
          ek: selected.ek,
        );
        try {
          await tunnel.connect();
          api!.tunnel = tunnel;
        } catch (_) {
          // hub offline right now — the user retries from settings; push is
          // still started (TunnelPush reconnects on its own)
        }
      }
      _startEvents(selected);
      if ((selected.token ?? '').isNotEmpty) {
        try {
          user = await api!.me();
        } catch (e) {
          // 401/403 = the token is really dead (expired / wiped server-side);
          // any OTHER failure is transport (out of LAN!) — the token stays so
          // the sweep can lend it to the hub twin for a seamless return
          if (_isAuthReject(e)) {
            // the server ANSWERED (with a rejection) — the transport is alive
            reachability = Reachability.alive;
            api!.token = null;
            selected.token = null;
            await _persist();
          }
          user = null;
        }
      }
      if (user != null && (selected.viaHub || api!.tunnel != null)) {
        // months-away recovery: the tunnel opened with a legacy pair key —
        // sync the fresh connection code for the NEXT attach right away
        await _refreshHubCredentials();
      }
      // while in LAN: make sure the hub twin of this house exists (auto
      // provisioning from the core's remote-access status — no QR scan)
      await _ensureHubTwin();
    }
    if (user != null) reachability = Reachability.alive;
    if (user != null) unawaited(catchUpEvents());
    // an unconfirmed transport stays `unknown`: the connecting screen (or
    // the login attempt) starts the availability watch, which resolves
    // unknown → alive/dead and returns the user automatically on recovery
    restoring = false;
    notifyListeners();
  }

  /// Where requests actually ride for the ACTIVE profile: the hub tunnel
  /// (URL + home id) for remote access, the LAN core URL otherwise. Used so
  /// error messages always NAME the address that failed, not just "unavailable".
  String get targetLabel {
    final api = this.api;
    if (api == null) return active?.url ?? '';
    final tunnel = api.tunnel;
    if (tunnel != null) return '${tunnel.hubUrl} → home ${tunnel.homeId}';
    return api.baseUrl;
  }

  /// A 401/403 means the CREDENTIAL is dead (expired / wiped server-side);
  /// anything else (socket, refusal, timeout) is transport — a saved token
  /// must survive it so the LAN→hub switch can reuse it seamlessly.
  bool _isAuthReject(Object e) =>
      e is ApiException && (e.status == 401 || e.status == 403);

  /// Auto-provisioning of the remote-access twin (docs/client.md): while the
  /// app is attached to a LAN profile, an admin can fetch the hub connection
  /// code from the core (`GET /relay/status`) and save the hub twin itself —
  /// the "instant switch to hub" then also works on phones that never
  /// scanned the dashboard QR. Non-admin users get 403 and are skipped.
  Future<void> _ensureHubTwin() async {
    final ap = active;
    if (ap == null || ap.viaHub || ap.home.isEmpty) return;
    if (user == null) return;
    try {
      final st = await api!.relayStatus();
      final code = st['code'] as String?;
      if (st['enabled'] != true || code == null || code.isEmpty) return;
      final parsed = ParsedConnect.parse(code);
      if (parsed == null || parsed.homeId != ap.home) return;
      final existing = profiles
          .where((p) => p.viaHub && p.home == ap.home)
          .toList();
      if (existing.isNotEmpty) {
        // HEAL: a re-pairing regenerates the pair key + ek, which silently
        // orphans phones holding the previous connection code. Back in the
        // LAN the core itself tells us the fresh code — apply it so the QR
        // really is a scan-once affair.
        final twin = existing.first;
        var changed = false;
        if (parsed.key.isNotEmpty && parsed.key != twin.hubKey) {
          twin.hubKey = parsed.key;
          changed = true;
        }
        if (parsed.ek.isNotEmpty && parsed.ek != twin.ek) {
          twin.ek = parsed.ek;
          changed = true;
        }
        if (parsed.hubUrl != twin.hub) {
          twin.hub = parsed.hubUrl; // the hub may live at a new address
          changed = true;
        }
        if (changed) {
          await _persist();
          debugPrint('hub twin healed from /relay/status (rotation picked up)');
        }
        return;
      }
      await _ensureTwinFallback(parsed, ap);
    } catch (e) {
      // 403 (guest/user role), relay off, transport hiccup — nothing to do
      debugPrint('hub twin provisioning skipped: $e');
    }
  }

  /// Silent credential sync for hub rides (admin phones, docs/client.md):
  /// the core tells us its CURRENT connection code over the tunnel — when a
  /// rotation happened while the phone was away (months out of the LAN), the
  /// fresh pair key / ek are applied for the NEXT attach. The running
  /// session keeps its legacy-key transport: the hub honors the previous
  /// pair key exactly for this recovery path.
  Future<void> _refreshHubCredentials() async {
    final ap = active;
    if (ap == null || !ap.viaHub || api?.tunnel == null) return;
    try {
      final st = await api!.relayStatus();
      final code = st['code'] as String?;
      if (st['enabled'] != true || code == null || code.isEmpty) return;
      final parsed = ParsedConnect.parse(code);
      if (parsed == null || parsed.homeId != ap.home) return;
      var changed = false;
      if (parsed.key.isNotEmpty && parsed.key != ap.hubKey) {
        ap.hubKey = parsed.key;
        changed = true;
      }
      if (parsed.ek.isNotEmpty && parsed.ek != ap.ek) {
        ap.ek = parsed.ek;
        changed = true;
      }
      if (parsed.hubUrl.isNotEmpty && parsed.hubUrl != ap.hub) {
        ap.hub = parsed.hubUrl;
        changed = true;
      }
      if (changed) {
        await _persist();
        debugPrint('hub credentials refreshed remotely (rotation picked up)');
      }
    } catch (e) {
      // non-admin phone / relay hiccup — nothing to heal remotely
      debugPrint('hub credential refresh skipped: $e');
    }
  }

  Future<void> _ensureTwinFallback(ParsedConnect parsed, ServerProfile ap) async {
    final twin = ServerProfile(
        url: parsed.hubUrl,
        hub: parsed.hubUrl,
        home: parsed.homeId,
        hubKey: parsed.key,
        ek: parsed.ek)
      ..name = ap.name
      ..color = ap.color;
    profiles.add(twin);
    await _persist();
    debugPrint('hub twin saved from /relay/status (home ${parsed.homeId})');
  }

  /// ONE silent LAN→hub failover: the active LAN house failed at the
  /// transport level (left the Wi-Fi, core rebooting, hotspot blast) and a
  /// SAVED hub twin of the SAME home exists → re-attach through the hub and
  /// report true (the caller retries the same operation on the new transport).
  Future<bool> _maybeFailoverToHub() async {
    final ap = active;
    if (ap == null || ap.viaHub || ap.home.isEmpty) return false;
    final twins = profiles
        .where((p) =>
            p.viaHub &&
            p.home == ap.home &&
            p.hub.isNotEmpty &&
            p.hubKey.isNotEmpty)
        .toList();
    if (twins.isEmpty) return false;
    final hp = twins.first;
    debugPrint(
        'failover: LAN ${ap.url} unreachable — switching to hub ${hp.hub}');
    try {
      final ok = await connectViaHub(
          'holai://connect?hub=${Uri.encodeComponent(hp.hub)}'
          '&home=${Uri.encodeComponent(hp.home)}'
          '&key=${Uri.encodeComponent(hp.hubKey)}');
      if (ok && (api?.token == null || (api!.token ?? '').isEmpty)) {
        // reuse the token of the twin (or the LAN one if the twin has none) so
        // the retry DOESN'T ask for a re-login mid-voice-request
        api?.token = ap.token;
        active?.token = ap.token; // the twin keeps it: the next start out of
        await _persist(); // LAN restores straight into the home screen
        try {
          user = await api!.me();
        } catch (_) {
          api?.token = null;
        }
      }
      return ok;
    } catch (e) {
      debugPrint('failover to hub failed: $e');
      return false;
    }
  }

  /// Cheap reachability precheck for the login screen ("is the target even
  /// alive before the user retries a password against it"): a saved hub
  /// profile answers with its tunnel socket state (instant), a LAN profile
  /// re-probes the core's health endpoint.
  Future<bool> serviceAlive() async {
    final api = this.api;
    if (api == null) return false;
    final tunnel = api.tunnel;
    if (tunnel != null) return tunnel.connected;
    try {
      return await HolaiApi.probe(api.baseUrl);
    } catch (_) {
      return false;
    }
  }

  /// Automatic hub→LAN return (docs/client.md): while the app rides the hub
  /// tunnel, the LAN twin of the same home is probed every 10 s. Two alive
  /// probes in a row (hysteresis against flapping at the Wi-Fi edge) and the
  /// app silently switches back to the LAN core — connect() reuses the saved
  /// token, so the home screen never blinks. The timer runs for the whole
  /// app life; every condition is re-checked inside, so a LAN profile, a
  /// logged-out state or a busy connect simply idles it.
  Future<void> _maybeReturnToLan() async {
    final ap = active;
    if (!isAuthenticated ||
        ap == null ||
        !ap.viaHub ||
        _connectingBusy ||
        _sweeping ||
        (DateTime.now().isBefore(_manualHubUntil ?? DateTime.fromMillisecondsSinceEpoch(0)))) {
      _lanAliveStreak = 0;
      return;
    }
    final lan = profiles
        .where((p) => !p.viaHub && p.home.isNotEmpty && p.home == ap.home)
        .toList();
    if (lan.isEmpty) {
      _lanAliveStreak = 0;
      return;
    }
    bool alive = false;
    try {
      alive = await HolaiApi.probe(lan.first.url);
    } catch (_) {}
    _lanAliveStreak = alive ? _lanAliveStreak + 1 : 0;
    if (_lanAliveStreak < 2) return; // one ping is not a homecoming
    _lanAliveStreak = 0;
    debugPrint('LAN ${lan.first.url} answers again — seamless hub→LAN return');
    await connect(lan.first.url); // same token, notifyListeners inside
  }

  // ---- automatic way-in (docs/client.md) -------------------------------

  /// In-flight marker of connect()/connectViaHub(): an availability sweep
  /// must not fight a user-led connect on the settings screen.
  bool _connectingBusy = false;

  /// What a manual connect is currently reaching for (profile url or hub) —
  /// the settings screen shows the row's loading placeholder from this.
  String? connectingTo;

  /// What the availability sweep is probing RIGHT NOW ("LAN 192.168…",
  /// "hub hub.example.com", a house name) — the offline screen reports it
  /// live instead of a faceless spinner.
  String sweepTarget = '';

  /// A user-led switch to the hub twin suppresses the automatic LAN-return
  /// for a while (the auto-return exists for UNINTENDED hub rides — left
  /// Wi-Fi; an explicit choice deserves a grace window).
  DateTime? _manualHubUntil;

  /// A full availability sweep is running or the watch already probes.
  bool _sweeping = false;
  Timer? _reachTimer;
  Timer? _lanReturnTimer;
  int _lanAliveStreak = 0;

  /// One availability sweep over ALL saved houses — automatic way-in
  /// (docs/client.md). Order: the LAN URI of the ACTIVE house first (it is
  /// the cheap, trusted transport), then its hub twin (remote access), then
  /// every other saved house — LAN ones before remote ones (a tunnel
  /// handshake costs seconds; a LAN probe milliseconds). The first profile
  /// that answers becomes active (connect/connectViaHub reuse tokens, so
  /// the switch is seamless). RETURNS true when any house is reachable —
  /// without switching if the active one itself already answers.
  /// Follow-up guest: the active house's token may be lent to a same-home
  /// twin for the seamless return to the home screen.
  Future<bool> reachHome() async {
    if (_connectingBusy || _sweeping) return false;
    final act = active;
    if (act == null) return false;
    _sweeping = true;
    try {
      // candidates in sweep order (dedup by identity)
      final cands = <ServerProfile>[];
      void add(ServerProfile p) {
        if (!cands.contains(p)) cands.add(p);
      }

      add(act);
      if (act.home.isNotEmpty) {
        for (final p in act.viaHub
            ? profiles.where((x) => !x.viaHub && x.home == act.home)
            : profiles.where((x) => x.viaHub && x.home == act.home)) {
          add(p); // the active house's twin: 2nd check
        }
      }
      final actHome = act.home;
      for (final p in profiles.where((x) => !x.viaHub && x.home != actHome)) {
        add(p);
      }
      for (final p in profiles.where((x) => x.viaHub && x.home != actHome)) {
        add(p);
      }

      // stay on the fast answer: if the ACTIVE profile itself is alive
      // there's nothing to switch — login/guest retry the usual way
      if (!act.viaHub) {
        bool alive = false;
        try {
          alive = await HolaiApi.probe(act.url);
        } catch (_) {}
        if (alive) {
          reachability = Reachability.alive;
          return true;
        }
      } else if ((api?.tunnel?.connected ?? false)) {
        reachability = Reachability.alive;
        return true;
      }

      for (final c in cands) {
        bool ok;
        if (c.viaHub) {
          if (c.hub.isEmpty || c.home.isEmpty || c.hubKey.isEmpty) continue;
          sweepTarget = 'hub ${c.hub}';
          notifyListeners();
          ok = await connectViaHub(
              'holai://connect?hub=${Uri.encodeComponent(c.hub)}'
              '&home=${Uri.encodeComponent(c.home)}'
              '&key=${Uri.encodeComponent(c.hubKey)}'
              '${c.ek.isEmpty ? '' : '&ek=${Uri.encodeComponent(c.ek)}'}');
        } else {
          sweepTarget = 'LAN ${c.name ?? c.url}';
          notifyListeners();
          ok = await connect(c.url); // probe runs inside
        }
        if (!ok) continue;
        // a same-home twin borrows the ACTIVE house's token so the switch
        // is seamless (a restored far twin without its own token)
        final lendToken =
            !isAuthenticated && act.home == c.home ? act.token ?? '' : '';
        if (lendToken.isNotEmpty &&
            (api?.token == null || (api!.token ?? '').isEmpty)) {
          api?.token = lendToken;
          c.token = lendToken; // the twin keeps it: the next start out of
          await _persist(); // LAN restores straight into the home screen
          try {
            user = await api!.me();
          } catch (_) {
            api?.token = null;
          }
        }
        reachability = Reachability.alive;
        return true;
      }
      reachability = Reachability.dead;
      return false;
    } finally {
      _sweeping = false;
      sweepTarget = '';
      notifyListeners();
    }
  }

  /// Auto-recovery watch (docs/client.md): while nothing answers, sweep
  /// every 5 s. The come-back case — the user walks back into the LAN
  /// range, the core reboots, the hub comes up — needs NO user action: the
  /// sweep switches to the answering transport and the UI returns to the
  /// login (or home, if the token was restored) automatically. The watch is
  /// ONE instance: LoginScreen and the offline screen may call it both.
  void startReachabilityWatch() {
    if (_reachTimer != null) return;
    _reachTimer = Timer.periodic(const Duration(seconds: 5), (_) => _watchTick());
    unawaited(_watchTick()); // first sweep right away, not in 5 s
  }

  Future<void> _watchTick() async {
    // runs while there is no confirmed way in — including an
    // AUTHENTICATED session whose transport died: the sweep either
    // switches to an answering twin (seamless, nobody notices) or, when
    // nothing answers anywhere, reachability=dead kicks the UI to the
    // offline screen (main.dart checks it before the authenticated state)
    if (!hasServer || profiles.isEmpty || reachability == Reachability.alive) {
      stopReachabilityWatch();
      return;
    }
    final ok = await reachHome();
    if (ok) {
      stopReachabilityWatch();
      notifyListeners(); // login / offline / home react via ListenableBuilder
    }
  }

  void stopReachabilityWatch() {
    _reachTimer?.cancel();
    _reachTimer = null;
  }

  /// Verifies (by signature) and connects to `rawUrl`. The instance joins the
  /// saved houses list as the active one; a previously stored token for this
  /// URL is reused, so returning houses work without re-login (seamless switch).
  /// One idle-safe watcher for the whole app life (see _maybeReturnToLan) —
  /// started as soon as a house is actually attached (LAN connect OR a hub
  /// ride via connectViaHub/startup restore); before that it has nothing to
  /// watch (and widget tests would leak the timer).
  void _ensureLanReturnTimer() {
    if (_lanReturnTimer != null) return;
    _lanReturnTimer = Timer.periodic(const Duration(seconds: 10), (_) => unawaited(_maybeReturnToLan()));
  }

  Future<bool> connect(String rawUrl) async {
    _ensureLanReturnTimer();
    if (_connectingBusy) return false;
    _connectingBusy = true;
    connectingTo = rawUrl;
    notifyListeners();
    try {
      final url = HolaiApi.normalize(rawUrl);
      if (!await HolaiApi.probe(url)) {
        lastError = t('connectNone', {'url': url});
        notifyListeners();
        return false;
      }
      final newApi = HolaiApi(url);
      Map<String, dynamic>? home;
      try {
        home = await newApi.health();
      } catch (_) {
        // health is public; failure is unexpected but non-fatal
      }

      final existing = profiles.where((p) => p.url == url).toList();
      final profile =
          existing.isNotEmpty ? existing.first : ServerProfile(url: url);
      if (existing.isEmpty) profiles.add(profile);
      active = profile;
      api = newApi;
      user = null;

      final homeMap = home?['home'];
      if (homeMap is Map) {
        final name = homeMap['name'];
        final color = homeMap['color'];
        if (name is String && name.isNotEmpty) profile.name = name;
        if (color is String && color.isNotEmpty) profile.color = color;
      }
      // latched identity: this instance's hub-pairing homeId (same value the
      // QR twin carries) — the shared-history key after that
      final homeId = home?['homeId'];
      if (homeId is String && homeId.isNotEmpty) profile.home = homeId;

      // Seamless switch: reuse the token stored for this house if still valid.
      if ((profile.token ?? '').isNotEmpty) {
        newApi.token = profile.token;
        try {
          user = await newApi.me();
        } catch (e) {
          // only a real auth rejection kills the token — a transport failure
          // (flaky LAN) must not wipe a working session
          if (_isAuthReject(e)) {
            newApi.token = null;
            profile.token = null;
          }
          user = null;
        }
      }

      lastError = '';
      reachability = Reachability.alive; // a manual connect is way in too
      await _ensureHubTwin();
      await _refreshHubCredentials();
      await _persist();
      unawaited(catchUpEvents()); // missed pushes while away (deep alarms)
      notifyListeners();
      return true;
    } on ApiException catch (e) {
      lastError = e.message;
      notifyListeners();
      return false;
    } catch (e) {
      // network-level failure (socket/timeout/TLS) — a friendly, localized
      // note for the user + the exact address it failed to reach; the raw
      // exception stays in the debug log
      debugPrint('connect failed: $e');
      lastError = '${t('serviceUnavailable')}\n→ $targetLabel';
      notifyListeners();
      return false;
    } finally {
      _connectingBusy = false;
      connectingTo = null;
      notifyListeners();
    }
  }

  /// Remote access: scans the admin "Remote access" QR (or a
  /// pasted `holai://connect?...` string) and attaches through the public hub.
  Future<bool> connectViaHub(String rawCode, {bool manual = false}) async {
    final parsed = ParsedConnect.parse(rawCode);
    if (parsed == null) {
      lastError = 'this is not a holai connection code';
      notifyListeners();
      return false;
    }
    if (_connectingBusy) return false;
    // the automatic hub→LAN return must also work for sessions that ride
    // the hub (a phone that came back into the LAN range while the app was
    // attached to the hub twin)
    _ensureLanReturnTimer();
    _connectingBusy = true;
    connectingTo = parsed.hubUrl;
    notifyListeners();
    try {
      // signature check on the hub itself (public /health, app: "holai-hub")
      final hb = await http_probe_hub(parsed.hubUrl);
      if (hb != null) {
        lastError = 'no hub answering at ${parsed.hubUrl} — $hb';
        notifyListeners();
        return false;
      }
      final tunnel = TunnelTransport(
          hubUrl: parsed.hubUrl,
          homeId: parsed.homeId,
          key: parsed.key,
          ek: parsed.ek);
      await tunnel.connect();
      final url = parsed.hubUrl; // used only as a label/identity
      final existing =
          profiles.where((p) => p.viaHub && p.home == parsed.homeId).toList();
      final profile = existing.isNotEmpty
          ? existing.first
          : ServerProfile(
              url: url,
              hub: parsed.hubUrl,
              home: parsed.homeId,
              hubKey: parsed.key,
              ek: parsed.ek);
      if (existing.isEmpty) profiles.add(profile);
      // a rotation produces a fresh QR (pair key + ek) — rescan must update;
      // a rebuilt code WITHOUT ek (old saved twin) must not wipe the key
      if (parsed.key.isNotEmpty) profile.hubKey = parsed.key;
      if (parsed.ek.isNotEmpty) profile.ek = parsed.ek;
      if (parsed.hubUrl.isNotEmpty && parsed.hubUrl != profile.hub) {
        profile.hub = parsed.hubUrl; // the hub may live at a new address
      }
      active = profile;
      api = HolaiApi(url, tunnel: tunnel);
      user = null;

      // refresh the house identity through the tunnel: the core /health gives
      // the human name/color and confirms homeId — the shared-history key of
      // the LAN twin equals this one, so both profiles see ONE chat history
      try {
        final hc = await api!.health();
        final hm = hc['home'];
        if (hm is Map) {
          final nm = hm['name'];
          final cl = hm['color'];
          if (nm is String && nm.isNotEmpty) profile.name = nm;
          if (cl is String && cl.isNotEmpty) profile.color = cl;
        }
        final aid = hc['homeId'];
        if (aid is String && aid.isNotEmpty && aid != parsed.homeId)
          profile.home = aid;
        await _persist();
      } catch (_) {
        // identity refresh is best-effort; the QR values stay authoritative
      }

      // reuse the saved token for this house (end-to-end authorization)
      if ((profile.token ?? '').isNotEmpty) {
        api!.token = profile.token;
        // the tunnel often flakes right after the handshake — retry the
        // identity check a few times before giving up: a transient failure
        // here dumped the user to the LOGIN screen although the token was
        // perfectly fine (a manual switch landed on login, not home)
        for (var attempt = 0; attempt < 3 && user == null; attempt++) {
          try {
            user = await api!.me();
          } catch (e) {
            // only a real auth rejection kills the token — a transport
            // failure must not wipe a working session
            if (_isAuthReject(e)) {
              api!.token = null;
              profile.token = null;
              break;
            }
            if (attempt < 2) await Future.delayed(const Duration(milliseconds: 1500));
          }
        }
      }

      lastError = '';
      reachability = Reachability.alive; // a manual connect is way in too
      if (manual) _manualHubUntil = DateTime.now().add(const Duration(minutes: 2));
      _startEvents(profile); // remote: hub push · LAN: events websocket
      await _persist();
      unawaited(catchUpEvents()); // missed pushes while away (deep alarms)
      notifyListeners();
      return true;
    } on ApiException catch (e) {
      lastError = e.message;
      notifyListeners();
      return false;
    } catch (e) {
      // non-Api failures too (connect timeout = TimeoutException etc.) — the
      // caller's busy state must never stick on a silently swallowed throw.
      // The label must name the TARGET OF THE ATTEMPT, not the previously
      // active profile (the switch happens deep inside the try)
      debugPrint('connectViaHub failed: $e');
      lastError =
          '${t('serviceUnavailable')}\n→ ${parsed.hubUrl} → home ${parsed.homeId}';
      notifyListeners();
      return false;
    } finally {
      _connectingBusy = false;
      connectingTo = null;
      notifyListeners();
    }
  }

  /// Removes a house from the saved list; if it was active, the next saved
  /// house becomes active (or the setup screen shows when none is left).
  Future<void> removeServer(String url) async {
    profiles.removeWhere((p) => p.url == url);
    if (active?.url == url) {
      active = null;
      api = null;
      user = null;
      if (profiles.isNotEmpty) {
        await connect(profiles.first.url);
        return;
      }
    }
    _startEvents(active);
    await _persist();
    notifyListeners();
  }

  /// Leaves the setup state ("Change server") while keeping the saved houses.
  Future<void> disconnect() async {
    active = null;
    api = null;
    user = null;
    _startEvents(null);
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_kActiveUrl);
    notifyListeners();
  }

  Future<bool> login(String username, String password) async {
    lastError = '';
    try {
      user = await api!.login(username, password);
      active?.token = api!.token;
      await _persist();
      if (!(active?.viaHub ?? false) && _lan == null) _startEvents(active);
      await _ensureHubTwin();
      unawaited(catchUpEvents()); // missed pushes while logged out / offline
      notifyListeners();
      return true;
    } on ApiException catch (e) {
      lastError = e.message;
      notifyListeners();
      return false;
    } catch (e) {
      // network-level failures (socket timeouts, refused) must NOT escape:
      // an escaped throw leaves the login screen's busy flag stuck forever
      debugPrint('login failed: $e');
      if (await _maybeFailoverToHub() && api != null) {
        // the LAN twin was dead but the hub twin saved the session — retry
        try {
          user = await api!.login(username, password);
          active?.token = api!.token;
          await _persist();
          notifyListeners();
          lastError = '';
          notifyListeners();
          return true;
        } catch (e2) {
          debugPrint('login failed on the hub twin too: $e2');
        }
      }
      lastError = '${t('serviceUnavailable')}\n→ $targetLabel';
      notifyListeners();
      return false;
    }
  }

  Future<bool> loginGuest() async {
    lastError = '';
    try {
      user = await api!.loginGuest();
      active?.token = api!.token;
      await _persist();
      if (!(active?.viaHub ?? false) && _lan == null) _startEvents(active);
      notifyListeners();
      return true;
    } on ApiException catch (e) {
      lastError = e.message;
      notifyListeners();
      return false;
    } catch (e) {
      debugPrint('loginGuest failed: $e');
      lastError = '${t('serviceUnavailable')}\n→ $targetLabel';
      notifyListeners();
      return false;
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // coming back from the background: Android/iOS suspend sockets, so the
    // events websocket may have been silently dead — fetch what was missed
    if (state == AppLifecycleState.resumed) {
      unawaited(catchUpEvents());
    }
  }

  Future<void> signOut() async {
    user = null;
    if (api != null) api!.token = null;
    active?.token = null;
    await _persist();
    notifyListeners();
  }

  // ---------- chat sessions (history) ----------

  /// Starts a fresh chat: a new empty session becomes the open feed and the
  /// active session. Used by the new-chat icon after the home's last reply.
  void newChat() {
    final house = houseKey;
    if (house.isEmpty) return;
    _activeByHouse[house] = _newSession(house).id;
    _persistSessions();
    notifyListeners();
  }

  /// Shows a session from the history list on the home screen.
  void openSession(String id) {
    final house = houseKey;
    if (_sessionFor(house, id) == null) return;
    _activeByHouse[house] = id;
    _persistSessions();
    notifyListeners();
  }

  /// Removes a session from the history after the confirm dialog in the
  /// history screen. If it was open, the feed falls back to the newest
  /// remaining session (an empty fresh one when deleting the last).
  void deleteSession(String id) {
    final house = houseKey;
    final removed = _sessionFor(house, id) != null;
    _sessions.removeWhere((s) => s.id == id && s.house == house);
    if (!removed) return;
    if (_activeByHouse[house] == id) {
      _activeByHouse.remove(house); // the next `history` read re-pins a session
    }
    _persistSessions();
    notifyListeners();
  }

  void _persistSessions() {
    SharedPreferences.getInstance().then((prefs) {
      try {
        // Keep the per-house cap: among the oldest sessions keep the open one.
        final byHouse = <String, List<ChatSession>>{};
        for (final s in _sessions) {
          byHouse[s.house] = [...(byHouse[s.house] ?? <ChatSession>[]), s];
        }
        for (final list in byHouse.values) {
          list.sort((a, b) => a.startedAt.compareTo(b.startedAt));
          final activeId = _activeByHouse[list.first.house] ?? '';
          while (list.length > _sessionCap) {
            final victim = list.removeAt(0);
            if (victim.id != activeId) _sessions.remove(victim);
          }
        }
        prefs.setString(
            _kSessions, jsonEncode([for (final s in _sessions) s.toJson()]));
        prefs.setString(_kActiveSession, jsonEncode(_activeByHouse));
      } catch (_) {
        // best-effort; a failed save must not break the session
      }
    });
  }

  Future<void> _persist() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(
        _kServers, jsonEncode([for (final p in profiles) p.toJson()]));
    await prefs.setString(_kActiveUrl, active?.url ?? '');
  }

  // ---------- missed-event catch-up ----------

  /// Per-house cursor (ISO ts of the last seen moderate/alarm event) — the
  /// catch-up boundary. Server events reach the phone ONLY through a live
  /// websocket: an app being updated, a backgrounded phone (sockets
  /// suspended) or a reboot silently misses pushes — this fetches them
  /// afterwards so a camera detection is never lost (docs/client.md).
  final Map<String, String> _eventCursors = {};
  bool _catchUpBusy = false;

  Future<void> _loadEventCursors() async {
    final prefs = await SharedPreferences.getInstance();
    try {
      final raw = jsonDecode(prefs.getString(_kEventCursor) ?? '{}');
      if (raw is Map) {
        for (final e in raw.entries) {
          if (e.value is String) _eventCursors[e.key as String] = e.value as String;
        }
      }
    } catch (_) {/* corrupt map — start fresh */}
  }

  void _persistEventCursors() {
    SharedPreferences.getInstance().then((prefs) {
      prefs.setString(_kEventCursor, jsonEncode(_eventCursors));
    });
  }

  void _advanceEventCursor(String ts) {
    final house = houseKey;
    if (house.isEmpty || ts.isEmpty) return;
    if ((_eventCursors[house] ?? '').compareTo(ts) >= 0) return;
    _eventCursors[house] = ts;
    _persistEventCursors();
  }

  /// Fetches moderate/alarm events missed since the cursor and feeds them
  /// through the normal event handler: they land as cards in the chat feed.
  /// STALE ones (older than [freshWindow]) arrive without their priority so
  /// they do not replay the siren / a two-day-old notification; fresh ones
  /// notify normally. Runs once per attach/resume, never concurrently.
  Future<void> catchUpEvents() async {
    if (_catchUpBusy) return;
    if (api == null || active == null || user == null) return;
    if (reachability != Reachability.alive) return;
    final house = houseKey;
    if (house.isEmpty) return;
    _catchUpBusy = true;
    try {
      // first attach of a house: start from "yesterday" — enough to recover
      // an offline stretch without replaying the whole audit history
      final since = _eventCursors[house] ??
          DateTime.now().subtract(const Duration(hours: 24)).toUtc().toIso8601String();
      _eventCursors[house] = since;
      final missed = await api!.alarmsSince(since);
      final freshWindow = DateTime.now().subtract(const Duration(minutes: 10));
      for (final raw in missed) {
        if (raw is! Map) continue;
        final ev = Map<String, dynamic>.from(raw);
        // reconstruct the live event shape: the catch-up feed carries the
        // original payload (title/body/audioId) packed into `params`
        final params = ev['params'];
        if (params is String && params.isNotEmpty) {
          try {
            final p = jsonDecode(params);
            if (p is Map) {
              for (final k in ['title', 'body', 'audioId', 'by', 'transcript']) {
                if (p[k] != null && ev[k] == null) ev[k] = p[k];
              }
            }
          } catch (_) {/* text stays the fallback */}
        }
        if (ev['type'] != 'notify') continue; // only event cards are replayed
        final ts = DateTime.tryParse('${ev['ts']}') ?? DateTime.now();
        _advanceEventCursor('${ev['ts']}');
        final fresh = ts.isAfter(freshWindow);
        // stale → priority stripped: a silent card, no siren, no notification
        _onEvent(fresh ? ev : {...ev, 'priority': null});
      }
    } catch (e) {
      debugPrint('event catch-up failed: $e');
    } finally {
      _catchUpBusy = false;
    }
  }

  // ---------- server push ----------

  /// Remote house → receive-only hub listen tunnel; LAN house → events
  /// websocket. `null` = stop listening.
  void _startEvents(ServerProfile? profile) {
    _pushSub?.cancel();
    _pushSub = null;
    _push?.dispose();
    _push = null;
    _lan?.dispose();
    _lan = null;
    if (profile == null) return;

    if (profile.viaHub) {
      final push = TunnelPush(
          hubUrl: profile.hub,
          homeId: profile.home,
          key: profile.hubKey,
          ek: profile.ek);
      _push = push;
      push.start();
      _pushSub = push.events.listen(_onEvent);
    } else if ((profile.token ?? '').isNotEmpty) {
      final lan = LanEvents(baseUrl: profile.url);
      _lan = lan;
      lan.start(profile.token!);
      _pushSub = lan.events.listen(_onEvent);
    }
    // LAN profiles logging in later get events via [login]/[loginGuest].
  }

  /// Reactions to server events (same handler LAN + remote):
  ///  - chat events append to the conversation like a spoken reply would,
  ///  - notify events (camera detections etc.) land as event cards — the
  ///    feed keeps everything, nothing hides the previous message,
  ///  - voice notification when the event carries a TTS audioId,
  ///  - event priority (docs/client.md "Event priorities"): moderate → a
  ///    local notification on the phone; alarm → notification + the siren
  ///    looping until the user stops it — even from the background.
  void _onEvent(Map<String, dynamic> e) {
    _serverEvents.add(e);
    final type = e['type'] as String?;
    // advance the catch-up cursor for everything that carries a server ts —
    // the boundary must never lag behind a live event
    final ts = e['ts']?.toString() ?? '';
    if (ts.isNotEmpty) _advanceEventCursor(ts);
    // AI permission gate (docs/architecture.md): a consent request needs
    // the user's yes — a dialog on the home screen (Allow once / always /
    // deny). Mine, or everything for an admin (the speaker user's asks are
    // confirmable from the phone too).
    if (type == 'consent.request') {
      final id = e['id']?.toString() ?? '';
      final mine = (e['userId'] ?? '').toString() == (user?['id'] ?? '').toString();
      final admin = (user?['role'] ?? '') == 'admin';
      if (id.isNotEmpty && (mine || admin) && !consentRequests.any((r) => r['id'] == id)) {
        consentRequests.add(Map<String, dynamic>.from(e));
        notifyListeners();
      }
      return; // never a feed card
    }
    if (type == 'consent.done') {
      final id = e['id']?.toString() ?? '';
      final before = consentRequests.length;
      consentRequests.removeWhere((r) => r['id'] == id);
      if (consentRequests.length != before) notifyListeners();
      return;
    }
    // PRIORITY: events happen in the future; the admin tags the dangerous
    // ones by rule (dashboard → Event priorities). Alarm first — it must
    // interrupt everything.
    final priority = e['priority'] as String?;
    if (priority == 'alarm' || priority == 'moderate') {
      final text = (e['body'] ?? e['message'] ?? e['text'] ?? e['reply'] ?? '').toString();
      if (text.isNotEmpty || priority == 'alarm') {
        // the event's own title ("Camera Site hut") beats the generic label
        final heading = (e['title'] ?? '').toString();
        EventNotifications.instance.show(
          title: heading.isNotEmpty
              ? heading
              : (priority == 'alarm' ? t('alarm') : t('moderateEvent')),
          body: text,
          alarm: priority == 'alarm',
        );
      }
      if (priority == 'alarm') {
        AlarmPlayer.instance.start();
        alarmActive = true;
      }
    }
    if (type != 'chat' && type != 'notify' && type != 'dictation') return;
    // dictation events: the INITIATOR's client already added the card from
    // its own response — everyone else sees the event's transcript head
    if (type == 'dictation') {
      if ((e['by'] as String?) == (user?['username'] as String?)) return;
      final text = (e['text'] ?? '') as String;
      if (text.isEmpty) return;
      _remember(ChatTurn(
        mine: false,
        text: text,
        at: DateTime.now(),
        house: houseKey,
        kind: 'dictation',
        args: {
          'minutes': e['minutes'],
          'target': e['target'],
          'doc': e['doc'],
          'audioId': e['audioId'],
        },
      ));
      notifyListeners();
      return;
    }
    final text = (e['body'] ?? e['reply'] ?? '') as String;
    if (text.isNotEmpty) {
      // an event title ("Camera Site hut") is part of the message — a bare
      // "person detected" would not say WHICH camera saw it
      final heading = (e['title'] ?? '').toString();
      final full = heading.isNotEmpty && !text.startsWith(heading)
          ? '$heading · $text'
          : text;
      lastTranscript = (e['transcript'] ?? '') as String;
      lastMessage = full;
      lastTool = e['tool'] as String?;
      lastAgent = e['provider'] as String?;
      final house = houseKey;
      final now = DateTime.now();
      if (type == 'notify') {
        _remember(ChatTurn(
          mine: false,
          text: full,
          tool: e['tool'] as String?,
          at: now,
          house: house,
          kind: 'notify',
        ));
      } else {
        _rememberExchange(asked: lastTranscript, reply: text, tool: lastTool, agent: lastAgent);
      }
      notifyListeners();
    }
    final audioId = e['audioId'];
    if (playbackVoice && audioId is String && audioId.isNotEmpty)
      _play(audioId);
  }
  // ---------- local chat history (sessions) ----------

  void _remember(ChatTurn turn) {
    if (turn.text.isEmpty) return;
    final house = turn.house;
    if (house.isEmpty) return;
    _ensureSession(house);
    final session = _sessionFor(house, _activeByHouse[house] ?? '');
    if (session == null) return;
    session.turns.add(turn);
    if (session.turns.length > _historyCap) {
      session.turns.removeRange(0, session.turns.length - _historyCap);
    }
    _persistSessions();
    notifyListeners();
  }

  /// Appends the just-exchanged pair (my command + the server's reply).
  void _rememberExchange({
    required String asked,
    required String reply,
    String? tool,
    String? agent,
    Map<String, dynamic>? args,
  }) {
    final house = houseKey;
    final now = DateTime.now();
    _remember(ChatTurn(mine: true, text: asked, at: now, house: house));
    _remember(ChatTurn(
        mine: false,
        text: reply,
        tool: tool,
        agent: agent,
        args: args,
        at: now,
        house: house));
  }

  Future<void> clearHistory() async {
    final house = houseKey;
    _sessions.removeWhere((s) => s.house == house);
    _activeByHouse.remove(house);
    _persistSessions();
    notifyListeners();
  }

  // ---------- voice / chat ----------

  Future<void> startRecording() async {
    phase = AppPhase.recording;
    lastError = '';
    notifyListeners();
  }

  Future<void> sendVoice(Uint8List wav) async {
    await _send(() => api!.voice(wav));
  }

  // ---------- dictation ----------

  String _randomId() {
    const chars = '0123456789abcdefghijklmnopqrstuvwxyz';
    final rnd = math.Random();
    return List.generate(32, (_) => chars[rnd.nextInt(36)]).join();
  }

  /// Starts a long dictation to a target: 'message' (conversation card +
  /// full recording), 'docs' (Google Doc append) or 'obsidian' (note append).
  Future<void> startDictation(String target, String? docName) async {
    if (phase != AppPhase.idle) return;
    lastError = '';
    final recorder = DictationRecorder();
    try {
      _dictId = _randomId();
      _dictTarget = target;
      _dictDoc = (docName?.trim().isNotEmpty ?? false) ? docName!.trim() : null;
      _dictStopping = false;
      _dictRecorder = recorder;
      dictStartedAt = DateTime.now();
      recorder.segments.listen((wav) => _uploadDictationSegment(wav));
      await recorder.start();
      phase = AppPhase.dictating;
      notifyListeners();
    } catch (e) {
      _dictId = null;
      dictStartedAt = null;
      _dictRecorder = null;
      try {
        await recorder.dispose();
      } catch (_) {}
      lastError = '${t('dictationFail')}: $e';
      notifyListeners();
    }
  }

  /// One completed segment: fire-and-forget upload (the server transcribes
  /// synchronously); a server-forced cap finalization ends the dictation.
  Future<void> _uploadDictationSegment(Uint8List wav) async {
    final id = _dictId;
    if (id == null || api == null) return;
    Map<String, dynamic> res;
    try {
      res = await api!.dictationChunk(id, wav, target: _dictTarget, doc: _dictDoc);
    } catch (e) {
      debugPrint('dictation chunk upload failed: $e');
      return;
    }
    if (res['final'] == true && phase == AppPhase.dictating) {
      await _endCappedDictation(res);
    }
  }

  /// Stops the dictation and delivers the transcript.
  Future<void> stopDictation() async {
    if (phase != AppPhase.dictating || _dictStopping) return;
    _dictStopping = true;
    phase = AppPhase.thinking;
    notifyListeners();
    final recorder = _dictRecorder;
    _dictRecorder = null;
    Uint8List? partial;
    try {
      partial = await recorder?.stopFinal();
    } catch (e) {
      debugPrint('dictation stop failed: $e');
    }
    unawaited(recorder?.dispose());
    final id = _dictId;
    _dictId = null;
    dictStartedAt = null;
    Map<String, dynamic>? res;
    if (id != null && api != null) {
      try {
        res = await api!.dictationChunk(
          id,
          partial,
          target: _dictTarget,
          doc: _dictDoc,
          isFinal: true,
        );
      } catch (e) {
        debugPrint('dictation final upload failed: $e');
        lastError = '${t('dictationFail')}: $e';
      }
    }
    if (res != null) _rememberDictation(res);
    final confirmId = res?['confirmAudioId'] as String?;
    _dictDoc = null;
    _dictTarget = 'message';
    _dictStopping = false;
    phase = AppPhase.idle;
    notifyListeners();
    if (playbackVoice && confirmId != null && confirmId.isNotEmpty) {
      await _play(confirmId);
    }
  }

  /// The server hit its duration cap while recording continued — stop the
  /// recorder and keep the server's own finalization (extra chunks would 409).
  Future<void> _endCappedDictation(Map<String, dynamic> res) async {
    final recorder = _dictRecorder;
    _dictRecorder = null;
    _dictId = null;
    dictStartedAt = null;
    _dictStopping = true;
    phase = AppPhase.thinking;
    notifyListeners();
    try {
      await recorder?.stopFinal();
    } catch (e) {
      debugPrint('dictation stop after cap failed: $e');
    }
    unawaited(recorder?.dispose());
    _rememberDictation(res);
    final confirmId = res['confirmAudioId'] as String?;
    _dictDoc = null;
    _dictTarget = 'message';
    _dictStopping = false;
    phase = AppPhase.idle;
    notifyListeners();
    if (playbackVoice && confirmId != null && confirmId.isNotEmpty) {
      await _play(confirmId);
    }
  }

  /// The delivered dictation as a feed card (kind 'dictation'; metadata in
  /// args). The full transcript rides `text` — for OTHER clients the server
  /// event carries only the head (they can fetch the rest via GET /dictation).
  void _rememberDictation(Map<String, dynamic> res) {
    final delivered = res['delivered'];
    final target = delivered is Map && delivered['target'] != null
        ? delivered['target'] as String
        : _dictTarget;
    final text = (res['text'] ?? '') as String;
    _remember(ChatTurn(
      mine: false,
      text: text,
      at: DateTime.now(),
      house: houseKey,
      kind: 'dictation',
      args: {
        'minutes': res['minutes'],
        'target': target,
        'doc': _dictDoc,
        'audioId': res['audioId'],
        if (delivered is Map && delivered['error'] != null)
          'error': delivered['error'],
      },
    ));
  }

  Future<void> sendText(String text) async {
    // the open chat rides along as AI context (history)
    await _send(() => api!.chat(text, history: chatContext()), userText: text);
  }

  /// Chat message with an attached photo/video.
  Future<void> sendTextMedia(
    String text,
    Uint8List bytes,
    String filename, {
    String? mimeType,
  }) async {
    await _send(
      () => api!.chatMedia(text, bytes, filename, mimeType: mimeType),
      userText: text,
    );
  }

  Future<void> _send(Future<Map<String, dynamic>> Function() call,
      {String? userText}) async {
    phase = AppPhase.thinking;
    lastError = '';
    notifyListeners();
    Map<String, dynamic> res;
    try {
      res = await call();
    } on ApiException catch (e) {
      lastError = e.message;
      phase = AppPhase.idle;
      notifyListeners();
      return;
    } catch (e) {
      // transport death in LAN mode (left Wi-Fi / core rebooting / a hung
      // network that only answers with the client timeout) — the silent
      // hub twin of the same house saves the exchange; retry ONCE there
      debugPrint('send transport failure: $e');
      final switched = await _maybeFailoverToHub();
      if (!switched) {
        lastError = '${t('serviceUnavailable')}\n→ $targetLabel';
        phase = AppPhase.idle;
        // no twin to fail over to — the availability watch takes over:
        // it auto-switches when something answers, or kicks to the
        // offline screen when nothing does (and keeps checking there)
        startReachabilityWatch();
        notifyListeners();
        return;
      }
      try {
        res = await call();
      } catch (e2) {
        lastError = '${t('serviceUnavailable')}\n→ $targetLabel';
        debugPrint('send failed on the hub twin too: $e2');
        phase = AppPhase.idle;
        startReachabilityWatch();
        notifyListeners();
        return;
      }
    }
    lastTranscript = (res['transcript'] ?? '') as String;
    lastTool = res['tool'] as String?;
    lastAgent = res['rationale'] as String?;
    lastArgs = res['args'] == null
        ? null
        : Map<String, dynamic>.from(res['args'] as Map);
    lastMessage = _spokenMessage(res);
    _rememberExchange(
      asked: lastTranscript.isNotEmpty ? lastTranscript : (userText ?? ''),
      reply: lastMessage ?? '',
      tool: lastTool,
      agent: lastAgent,
      args: lastArgs,
    );
    final audioId = res['audioId'] as String?;
    phase = AppPhase.idle;
    notifyListeners();
    // "play all times or mute" — muted users just read (docs/client.md).
    if (playbackVoice && audioId != null && audioId.isNotEmpty) {
      await _play(audioId);
    }
  }

  String _spokenMessage(Map<String, dynamic> res) {
    final result = res['result'];
    if (result is Map) {
      final m = result['message'];
      if (m is String && m.isNotEmpty) return m;
    }
    final reply = res['reply'];
    if (reply is String && reply.isNotEmpty) return reply;
    return t('done');
  }

  Future<void> _play(String audioId) async {
    try {
      final bytes = await api!.audio(audioId);
      await _player.setAudioSource(await ttsSource(bytes));
      await _player.play();
    } catch (e) {
      // Playback is best-effort; the user always reads the response. Surface
      // the reason in the run log so a silent speaker stays debuggable.
      debugPrint('voice playback failed: $e');
    }
  }

  /// Replays a dictation's full recording (a media entry with wav bytes).
  Future<void> playMedia(String mediaId) async {
    try {
      final bytes = await api!.media(mediaId);
      await _player.setAudioSource(await ttsSource(bytes));
      await _player.play();
    } catch (e) {
      debugPrint('media playback failed: $e');
    }
  }

  /// Long-press on a chat message: speaks the message text through
  /// `POST /tts` (regardless of the playbackVoice mute — this is an explicit
  /// user action). Returns false when the TTS container is unreachable.
  Future<bool> speakText(String text) async {
    try {
      final bytes = await api!.tts(text);
      await _player.setAudioSource(await ttsSource(bytes));
      await _player.play();
      return true;
    } catch (e) {
      debugPrint('tts playback failed: $e');
      return false;
    }
  }

  Future<void> saveQuickCommands(
      List<String> labels, List<String> texts) async {
    quickTexts = texts;
    if (labels.length == texts.length) quickLabels = List.unmodifiable(labels);
    final prefs = await SharedPreferences.getInstance();
    await prefs.setStringList(_kQuick, texts);
    await prefs.setStringList(_kQuickLabels, List.of(quickLabels));
    notifyListeners();
  }

  /// Interface language (docs/client.md): null = system default.
  Future<void> setUiLanguage(String? code) async {
    // the quick-command texts come from the language table at first run and
    // persist (user edits must survive) — an UNEDITED set follows a later
    // language switch instead of freezing in the launch language
    final oldDefaults = List.of(_defaultQuickTexts);
    if (code == null) {
      uiLang = WidgetsBinding.instance.platformDispatcher.locale.languageCode;
    } else {
      uiLang = code;
    }
    if (listEquals(quickTexts, oldDefaults)) {
      quickTexts = List.of(_defaultQuickTexts);
    }
    final prefs = await SharedPreferences.getInstance();
    if (code == null) {
      await prefs.remove(_kUiLang);
    } else {
      await prefs.setString(_kUiLang, code);
    }
    if (listEquals(quickTexts, List.of(_defaultQuickTexts))) {
      await prefs.setStringList(_kQuick, quickTexts);
    }
    notifyListeners();
  }

  /// Whether a session older than the newest one is open (the feed shows it
  /// with a `history` chip so it is clear it is not the live chat).
  bool get viewingOlderSession {
    final house = houseKey;
    final id = _activeByHouse[house];
    if (id == null) return false;
    final current = _sessionFor(house, id);
    if (current == null) return false;
    final latest = _sessions.where((s) => s.house == house).fold<ChatSession?>(
        null,
        (best, s) =>
            (best == null || s.startedAt.isAfter(best.startedAt)) ? s : best);
    return latest != null && latest.id != current.id;
  }

  Future<void> setPlaybackVoice(bool value) async {
    playbackVoice = value;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_kPlayback, value);
    notifyListeners();
  }

  @override
  void dispose() {
    _errorTimer?.cancel();
    _lanReturnTimer?.cancel();
    _reachTimer?.cancel();
    unawaited(_dictRecorder?.dispose());
    _dictRecorder = null;
    _startEvents(null);
    _serverEvents.close();
    _player.dispose();
    super.dispose();
  }
}
