// END-TO-END: hits SPREAD across screens (not adjacent) — two FULL laps of
// arrow stepping. Every step must show its message in the chat view, on
// both laps (the reported bug: on the second lap the 2nd hit shows the 4th,
// or the view jumps to the latest message).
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
  final hit = tester.getRect(find.textContaining(text));
  expect(hit.top, greaterThan(feed.top + 40), reason: '$text below the search bar');
  expect(hit.bottom, lessThan(feed.bottom - 8), reason: '$text above the bottom edge');
}

void main() {
  testWidgets('spread hits, two laps: every step shows its message', (tester) async {
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 3.0;
    addTearDown(tester.view.reset);
    final now = DateTime.now().toIso8601String();
    final turns = <Map<String, dynamic>>[];
    for (var i = 0; i < 30; i++) {
      // realistic multi-line turns
      final filler = i % 4 == 0 ? ' долъше текста ' * 12 : ' короткий ' * 2;
      turns.add({
        'mine': i % 2 == 0,
        'text': 'запись номер $i$filler',
        'at': now,
        'house': _house,
        'kind': 'chat',
      });
    }
    // four hits spread across screens: turns 4, 9, 19, 27
    for (final i in [4, 9, 19, 27]) {
      turns[i] = {
        'mine': i % 2 == 0,
        'text': 'вопрос времени номер $i ' + ('пояснение ' * 10),
        'at': now,
        'house': _house,
        'kind': 'chat',
      };
    }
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
    await _assertVisible(tester, 'вопрос времени номер 4');

    // two full laps of DOWN-stepping
    for (var lap = 0; lap < 2; lap++) {
      for (final i in [9, 19, 27]) {
        await tester.tap(find.byTooltip('Next match'));
        await tester.pumpAndSettle(const Duration(seconds: 3));
        await _assertVisible(tester, 'вопрос времени номер $i');
      }
      // wrap-around back to the first hit
      await tester.tap(find.byTooltip('Next match'));
      await tester.pumpAndSettle(const Duration(seconds: 3));
      await _assertVisible(tester, 'вопрос времени номер 4');
    }
    expect(find.text('1/4'), findsOneWidget);
  });
}
