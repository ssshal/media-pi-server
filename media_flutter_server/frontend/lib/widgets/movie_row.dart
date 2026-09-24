import 'dart:math' as math;

import 'package:flutter/gestures.dart' show PointerDeviceKind;
import 'package:flutter/material.dart';

import '../core/models.dart';
import '../design/glass.dart';
import '../design/tokens.dart';
import '../design/ui.dart';
import 'movie_card.dart';

/// A horizontally scrolling shelf of films, with a heading and a "see all"
/// action.
///
/// The original used CSS scroll snap with edge fades and two nudge buttons. All
/// three survive here: the snap is a [ScrollPhysics] that settles on a card
/// boundary, and the nudge buttons exist because a shelf is the one place where
/// a viewer can be looking at films they cannot reach — a desktop mouse has no
/// natural horizontal scroll.
///
/// The shelf hides itself when it has nothing to show. A heading over an empty
/// row reads as a bug, and the caller usually has a better answer for that case
/// (a skeleton, or nothing at all).
class MovieRow extends StatefulWidget {
  const MovieRow({
    super.key,
    required this.title,
    required this.movies,
    this.subtitle,
    this.action,
    this.onSeeAll,
    this.seeAllLabel = 'See all',
    this.onTap,
    this.loading = false,
    this.cardWidth,
    this.progressFor,
  });

  final String title;
  final List<Movie> movies;
  final String? subtitle;

  /// A custom control for the heading's right edge. Wins over [onSeeAll].
  final Widget? action;

  /// Builds a default "see all" pill when given, for the common case.
  final VoidCallback? onSeeAll;
  final String seeAllLabel;

  /// Called with the film the viewer picked.
  final void Function(Movie movie)? onTap;

  /// Shows placeholder cards. Existing films stay on screen and the skeletons go
  /// after them, so a refresh never blanks a shelf the viewer is reading.
  final bool loading;

  /// Card width. Defaults to the original's 168 / 190 / 212 by breakpoint.
  final double? cardWidth;

  /// Supplying this turns the shelf into a "Continue watching" row: the card
  /// draws the viewer's own position in its bottom edge.
  final LocalProgress? Function(Movie movie)? progressFor;

  @override
  State<MovieRow> createState() => _MovieRowState();
}

class _MovieRowState extends State<MovieRow> {
  final ScrollController _controller = ScrollController();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  /// Scrolls by most of a screenful, matching the original's
  /// `scrollBy(clientWidth * 0.8)`: a nudge that lands on the same cards you
  /// just read is not a nudge.
  void _nudge(int direction) {
    if (!_controller.hasClients) return;
    final position = _controller.position;
    final delta = math.max(position.viewportDimension * 0.8, 300.0);
    final target = (position.pixels + direction * delta)
        .clamp(position.minScrollExtent, position.maxScrollExtent);
    _controller.animateTo(
      target,
      duration: const Duration(milliseconds: 420),
      curve: Curves.easeOutCubic,
    );
  }

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final movies = widget.movies;
    final skeletonCount = widget.loading ? 3 : 0;

    if (movies.isEmpty && !widget.loading) return const SizedBox.shrink();

    return LayoutBuilder(
      builder: (context, constraints) {
        final width = constraints.maxWidth;
        final hPad = width < 640 ? Gap.lg : (width < 1024 ? Gap.xl : 40.0);
        final cardWidth =
            widget.cardWidth ?? (width < 640 ? 168.0 : (width < 1024 ? 190.0 : 212.0));
        final showArrows = width >= 640;

        final trailing = <Widget>[
          if (widget.action != null)
            widget.action!
          else if (widget.onSeeAll != null)
            AccentButton(
              label: widget.seeAllLabel,
              icon: Icons.arrow_forward_rounded,
              variant: AccentButtonVariant.ghost,
              onPressed: widget.onSeeAll,
            ),
          if (showArrows) ...[
            Gap.wSm,
            _NudgeButton(
              icon: Icons.chevron_left_rounded,
              tooltip: 'Scroll left',
              onTap: () => _nudge(-1),
            ),
            Gap.wXs,
            _NudgeButton(
              icon: Icons.chevron_right_rounded,
              tooltip: 'Scroll right',
              onTap: () => _nudge(1),
            ),
          ],
        ];

        // The snap grid is card + gap; the leading padding is carried so the
        // first card's left edge is a snap position too.
        final extent = cardWidth + Gap.lg;

        // A horizontal viewport has to be given a bounded height, and the shelf
        // knows its own: a 2:3 poster plus the title block. Deriving it here
        // rather than accepting one keeps the row the exact height of its cards,
        // so a shelf never reserves space it does not use.
        final shelfHeight = cardWidth * 1.5 + kMovieCardFooterExtent;

        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: EdgeInsets.symmetric(horizontal: hPad),
              child: SectionHeading(
                title: widget.title,
                subtitle: widget.subtitle,
                trailing: trailing.isEmpty
                    ? null
                    : Row(mainAxisSize: MainAxisSize.min, children: trailing),
              ),
            ),
            Gap.hMd,
            SizedBox(
              // A little slack, so the card's ambient shadow and its tilt have
              // somewhere to land.
              height: shelfHeight + Gap.sm,
              child: Stack(
                clipBehavior: Clip.none,
                children: [
                  ScrollConfiguration(
                    behavior: const _ShelfScrollBehavior(),
                    child: ListView.builder(
                      controller: _controller,
                      scrollDirection: Axis.horizontal,
                      // The 3D tilt and the gloss are painted outside the card's
                      // box while the pointer is over it, so the shelf must not
                      // clip its own children.
                      clipBehavior: Clip.none,
                      physics: t.liteMode
                          ? const ClampingScrollPhysics()
                          : _SnapScrollPhysics(itemExtent: extent, leading: hPad),
                      padding: EdgeInsets.symmetric(horizontal: hPad),
                      itemCount: movies.length + skeletonCount,
                      itemBuilder: (context, index) {
                        final isLast =
                            index == movies.length + skeletonCount - 1;
                        final child = index < movies.length
                            ? MovieCard(
                                movie: movies[index],
                                width: cardWidth,
                                progress: widget.progressFor?.call(movies[index]),
                                onTap: widget.onTap == null
                                    ? null
                                    : () => widget.onTap!(movies[index]),
                              )
                            : MovieCardSkeleton(width: cardWidth);

                        return Padding(
                          padding: EdgeInsets.only(right: isLast ? 0 : Gap.lg),
                          child: child,
                        );
                      },
                    ),
                  ),
                  const Positioned(
                    top: 0,
                    bottom: 0,
                    left: 0,
                    width: 40,
                    child: IgnorePointer(child: _EdgeFade(fromLeft: true)),
                  ),
                  const Positioned(
                    top: 0,
                    bottom: 0,
                    right: 0,
                    width: 40,
                    child: IgnorePointer(child: _EdgeFade(fromLeft: false)),
                  ),
                ],
              ),
            ),
          ],
        );
      },
    );
  }
}

