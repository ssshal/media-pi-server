import 'package:flutter/material.dart';

import 'glass.dart';
import 'tokens.dart';

/// The generic primitives the screens are assembled from.
///
/// The original made these Tailwind utility clusters repeated inline across
/// pages; every one of them encodes a decision (a pill is 99px round, a primary
/// action is the accent gradient with the void colour on top, a disabled action
/// fades to 40%) that was worth writing down exactly once. Keeping them here
/// also means an accent preset swap reaches all of them at once, which is the
/// whole point of the token layer.

// ---------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------

/// The three button treatments the app uses.
enum AccentButtonVariant {
  /// Accent gradient, void-coloured text, accent glow. One per screen.
  filled,

  /// Glass pill with dim text that lights up on hover. Everything secondary.
  ghost,

  /// Danger-tinted pill. Destructive actions, always behind a confirm.
  danger,
}

/// A pill button in one of the three [AccentButtonVariant] treatments.
///
/// The filled treatment is the original's primary action verbatim — the amber
/// gradient, the `accent-glow` halo, the dark `text-void` label so the amber
/// stays legible. It leans rather than moving on hover (a 2% scale), because on
/// a page of poster cards a button that jumps competes with the artwork.
class AccentButton extends StatefulWidget {
  const AccentButton({
    super.key,
    required this.label,
    this.onPressed,
    this.icon,
    this.variant = AccentButtonVariant.filled,
    this.loading = false,
    this.expanded = false,
  });

  /// The button text. Kept to one line; it ellipsizes rather than wrapping.
  final String label;

  /// Null disables the button, which fades it to 40% — the original's
  /// `disabled:opacity-40` — rather than removing it and reflowing the layout.
  final VoidCallback? onPressed;

  /// Optional leading glyph.
  final IconData? icon;

  final AccentButtonVariant variant;

  /// Swaps the label for a spinner and blocks taps while an async action runs.
  final bool loading;

  /// Stretches to the parent's width, for form actions and login buttons.
  final bool expanded;

  @override
  State<AccentButton> createState() => _AccentButtonState();
}

class _AccentButtonState extends State<AccentButton> {
  bool _hovered = false;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final reduceMotion = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    final animate = !t.liteMode && !reduceMotion;
    final enabled = widget.onPressed != null && !widget.loading;
    final lit = _hovered && enabled;

    late final Color fg;
    late final Decoration decoration;

    switch (widget.variant) {
      case AccentButtonVariant.filled:
        fg = t.voidBase;
        decoration = BoxDecoration(
          gradient: t.accentGradient,
          borderRadius: Radii.chipRadius,
        );
      case AccentButtonVariant.ghost:
        fg = lit ? t.accent : t.inkDim;
        decoration = BoxDecoration(
          gradient: t.glassGradient,
          border: Border.all(color: lit ? t.strokeHi : t.stroke),
          borderRadius: Radii.chipRadius,
          boxShadow: t.glassShadows(),
        );
      case AccentButtonVariant.danger:
        fg = t.danger;
        decoration = BoxDecoration(
          color: t.danger.withValues(alpha: lit ? 0.2 : 0.12),
          border: Border.all(color: t.danger.withValues(alpha: 0.42)),
          borderRadius: Radii.chipRadius,
        );
    }

    final label = Text(
      widget.label,
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
      style: TextStyle(
        fontFamily: Typo.sans,
        fontSize: 13,
        fontWeight: FontWeight.w600,
        color: fg,
      ),
    );

