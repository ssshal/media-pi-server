import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/api_client.dart';
import '../../core/device.dart';
import '../../core/models.dart';
import '../../core/site_provider.dart';
import '../../design/tokens.dart';
import '../../design/ui.dart';
import '../../widgets/carousel.dart';
import '../../widgets/movie_card.dart';
import '../../widgets/movie_row.dart';

/// How many films each shelf carries. The whole collection deliberately does not
/// live here — the browse screen is the page that owns the full library, and the
/// original capped the shelves at 16 for the same reason.
const int _shelfSize = 16;

/// How far into the library the featured-film search looks.
///
/// The server has no "give me the featured film" endpoint and the setting that
/// names it (`featured_movie_id`) sits behind the admin login, so the flag has to
/// be found by scanning a page of films. 40 is the window: wide enough to catch
/// anything an admin has promoted, cheap enough not to matter on a Pi.
const int _featureWindow = 40;

/// A film id this browser is part way through, and the position it holds.
typedef _ResumeRef = ({int id, LocalProgress progress});

/// The gutters `MovieRow`, `MovieGrid` and `HomeCarousel` apply to themselves.
///
/// Mirrored here so a heading or a tile that sits outside one of them lines up
/// with the cards inside it. Two different inset rules on one page read as a
/// mistake, which is exactly what the original's `px-4 sm:px-6 lg:px-10` was
/// there to avoid.
double _gutterFor(double width) => width < 640 ? Gap.lg : (width < 1024 ? Gap.xl : 40);

/// The home page.
///
/// Four bands, in the original's order: a hero, a stat line, "Continue watching",
/// then the shelves.
///
/// "Continue watching" is built from THIS browser's own progress. The server is
/// never told what this viewer has watched or how far they got — it is only asked
/// to resolve ids the browser already holds: one request, no viewer identity
/// beyond the opaque device key. That is the whole privacy story of the feature,
/// and it is why the shelf is assembled here rather than fetched.
class HomeScreen extends StatefulWidget {
  /// Creates the home screen.
  const HomeScreen({super.key, required this.onNavigate});

  /// Receives an app location, e.g. `/movie/heat` or `/browse?sort=rating`.
  final void Function(String location) onNavigate;

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  bool _loading = true;
  String? _error;

  List<CarouselSlide> _slides = const [];
  List<Movie> _recent = const [];
  List<Movie> _topRated = const [];
  List<Movie> _mostWatched = const [];
  List<({Movie movie, LocalProgress progress})> _continueWatching = const [];

  /// The film shown behind the title when no slides have been uploaded.
  Movie? _featured;

  ({int movies, int genres, int hours})? _stats;

  /// The size of the whole library, for the "n films ready to stream" line.
  int _total = 0;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  /// Loads everything the page needs, in one pass.
  ///
  /// The requests are launched together rather than awaited in sequence: on a Pi
  /// four round trips in series is the difference between a page that appears and
  /// a page that assembles itself. The decorative pieces — the carousel, the stat
  /// line, the resume lookup — are individually forgiving, because none of them is
  /// worth taking the library down for. The original said this in one line: the
  /// slides are decoration, the library is the page.
  Future<void> _load() async {
    final api = context.read<SiteProvider>().api;

    setState(() {
      _loading = true;
      _error = null;
    });

    // Read the local positions before any request is made. This is the only
    // source of resume data that exists — nothing about it is stored server-side.
    final refs = _localResumeRefs();
    final ids = refs.map((ref) => ref.id).toList(growable: false);

    final recentFuture = api.movies(sort: 'recent', limit: _featureWindow);
    final ratedFuture = api.movies(sort: 'rating', limit: _shelfSize);
    final popularFuture = api.movies(sort: 'popular', limit: _shelfSize);
    final statsFuture = _soft<({int movies, int genres, int hours})?>(api.publicStats(), null);
    final slidesFuture = _soft<List<CarouselSlide>>(api.carousel(), const <CarouselSlide>[]);
    final resumeFuture = _soft<List<Movie>>(api.lookupMovies(ids), const <Movie>[]);

    try {
      final recent = await recentFuture;
      final rated = await ratedFuture;
      final popular = await popularFuture;

      final stats = await statsFuture;
      final slides = await slidesFuture;
      final resumeMovies = await resumeFuture;

      if (!mounted) return;

      final byId = {for (final movie in resumeMovies) movie.id: movie};

      setState(() {
        _recent = recent.movies.take(_shelfSize).toList(growable: false);
        _total = recent.total;
        _topRated = rated.movies;
        _mostWatched = popular.movies;
        _stats = stats;
        _slides = slides;
        _featured = _pickFeatured(recent.movies, rated.movies, popular.movies);

        // Order follows the local refs, which are already newest-first. Ordering
        // by the server's response instead would reshuffle the shelf for no reason
        // the viewer can see.
        _continueWatching = [
          for (final ref in refs)
            if (byId[ref.id] != null) (movie: byId[ref.id]!, progress: ref.progress),
        ];

        _loading = false;
      });
    } on ApiError catch (err) {
      if (!mounted) return;
      setState(() {
        _error = err.message;
        _loading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _error = 'The library could not be loaded.';
        _loading = false;
      });
    }
  }

