import 'dart:async';

import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../i18n.dart';
import '../state/app.dart';
import '../ui/toast.dart';
import '../utils/recorder.dart';
import '../widgets/onboarding_tour.dart';
import 'audit_screen.dart';
import 'dashboard_screen.dart';
import 'history_screen.dart';
import 'settings_screen.dart';

/// Main screen (docs/client.md):
///  - center microphone: tap → speak → tap → stop & send
///  - long press → text field mode (just chatting)
///  - 4 programmed quick-command buttons at the bottom
///  - history icon → past conversations, cogs top right → client settings
///  - dashboard: the second page — swipe left from the chat or tap the
///    dashboard icon in the app bar; on the dashboard the same spot shows
///    a chat icon to swipe/tap back (docs/client.md "Dashboard tab")
class HomeScreen extends StatefulWidget {
  final AppController controller;

  const HomeScreen({super.key, required this.controller});

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  final VoiceRecorder _recorder = VoiceRecorder();
  bool _recording = false;
  /// Direct line into the feed for the app-bar search icon.
  final GlobalKey<_ConversationState> _convoKey = GlobalKey();
  /// 1 s ticker that repaints the dictation elapsed time.
  Timer? _dictTicker;
  /// Consent request ids whose dialog was already opened (a notifyListeners
  /// storm must not stack the same question twice).
  final Set<String> _consentShown = {};
  /// The two main pages (chat ⇄ dashboard): swiping left from the chat
  /// lands on the dashboard, the app-bar icon animates the same switch.
  final PageController _pages = PageController();
  int _page = 0;
  // spotlight targets for the one-time onboarding tour
  final GlobalKey _micKey = GlobalKey();
  final GlobalKey _dictKey = GlobalKey();
  final GlobalKey _cmdsKey = GlobalKey();
  final GlobalKey _feedKey = GlobalKey();
  final GlobalKey _searchKey = GlobalKey();
  final GlobalKey _historyKey = GlobalKey();
  final GlobalKey _dashKey = GlobalKey();
  final GlobalKey _settingsKey = GlobalKey();
  /// The dashboard page lives as a STABLE widget instance: Flutter skips
  /// the subtree on rebuilds whose widget is identical, so the 1 s
  /// dictation ticker and controller events never re-enter the WebViews
  /// (re-entering them every tick was the swipe lag).
  Widget? _dash;
  /// Continuous page position (0..1). A full-screen Android WebView sliding
  /// every frame is what STILL made the swipe stutter even with the
  /// subtree skipped — platform-view textures are expensive to composite,
  /// so the dashboard is only PAINTED once its page dominates (past 55 %
  /// of the transition); its state stays alive the whole time.
  final ValueNotifier<double> _pos = ValueNotifier(0);

  AppController get _c => widget.controller;

  @override
  void initState() {
    super.initState();
    _c.addListener(_onConsent);
    _pages.addListener(() {
      if (_pages.hasClients && _pages.position.viewportDimension > 0) {
        _pos.value = (_pages.position.pixels / _pages.position.viewportDimension)
            .clamp(0.0, 1.0);
      }
    });
    // the one-time onboarding tour starts once the home screen has settled
    WidgetsBinding.instance.addPostFrameCallback((_) => _maybeTour());
  }

  /// First launch only (`tour_done` in SharedPreferences): walks the main
  /// controls with a blurred overlay + spotlight (docs/client.md).
  Future<void> _maybeTour() async {
    if (!mounted || _c.user == null) return;
    final prefs = await SharedPreferences.getInstance();
    if (prefs.getBool('tour_done') ?? false) return;
    if (!mounted) return;
    await runOnboardingTour(context, [
      TourStep(null, t('tourWelcome')),
      TourStep(_micKey, t('tourMic'), round: true),
      TourStep(_micKey, t('tourHold'), round: true),
      TourStep(_dictKey, t('tourDictation'), round: true),
      TourStep(_cmdsKey, t('tourQuick')),
      TourStep(_feedKey, t('tourFeed')),
      TourStep(_searchKey, t('tourSearch')),
      TourStep(_historyKey, t('tourHistory')),
      TourStep(_dashKey, t('tourDash')),
      TourStep(_settingsKey, t('tourSettings')),
    ]);
    await prefs.setBool('tour_done', true);
  }

  @override
  void dispose() {
    _c.removeListener(_onConsent);
    _dictTicker?.cancel();
    _pages.dispose();
    _pos.dispose();
    _recorder.dispose();
    super.dispose();
  }

  /// AI permission requests (docs/architecture.md): open a modal for each
  /// new one — Allow once / Always / Deny resolves the waiting call.
  void _onConsent() {
    for (final r in _c.consentRequests) {
      final id = r['id']?.toString() ?? '';
      if (id.isEmpty || _consentShown.contains(id)) continue;
      _consentShown.add(id);
      _showConsentDialog(r);
    }
  }

