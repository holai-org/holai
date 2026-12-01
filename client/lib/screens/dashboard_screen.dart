import 'dart:convert';

import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../i18n.dart';
import '../state/app.dart';

/// Dashboard (docs/client.md "Dashboard tab"): the second main page — the
/// same widget grid the admin SPA shows, fed by GET /dashboard/widgets. The
/// ARRANGEMENT is client-side only (this is the one place the phone
/// diverges from the admin): the first open adopts the server's saved
/// layout, after that the user edits their own — drag to reorder, tap the
/// size button to cycle a tile's spans, ✕ removes, the add sheet puts
/// widgets back. Everything persists locally per house
/// (`dash_layout:<homeId>` in SharedPreferences) and never touches the
/// server layout the admin uses.
///
/// Every tile is the plugin's own widget HTML (same pages the admin
/// embeds), loaded with `?token=` — the core's authenticate accepts it
/// exactly like the events WebSocket — and `?lang=` for the app language.
/// The dashboard-native core widgets are skipped. A direct home connection
/// is required: through the remote-access hub the browser pages cannot be
/// fetched, the tab shows an honest note.
class DashboardScreen extends StatefulWidget {
  final AppController controller;

  const DashboardScreen({super.key, required this.controller});

  @override
  State<DashboardScreen> createState() => _DashboardScreenState();
}

class _DashboardScreenState extends State<DashboardScreen> {
  /// The client-owned arrangement, in display order.
  List<_Tile> _tiles = const [];
  /// Widget declarations fetched from the core (drives the add sheet).
  Map<String, Map<String, dynamic>> _defs = const {};
  /// null = still loading, false = failed (message shown).
  bool? _ok;
  bool _editing = false;
  String _prefsKey = '';

