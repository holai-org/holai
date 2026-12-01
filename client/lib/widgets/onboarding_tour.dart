import 'dart:math' as math;
import 'dart:ui' show ImageFilter;

import 'package:flutter/material.dart';

import '../i18n.dart';

/// First-run quick tour (docs/client.md): a blurred fullscreen overlay with
/// a cutout around the element being explained. Shown ONCE per install
/// (the flag lives in SharedPreferences), skippable at any step.
///
/// Steps with a `key` spotlight that widget (measured per step, so scroll
/// positions and layouts are honored); a `key: null` step explains the
/// whole screen. `round: true` draws a circular cutout for round buttons.
class TourStep {
  final GlobalKey? key;
  final String text;
  final bool round;

  const TourStep(this.key, this.text, {this.round = false});
}

/// Runs the tour as a transparent fullscreen route; completes when the
/// tour ends (finish or skip).
Future<void> runOnboardingTour(BuildContext context, List<TourStep> steps) {
  return Navigator.of(context).push(
    PageRouteBuilder(
      opaque: false,
      transitionDuration: const Duration(milliseconds: 250),
      pageBuilder: (_, __, ___) => _TourOverlay(steps: steps),
      transitionsBuilder: (_, anim, __, child) =>
          FadeTransition(opacity: anim, child: child),
    ),
  );
}

class _TourOverlay extends StatefulWidget {
  final List<TourStep> steps;

  const _TourOverlay({required this.steps});

  @override
  State<_TourOverlay> createState() => _TourOverlayState();
}

class _TourOverlayState extends State<_TourOverlay> {
  int _i = 0;
  Rect? _hole;
  /// The hint card's measured height — refined once per step after the
  /// first frame, so the arrow above a card lands exactly at its edge.
  double _cardH = 150.0;
  final GlobalKey _cardKey = GlobalKey();

  @override
  void initState() {
    super.initState();
    _measure();
  }