  void _showConsentDialog(Map<String, dynamic> r) {
    if (!mounted) return;
    final name = (r['name'] ?? r['key'] ?? '').toString();
    showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => AlertDialog(
        title: Text(t('consentTitle')),
        content: Text(t('consentBody').replaceFirst('{name}', name)),
        actions: [
          TextButton(
            onPressed: () {
              Navigator.pop(ctx);
              _c.respondConsent(r['id'].toString(), allow: false);
            },
            child: Text(t('consentDeny')),
          ),
          TextButton(
            onPressed: () {
              Navigator.pop(ctx);
              _c.respondConsent(r['id'].toString(), allow: true, always: true);
            },
            child: Text(t('consentAlways')),
          ),
          FilledButton(
            onPressed: () {
              Navigator.pop(ctx);
              _c.respondConsent(r['id'].toString(), allow: true);
            },
            child: Text(t('consentOnce')),
          ),
        ],
      ),
    );
  }

  /// The ticker only runs while a dictation is open (it survives controller
  /// side events like the server-forced cap end — build re-syncs it).
  void _syncTicker() {
    if (_c.dictating && _dictTicker == null) {
      _dictTicker = Timer.periodic(const Duration(seconds: 1), (_) {
        if (mounted) setState(() {});
      });
    } else if (!_c.dictating && _dictTicker != null) {
      _dictTicker?.cancel();
      _dictTicker = null;
    }
  }

  Future<void> _toggleMic() async {
    if (_c.phase == AppPhase.thinking || _c.dictating) return;

    if (_recording) {
      setState(() => _recording = false);
      final wav = await _recorder.stopAndRead();
      if (wav == null) {
        _snack(t('recordingEmpty'));
        return;
      }
      await _c.sendVoice(wav);
    } else {
      try {
        await _c.startRecording();
        await _recorder.start();
        setState(() => _recording = true);
      } catch (e) {
        setState(() => _recording = false);
        _snack('$e');
      }
    }
  }

  /// Dictation: pick a target (conversation / Google Doc / Obsidian note),
  /// then record until the button is pressed again.
  Future<void> _toggleDictation() async {
    if (_c.phase == AppPhase.thinking) return;
    if (_c.dictating) {
      await _c.stopDictation();
      return;
    }
    if (_c.phase != AppPhase.idle) return;
    final choice = await showModalBottomSheet<(String, String?)>(
      context: context,
      isScrollControlled: true,
      builder: (_) => const _DictationSheet(),
    );
    if (choice == null || !mounted) return;
    await _c.startDictation(choice.$1, choice.$2);
  }

  String get _dictElapsed {
    final start = _c.dictStartedAt;
    if (start == null) return '00:00';
    final d = DateTime.now().difference(start);
    return '${d.inMinutes.toString().padLeft(2, '0')}:${(d.inSeconds % 60).toString().padLeft(2, '0')}';
  }

  Future<void> _openChat() async {
    HapticFeedback.mediumImpact();
    final msg = await showModalBottomSheet<_ChatMessage>(
      context: context,
      isScrollControlled: true,
      builder: (context) => const _ChatSheet(),
    );
    if (msg == null) return;
    if (msg.text.trim().isEmpty) return;
    if (msg.attachment != null) {
      final bytes = await msg.attachment!.readAsBytes();
      await _c.sendTextMedia(
        msg.text.trim(),
        bytes,
        msg.attachment!.name,
        mimeType: msg.attachment!.mimeType,
      );
    } else {
      await _c.sendText(msg.text.trim());
    }
  }

  void _snack(String message) {
    appToast(context, message);
  }

  /// Starts a fresh chat; the hint (where the history lives) shows once.
  void _newChat() {
    HapticFeedback.mediumImpact();
    _c.newChat();
    appToast(context, t('historyHint'));
  }

  /// Long-press on a chat message: plays the text as TTS (docs/client.md).
  Future<void> _playTurn(ChatTurn turn) async {
    if (turn.text.isEmpty || _c.phase == AppPhase.thinking) return;
    _snack(t('playing'));
    final ok = await _c.speakText(turn.text);
    if (mounted && !ok) _snack(t('ttsUnavailable'));
  }

  String get _hint {
    if (_c.dictating) return t('dictationElapsed').replaceFirst('{t}', _dictElapsed);
    if (_c.phase == AppPhase.thinking) return t('thinking');
    if (_recording) return t('listening');
    return t('micHint');
  }

  @override
  Widget build(BuildContext context) {
    final guest = _c.isGuest;
    // The house paints the screen with its own color; every text sitting
    // directly on it must adapt: light houses get dark ink, dark houses get
    // bright ink — black-on-purple-invisible is exactly what we must avoid.
    final scheme = Theme.of(context).colorScheme;
    final bg = _c.homeColor ?? scheme.primaryContainer;
    final bool bgIsLight = bg.computeLuminance() > 0.55;
    final Color onBg = bgIsLight ? Colors.black.withValues(alpha: 0.87) : Colors.white.withValues(alpha: 0.94);
    final Color onBgMuted = bgIsLight ? Colors.black.withValues(alpha: 0.60) : Colors.white.withValues(alpha: 0.72);
    return Scaffold(
      backgroundColor: bg,
      appBar: AppBar(
        // transparent over the house color (cozy, one flat surface) — the
        // appbar text follows the readable ink color
        backgroundColor: Colors.transparent,
        foregroundColor: onBg,
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(_c.homeName, style: const TextStyle(fontWeight: FontWeight.bold)),
            Text(_c.serverUrl ?? '', style: TextStyle(fontSize: 11, color: onBgMuted)),
          ],
        ),
        actions: [
          if (guest)
            Center(
              child: Padding(
                padding: const EdgeInsets.only(right: 4),
                child: Chip(
                  label: Text(t('guest')),
                  labelStyle: const TextStyle(fontSize: 11),
                  visualDensity: VisualDensity.compact,
                ),
              ),
            ),
          // dashboard ⇄ chat toggle, first among the top-right actions: on
          // the chat it opens the dashboard, on the dashboard the same spot
          // shows a chat icon back (the swap animates with the page)
          IconButton(
            key: _dashKey,
            onPressed: () => _pages.animateToPage(
              _page == 0 ? 1 : 0,
              duration: const Duration(milliseconds: 320),
              curve: Curves.easeOutCubic,
            ),
            icon: AnimatedSwitcher(
              duration: const Duration(milliseconds: 220),
              child: Icon(
                _page == 0 ? Icons.dashboard_outlined : Icons.chat_bubble_outline,
                key: ValueKey(_page),
              ),
            ),
            tooltip: _page == 0 ? t('appDashboard') : t('appChat'),
          ),
          // feed search is chat-only — on the dashboard it stays in place
          // but disabled (dimmed) so the action row never reshuffles
          Opacity(
            opacity: _page == 0 ? 1.0 : 0.5,
            child: IconButton(
              key: _searchKey,
              // quick search inside the open chat, next to the history icon
              // (docs/client.md)
              onPressed: _page == 0 ? () => _convoKey.currentState?.beginSearch() : null,
              icon: const Icon(Icons.search),
              tooltip: t('appSearch'),
            ),
          ),
          if (_c.canAudit)
            IconButton(
              // audit log — only for admins / scopes that allow reading it
              // (docs/client.md "Audit log")
              onPressed: () => AuditScreen.open(context, _c),
              icon: const Icon(Icons.receipt_long),
              tooltip: t('auditTitle'),
            ),
          IconButton(
            key: _historyKey,
            // chat-log with the home, top right corner (client spec) — next
            // to the cogs; the new-chat hint points here (docs/client.md)
            onPressed: () => HistoryScreen.open(context, _c),
            icon: const Icon(Icons.history),
            tooltip: t('appHistory'),
          ),
          IconButton(
            key: _settingsKey,
            // cogs, top right corner (client spec)
            onPressed: () => Navigator.of(context).push(
              MaterialPageRoute<void>(builder: (_) => SettingsScreen(controller: _c)),
            ),
            icon: const Icon(Icons.settings_outlined),
            tooltip: t('appSettings'),
          ),
        ],
      ),
      body: ListenableBuilder(
        listenable: _c,
        builder: (context, _) {
          _syncTicker();
          // the alarm bar / error banner sit ABOVE the pager: both pages
          // show them (an alarm must never hide behind the dashboard)
          return Column(
            children: [
              if (_c.alarmActive) _AlarmBar(onStop: () => _c.stopAlarm()),
              if (_c.lastError.isNotEmpty) _ErrorBanner(text: _c.lastError),
              Expanded(
                // chat page ⇄ dashboard page: a horizontal swipe moves
                // between them, the app-bar icon animates the same jump
                child: PageView(
                  controller: _pages,
                  onPageChanged: (p) => setState(() => _page = p),
                  children: [
                    // ---- page 1: the chat (mic, feed, quick commands) ----
                    ListenableBuilder(
                      listenable: _c,
                      builder: (context, _) => Column(
                        children: [
                          Expanded(
                            child: _Conversation(
                              key: _convoKey,
                              controller: _c,
                              onPlayTurn: _playTurn,
                              onNewChat: () async => _newChat(),
                              emptyInk: onBgMuted,
                              onPlayMedia: (mediaId) => _c.playMedia(mediaId),
                              feedKey: _feedKey,
                            ),
                          ),
                          _MicPanel(
                            recording: _recording,
                            phase: _c.phase,
                            hint: _hint,
                            onToggle: _toggleMic,
                            onLongPress: _openChat,
                            hintInk: onBgMuted,
                            dictating: _c.dictating,
                            dictElapsed: _dictElapsed,
                            onDictation: _toggleDictation,
                            micKey: _micKey,
                            dictKey: _dictKey,
                          ),
                          if (!_c.dictating) _QuickCommands(controller: _c, cmdsKey: _cmdsKey),
                          const SizedBox(height: 12),
                        ],
                      ),
                    ),
                    // ---- page 2: the dashboard (a STABLE instance — the
                    // per-second controller ticks must never re-enter the
                    // WebView subtree, that was the swipe lag) ----
                    ValueListenableBuilder<double>(
                      valueListenable: _pos,
                      builder: (_, v, __) => Visibility(
                        // paint the WebViews only when the dashboard page
                        // dominates the transition — the platform-view
                        // texture sliding across the viewport was the lag
                        visible: v > 0.55,
                        maintainState: true,
                        child: _dash ??= DashboardScreen(controller: _c),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          );
        },
      ),
    );
  }
}

/// Big centered microphone button (typed chat opens by long-press) plus the
/// small dictation pill below it (docs/client.md "Dictation").
class _MicPanel extends StatelessWidget {
  final bool recording;
  final AppPhase phase;
  final String hint;
  final Color hintInk;
  final Future<void> Function() onToggle;
  final Future<void> Function() onLongPress;
  final bool dictating;
  final String dictElapsed;
  final Future<void> Function() onDictation;
  /// Spotlight targets for the onboarding tour (mic circle / dictation pill).
  final GlobalKey? micKey;
  final GlobalKey? dictKey;

  const _MicPanel({
    required this.recording,
    required this.phase,
    required this.hint,
    required this.hintInk,
    required this.onToggle,
    required this.onLongPress,
    required this.dictating,
    required this.dictElapsed,
    required this.onDictation,
    this.micKey,
    this.dictKey,
  });

  @override
  Widget build(BuildContext context) {
    // symmetric vertical padding: equal space above the circle and below the
    // hint, so the mic block sits balanced between feed and quick commands
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 12),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          GestureDetector(
            key: micKey,
            onTap: onToggle,
            onLongPress: onLongPress,
            child: Container(
              width: 112,
              height: 112,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: recording
                    ? Theme.of(context).colorScheme.error
                    : Theme.of(context).colorScheme.primary,
                boxShadow: [
                  BoxShadow(
                    color: recording
                        ? Theme.of(context).colorScheme.error.withValues(alpha: 0.4)
                        : Colors.black26,
                    blurRadius: recording ? 28 : 10,
                    spreadRadius: recording ? 6 : 1,
                  ),
                ],
              ),
              child: Icon(
                recording ? Icons.stop : Icons.mic,
                size: 48,
                color: Theme.of(context).colorScheme.onPrimary,
              ),
            ),
          ),
          const SizedBox(height: 10),
          Text(
            hint,
            textAlign: TextAlign.center,
            style: TextStyle(color: hintInk, fontSize: 13.5),
          ),
          const SizedBox(height: 8),
          // dictation pill: idle → target sheet; recording → stop
          InkWell(
            key: dictKey,
            borderRadius: BorderRadius.circular(18),
            onTap: () => onDictation(),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 7),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(18),
                border: Border.all(
                  color: dictating
                      ? Theme.of(context).colorScheme.error
                      : Theme.of(context).colorScheme.primary.withValues(alpha: 0.6),
                ),
                color: dictating
                    ? Theme.of(context).colorScheme.error.withValues(alpha: 0.12)
                    : Colors.transparent,
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(
                    dictating ? Icons.stop_circle_outlined : Icons.fiber_manual_record,
                    size: 15,
                    color: dictating
                        ? Theme.of(context).colorScheme.error
                        : Theme.of(context).colorScheme.primary,
                  ),
                  const SizedBox(width: 6),
                  Text(
                    dictating ? '${t('dictationStop')} · $dictElapsed' : t('dictation'),
                    style: TextStyle(
                      fontSize: 12.5,
                      color: dictating
                          ? Theme.of(context).colorScheme.error
                          : hintInk,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// API problem surfaced above the conversation (voice users still get the
/// spoken error from the server when there is one).
/// Red alarm bar — while an ALARM-priority event sounds, it sits on top of
/// the feed until the user taps stop (docs/client.md "Event priorities").
class _AlarmBar extends StatelessWidget {
  final VoidCallback onStop;

  const _AlarmBar({required this.onStop});

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Card(
      color: scheme.error,
      margin: const EdgeInsets.fromLTRB(12, 8, 12, 0),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
        child: Row(
          children: [
            Icon(Icons.warning, color: scheme.onError, size: 20),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                t('alarmPlaying'),
                style: TextStyle(color: scheme.onError, fontWeight: FontWeight.bold),
              ),
            ),
            TextButton(
              onPressed: onStop,
              style: TextButton.styleFrom(foregroundColor: scheme.onError),
              child: Text(t('stopAlarm')),
            ),
          ],
        ),
      ),
    );
  }
}

class _ErrorBanner extends StatelessWidget {
  final String text;

  const _ErrorBanner({required this.text});

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Card(
      color: scheme.errorContainer,
      margin: const EdgeInsets.fromLTRB(12, 8, 12, 0),
      child: Padding(
        padding: const EdgeInsets.all(10),
        child: Row(
          children: [
            Icon(Icons.error_outline, color: scheme.onErrorContainer, size: 18),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                text,
                style: TextStyle(color: scheme.onErrorContainer),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// The home "talks" through this feed: my commands on the right, home replies
/// on the left, server events (camera detections etc.) as event cards —
/// newest at the bottom, like a conversation instead of a single result card.
/// Messages are grouped by date under a sticky date header (pinned at the top
/// while scrolling that day's turns); the time sits in the bubble's
/// bottom-right corner; a long-press speaks the message (docs/client.md).
class _Conversation extends StatefulWidget {
  final AppController controller;
  final Future<void> Function(ChatTurn turn) onPlayTurn;
  final Future<void> Function() onNewChat;
  /// Readable ink color of the house-colored background for the empty state.
  final Color emptyInk;
  /// Replays a dictation's full recording (a media id).
  final Future<void> Function(String mediaId) onPlayMedia;
  /// Spotlight target for the onboarding tour (the feed scroll view).
  final GlobalKey? feedKey;

  const _Conversation({
    super.key,
    required this.controller,
    required this.onPlayTurn,
    required this.onNewChat,
    required this.emptyInk,
    required this.onPlayMedia,
    this.feedKey,
  });

  @override
  State<_Conversation> createState() => _ConversationState();
}

class _ConversationState extends State<_Conversation> {
  final ScrollController _scroll = ScrollController();
  int _seenTurns = -1;
  /// Floating scroll button: 'toBottom' | 'off'. The only offer is "to the
  /// latest message" — it shows whenever the reader has left the bottom
  /// (scrolled toward the top) and hides again when the bottom is reached.
  String _float = 'off';
  /// Set while the view should chase the bottom (session open / a new turn
  /// while already at the bottom): the jump repeats across frames until the
  /// new-chat row IS visible at the true bottom, not merely within a stale
  /// extent. Disarmed by any upward finger movement (never yank the reader).
  bool _follow = false;
  /// The open chat behind the current feed content — a CHANGE of it (opening
  /// a session from the history, a new chat, a house switch) always lands the
  /// reader at the LAST message, exactly like the "to bottom" button.
  String? _lastSession;
  // ---- feed windowing: a session can hold up to 200 turns, but only the
  // LATEST window is rendered — older turns join in one batch at a time as
  // the reader scrolls to the top (with scroll-position re-anchoring so the
  // view never jumps). The full history stays searchable regardless.
  static const int _windowBatch = 40;
  /// Top padding added to the feed while the search bar is open: the bar
  /// overlays the feed's top edge, and without the shift the FIRST message
  /// hides under it and can never park centered (there is nothing above it
  /// to scroll). The padding gives the content that headroom.
  static const double _searchBarPad = 72;
  /// Flat index of the first turn currently in the window.
  int _windowStart = 0;
  /// Guards against stacking loads while a batch is being anchored.
  bool _loadingOlder = false;

  // ---- quick search inside the feed (docs/client.md) --------------------
  bool _searchOpen = false;
  final _searchEdit = TextEditingController();
  final _searchFocus = FocusNode();
  /// Matches of the last search: (flat turn index, match char offset) pairs
  /// into `_c.history` (the chat currently on the feed), chronological
  /// (top→bottom). PER OCCURRENCE — two matches inside one long turn are two
  /// hits, so arrow-stepping parks on each one. null = no search yet.
  List<(int, int)>? _searchHits;
  int _searchPos = -1; // the hit the feed is parked on (0-based)
  /// History length the hits were computed against — a live turn arriving
  /// mid-search shifts every flat index, so the hits re-anchor when it changes.
  int _searchSeenTurns = -1;

  AppController get _c => widget.controller;

  @override
  void dispose() {
    _scroll.dispose();
    _searchEdit.dispose();
    _searchFocus.dispose();
    super.dispose();
  }

  // ---- quick search ----------------------------------------------------

  /// App bar search icon: opens the floating bar under the app bar (same
  /// spot the pinned date headers occupy — overlay on top of the feed) and
  /// focuses the field so typing starts immediately.
  void beginSearch() {
    setState(() => _searchOpen = true);
    WidgetsBinding.instance.addPostFrameCallback((_) => _searchFocus.requestFocus());
  }

  void _closeSearch() {
    // the top padding goes away with the bar — compensate the offset so the
    // content does not jump (near the very top just clamp to 0)
    if (_scroll.hasClients) {
      final o = _scroll.offset;
      _scroll.jumpTo(o >= _searchBarPad ? o - _searchBarPad : 0);
    }
    setState(() {
      _searchOpen = false;
      _searchHits = null;
      _searchPos = -1;
      _searchSeenTurns = -1;
      _searchEdit.clear();
    });
  }

  /// Recomputes the occurrence hits against the CURRENT history (a live
  /// turn shifted the flat indices). Assigns fields directly — safe to call
  /// from build (no setState).
  void _recomputeHits({bool keepPos = true}) {
    final q = _searchEdit.text.trim().toLowerCase();
    final hits = <(int, int)>[];
    if (q.isNotEmpty) {
      final turns = _c.history;
      for (var i = 0; i < turns.length; i++) {
        final text = turns[i].text.toLowerCase();
        var start = 0;
        while (true) {
          final idx = text.indexOf(q, start);
          if (idx < 0) break;
          hits.add((i, idx));
          start = idx + q.length;
        }
      }
    }
    _searchHits = hits.isEmpty ? null : hits;
    _searchSeenTurns = _c.history.length;
    if (!keepPos) {
      _searchPos = -1;
    } else if (_searchPos >= hits.length) {
      _searchPos = hits.isEmpty ? -1 : hits.length - 1;
    }
  }

  /// Collects matches over the chat currently on the feed (case-insensitive
  /// contains in the human-visible turn text), PER OCCURRENCE: every place
  /// the query appears is one hit (two in one long message = two). The
  /// offsets are computed on the lowercased text — for the scripts this app
  /// serves (Cyrillic/Latin) lowercasing keeps every char one code unit.
  /// Progressive: the match count updates on every keystroke; the reader
  /// jumps on the keyboard's search action or when the user moves with the
  /// arrows.
  void _runSearch({bool jump = false}) {
    setState(() => _recomputeHits(keepPos: false));
    final hits = _searchHits;
    if (jump && hits != null && hits.isNotEmpty) {
      _follow = false; // the search position takes over the scroll wheel
      setState(() => _searchPos = 0); // the parked hit gets its solid marker
      _searchFocus.unfocus(); // the keyboard shrinks the viewport — close it
      unawaited(_jumpToHit(hits[0]));
    }
  }

  /// The arrows: DOWN = next hit, wrapping around (after the last one back
  /// to the topmost — incremental search); UP = previous hit, also wrapping,
  /// and pressed FIRST for a fresh search it lands on the BOTTOM-MOST hit.
  /// Moving disarms the bottom-chase: the search position owns the scroll
  /// until the reader scrolls by hand again.
  void _stepSearch(int dir) {
    final hits = _searchHits;
    if (hits == null || hits.isEmpty) return;
    final n = hits.length;
    final next = _searchPos < 0
        ? (dir < 0 ? n - 1 : 0) // first navigation: topmost or bottommost hit
        : ((_searchPos + dir) % n + n) % n;
    setState(() => _searchPos = next);
    _follow = false;
    _scrollToTurn(hits[next]);
  }

  /// Scrolls a search hit into view (flat turn index + the match's char
  /// offset — the latter is kept for the highlight, parking is per MESSAGE).
  /// The found message parks at the VERTICAL CENTER of the screen (any
  /// resolution — the centering is computed from the actual viewport, no
  /// fixed pixel assumptions). A message near the very top of the chat
  /// cannot be centered — the clamp parks it at the top; near the very
  /// bottom — at the bottom. Off-screen targets are brought in by jumping
  /// viewport-sized steps toward them (the proportional estimate was wrong:
  /// the slivers only contain the rendered WINDOW of turns, so a
  /// full-history fraction against the window extent lands nowhere).
  Future<void> _scrollToTurn((int, int) hit) async {
    final (flat, matchStart) = hit;
    if (!mounted || !_scroll.hasClients) return;
    final n0 = _c.history.length;
    // the target sits above the rendered window (an old search hit): widen
    // the window around it first, otherwise no jump can ever build it
    if (flat < _windowStart) {
      setState(() => _windowStart = (flat - 10).clamp(0, _c.history.length));
      await WidgetsBinding.instance.endOfFrame;
      if (!mounted || !_scroll.hasClients) return;
    }
    Element? el = _bubbleElement(flat);
    if (el != null) {
      await _parkHit(el, matchStart);
      return;
    }
    // bring the unbuilt target into view: viewport-sized steps toward it,
    // driven by which slice of the chat is BUILT right now
    final vp = _scroll.position.viewportDimension;
    for (var tries = 0; tries < 40; tries++) {
      final window = _laidOutWindow();
      if (window == null) return;

      el = _bubbleElement(flat);
      if (el != null) {
        await _parkHit(el, matchStart);
        return;
      }
      final maxNow = _scroll.position.maxScrollExtent;
      if (flat < window.$1) {
        _scroll.jumpTo((_scroll.offset - vp * 0.75).clamp(0.0, maxNow));
      } else if (flat > window.$2) {
        _scroll.jumpTo((_scroll.offset + vp * 0.75).clamp(0.0, maxNow));
      } else {
        return; // within the built window — nothing left to travel
      }
      await WidgetsBinding.instance.endOfFrame;
      if (!mounted || !_scroll.hasClients) return;
      // the history shifted mid-flight (a live turn) — the stored flat no
      // longer points at the same message; the re-anchored hits + the next
      // press land it right
      if (_c.history.length != n0) return;
    }
  }

  /// The scroll context's element: the root for the searcher's element-tree
  /// walks (no GlobalKeys shared with the sliver child manager).
  Element? get _scrollElement => _scroll.position.context.notificationContext as Element?;

  /// The built bubble element for a flat turn index, or null.
  Element? _bubbleElement(int flat) {
    final root = _scrollElement;
    if (root == null) return null;
    Element? found;
    void walk(Element el) {
      if (found != null) return;
      final w = el.widget;
      if (w is _Bubble && w.flat == flat) {
        found = el;
        return;
      }
      el.visitChildren(walk);
    }

    walk(root);
    return found;
  }

  /// The focus line sits this far from the viewport top (below the search
  /// bar overlay): the reveal target for a fully hidden marker.
  static const double _parkTopMargin = 68;
  /// Bottom visibility margin of the "already shown → don't scroll" rule.
  static const double _parkBottomMargin = 24;

  /// The submit's jump: the first glide can be interrupted (the window
  /// join's re-anchor, the keyboard resize) — one settle pass re-parks the
  /// hit so it is guaranteed to show.
  Future<void> _jumpToHit((int, int) hit) async {
    await _scrollToTurn(hit);
    await Future<void>.delayed(const Duration(milliseconds: 60));
    if (!mounted || !_searchOpen) return;
    await _scrollToTurn(hit);
  }

    /// The parking itself: MEASURE where the hit's marker sits in the live
  /// viewport right now (the marked paragraph's box for the match's
  /// selection, transformed into viewport coordinates) and glide by the
  /// difference to put it at the viewport's vertical center — no
  /// offset-bookkeeping math to get wrong (pinned headers, window padding,
  /// screen resolutions all come out in the measurement). Several
  /// occurrences can live inside one long message or on one screen, where
  /// the message's middle is the wrong target. The scroll-bounds clamp
  /// turns a hit near the chat top into a park at the top and near the
  /// bottom into a park at the bottom. After the glide the marker is
  /// re-measured — late layout shifts get one correction, no-progress
  /// stops the loop.
  Future<void> _parkHit(Element bubbleEl, int matchStart) async {
    // one more frame: the parked hit's solid marker was only just
    // setState-d — the paragraph must carry it before measuring
    await WidgetsBinding.instance.endOfFrame;
    if (!mounted || !_scroll.hasClients) return;
    // a CACHED sliver child survives builds without being rebuilt (the
    // delegate refreshes only the visible window) — the parked bubble can
    // still carry the pre-parking wash — force one rebuild so the solid
    // marker state applies, then let it settle
    try {
      bubbleEl.markNeedsBuild();
      await WidgetsBinding.instance.endOfFrame;
      if (!mounted || !_scroll.hasClients) return;
    } catch (_) {
      // a defunct element must not kill the parking
    }
    double? lastTarget;
    for (var attempt = 0; attempt < 3; attempt++) {
      final ctx = bubbleEl;
      if (!ctx.mounted) return;
      final ro = ctx.findRenderObject();
      final vp = ro == null ? null : RenderAbstractViewport.of(ro);
      if (vp == null || ro == null) {
        await Scrollable.ensureVisible(
          ctx,
          alignment: 0.5,
          duration: const Duration(milliseconds: 200),
        );
        return;
      }
      // the marker rect (or the message as fallback) in VIEWPORT
      // coordinates at the CURRENT scroll offset
      Rect? onScreen;
      try {
        final para = _markedParagraph(ro);
        if (para != null) {
          final len = _searchEdit.text.trim().length;
          if (len > 0 && matchStart + len <= para.text.toPlainText().length) {
            final boxes = para.getBoxesForSelection(TextSelection(
              baseOffset: matchStart,
              extentOffset: matchStart + len,
            ));
            if (boxes.isNotEmpty) {
              onScreen = MatrixUtils.transformRect(
                para.getTransformTo(vp),
                boxes.first.toRect(),
              );
            }
          }
        }
      } catch (_) {
        // a failed marker measurement must not kill the parking — the
        // message-level fallback below still centers the bubble
      }
      onScreen ??= MatrixUtils.transformRect(
        ro.getTransformTo(vp),
        Offset.zero & ro.paintBounds.size,
      );
      final vpH = _scroll.position.viewportDimension;
      // The parking rule is MINIMAL: the active marker only has to SHOW in
      // the chat view — no forced centering. Fully visible → no scroll at
      // all (several hits on one screen just light up in turn); clipped at
      // an edge → the smallest glide that clears it; fully hidden → the
      // comfortable focus-line reveal.
      if (onScreen.top >= _parkTopMargin && onScreen.bottom <= vpH - _parkBottomMargin) {
        return; // already shown — the marker steps in place
      }
      double delta;
      if (onScreen.top < _parkTopMargin && onScreen.bottom > 0) {
        // clipped at the top edge → clear it minimally
        delta = onScreen.top - _parkTopMargin;
      } else if (onScreen.bottom > vpH - _parkBottomMargin && onScreen.top < vpH) {
        // clipped at the bottom edge → clear it minimally
        delta = onScreen.bottom - (vpH - _parkBottomMargin);
      } else {
        // fully hidden → focus-line reveal
        final focusDy = (vpH * 0.33).clamp(_parkTopMargin + 30, vpH * 0.6);
        delta = onScreen.center.dy - focusDy;
      }
      if (delta.abs() < 2) return; // nothing to do
      final target =
          (_scroll.offset + delta).clamp(0.0, _scroll.position.maxScrollExtent);
      if (lastTarget != null && (target - lastTarget).abs() < 2) {
        return; // the clamp holds it — no progress possible
      }
      lastTarget = target;
      await _scroll.animateTo(
        target,
        duration: const Duration(milliseconds: 380),
        curve: Curves.easeOutCubic,
      );
      if (!mounted || !_scroll.hasClients) return;
      // the transform chain lags the scroll offset until the next frame —
      // re-measuring right after the animation reports the OLD position and
      // the correction gets applied twice (the hit overshoots off-screen)
      await WidgetsBinding.instance.endOfFrame;
      if (!mounted || !_scroll.hasClients) return;
    }
  }

  /// The RenderParagraph inside the parked bubble that carries the amber
  /// marker spans (the main marked text — the bubble's other paragraphs —
  /// time, captions — have no background spans). null = not found.
  RenderParagraph? _markedParagraph(RenderObject? root) {
    RenderParagraph? found;
    void walk(RenderObject node) {
      if (found != null) return;
      if (node is RenderParagraph && _hasMarkedSpan(node.text)) {
        found = node;
        return;
      }
      node.visitChildren(walk);
    }

    if (root != null) walk(root);
    return found;
  }

  /// Does the span tree contain any TextSpan with a background (the hit
  /// marker)?
  bool _hasMarkedSpan(InlineSpan span) {
    if (span is TextSpan) {
      if (span.style?.backgroundColor != null) return true;
      final kids = span.children;
      if (kids != null) {
        for (final k in kids) {
          if (_hasMarkedSpan(k)) return true;
        }
      }
    }
    return false;
  }

  /// The flat index range of the bubbles currently BUILT in the slivers —
  /// the searcher's view of which slice of the chat is on screen. Reads the
  /// element tree directly (no GlobalKeys shared with the sliver manager).
  (int, int)? _laidOutWindow() {
    int? lo;
    int? hi;
    final root = _scrollElement;
    if (root == null) return null;
    void walk(Element el) {
      final w = el.widget;
      if (w is _Bubble) {
        if (lo == null || w.flat < lo!) lo = w.flat;
        if (hi == null || w.flat > hi!) hi = w.flat;
      }
      el.visitChildren(walk);
    }

    walk(root);
    if (lo == null || hi == null) return null;
    return (lo!, hi!);
  }

  void _setFloat(String next) {
    if (next != _float) setState(() => _float = next);
  }

  /// Hard bottom-anchor used after the smooth scroll finished: content can
  /// keep expanding (late bubble layouts) so the animated target ends up a
  /// few bubbles above the true bottom — snap to it across a few frames.
  void _snapBottom({int tries = 3}) {
    if (!mounted || !_scroll.hasClients) return;
    final max = _scroll.position.maxScrollExtent;
    if (_scroll.offset < max - 4) {
      _scroll.jumpTo(max);
      if (tries > 0) {
        WidgetsBinding.instance.addPostFrameCallback((_) => _snapBottom(tries: tries - 1));
      }
    }
  }

  /// The only offer: "to the latest message" — visible whenever the reader
  /// has left the bottom (scrolled up), gone again once the bottom is reached.
  void _onScrollFrame(ScrollNotification n) {
    if (!_scroll.hasClients) return;
    final max = _scroll.position.maxScrollExtent;
    final o = _scroll.offset;
    if (n is ScrollUpdateNotification) {
      final delta = n.scrollDelta;
      if (delta != null && delta != 0) {
        // only a REAL finger drag disarms the bottom-chase: when a session
        // swaps, the physics auto-corrects the stale offset (negative delta,
        // but dragDetails==null) — that must NOT look like "the user moved up"
        if (delta < 0 && n.dragDetails != null) _follow = false;
      }
      // while the bottom-chase is active the button stays hidden — the
      // settle jumps cross the (max-2) threshold on every frame
      if (_follow) {
        _setFloat('off');
      } else {
        _setFloat(o >= max - 2 ? 'off' : 'toBottom');
      }
      // at (or above) the window top → join in the next older batch —
      // NOT while the search is open: the join's re-anchor jump kills the
      // parking glide mid-flight (the submit's jump to a hit above the
      // window crossed the top and bounced straight back)
      if (o <= 4 && _windowStart > 0 && !_searchOpen) _loadOlder();
      return;
    }
    if (n is ScrollEndNotification) {
      _setFloat(o >= max - 2 ? 'off' : 'toBottom');
    }
  }

  // The feed grows chronologically (oldest on top): it opens at the very
  // bottom (initial state), and afterwards follows new turns only while the
  // reader stays at the bottom — a scrolled-up reader is never yanked down.
  void _maybeFollow() {
    final turns = _c.history;
    final n = turns.length;
    final sessionId = _c.activeSessionId;
    if (sessionId != _lastSession) {
      // chat switch: open at the last message (bottom-anchored), so the
      // correct first affordance is the "to top" offer; the window resets
      // to the latest batch — older turns come in on scroll-up
      _lastSession = sessionId;
      _seenTurns = n;
      _follow = true;
      _float = 'off'; // opens bottom-anchored — no button needed
      _windowStart = (n - _windowBatch).clamp(0, n);
      _loadingOlder = false;
      // matches of an earlier search belong to the previous chat — stale
      // flat indices; the bar stays but shows the empty state until typed
      if (_searchOpen) {
        _searchHits = null;
        _searchPos = -1;
        _searchSeenTurns = -1;
      }
    }
    // a live turn arriving mid-search shifts every stored flat index —
    // re-anchor the hits to the CURRENT history (the parked hit stays the
    // same nth occurrence). Direct field writes — this runs inside build.
    if (_searchOpen && _searchEdit.text.trim().isNotEmpty && n != _searchSeenTurns) {
      _recomputeHits(keepPos: true);
    }
    // and the bottom-chase must never yank the reader while they are
    // stepping through matches
    if (_searchOpen) _follow = false;
    if (n != _seenTurns && _scroll.hasClients) {
      final atBottom = _scroll.offset >= _scroll.position.maxScrollExtent - 4;
      _seenTurns = n;
      if (atBottom) _follow = true;
    }
    if (_follow) {
      // the anchor must survive a COLD first build too: on the very first
      // layout the scroll view has no clients yet, so gating on hasClients
      // here would strand the feed at the TOP of an old session until
      // something else rebuilt — the post-frame callback re-checks instead
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted || !_follow) return;
        void settle(int tries) {
          if (!mounted || !_scroll.hasClients || !_follow || tries > 8) {
            _follow = false;
            return;
          }
          final max = _scroll.position.maxScrollExtent;
          if (_scroll.offset < max - 4) {
            _scroll.jumpTo(max);
            WidgetsBinding.instance.addPostFrameCallback((_) => settle(tries + 1));
          } else {
            _follow = false; // parked: the new-chat row is genuinely visible
          }
        }
        settle(0);
      });
    }
  }

  /// Positively ordered turns grouped by local date, WITH the flat offset of
  /// each group's first turn — the search works over the flat list while the
  /// feed renders per-day slivers. The header of the first group is the only
  /// one that isn't "Today"/"Yesterday"-labelled. Only the current WINDOW
  /// (from `_windowStart` to the end) is grouped — older turns join on
  /// scroll-up.
  List<(DateTime, List<ChatTurn>, int)> _groups() {
    final groups = <(DateTime, List<ChatTurn>, int)>[];
    final turns = _c.history;
    final start = _windowStart.clamp(0, turns.length);
    for (var i = start; i < turns.length; i++) {
      final turn = turns[i];
      final date = DateTime(turn.at.year, turn.at.month, turn.at.day);
      if (groups.isNotEmpty && groups.last.$1 == date) {
        groups.last.$2.add(turn);
      } else {
        groups.add((date, [turn], i));
      }
    }
    return groups;
  }

  /// The reader reached the window's top: join in the next older batch and
  /// re-anchor the scroll position (the prepended height shifts everything
  /// down — compensate so the view stays where it was, never jumps).
  void _loadOlder() {
    if (_loadingOlder || _windowStart == 0 || !_scroll.hasClients) return;
    _loadingOlder = true;
    final before = _scroll.position.maxScrollExtent;
    final offset = _scroll.offset;
    setState(() => _windowStart = (_windowStart - _windowBatch).clamp(0, _c.history.length));
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _loadingOlder = false;
      if (!mounted || !_scroll.hasClients) return;
      final added = _scroll.position.maxScrollExtent - before;
      if (added > 0) _scroll.jumpTo((offset + added).clamp(0.0, _scroll.position.maxScrollExtent));
    });
  }

  @override
  Widget build(BuildContext context) {
    // follow/window bookkeeping FIRST — a session swap resets the window
    // and the grouping below must see the fresh one
    _maybeFollow();
    final groups = _groups();
    if (groups.isEmpty) {
      return Center(
        // side margins: the instruction text must never touch the screen
        // edges on narrow phones — a fresh (new) chat still breathes
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 24),
          child: Text(
            t('emptyFeed'),
            textAlign: TextAlign.center,
            style: TextStyle(color: widget.emptyInk, fontSize: 14, height: 1.5),
          ),
        ),
      );
    }
    // quick-search state for the bubble rendering: which query to mark and
    // which hit the feed is parked on (solid amber marker)
    final hasQuery = _searchOpen && _searchEdit.text.trim().isNotEmpty;
    final currentFlat = hasQuery &&
            _searchHits != null &&
            _searchPos >= 0 &&
            _searchPos < _searchHits!.length
        ? _searchHits![_searchPos].$1
        : -1;
    return Stack(
      children: [
        // the button follows the last scroll movement (frame deltas), so the
        // offer flips while the finger moves, not only when parked at an end
        NotificationListener<ScrollNotification>(
          onNotification: (n) {
            _onScrollFrame(n);
            return false;
          },
          child: CustomScrollView(
          key: widget.feedKey,
          controller: _scroll,
          physics: const _GlidePhysics(),
          // an explicit cache: with the default (0 on some paths) the
          // leading cache walk skipped building children just above the
          // viewport — the search target bubbles never got built at all
          cacheExtent: 600,
          slivers: [
            // while the search bar overlays the top edge, all content shifts
            // down so even the FIRST message clears the bar and the hit-jump
            // can park it centered
            if (_searchOpen)
              const SliverPadding(padding: EdgeInsets.only(top: _searchBarPad)),
            if (_c.viewingOlderSession)
              SliverToBoxAdapter(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
                  child: Chip(
                    avatar: const Icon(Icons.history, size: 14),
                    label: Text(t('appHistory'), style: const TextStyle(fontSize: 11)),
                    visualDensity: VisualDensity.compact,
                  ),
                ),
              ),
            // per-day groups: the pinned date header REPLACES the previous
            // one while scrolling (only the day in view shows). Kept grouped
            // on purpose — flat pinned headers stack; the grouped renderer's
            // null-check crash only fired as a cascade of the reply-row
            // layout error (fixed in _Bubble), re-verified by
            // test/red_screen_repro_test.dart
            for (final (date, turns, firstFlat) in groups)
              SliverMainAxisGroup(
                slivers: [
                  // the pinned date header scrolls along with its day's group
                  SliverPersistentHeader(
                    pinned: true,
                    delegate: _PinnedHeader(child: _DateChip(date: date)),
                  ),
                  // ONE adapter per group: every bubble of the rendered
                  // window is ALWAYS mounted. The lazy SliverList skipped
                  // building exactly the children above its leading edge —
                  // the search-target bubble vanished from the tree (the
                  // builder was never called again) and the parking
                  // stranded on the missing element.
                  SliverToBoxAdapter(
                    child: Column(
                      children: [
                        for (var i = 0; i < turns.length; i++)
                          _Bubble(
                            turn: turns[i],
                            onPlay: () => widget.onPlayTurn(turns[i]),
                            onPlayMedia: widget.onPlayMedia,
                            // live highlighting: query + parked-hit mark
                            highlight: _searchHits == null ||
                                    _searchEdit.text.trim().isEmpty
                                ? null
                                : _searchEdit.text.trim(),
                            currentHit: currentFlat == firstFlat + i,
                            flat: firstFlat + i,
                          ),
                      ],
                    ),
                  ),
                ],
              ),
            SliverToBoxAdapter(
              child: _NewChatRow(onNewChat: widget.onNewChat),
            ),
            // the button must stay readable at the very bottom edge
            const SliverPadding(padding: EdgeInsets.only(bottom: 8)),
            ],
          ),
        ),
        // floating quick-travel: the ONLY offer is "to the latest message",
        // shown while the reader has scrolled up away from the bottom
        if (_float == 'toBottom')
          Positioned(
            right: 16,
            bottom: 10,
            child: _ScrollFloat(
              onTap: () {
                // smooth scroll + corrective snap: the extent measured before
                // the animation can be behind the content that lays out during
                // it — the snap guarantees the real bottom (new-chat row on
                // screen), never stopping a couple of bubbles short
                _scroll
                    .animateTo(
                      _scroll.position.maxScrollExtent,
                      duration: const Duration(milliseconds: 400),
                      curve: Curves.easeOutCubic,
                    )
                    .whenComplete(() => _snapBottom());
              },
            ),
          ),
        // quick-search bar: overlays the feed's top edge — the same z-plane
        // the pinned date headers slide under (docs/client.md). Type, press
        // the keyboard's search action to jump to the topmost hit, then move
        // with the two arrows (UP wraps AT THE BOTTOM first, DOWN wraps
        // around back at the top).
        if (_searchOpen)
          Positioned(
            top: 0,
            left: 0,
            right: 0,
            child: _SearchBar(
              edit: _searchEdit,
              focus: _searchFocus,
              hits: _searchHits,
              pos: _searchPos,
              onSubmit: () => _runSearch(jump: true),
              onChanged: () => _runSearch(),
              onStep: _stepSearch,
              onClose: _closeSearch,
            ),
          ),
      ],
    );
  }
}

