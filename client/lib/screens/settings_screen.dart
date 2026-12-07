import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../i18n.dart';
import '../state/app.dart';
import '../ui/toast.dart';
import '../utils/qr_scan.dart';

/// Client settings (cogs, top right corner):
///  - saved houses (several external URIs) with seamless switching
///  - external server URI (adds/updates a house)
///  - voice output: play every time or mute (read-only)
///  - edit the four quick command buttons
///  - account info, sign out
class SettingsScreen extends StatefulWidget {
  final AppController controller;

  const SettingsScreen({super.key, required this.controller});

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  late final TextEditingController _url;
  late final TextEditingController _hubCode;
  late final List<TextEditingController> _quickLabels;
  late final List<TextEditingController> _quick;
  bool _saving = false;      // "Connect to this URI" busy flag
  bool _hubSaving = false;   // hub QR connect busy flag (independent — the
                             // two flows must not spin each other's buttons)
  String? _message;

  AppController get _c => widget.controller;

  @override
  void initState() {
    super.initState();
    _url = TextEditingController(text: _c.serverUrl ?? '');
    _hubCode = TextEditingController();
    _quickLabels = [for (final cmd in _c.quickCommands) TextEditingController(text: cmd.label)];
    _quick = [for (final cmd in _c.quickCommands) TextEditingController(text: cmd.text)];
  }

  @override
  void dispose() {
    _url.dispose();
    _hubCode.dispose();
    for (final c in _quickLabels) {
      c.dispose();
    }
    for (final c in _quick) {
      c.dispose();
    }
    super.dispose();
  }

  /// Opens a support link in the system browser / a new browser tab; on
  /// failure the URL lands in the toast so nothing dies silently.
  Future<void> _openLink(String url) async {
    try {
      final ok = await launchUrl(
        Uri.parse(url),
        mode: LaunchMode.externalApplication,
        webOnlyWindowName: '_blank',
      );
      if (!ok && mounted) appToast(context, url);
    } catch (_) {
      if (mounted) appToast(context, url);
    }
  }

  Future<void> _connectHubCode() async {
    setState(() {
      _hubSaving = true;
      _message = null;
    });
    var ok = false;
    String msg;
    try {
      ok = await _c.connectViaHub(_hubCode.text);
      msg = ok ? t('connectedHub').replaceFirst('{home}', _c.homeName) : _c.lastError;
    } catch (e) {
      msg = t('connectFailed', {'error': '$e'}); // the spinner must never stick on a throw
    }
    if (!mounted) return;
    setState(() {
      _hubSaving = false;
      _message = msg;
    });
    appToast(context, msg);
    if (ok) Navigator.of(context).pop();
  }

  Future<void> _scanQr() async {
    final code = await qrScanCode(context);
    if (code == null || !mounted) return;
    _hubCode.text = code;
    await _connectHubCode();
  }

  Future<void> _saveUrl() async {
    setState(() {
      _saving = true;
      _message = null;
    });
    var ok = false;
    String msg;
    try {
      ok = await _c.connect(_url.text);
      msg = ok ? t('connectedTo', {'url': _c.serverUrl ?? ''}) : _c.lastError;
    } catch (e) {
      msg = t('connectFailed', {'error': '$e'});
    }
    if (!mounted) return;
    setState(() {
      _saving = false;
      _message = msg;
    });
    if (ok) {
      // main.dart switches to the login screen; leave the settings screen open
      // on the web/desktop where the user experiment with URIs, otherwise pop.
      appToast(context, msg);
      Navigator.of(context).pop();
    } else {
      appToast(context, msg);
    }
  }

  Future<void> _saveQuick() async {
    // labels and texts of the short buttons are both user-editable
    // (docs/client.md); empty labels fall back to the text
    await _c.saveQuickCommands(
      [
        for (var i = 0; i < _quickLabels.length; i++)
          _quickLabels[i].text.trim().isEmpty ? _quick[i].text : _quickLabels[i].text.trim(),
      ],
      [for (final c in _quick) c.text],
    );
    if (!mounted) return;
    setState(() => _message = t('quickSaved'));
  }

