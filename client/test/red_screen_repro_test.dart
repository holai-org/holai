// Reproduction tests for the red screens reported on 2026-11-18:
//  1. "Null check operator used on a null value" on the FIRST voice
//     exchange in an empty feed (reply-bubble row layout + grouped slivers)
//  2. the date headers stacking instead of replacing each other
// Pumps HomeScreen with a controller pre-loaded (via mock SharedPreferences)
// with a profile + sessions; any build/layout exception FAILS the test with
// the full stack.
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:holai_client/i18n.dart';
import 'package:holai_client/screens/home_screen.dart';
import 'package:holai_client/state/app.dart';
import 'package:shadcn_ui/shadcn_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

const _house = 'http://192.168.1.218:8080';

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

void main() {
  testWidgets('first voice exchange renders without errors', (tester) async {
    final now = DateTime.now().toIso8601String();
    final controller = await _controllerLoaded([
      {
        'id': 's1',
        'house': _house,
        'startedAt': now,
        'turns': [
          {
            'mine': true,
            'text': 'what time is it?',
            'at': now,
            'house': _house,
            'kind': 'chat',
          },
          {
            'mine': false,
            'text': 'It is 5:44 am.',
            'tool': 'orbit',
            'agent': 'openrouter/nvidia/…',
            'at': now,
            'house': _house,
            'kind': 'chat',
          },
        ],
      },
    ]);
    expect(controller.history.length, 2);
    await tester.pumpWidget(_appWith(controller));
    await tester.pumpAndSettle(const Duration(seconds: 1));
    expect(find.text('It is 5:44 am.'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('every card kind lays out (long reply, notify, dictation)',
      (tester) async {
    final now = DateTime.now().toIso8601String();
    final controller = await _controllerLoaded([
      {
        'id': 's1',
        'house': _house,
        'startedAt': now,
        'turns': [
          {
            'mine': false,
            'text': 'A long reply line ' * 6,
            'tool': 'orbit',
            'agent': 'openrouter/nvidia/…',
            'at': now,
            'house': _house,
            'kind': 'chat',
          },
          {
            'mine': false,
            'text': 'Person detected at the door',
            'at': now,
            'house': _house,
            'kind': 'notify',
          },
          {
            'mine': false,
            'text': 'dictated text here',
            'at': now,
            'house': _house,
            'kind': 'dictation',
            'args': {'minutes': 2, 'target': 'message', 'audioId': 'm1'},
          },
        ],
      },
    ]);
    await tester.pumpWidget(_appWith(controller));
    await tester.pumpAndSettle(const Duration(seconds: 1));
    // the feed is bottom-anchored and lazily built — with a small test
    // viewport only the last card is on screen; the assertion that matters
    // is that NO layout exception fired for any card kind
    expect(tester.takeException(), isNull);
  });

  testWidgets('multi-day feed: only the in-view date header shows, no crash',
      (tester) async {
    String iso(int daysAgo) =>
        DateTime.now().subtract(Duration(days: daysAgo)).toIso8601String();
    final controller = await _controllerLoaded([
      {
        'id': 's1',
        'house': _house,
        'startedAt': iso(8),
        'turns': [
          for (final d in [8, 7, 6, 3, 0]) ...[
            {
              'mine': true,
              'text': 'question from $d days ago',
              'at': iso(d),
              'house': _house,
              'kind': 'chat',
            },
            {
              'mine': false,
              'text': 'answer from $d days ago',
              'at': iso(d),
              'house': _house,
              'kind': 'chat',
            },
          ],
        ],
      },
    ]);
    // phone-like logical size (360×800): the whole Today group fits, so the
    // pinned header of the in-view group must be the only one rendered
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 3.0;
    addTearDown(tester.view.reset);
    // the bottom-anchor runs on a rebuild with an attached scroll view —
    // (on the device a fresh exchange supplies that; in the test, ping it)
    controller.notifyListeners();
    await tester.pumpWidget(_appWith(controller));
    await tester.pumpAndSettle(const Duration(seconds: 1));
    expect(tester.takeException(), isNull);
    expect(find.text('Today'), findsOneWidget);
    expect(find.text('10.11.2026'), findsNothing);
  });
}
