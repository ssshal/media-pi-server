import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../core/models.dart';
import '../core/site_provider.dart';
import '../design/glass.dart';
import '../design/tilt.dart';
import '../design/tokens.dart';
import '../design/ui.dart';

/// Vertical space a [MovieCard] spends under its 2:3 poster: the gap plus the
/// two-line title block.
///
/// Exposed because a grid has to give every cell at least `poster + this` or the
/// title is clipped by its own cell. Keeping the number here, next to the layout
/// that needs it, is what stops the two drifting apart.
const double kMovieCardFooterExtent = 44;

/// A film's poster as a card: artwork, title, year and runtime, and the badges a
/// viewer needs to decide whether to open it.
///
/// The original ported a CSS 3D tilt with a pointer-tracked gloss, and that is
/// kept: at ±8° it reads as depth, and the poster art is the only thing on the
/// page worth tilting. Every state the card can be in has a real treatment —
/// saved, still being converted, half watched, or with no poster at all — because
/// a grid of films is exactly where a grey placeholder box would be most obvious.
class MovieCard extends StatefulWidget {
  const MovieCard({
    super.key,
    required this.movie,
    this.onTap,
    this.progress,
    this.width,
    this.showSaveAction = true,
  });

  final Movie movie;

  /// Opens the film. Passed in rather than routed to from here so this widget
  /// stays free of the router and can be dropped into a preview or a test.
  final VoidCallback? onTap;

  /// Where this browser got to, for the "Continue watching" shelf. Nothing is
  /// drawn once the film is past 92% — a card offering to resume two minutes
  /// from the end is worse than no card at all.
  final LocalProgress? progress;

  /// Fixed width, as used by the shelves. Left null the card fills its parent,
  /// which is what a grid cell wants.
  final double? width;

  /// Whether the watchlist heart is drawn. Off inside the admin panel, where the
  /// viewer is managing the library rather than watching it.
  final bool showSaveAction;

  @override
  State<MovieCard> createState() => _MovieCardState();
}

class _MovieCardState extends State<MovieCard> {
  bool _hovered = false;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final reduceMotion = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    final animate = !t.liteMode && !reduceMotion;
    final movie = widget.movie;

    // Only resolved when the heart is actually drawn, so a card used in a
    // context with no SiteProvider above it still renders.
    final site = widget.showSaveAction ? context.watch<SiteProvider>() : null;
    final saved = site?.isSaved(movie.id) ?? false;

    final column = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        AspectRatio(
          aspectRatio: 2 / 3,
          child: _Poster(
            movie: movie,
            hovered: _hovered,
            animate: animate,
            saved: saved,
            showSaveAction: widget.showSaveAction,
            progress: widget.progress,
            onToggleSaved: site == null
                ? null
                : () => site.toggleSaved(movie.id),
          ),
        ),
        Gap.hSm,
        SizedBox(
          height: 36,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                movie.title,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontFamily: Typo.display,
                  fontSize: 15,
                  height: 1.2,
                  color: t.ink,
                ),
              ),
              Gap.hXs,
              Text(
                '${movie.displayYear} · ${movie.runtimeLabel}',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontFamily: Typo.mono,
                  fontSize: 11,
                  height: 1.2,
                  color: t.inkFaint,
                ),
              ),
            ],
          ),
        ),
      ],
    );

    return MouseRegion(
      onEnter: (_) => setState(() => _hovered = true),
      onExit: (_) => setState(() => _hovered = false),
      child: SizedBox(
        width: widget.width,
        child: TiltCard(
          borderRadius: Radii.cardRadius,
          onTap: widget.onTap,
          child: column,
        ),
      ),
    );
  }
}

/// The artwork half of a [MovieCard]: the image, its scrims, and every overlay
/// that has to sit on top of it.
///
/// Split out so the hover rebuild from the parent card touches only this subtree
/// and never re-lays-out the title block.
class _Poster extends StatelessWidget {
  const _Poster({
    required this.movie,
    required this.hovered,
    required this.animate,
    required this.saved,
    required this.showSaveAction,
    required this.progress,
    required this.onToggleSaved,
  });

