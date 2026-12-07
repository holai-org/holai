import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../i18n.dart';
import '../state/app.dart';
import '../ui/toast.dart';
import '../utils/qr_scan.dart';
import 'setup_screen.dart';

/// "No way into the home right now" — shown INSTEAD of the login form when
/// the full availability sweep (LAN URIs first, then remote access) found
/// nothing: login and guest ride on the same transports, both are pointless
/// while nothing answers. The controller's watch keeps sweeping every 5 s;
/// as soon as any saved house answers (walked back into the LAN range,
/// core rebooted, hub online) the UI returns to login/home automatically.
/// A remote rescue rides along: paste/scan a FRESH connection code (someone
/// at home reads it in the dashboard and sends it over) — covers a phone
/// whose saved pair key/ek were rotated while it was away for months.
class OfflineScreen extends StatefulWidget {
  final AppController controller;

  const OfflineScreen({super.key, required this.controller});

  @override
  State<OfflineScreen> createState() => _OfflineScreenState();
}

class _OfflineScreenState extends State<OfflineScreen> {
  late final TextEditingController _code;
  bool _rescuing = false;

  @override
  void initState() {
    super.initState();
    widget.controller.startReachabilityWatch();
    _code = TextEditingController();
  }

  @override
  void dispose() {
    _code.dispose();
    super.dispose();
  }

  Future<void> _rescue() async {
    setState(() {
      _rescuing = true;
    });
    var ok = false;
    String msg;
    try {
      // the sweep keeps the offline UI alive; a successful hub connect
      // flips the flow to home/login by itself (reachability → alive)
      ok = await widget.controller.connectViaHub(_code.text.trim());
      msg = ok
          ? t('connectedHub').replaceFirst('{home}', widget.controller.homeName)
          : widget.controller.lastError;
    } catch (e) {
      msg = t('connectFailed', {'error': '$e'});
    }
    if (!mounted) return;
    setState(() {
      _rescuing = false;
    });
    appToast(context, msg);
  }

  Future<void> _scanQr() async {
    final code = await qrScanCode(context);
    if (code == null || !mounted) return;
    _code.text = code;
    await _rescue();
  }

  @override
  Widget build(BuildContext context) {
    // ListenableBuilder: when a sweep ends the login flow flips back from
    // main.dart (the controller notified) — this screen disappears on its own
    return ListenableBuilder(
      listenable: widget.controller,
      builder: (context, _) => Scaffold(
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
                        width: 72,
                        height: 72,
                        errorBuilder: (_, __, ___) =>
                            const Icon(Icons.cloud_off, size: 44),
                      ),
                    ),
                    const SizedBox(height: 12),
                    Text(
                      t('offlineTitle'),
                      textAlign: TextAlign.center,
                      style: const TextStyle(
                          fontSize: 20, fontWeight: FontWeight.bold),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      t('offlineBody'),
                      textAlign: TextAlign.center,
                      style: const TextStyle(fontSize: 13, height: 1.45),
                    ),
                    const SizedBox(height: 20),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        const SizedBox(
                          width: 14,
                          height: 14,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        ),
                        const SizedBox(width: 8),
                        Text(
                          // live: WHAT the sweep is probing right now —
                          // "LAN 192.168…" → "hub hub.example.com" → houses
                          widget.controller.sweepTarget.isEmpty
                              ? t('checkingService')
                              : t('checkingTarget',
                                  {'target': widget.controller.sweepTarget}),
                          style: const TextStyle(fontSize: 12, color: Colors.grey),
                        ),
                      ],
                    ),
                    const SizedBox(height: 16),
                    ShadButton(
                      onPressed: () => widget.controller.reachHome(),
                      leading: const Icon(Icons.refresh),
                      child: Text(t('offlineRetry')),
                    ),
                    const SizedBox(height: 8),
                    ShadButton.ghost(
                      onPressed: () {
                        // keep the sweep? no — a manual setup takes over;
                        // restart the watch when the user comes back
                        widget.controller.stopReachabilityWatch();
                        Navigator.of(context).push(MaterialPageRoute<void>(
                          builder: (_) => SetupScreen(controller: widget.controller),
                        ));
                      },
                      leading: const Icon(Icons.dns_outlined),
                      child: Text(t('changeServer')),
                    ),
                    const SizedBox(height: 24),
                    Text(
                      t('offlineRescue'),
                      textAlign: TextAlign.center,
                      style: const TextStyle(fontSize: 12, color: Colors.grey),
                    ),
                    const SizedBox(height: 8),
                    ShadInput(
                      controller: _code,
                      onSubmitted: (_) => _rescue(),
                      placeholder: Text(t('connectionCode')),
                    ),
                    const SizedBox(height: 8),
                    if (!kIsWeb)
                      ShadButton.outline(
                        enabled: !_rescuing,
                        onPressed: _scanQr,
                        leading: _rescuing
                            ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                            : const Icon(Icons.qr_code_scanner),
                        child: Text(t('scan')),
                      )
                    else
                      ShadButton.outline(
                        enabled: !_rescuing,
                        onPressed: _rescue,
                        leading: _rescuing
                            ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                            : const Icon(Icons.link),
                        child: Text(t('connectQr')),
                      ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
