import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../i18n.dart';
import '../state/app.dart';
import '../utils/found_server.dart';
import '../utils/network_scan.dart';

/// First-run screen: enter the server address manually or scan the Wi-Fi
/// for a holai core signature (docs/client.md, setup screen).
class SetupScreen extends StatefulWidget {
  final AppController controller;

  const SetupScreen({super.key, required this.controller});

  @override
  State<SetupScreen> createState() => _SetupScreenState();
}

class _SetupScreenState extends State<SetupScreen> {
  late final TextEditingController _url;
  bool _connecting = false;
  bool _scanning = false;
  int _progress = 0;
  String? _error;

  @override
  void initState() {
    super.initState();
    _url = TextEditingController(text: widget.controller.serverUrl ?? '');
  }

  @override
  void dispose() {
    _url.dispose();
    super.dispose();
  }

  Future<void> _connect() async {
    setState(() {
      _connecting = true;
      _error = null;
    });
    final ok = await widget.controller.connect(_url.text);
    if (!mounted) return;
    setState(() => _connecting = false);
    if (!ok) setState(() => _error = widget.controller.lastError);
    // On success the controller notifies and main.dart shows the login screen.
  }

  Future<void> _scan() async {
    setState(() {
      _scanning = true;
      _progress = 0;
      _error = null;
    });
    try {
      final found = await NetworkScanner.scan(onProgress: (p) => setState(() => _progress = p));
      if (!mounted) return;
      if (found.isEmpty) {
        setState(() => _error = t('scanNone'));
      } else {
        // One or more houses found — let the user pick (shows name + color).
        final choice = found.length == 1 ? found.first : await _choose(found);
        if (choice == null) {
          setState(() => _scanning = false);
          return;
        }
        final ok = await widget.controller.connect(choice.url);
        if (ok) return; // controller notified → login screen
        if (!mounted) return;
        setState(() => _error = t('scanConnectFailed', {'name': choice.name ?? choice.url}));
      }
    } catch (err) {
      if (!mounted) return;
      setState(() => _error = '$err');
    }
    if (mounted) setState(() => _scanning = false);
  }

  Future<FoundServer?> _choose(List<FoundServer> found) {
    return showShadDialog<FoundServer>(
      context: context,
      builder: (dialogContext) => ShadDialog(
        title: Text(t('serversFound')),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            for (final s in found)
              ShadButton.ghost(
                onPressed: () => Navigator.of(dialogContext).pop(s),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        CircleAvatar(
                          radius: 14,
                          backgroundColor: s.colorOrNull ?? Colors.indigo,
                          child: const Icon(Icons.home, color: Colors.white, size: 16),
                        ),
                        const SizedBox(width: 8),
                        Text(s.name ?? t('holaiServer')),
                      ],
                    ),
                    Text(s.url, style: const TextStyle(fontSize: 12)),
                  ],
                ),
              ),
          ],
        ),
        actions: [
          ShadButton.outline(
            onPressed: () => Navigator.of(dialogContext).pop(),
            child: Text(t('cancel')),
          ),
        ],
        actionsAxis: Axis.horizontal,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 420),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Icon(Icons.home_filled, size: 56),
                const SizedBox(height: 12),
                Text(
                  t('welcome'),
                  textAlign: TextAlign.center,
                  style: const TextStyle(fontSize: 24, fontWeight: FontWeight.bold),
                ),
                Text(
                  t('welcomeSub'),
                  textAlign: TextAlign.center,
                  style: const TextStyle(color: Colors.grey),
                ),
                const SizedBox(height: 32),
                ShadInput(
                  controller: _url,
                  keyboardType: TextInputType.url,
                  placeholder: Text(t('serverAddress')),
                  onSubmitted: (_) => _connect(),
                ),
                const SizedBox(height: 12),
                ShadButton(
                  enabled: !_connecting,
                  onPressed: _connect,
                  leading: _connecting
                      ? const SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Icon(Icons.link),
                  child: Text(t('connect')),
                ),
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 16),
                  child: Row(children: [const Expanded(child: Divider()), Text(t('or')), const Expanded(child: Divider())]),
                ),
                if (!kIsWeb)
                  ShadButton.outline(
                    enabled: !_scanning,
                    onPressed: _scan,
                    leading: const Icon(Icons.wifi_find),
                    child: Text(t('scanWifi')),
                  )
                else
                  Text(
                    t('scanWebNote'),
                    textAlign: TextAlign.center,
                    style: const TextStyle(color: Colors.grey),
                  ),
                if (_scanning)
                  Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: Column(
                      children: [
                        LinearProgressIndicator(value: _progress / 100),
                        const SizedBox(height: 4),
                        Text(
                          t('probing').replaceFirst('{n}', '$_progress'),
                          style: const TextStyle(color: Colors.grey, fontSize: 12),
                        ),
                      ],
                    ),
                  ),
                if (_error != null)
                  Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: Text(
                      _error!,
                      style: const TextStyle(color: Colors.red),
                      textAlign: TextAlign.center,
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
