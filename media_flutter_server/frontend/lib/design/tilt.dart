import 'dart:math' as math;

import 'package:flutter/material.dart';

import 'tokens.dart';

/// A card that tilts toward the pointer in 3D, the Dart port of `.tilt-scene` /
/// `.tilt-card` / `.tilt-gloss`.
///
/// The original used CSS `perspective: 1100px` with a rotation capped at ±8°,
/// plus a specular gloss that follows the cursor. The cap is the whole point of
/// the effect: at ±8° it reads as depth, and past that it reads as a gimmick that
/// fights whatever is on the card.
///
/// No WebGL is involved, deliberately. The original deferred a WebGL hero for
/// exactly this reason — a shader costs GPU and battery on the viewer's phone for
/// pure decoration, and at ±8° a transform delivers most of the perceived depth
/// for almost nothing. Flutter gets that for free via [Transform].
class TiltCard extends StatefulWidget {
  const TiltCard({
    super.key,
    required this.child,
    this.maxTilt = 8,
    this.perspective = 1100,
    this.depth = 38,
    this.onTap,
    this.borderRadius,
    this.lastChild,
  });

  final Widget child;

  /// Maximum rotation in degrees on each axis, matching the original's ±8°.
  final double maxTilt;

  /// CSS `perspective` in logical pixels, matching `perspective: 1100px`.
  final double perspective;

  /// How far child layers are lifted on the Z axis, matching `.tilt-layer`.
  final double depth;

  final VoidCallback? onTap;
  final BorderRadius? borderRadius;

  /// An optional further layer, e.g. a gloss overlay, drawn above [child].
  final Widget? lastChild;

  @override
  State<TiltCard> createState() => _TiltCardState();
}

class _TiltCardState extends State<TiltCard> {
  /// Pointer position as a 0..1 fraction on each axis, or null when away.
  Offset? _pointer;

  /// Whether the tilt has settled. Drives the transform animation: a snap on
  /// hover-in, then continuous tracking.
  bool get _engaged => _pointer != null;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final radius = widget.borderRadius ?? Radii.cardRadius;
    final reduceMotion = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    final disabled = t.liteMode || reduceMotion;

    // The gloss is built once per build and positioned from the pointer, rather
    // than nesting another MouseRegion/LayoutBuilder pair inside the animated
    // subtree — which would rebuild the gloss on every hover frame.
    final gloss = widget.lastChild ??
        (_engaged ? TiltGloss(pointer: _pointer ?? const Offset(0.5, 0.5)) : null);

    Widget card = widget.child;

    if (gloss != null) {
      card = Stack(
        children: [
          card,
          Positioned.fill(
            child: IgnorePointer(
              child: AnimatedOpacity(
                opacity: _engaged && !disabled ? 1 : 0,
                duration: const Duration(milliseconds: 350),
                child: gloss,
              ),
            ),
          ),
        ],
      );
    }

    if (!disabled) {
      card = LayoutBuilder(
        builder: (context, constraints) {
          final w = constraints.maxWidth;
          final h = constraints.maxHeight;

          // Rotate toward the pointer: moving right rotates about Y, moving down
          // rotates about X. `perspective` is applied as a Z translation of the
          // viewer, which is what makes Flutter's matrix match CSS's.
          double rotY = 0;
          double rotX = 0;
          if (_pointer != null && w > 0 && h > 0) {
            rotY = (_pointer!.dx - 0.5) * 2 * widget.maxTilt * math.pi / 180;
            rotX = (0.5 - _pointer!.dy) * 2 * widget.maxTilt * math.pi / 180;
          }

          return AnimatedContainer(
            duration: const Duration(milliseconds: 450),
            curve: const Cubic(0.22, 1, 0.36, 1),
            transformAlignment: Alignment.center,
            transform: Matrix4.identity()
              ..setEntry(3, 2, 1 / widget.perspective)
              ..rotateX(rotX)
              ..rotateY(rotY),
            child: card,
          );
        },
      );

      card = LayoutBuilder(
        builder: (context, constraints) {
          return MouseRegion(
            cursor: widget.onTap != null ? SystemMouseCursors.click : MouseCursor.defer,
            onHover: (event) {
              final w = constraints.maxWidth;
              final h = constraints.maxHeight;
              if (w <= 0 || h <= 0) return;
              setState(() {
                _pointer = Offset(event.localPosition.dx / w, event.localPosition.dy / h);
              });
            },
            onExit: (_) => setState(() => _pointer = null),
            child: card,
          );
        },
      );
    }

    if (widget.onTap != null) {
      card = GestureDetector(
        onTap: widget.onTap,
        behavior: HitTestBehavior.opaque,
        child: card,
      );
    }

    return ClipRRect(borderRadius: radius, child: card);
  }
}

/// The specular gloss overlay used as [TiltCard.lastChild].
///
/// A radial highlight that tracks the pointer, blended in soft-light so it
/// brightens the artwork underneath instead of washing it out — the original's
/// `.tilt-gloss` with `mix-blend-mode: soft-light`.
class TiltGloss extends StatelessWidget {
  const TiltGloss({super.key, this.pointer = const Offset(0.5, 0.5)});

  /// Fractional pointer position, 0..1.
  final Offset pointer;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        gradient: RadialGradient(
          center: Alignment(pointer.dx * 2 - 1, pointer.dy * 2 - 1),
          radius: 0.55,
          colors: const [Color(0x47FFEBC8), Colors.transparent],
          stops: const [0.0, 0.55],
        ),
        // BlendMode.softLight is the closest analogue to the CSS blend mode and
        // is supported on the web renderer.
        backgroundBlendMode: BlendMode.softLight,
      ),
    );
  }
}

/// A layer lifted toward the viewer, matching `.tilt-layer` (`translateZ(38px)`).
///
/// Used for the text block on a poster card, so the title appears to float above
/// the artwork as the card tilts.
class TiltLayer extends StatelessWidget {
  const TiltLayer({
    super.key,
    required this.child,
    this.depth = 38,
    this.perspective = 1100,
  });

  final Widget child;
  final double depth;
  final double perspective;

  @override
  Widget build(BuildContext context) {
    return Transform(
      alignment: Alignment.center,
      transform: Matrix4.identity()
        ..setEntry(3, 2, 1 / perspective)
        // `translate` is deprecated in favour of the typed variants.
        ..translateByDouble(0.0, 0.0, depth, 1.0),
      child: child,
    );
  }
}