  final Movie movie;
  final bool hovered;
  final bool animate;
  final bool saved;
  final bool showSaveAction;
  final LocalProgress? progress;
  final VoidCallback? onToggleSaved;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final posterUrl = artworkUrl(movie, ArtworkKind.poster);
    final fallback = _PosterFallback(title: movie.title);

    Widget artwork;
    if (posterUrl == null) {
      artwork = fallback;
    } else {
      artwork = Image.network(
        posterUrl,
        fit: BoxFit.cover,
        width: double.infinity,
        height: double.infinity,
        gaplessPlayback: true,
        // A poster that is missing, still loading or refused by the server shows
        // the film's initials over the page gradient. The brief for this port is
        // explicit that a card is never a grey box, and initials identify the
        // film better than a blank rectangle ever could.
        errorBuilder: (context, error, stackTrace) => fallback,
        loadingBuilder: (context, child, progress) =>
            progress == null ? child : fallback,
      );

      if (animate) {
        artwork = AnimatedScale(
          // 1.06 over 700ms, the original's `group-hover:scale-[1.06]`.
          scale: hovered ? 1.06 : 1,
          duration: const Duration(milliseconds: 700),
          curve: Curves.easeOutCubic,
          child: artwork,
        );
      }
    }

    final p = progress;
    final fraction = p?.fraction ?? 0;
    final finished = fraction >= 0.92;

    return DecoratedBox(
      decoration: BoxDecoration(
        borderRadius: Radii.cardRadius,
        border: Border.all(color: t.stroke.withValues(alpha: 0.7)),
        boxShadow: const [
          BoxShadow(
            color: Color(0x8C000000),
            blurRadius: 40,
            offset: Offset(0, 10),
          ),
        ],
      ),
      child: ClipRRect(
        borderRadius: Radii.cardRadius,
        child: Stack(
          fit: StackFit.expand,
          children: [
            artwork,
            // Bottom scrim. It carries the badges and the resume bar, and it is
            // what stops bright poster art from swallowing them.
            const IgnorePointer(
              child: _BottomScrim(),
            ),
            if (animate)
              Center(
                child: AnimatedOpacity(
                  opacity: hovered ? 1 : 0,
                  duration: const Duration(milliseconds: 300),
                  child: const IgnorePointer(child: _PlayBadge()),
                ),
              ),
            if (movie.needsConverting)
              Positioned(
                left: 8,
                top: 8,
                child: MetaChip(
                  label: 'CONVERT',
                  tone: ChipTone.warn,
                  icon: Icons.autorenew_rounded,
                ),
              ),
            Positioned(
              right: 8,
              top: 8,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.end,
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (showSaveAction && onToggleSaved != null)
                    _SaveButton(saved: saved, onTap: onToggleSaved!),
                  if (movie.rating > 0) ...[
                    Gap.hSm,
                    _RatingBadge(rating: movie.rating),
                  ],
                ],
              ),
            ),
            if (p != null && !finished)
              Positioned(
                left: 8,
                right: 8,
                bottom: 8,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    ProgressBar(value: fraction, height: 4),
                    Gap.hXs,
                    Text(
                      _timeLeft(p.positionSec, p.durationSec),
                      style: TextStyle(
                        fontFamily: Typo.mono,
                        fontSize: 10,
                        height: 1.2,
                        color: t.inkDim,
                      ),
                    ),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }
}

/// The gradient that dissolves the bottom of a poster into the page.
class _BottomScrim extends StatelessWidget {
  const _BottomScrim();

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    return DecoratedBox(
      decoration: BoxDecoration(
        borderRadius: Radii.cardRadius,
        gradient: LinearGradient(
          begin: Alignment.bottomCenter,
          end: Alignment.topCenter,
          colors: [
            t.voidBase.withValues(alpha: 0.72),
            t.voidBase.withValues(alpha: 0.08),
            Colors.transparent,
          ],
          stops: const [0.0, 0.5, 1.0],
        ),
      ),
    );
  }
}

/// The play affordance that fades in on hover: the card is a link to the film,
/// and this is the promise that tapping it starts the film rather than opening a
/// detail page for its own sake.
class _PlayBadge extends StatelessWidget {
  const _PlayBadge();

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    return AccentGlow(
      radius: Radii.chipRadius,
      child: Glass(
        width: 56,
        height: 56,
        padding: EdgeInsets.zero,
        borderRadius: Radii.chipRadius,
        sheen: false,
        child: Center(
          child: Icon(Icons.play_arrow_rounded, size: 30, color: t.accent),
        ),
      ),
    );
  }
}

