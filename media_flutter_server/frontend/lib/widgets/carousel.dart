import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:visibility_detector/visibility_detector.dart';

import '../core/models.dart';
import '../design/glass.dart';
import '../design/tokens.dart';

/// The home page hero: a slideshow of images uploaded from the admin panel.
///
/// There is no featured film behind this — the slides are decoration, so the
/// component degrades quietly rather than loudly. With no slides it renders
/// nothing at all and the caller decides what to put in their place, which is how
/// the home page falls back to its brand strip.
///
/// Autoplay stops when the pointer is over the carousel, when it scrolls out of
/// the viewport, and when the viewer has asked for reduced motion — an image that
/// changes on its own is exactly what that setting is about. It also stops in
/// lite mode, where the bar is omitted entirely rather than sitting frozen.
class HomeCarousel extends StatefulWidget {
  const HomeCarousel({
    super.key,
    required this.slides,
    this.onTap,
    this.height,
    this.interval = const Duration(seconds: 6),
    this.headerOverlap = 0,
  });

  /// The slides, in order. An empty list renders nothing.
  final List<CarouselSlide> slides;

  /// Called with the slide the viewer clicked.
  final ValueChanged<CarouselSlide>? onTap;

  /// Hero height. Defaults to `clamp(300, 58vh, 640)`, as the original did.
  final double? height;

  /// How long a slide is held. Six seconds is the original's cadence: long enough
  /// to read a caption, short enough that the hero is not a static banner.
  final Duration interval;

  /// How far the hero tucks up under the sticky header.
  ///
  /// Zero by default so a plain embedding is never pulled out of its place; the
  /// home page passes 72, which is the negative margin the original applied to
  /// its hero. This requires the ancestor to not clip its children (a `Stack`
  /// with `Clip.none` or a scroll view), which is what a floating header needs
  /// anyway.
  final double headerOverlap;

  @override
  State<HomeCarousel> createState() => _HomeCarouselState();
}