/// The fade that lets a shelf bleed off the edge of the page instead of ending
/// in a hard cut at the viewport.
///
/// It fades to the page's own [DesignTokens.voidBase] at zero alpha rather than
/// to `Colors.transparent`, which is black — fading to black leaves a visible
/// grey band over the aurora.
class _EdgeFade extends StatelessWidget {
  const _EdgeFade({required this.fromLeft});

  /// True fades from the page colour into the artwork on the left edge, false
  /// mirrors it on the right.
  final bool fromLeft;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    return DecoratedBox(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: fromLeft ? Alignment.centerLeft : Alignment.centerRight,
          end: fromLeft ? Alignment.centerRight : Alignment.centerLeft,
          colors: [t.voidBase, t.voidBase.withValues(alpha: 0)],
        ),
      ),
    );
  }
}

/// One of the two round chevron buttons in the shelf heading.
class _NudgeButton extends StatelessWidget {
  const _NudgeButton({
    required this.icon,
    required this.tooltip,
    required this.onTap,
  });

  final IconData icon;
  final String tooltip;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    return Tooltip(
      message: tooltip,
      child: Semantics(
        button: true,
        label: tooltip,
        child: MouseRegion(
          cursor: SystemMouseCursors.click,
          child: GestureDetector(
            onTap: onTap,
            behavior: HitTestBehavior.opaque,
            child: Glass(
              width: 36,
              height: 36,
              padding: EdgeInsets.zero,
              borderRadius: Radii.chipRadius,
              sheen: false,
              child: Center(
                child: Icon(icon, size: 18, color: t.inkDim),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Hides the scrollbar and lets a mouse drag a shelf, which is the only way to
/// scroll one horizontally on a desktop without a trackpad.
class _ShelfScrollBehavior extends MaterialScrollBehavior {
  const _ShelfScrollBehavior();

  @override
  Widget buildScrollbar(
    BuildContext context,
    Widget child,
    ScrollableDetails details,
  ) =>
      child;

  @override
  Set<PointerDeviceKind> get dragDevices => const {
        PointerDeviceKind.touch,
        PointerDeviceKind.mouse,
        PointerDeviceKind.trackpad,
        PointerDeviceKind.stylus,
      };
}

/// Scroll physics that settle a shelf on a card boundary.
///
/// This is the Flutter counterpart of `scroll-snap-type: x proximity`. Flutter
/// has no snap support in its scrollables, so the snap is expressed where it
/// actually happens — in the ballistic simulation that runs after the pointer
/// lifts. The fling is projected forward first, so a fast swipe carries past
/// several cards instead of rubber-banding back to the one it started on.
class _SnapScrollPhysics extends ScrollPhysics {
  const _SnapScrollPhysics({
    required this.itemExtent,
    required this.leading,
    super.parent,
  });

  /// Card plus gap: the distance between two snap positions.
  final double itemExtent;

  /// Leading padding, so the first snap position lines up with the first card.
  final double leading;

  /// How far a fling is projected before the target is chosen, in seconds.
  static const double _projection = 0.12;

  static const SpringDescription _spring = SpringDescription(
    mass: 1,
    stiffness: 220,
    damping: 28,
  );

  @override
  _SnapScrollPhysics applyTo(ScrollPhysics? ancestor) => _SnapScrollPhysics(
        itemExtent: itemExtent,
        leading: leading,
        parent: buildParent(ancestor),
      );

  @override
  Simulation? createBallisticSimulation(
    ScrollMetrics position,
    double velocity,
  ) {
    if (itemExtent <= 0 || !position.hasPixels || position.outOfRange) {
      return super.createBallisticSimulation(position, velocity);
    }

    final projected = position.pixels + velocity * _projection;
    final index = ((projected - leading) / itemExtent).round();
    final target = (leading + index * itemExtent)
        .clamp(position.minScrollExtent, position.maxScrollExtent);

    if ((target - position.pixels).abs() < 0.5) {
      return super.createBallisticSimulation(position, velocity);
    }

    return ScrollSpringSimulation(_spring, position.pixels, target, velocity);
  }
}