/// The quick-search bar overlayed on the feed's top edge: field with the
/// keyboard search action, live match counter ("n/m" or the empty note),
/// the two step arrows (up-down, wrapping) and the close button.
class _SearchBar extends StatelessWidget {
  final TextEditingController edit;
  final FocusNode focus;
  final List<(int, int)>? hits;
  final int pos;
  final VoidCallback onSubmit;
  final VoidCallback onChanged;
  final void Function(int) onStep;
  final VoidCallback onClose;

  const _SearchBar({
    required this.edit,
    required this.focus,
    required this.hits,
    required this.pos,
    required this.onSubmit,
    required this.onChanged,
    required this.onStep,
    required this.onClose,
  });

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final found = hits != null && hits!.isNotEmpty;
    // before any jump the counter shows the total; after the first jump "n/m"
    final count = hits == null
        ? ''
        : hits!.isEmpty
            ? t('feedSearchNone')
            : pos < 0
                ? '${hits!.length}'
                : '${pos + 1}/${hits!.length}';
    return Material(
      color: scheme.surface,
      elevation: 4,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
        child: Row(
          children: [
            Icon(Icons.search, size: 20, color: scheme.onSurfaceVariant),
            const SizedBox(width: 8),
            Expanded(
              child: TextField(
                controller: edit,
                focusNode: focus,
                textInputAction: TextInputAction.search,
                onSubmitted: (_) => onSubmit(),
                onChanged: (_) => onChanged(),
                decoration: InputDecoration(
                  hintText: t('feedSearch'),
                  border: InputBorder.none,
                  isDense: true,
                ),
              ),
            ),
            SizedBox(
              width: 56,
              child: Text(
                count,
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontSize: 11.5,
                  color: found ? scheme.primary : scheme.onSurfaceVariant,
                ),
              ),
            ),
            IconButton(
              // UP: previous hit — from a fresh search it lands on the
              // BOTTOM-most match (wrap-around search from the other end)
              icon: const Icon(Icons.arrow_upward, size: 20),
              visualDensity: VisualDensity.compact,
              tooltip: t('feedSearchUp'),
              onPressed: hits == null || hits!.isEmpty
                  ? null
                  : () => onStep(-1),
            ),
            IconButton(
              // DOWN: next hit, wraps to the topmost after the last one
              icon: const Icon(Icons.arrow_downward, size: 20),
              visualDensity: VisualDensity.compact,
              tooltip: t('feedSearchDown'),
              onPressed: hits == null || hits!.isEmpty
                  ? null
                  : () => onStep(1),
            ),
            IconButton(
              icon: Icon(Icons.close, size: 20, color: scheme.onSurfaceVariant),
              visualDensity: VisualDensity.compact,
              tooltip: t('cancel'),
              onPressed: onClose,
            ),
          ],
        ),
      ),
    );
  }
}

