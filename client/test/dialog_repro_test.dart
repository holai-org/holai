// Repro: the house-delete confirm dialog renders only the dimmed barrier —
// no title/description/buttons visible on a phone-size surface.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

Future<void> _openDialog(WidgetTester tester) async {
  await tester.pumpWidget(
    ShadApp(
      home: Scaffold(
        body: Builder(
          builder: (context) => Center(
            child: ShadButton.outline(
              onPressed: () => showShadDialog<bool>(
                context: context,
                builder: (dialogContext) => ShadDialog(
                  title: const Text('Remove house'),
                  description: const Text('Forget this house?'),
                  actions: [
                    ShadButton.ghost(
                      onPressed: () => Navigator.pop(dialogContext, false),
                      child: const Text('Cancel'),
                    ),
                    ShadButton.destructive(
                      onPressed: () => Navigator.pop(dialogContext, true),
                      child: const Text('Remove'),
                    ),
                  ],
                  child: const SizedBox.shrink(),
                ),
              ),
              child: const Text('open'),
            ),
          ),
        ),
      ),
    ),
  );
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('confirm dialog shows title and buttons', (tester) async {
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 3.0;
    addTearDown(tester.view.reset);

    await _openDialog(tester);

    expect(find.text('Remove house'), findsOneWidget);
    expect(find.text('Cancel'), findsOneWidget);
    expect(find.text('Remove'), findsOneWidget);
  });
}
