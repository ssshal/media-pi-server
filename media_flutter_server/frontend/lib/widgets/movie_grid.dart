import 'package:flutter/material.dart';

import '../core/models.dart';
import '../design/tokens.dart';
import '../design/ui.dart';
import 'movie_card.dart';

/// The library as a responsive grid of posters.
///
/// The column count is fixed by width rather than by an intrinsic grid, which is
/// what the original did with percentage widths and what keeps every poster the
/// same size on a given screen. The cell's aspect ratio is derived from the cell
/// width instead of being a constant: a card is a 2:3 poster plus
/// [kMovieCardFooterExtent] of title, so a fixed ratio would clip the title at
/// some widths. The derived value lands at ~0.62 across the desktop range, which
/// is the number the original used.
///
/// Paging is deliberately not this widget's job. It renders the films it is
/// given, and shows skeletons while more are in flight, so the same grid serves a
/// fully loaded watchlist and an infinitely paged library.
class MovieGrid extends StatelessWidget {
  const MovieGrid({
    super.key,
    required this.movies,
    this.loading = false,
    this.onTap,
    this.title,
    this.subtitle,
    this.total,
    this.emptyState,
    this.skeletonCount = 12,
    this.progressFor,
  });

  final List<Movie> movies;

  /// Draws placeholder cards. They go after the films already on screen, so a
  /// page load appends rather than blanks the grid.
  final bool loading;

  final void Function(Movie movie)? onTap;

  /// Optional heading. Without it the grid is bare, which is what the watchlist
  /// and search results want.
  final String? title;

  /// Overrides the default "12 of 240 films" line.
  final String? subtitle;

  /// Total on the server, used for the default subtitle's "of N" when paging.
  final int? total;

  /// Replaces the built-in empty panel.
  final Widget? emptyState;

  /// How many placeholders to show for an empty grid. The original showed a full
  /// first page, so the page does not resize when the films arrive.
  final int skeletonCount;

  /// Turns the grid into continue-watching by handing each card the viewer's own
  /// position in that film.
  final LocalProgress? Function(Movie movie)? progressFor;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return LayoutBuilder(
      builder: (context, constraints) {
        final width = constraints.maxWidth;
        final columns = _columnsFor(width);
        final hPad = width < 640 ? Gap.lg : (width < 1024 ? Gap.xl : 40.0);
        final usable = width - hPad * 2;
        final cell = usable <= 0
            ? 0.0
            : (usable - (columns - 1) * Gap.lg) / columns;
        final ratio = cell <= 0
            ? 0.62
            : cell / (cell * 1.5 + kMovieCardFooterExtent);

        final showEmpty = !loading && movies.isEmpty;
        final placeholders = !loading
            ? 0
            : (movies.isEmpty ? skeletonCount : 8);

        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            if (title != null) ...[
              Padding(
                padding: EdgeInsets.symmetric(horizontal: hPad),
                child: SectionHeading(
                  title: title!,
                  subtitle: subtitle ?? _countLabel(),
                ),
              ),
              Gap.hXl,
            ],
            if (showEmpty)
              Padding(
                padding: EdgeInsets.symmetric(horizontal: hPad),
                child: emptyState ??
                    const EmptyState(
                      icon: Icons.movie_outlined,
                      title: 'The screen is dark',
                      message:
                          'No films here yet. Sign in to the admin panel to upload '
                          'the first one.',
                    ),
              )
            else
              GridView.builder(
                // The page owns the scrolling; the grid is content inside it.
                shrinkWrap: true,
                physics: const NeverScrollableScrollPhysics(),
                padding: EdgeInsets.symmetric(horizontal: hPad),
                gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                  crossAxisCount: columns,
                  crossAxisSpacing: Gap.lg,
                  mainAxisSpacing: Gap.lg,
                  childAspectRatio: ratio,
                ),
                itemCount: movies.length + placeholders,
                itemBuilder: (context, index) {
                  if (index >= movies.length) return const MovieCardSkeleton();
                  final movie = movies[index];
                  return MovieCard(
                    movie: movie,
                    progress: progressFor?.call(movie),
                    onTap: onTap == null ? null : () => onTap!(movie),
                  );
                },
              ),
            if (loading && movies.isNotEmpty) ...[
              Gap.hXl,
              Center(
                child: Text(
                  'Loading more films…',
                  style: TextStyle(
                    fontFamily: Typo.mono,
                    fontSize: 11,
                    color: t.inkFaint,
                  ),
                ),
              ),
            ],
          ],
        );
      },
    );
  }

  /// The default subtitle: a count, and a total when paging knows one.
  String _countLabel() {
    if (loading && movies.isEmpty) return 'Loading…';
    if (total != null && total != movies.length) {
      return '${movies.length} of $total ${total == 1 ? 'film' : 'films'}';
    }
    return '${movies.length} ${movies.length == 1 ? 'film' : 'films'}';
  }

  /// The original's breakpoints: 2 columns on a phone, up to 6 on a wide desk.
  static int _columnsFor(double width) {
    if (width < 600) return 2;
    if (width < 900) return 3;
    if (width < 1280) return 4;
    if (width < 1700) return 5;
    return 6;
  }
}
