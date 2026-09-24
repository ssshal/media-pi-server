import 'dart:math' as math;

import 'package:flutter/material.dart';

import 'tokens.dart';

/// The living background: soft colour orbs drifting behind everything.
///
/// The original CSS used three fixed-position `.aurora-orb` divs with a 90px
/// blur and a 26-second `drift` keyframe. Reproducing that with a CSS blur would
/// mean a `BackdropFilter` per orb — three full-screen compositing layers,
/// re-blurred every frame. Instead each orb is painted as a radial-gradient
/// circle, which is visually the same soft blob and costs a single cached paint
/// per frame.
///
/// Lite mode keeps the orbs but stops them moving and dims them, exactly as
/// `[data-lite="true"] .aurora-orb` did, because the ambient colour is part of
/// the identity even on a device that cannot afford the animation.
class Aurora extends StatefulWidget {
  const Aurora({
    super.key,
    this.orbCount = 3,
    this.child,
  });

  /// How many orbs to drift. Three matches the original.
  final int orbCount;

  /// Optional content drawn above the aurora.
  final Widget? child;

  @override
  State<Aurora> createState() => _AuroraState();
}

class _AuroraState extends State<Aurora> with SingleTickerProviderStateMixin {
  late final AnimationController _controller;

  @override
  void initState() {
    super.initState();
    // 26s, matching the original's `animation: drift 26s ease-in-out infinite`.
    _controller = AnimationController(
      vsync: this,
      duration: const Duration(seconds: 26),
    );
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    // Respect the OS-level "reduce motion" preference, as the original did.
    final reduceMotion = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    if (reduceMotion || context.tokens.liteMode) {
      _controller.stop();
      _controller.value = 0;
    } else if (!_controller.isAnimating) {
      _controller.repeat();
    }
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Stack(
      children: [
        Positioned.fill(
          child: RepaintBoundary(
            child: AnimatedBuilder(
              animation: _controller,
              builder: (context, _) => CustomPaint(
                painter: _AuroraPainter(
                  phase: _controller.value,
                  accent: t.accent,
                  accent2: t.accent2,
                  accent3: t.accent3,
                  void2: t.void2,
                  dimmed: t.liteMode,
                  orbCount: widget.orbCount,
                ),
              ),
            ),
          ),
        ),
        // Film grain over the aurora, the original's `.grain::after`.
        const Positioned.fill(child: IgnorePointer(child: _GrainOverlay())),
        if (widget.child != null) Positioned.fill(child: widget.child!),
      ],
    );
  }
}

/// Paints the drifting orbs.
///
/// Each orb follows the same three-stop path as the original `drift` keyframes:
/// 0%/100% at rest and full size, 33% offset by (+6vw, -4vh) and scaled 1.14,
/// 66% offset by (-5vw, +5vh) and scaled 0.92.
class _AuroraPainter extends CustomPainter {
  const _AuroraPainter({
    required this.phase,
    required this.accent,
    required this.accent2,
    required this.accent3,
    required this.void2,
    required this.dimmed,
    required this.orbCount,
  });

  final double phase;
  final Color accent;
  final Color accent2;
  final Color accent3;
  final Color void2;
  final bool dimmed;
  final int orbCount;

  /// Base geometry of the three orbs, as fractions of the viewport.
  static const List<({double x, double y, double radius, double alpha})> _orbSpec = [
    (x: 0.12, y: 0.05, radius: 0.42, alpha: 0.26),
    (x: 0.85, y: 0.12, radius: 0.38, alpha: 0.18),
    (x: 0.45, y: 0.80, radius: 0.50, alpha: 0.14),
  ];

  @override
  void paint(Canvas canvas, Size size) {
    canvas.drawRect(Offset.zero & size, Paint()..color = void2);

    final colors = [accent, accent2, accent3];

    for (var i = 0; i < orbCount && i < _orbSpec.length; i++) {
      final spec = _orbSpec[i];
      final drift = _driftAt(phase, i);

      final center = Offset(
        size.width * (spec.x + drift.dx),
        size.height * (spec.y + drift.dy),
      );
      final radius = size.shortestSide * spec.radius * drift.scale;

      final base = colors[i % colors.length];
      final alpha = spec.alpha * (dimmed ? 0.35 : 1.0);

      final paint = Paint()
        ..shader = RadialGradient(
          colors: [
            base.withValues(alpha: alpha),
            base.withValues(alpha: alpha * 0.45),
            Colors.transparent,
          ],
          stops: const [0.0, 0.45, 1.0],
        ).createShader(Rect.fromCircle(center: center, radius: radius));

      canvas.drawCircle(center, radius, paint);
    }
  }

  /// Interpolates the `drift` keyframes for orb [index] at [t] in 0..1.
  ///
  /// The orbs are offset in phase from one another so the background never looks
  /// like a single synchronised pulse.
  static ({double dx, double dy, double scale}) _driftAt(double t, int index) {
    // vw/vh in the keyframes are fractions of the viewport, so they are used
    // directly as fractions of the painted size.
    const stops = <({double dx, double dy, double scale})>[
      (dx: 0, dy: 0, scale: 1.0),
      (dx: 0.06, dy: -0.04, scale: 1.14),
      (dx: -0.05, dy: 0.05, scale: 0.92),
      (dx: 0, dy: 0, scale: 1.0),
    ];

    // Each orb starts a third of the cycle apart.
    final shifted = (t + index / 3.0) % 1.0;
    final scaled = shifted * (stops.length - 1);
    final i = scaled.floor().clamp(0, stops.length - 2);
    final f = scaled - i;

    // ease-in-out, matching the keyframe timing function.
    final eased = f < 0.5 ? 2 * f * f : 1 - math.pow(-2 * f + 2, 2) / 2;

    final a = stops[i];
    final b = stops[i + 1];

    return (
      dx: a.dx + (b.dx - a.dx) * eased,
      dy: a.dy + (b.dy - a.dy) * eased,
      scale: a.scale + (b.scale - a.scale) * eased,
    );
  }

  @override
  bool shouldRepaint(_AuroraPainter old) =>
      old.phase != phase ||
      old.accent != accent ||
      old.dimmed != dimmed ||
      old.orbCount != orbCount;
}

/// A faint film-grain texture over the aurora.
///
/// The original embedded an SVG `feTurbulence` as a data URI at 3.5% opacity.
/// There is no cheap analogue in Flutter, so this paints a sparse scatter of
/// low-alpha dots once into a cached layer — visually the same tooth on the
/// image, without a per-frame noise generation cost.
class _GrainOverlay extends StatelessWidget {
  const _GrainOverlay();

  @override
  Widget build(BuildContext context) {
    return CustomPaint(painter: const _GrainPainter());
  }
}

class _GrainPainter extends CustomPainter {
  const _GrainPainter();

  @override
  void paint(Canvas canvas, Size size) {
    // A fixed seed keeps the pattern stable across repaints, so it reads as a
    // film texture rather than television static.
    final random = math.Random(0x5EED);
    final paint = Paint()..color = const Color(0x0DFFFFFF);

    // Density scaled to the area so a small viewport does not look noisier.
    final count = ((size.width * size.height) / 2200).clamp(0, 6000).toInt();

    for (var i = 0; i < count; i++) {
      canvas.drawCircle(
        Offset(random.nextDouble() * size.width, random.nextDouble() * size.height),
        0.6,
        paint,
      );
    }
  }

  @override
  bool shouldRepaint(_GrainPainter oldDelegate) => false;
}
