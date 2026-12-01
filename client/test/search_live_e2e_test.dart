// END-TO-END: a LIVE turn arrives mid-search (the home pushes a reply while
// the user steps through matches). The stored hit indices must re-anchor:
// every step still shows the SAME nth occurrence, and the bottom-chase must
// never yank the view to the latest message during a search.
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
  testWidgets('live turn mid-search: hits re-anchor, stepping stays truthful', (tester) async {
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 3.0;
    addTearDown(tester.view.reset);
    final now = DateTime.now().toIso8601String();
    final turns = <Map<String, dynamic>>[
      for (var i = 0; i < 10; i++)
        {'mine': true, 'text': 'наполнитель номер $i', 'at': now, 'house': _house, 'kind': 'chat'},
      // four consecutive hits near the end
      for (var i = 10; i <= 13; i++)
        {'mine': true, 'text': 'вопрос времени $i', 'at': now, 'house': _house, 'kind': 'chat'},
      {'mine': false, 'text': 'финальный ответ', 'at': now, 'house': _house, 'kind': 'chat'},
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
    await _assertVisible(tester, 'вопрос времени 10');

    // a LIVE turn arrives while the search is open
    controller.sessions.first.turns.add(ChatTurn(
      mine: false,
      text: 'свежий ответ после поиска',
      at: DateTime.now(),
      house: _house,
    ));
    controller.notifyListeners();
    await tester.pumpAndSettle(const Duration(seconds: 1));

    // step through ALL FOUR hits — each must still be its own message
    for (final i in [11, 12, 13]) {
      await tester.tap(find.byTooltip('Next match'));
      await tester.pumpAndSettle(const Duration(seconds: 3));
      await _assertVisible(tester, 'вопрос времени $i');
    }
    // the counter reflects the re-anchored hits (still 4 matches)
    expect(find.text('4/4'), findsOneWidget);
  });
}