  Future<void> _removeServer(dynamic profile) async {
    final confirmed = await showShadDialog<bool>(
      context: context,
      builder: (dialogContext) => ShadDialog(
        title: Text(t('removeHouse')),
        description: Text(t('forgetHouse').replaceFirst('{name}', profile.name ?? profile.url)),
        actions: [
          ShadButton.ghost(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: Text(t('cancel')),
          ),
          ShadButton.destructive(
            onPressed: () => Navigator.pop(dialogContext, true),
            child: Text(t('remove')),
          ),
        ],
        child: const SizedBox.shrink(),
      ),
    );
    if (confirmed != true) return;
    await _c.removeServer(profile.url);
    if (!mounted) return;
    setState(() => _message = t('removedHouse').replaceFirst('{url}', profile.url));
  }

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    // listen to the controller: WITHOUT this the whole settings list keeps
    // its old strings after a language pick (notifyListeners rebuilds only
    // listeners) — that looked exactly like "language cannot be changed"
    return ListenableBuilder(
      listenable: _c,
      builder: (context, _) => Scaffold(
      appBar: AppBar(title: Text(t('appSettings'))),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          // ------ houses / external URI ------
          Text(t('houses'), style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 4),
          Text(
            t('housesDesc'),
            style: const TextStyle(fontSize: 12, color: Colors.grey),
          ),
          const SizedBox(height: 8),
          for (var i = 0; i < _c.profiles.length; i++)
            _ServerTile(
              profile: _c.profiles[i],
              // the row is current when the ACTIVE TRANSPORT matches: LAN
              // rows by url, hub rows by home id — without the transport
              // check a LAN house and its hub twin showed BOTH as current
              // the moment the LAN one was active
              isActive: (_c.active?.viaHub ?? false) == _c.profiles[i].viaHub &&
                  (_c.profiles[i].viaHub
                      ? _c.active?.home == _c.profiles[i].home
                      : _c.active?.url == _c.profiles[i].url),
              // the switch takes seconds (probe + tunnel handshake + login) —
              // the row shows a spinner and the others wait their turn
              connecting: _c.connectingTo ==
                  (_c.profiles[i].viaHub ? _c.profiles[i].hub : _c.profiles[i].url),
              anyConnecting: _c.connectingTo != null,
              onSwitch: () async {
                final p = _c.profiles[i];
                final ok = p.viaHub
                    ? await _c.connectViaHub(
                        'holai://connect?hub=${Uri.encodeComponent(p.hub)}'
                        '&home=${Uri.encodeComponent(p.home)}'
                        '&key=${Uri.encodeComponent(p.hubKey)}'
                        '${p.ek.isEmpty ? '' : '&ek=${Uri.encodeComponent(p.ek)}'}',
                        manual: true)
                    : await _c.connect(p.url);
                if (!mounted) return;
                setState(() => _message = ok ? t('switchedTo').replaceFirst('{home}', _c.homeName) : _c.lastError);
              },
              onDelete: () => _removeServer(_c.profiles[i]),
            ),
          const SizedBox(height: 8),
          ShadInput(
            controller: _url,
            keyboardType: TextInputType.url,
            placeholder: Text(t('externalUri')),
          ),
          const SizedBox(height: 8),
          ShadButton(
            enabled: !_saving,
            onPressed: _saveUrl,
            leading: _saving
                ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                : const Icon(Icons.link),
            child: Text(t('connectUri')),
          ),
          Text(t('currently').replaceFirst('{url}', _c.serverUrl ?? '—').replaceFirst('{home}', _c.homeName),
              style: const TextStyle(fontSize: 12, color: Colors.grey)),

          const SizedBox(height: 16),

          // ------ connect via QR (remote access) — ONE path: scan connects
          // straight through (scan → field → connect → back to the feed);
          // browsers can't scan, so the web keeps the paste+connect pair
          ShadInput(
            controller: _hubCode,
            onSubmitted: (_) => _connectHubCode(),
            placeholder: Text(t('connectionCode')),
          ),
          const SizedBox(height: 8),
          if (!kIsWeb)
            ShadButton(
              enabled: !_hubSaving,
              onPressed: _scanQr,
              leading: _hubSaving
                  ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                  : const Icon(Icons.qr_code_scanner),
              child: Text(t('scan')),
            )
          else
            ShadButton(
              enabled: !_hubSaving,
              onPressed: _connectHubCode,
              leading: _hubSaving
                  ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                  : const Icon(Icons.link),
              child: Text(t('connectQr')),
            ),
          Text(
            t('qrNote'),
            style: const TextStyle(fontSize: 12, color: Colors.grey),
          ),

          const Divider(height: 40),

          // ------ voice output ------
          Text(t('voiceOutput'), style: Theme.of(context).textTheme.titleMedium),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(t('playResponses')),
            subtitle: Text(
              _c.playbackVoice ? t('playAlwaysSub') : t('playMutedSub'),
            ),
            value: _c.playbackVoice,
            onChanged: (v) => _c.setPlaybackVoice(v),
          ),

          const Divider(height: 40),

          // ------ quick commands ------
          Text(t('quickTitle'), style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 8),
          Text(
            t('quickNote'),
            style: const TextStyle(fontSize: 12, color: Colors.grey),
          ),
          const SizedBox(height: 8),
          for (var i = 0; i < _quick.length; i++)
            ShadCard(
              // ONE card per button: number in the title, named fields
              // inside — placeholders alone turned the pair into two
              // indistinguishable empty boxes
              title: Text(t('quickButton').replaceFirst('{n}', '${i + 1}')),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(t('quickLabel'), style: theme.textTheme.small),
                  const SizedBox(height: 4),
                  ShadInput(controller: _quickLabels[i]),
                  const SizedBox(height: 12),
                  Text(t('quickText'), style: theme.textTheme.small),
                  const SizedBox(height: 4),
                  ShadInput(controller: _quick[i]),
                ],
              ),
            ),
          const SizedBox(height: 8),
          ShadButton(
            onPressed: _saveQuick,
            leading: const Icon(Icons.save_outlined),
            child: Text(t('saveQuick')),
          ),

          const Divider(height: 40),

          // ------ interface language ------
          Text(t('language'), style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 8),
          _LanguagePicker(controller: _c),

          const Divider(height: 40),

          // ------ support ------
          Text(t('support'), style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 4),
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.forum_outlined),
            title: const Text('Discord'), // brand name — untranslated on purpose
            trailing: const Icon(Icons.open_in_new, size: 16, color: Colors.grey),
            onTap: () => _openLink('https://discord.gg/zBJf8uqpUc'),
          ),
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.question_answer_outlined),
            title: const Text('GitHub Discussions'), // brand name
            trailing: const Icon(Icons.open_in_new, size: 16, color: Colors.grey),
            onTap: () => _openLink('https://github.com/holai-org/holai/discussions'),
          ),

          const Divider(height: 40),

          // ------ account ------
          Text(t('account'), style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 8),
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.person_outline),
            title: Text(_c.user?['username'] ?? '?'),
            subtitle: Text('${t('roleLabel')}: ${_c.user?['role'] ?? '?'} · ${_c.token == null ? t('noSession') : t('authenticated')}'),
          ),
          ShadButton.outline(
            onPressed: () async {
              await _c.signOut();
              if (context.mounted) Navigator.of(context).pop();
            },
            leading: const Icon(Icons.logout),
            child: Text(t('signOut')),
          ),          if (_message != null)
            Padding(
              padding: const EdgeInsets.only(top: 12),
              child: Text(_message!, style: const TextStyle(color: Colors.indigo)),
            ),
        ],
      ),
      ),
    );
  }
}