/// Floating "to the latest message" button over the feed: circular,
/// above the bubbles.
class _ScrollFloat extends StatelessWidget {
  final VoidCallback onTap;

  const _ScrollFloat({required this.onTap});

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Tooltip(
      message: t('scrollBottom'),
      child: Material(
        color: scheme.surface,
        elevation: 3,
        shape: const CircleBorder(),
        child: InkWell(
          customBorder: const CircleBorder(),
          onTap: onTap,
          child: SizedBox(
            width: 44,
            height: 44,
            child: Icon(Icons.arrow_downward, size: 22, color: scheme.onSurfaceVariant),
          ),
        ),
      ),
    );
  }
}

/// Sticky date header above its day's messages ("Today", "Yesterday" or dd.mm.yyyy).
class _DateChip extends StatelessWidget {
  final DateTime date;

  const _DateChip({required this.date});

  @override
  Widget build(BuildContext context) {
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final label = date == today
        ? t('today')
        : date == today.subtract(const Duration(days: 1))
            ? t('yesterday')
            : '${date.day}.${date.month}.${date.year}';
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 5),
      decoration: BoxDecoration(
        color: Theme.of(context).colorScheme.surfaceContainerHighest,
        borderRadius: BorderRadius.circular(999),
        // floats over the bubbles now that the header band is transparent —
        // a soft shadow keeps the pill readable over the text it overlaps
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.25),
            blurRadius: 8,
            offset: const Offset(0, 2),
          ),
        ],
      ),
      child: Text(label, style: Theme.of(context).textTheme.labelSmall),
    );
  }
}

