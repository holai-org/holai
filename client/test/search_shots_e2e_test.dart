// END-TO-END replication of the reported screenshots: four question+reply
// pairs («Сколько сейчас времени?») spread across FOUR DAYS (real pinned
// date groups), realistic bubble heights. After every DOWN step the ACTIVE
// hit (the one with the SOLID amber marker) must be FULLY visible in the
// chat view — not hidden behind the search bar.
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:holai_client/i18n.dart';
import 'package:holai_client/screens/home_screen.dart';
import 'package:holai_client/state/app.dart';
import 'package:shadcn_ui/shadcn_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

const _house = 'http://192.168.1.218:8080';
const _amber = Color(0xFFFFC107);

Widget _appWith(AppController controller) => ShadApp.custom(
      themeMode: ThemeMode.light,
      theme: ShadThemeData(
        brightness: Brightness.light,
        colorScheme: const ShadSlateColorScheme.light(primary: Color(0xFF3949AB)),
        radius: const BorderRadius.all(Radius.circular(14)),
      ),
      appBuilder: (context) => MaterialApp(
        home: HomeScreen(controller: controller),
      ),
    );

Future<AppController> _controllerLoaded(List<Map<String, dynamic>> sessions) async {
  SharedPreferences.setMockInitialValues({
    'server_profiles': jsonEncode([
      {'url': _house, 'name': 'My home', 'color': '#5E35B1', 'token': 'x'},
    ]),
    'active_server': _house,
    'chat_sessions': jsonEncode(sessions),
  });
  setSystemLang('en');
  final controller = AppController();
  await controller.init();
  return controller;
}

/// The screen rect of the SOLID-amber (active) marker: the paragraph whose
/// span tree contains a fully opaque amber background.
Rect _activeMarkerRect(WidgetTester tester) {
  Rect? found;
  void walk(RenderObject node) {
    if (found != null) return;
    if (node is RenderParagraph) {
      final span = node.text;
      if (_hasSolidAmber(span)) {
        final tp = node.getTransformTo(null);
        found = MatrixUtils.transformRect(tp, node.paintBounds);
        return;
      }
    }
    node.visitChildren(walk);
  }

  walk(tester.renderObject(find.byType(CustomScrollView)));
  expect(found, isNotNull, reason: 'a solid (active) amber marker must exist');
  return found!;
}

bool _hasSolidAmber(InlineSpan span) {
  if (span is TextSpan) {
    final bg = span.style?.backgroundColor;
    if (bg != null && bg.value == _amber.value) return true;
    final kids = span.children;
    if (kids != null) {
      for (final k in kids) {
        if (_hasSolidAmber(k)) return true;
      }
    }
  }
  return false;
}

int _countSolid(WidgetTester tester) {
  var n = 0;
  void walk(RenderObject node) {
    if (node is RenderParagraph && _hasSolidAmber(node.text)) n++;
    node.visitChildren(walk);
  }

  walk(tester.renderObject(find.byType(CustomScrollView)));
  return n;
}

int _countAnyMarked(WidgetTester tester) {
  var n = 0;
  void walk(RenderObject node) {
    if (node is RenderParagraph) {
      final s = node.text;
      if (_hasMarked(s)) n++;
    }
    node.visitChildren(walk);
  }

  walk(tester.renderObject(find.byType(CustomScrollView)));
  return n;
}

List<Color> _bgColors(WidgetTester tester) {
  final out = <Color>[];
  void walk(RenderObject node) {
    if (node is RenderParagraph) {
      void collect(TextSpan span) {
        final bg = span.style?.backgroundColor;
        if (bg != null) {
          out.add(bg);
          final chain = <String>[];
          RenderObject? p = node;
          while (p != null) {
            chain.add(p.runtimeType.toString());
            p = p.parent;
          }
          var el = (node.debugCreator as dynamic)?.element as Element?;
          final echain = <String>[];
          var flat;
          if (el != null) {
            if (el.widget.runtimeType.toString() == '_Bubble') {
              flat = (el.widget as dynamic).flat;
            }
            el.visitAncestorElements((a) {
              echain.add(a.widget.runtimeType.toString());
              final w = a.widget;
              if (w.runtimeType.toString() == '_Bubble') {
                flat = (w as dynamic).flat;
              }
              return true;
            });
          }
          debugPrint('MARKED "${node.text.toPlainText()}" bg=${bg.value.toRadixString(16)} flat=$flat ECHAIN=${echain.take(10).join('<')}');
        }
        final kids = span.children;
        if (kids != null) {
          for (final k in kids) {
            if (k is TextSpan) collect(k);
          }
        }
      }
      final root = node.text;
      if (root is TextSpan) collect(root);
    }
    node.visitChildren(walk);
  }
  walk(tester.renderObject(find.byType(CustomScrollView)));
  return out;
}