    final content = Row(
      mainAxisSize: widget.expanded ? MainAxisSize.max : MainAxisSize.min,
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        if (widget.loading)
          SizedBox(
            width: 14,
            height: 14,
            child: CircularProgressIndicator(strokeWidth: 2, color: fg),
          )
        else if (widget.icon != null)
          Icon(widget.icon, size: 16, color: fg),
        if (widget.loading || widget.icon != null) Gap.wSm,
        // Only the expanded form may flex: a Flexible child needs a bounded
        // width, and an intrinsically sized button is often placed in a row that
        // gives none.
        if (widget.expanded) Flexible(child: label) else label,
      ],
    );

    Widget button = DecoratedBox(
      decoration: decoration,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 10),
        child: content,
      ),
    );

    // The accent halo only belongs on the accent gradient; on the other two it
    // would glow around a surface that is not lit.
    if (widget.variant == AccentButtonVariant.filled) {
      button = AccentGlow(enabled: enabled, child: button);
    }

    if (animate) {
      button = AnimatedScale(
        scale: lit ? 1.02 : 1,
        duration: const Duration(milliseconds: 180),
        curve: Curves.easeOut,
        child: button,
      );
    }

    if (widget.expanded) {
      button = SizedBox(width: double.infinity, child: button);
    }

    return Semantics(
      button: true,
      enabled: enabled,
      child: MouseRegion(
        cursor: enabled ? SystemMouseCursors.click : SystemMouseCursors.basic,
        onEnter: (_) => setState(() => _hovered = true),
        onExit: (_) => setState(() => _hovered = false),
        child: GestureDetector(
          onTap: enabled ? widget.onPressed : null,
          behavior: HitTestBehavior.opaque,
          child: Opacity(opacity: enabled ? 1 : 0.4, child: button),
        ),
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Labels and headings
// ---------------------------------------------------------------------------

/// The tone a chip or stat tile is drawn in.
///
/// Shared by [MetaChip] and [StatTile] on purpose: the admin dashboard's numbers
/// and the chips beside a film's title should never disagree about what "warn"
/// looks like.
enum ChipTone { neutral, accent, success, danger, warn }

Color _toneColor(ChipTone tone, DesignTokens t) => switch (tone) {
      ChipTone.accent => t.accent,
      ChipTone.success => t.success,
      ChipTone.danger => t.danger,
      ChipTone.warn => t.warn,
      ChipTone.neutral => t.inkDim,
    };

/// A small pill for one fact about a film or a job: a genre, a status, a year.
///
/// Mono and 10px, matching the original's `font-mono text-[10px]` metadata
/// labels, so chips read as instrumentation rather than as content.
class MetaChip extends StatelessWidget {
  const MetaChip({
    super.key,
    required this.label,
    this.icon,
    this.tone = ChipTone.neutral,
  });

  final String label;
  final IconData? icon;
  final ChipTone tone;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final color = _toneColor(tone, t);

    return DecoratedBox(
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.12),
        border: Border.all(color: color.withValues(alpha: 0.3)),
        borderRadius: Radii.chipRadius,
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (icon != null) ...[
              Icon(icon, size: 11, color: color),
              Gap.wXs,
            ],
            Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontFamily: Typo.mono,
                fontSize: 10,
                height: 1.2,
                letterSpacing: 0.04,
                color: color,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// The heading above a shelf or a grid: serif title, mono subtitle, optional
/// trailing control.
///
/// The asymmetry is deliberate and comes straight from the original: the title
/// carries the personality in the display serif, everything factual underneath
/// it is set in mono so the two never blur together.
class SectionHeading extends StatelessWidget {
  const SectionHeading({
    super.key,
    required this.title,
    this.subtitle,
    this.trailing,
  });

  final String title;
  final String? subtitle;

  /// Right-aligned control: a "see all" action, sort tabs, a count.
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Row(
      crossAxisAlignment: CrossAxisAlignment.end,
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                title,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontFamily: Typo.display,
                  fontSize: 22,
                  height: 1.2,
                  color: t.ink,
                ),
              ),
              if (subtitle != null) ...[
                Gap.hXs,
                Text(
                  subtitle!,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontFamily: Typo.mono,
                    fontSize: 11,
                    height: 1.3,
                    color: t.inkFaint,
                  ),
                ),
              ],
            ],
          ),
        ),
        if (trailing != null) ...[
          Gap.wMd,
          trailing!,
        ],
      ],
    );
  }
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