  /// This browser's unfinished films, newest first.
  ///
  /// The filters mirror the original's exactly, and each one earns its place: a
  /// film that is finished is not something to continue, ten seconds in is not
  /// worth offering, and 92% is the point past which the viewer is watching the
  /// credits rather than the film.
  List<_ResumeRef> _localResumeRefs() {
    final refs = <_ResumeRef>[];

    DeviceStore.allProgress().forEach((key, progress) {
      final id = int.tryParse(key);
      if (id == null) return;
      if (progress.completed) return;
      if (progress.positionSec <= 10) return;
      if (progress.durationSec <= 0) return;
      if (progress.fraction >= 0.92) return;
      refs.add((id: id, progress: progress));
    });

    refs.sort((a, b) => b.progress.updatedAt.compareTo(a.progress.updatedAt));
    return refs.take(20).toList(growable: false);
  }

  /// The film that fronts the page when there are no slides.
  ///
  /// The admin's choice is the `is_featured` flag, which `adminFeatureMovie` sets
  /// alongside the `featured_movie_id` setting. The setting itself is not readable
  /// from here — `/api/admin/settings` is behind the admin login — so the flag is
  /// the public form of the same decision. With nothing flagged, the highest-rated
  /// film in the recent window takes the slot rather than nothing at all.
  Movie? _pickFeatured(List<Movie> recent, List<Movie> rated, List<Movie> popular) {
    for (final movie in [...recent, ...rated, ...popular]) {
      if (movie.isFeatured == 1) return movie;
    }
    if (recent.isEmpty) return null;

    return recent.reduce((a, b) => b.rating > a.rating ? b : a);
  }

  /// Awaits a request that is allowed to fail.
  ///
  /// The fallback is returned instead of the error, so one decorative endpoint
  /// being down cannot turn the whole page into an error card.
  Future<T> _soft<T>(Future<T> future, T fallback) async {
    try {
      return await future;
    } catch (_) {
      return fallback;
    }
  }

  void _openMovie(Movie movie) => widget.onNavigate('/movie/${movie.slug}');

  @override
  Widget build(BuildContext context) {
    // The shell hands the screen a bare box below the header, so each screen owns
    // its own scrolling — the original's pages scrolled with the document.
    if (_error != null) {
      return SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(Gap.lg, Gap.xl, Gap.lg, Gap.xxxl),
        child: ErrorState(message: _error!, onRetry: () => unawaited(_load())),
      );
    }