  /// Measures the CURRENT step's target after layout — called on every
  /// step change (targets may sit at different scroll offsets).
  void _measure() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final key = widget.steps[_i].key;
      Rect? hole;
      if (key != null) {
        final ctx = key.currentContext;
        final ro = ctx?.findRenderObject();
        if (ro is RenderBox && ro.attached && ro.hasSize) {
          hole = ro.localToGlobal(Offset.zero) & ro.size;
        }
      }
      if (mounted) setState(() => _hole = hole);
      // refine the hint-card height (the arrow anchors to its real edge)
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        final cardCtx = _cardKey.currentContext;
        final ro = cardCtx?.findRenderObject();
        if (ro is RenderBox && ro.attached && ro.hasSize) {
          if ((ro.size.height - _cardH).abs() > 2) {
            setState(() => _cardH = ro.size.height);
          }
        }
      });
    });
  }

  void _next() {
    if (_i >= widget.steps.length - 1) {
      Navigator.of(context).pop();
      return;
    }
    setState(() => _i += 1);
    _measure();
  }

  void _back() {
    if (_i == 0) return;
    setState(() => _i -= 1);
    _measure();
  }

  void _skip() => Navigator.of(context).pop();

  @override
  Widget build(BuildContext context) {
    final step = widget.steps[_i];
    final hole = _hole;
    final size = MediaQuery.of(context).size;

    // hint placement: directly ADJACENT to the element — below it when
    // there is room, else above; the arrow bridges the remaining gap.
    // Only ever called with a measured hole — the welcome step centers
    // its card instead.
    bool below = true;
    Offset cardAt(Size card) {
      final h = hole!;
      // the clamp bounds must stay ordered (a narrow screen can make the
      // upper bound smaller than the margin — clamp() throws on that)
      double safe(double v, double minV, double maxV) =>
          v.clamp(minV, math.max(minV, maxV));
      final minX = 12.0;
      final minY = 12.0;
      final maxY = math.max(minY, size.height - card.height - 12.0);
      below = h.bottom + 14 + card.height < size.height - 40;
      final y = below ? h.bottom + 14 : h.top - 14 - card.height;
      var x = h.center.dx - card.width / 2;
      x = safe(x, minX, size.width - card.width - 12.0);
      return Offset(x, safe(y, minY, maxY));
    }

    return Scaffold(
      backgroundColor: Colors.transparent,
      body: Stack(
        children: [
          // blur + dim with a cutout: the clip keeps both OFF the target,
          // so the element itself stays crisp (the ring below highlights it)
          Positioned.fill(
            child: GestureDetector(
              onTap: _next, // a tap anywhere also advances
              child: ClipPath(
                clipper: _HoleClipper(hole: hole, round: step.round),
                child: BackdropFilter(
                  filter: ImageFilter.blur(sigmaX: 8, sigmaY: 8),
                  child: Container(color: Colors.black.withValues(alpha: 0.5)),
                ),
              ),
            ),
          ),
          // highlight ring around the element (soft glow + crisp line)
          if (hole != null)
            Positioned.fill(
              child: IgnorePointer(
                child: CustomPaint(
                  painter: _RingPainter(hole: hole, round: step.round),
                ),
              ),
            ),
          // the hint card with an arrow pointing at the element — the
          // LayoutBuilder needs an inner Stack, Positioned must always be a
          // DIRECT Stack child
          Positioned.fill(
            child: LayoutBuilder(builder: (context, box) {
              // measure via a fixed-width box (92 % of the screen)
              const maxW = 340.0;
              // fixed left-right margin (≥16 px each side), capped width
              final w = math.min(340.0, box.maxWidth - 32.0).clamp(220.0, maxW);
              final cardH = _cardH; // refined after the first frame
              // the whole-screen welcome step centers its card — placement
              // runs only with a MEASURED hole (the first frame may still
              // have none)
              if (hole == null) {
                return Center(
                  child: Column(
                    key: _cardKey,
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      _HintCard(
                        step: step,
                        index: _i,
                        total: widget.steps.length,
                        onBack: _back,
                        onNext: _next,
                        onSkip: _skip,
                      ),
                    ],
                  ),
                );
              }
              final at = cardAt(Size(w, cardH));
              // arrow x within the card: toward the element's center
              final arrowDx = (hole!.center.dx - at.dx).clamp(28.0, w - 28.0);
              // the apex must POINT at the element: card below → apex up;
              // card above → apex down
              final Column card = Column(
                key: _cardKey,
                // content height only — otherwise the column fills the
                // screen inside Center and the hint sticks to the top
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (below)
                    _ArrowPainterWidget(dx: arrowDx, pointingDown: false),
                  _HintCard(
                    step: step,
                    index: _i,
                    total: widget.steps.length,
                    onBack: _back,
                    onNext: _next,
                    onSkip: _skip,
                  ),
                  if (!below)
                    _ArrowPainterWidget(dx: arrowDx, pointingDown: true),
                ],
              );
              return Stack(
                children: [
                  Positioned(
                    left: at.dx,
                    top: below ? at.dy - 12 : at.dy,
                    width: w,
                    child: card,
                  ),
                ],
              );
            }),
          ),
        ],
      ),
    );
  }
}

/// A small triangular pointer bridging the gap between the hint card and
/// the spotlighted element (drawn above or below the card edge).
class _ArrowPainterWidget extends StatelessWidget {
  final double dx;
  final bool pointingDown;

  const _ArrowPainterWidget({required this.dx, required this.pointingDown});

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: 12,
      width: double.infinity,
      child: CustomPaint(
        painter: _ArrowPainter(dx: dx, pointingDown: pointingDown),
      ),
    );
  }
}

class _ArrowPainter extends CustomPainter {
  final double dx;
  final bool pointingDown;

  const _ArrowPainter({required this.dx, required this.pointingDown});

  @override
  void paint(Canvas canvas, Size size) {
    final path = Path();
    if (pointingDown) {
      path.moveTo(dx - 9, 0);
      path.lineTo(dx + 9, 0);
      path.lineTo(dx, size.height);
    } else {
      path.moveTo(dx - 9, size.height);
      path.lineTo(dx + 9, size.height);
      path.lineTo(dx, 0);
    }
    path.close();
    final paint = Paint()..color = Colors.white;
    canvas.drawPath(path, paint);
  }