/// The new-chat button after the home's last reply (docs/client.md): icon +
/// localized label on a green pill with white text — tapping it opens a
/// fresh feed and shows the "history is under the history icon" hint.
class _NewChatRow extends StatelessWidget {
  final Future<void> Function() onNewChat;

  const _NewChatRow({required this.onNewChat});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(left: 16, right: 16, bottom: 10, top: 6),
      child: Align(
        alignment: Alignment.centerLeft,
        child: ElevatedButton.icon(
          onPressed: onNewChat,
          icon: const Icon(Icons.add_comment_outlined, size: 18),
          label: Text(t('newChat')),
          style: ElevatedButton.styleFrom(
            // the quick-command green — reads well over the house background
            backgroundColor: const Color(0xFF43A047),
            foregroundColor: Colors.white,
            elevation: 2,
            shape: const StadiumBorder(),
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          ),
        ),
      ),
    );
  }
}

/// Feed glide physics (docs/client.md): Android's stock clamping fling stops
/// short — the same flick must coast longer and faster (inertia), so the
/// ballistic simulation runs with a much lower friction.
class _GlidePhysics extends ClampingScrollPhysics {
  const _GlidePhysics({super.parent});

  @override
  _GlidePhysics applyTo(ScrollPhysics? ancestor) =>
      _GlidePhysics(parent: buildParent(ancestor));