    return LayoutBuilder(
      builder: (context, constraints) {
        // The shelves and the carousel inset themselves by this rule, so the
        // stat tiles have to use it too or they read as a second, disagreeing
        // column.
        final gutter = _gutterFor(constraints.maxWidth);

        return SingleChildScrollView(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              _hero(),
              if (_stats != null) ...[
                Gap.hXl,
                Padding(
                  padding: EdgeInsets.symmetric(horizontal: gutter),
                  child: _StatLine(stats: _stats!),
                ),
              ],
              Gap.hXxl,
              if (_loading)
                Padding(
                  padding: EdgeInsets.symmetric(horizontal: gutter),
                  child: const _ShelvesSkeleton(),
                )
              else
                ..._shelves(),
              Gap.hXxxl,
            ],
          ),
        );
      },
    );
  }

  /// The hero: uploaded slides when there are any, the featured film otherwise.
  Widget _hero() {
    if (_loading) {
      return _HeroSkeleton();
    }

    if (_slides.isNotEmpty) {
      // Slides carry no film reference — they are images an admin uploaded with a
      // caption and nothing else — so there is nothing for a tap to open and the
      // carousel is given no handler.
      return HomeCarousel(slides: _slides);
    }

    final featured = _featured;
    if (featured != null) {
      return _FeaturedHero(
        movie: featured,
        onPlay: () => widget.onNavigate('/watch/${featured.id}'),
        onDetails: () => _openMovie(featured),
      );
    }

    return _BrandStrip(
      siteName: context.watch<SiteProvider>().config.siteName,
      total: _total,
    );
  }

  /// The library shelves, with "Continue watching" between the first two.
  List<Widget> _shelves() {
    final rows = <Widget>[];
    final progressById = {
      for (final entry in _continueWatching) entry.movie.id: entry.progress,
    };

    if (_recent.isNotEmpty) {
      rows.add(
        MovieRow(
          title: 'Recently added',
          subtitle: 'The ${_recent.length} newest of $_total',
          movies: _recent,
          onTap: _openMovie,
          onSeeAll: () => widget.onNavigate('/browse?sort=recent'),
        ),
      );
    }

    if (_continueWatching.isNotEmpty) {
      rows.add(
        MovieRow(
          title: 'Continue watching',
          subtitle: 'Picks up exactly where you stopped',
          movies: _continueWatching.map((entry) => entry.movie).toList(growable: false),
          onTap: _openMovie,
          // The card draws its own progress bar from this — the viewer's own
          // position, which never left this browser.
          progressFor: (movie) => progressById[movie.id],
        ),
      );
    }

    if (_topRated.isNotEmpty) {
      rows.add(
        MovieRow(
          title: 'Top rated',
          subtitle: 'The best-reviewed films in the library',
          movies: _topRated,
          onTap: _openMovie,
          onSeeAll: () => widget.onNavigate('/browse?sort=rating'),
        ),
      );
    }

    if (_mostWatched.isNotEmpty) {
      rows.add(
        MovieRow(
          title: 'Most watched',
          subtitle: 'What everyone on this server is playing',
          movies: _mostWatched,
          onTap: _openMovie,
          onSeeAll: () => widget.onNavigate('/browse?sort=popular'),
        ),
      );
    }

    if (rows.isEmpty) {
      return [
        EmptyState(
          icon: Icons.movie_outlined,
          title: 'The screen is dark',
          message: 'No films yet. Upload your first one from the admin panel and it will appear here.',
          action: AccentButton(
            label: 'Open admin panel',
            icon: Icons.settings_outlined,
            variant: AccentButtonVariant.ghost,
            onPressed: () => widget.onNavigate('/admin'),
          ),
        ),
      ];
    }

    return [
      for (var i = 0; i < rows.length; i++) ...[
        if (i > 0) Gap.hXxl,
        rows[i],
      ],
    ];
  }
}

/// The full-bleed hero used when no slides have been uploaded.
///
/// A featured film's backdrop with its title, tagline and rating over it. This is
/// the original's older hero — replaced by the carousel and then dropped — and it
/// is reinstated here as the fallback, because an empty carousel should not mean
/// an empty top of the page.
class _FeaturedHero extends StatelessWidget {
  const _FeaturedHero({
    required this.movie,
    required this.onPlay,
    required this.onDetails,
  });

  final Movie movie;
  final VoidCallback onPlay;
  final VoidCallback onDetails;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final backdrop = artworkUrl(movie, ArtworkKind.backdrop) ?? artworkUrl(movie, ArtworkKind.poster);
    final size = MediaQuery.sizeOf(context);
    final height = (size.height * 0.58).clamp(320.0, 640.0);
    final narrow = size.width < 560;
    final gutter = narrow ? Gap.lg : Gap.xxl;