/// A text field themed onto the glass tokens.
///
/// Wrapping [TextField] rather than restyling a Material `InputDecoration` at
/// every call site keeps focus, error and disabled borders consistent — and the
/// accent colour in the focused border is what makes the field feel part of the
/// glass system instead of a browser control dropped onto it.
class GlassTextField extends StatelessWidget {
  const GlassTextField({
    super.key,
    this.controller,
    this.label,
    this.hint,
    this.obscure = false,
    this.prefixIcon,
    this.keyboardType,
    this.maxLines = 1,
    this.onSubmitted,
    this.enabled = true,
    this.onChanged,
    this.focusNode,
    this.suffixIcon,
    this.autofocus = false,
  });

  final TextEditingController? controller;

  /// Rendered as a small mono caption above the field, not as a floating label:
  /// a floating label inside a two-line textarea has nowhere sensible to sit.
  final String? label;

  final String? hint;
  final bool obscure;
  final IconData? prefixIcon;
  final TextInputType? keyboardType;
  final int maxLines;
  final ValueChanged<String>? onSubmitted;
  final bool enabled;
  final ValueChanged<String>? onChanged;
  final FocusNode? focusNode;
  final Widget? suffixIcon;
  final bool autofocus;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    final field = TextField(
      controller: controller,
      focusNode: focusNode,
      enabled: enabled,
      obscureText: obscure,
      keyboardType: keyboardType,
      maxLines: obscure ? 1 : maxLines,
      autofocus: autofocus,
      onChanged: onChanged,
      onSubmitted: onSubmitted,
      cursorColor: t.accent,
      style: TextStyle(
        fontFamily: Typo.sans,
        fontSize: 13.5,
        height: 1.35,
        color: enabled ? t.ink : t.inkFaint,
      ),
      decoration: InputDecoration(
        isDense: true,
        filled: true,
        fillColor: t.ink.withValues(alpha: 0.04),
        hintText: hint,
        hintStyle: TextStyle(
          fontFamily: Typo.sans,
          fontSize: 13.5,
          color: t.inkFaint,
        ),
        prefixIcon: prefixIcon == null
            ? null
            : Icon(prefixIcon, size: 16, color: t.inkFaint),
        prefixIconConstraints: const BoxConstraints(minWidth: 40, minHeight: 40),
        suffixIcon: suffixIcon,
        contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 13),
        border: OutlineInputBorder(
          borderRadius: Radii.controlRadius,
          borderSide: BorderSide(color: t.stroke),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: Radii.controlRadius,
          borderSide: BorderSide(color: t.stroke),
        ),
        disabledBorder: OutlineInputBorder(
          borderRadius: Radii.controlRadius,
          borderSide: BorderSide(color: t.stroke.withValues(alpha: 0.5)),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: Radii.controlRadius,
          borderSide: BorderSide(color: t.accent.withValues(alpha: 0.6)),
        ),
        errorBorder: OutlineInputBorder(
          borderRadius: Radii.controlRadius,
          borderSide: BorderSide(color: t.danger.withValues(alpha: 0.6)),
        ),
        focusedErrorBorder: OutlineInputBorder(
          borderRadius: Radii.controlRadius,
          borderSide: BorderSide(color: t.danger),
        ),
      ),
    );

    if (label == null) return field;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        Text(
          label!.toUpperCase(),
          style: TextStyle(
            fontFamily: Typo.mono,
            fontSize: 10,
            height: 1.2,
            letterSpacing: 0.12,
            color: t.inkFaint,
          ),
        ),
        Gap.hSm,
        field,
      ],
    );
  }
}

// ---------------------------------------------------------------------------
// Dashboard tiles
// ---------------------------------------------------------------------------