/// One row of the saved-houses list: color dot + home name + url,
/// with Switch (active → seamless reconnect) and delete actions.
class _ServerTile extends StatelessWidget {
  final ServerProfile profile;
  final bool isActive;
  final bool connecting;   // this row's connect is in flight → spinner
  final bool anyConnecting; // any row is connecting → other switches wait
  final Future<void> Function() onSwitch;
  final Future<void> Function() onDelete;

  const _ServerTile({
    required this.profile,
    required this.isActive,
    required this.connecting,
    required this.anyConnecting,
    required this.onSwitch,
    required this.onDelete,
  });

  Color? get _color {
    final c = profile.color;
    if (c == null || !RegExp(r'^#[0-9a-fA-F]{6}$').hasMatch(c)) return null;
    try {
      return Color(int.parse('0xFF${c.substring(1)}'));
    } catch (_) {
      return null;
    }
  }

  @override
  Widget build(BuildContext context) {
    return ListTile(
      contentPadding: EdgeInsets.zero,
      selected: isActive,
      leading: Icon(
        Icons.home,
        color: _color ?? Theme.of(context).colorScheme.primary,
      ),
      title: Text(
        profile.name ?? profile.url,
        style: isActive ? const TextStyle(fontWeight: FontWeight.bold) : null,
      ),
      subtitle: Text(profile.url, style: const TextStyle(fontSize: 11)),
      trailing: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (isActive)
            Chip(
              label: Text(t('currentLabel')),
              labelStyle: const TextStyle(fontSize: 11),
              visualDensity: VisualDensity.compact,
            )
          else if (connecting)
            const SizedBox(
              width: 22,
              height: 22,
              child: Padding(
                padding: EdgeInsets.all(2),
                child: CircularProgressIndicator(strokeWidth: 2),
              ),
            )
          else
            ShadButton.ghost(
              onPressed: anyConnecting ? null : onSwitch,
              child: Text(t('switchAction')),
            ),
          IconButton(
            icon: const Icon(Icons.delete_outline, size: 20),
            tooltip: t('removeFromList'),
            onPressed: anyConnecting ? null : onDelete,
          ),
        ],
      ),
    );
  }
}

