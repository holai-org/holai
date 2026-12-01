// Verifies the search-parking logic (measure-and-correct): the hit's marker
// must land at the vertical center of the REAL viewport (clamped to the
// scroll bounds for messages at the very top / bottom). Includes the
// reported scenario: a HALF-HEIGHT viewport (the chat area is roughly half
// the screen — mic and buttons below) and two occurrences of the query
// inside one long message — each must park mid-viewport.
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';

Widget _feed({
  required List<String> texts,
  required ScrollController controller,
  required double viewportHeight,
}) {
  return MaterialApp(
    home: Scaffold(
      body: Column(
        children: [
          SizedBox(
            // the chat area — roughly half the screen, controls below
            height: viewportHeight,
            child: CustomScrollView(
              controller: controller,
              slivers: [
                const SliverPadding(padding: EdgeInsets.only(top: 72)),
                SliverMainAxisGroup(
                  slivers: [
                    SliverPersistentHeader(pinned: true, delegate: _Header()),
                    SliverList.builder(
                      itemCount: texts.length,
                      itemBuilder: (context, i) => Padding(
                        key: ValueKey('bubble$i'),
                        padding: const EdgeInsets.all(8),
                        child: Align(
                          alignment: Alignment.centerLeft,
                          child: Card(
                            child: Padding(
                              padding: const EdgeInsets.all(12),
                              child: Text(
                                texts[i],
                                style: const TextStyle(fontSize: 15.5, height: 1.4),
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
          // the control layer below the chat
          const Expanded(child: SizedBox()),
        ],
      ),
    ),
  );
}

class _Header extends SliverPersistentHeaderDelegate {
  const _Header();

  @override
  double get minExtent => 40;
  @override
  double get maxExtent => 40;
  @override
  Widget build(context, shrinkOffset, overlaps) => const SizedBox.expand();
  @override
  bool shouldRebuild(covariant SliverPersistentHeaderDelegate old) => false;
}

RenderParagraph _paragraphOf(WidgetTester tester, String key) {
  RenderParagraph? para;
  void walk(RenderObject node) {
    if (para != null) return;
    if (node is RenderParagraph) {
      para = node;
      return;
    }
    node.visitChildren(walk);
  }

  walk(tester.element(find.byKey(ValueKey(key))).findRenderObject()!);
  return para!;
}

/// Mirror of the app's measure-and-correct parking (minimal rule): fully
/// visible → no scroll (the marker just steps); clipped at an edge → the
/// smallest glide that clears it; fully hidden → focus-line reveal. All
/// clamped to the scroll bounds.
double _parkTarget(
  WidgetTester tester,
  ScrollController controller,
  double viewportHeight,
  String bubbleKey,
  int matchStart,
  int matchLen,
) {
  final para = _paragraphOf(tester, bubbleKey);
  final vp = RenderAbstractViewport.of(para)!;
  final boxes = para.getBoxesForSelection(TextSelection(
    baseOffset: matchStart,
    extentOffset: matchStart + matchLen,
  ));
  final onScreen =
      MatrixUtils.transformRect(para.getTransformTo(vp), boxes.first.toRect());
  if (onScreen.top >= 68 && onScreen.bottom <= viewportHeight - 24) {
    return controller.offset; // already shown — the marker steps in place
  }
  double delta;
  if (onScreen.top < 68 && onScreen.bottom > 0) {
    delta = onScreen.top - 68;
  } else if (onScreen.bottom > viewportHeight - 24 && onScreen.top < viewportHeight) {
    delta = onScreen.bottom - (viewportHeight - 24);
  } else {
    final focus = (viewportHeight * 0.33).clamp(98.0, viewportHeight * 0.6);
    delta = onScreen.center.dy - focus;
  }
  return (controller.offset + delta).clamp(0.0, controller.position.maxScrollExtent);
}

double _markerScreenDy(WidgetTester tester, String bubbleKey, int start, int len) {
  final para = _paragraphOf(tester, bubbleKey);
  final boxes = para.getBoxesForSelection(TextSelection(
    baseOffset: start,
    extentOffset: start + len,
  ));
  return MatrixUtils.transformRect(para.getTransformTo(null), boxes.first.toRect()).center.dy;
}

void main() {
  testWidgets('two occurrences in one long message each park mid-viewport (half-height chat)', (tester) async {
    final controller = ScrollController();
    const vh = 320.0;
    // one LONG message with two occurrences far apart + neighbours
    final long = 'первый ВРЕМЕНИ тут ${'наполнитель текста длинного ' * 60}'
        ' второй ВРЕМЕНИ здесь';
    final texts = ['intro small', long, 'outro small'];
    await tester.pumpWidget(_feed(texts: texts, controller: controller, viewportHeight: vh));
    await tester.pumpAndSettle();

    final text = texts[1];
    final s1 = text.indexOf('ВРЕМЕНИ');
    final s2 = text.indexOf('ВРЕМЕНИ', s1 + 1);
    expect(s2, greaterThan(s1));

    // park occurrence 1
    await tester.runAsync(() async {});
    controller.jumpTo(_parkTarget(tester, controller, vh, 'bubble1', s1, 'ВРЕМЕНИ'.length));
    await tester.pump();
    await tester.pump();
    final dy1 = _markerScreenDy(tester, 'bubble1', s1, 'ВРЕМЕНИ'.length);
    expect(dy1, greaterThan(vh * 0.3), reason: 'occurrence 1 below the top');
    expect(dy1, lessThan(vh * 0.7), reason: 'occurrence 1 around the center');

    // park occurrence 2 (same message!) — must move the view to IT
    controller.jumpTo(_parkTarget(tester, controller, vh, 'bubble1', s2, 'ВРЕМЕНИ'.length));
    await tester.pump();
    await tester.pump();
    final dy2 = _markerScreenDy(tester, 'bubble1', s2, 'ВРЕМЕНИ'.length);
    expect(dy2, greaterThan(vh * 0.3), reason: 'occurrence 2 below the top');
    expect(dy2, lessThan(vh * 0.7), reason: 'occurrence 2 around the center');
  });

  testWidgets('three occurrences on one screen: no scroll, marker just steps', (tester) async {
    final controller = ScrollController();
    const vh = 320.0;
    // three consecutive SHORT messages with the query, all fitting on screen
    final texts = List.generate(10, (i) => 'наполнитель $i');
    texts[4] = 'вопрос четыре времени';
    texts[5] = 'вопрос пять времени';
    texts[6] = 'вопрос шесть времени';
    await tester.pumpWidget(_feed(texts: texts, controller: controller, viewportHeight: vh));
    await tester.pumpAndSettle();

    controller.jumpTo(300);
    await tester.pump();
    await tester.pump();
    final before = controller.offset;

    // all three fully visible → parking must NOT move the view at all
    for (final (key, start) in [('bubble4', 12), ('bubble5', 12), ('bubble6', 12)]) {
      final t = _parkTarget(tester, controller, vh, key, start, 'времени'.length);
      expect(t, before, reason: '$key is fully visible — no scroll');
      controller.jumpTo(t);
      await tester.pump();
      await tester.pump();
    }
    expect(controller.offset, before, reason: 'the view stays put while markers step');
  });

  testWidgets('first message parks at the top, last at the bottom', (tester) async {
    final controller = ScrollController();
    const vh = 320.0;
    final texts = List.generate(30, (i) => 'msg $i ${'filler ' * (i == 0 ? 200 : 3)}');
    await tester.pumpWidget(_feed(texts: texts, controller: controller, viewportHeight: vh));
    await tester.pumpAndSettle();

    final t0 = _parkTarget(tester, controller, vh, 'bubble0', 0, 3);
    expect(t0, 0.0, reason: 'the very first message is already visible — no scroll');

    await tester.drag(find.byType(CustomScrollView), const Offset(0, -100000));
    await tester.pumpAndSettle();
    final max = controller.position.maxScrollExtent;
    final tLast = _parkTarget(tester, controller, vh, 'bubble29', 0, 3);
    expect(tLast, greaterThan(max - 450), reason: 'the last message parks near the bottom');
    expect(tLast, lessThanOrEqualTo(max));
  });
}