    return SizedBox(
      height: height,
      width: double.infinity,
      child: Stack(
        fit: StackFit.expand,
        children: [
          if (backdrop != null)
            Image.network(
              backdrop,
              fit: BoxFit.cover,
              // A film whose artwork never arrived must not leave a grey void at
              // the top of the page; the gradient behind this is a perfectly good
              // hero on its own.
              errorBuilder: (context, _, _) => const SizedBox.shrink(),
              loadingBuilder: (context, child, progress) =>
                  progress == null ? child : const SizedBox.shrink(),
            ),
          // Two scrims, as the original had: one dissolves the image into the page
          // so the hero has no hard bottom edge, one darkens the left side so the
          // title stays legible over a bright frame.
          DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [
                  t.voidBase.withValues(alpha: 0.35),
                  t.voidBase.withValues(alpha: 0.6),
                  t.voidBase,
                ],
                stops: const [0, 0.55, 1],
              ),
            ),
          ),
          DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.centerLeft,
                end: Alignment.centerRight,
                colors: [
                  t.voidBase.withValues(alpha: 0.9),
                  t.voidBase.withValues(alpha: 0.25),
                  Colors.transparent,
                ],
              ),
            ),
          ),
          Positioned(
            left: 0,
            right: 0,
            bottom: 0,
            child: Padding(
              padding: EdgeInsets.fromLTRB(gutter, Gap.xl, gutter, Gap.xl),
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 680),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      movie.title,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontFamily: Typo.display,
                        fontSize: narrow ? 28 : 44,
                        height: 1.04,
                        color: t.ink,
                      ),
                    ),
                    if (movie.tagline.isNotEmpty) ...[
                      Gap.hSm,
                      Text(
                        movie.tagline,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontFamily: Typo.display,
                          fontStyle: FontStyle.italic,
                          fontSize: narrow ? 14 : 17,
                          color: t.accent.withValues(alpha: 0.85),
                        ),
                      ),
                    ],
                    Gap.hMd,
                    Wrap(
                      spacing: Gap.sm,
                      runSpacing: Gap.sm,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        if (movie.rating > 0)
                          MetaChip(
                            label: movie.rating.toStringAsFixed(1),
                            icon: Icons.star_rounded,
                            tone: ChipTone.accent,
                          ),
                        MetaChip(label: movie.displayYear, tone: ChipTone.neutral),
                        if (movie.runtimeSec > 0)
                          MetaChip(label: movie.runtimeLabel, tone: ChipTone.neutral),
                      ],
                    ),
                    Gap.hLg,
                    Wrap(
                      spacing: Gap.md,
                      runSpacing: Gap.sm,
                      children: [
                        AccentButton(
                          label: 'Play',
                          icon: Icons.play_arrow_rounded,
                          onPressed: onPlay,
                        ),
                        AccentButton(
                          label: 'More info',
                          icon: Icons.info_outline,
                          variant: AccentButtonVariant.ghost,
                          onPressed: onDetails,
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// The hero shown when there is neither a slide nor a film to feature.
///
/// It carries the site's own name and nothing else, so an empty library cannot be
/// mistaken for a featured title. Uploading a single slide replaces it entirely.
class _BrandStrip extends StatelessWidget {
  const _BrandStrip({required this.siteName, required this.total});

  final String siteName;
  final int total;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final size = MediaQuery.sizeOf(context);
    final height = (size.height * 0.42).clamp(240.0, 420.0);
    final narrow = size.width < 560;
    final gutter = narrow ? Gap.lg : Gap.xxl;

    return SizedBox(
      height: height,
      width: double.infinity,
      child: Stack(
        fit: StackFit.expand,
        children: [
          DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
                colors: [t.void3, t.void2, t.voidBase],
              ),
            ),
          ),
          // One soft accent bloom, the same trick the aurora uses: a single
          // gradient, and the strip stops reading as a flat black band.
          Positioned(
            left: -80,
            top: -60,
            child: IgnorePointer(
              child: Container(
                width: 320,
                height: 320,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  gradient: RadialGradient(
                    colors: [t.accent.withValues(alpha: 0.18), Colors.transparent],
                  ),
                ),
              ),
            ),
          ),
          Positioned(
            left: 0,
            right: 0,
            bottom: 0,
            child: Padding(
              padding: EdgeInsets.fromLTRB(gutter, Gap.xl, gutter, Gap.xxl),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  MetaChip(
                    label: 'Your private cinema',
                    icon: Icons.auto_awesome,
                    tone: ChipTone.accent,
                  ),
                  Gap.hMd,
                  Text(
                    siteName,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontFamily: Typo.display,
                      fontSize: narrow ? 30 : 46,
                      height: 1.05,
                      color: t.ink,
                    ),
                  ),
                  Gap.hSm,
                  Text(
                    total > 0
                        ? '$total ${total == 1 ? 'film' : 'films'} ready to stream'
                        : 'Add films from the admin panel and they will appear here.',
                    style: TextStyle(fontFamily: Typo.mono, fontSize: 11, color: t.inkFaint),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// The films / genres / hours line under the hero.
class _StatLine extends StatelessWidget {
  const _StatLine({required this.stats});

  final ({int movies, int genres, int hours}) stats;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        // Three across once there is room for a legible label, one column on a
        // phone. Pushing three 100px tiles onto a 360px screen was how the
        // original's stat row wrapped into three unreadable lines.
        final width = constraints.maxWidth;
        final columns = width >= 480 ? 3 : 1;
        final tileWidth = columns == 1 ? width : (width - Gap.lg * (columns - 1)) / columns;

        return Wrap(
          spacing: Gap.lg,
          runSpacing: Gap.lg,
          children: [
            SizedBox(
              width: tileWidth,
              child: StatTile(
                label: 'Films',
                value: '${stats.movies}',
                icon: Icons.movie_outlined,
                tone: ChipTone.accent,
              ),
            ),
            SizedBox(
              width: tileWidth,
              child: StatTile(
                label: 'Genres',
                value: '${stats.genres}',
                icon: Icons.local_movies_outlined,
                tone: ChipTone.neutral,
              ),
            ),
            SizedBox(
              width: tileWidth,
              child: StatTile(
                label: 'Hours of film',
                value: '${stats.hours}',
                icon: Icons.schedule_outlined,
                tone: ChipTone.neutral,
              ),
            ),
          ],
        );
      },
    );
  }
}

/// The hero placeholder, at a height the real hero can land in without a jump.
class _HeroSkeleton extends StatelessWidget {
  const _HeroSkeleton();

  @override
  Widget build(BuildContext context) {
    final height = (MediaQuery.sizeOf(context).height * 0.52).clamp(240.0, 520.0);

    return Skeleton(
      width: double.infinity,
      height: height,
      borderRadius: BorderRadius.zero,
    );
  }
}

/// The poster placeholders shown while the shelves load.
class _ShelvesSkeleton extends StatelessWidget {
  const _ShelvesSkeleton();

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const Skeleton(width: 180, height: 22, borderRadius: Radii.controlRadius),
        Gap.hLg,
        const _PosterStrip(),
        Gap.hXxl,
        const Skeleton(width: 150, height: 22, borderRadius: Radii.controlRadius),
        Gap.hLg,
        const _PosterStrip(),
      ],
    );
  }
}

