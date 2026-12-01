// END-TO-END search stepping test on the REAL HomeScreen feed: three
// consecutive recent messages each contain the query (the reported
// scenario) — stepping DOWN must show each one in the chat view in order.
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
  testWidgets('stepping through 3 same-screen hits shows each in the chat view', (tester) async {
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 3.0;
    addTearDown(tester.view.reset);
    final now = DateTime.now().toIso8601String();
    final turns = <Map<String, dynamic>>[
      // filler before the hit run
      for (var i = 0; i < 19; i++) ...[
        {'mine': true, 'text': 'наполнитель номер $i', 'at': now, 'house': _house, 'kind': 'chat'},
      ],
      // FOUR consecutive hits — the reported scenario
      for (var i = 19; i <= 22; i++) ...[
        {'mine': true, 'text': 'вопрос времени $i', 'at': now, 'house': _house, 'kind': 'chat'},
      ],
      // filler after
      {'mine': false, 'text': 'финальный ответ', 'at': now, 'house': _house, 'kind': 'chat'},
    ];
    final controller = await _controllerLoaded([
      {'id': 's1', 'house': _house, 'startedAt': now, 'turns': turns},
    ]);
    expect(controller.history.length, 24);
    await tester.pumpWidget(_appWith(controller));
    await tester.pumpAndSettle(const Duration(seconds: 1));

    // open search from the app bar and type the query
    await tester.tap(find.byTooltip('Search messages'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'времени');
    await tester.pump();
    // submit → jump to the first hit
    await tester.testTextInput.receiveAction(TextInputAction.search);
    await tester.pumpAndSettle(const Duration(seconds: 2));

    // step DOWN three times — each press must leave ITS message fully
    // visible in the chat view (already-visible hits just light up: the
    // minimal-scroll rule never jumps to a later occurrence)
    for (final i in [20, 21, 22]) {
      await tester.tap(find.byTooltip('Next match'));
      await tester.pumpAndSettle(const Duration(seconds: 2));
      final feed = tester.getRect(find.byType(CustomScrollView));
      final hit = tester.getRect(find.textContaining('вопрос времени $i'));
      expect(hit.top, greaterThan(feed.top + 40),
          reason: 'hit $i below the search bar');
      expect(hit.bottom, lessThan(feed.bottom - 8),
          reason: 'hit $i above the bottom edge');
    }
    // and the counter walked to the last of the run
    expect(find.text('4/4'), findsOneWidget);
  });
}