  AppController get _c => widget.controller;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    if (_c.api == null) {
      setState(() => _ok = false);
      return;
    }
    _prefsKey = 'dash_layout:${_c.houseKey}';
    try {
      final defs = (await _c.api!.getJson('/dashboard/widgets')) as List<dynamic>;
      _defs = {
        for (final d in defs.whereType<Map>())
          '${d['plugin']}/${d['id']}': Map<String, dynamic>.from(d),
      };
      // the client layout wins; its first version is adopted from the
      // server layout (the arrangement the user already knows)
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_prefsKey);
      List<_Tile> tiles;
      if (raw != null) {
        tiles = [
          for (final i in (jsonDecode(raw) as List).whereType<Map>())
            if (_defs.containsKey('${i['plugin']}/${i['widget']}'))
              _Tile(
                plugin: i['plugin'] as String,
                id: i['widget'] as String,
                iid: (i['iid'] ?? '') as String,
                settings: i['s'] is Map ? Map<String, dynamic>.from(i['s'] as Map) : null,
                w: (i['w'] as num? ?? 1).toInt().clamp(1, 2),
                h: (i['h'] as num? ?? 1).toInt().clamp(1, 3),
                def: _defs['${i['plugin']}/${i['widget']}']!,
              ),
        ];
      } else {
        final layout = await _c.api!.getJson('/dashboard/layout');
        tiles = [
          for (final i in ((layout?['items']) as List<dynamic>? ?? const []).whereType<Map>())
            if (_defs.containsKey('${i['plugin']}/${i['widget']}'))
              _Tile(
                plugin: i['plugin'] as String,
                id: i['widget'] as String,
                iid: (i['iid'] ?? '') as String,
                settings: i['s'] is Map ? Map<String, dynamic>.from(i['s'] as Map) : null,
                w: (i['w'] as num? ?? 1).toInt().clamp(1, 2),
                h: (i['h'] as num? ?? 1).toInt().clamp(1, 3),
                def: _defs['${i['plugin']}/${i['widget']}']!,
              ),
        ];
      }
      if (!mounted) return;
      setState(() {
        _tiles = tiles;
        _ok = true;
      });
    } catch (e) {
      if (mounted) setState(() => _ok = false);
    }
  }

  /// Persists the arrangement locally (client-side only — the admin's
  /// server layout stays untouched).
  Future<void> _save() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(
      _prefsKey,
      jsonEncode([
        for (final t in _tiles)
          {
            'plugin': t.plugin,
            'widget': t.id,
            'iid': t.iid,
            if (t.settings != null) 's': t.settings,
            'w': t.w,
            'h': t.h,
          },
      ]),
    );
  }

  /// Widget page URL: the plugin's own HTML with the session token (the
  /// core accepts `?token=` on every authenticated route), the app language
  /// (?lang= — a foreign WebView has no localStorage) and the tile's saved
  /// settings — exactly what the admin iframe `?s=` contract does. The
  /// separator must respect entries that already carry a query
  /// (tuya's runtime hook puts `?dev=<id>` into the entry itself).
  Uri _tileUrl(_Tile tile) {
    final def = tile.def;
    final base = _c.serverUrl ?? '';
    final entry = def['entry'].toString();
    var url = '$base/plugins-ui/${tile.plugin}/$entry'
        '${entry.contains('?') ? '&' : '?'}token=${Uri.encodeComponent(_c.token ?? '')}';
    url += '&lang=${Uri.encodeComponent(uiLang)}';
    if (tile.settings != null && tile.settings!.isNotEmpty) {
      url += '&s=${Uri.encodeComponent(jsonEncode(tile.settings))}';
    }
    return Uri.parse(url);
  }

  /// Tile height follows the tile's row span, compacted for the phone: a
  /// half-width card needs far less vertical space than a desktop column.
  double _tileHeight(_Tile tile) => (150.0 + (tile.h - 1) * 120.0).clamp(150.0, 520.0);

  /// The phone layout mirrors the desktop grid on TWO columns: a tile with
  /// a 2-column span takes the full width, single-column tiles pair up
  /// two per row (a trailing unpaired one keeps its half width).
  List<Widget> _rows(ColorScheme scheme) {
    final rows = <List<_Tile>>[];
    for (final tile in _tiles) {
      if (tile.w >= 2) {
        rows.add([tile]);
        continue;
      }
      final last = rows.isNotEmpty ? rows.last : null;
      if (last != null && last.length == 1 && last[0].w == 1) {
        last.add(tile);
      } else {
        rows.add([tile]);
      }
    }
    return [
      for (final row in rows)
        if (row.length == 1 && row[0].w >= 2)
          _TileCard(
            key: ValueKey(row[0].iid),
            tile: row[0],
            url: _tileUrl(row[0]),
            height: _tileHeight(row[0]),
            scheme: scheme,
          )
        else
          // single-column pair (or a lone half-width tile)
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              for (final tile in row)
                Expanded(
                  child: _TileCard(
                    key: ValueKey(tile.iid),
                    tile: tile,
                    url: _tileUrl(tile),
                    height: row.map(_tileHeight).reduce((a, b) => a > b ? a : b),
                    scheme: scheme,
                  ),
                ),
              // pad the empty half of an unpaired single tile
              if (row.length == 1) const Spacer(),
            ],
          ),
    ];
  }

  // ---- edit mode ---------------------------------------------------------

  void _cycleSize(_Tile tile) {
    // width cycles 1 ⇄ 2 (the phone grid has two columns), height walks
    // 1 → 2 → 3 → 1; both clamped by the widget's declared maximum
    final maxW = (((tile.def['max'] as List? ?? const [2, 2])[0]) as num).toInt().clamp(1, 2);
    final maxH = (((tile.def['max'] as List? ?? const [2, 2])[1]) as num).toInt().clamp(1, 3);
    setState(() {
      if (tile.w < maxW) {
        tile.w += 1;
      } else if (tile.h < maxH) {
        tile.w = 1;
        tile.h += 1;
      } else {
        tile.w = 1;
        tile.h = 1;
      }
    });
    _save();
  }

  void _remove(_Tile tile) {
    setState(() => _tiles = [..._tiles]..remove(tile));
    _save();
  }

  void _reorder(int oldIndex, int newIndex) {
    setState(() {
      final idx = newIndex > oldIndex ? newIndex - 1 : newIndex;
      final t = _tiles.removeAt(oldIndex);
      _tiles.insert(idx, t);
    });
    _save();
  }

  Future<void> _addWidget() async {
    final placed = _tiles.map((t) => '${t.plugin}/${t.id}').toSet();
    final available = [
      for (final e in _defs.entries)
        if (!placed.contains(e.key)) e,
    ];
    if (!mounted) return;
    final picked = await showModalBottomSheet<Map<String, dynamic>>(
      context: context,
      builder: (context) => SafeArea(
        child: available.isEmpty
            ? Padding(
                padding: const EdgeInsets.all(24),
                child: Text(t('dashNoAdd'), textAlign: TextAlign.center),
              )
            : ListView(
                shrinkWrap: true,
                children: [
                  for (final e in available)
                    ListTile(
                      title: Text((e.value['title'] ?? e.key).toString()),
                      subtitle: Text(e.key, style: const TextStyle(fontSize: 11)),
                      onTap: () => Navigator.pop(context, e.value),
                    ),
                ],
              ),
      ),
    );
    if (picked == null) return;
    final size = picked['size'] as List? ?? const [1, 1];
    setState(() {
      _tiles = [
        ..._tiles,
        _Tile(
          plugin: picked['plugin'] as String,
          id: picked['id'] as String,
          iid: 'm${DateTime.now().microsecondsSinceEpoch}',
          settings: null,
          w: ((size[0] as num).toInt()).clamp(1, 2),
          h: ((size[1] as num).toInt()).clamp(1, 3),
          def: picked,
        ),
      ];
    });
    _save();
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    // readable ink of the house-colored background, computed the same way
    // the home screen does it (the tile hints sit directly on that color)
    final bg = _c.homeColor ?? scheme.primaryContainer;
    final hintInk =
        bg.computeLuminance() > 0.55 ? Colors.black.withValues(alpha: 0.60) : Colors.white.withValues(alpha: 0.72);
    // the tiles are plain browser pages loaded from the home — through the
    // remote-access hub (encrypted WS frames) they cannot be fetched
    if (_c.api?.tunnel != null) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 24),
          child: Text(
            t('dashNeedsDirect'),
            textAlign: TextAlign.center,
            style: TextStyle(color: hintInk, fontSize: 13.5, height: 1.5),
          ),
        ),
      );
    }
    if (_ok == null) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 24),
          child: Text(
            t('dashLoading'),
            textAlign: TextAlign.center,
            style: TextStyle(color: hintInk, fontSize: 13.5),
          ),
        ),
      );
    }
    if (_ok == false) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 24),
          child: Text(
            t('dashLoadFailed'),
            textAlign: TextAlign.center,
            style: TextStyle(color: hintInk, fontSize: 13.5, height: 1.5),
          ),
        ),
      );
    }
    if (_editing) {
      return _buildEditor(scheme);
    }
    if (_tiles.isEmpty) {
      return Stack(
        children: [
          Center(
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 24),
              child: Text(
                t('dashEmpty'),
                textAlign: TextAlign.center,
                style: TextStyle(color: hintInk, fontSize: 13.5, height: 1.5),
              ),
            ),
          ),
          _editButton(scheme),
        ],
      );
    }
    return Stack(
      children: [
        RefreshIndicator(
          onRefresh: () async => _load(),
          child: ListView(
            // extra room after the last card: the edit button floats
            // static over the bottom and must not cover content
            padding: const EdgeInsets.fromLTRB(6, 8, 6, 80),
            children: _rows(scheme),
          ),
        ),
        _editButton(scheme),
      ],
    );
  }

  /// The layout editor: a flat reorderable list — the burger handle drags a
  /// tile, the size button cycles its spans (1×1 → ½×1 → full → tall …), ✕
  /// removes it, the add sheet appends fresh widgets. Saving is local and
  /// instant (every action persists), the paired view-mode grid applies
  /// the spans the moment editing ends. The editor cards are WHITE in both
  /// themes so the editing surface reads clearly over the house color.
  Widget _buildEditor(ColorScheme scheme) {
    const ink = Color(0xFF18181B); // dark ink on the white editing cards
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(10, 6, 10, 2),
          child: Card(
            color: Colors.white,
            elevation: 2,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(4, 2, 4, 2),
              child: Row(
                children: [
                  Expanded(
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                      child: Text(
                        t('dashEditTitle'),
                        style: const TextStyle(color: ink, fontSize: 13, fontWeight: FontWeight.w600),
                      ),
                    ),
                  ),
                  FilledButton(
                    onPressed: () => setState(() => _editing = false),
                    style: FilledButton.styleFrom(
                      visualDensity: VisualDensity.compact,
                      backgroundColor: ink,
                      foregroundColor: Colors.white,
                    ),
                    child: Text(t('dashDone')),
                  ),
                ],
              ),
            ),
          ),
        ),
        Expanded(
          child: ReorderableListView.builder(
            // the drag is the burger handle BEFORE the name — the visible
            // cue that the order can be changed
            buildDefaultDragHandles: false,
            padding: const EdgeInsets.fromLTRB(6, 4, 6, 24),
            itemCount: _tiles.length + 1, // + the add tile
            onReorder: (oldI, newI) {
              if (oldI < _tiles.length && newI <= _tiles.length) _reorder(oldI, newI > oldI ? newI - 1 : newI);
            },
            itemBuilder: (context, i) {
              if (i == _tiles.length) {
                return Card(
                  key: const ValueKey('#add'),
                  color: Colors.white,
                  margin: const EdgeInsets.only(bottom: 8),
                  child: ListTile(
                    leading: const Icon(Icons.add, color: Colors.grey),
                    title: Text(t('dashAdd'), style: const TextStyle(color: ink)),
                    onTap: _addWidget,
                  ),
                );
              }
              final tile = _tiles[i];
              return Card(
                key: ValueKey(tile.iid),
                color: Colors.white,
                margin: const EdgeInsets.only(bottom: 8),
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(0, 8, 4, 6),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      // row 1: the title alone, full width — long names no
                      // longer wrap next to the action buttons
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 12),
                        child: Text(
                          (tile.def['title'] ?? tile.id).toString(),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(color: ink, fontWeight: FontWeight.w600, fontSize: 13),
                        ),
                      ),
                      // row 2: burger handle + device name + size/remove
                      Row(
                        children: [
                          ReorderableDragStartListener(
                            index: i,
                            child: const Padding(
                              padding: EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                              child: Icon(Icons.drag_indicator, color: Colors.grey, size: 20),
                            ),
                          ),
                          Expanded(
                            child: Text(
                              '${tile.plugin}/${tile.id} · ${tile.w}×${tile.h}',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(color: Colors.grey, fontSize: 11),
                            ),
                          ),
                          IconButton(
                            onPressed: () => _cycleSize(tile),
                            icon: const Icon(Icons.aspect_ratio, color: Colors.grey, size: 20),
                            tooltip: t('dashSpan'),
                            visualDensity: VisualDensity.compact,
                          ),
                          IconButton(
                            onPressed: () => _remove(tile),
                            icon: const Icon(Icons.close, color: Colors.grey, size: 20),
                            tooltip: t('dashRemove'),
                            visualDensity: VisualDensity.compact,
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              );
             },
           ),
         ),
       ],
     );
   }

  Widget _editButton(ColorScheme scheme) {
    // static (non-scrolling) center-bottom float
    return Positioned(
      left: 0,
      right: 0,
      bottom: 12,
      child: Center(
        child: FloatingActionButton(
          heroTag: 'dashEdit',
          onPressed: () => setState(() => _editing = true),
          backgroundColor: scheme.surface,
          foregroundColor: scheme.onSurface,
          elevation: 3,
          child: const Icon(Icons.tune, size: 22),
        ),
      ),
    );
  }
}

