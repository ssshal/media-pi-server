import 'dart:ui' as ui;

import 'package:flutter/material.dart';

import 'tokens.dart';

/// The core surface primitive: the Dart port of `.glass` from the original
/// stylesheet.
///
/// Three details make this read as a physical pane rather than a translucent
/// box, and all three are deliberate:
///
///   1. A 135° fill gradient (9% to 2.8% white) rather than a flat tint, so the
///      panel is brighter at the top-left where the light is.
///   2. A gradient hairline drawn *inside* the border box, brightest on the
///      top-left edge and fading out — the original's `::before` with a
///      `mask-composite: exclude` trick. In Flutter this is a [CustomPainter]
///      stroking a rounded rect with a shader, which needs no mask at all.
///   3. A saturated backdrop blur, which is where the "glass" actually comes
///      from now that there is no CSS `backdrop-filter`.
///
/// Lite mode sets the blur to zero, exactly as `[data-lite="true"]` did, so a
/// low-powered device or a viewer who prefers calm gets the layout without the
/// per-frame cost.
class Glass extends StatefulWidget {
  const Glass({
    super.key,
    required this.child,
    this.padding,
    this.margin,
    this.borderRadius,
    this.strong = false,
    this.sheen = true,
    this.blur,
    this.width,
    this.height,
    this.onTap,
    this.semanticLabel,
  });

  final Widget child;
  final EdgeInsetsGeometry? padding;
  final EdgeInsetsGeometry? margin;

  /// Defaults to [Radii.panelRadius].
  final BorderRadius? borderRadius;

  /// Uses the stronger fill, as `.glass-strong` did for headers and modals.
  final bool strong;

  /// Whether the specular highlight follows the pointer. Costs a
  /// [MouseRegion] and a rebuild per hover move, so it is off for decorative or
  /// numerous panels.
  final bool sheen;

  /// Overrides the token blur radius.
  final double? blur;

  final double? width;
  final double? height;
  final VoidCallback? onTap;
  final String? semanticLabel;

  @override
  State<Glass> createState() => _GlassState();
}

class _GlassState extends State<Glass> {
  /// Pointer position within the panel as a 0..1 fraction, or null when the
  /// pointer is away. Drives the radial sheen, matching the original's `--mx` /
  /// `--my` custom properties.
  ///
  /// Stored as a fraction rather than an offset because the panel's size is not
  /// known at build time — reading `context.size` here would be null on the very
  /// first build and silently park the sheen in the corner.
  Offset? _pointer;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final radius = widget.borderRadius ?? Radii.panelRadius;
    final blurSigma = widget.blur ?? t.blur;

    Widget panel = DecoratedBox(
      decoration: BoxDecoration(
        borderRadius: radius,
        gradient: widget.strong ? t.glassStrongGradient : t.glassGradient,
        border: Border.all(color: t.stroke),
        boxShadow: t.glassShadows(),
      ),
      child: CustomPaint(
        // The gradient hairline is painted over the child, not behind it, which
        // is what keeps it visible against bright poster art underneath.
        foregroundPainter: _EdgeLightPainter(
          radius: radius,
          gradient: t.edgeLightGradient,
        ),
        child: ClipRRect(
          borderRadius: radius,
          child: Stack(
            children: [
              if (widget.sheen && !t.liteMode && _pointer != null)
                Positioned.fill(
                  child: IgnorePointer(
                    child: _SheenOverlay(pointer: _pointer!),
                  ),
                ),
              Padding(
                padding: widget.padding ?? EdgeInsets.zero,
                child: widget.child,
              ),
            ],
          ),
        ),
      ),
    );

    // The blur has to sit outside the decoration and inside the clip: a
    // BackdropFilter blurs whatever is painted behind it, so it must wrap the
    // tinted panel rather than be wrapped by it.
    //
    // Skipped entirely in lite mode and when the blur is zero. On a Raspberry Pi
    // serving to a phone, `backdrop-filter` is one of the most expensive things
    // the compositor can be asked to do, and the original carried an explicit
    // lite mode for exactly this reason.
    if (!t.liteMode && blurSigma > 0) {
      panel = ClipRRect(
        borderRadius: radius,
        child: BackdropFilter(
          filter: ui.ImageFilter.blur(sigmaX: blurSigma, sigmaY: blurSigma),
          child: panel,
        ),
      );
    }

    if (widget.width != null || widget.height != null) {
      panel = SizedBox(width: widget.width, height: widget.height, child: panel);
    }

    if (widget.onTap != null) {
      panel = Material(
        color: Colors.transparent,
        child: InkWell(
          onTap: widget.onTap,
          borderRadius: radius,
          splashColor: t.accent.withValues(alpha: 0.08),
          highlightColor: t.accent.withValues(alpha: 0.04),
          child: panel,
        ),
      );
    }