/// The star rating, in mono so a row of them reads as a column of numbers.
class _RatingBadge extends StatelessWidget {
  const _RatingBadge({required this.rating});

  final double rating;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    return DecoratedBox(
      decoration: BoxDecoration(
        color: t.voidBase.withValues(alpha: 0.75),
        borderRadius: Radii.chipRadius,
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.star_rounded, size: 11, color: t.accent),
            Gap.wXs,
            Text(
              rating.toStringAsFixed(1),
              style: TextStyle(
                fontFamily: Typo.mono,
                fontSize: 10,
                height: 1.2,
                color: t.accent,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// The watchlist heart.
///
/// It sits on top of a tappable card, so it has to win the tap that would
/// otherwise open the film: the nesting of gesture recognisers gives the deepest
/// one the tap, which is exactly the behaviour wanted here.
class _SaveButton extends StatelessWidget {
  const _SaveButton({required this.saved, required this.onTap});

  final bool saved;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    return Semantics(
      button: true,
      label: saved ? 'Remove from watchlist' : 'Add to watchlist',
      child: MouseRegion(
        cursor: SystemMouseCursors.click,
        child: GestureDetector(
          onTap: onTap,
          behavior: HitTestBehavior.opaque,
          child: Glass(
            width: 34,
            height: 34,
            padding: EdgeInsets.zero,
            borderRadius: Radii.chipRadius,
            sheen: false,
            child: Center(
              child: Icon(
                saved ? Icons.favorite_rounded : Icons.favorite_border_rounded,
                size: 17,
                color: saved ? t.accent : t.inkDim,
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// The stand-in for a film with no poster: its initials over the page gradient.
///
/// The original had the same fallback, and it is worth keeping for the same
/// reason — a library of films with no artwork still has to be readable.
class _PosterFallback extends StatelessWidget {
  const _PosterFallback({required this.title});

  final String title;

  /// Up to two initials, e.g. "Blade Runner 2049" becomes "BR".
  String get _initials {
    final words = title.trim().split(RegExp(r'\s+'));
    final letters = words
        .where((w) => w.isNotEmpty)
        .take(2)
        .map((w) => w[0].toUpperCase())
        .join();
    return letters.isEmpty ? '?' : letters;
  }

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    return DecoratedBox(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [t.void3, t.voidBase],
        ),
      ),
      child: Center(
        child: Text(
          _initials,
          style: TextStyle(
            fontFamily: Typo.display,
            fontSize: 40,
            color: t.inkFaint.withValues(alpha: 0.7),
          ),
        ),
      ),
    );
  }
}

/// A poster-shaped skeleton with two placeholder lines under it, sized to match
/// [MovieCard] so the grid does not jump when the films arrive.
class MovieCardSkeleton extends StatelessWidget {
  const MovieCardSkeleton({super.key, this.width});

  /// Fixed width, as used by the shelves. Null fills the parent, as in a grid.
  final double? width;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: width,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          const AspectRatio(
            aspectRatio: 2 / 3,
            child: Skeleton(borderRadius: Radii.cardRadius),
          ),
          Gap.hSm,
          FractionallySizedBox(
            widthFactor: 0.75,
            alignment: Alignment.centerLeft,
            child: const Skeleton(height: 14),
          ),
          Gap.hSm,
          FractionallySizedBox(
            widthFactor: 0.5,
            alignment: Alignment.centerLeft,
            child: const Skeleton(height: 11),
          ),
        ],
      ),
    );
  }
}

/// Remaining viewing time as `1h 12m left`, or `almost done`.
///
/// The wording is the original's: a viewer deciding whether to resume wants the
/// time commitment, not a percentage.
String _timeLeft(double positionSec, double durationSec) {
  final remaining = (durationSec - positionSec).clamp(0.0, double.infinity);
  if (remaining < 60) return 'almost done';
  final h = remaining ~/ 3600;
  final m = ((remaining % 3600) / 60).round();
  return h > 0 ? '${h}h ${m}m left' : '${m}m left';
}