  @override
  Simulation? createBallisticSimulation(ScrollMetrics position, double velocity) {
    // past the edge the stock spring-back stays untouched
    if (position.outOfRange) {
      return super.createBallisticSimulation(position, velocity);
    }
    final Tolerance tolerance = toleranceFor(position);
    if (velocity.abs() < tolerance.velocity) return null;
    if (velocity > 0.0 && position.pixels >= position.maxScrollExtent) return null;
    if (velocity < 0.0 && position.pixels <= position.minScrollExtent) return null;
    // friction 0.006 vs the stock 0.015 ≈ twice the glide distance
    return ClampingScrollSimulation(
      position: position.pixels,
      velocity: velocity,
      tolerance: tolerance,
      friction: 0.006,
    );
  }
}

/// Sticky date-header delegate: a fixed-height, pinned bar that shows the
/// day chip of its group while scrolling through that day's turns.
class _PinnedHeader extends SliverPersistentHeaderDelegate {
  final Widget child;

  _PinnedHeader({required this.child});

  @override
  double get minExtent => 40;

  @override
  double get maxExtent => 40;

  @override
  Widget build(context, shrinkOffset, overlaps) {
    // transparent: only the rounded date pill itself takes width — the
    // chip is opaque + shadowed, so it stays readable over the bubbles
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Center(child: child),
    );
  }

  @override
  bool shouldRebuild(covariant SliverPersistentHeaderDelegate oldDelegate) => true;
}