/// One arranged tile: the widget plus its CLIENT-side spans (w is the
/// phone's 2-column layout, h the row height) and settings.
class _Tile {
  final String plugin;
  final String id;
  final String iid;
  final Map<String, dynamic>? settings;
  final Map<String, dynamic> def;
  int w;
  int h;

  _Tile({
    required this.plugin,
    required this.id,
    required this.iid,
    required this.settings,
    required this.w,
    required this.h,
    required this.def,
  });
}

/// One widget card: the plugin's own widget page. On mobile it loads inside
/// a WebView; on the Flutter-web build (no WebView implementation) the card
/// shows an honest note instead.
class _TileCard extends StatefulWidget {
  final _Tile tile;
  final Uri url;
  final double height;
  final ColorScheme scheme;

  const _TileCard({
    super.key,
    required this.tile,
    required this.url,
    required this.height,
    required this.scheme,
  });

  @override
  State<_TileCard> createState() => _TileCardState();
}

class _TileCardState extends State<_TileCard> {
  late final WebViewController _web;

  @override
  void initState() {
    super.initState();
    if (!kIsWeb) {
      _web = WebViewController()
        ..setJavaScriptMode(JavaScriptMode.unrestricted)
        ..loadRequest(widget.url);
    }
  }

  @override
  Widget build(BuildContext context) {
    final def = widget.tile.def;
    return Padding(
      padding: const EdgeInsets.fromLTRB(4, 0, 4, 10),
      child: Card(
        elevation: 1,
        clipBehavior: Clip.antiAlias,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
              child: Text(
                (def['title'] ?? widget.tile.id).toString(),
                style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13),
              ),
            ),
            SizedBox(
              height: widget.height,
              child: kIsWeb
                  ? Center(
                      child: Padding(
                        padding: const EdgeInsets.all(16),
                        child: Text(
                          t('dashWebViewUnsupported'),
                          textAlign: TextAlign.center,
                          style: const TextStyle(fontSize: 12.5),
                        ),
                      ),
                    )
                  : WebViewWidget(controller: _web),
            ),
          ],
        ),
      ),
    );
  }
}
