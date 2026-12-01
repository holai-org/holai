// END-TO-END search edge cases on the REAL HomeScreen feed:
//  1. no submit — typing then pressing the DOWN arrow directly
//  2. hits in OLD turns above the rendered window (200-turn chat)
// Each step must show the active message inside the chat view.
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

Future<void> _assertVisible(WidgetTester tester, String text) async {
  final feed = tester.getRect(find.byType(CustomScrollView));
  final hit = tester.getRect(find.text(text));
  expect(hit.top, greaterThan(feed.top + 40), reason: '$text below the search bar');
  expect(hit.bottom, lessThan(feed.bottom - 8), reason: '$text above the bottom edge');
}

void main() {
  testWidgets('arrow without submit: first DOWN lands on the topmost hit, then walks', (tester) async {
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 3.0;
    addTearDown(tester.view.reset);
    final now = DateTime.now().toIso8601String();
    final turns = <Map<String, dynamic>>[
      for (var i = 0; i < 10; i++)
        {'mine': true, 'text': 'наполнитель номер $i', 'at': now, 'house': _house, 'kind': 'chat'},
      for (var i = 10; i <= 13; i++)
        {'mine': true, 'text': 'вопрос времени $i', 'at': now, 'house': _house, 'kind': 'chat'},
      for (var i = 14; i < 20; i++)
        {'mine': false, 'text': 'наполнитель номер $i', 'at': now, 'house': _house, 'kind': 'chat'},
    ];
    final controller = await _controllerLoaded([
      {'id': 's1', 'house': _house, 'startedAt': now, 'turns': turns},
    ]);
    await tester.pumpWidget(_appWith(controller));
    await tester.pumpAndSettle(const Duration(seconds: 1));

    await tester.tap(find.byTooltip('Search messages'));
    await tester.pumpAndSettle();
    // type but DO NOT submit — press the arrow directly
    await tester.enterText(find.byType(TextField), 'времени');
    await tester.pump();
    await tester.tap(find.byTooltip('Next match'));
    await tester.pumpAndSettle(const Duration(seconds: 2));
    await _assertVisible(tester, 'вопрос времени 10');

    for (final i in [11, 12, 13]) {
      await tester.tap(find.byTooltip('Next match'));
      await tester.pumpAndSettle(const Duration(seconds: 2));
      await _assertVisible(tester, 'вопрос времени $i');
    }
    expect(find.text('4/4'), findsOneWidget);
  });

  testWidgets('hits above the rendered window (200-turn chat) still show each step', (tester) async {
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 3.0;
    addTearDown(tester.view.reset);
    final now = DateTime.now().toIso8601String();
    final turns = <Map<String, dynamic>>[
      // OLD hits at turns 90-92 (above the latest-40 window)
      for (var i = 0; i < 90; i++)
        {'mine': true, 'text': 'старый наполнитель $i', 'at': now, 'house': _house, 'kind': 'chat'},
      for (var i = 90; i <= 92; i++)
        {'mine': true, 'text': 'старый вопрос времени $i', 'at': now, 'house': _house, 'kind': 'chat'},
      // recent filler — the window the feed opens with
      for (var i = 93; i < 200; i++)
        {'mine': false, 'text': 'новый наполнитель $i', 'at': now, 'house': _house, 'kind': 'chat'},
    ];
    final controller = await _controllerLoaded([
      {'id': 's1', 'house': _house, 'startedAt': now, 'turns': turns},
    ]);
    await tester.pumpWidget(_appWith(controller));
    await tester.pumpAndSettle(const Duration(seconds: 1));

    await tester.tap(find.byTooltip('Search messages'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'времени');
    await tester.pump();
    await tester.testTextInput.receiveAction(TextInputAction.search);
    await tester.pumpAndSettle(const Duration(seconds: 3));
    await _assertVisible(tester, 'старый вопрос времени 90');

    for (final i in [91, 92]) {
      await tester.tap(find.byTooltip('Next match'));
      await tester.pumpAndSettle(const Duration(seconds: 2));
      await _assertVisible(tester, 'старый вопрос времени $i');
    }
    expect(find.text('3/3'), findsOneWidget);
  });
}