/// One message of the conversation (docs/client.md): right-aligned mine,
/// left-aligned home replies, framed event cards for notify pushes. The time
/// sits bottom-right; a long-press plays the text through /tts, and assistant
/// replies carry a small play button just above the time for the same replay.
class _Bubble extends StatelessWidget {
  final ChatTurn turn;
  final Future<void> Function() onPlay;
  /// Replays a dictation's full recording (a media id).
  final Future<void> Function(String mediaId)? onPlayMedia;
  /// Quick-search state: the query to mark inside the text (null = nothing
  /// to mark) and whether THIS bubble is the hit the feed is parked on.
  final String? highlight;
  final bool currentHit;
  /// The turn's flat index — how the searcher finds this bubble by walking
  /// the element tree (a shared GlobalKey map made the sliver skip building
  /// exactly those children).
  final int flat;

  const _Bubble({
    required this.turn,
    required this.onPlay,
    this.onPlayMedia,
    this.highlight,
    this.currentHit = false,
    required this.flat,
  });

  /// Turn text with the search query marked: every hit carries an amber
  /// marker — the parked hit a solid one, the rest a 40% wash (a primary
  /// tint was invisible over the user bubble's primaryContainer background).
  Widget _markedText(String text, ColorScheme scheme) {
    final q = highlight;
    final base = const TextStyle(fontSize: 15.5, height: 1.4);
    if (q == null || q.isEmpty || text.isEmpty) {
      return Text(text, style: base);
    }
    final spans = <InlineSpan>[];
    final lower = text.toLowerCase();
    final ql = q.toLowerCase();
    var start = 0;
    while (start < text.length) {
      final idx = lower.indexOf(ql, start);
      if (idx < 0) {
        spans.add(TextSpan(text: text.substring(start)));
        break;
      }
      if (idx > start) spans.add(TextSpan(text: text.substring(start, idx)));
      spans.add(TextSpan(
        text: text.substring(idx, idx + ql.length),
        style: TextStyle(
          backgroundColor: currentHit
              ? const Color(0xFFFFC107) // parked hit: solid amber
              : const Color(0xFFFFC107).withValues(alpha: 0.4), // others: amber wash
          color: currentHit ? Colors.black : null,
        ),
      ));
      start = idx + ql.length;
    }
    return Text.rich(
      TextSpan(children: spans, style: base),
    );
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final time = '${turn.at.hour.toString().padLeft(2, '0')}:${turn.at.minute.toString().padLeft(2, '0')}';

    final content = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        if (turn.kind == 'chat' && (turn.tool != null || turn.agent != null))
          Text(
            // which plugin ran · which provider/agent answered
            [turn.tool, turn.agent].whereType<String>().toSet().join(' · '),
            style: TextStyle(fontSize: 11, height: 1.3, color: scheme.outline),
          ),
        // assistant replies carry the play button above the timestamp on the
        // right; my bubbles / event cards keep the bottom-right time only.
        // Both rows align END — CrossAxisAlignment.stretch must never be
        // used here: inside a sliver the height is unbounded and stretch
        // hands non-flex children tightFor(height: Infinity) →
        // "BoxConstraints forces an infinite height" (the recurring red
        // screen right after a voice reply)
        Row(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            Expanded(child: _markedText(turn.text, scheme)),
            const SizedBox(width: 8),
            Column(
              mainAxisAlignment: MainAxisAlignment.end,
              mainAxisSize: MainAxisSize.min,
              children: [
                if (turn.kind == 'chat' && !turn.mine)
                  IconButton(
                    onPressed: onPlay,
                    icon: const Icon(Icons.play_arrow_rounded, size: 22),
                    color: scheme.primary,
                    tooltip: t('playAgain'),
                    visualDensity: VisualDensity.compact,
                    padding: const EdgeInsets.symmetric(vertical: 1),
                    constraints: const BoxConstraints(minWidth: 32, minHeight: 22),
                  ),
                Text(time, style: TextStyle(fontSize: 10.5, color: scheme.outline)),
              ],
            ),
          ],
        ),
      ],
    );
    final body = content;

    Widget card;
    if (turn.kind == 'notify') {
      // an event is a normal home bubble — only a small caption line marks
      // it (the same outline style the tool·agent line uses on replies)
      card = ConstrainedBox(
        constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.8),
        child: Card(
          margin: EdgeInsets.zero,
          shape: const RoundedRectangleBorder(borderRadius: BorderRadius.all(Radius.circular(18))),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(14, 10, 14, 6),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(Icons.notifications_active_outlined, size: 13, color: scheme.outline),
                    const SizedBox(width: 4),
                    Text(t('homeEvent'), style: TextStyle(fontSize: 11, color: scheme.outline)),
                  ],
                ),
                const SizedBox(height: 4),
                body,
              ],
            ),
          ),
        ),
      );
    } else if (turn.kind == 'dictation') {
      // dictation data card: transcript + where it went + full-recording
      // replay (long-press does NOT speak — a 40-minute transcript is not
      // something TTS should read out)
      final args = turn.args ?? const <String, dynamic>{};
      final target = (args['target'] ?? 'message') as String;
      final targetLabel = target == 'docs'
          ? t('dictationTargetDocs')
          : target == 'obsidian'
              ? t('dictationTargetObsidian')
              : t('dictationTargetMessage');
      final minutes = args['minutes'];
      final doc = args['doc'] as String?;
      final error = args['error'] as String?;
      final audioId = args['audioId'] as String?;
      final meta = [
        if (minutes != null) t('dictationMinutes').replaceFirst('{n}', '$minutes'),
        targetLabel,
        if (doc != null && doc.isNotEmpty) doc,
      ].join(' · ');
      card = Container(
        constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.85),
        decoration: BoxDecoration(
          border: Border(left: BorderSide(color: scheme.primary, width: 3)),
          color: scheme.surfaceContainerHighest,
          borderRadius: const BorderRadius.all(Radius.circular(14)),
        ),
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(Icons.fiber_smart_record, size: 14, color: scheme.primary),
                const SizedBox(width: 4),
                Text(t('dictation'), style: TextStyle(fontSize: 11, color: scheme.primary)),
              ],
            ),
            Text(
              meta,
              style: TextStyle(fontSize: 10.5, color: scheme.outline),
            ),
            const SizedBox(height: 4),
            // long transcripts scroll inside the card instead of blowing up
            // the whole feed
            ConstrainedBox(
              constraints: const BoxConstraints(maxHeight: 240),
              child: SingleChildScrollView(child: body),
            ),
            if (error != null) ...[
              const SizedBox(height: 4),
              Text(error, style: TextStyle(fontSize: 11, color: scheme.error)),
            ],
            if (audioId != null && audioId.isNotEmpty && onPlayMedia != null)
              TextButton.icon(
                onPressed: () => onPlayMedia!(audioId),
                icon: const Icon(Icons.play_arrow_rounded, size: 18),
                label: Text(t('dictationReplay'), style: const TextStyle(fontSize: 12)),
                style: TextButton.styleFrom(
                  padding: const EdgeInsets.symmetric(horizontal: 6),
                  minimumSize: const Size(0, 30),
                  visualDensity: VisualDensity.compact,
                ),
              ),
          ],
        ),
      );
    } else {
      card = ConstrainedBox(
        constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.8),
        child: Card(
          color: turn.mine ? scheme.primaryContainer : null,
          margin: EdgeInsets.zero,
          shape: const RoundedRectangleBorder(borderRadius: BorderRadius.all(Radius.circular(18))),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(14, 10, 14, 6),
            child: body,
          ),
        ),
      );
    }

    return Padding(
      // breathing room around every turn, plus side margins so bubbles
      // never touch the screen edges
      padding: const EdgeInsets.symmetric(vertical: 5, horizontal: 16),
      child: GestureDetector(
        // dictation cards are replayed via their own button — long-pressing
        // must not read a 40-minute transcript aloud
        onLongPress: turn.kind == 'dictation' ? null : onPlay,
        child: Align(
          alignment: turn.kind == 'notify' || !turn.mine ? Alignment.centerLeft : Alignment.centerRight,
          child: card,
        ),
      ),
    );
  }
}

