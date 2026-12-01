import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../i18n.dart';
import '../state/app.dart';

/// Login with username/password — or skip and continue with the guest role.
class LoginScreen extends StatefulWidget {
  final AppController controller;

  const LoginScreen({super.key, required this.controller});

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _username = TextEditingController();
  final _password = TextEditingController();
  bool _busy = false;
  String? _error;
  /// Null = the reachability check has not finished yet; false = broken —
  /// the "connect by another URI" escape button shows.
  bool? _alive;

  AppController get _c => widget.controller;

  @override
  void initState() {
    super.initState();
    // continuity: the badge must follow the controller state, not only its
    // own one-shot probes — a dead transport that recovered (back in LAN
    // range / twin answering) turns green without the user touching anything
    _c.addListener(_onNotify);
    _checkAlive();
  }

  @override
  void dispose() {
    _c.removeListener(_onNotify);
    _username.dispose();
    _password.dispose();
    super.dispose();
  }

  /// the controller notified (a sweep finished): re-check the badge so a
  /// dead transport that recovered (back in LAN range / twin answering)
  /// turns green without the user touching anything
  Future<void> _onNotify() async => _checkAlive();

  /// Is the target even alive (LAN probe / hub tunnel state)? Rechecked and
  /// shown again after every failed attempt, so the escape button appears
  /// exactly when the tunnel is broken. When it is dead the controller's
  /// watch takes over: it sweeps every 5 s and — on recovery or on a
  /// reachable twin — the UI updates automatically.
  Future<void> _checkAlive() async {
    final ok = await _c.serviceAlive();
    if (!mounted) return;
    setState(() => _alive = ok);
    if (!ok) _c.startReachabilityWatch();
  }

  Future<void> _submit() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final ok = await widget.controller.login(_username.text.trim(), _password.text);
      if (!mounted) return;
      setState(() => _busy = false);
      if (!ok) {
        setState(() => _error = widget.controller.lastError);
        _checkAlive(); // refresh the reachable badge: broken → escape button
      }
    } catch (e) {
      // last-ditch guard: _busy can never stick (retryable error + usable UI)
      debugPrint('login crashed: $e');
      if (!mounted) return;
      setState(() => _busy = false);
      setState(() => _error = t('serviceUnavailable'));
    }
  }

  Future<void> _guest() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final ok = await widget.controller.loginGuest();
      if (!mounted) return;
      setState(() => _busy = false);
      if (!ok) {
        setState(() => _error = widget.controller.lastError);
        _checkAlive();
      }
    } catch (e) {
      debugPrint('guest login crashed: $e');
      if (!mounted) return;
      setState(() => _busy = false);
      setState(() => _error = t('serviceUnavailable'));
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      // Painted with the house color right after connecting — the user sees
      // at once that this is a different environment.
      backgroundColor: widget.controller.homeColor,
      body: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 420),
            child: ShadCard(
              padding: const EdgeInsets.all(24),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Center(
                    child: Image.asset(
                      'assets/logo.webp',
                      width: 88,
                      height: 88,
                      // the asset ships with the package — a decode problem
                      // must never block the login form
                      errorBuilder: (_, __, ___) =>
                          const Icon(Icons.handyman, size: 44),
                    ),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    t('signInTo').replaceFirst('{home}', widget.controller.homeName),
                    textAlign: TextAlign.center,
                    style: const TextStyle(fontWeight: FontWeight.bold),
                  ),
                    // WHERE this login goes (targetLabel names the hub/home or
                    // LAN URL) + a live reachability badge before any attempt
                    if ((widget.controller.targetLabel).isNotEmpty)
                      Text(
                        '→ ${widget.controller.targetLabel}',
                        textAlign: TextAlign.center,
                        style: const TextStyle(fontSize: 11, color: Colors.grey),
                      ),
                    const SizedBox(height: 8),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        if (_alive == null) ...[
                          const SizedBox(
                            width: 12,
                            height: 12,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          ),
                          const SizedBox(width: 6),
                          Text(
                            t('checkingService'),
                            style: const TextStyle(fontSize: 12, color: Colors.grey),
                          ),
                        ] else
                          Icon(
                            _alive! ? Icons.check_circle_outline : Icons.cloud_off,
                            size: 16,
                            color: _alive! ? Colors.green : Theme.of(context).colorScheme.error,
                          ),
                        if (_alive != null) ...[
                          const SizedBox(width: 6),
                          Text(
                            _alive! ? t('serviceAliveShort') : t('serviceDeadShort'),
                            style: const TextStyle(fontSize: 12, color: Colors.grey),
                          ),
                        ],
                      ],
                    ),
                    if (_alive == false) ...[
                      const SizedBox(height: 12),
                      ShadButton.outline(
                        leading: const Icon(Icons.dns_outlined),
                        onPressed: () => widget.controller.disconnect(), // → setup screen keeps the houses
                        child: Text(t('changeServer')),
                      ),
                    ],
                    const SizedBox(height: 20),
                    ShadInput(
                      controller: _username,
                      placeholder: Text(t('username')),
                    ),
                    const SizedBox(height: 12),
                    ShadInput(
                      controller: _password,
                      obscureText: true,
                      placeholder: Text(t('password')),
                      onSubmitted: (_) => _submit(),
                    ),
                    const SizedBox(height: 16),
                    ShadButton(
                      enabled: !_busy,
                      onPressed: _submit,
                      child: Text(_busy ? t('signingIn') : t('login')),
                    ),
                    const SizedBox(height: 8),
                    ShadButton.ghost(
                      enabled: !_busy,
                      onPressed: _guest,
                      child: Text(t('skipGuest')),
                    ),
                    if (_error != null)
                      Padding(
                        padding: const EdgeInsets.only(top: 8),
                        child: Text(_error!, textAlign: TextAlign.center, style: const TextStyle(color: Colors.red)),
                      ),
                    const SizedBox(height: 12),
                    Text(
                      t('guestNote'),
                      textAlign: TextAlign.center,
                      style: const TextStyle(fontSize: 12, color: Colors.grey),
                    ),
                  ],
                ),
            ),
          ),
        ),
      ),
    );
  }
}