/// One number on the admin dashboard, on its own glass panel.
///
/// It takes a pre-formatted [value] rather than a number because every stat on
/// the dashboard is formatted differently — bytes, hours, a plain count — and
/// pushing that choice into the tile would mean the tile had to know about
/// library sizes.
class StatTile extends StatelessWidget {
  const StatTile({
    super.key,
    required this.label,
    required this.value,
    this.icon,
    this.tone = ChipTone.neutral,
    this.footer,
  });

  final String label;
  final String value;
  final IconData? icon;
  final ChipTone tone;

  /// Optional third line: a trend, a limit, a share of total.
  final Widget? footer;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final color = _toneColor(tone, t);

    return Glass(
      padding: const EdgeInsets.all(Gap.lg),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          if (icon != null) ...[
            DecoratedBox(
              decoration: BoxDecoration(
                color: color.withValues(alpha: 0.12),
                borderRadius: Radii.controlRadius,
              ),
              child: SizedBox(
                width: 34,
                height: 34,
                child: Icon(icon, size: 17, color: color),
              ),
            ),
            Gap.hMd,
          ],
          Text(
            value,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              fontFamily: Typo.display,
              fontSize: 26,
              height: 1.15,
              color: t.ink,
            ),
          ),
          Gap.hXs,
          Text(
            label.toUpperCase(),
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              fontFamily: Typo.mono,
              fontSize: 10,
              height: 1.3,
              letterSpacing: 0.12,
              color: t.inkFaint,
            ),
          ),
          if (footer != null) ...[
            Gap.hSm,
            footer!,
          ],
        ],
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Loading and status
// ---------------------------------------------------------------------------

/// Slides a gradient across its own box.
///
/// This is the Flutter equivalent of the original's `shimmer` keyframe, which
/// moved a translucent gradient from `translateX(-100%)` to `translateX(100%)`.
/// Transforming the gradient's shader rather than a child widget means the sweep
/// costs no extra layer and cannot be clipped by a rounded parent.
class _SlideGradient extends GradientTransform {
  const _SlideGradient(this.percent);

  /// Position in the range -1..1: -1 is fully off the left edge, 1 fully off the
  /// right.
  final double percent;

  @override
  Matrix4? transform(Rect bounds, {TextDirection? textDirection}) =>
      Matrix4.translationValues(bounds.width * percent, 0, 0);
}

/// A shimmering placeholder block, the port of the original's `.skeleton`.
///
/// The sheen only exists to say "this is coming"; a viewer who has asked for
/// reduced motion or who is in lite mode gets the same block without the sweep,
/// because a page of twenty pulsing rectangles is exactly the kind of noise
/// those settings exist to remove.
class Skeleton extends StatefulWidget {
  const Skeleton({super.key, this.width, this.height, this.borderRadius});

  final double? width;
  final double? height;

  /// Defaults to [Radii.controlRadius] (12), as `.skeleton` did.
  final BorderRadius? borderRadius;

  @override
  State<Skeleton> createState() => _SkeletonState();
}

class _SkeletonState extends State<Skeleton> with SingleTickerProviderStateMixin {
  late final AnimationController _controller = AnimationController(
    vsync: this,
    // 1.6s, matching `animation: shimmer 1.6s infinite`.
    duration: const Duration(milliseconds: 1600),
  );