bool _hasMarked(InlineSpan span) {
  if (span is TextSpan) {
    if (span.style?.backgroundColor != null) return true;
    final kids = span.children;
    if (kids != null) {
      for (final k in kids) {
        if (_hasMarked(k)) return true;
      }
    }
  }
  return false;
}

void _assertActiveVisible(WidgetTester tester) {
  final feed = tester.getRect(find.byType(CustomScrollView));
  final m = _activeMarkerRect(tester);
  expect(m.top, greaterThan(feed.top + 44),
      reason: 'the ACTIVE marker must be below the search bar '
          '(marker top ${m.top}, feed top ${feed.top})');
  expect(m.bottom, lessThan(feed.bottom - 8),
      reason: 'the ACTIVE marker must be above the bottom edge');
}

void main() {
  testWidgets('screenshots scenario: active hit visible after every step', (tester) async {
    tester.view.physicalSize = const Size(1080, 2560);
    tester.view.devicePixelRatio = 3.0;
    addTearDown(tester.view.reset);
    final now = DateTime.now();
    String iso(int daysAgo, int hour) => DateTime(
          now.year, now.month, now.day - daysAgo, hour, 50,
        ).toIso8601String();
    final turns = <Map<String, dynamic>>[
      // filler days before the hits
      for (var d = 8; d >= 5; d--) ...[
        {'mine': true, 'text': 'старое сообщение $d', 'at': iso(d, 12), 'house': _house, 'kind': 'chat'},
      ],
      // THE FOUR HITS: one question+reply pair per day (like the shots)
      for (final (d, h) in [(4, 2), (3, 5), (2, 2), (1, 5)]) ...[
        {'mine': true, 'text': 'Сколько сейчас времени?', 'at': iso(d, h), 'house': _house, 'kind': 'chat'},
        {
          'mine': false,
          'text': 'Сейчас 0$h:50.',
          'tool': 'orbit',
          'agent': 'openrouter/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
          'at': iso(d, h),
          'house': _house,
          'kind': 'chat',
        },
      ],
      // the tail
      {'mine': false, 'text': 'home event card text', 'at': iso(0, 9), 'house': _house, 'kind': 'notify'},
    ];
    final controller = await _controllerLoaded([
      {'id': 's1', 'house': _house, 'startedAt': iso(8, 12), 'turns': turns},
    ]);
    await tester.pumpWidget(_appWith(controller));
    await tester.pumpAndSettle(const Duration(seconds: 1));

    await tester.tap(find.byTooltip('Search messages'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'времени');
    await tester.pump();
    await tester.testTextInput.receiveAction(TextInputAction.search);
    await tester.pumpAndSettle(const Duration(seconds: 3));
    debugPrint('COUNTER=${find.text('1/4').evaluate().length} '
        'Qbuilt=${find.textContaining('Сколько сейчас времени?').evaluate().length} '
        'offset=${tester.state<ScrollableState>(find.byType(Scrollable).first).position.pixels.toStringAsFixed(1)} '
        'max=${tester.state<ScrollableState>(find.byType(Scrollable).first).position.maxScrollExtent.toStringAsFixed(1)}');
    debugPrint('SOLID=${_countSolid(tester)} ANYMARKED=${_countAnyMarked(tester)} BGS=${_bgColors(tester).map((c) => c.value.toRadixString(16)).toSet()}');
    _assertActiveVisible(tester); // 1/4

    for (var step = 0; step < 3; step++) {
      await tester.tap(find.byTooltip('Next match'));
      await tester.pumpAndSettle(const Duration(seconds: 3));
      _assertActiveVisible(tester); // 2/4, 3/4, 4/4
    }
  });
}
