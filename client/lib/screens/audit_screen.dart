import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../api/holai_api.dart' show ApiException;
import '../i18n.dart';
import '../state/app.dart';

/// Audit log for privileged users (scope `audit:read`): who ran what,
/// when, with which arguments and what came back. Filtered by user, tool,
/// a date range (calendar pickers) and a free-text search over the stored
/// JSON; pages load on scroll (docs/client.md "Audit log").
class AuditScreen extends StatefulWidget {
  final AppController controller;

  const AuditScreen({super.key, required this.controller});

  static Future<void> open(BuildContext context, AppController controller) =>
      Navigator.of(context).push(
        MaterialPageRoute<void>(builder: (_) => AuditScreen(controller: controller)),
      );

  @override
  State<AuditScreen> createState() => _AuditScreenState();
}

class _AuditScreenState extends State<AuditScreen> {
  static const _page = 100;

  final _toolCtrl = TextEditingController();
  final _userCtrl = TextEditingController();
  final _searchCtrl = TextEditingController();

  DateTime? _from;
  DateTime? _to;
  String? _toolApplied;
  String? _userApplied;
  DateTime? _fromApplied;
  DateTime? _toApplied;
  // tool filter mode: checked = show only this tool, unchecked = hide it
  bool _includeTool = true;
  bool _toolExcludeApplied = false;

  final List<dynamic> _rows = [];
  final ScrollController _scroll = ScrollController();
  bool _loading = false;
  bool _done = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _scroll.addListener(() {
      if (_scroll.position.extentAfter < 400 && !_loading && !_done) {
        _loadMore();
      }
    });
    _reload();
  }

  @override
  void dispose() {
    _toolCtrl.dispose();
    _userCtrl.dispose();
    _searchCtrl.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _reload() async {
    _toolApplied = _toolCtrl.text.trim();
    _userApplied = _userCtrl.text.trim();
    _toolExcludeApplied = !_includeTool;
    _fromApplied = _from;
    _toApplied = _to;
    _rows.clear();
    _done = false;
    _error = null;
    await _fetch();
  }

  Future<void> _loadMore() async {
    if (_done || _loading) return;
    await _fetch();
  }

  Future<void> _fetch() async {
    setState(() => _loading = true);
    try {
      final api = widget.controller.api;
      if (api == null) throw ApiException(t('notConnected'));
      final fromIso = _fromApplied == null ? null : _fromApplied!.toUtc().toIso8601String();
      // "to" covers the whole picked day — 23:59:59.999
      final toIso = _toApplied == null
          ? null
          : _toApplied!.add(const Duration(hours: 23, minutes: 59, seconds: 59)).toUtc().toIso8601String();
      final batch = await api.audit(
        user: _userApplied,
        tool: _toolApplied,
        toolExclude: _toolExcludeApplied,
        from: fromIso,
        to: toIso,
        limit: _page,
        offset: _rows.length,
      );
      setState(() {
        _rows.addAll(batch);
        if (batch.length < _page) _done = true;
        _error = null;
      });
    } catch (e) {
      setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  /// Free-text search over tool + the stored JSON (args/result) — the
  /// server filters are exact matches, this one is the fuzzy layer.
  bool _matchesSearch(Map row) {
    final q = _searchCtrl.text.trim().toLowerCase();
    if (q.isEmpty) return true;
    final tool = '${row['tool'] ?? ''}';
    final args = jsonEncode(row['args'] ?? {}).toLowerCase();
    final result = jsonEncode(row['result'] ?? {}).toLowerCase();
    final username = '${row['username'] ?? ''}'.toLowerCase();
    return tool.toLowerCase().contains(q) ||
        args.contains(q) ||
        result.contains(q) ||
        username.contains(q);
  }

  Future<void> _pickDate({required bool from}) async {
    final now = DateTime.now();
    final initial = (from ? _from : _to) ?? now.subtract(const Duration(days: 7));
    final picked = await showDatePicker(
      context: context,
      initialDate: initial,
      firstDate: DateTime(now.year - 5),
      lastDate: now,
    );
    if (picked != null) setState(() => from ? _from = picked : _to = picked);
  }

  void _clearDates() => setState(() {
        _from = null;
        _to = null;
      });

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(t('auditTitle'))),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
            child: Row(
              children: [
                Expanded(
                  flex: 2,
                  child: TextField(
                    controller: _toolCtrl,
                    decoration: InputDecoration(
                      isDense: true,
                      prefixIcon: const Icon(Icons.category_outlined, size: 18),
                      hintText: _includeTool ? t('auditFilterTool') : t('auditExcludeTool'),
                      border: const OutlineInputBorder(),
                    ),
                    onSubmitted: (_) => _reload(),
                  ),
                ),
                const SizedBox(width: 8),
                // ticked = show only this tool, unticked = hide it
                Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    SizedBox(
                      height: 20,
                      child: Checkbox(
                        value: _includeTool,
                        onChanged: (v) => setState(() => _includeTool = v ?? true),
                        visualDensity: VisualDensity.compact,
                      ),
                    ),
                    Text(
                      _includeTool ? t('auditInclude') : t('auditExclude'),
                      style: const TextStyle(fontSize: 9, color: Colors.grey),
                    ),
                  ],
                ),
                const SizedBox(width: 4),
                Expanded(
                  child: TextField(
                    controller: _userCtrl,
                    decoration: InputDecoration(
                      isDense: true,
                      prefixIcon: const Icon(Icons.person_outline, size: 18),
                      hintText: t('auditFilterUser'),
                      border: const OutlineInputBorder(),
                    ),
                    onSubmitted: (_) => _reload(),
                  ),
                ),
                const SizedBox(width: 8),
                ShadButton(
                  onPressed: _loading ? null : () => _reload(),
                  child: Text(t('auditApply')),
                ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
            child: Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _searchCtrl,
                    onChanged: (_) => setState(() {}),
                    decoration: InputDecoration(
                      isDense: true,
                      prefixIcon: const Icon(Icons.search, size: 18),
                      hintText: t('auditSearch'),
                      border: const OutlineInputBorder(),
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                _DateChip(label: t('auditFrom'), value: _from, onTap: () => _pickDate(from: true)),
                const SizedBox(width: 4),
                _DateChip(label: t('auditTo'), value: _to, onTap: () => _pickDate(from: false)),
                if (_from != null || _to != null)
                  IconButton(
                    onPressed: _clearDates,
                    icon: const Icon(Icons.clear, size: 18),
                    tooltip: t('auditClear'),
                  ),
              ],
            ),
          ),
          Expanded(
            child: _error != null
                ? Center(
                    child: Padding(
                      padding: const EdgeInsets.all(24),
                      child: Text(_error!, textAlign: TextAlign.center, style: const TextStyle(color: Colors.red)),
                    ),
                  )
                : _buildList(),
          ),
        ],
      ),
    );
  }

  Widget _buildList() {
    final visible = _rows.where((r) => r is Map && _matchesSearch(r.cast<String, dynamic>())).toList();
    if (visible.isEmpty && !_loading && _done) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Text(t('auditEmpty'), textAlign: TextAlign.center, style: const TextStyle(color: Colors.grey)),
        ),
      );
    }
    return ListView.builder(
      controller: _scroll,
      padding: const EdgeInsets.symmetric(vertical: 8),
      itemCount: visible.length + (_done ? 0 : 1),
      itemBuilder: (context, i) {
        if (i >= visible.length) {
          return const Padding(
            padding: EdgeInsets.all(16),
            child: Center(child: SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2))),
          );
        }
        return _AuditTile(row: visible[i].cast<String, dynamic>());
      },
    );
  }
}