  @override
  bool shouldRepaint(_ArrowPainter old) =>
      old.dx != dx || old.pointingDown != pointingDown;
}

/// Highlight ring: a soft glow stroke plus a crisp line around the hole.
class _RingPainter extends CustomPainter {
  final Rect hole;
  final bool round;

  const _RingPainter({required this.hole, required this.round});

  @override
  void paint(Canvas canvas, Size size) {
    final glow = Paint()
      ..style = PaintingStyle.stroke
      ..color = Colors.white.withValues(alpha: 0.25)
      ..strokeWidth = 10
      ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 6);
    final line = Paint()
      ..style = PaintingStyle.stroke
      ..color = Colors.white.withValues(alpha: 0.9)
      ..strokeWidth = 2.5;
    for (final p in [glow, line]) {
      if (round) {
        final r = hole.longestSide / 2 + 10;
        canvas.drawCircle(hole.center, r, p);
      } else {
        canvas.drawRRect(
          RRect.fromRectAndRadius(hole.inflate(8), const Radius.circular(14)),
          p,
        );
      }
    }
  }

  @override
  bool shouldRepaint(_RingPainter old) => old.hole != hole || old.round != round;
}

/// Even-odd clip: everything except the spotlight hole.
class _HoleClipper extends CustomClipper<Path> {
  final Rect? hole;
  final bool round;

  const _HoleClipper({required this.hole, required this.round});

  @override
  Path getClip(Size size) {
    final path = Path()..fillType = PathFillType.evenOdd;
    path.addRect(Offset.zero & size);
    final h = hole;
    if (h != null) {
      if (round) {
        final r = h.longestSide / 2 + 10;
        path.addOval(Rect.fromCircle(center: h.center, radius: r));
      } else {
        path.addRRect(
          RRect.fromRectAndRadius(h.inflate(8), const Radius.circular(14)),
        );
      }
    }
    return path;
  }

  @override
  bool shouldReclip(_HoleClipper old) => old.hole != hole || old.round != round;
}

/// The explanation card: step counter, text, Back / Next (or Got it).
class _HintCard extends StatelessWidget {
  final TourStep step;
  final int index;
  final int total;
  final VoidCallback onBack;
  final VoidCallback onNext;
  final VoidCallback onSkip;
  final ValueChanged<Size>? onSize;

  const _HintCard({
    required this.step,
    required this.index,
    required this.total,
    required this.onBack,
    required this.onNext,
    required this.onSkip,
    this.onSize,
  });

  @override
  Widget build(BuildContext context) {
    final last = index >= total - 1;
    final card = Material(
      color: Colors.white,
      borderRadius: BorderRadius.circular(14),
      elevation: 6,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 10),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              '${t('tourStep')} ${index + 1}/${total}',
              style: const TextStyle(
                fontSize: 11,
                color: Color(0xFF71717A),
                fontWeight: FontWeight.w600,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              step.text,
              style: const TextStyle(fontSize: 13.5, height: 1.45, color: Color(0xFF18181B)),
            ),
            const SizedBox(height: 10),
            Row(
              children: [
                TextButton(
                  onPressed: onSkip,
                  style: TextButton.styleFrom(foregroundColor: const Color(0xFF71717A)),
                  child: Text(t('tourSkip')),
                ),
                const Spacer(),
                if (index > 0)
                  TextButton(
                    onPressed: onBack,
                    child: Text(t('tourBack')),
                  ),
                const SizedBox(width: 4),
                FilledButton(
                  onPressed: onNext,
                  style: FilledButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    backgroundColor: const Color(0xFF18181B),
                    foregroundColor: Colors.white,
                  ),
                  child: Text(last ? t('tourDone') : t('tourNext')),
                ),
              ],
            ),
          ],
        ),
      ),
    );
    // report the real size to the placer (kept simple: fixed estimate)
    onSize?.call(const Size(340, 150));
    return card;
  }
}