/// Six poster-shaped placeholders in a row, at the size a real card uses so the
/// layout does not shift when the films arrive.
class _PosterStrip extends StatelessWidget {
  const _PosterStrip();

  /// Poster width for the loading strip. Matches the smallest size [MovieRow]
  /// uses, so the placeholders are never wider than the real cards that replace
  /// them.
  static const double _posterWidth = 168;

  /// The strip's height is derived, never hard-coded.
  ///
  /// A fixed height here is exactly the bug that made this strip overflow: the
  /// poster is `width * 1.5` tall by its own aspect ratio, and the footer adds
  /// [kMovieCardFooterExtent], so any height that does not account for both is
  /// wrong the moment either changes. Reusing the same expression as [MovieRow]
  /// means the placeholder and the real shelf agree by construction.
  static const double _stripHeight = _posterWidth * 1.5 + kMovieCardFooterExtent;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: _stripHeight,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        physics: const NeverScrollableScrollPhysics(),
        itemCount: 6,
        separatorBuilder: (context, index) => Gap.wLg,
        itemBuilder: (context, index) => const _PosterSkeleton(width: _posterWidth),
      ),
    );
  }
}

class _PosterSkeleton extends StatelessWidget {
  const _PosterSkeleton({required this.width});

  final double width;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: width,
      // `MainAxisSize.min` is load-bearing, not decoration. The default (`max`)
      // makes the Column claim the full height it is offered — the whole strip —
      // rather than its natural height, and the poster plus its caption lines then
      // overflowed the box. Flutter painted the yellow-and-black overflow stripes
      // across the loading state.
      //
      // `ClipRect` is the second half of the fix: if a caller ever hands this less
      // room than the content needs, the skeleton is trimmed rather than throwing
      // during layout. A placeholder must never be able to break the page it is
      // standing in for.
      child: ClipRect(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            const AspectRatio(
              aspectRatio: 2 / 3,
              child: Skeleton(borderRadius: Radii.cardRadius),
            ),
            Gap.hSm,
            // Mirrors MovieCard: a fixed-extent footer rather than loose lines, so
            // the strip's height is predictable from the card width alone.
            const SizedBox(
              height: kMovieCardFooterExtent - Gap.sm,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Skeleton(width: 110, height: 15, borderRadius: Radii.controlRadius),
                  Gap.hXs,
                  Skeleton(width: 70, height: 11, borderRadius: Radii.controlRadius),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