/// From/To date fields — same size as the filter inputs (fixed height with
/// the matching outline), empty value shows the placeholder only.
class _DateChip extends StatelessWidget {
  final String label;
  final DateTime? value;
  final VoidCallback onTap;

  const _DateChip({required this.label, required this.value, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final text = value == null ? label : DateFormat('dd.MM.yy').format(value!);
    return SizedBox(
      width: 108,
      height: 40,
      child: OutlinedButton(
        onPressed: onTap,
        style: OutlinedButton.styleFrom(
          padding: const EdgeInsets.symmetric(horizontal: 6),
          textStyle: const TextStyle(fontSize: 12),
        ),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(Icons.calendar_month, size: 14, color: value == null ? Colors.grey : null),
            const SizedBox(width: 4),
            Flexible(
              child: Text(
                text,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 12, color: value == null ? Colors.grey : null),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// One collapsible audit entry: time · tool · outcome on the title row;
/// expanded — user, request args, response, duration.
class _AuditTile extends StatelessWidget {
  final Map<String, dynamic> row;

  const _AuditTile({required this.row});

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final ts = DateTime.tryParse('${row['ts'] ?? ''}')?.toLocal();
    final hh = ts == null ? '' : '${ts.day}.${ts.month}.${ts.year} '
        '${ts.hour.toString().padLeft(2, '0')}:${ts.minute.toString().padLeft(2, '0')}:${ts.second.toString().padLeft(2, '0')}';
    final ok = row['success'] == true;
    final pretty = (Object? v) => const JsonEncoder.withIndent('  ').convert(v);
    return Card(
      margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 3),
      child: Theme(
        data: Theme.of(context).copyWith(dividerColor: Colors.transparent),
        child: ExpansionTile(
          tilePadding: const EdgeInsets.symmetric(horizontal: 12),
          childrenPadding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
          title: Row(
            children: [
              Expanded(
                child: Text(
                  '${row['tool'] ?? '?'}  ·  $hh',
                  style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              const SizedBox(width: 8),
              Icon(
                ok ? Icons.check_circle : Icons.error,
                size: 16,
                color: ok ? Colors.green.shade600 : scheme.error,
              ),
            ],
          ),
          subtitle: Row(
            children: [
              Expanded(
                child: Text(
                  '${row['username'] ?? '—'} (${row['role'] ?? '?'})'
                  '${row['durationMs'] != null ? ' · ${row['durationMs']} ms' : ''}',
                  style: const TextStyle(fontSize: 12, color: Colors.grey),
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            ],
          ),
          children: [
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: Text(t('auditArgs'), style: const TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: Colors.grey)),
            ),
            const SizedBox(height: 2),
            _MonoBox(text: pretty(row['args'])),
            const SizedBox(height: 8),
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: Text(t('auditResult'), style: const TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: Colors.grey)),
            ),
            const SizedBox(height: 2),
            _MonoBox(
              text: row['error'] != null ? '${row['error']}' : pretty(row['result']),
            ),
          ],
        ),
      ),
    );
  }
}

/// Pre-wrapped monospace JSON/error block inside an expanded tile.
class _MonoBox extends StatelessWidget {
  final String text;

  const _MonoBox({required this.text});

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(8),
      decoration: BoxDecoration(
        color: Theme.of(context).colorScheme.surfaceContainerHighest.withValues(alpha: 0.5),
        borderRadius: BorderRadius.circular(8),
      ),
      child: SelectableText(
        text,
        style: const TextStyle(fontFamily: 'monospace', fontSize: 11),
      ),
    );
  }
}