  bool _animate = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final reduceMotion = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    final next = !reduceMotion && !context.tokens.liteMode;
    if (next == _animate) return;
    _animate = next;
    if (next) {
      _controller.repeat();
    } else {
      _controller.stop();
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
    final radius = widget.borderRadius ?? Radii.controlRadius;

    return SizedBox(
      width: widget.width,
      height: widget.height,
      child: ClipRRect(
        borderRadius: radius,
        child: Stack(
          fit: StackFit.expand,
          children: [
            // `rgba(255,246,232,0.055)`, which is exactly the token's alpha.
            DecoratedBox(
              decoration: BoxDecoration(color: t.glass, borderRadius: radius),
            ),
            if (_animate)
              AnimatedBuilder(
                animation: _controller,
                builder: (context, _) => DecoratedBox(
                  decoration: BoxDecoration(
                    borderRadius: radius,
                    gradient: LinearGradient(
                      begin: Alignment.centerLeft,
                      end: Alignment.centerRight,
                      colors: [
                        Colors.transparent,
                        t.accent3.withValues(alpha: 0.13),
                        Colors.transparent,
                      ],
                      stops: const [0.0, 0.5, 1.0],
                      transform: _SlideGradient(_controller.value * 2 - 1),
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

/// The pulsing ring the original used to mark a live viewer.
///
/// It is a status light, so it earns its animation: a static dot next to "3
/// watching" reads as a decoration, and a dot that pulses reads as something
/// happening right now.
class LiveDot extends StatefulWidget {
  const LiveDot({super.key, this.size = 8, this.color, this.label});

  /// Diameter of the core dot. The ring expands to 12px regardless, matching
  /// `pulse-ring`.
  final double size;

  /// Defaults to the accent.
  final Color? color;

  /// Optional caption to the right of the dot, set in mono.
  final String? label;

  @override
  State<LiveDot> createState() => _LiveDotState();
}

class _LiveDotState extends State<LiveDot> with SingleTickerProviderStateMixin {
  late final AnimationController _controller = AnimationController(
    vsync: this,
    // 2s, matching `animation: pulse-ring 2s infinite`.
    duration: const Duration(seconds: 2),
  );

  bool _animate = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final reduceMotion = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    final next = !reduceMotion && !context.tokens.liteMode;
    if (next == _animate) return;
    _animate = next;
    if (next) {
      _controller.repeat();
    } else {
      _controller.stop();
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
    final color = widget.color ?? t.accent;

    final dot = AnimatedBuilder(
      animation: _controller,
      builder: (context, _) {
        // The keyframes hold the ring at its widest and fully transparent from
        // 70% to 100%, so the expansion is compressed into the first 70% — that
        // pause is what makes the pulse read as a heartbeat rather than a
        // strobe.
        final v = (_controller.value / 0.7).clamp(0.0, 1.0);
        final eased = Curves.easeOut.transform(v);
        return SizedBox(
          width: widget.size,
          height: widget.size,
          child: DecoratedBox(
            decoration: BoxDecoration(
              color: color,
              shape: BoxShape.circle,
              boxShadow: _animate
                  ? [
                      BoxShadow(
                        color: color.withValues(alpha: 0.45 * (1 - eased)),
                        spreadRadius: 12 * eased,
                      ),
                    ]
                  : null,
            ),
          ),
        );
      },
    );

    if (widget.label == null) return dot;

    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        dot,
        Gap.wSm,
        Text(
          widget.label!,
          style: TextStyle(
            fontFamily: Typo.mono,
            fontSize: 11,
            color: t.inkDim,
          ),
        ),
      ],
    );
  }
}

/// A determinate progress bar in the accent gradient, with an optional sweep for
/// work whose length is not yet known.
class ProgressBar extends StatefulWidget {
  const ProgressBar({
    super.key,
    required this.value,
    this.height = 6,
    this.showShimmer = false,
    this.trackColor,
  });

  /// Completion in the range 0..1. Values outside it are clamped, because a
  /// server-reported fraction is never worth crashing a UI over.
  final double value;

  final double height;

  /// Adds the shimmer sweep. Used while a conversion is running but its total
  /// size is unknown, so a stalled-looking bar never implies a stall.
  final bool showShimmer;

  /// Defaults to a 12%-white track, the original's `bg-white/20`.
  final Color? trackColor;

  @override
  State<ProgressBar> createState() => _ProgressBarState();
}

class _ProgressBarState extends State<ProgressBar> with SingleTickerProviderStateMixin {
  late final AnimationController _controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1600),
  );

  bool _animate = false;

  /// Starts or stops the sweep to match [ProgressBar.showShimmer] and the
  /// viewer's motion preferences. Called from both dependency changes and widget
  /// updates, since `showShimmer` alone can flip either way.
  void _syncAnimation() {
    final reduceMotion = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    final next = widget.showShimmer && !reduceMotion && !context.tokens.liteMode;
    if (next == _animate) return;
    _animate = next;
    if (next) {
      _controller.repeat();
    } else {
      _controller.stop();
    }
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _syncAnimation();
  }

  @override
  void didUpdateWidget(ProgressBar oldWidget) {
    super.didUpdateWidget(oldWidget);
    _syncAnimation();
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final fraction = widget.value.clamp(0.0, 1.0);
    final radius = BorderRadius.all(Radius.circular(widget.height / 2));

    return SizedBox(
      height: widget.height,
      child: ClipRRect(
        borderRadius: radius,
        child: Stack(
          fit: StackFit.expand,
          children: [
            DecoratedBox(
              decoration: BoxDecoration(
                color: widget.trackColor ?? t.ink.withValues(alpha: 0.12),
              ),
            ),
            Align(
              alignment: Alignment.centerLeft,
              child: FractionallySizedBox(
                widthFactor: fraction,
                heightFactor: 1,
                child: DecoratedBox(
                  decoration: BoxDecoration(gradient: t.accentGradient),
                ),
              ),
            ),
            if (_animate)
              IgnorePointer(
                child: AnimatedBuilder(
                  animation: _controller,
                  builder: (context, _) => DecoratedBox(
                    decoration: BoxDecoration(
                      gradient: LinearGradient(
                        begin: Alignment.centerLeft,
                        end: Alignment.centerRight,
                        colors: [
                          Colors.transparent,
                          t.ink.withValues(alpha: 0.22),
                          Colors.transparent,
                        ],
                        stops: const [0.0, 0.5, 1.0],
                        transform: _SlideGradient(_controller.value * 2 - 1),
                      ),
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Placeholders and errors
// ---------------------------------------------------------------------------

/// The panel shown where content would be if there were any.
///
/// It is glass and centred rather than a bare line of text, because an empty
/// state is a real answer to the viewer's request and deserves the same surface
/// as the content would have had.
class EmptyState extends StatelessWidget {
  const EmptyState({
    super.key,
    required this.title,
    this.icon,
    this.message,
    this.action,
  });

  final String title;

  /// Drawn inside an accent-tinted circle above the title.
  final IconData? icon;

  final String? message;

  /// A call to action, usually an [AccentButton] or a ghost one.
  final Widget? action;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 560),
        child: Glass(
          padding: const EdgeInsets.symmetric(horizontal: Gap.xxl, vertical: 48),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (icon != null) ...[
                DecoratedBox(
                  decoration: BoxDecoration(
                    color: t.accent.withValues(alpha: 0.1),
                    shape: BoxShape.circle,
                  ),
                  child: SizedBox(
                    width: 56,
                    height: 56,
                    child: Icon(icon, size: 24, color: t.accent),
                  ),
                ),
                Gap.hLg,
              ],
              Text(
                title,
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontFamily: Typo.display,
                  fontSize: 23,
                  height: 1.25,
                  color: t.ink,
                ),
              ),
              if (message != null) ...[
                Gap.hSm,
                ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 380),
                  child: Text(
                    message!,
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      fontFamily: Typo.sans,
                      fontSize: 13.5,
                      height: 1.5,
                      color: t.inkDim,
                    ),
                  ),
                ),
              ],
              if (action != null) ...[
                Gap.hXl,
                action!,
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// The panel shown when a request failed.
///
/// [onRetry] is optional because not every failure is retryable — a missing
/// film is not — but when the caller can retry, the button is right there in the
/// panel rather than leaving the viewer to guess that reloading might help.
class ErrorState extends StatelessWidget {
  const ErrorState({super.key, required this.message, this.onRetry, this.hint});

  final String message;

  /// Re-runs the failed request. Omitted when retrying cannot help.
  final VoidCallback? onRetry;

  /// A mono footnote: the base URL, a status code, a "is the server running"
  /// prompt. The original used it to point at the port the API should be on.
  final String? hint;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 520),
        child: Glass(
          padding: const EdgeInsets.all(Gap.xxl),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.warning_amber_rounded, size: 30, color: t.warn),
              Gap.hMd,
              Text(
                'Something went wrong',
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontFamily: Typo.display,
                  fontSize: 20,
                  height: 1.25,
                  color: t.ink,
                ),
              ),
              Gap.hSm,
              Text(
                message,
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontFamily: Typo.sans,
                  fontSize: 13.5,
                  height: 1.5,
                  color: t.inkDim,
                ),
              ),
              if (hint != null) ...[
                Gap.hMd,
                Text(
                  hint!,
                  textAlign: TextAlign.center,
                  style: TextStyle(
                    fontFamily: Typo.mono,
                    fontSize: 11,
                    height: 1.4,
                    color: t.inkFaint,
                  ),
                ),
              ],
              if (onRetry != null) ...[
                Gap.hXl,
                AccentButton(
                  label: 'Try again',
                  icon: Icons.refresh,
                  variant: AccentButtonVariant.ghost,
                  onPressed: onRetry,
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------------------

/// A two-button confirmation over a dimmed page.
///
/// Deleting a film, clearing progress and deleting a slide are all irreversible
/// from the UI, so they all come through here rather than each screen inventing
/// its own dialog. The scrim is a neutral black at 60% — the one colour that is
/// hardcoded in this file, because a tinted scrim would let the page's own
/// accent bleed into the modal's.
class ConfirmDialog extends StatelessWidget {
  const ConfirmDialog({
    super.key,
    required this.title,
    required this.message,
    this.confirmLabel = 'Confirm',
    this.cancelLabel = 'Cancel',
    this.destructive = false,
  });

  final String title;
  final String message;

  /// The verb, not "OK": "Delete film" tells the viewer what the button does.
  final String confirmLabel;

  final String cancelLabel;

  /// Paints the confirm button in the danger tone.
  final bool destructive;

  /// Shows the dialog and resolves to whether the viewer confirmed.
  ///
  /// Dismissing by tapping the scrim or pressing Escape resolves to false, which
  /// is what makes `if (await ConfirmDialog.show(...))` safe to write.
  static Future<bool> show(
    BuildContext context, {
    required String title,
    required String message,
    String confirmLabel = 'Confirm',
    String cancelLabel = 'Cancel',
    bool destructive = false,
  }) async {
    final result = await showDialog<bool>(
      context: context,
      barrierColor: const Color(0x99000000),
      builder: (context) => ConfirmDialog(
        title: title,
        message: message,
        confirmLabel: confirmLabel,
        cancelLabel: cancelLabel,
        destructive: destructive,
      ),
    );
    return result ?? false;
  }

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Dialog(
      backgroundColor: Colors.transparent,
      elevation: 0,
      insetPadding: const EdgeInsets.symmetric(horizontal: Gap.xl, vertical: Gap.xl),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 420),
        child: Glass(
          strong: true,
          sheen: false,
          padding: const EdgeInsets.all(Gap.xl),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                title,
                style: TextStyle(
                  fontFamily: Typo.display,
                  fontSize: 21,
                  height: 1.25,
                  color: t.ink,
                ),
              ),
              Gap.hSm,
              Text(
                message,
                style: TextStyle(
                  fontFamily: Typo.sans,
                  fontSize: 13.5,
                  height: 1.5,
                  color: t.inkDim,
                ),
              ),
              Gap.hXl,
              Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  AccentButton(
                    label: cancelLabel,
                    variant: AccentButtonVariant.ghost,
                    onPressed: () => Navigator.of(context).pop(false),
                  ),
                  Gap.wMd,
                  AccentButton(
                    label: confirmLabel,
                    variant: destructive
                        ? AccentButtonVariant.danger
                        : AccentButtonVariant.filled,
                    onPressed: () => Navigator.of(context).pop(true),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}