/// Interface-language chooser (docs/client.md): the same seven languages as
/// the deployment; "System" follows the device locale when supported.
class _LanguagePicker extends StatelessWidget {
  final AppController controller;

  const _LanguagePicker({required this.controller});

  Future<void> _pick(BuildContext context) async {
    // 'system' is a sentinel (the dialog's true null means "dismissed") —
    // the System option pops it and maps to controller.setUiLanguage(null)
    const systemCode = 'system';
    final presented = [
      (code: systemCode, name: '${t('systemDefault')} (English / Русский / …)'),
      for (final entry in i18nLanguageNames.entries) (code: entry.key as String?, name: entry.value),
    ];
    final picked = await showDialog<String>(
      context: context,
      builder: (context) => SimpleDialog(
        title: Text(t('language')),
        children: [
          for (final option in presented)
            SimpleDialogOption(
              onPressed: () => Navigator.pop(context, option.code),
              child: Text(option.name),
            ),
        ],
      ),
    );
    if (picked == null) return; // dismissed without a choice
    await controller.setUiLanguage(picked == systemCode ? null : picked);
  }

  @override
  Widget build(BuildContext context) {
    return ListTile(
      contentPadding: EdgeInsets.zero,
      leading: const Icon(Icons.translate),
      title: Text(t('language')),
      subtitle: Text(i18nLanguageNames[uiLang] ?? uiLang),
      trailing: const Icon(Icons.arrow_drop_down),
      onTap: () => _pick(context),
    );
  }
}