/// Four programmed buttons; tapping sends the predefined text via /chat.
/// One background color per quick-command button (cycled when more than
/// four): green / blue / orange / purple — all mid-dark tones, so white
/// foreground ink stays readable over the house-colored screen too.
const List<(Color, Color)> _quickColors = [
  (Color(0xFF43A047), Color(0xFFFFFFFF)), // green
  (Color(0xFF1E88E5), Color(0xFFFFFFFF)), // blue
  (Color(0xFFFB8C00), Color(0xFFFFFFFF)), // orange
  (Color(0xFF8E24AA), Color(0xFFFFFFFF)), // purple
];

class _QuickCommands extends StatelessWidget {
  final AppController controller;
  /// Spotlight target for the onboarding tour (the whole command grid).
  final GlobalKey? cmdsKey;

  const _QuickCommands({required this.controller, this.cmdsKey});

  @override
  Widget build(BuildContext context) {
    final commands = controller.quickCommands;
    return Padding(
      key: cmdsKey,
      padding: const EdgeInsets.symmetric(horizontal: 16),
      child: GridView.builder(
        shrinkWrap: true,
        physics: const NeverScrollableScrollPhysics(),
        gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
          crossAxisCount: 2,
          mainAxisSpacing: 10,
          crossAxisSpacing: 10,
          childAspectRatio: 3.4,
        ),
        itemCount: commands.length,
        itemBuilder: (context, i) {
          final (bg, fg) = _quickColors[i % _quickColors.length];
          return ShadButton.outline(
            size: ShadButtonSize.sm,
            // fills the whole grid cell and flexes the label — long button
            // names ellipsize instead of overflowing the row horizontally
            expands: true,
            // one color per button: the four commands read as different
            // actions at a glance (green lights on, blue music, orange what,
            // purple lights off — docs/client.md)
            backgroundColor: bg,
            foregroundColor: fg,
            hoverBackgroundColor: bg,
            hoverForegroundColor: fg,
            enabled: controller.phase != AppPhase.thinking,
            onPressed: () => controller.sendText(commands[i].text),
            child: Text(
              commands[i].label,
              overflow: TextOverflow.ellipsis,
              textAlign: TextAlign.center,
              maxLines: 1,
            ),
          );
        },
      ),
    );
  }
}

/// A sent chat message: text plus an optional photo/video attachment.
class _ChatMessage {
  _ChatMessage(this.text, this.attachment);

  final String text;
  final XFile? attachment;
}

/// Long-press chat sheet: text field + attachment sources (gallery / camera /
/// video) + send. Attachments are sent to the core together with the text.
class _ChatSheet extends StatefulWidget {
  const _ChatSheet();

  @override
  State<_ChatSheet> createState() => _ChatSheetState();
}

class _ChatSheetState extends State<_ChatSheet> {
  final _field = TextEditingController();
  final ImagePicker _picker = ImagePicker();
  XFile? _attachment;

  @override
  void dispose() {
    _field.dispose();
    super.dispose();
  }

  void _send() {
    final text = _field.text.trim();
    if (text.isEmpty) return;
    Navigator.of(context).pop(_ChatMessage(text, _attachment));
  }

  Future<void> _attach(ImageSource source, {bool video = false}) async {
    try {
      final file = video
          ? await _picker.pickVideo(source: source, maxDuration: const Duration(minutes: 3))
          : await _picker.pickImage(source: source, imageQuality: 85);
      if (file != null) setState(() => _attachment = file);
    } catch (e) {
      if (mounted) {
        final missing = e.toString().contains('camera') || e.toString().contains('Available');
        appToast(
          context,
          missing && source == ImageSource.camera && kIsWeb
              ? t('cameraUnavailable')
              : t('mediaFail').replaceFirst('{e}', '$e'),
        );
      }
    }
  }

  bool get _isVideo => _attachment != null &&
      (_attachment!.name.toLowerCase().endsWith('.mp4') ||
          _attachment!.name.toLowerCase().endsWith('.webm') ||
          _attachment!.name.toLowerCase().endsWith('.mov'));

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.only(
        bottom: MediaQuery.of(context).viewInsets.bottom,
        left: 16,
        right: 16,
        top: 16,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          // Attachment preview strip
          if (_attachment != null)
            Container(
              margin: const EdgeInsets.only(bottom: 10),
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
              decoration: BoxDecoration(
                color: Theme.of(context).colorScheme.surfaceContainerHighest,
                borderRadius: BorderRadius.circular(12),
              ),
              child: Row(
                children: [
                  Icon(_isVideo ? Icons.videocam : Icons.image_outlined, size: 20),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      '${_isVideo ? t("videoLabel") : t("photoLabel")} · ${_attachment!.name}',
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(fontSize: 13),
                    ),
                  ),
                  IconButton(
                    visualDensity: VisualDensity.compact,
                    icon: const Icon(Icons.close, size: 18),
                    tooltip: t('removeAttachment'),
                    onPressed: () => setState(() => _attachment = null),
                  ),
                ],
              ),
            ),          // Source buttons: gallery · camera photo · video recording
          // (camera/video recording are native features — not in browsers)
          Row(
            children: [
              IconButton.outlined(
                onPressed: () => _attach(ImageSource.gallery),
                icon: const Icon(Icons.photo_library_outlined),
                tooltip: t('gallery'),
              ),
              const SizedBox(width: 8),
              if (!kIsWeb) ...[
                IconButton.outlined(
                  onPressed: () => _attach(ImageSource.camera),
                  icon: const Icon(Icons.photo_camera_outlined),
                  tooltip: t('camera'),
                ),
                const SizedBox(width: 8),
                IconButton.outlined(
                  onPressed: () => _attach(ImageSource.camera, video: true),
                  icon: const Icon(Icons.videocam_outlined),
                  tooltip: t('recordVideo'),
                ),
              ],
            ],
          ),
          const SizedBox(height: 12),
          Row(
            children: [
              Expanded(
                child: TextField(
                  controller: _field,
                  autofocus: true,
                  minLines: 1,
                  maxLines: 3,
                  textInputAction: TextInputAction.send,
                  decoration: InputDecoration(
                    hintText: t('typeMessage'),
                    border: const OutlineInputBorder(),
                  ),
                  onSubmitted: (_) => _send(),
                ),
              ),
              const SizedBox(width: 12),
              IconButton.filled(
                onPressed: _send,
                icon: const Icon(Icons.send),
                tooltip: t('send'),
              ),
            ],
          ),
          const SizedBox(height: 16),
        ],
      ),
    );
  }
}

/// Dictation target picker (docs/client.md "Dictation"): where the finished
/// transcript goes — the conversation (with the full recording), a Google
/// Doc, or an Obsidian note. Docs/obsidian take an optional name.
class _DictationSheet extends StatefulWidget {
  const _DictationSheet();

  @override
  State<_DictationSheet> createState() => _DictationSheetState();
}

class _DictationSheetState extends State<_DictationSheet> {
  String _target = 'message';
  final _docEdit = TextEditingController();

  @override
  void dispose() {
    _docEdit.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(16, 12, 16,
            16 + MediaQuery.of(context).viewInsets.bottom),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(t('dictationTarget'),
                style: const TextStyle(fontWeight: FontWeight.w600)),
            const SizedBox(height: 4),
            RadioGroup<String>(
              groupValue: _target,
              onChanged: (v) => setState(() => _target = v ?? 'message'),
              child: Column(
                children: [
                  RadioListTile<String>(
                    value: 'message',
                    title: Text(t('dictationTargetMessage')),
                    subtitle: Text(t('dictationTargetMessageHint'),
                        style: const TextStyle(fontSize: 11.5)),
                    contentPadding: EdgeInsets.zero,
                    visualDensity: VisualDensity.compact,
                  ),
                  RadioListTile<String>(
                    value: 'docs',
                    title: Text(t('dictationTargetDocs')),
                    subtitle: Text(t('dictationTargetDocsHint'),
                        style: const TextStyle(fontSize: 11.5)),
                    contentPadding: EdgeInsets.zero,
                    visualDensity: VisualDensity.compact,
                  ),
                  RadioListTile<String>(
                    value: 'obsidian',
                    title: Text(t('dictationTargetObsidian')),
                    subtitle: Text(t('dictationTargetObsidianHint'),
                        style: const TextStyle(fontSize: 11.5)),
                    contentPadding: EdgeInsets.zero,
                    visualDensity: VisualDensity.compact,
                  ),
                ],
              ),
            ),
            if (_target != 'message') ...[
              TextField(
                controller: _docEdit,
                decoration: InputDecoration(
                  labelText: t('dictationDocName'),
                  hintText: t('dictationDocHint'),
                  isDense: true,
                  border: const OutlineInputBorder(),
                ),
              ),
              const SizedBox(height: 8),
            ],
            const SizedBox(height: 4),
            SizedBox(
              width: double.infinity,
              child: FilledButton.icon(
                onPressed: () =>
                    Navigator.of(context).pop((_target, _docEdit.text.trim())),
                icon: const Icon(Icons.fiber_manual_record, size: 16),
                label: Text(t('dictationStart')),
              ),
            ),
            const SizedBox(height: 4),
            Text(
              t('dictationStopHint'),
              style: TextStyle(fontSize: 11, color: scheme.outline),
            ),
          ],
        ),
      ),
    );
  }
}