    if (widget.sheen && !t.liteMode) {
      panel = LayoutBuilder(
        builder: (context, constraints) {
          return MouseRegion(
            onHover: (event) {
              final w = constraints.maxWidth;
              final h = constraints.maxHeight;
              if (w <= 0 || h <= 0 || !w.isFinite || !h.isFinite) return;
              setState(() {
                _pointer = Offset(event.localPosition.dx / w, event.localPosition.dy / h);
              });
            },
            onExit: (_) => setState(() => _pointer = null),
            child: panel,
          );
        },
      );
    }

    if (widget.margin != null) {
      panel = Padding(padding: widget.margin!, child: panel);
    }

    if (widget.semanticLabel != null) {
      panel = Semantics(label: widget.semanticLabel, child: panel);
    }

    return panel;
  }
}

/// The specular highlight that follows the pointer across a glass panel.
///
/// Painted with the panel's own layout size so the radial centre is a real
/// position rather than an approximation.
class _SheenOverlay extends StatelessWidget {
  const _SheenOverlay({required this.pointer});

  /// Fractional pointer position, 0..1 on each axis.
  final Offset pointer;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final size = Size(constraints.maxWidth, constraints.maxHeight);
        return DecoratedBox(
          decoration: BoxDecoration(
            gradient: RadialGradient(
              center: Alignment(pointer.dx * 2 - 1, pointer.dy * 2 - 1),
              // 420px at the reference size, expressed as a fraction of the
              // panel so the highlight keeps its proportions on any width.
              radius: size.shortestSide <= 0 ? 0.62 : (420 / size.shortestSide).clamp(0.2, 2.0),
              colors: const [Color(0x21FFD696), Colors.transparent],
              stops: const [0.0, 0.62],
            ),
          ),
        );
      },
    );
  }
}

/// Strokes a rounded rect with a gradient, brightest at the top-left and gone by
/// the bottom-right.
///
/// This is the Flutter equivalent of the original's mask-composite border trick:
/// a 1px gradient ring that catches the light on one edge. Painting it directly
/// as a stroke is simpler and has no mask to get wrong.
class _EdgeLightPainter extends CustomPainter {
  const _EdgeLightPainter({required this.radius, required this.gradient});

  final BorderRadius radius;
  final Gradient gradient;

  @override
  void paint(Canvas canvas, Size size) {
    final rect = Offset.zero & size;
    final rrect = radius.toRRect(rect);

    final paint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1
      ..shader = gradient.createShader(rect);

    // Inset by half a stroke width so the hairline lands inside the box rather
    // than being clipped in half by it.
    canvas.drawRRect(rrect.deflate(0.5), paint);
  }

  @override
  bool shouldRepaint(_EdgeLightPainter old) =>
      old.radius != radius || old.gradient != gradient;
}

/// A blurred glass panel backed by a real backdrop filter.
///
/// [Glass] applies a translucent fill; this variant actually blurs whatever is
/// painted *behind* it. It is used sparingly — the header, the player chrome and
/// modals — because a backdrop filter forces a separate compositing layer, and
/// dozens of them on one screen is a real cost on a phone.
class BackdropGlass extends StatelessWidget {
  const BackdropGlass({
    super.key,
    required this.child,
    this.borderRadius,
    this.padding,
    this.strong = false,
    this.blur,
  });

  final Widget child;
  final BorderRadius? borderRadius;
  final EdgeInsetsGeometry? padding;
  final bool strong;
  final double? blur;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final radius = borderRadius ?? Radii.panelRadius;
    // Named for what it is: a Gaussian sigma, not a corner radius.
    final blurSigma = blur ?? t.blur;

    final inner = DecoratedBox(
      decoration: BoxDecoration(
        borderRadius: radius,
        gradient: strong ? t.glassStrongGradient : t.glassGradient,
        border: Border.all(color: t.stroke),
      ),
      child: CustomPaint(
        foregroundPainter: _EdgeLightPainter(radius: radius, gradient: t.edgeLightGradient),
        child: Padding(padding: padding ?? EdgeInsets.zero, child: child),
      ),
    );

    if (t.liteMode || blurSigma <= 0) return inner;

    return ClipRRect(
      borderRadius: radius,
      child: BackdropFilter(
        filter: ui.ImageFilter.blur(sigmaX: blurSigma, sigmaY: blurSigma),
        child: inner,
      ),
    );
  }
}

/// A subtle amber lift applied behind primary actions, matching `.accent-glow`.
class AccentGlow extends StatelessWidget {
  const AccentGlow({super.key, required this.child, this.radius, this.enabled = true});

  final Widget child;
  final BorderRadius? radius;
  final bool enabled;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    if (!enabled) return child;

    return DecoratedBox(
      decoration: BoxDecoration(
        borderRadius: radius ?? Radii.controlRadius,
        boxShadow: t.accentGlow(),
      ),
      child: child,
    );
  }
}