class _HomeCarouselState extends State<HomeCarousel>
    with SingleTickerProviderStateMixin {
  /// Cross-fade length, matching the original's 1.1s.
  static const Duration _fade = Duration(milliseconds: 1100);

  /// Cross-fade when motion is dialled down: the slide still changes, it just
  /// does not perform.
  static const Duration _fadeReduced = Duration(milliseconds: 350);

  /// Touch swipe threshold, matching the original's 48px.
  static const double _swipeThreshold = 48;

  late final AnimationController _progress;
  final GlobalKey _visibilityKey = GlobalKey();

  int _index = 0;
  int? _precachedFor;
  double _dragDx = 0;
  bool _hovering = false;
  bool _visible = true;
  bool _motionAllowed = true;

  @override
  void initState() {
    super.initState();
    _progress = AnimationController(vsync: this, duration: widget.interval)
      ..addStatusListener(_onProgressStatus);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final reduceMotion = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    _motionAllowed = !reduceMotion && !context.tokens.liteMode;
    _syncPlayback();
  }

  @override
  void didUpdateWidget(HomeCarousel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.interval != widget.interval) {
      _progress.duration = widget.interval;
    }
    // Slides can shrink under us if the admin deletes one in another tab.
    if (_index >= widget.slides.length) _index = 0;
    _syncPlayback();
  }

  @override
  void dispose() {
    _progress.dispose();
    super.dispose();
  }

  /// The timer is the animation controller itself, so the progress bar and the
  /// slide change can never disagree, and pausing holds the bar where it is
  /// rather than restarting it.
  bool get _autoplay =>
      widget.slides.length > 1 && _motionAllowed && !_hovering && _visible;

  void _syncPlayback() {
    if (_autoplay) {
      if (!_progress.isAnimating) _progress.forward();
    } else if (_progress.isAnimating) {
      _progress.stop();
    }
  }

  void _onProgressStatus(AnimationStatus status) {
    if (status != AnimationStatus.completed) return;
    // Advancing straight from the status callback would mutate the controller
    // while it is still notifying; one frame's hop keeps the two apart.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      _go(_index + 1);
    });
  }

  /// Moves to [next], wrapping in both directions.
  void _go(int next) {
    final count = widget.slides.length;
    if (count == 0) return;
    setState(() => _index = ((next % count) + count) % count);
    if (_autoplay) {
      _progress.forward(from: 0);
    } else {
      _progress.value = 0;
    }
  }

  KeyEventResult _onKey(FocusNode node, KeyEvent event) {
    if (event is! KeyDownEvent) return KeyEventResult.ignored;
    if (event.logicalKey == LogicalKeyboardKey.arrowLeft) {
      _go(_index - 1);
      return KeyEventResult.handled;
    }
    if (event.logicalKey == LogicalKeyboardKey.arrowRight) {
      _go(_index + 1);
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  /// Loads the slides either side of the current one, so a transition is never a
  /// blank frame — the original warmed the same two neighbours.
  void _precacheNeighbours() {
    final count = widget.slides.length;
    if (count < 2 || !mounted) return;
    for (final step in const [1, -1]) {
      final slide = widget.slides[(_index + step + count) % count];
      precacheImage(
        NetworkImage(carouselImageUrl(slide)),
        context,
        // A slide that will not load is not worth an unhandled error in the
        // console; the visible image has its own fallback.
        onError: (error, stackTrace) {},
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final slides = widget.slides;
    if (slides.isEmpty) return const SizedBox.shrink();

    final t = context.tokens;
    final index = _index < slides.length ? _index : 0;
    final slide = slides[index];
    final count = slides.length;
    final viewport = MediaQuery.sizeOf(context).height;
    final heroHeight = widget.height ?? (viewport * 0.58).clamp(300.0, 640.0);

    if (_precachedFor != index) {
      _precachedFor = index;
      WidgetsBinding.instance.addPostFrameCallback((_) => _precacheNeighbours());
    }

    return LayoutBuilder(
      builder: (context, constraints) {
        final width = constraints.maxWidth;
        final hPad = width < 640 ? Gap.lg : (width < 1024 ? Gap.xl : 40.0);
        final captionSize = (width * 0.024).clamp(19.0, 32.0);

        final hero = SizedBox(
          height: heroHeight,
          child: Stack(
            fit: StackFit.expand,
            children: [
              AnimatedSwitcher(
                duration: _motionAllowed ? _fade : _fadeReduced,
                switchInCurve: Curves.easeOut,
                switchOutCurve: Curves.easeIn,
                // Stacked rather than sized-to-largest: both slides must occupy
                // the same box for the fade to actually cross.
                layoutBuilder: (currentChild, previousChildren) => Stack(
                  fit: StackFit.expand,
                  children: [
                    ...previousChildren,
                    ?currentChild,
                  ],
                ),
                transitionBuilder: (child, animation) =>
                    FadeTransition(opacity: animation, child: child),
                child: SizedBox.expand(
                  key: ValueKey<int>(slide.id),
                  child: Image.network(
                    carouselImageUrl(slide),
                    fit: BoxFit.cover,
                    gaplessPlayback: true,
                    errorBuilder: (context, error, stackTrace) =>
                        const _SlideFallback(),
                    loadingBuilder: (context, child, progress) =>
                        progress == null ? child : const _SlideFallback(),
                  ),
                ),
              ),
              // Two scrims, for two different jobs: one keeps the header
              // legible against a bright image, the other dissolves the hero
              // into the page so it has no hard bottom edge.
              IgnorePointer(
                child: DecoratedBox(
                  decoration: BoxDecoration(
                    gradient: LinearGradient(
                      begin: Alignment.topCenter,
                      end: Alignment.bottomCenter,
                      colors: [
                        t.voidBase.withValues(alpha: 0.75),
                        t.voidBase.withValues(alpha: 0.10),
                        t.voidBase,
                      ],
                      stops: const [0.0, 0.45, 1.0],
                    ),
                  ),
                ),
              ),
              IgnorePointer(
                child: DecoratedBox(
                  decoration: BoxDecoration(
                    gradient: LinearGradient(
                      begin: Alignment.centerLeft,
                      end: Alignment.centerRight,
                      colors: [
                        t.voidBase.withValues(alpha: 0.80),
                        t.voidBase.withValues(alpha: 0.20),
                        t.voidBase.withValues(alpha: 0),
                      ],
                      stops: const [0.0, 0.5, 1.0],
                    ),
                  ),
                ),
              ),
              Positioned(
                left: 0,
                right: 0,
                bottom: 0,
                child: Padding(
                  padding: EdgeInsets.fromLTRB(hPad, 0, hPad, Gap.xxl),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (slide.caption.isNotEmpty)
                        AnimatedSwitcher(
                          duration: const Duration(milliseconds: 450),
                          switchInCurve: Curves.easeOut,
                          switchOutCurve: Curves.easeIn,
                          transitionBuilder: (child, animation) => FadeTransition(
                            opacity: animation,
                            child: SlideTransition(
                              position: Tween<Offset>(
                                begin: const Offset(0, 0.12),
                                end: Offset.zero,
                              ).animate(animation),
                              child: child,
                            ),
                          ),
                          child: ConstrainedBox(
                            key: ValueKey<int>(slide.id),
                            constraints: const BoxConstraints(maxWidth: 680),
                            child: Text(
                              slide.caption,
                              style: TextStyle(
                                fontFamily: Typo.display,
                                fontSize: captionSize,
                                height: 1.3,
                                color: t.ink,
                                shadows: [
                                  Shadow(
                                    color: t.accent.withValues(alpha: 0.55),
                                    blurRadius: 24,
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ),
                      if (count > 1) ...[
                        Gap.hLg,
                        Row(
                          children: [
                            _ArrowPad(
                              onPrevious: () => _go(index - 1),
                              onNext: () => _go(index + 1),
                            ),
                            Gap.hMd,
                            Flexible(
                              child: Wrap(
                                spacing: Gap.sm,
                                runSpacing: Gap.sm,
                                children: [
                                  for (var i = 0; i < count; i++)
                                    _Dot(
                                      active: i == index,
                                      onTap: () => _go(i),
                                      label: 'Go to image ${i + 1} of $count',
                                    ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ],
                    ],
                  ),
                ),
              ),
              // Time until the next slide. It is omitted rather than frozen
              // when autoplay is off: a bar that never fills implies a stall.
              if (count > 1 && _motionAllowed)
                Positioned(
                  left: 0,
                  right: 0,
                  bottom: 0,
                  height: 3,
                  child: DecoratedBox(
                    decoration: BoxDecoration(
                      color: t.ink.withValues(alpha: 0.10),
                    ),
                    child: AnimatedBuilder(
                      animation: _progress,
                      builder: (context, _) => Transform.scale(
                        // scaleX from 0 to 1, reset on every slide — the
                        // original's `carousel-progress` keyframes.
                        scaleX: _progress.value,
                        alignment: Alignment.centerLeft,
                        child: DecoratedBox(
                          decoration: BoxDecoration(gradient: t.accentGradient),
                        ),
                      ),
                    ),
                  ),
                ),
            ],
          ),
        );

        Widget interactive = Focus(
          onKeyEvent: _onKey,
          child: MouseRegion(
            cursor: widget.onTap == null
                ? MouseCursor.defer
                : SystemMouseCursors.click,
            onEnter: (_) {
              setState(() => _hovering = true);
              _syncPlayback();
            },
            onExit: (_) {
              setState(() => _hovering = false);
              _syncPlayback();
            },
            child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: widget.onTap == null ? null : () => widget.onTap!(slide),
              onHorizontalDragStart: (_) => _dragDx = 0,
              onHorizontalDragUpdate: (details) => _dragDx += details.delta.dx,
              onHorizontalDragEnd: (_) {
                if (_dragDx.abs() >= _swipeThreshold) {
                  _go(_dragDx < 0 ? _index + 1 : _index - 1);
                }
                _dragDx = 0;
              },
              child: hero,
            ),
          ),
        );

        if (widget.headerOverlap > 0) {
          // Pulled up under the header by shrinking the slot it occupies and
          // drawing the full-height hero over the top of it. Layout stays honest
          // and the following content keeps its position.
          interactive = Transform.translate(
            offset: Offset(0, -widget.headerOverlap),
            child: SizedBox(
              height: (heroHeight - widget.headerOverlap).clamp(120.0, heroHeight),
              child: OverflowBox(
                alignment: Alignment.bottomCenter,
                minHeight: heroHeight,
                maxHeight: heroHeight,
                child: interactive,
              ),
            ),
          );
        }

        return Semantics(
          container: true,
          label: 'Featured images',
          child: VisibilityDetector(
            key: _visibilityKey,
            onVisibilityChanged: (info) {
              final visible = info.visibleFraction > 0;
              if (visible == _visible) return;
              setState(() => _visible = visible);
              _syncPlayback();
            },
            child: interactive,
          ),
        );
      },
    );
  }
}

/// The glass pill holding the previous/next arrows.
class _ArrowPad extends StatelessWidget {
  const _ArrowPad({required this.onPrevious, required this.onNext});

  final VoidCallback onPrevious;
  final VoidCallback onNext;

  @override
  Widget build(BuildContext context) {
    return Glass(
      padding: const EdgeInsets.all(Gap.xs),
      borderRadius: Radii.chipRadius,
      sheen: false,
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          _ArrowButton(
            icon: Icons.chevron_left_rounded,
            label: 'Previous image',
            onTap: onPrevious,
          ),
          _ArrowButton(
            icon: Icons.chevron_right_rounded,
            label: 'Next image',
            onTap: onNext,
          ),
        ],
      ),
    );
  }
}

/// One round arrow inside [_ArrowPad].
class _ArrowButton extends StatefulWidget {
  const _ArrowButton({
    required this.icon,
    required this.label,
    required this.onTap,
  });

  final IconData icon;
  final String label;
  final VoidCallback onTap;

  @override
  State<_ArrowButton> createState() => _ArrowButtonState();
}

class _ArrowButtonState extends State<_ArrowButton> {
  bool _hovered = false;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Semantics(
      button: true,
      label: widget.label,
      child: MouseRegion(
        cursor: SystemMouseCursors.click,
        onEnter: (_) => setState(() => _hovered = true),
        onExit: (_) => setState(() => _hovered = false),
        child: GestureDetector(
          onTap: widget.onTap,
          behavior: HitTestBehavior.opaque,
          child: DecoratedBox(
            decoration: BoxDecoration(
              color: _hovered ? t.ink.withValues(alpha: 0.05) : Colors.transparent,
              shape: BoxShape.circle,
            ),
            child: SizedBox(
              width: 32,
              height: 32,
              child: Icon(
                widget.icon,
                size: 18,
                color: _hovered ? t.accent : t.inkDim,
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// One dot indicator. The active dot stretches into a bar in the accent
/// gradient, which is both the state and the affordance to click it.
class _Dot extends StatelessWidget {
  const _Dot({required this.active, required this.onTap, required this.label});

  final bool active;
  final VoidCallback onTap;
  final String label;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Semantics(
      button: true,
      selected: active,
      label: label,
      child: MouseRegion(
        cursor: SystemMouseCursors.click,
        child: GestureDetector(
          onTap: onTap,
          behavior: HitTestBehavior.opaque,
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: Gap.sm),
            child: AnimatedContainer(
              duration: const Duration(milliseconds: 300),
              curve: Curves.easeOut,
              width: active ? 24 : 6,
              height: 6,
              decoration: BoxDecoration(
                gradient: active ? t.accentGradient : null,
                color: active ? null : t.ink.withValues(alpha: 0.30),
                borderRadius: Radii.chipRadius,
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// What a slide shows while its image loads, or if it never does.
///
/// A gradient of the page's own void colours rather than a grey box: the caption
/// and the controls sit on top of this, and they have to stay readable.
class _SlideFallback extends StatelessWidget {
  const _SlideFallback();

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    return DecoratedBox(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [t.void3, t.void2, t.voidBase],
        ),
      ),
    );
  }
}
