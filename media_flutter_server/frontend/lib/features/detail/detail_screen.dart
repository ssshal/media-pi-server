import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/api_client.dart';
import '../../core/device.dart';
import '../../core/models.dart';
import '../../core/site_provider.dart';
import '../../design/glass.dart';
import '../../design/tokens.dart';
import '../../design/ui.dart';
import '../../widgets/movie_grid.dart';

/// Below this, a saved position is not worth offering as a resume.
///
/// The same threshold the player uses. Fifteen seconds is almost always the
/// opening titles of a film the viewer has barely started, and a "resume" offer
/// on top of that is more interruption than help.
const double _resumeMinSec = 15;

/// The gutters `MovieGrid` applies to itself.
///
/// Mirrored here so the hero, the synopsis and the details table line up with the
/// posters in "More like this" rather than sitting in a second, narrower column.
double _gutterFor(double width) => width < 640 ? Gap.lg : (width < 1024 ? Gap.xl : 40);

/// A film's page.
///
/// Ordered the way the original ordered it: the artwork and the decision first
/// (play, resume, save), then everything a viewer reads to decide whether they
/// want to — synopsis, the details table, the cast — and finally more films.
class DetailScreen extends StatefulWidget {
  /// Creates the film detail screen.
  const DetailScreen({super.key, required this.slug, required this.onNavigate});

  /// The film's slug, which is what the route carries and what never changes
  /// underneath a bookmark.
  final String slug;

  /// Receives an app location, e.g. `/watch/12` or `/browse?genre=drama`.
  final void Function(String location) onNavigate;

  @override
  State<DetailScreen> createState() => _DetailScreenState();
}

class _DetailScreenState extends State<DetailScreen> {
  Movie? _movie;
  List<Movie> _similar = const [];
  String? _error;

  /// True while the watchlist request is in flight, so the button can say so.
  bool _savingWatch = false;

  /// The saved position, read once when the film arrives.
  ///
  /// Held in state rather than read on every build so the "Start over" button can
  /// clear it and have the button change immediately — [DeviceStore] is not a
  /// listenable, so a plain read would keep painting the old value.
  LocalProgress? _progress;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  @override
  void didUpdateWidget(covariant DetailScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    // The same screen is reused when one film links to another, so the slug
    // changing has to reload — otherwise the previous film's title would stay on
    // screen under the new URL.
    if (oldWidget.slug != widget.slug) {
      unawaited(_load());
    }
  }

  Future<void> _load() async {
    final api = context.read<SiteProvider>().api;

    setState(() {
      _movie = null;
      _similar = const [];
      _error = null;
    });

    try {
      final movie = await api.movie(widget.slug);
      if (!mounted) return;

      setState(() {
        _movie = movie;
        _progress = DeviceStore.progressFor(movie.id);
      });

      // Similar films are a second request and a second failure domain: a film
      // whose page loaded must not be turned into an error card because its
      // recommendations did not.
      try {
        final similar = await api.similar(widget.slug);
        if (!mounted) return;
        setState(() => _similar = similar);
      } catch (_) {
        // The section simply does not appear.
      }
    } on ApiError catch (err) {
      if (!mounted) return;
      setState(() => _error = err.message);
    } catch (_) {
      if (!mounted) return;
      setState(() => _error = 'This film could not be loaded.');
    }
  }

  /// Whether a saved position is worth offering to resume from.
  bool get _canResume {
    final progress = _progress;
    if (progress == null) return false;
    return !progress.completed && progress.positionSec > _resumeMinSec && progress.durationSec > 0;
  }

  Future<void> _toggleWatchlist(Movie movie) async {
    setState(() => _savingWatch = true);
    try {
      // Through the provider: it writes the local mirror first so the icon
      // responds immediately, then rolls back if the server refuses.
      await context.read<SiteProvider>().toggleSaved(movie.id);
    } finally {
      if (mounted) setState(() => _savingWatch = false);
    }
  }

  /// Opens the player, having first forgotten the saved position.
  ///
  /// The player applies whatever position this browser holds the moment it has
  /// metadata, so "from the start" is only true if the stored position is gone
  /// before the route changes.
  void _playFromStart(Movie movie) {
    DeviceStore.clearProgress(movie.id);
    if (mounted) setState(() => _progress = null);
    widget.onNavigate('/watch/${movie.id}');
  }

  void _openMovie(Movie movie) => widget.onNavigate('/movie/${movie.slug}');

  /// The genre filter link for a genre name.
  ///
  /// The slug has to match what the server generated when the film was ingested,
  /// which is `[^a-z0-9]+` collapsed to a dash with leading and trailing dashes
  /// trimmed. The original did the same thing in the browser and got away with it
  /// because the two implementations agreed.
  String _genreLocation(String name) {
    final slug = name
        .toLowerCase()
        .replaceAll(RegExp(r'[^a-z0-9]+'), '-')
        .replaceAll(RegExp(r'^-+|-+$'), '');
    return '/browse?genre=$slug';
  }

  @override
  Widget build(BuildContext context) {
    if (_error != null) {
      return SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(Gap.lg, Gap.xl, Gap.lg, Gap.xxxl),
        child: ErrorState(message: _error!, onRetry: () => unawaited(_load())),
      );
    }

    final movie = _movie;
    if (movie == null) {
      return const _DetailSkeleton();
    }

    final saved = context.watch<SiteProvider>().isSaved(movie.id);

    return SingleChildScrollView(
      child: LayoutBuilder(
        builder: (context, constraints) {
          // `MovieGrid` insets itself by this rule, so every section that sits
          // above it has to use the same numbers — see `_gutterFor`.
          final gutter = _gutterFor(constraints.maxWidth);
          final pad = EdgeInsets.symmetric(horizontal: gutter);

          return Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              _header(movie, saved, gutter),
              Gap.hXxl,
              Padding(padding: pad, child: _synopsis(movie)),
              Gap.hXl,
              Padding(padding: pad, child: _facts(movie)),
              Gap.hXxl,
              Padding(padding: pad, child: _cast(movie)),
              if (_similar.isNotEmpty) ...[
                Gap.hXxl,
                Padding(
                  padding: pad,
                  child: SectionHeading(
                    title: 'More like this',
                    subtitle: 'Films that share a genre with ${movie.title}',
                  ),
                ),
                Gap.hLg,
                // The grid carries its own gutters, so it is not padded here.
                MovieGrid(movies: _similar, onTap: _openMovie),
              ],
              Gap.hXxxl,
            ],
          );
        },
      ),
    );
  }

  /// The backdrop, scrim, poster and the title block.
  ///
  /// The poster overlaps the bottom of the backdrop by construction rather than
  /// by a negative offset: the [Stack] is allowed to grow past the artwork's
  /// height, so the layout is honest about what it occupies and no magic number
  /// has to agree with another magic number.
  Widget _header(Movie movie, bool saved, double gutter) {
    final t = context.tokens;
    final size = MediaQuery.sizeOf(context);
    final narrow = size.width < 760;
    final heroHeight = (size.height * 0.46).clamp(260.0, 520.0);

    final backdrop = artworkUrl(movie, ArtworkKind.backdrop) ?? artworkUrl(movie, ArtworkKind.poster);
    final poster = artworkUrl(movie, ArtworkKind.poster);

    return Stack(
      children: [
        SizedBox(
          height: heroHeight,
          width: double.infinity,
          child: Stack(
            fit: StackFit.expand,
            children: [
              if (backdrop != null)
                Image.network(
                  backdrop,
                  fit: BoxFit.cover,
                  errorBuilder: (context, _, _) => DecoratedBox(
                    decoration: BoxDecoration(
                      gradient: LinearGradient(
                        begin: Alignment.topLeft,
                        end: Alignment.bottomRight,
                        colors: [t.void3, t.voidBase],
                      ),
                    ),
                  ),
                  loadingBuilder: (context, child, progress) => progress == null
                      ? child
                      : DecoratedBox(
                          decoration: BoxDecoration(color: t.void2),
                          child: const SizedBox.expand(),
                        ),
                ),
              // The scrim resolves to the page colour at the bottom, which is what
              // lets the poster and the title sit half in and half out of the
              // artwork without a visible seam.
              DecoratedBox(
                decoration: BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                    colors: [
                      t.voidBase.withValues(alpha: 0.45),
                      t.voidBase.withValues(alpha: 0.7),
                      t.voidBase,
                    ],
                    stops: const [0, 0.6, 1],
                  ),
                ),
              ),
            ],
          ),
        ),
        Padding(
          padding: EdgeInsets.fromLTRB(
            gutter,
            heroHeight * 0.45,
            gutter,
            0,
          ),
          child: narrow
              ? Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    _Poster(movie: movie, poster: poster, width: 150),
                    Gap.hLg,
                    _titleBlock(movie, saved),
                  ],
                )
              : Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    _Poster(movie: movie, poster: poster, width: 210),
                    Gap.wXl,
                    Expanded(child: _titleBlock(movie, saved)),
                  ],
                ),
        ),
      ],
    );
  }

  /// Title, tagline, meta chips, genres, the play decision and the save button.
  Widget _titleBlock(Movie movie, bool saved) {
    final t = context.tokens;
    final progress = _progress;
    final size = MediaQuery.sizeOf(context);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          movie.title,
          style: TextStyle(
            fontFamily: Typo.display,
            fontSize: size.width < 560 ? 30 : 46,
            height: 1.04,
            color: t.ink,
          ),
        ),
        if (movie.tagline.isNotEmpty) ...[
          Gap.hSm,
          Text(
            movie.tagline,
            style: TextStyle(
              fontFamily: Typo.display,
              fontStyle: FontStyle.italic,
              fontSize: 16,
              color: t.accent.withValues(alpha: 0.85),
            ),
          ),
        ],
        Gap.hLg,
        Wrap(
          spacing: Gap.sm,
          runSpacing: Gap.sm,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            if (movie.year != null) MetaChip(label: movie.displayYear, tone: ChipTone.neutral),
            if (movie.runtimeSec > 0)
              MetaChip(label: movie.runtimeLabel, tone: ChipTone.neutral),
            if (movie.contentRating != null && movie.contentRating!.isNotEmpty)
              MetaChip(label: movie.contentRating!, tone: ChipTone.neutral),
            if (movie.rating > 0)
              MetaChip(
                label: movie.rating.toStringAsFixed(1),
                icon: Icons.star_rounded,
                tone: ChipTone.accent,
              ),
            if (movie.needsConverting)
              MetaChip(
                label: 'Convert',
                icon: Icons.warning_amber_rounded,
                tone: ChipTone.warn,
              ),
          ],
        ),
        if (movie.genres.isNotEmpty) ...[
          Gap.hMd,
          Wrap(
            spacing: Gap.sm,
            runSpacing: Gap.sm,
            children: [
              for (final genre in movie.genres)
                _GenreLink(
                  label: genre,
                  onTap: () => widget.onNavigate(_genreLocation(genre)),
                ),
            ],
          ),
        ],
        Gap.hXl,
        Wrap(
          spacing: Gap.md,
          runSpacing: Gap.sm,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            if (_canResume && progress != null)
              AccentButton(
                label: 'Resume from ${formatClock(progress.positionSec)}',
                icon: Icons.play_arrow_rounded,
                onPressed: () => widget.onNavigate('/watch/${movie.id}'),
              )
            else
              AccentButton(
                label: 'Play',
                icon: Icons.play_arrow_rounded,
                onPressed: () => widget.onNavigate('/watch/${movie.id}'),
              ),
            if (_canResume)
              // A genuine second option rather than a duplicate of Play: the
              // player always resumes, so the only way to honour "from the start"
              // is to forget the stored position first.
              AccentButton(
                label: 'Play from the start',
                icon: Icons.restart_alt,
                variant: AccentButtonVariant.ghost,
                onPressed: () => _playFromStart(movie),
              ),
            AccentButton(
              label: saved ? 'In watchlist' : 'Watchlist',
              icon: saved ? Icons.check : Icons.add,
              variant: AccentButtonVariant.ghost,
              loading: _savingWatch,
              onPressed: () => unawaited(_toggleWatchlist(movie)),
            ),
          ],
        ),
      ],
    );
  }

  /// The synopsis, plus the one-off conversion warning.
  Widget _synopsis(Movie movie) {
    final t = context.tokens;

    return ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 760),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SectionHeading(title: 'Synopsis'),
          Gap.hMd,
          Text(
            movie.overview.isNotEmpty
                ? movie.overview
                : 'No synopsis yet. Add one from the admin panel.',
            style: TextStyle(
              fontFamily: Typo.sans,
              fontSize: 15,
              height: 1.6,
              color: movie.overview.isNotEmpty ? t.inkDim : t.inkFaint,
            ),
          ),
          if (movie.needsConverting) ...[
            Gap.hLg,
            Container(
              padding: const EdgeInsets.all(Gap.lg),
              decoration: BoxDecoration(
                color: t.warn.withValues(alpha: 0.10),
                borderRadius: Radii.controlRadius,
                border: Border.all(color: t.warn.withValues(alpha: 0.35)),
              ),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(Icons.warning_amber_rounded, size: 18, color: t.warn),
                  Gap.wSm,
                  Expanded(
                    child: Text(
                      // Naming the codecs matters: "cannot play this" with no
                      // reason is what makes an operator queue the wrong
                      // conversion.
                      'This file (${_codecLabel(movie.videoCodec)} video, '
                      '${_codecLabel(movie.audioCodec)} audio) may not play directly in a '
                      'browser. An admin can queue a one-off conversion from the dashboard, '
                      'after which it will stream like any other film.',
                      style: TextStyle(
                        fontFamily: Typo.sans,
                        fontSize: 13,
                        height: 1.5,
                        color: t.ink,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }

  /// The technical details table.
  Widget _facts(Movie movie) {
    final director = movie.director?.isNotEmpty == true
        ? movie.director!
        : movie.credits
            .where((c) => c.role == 'director')
            .map((c) => c.name)
            .join(', ');

    final facts = <({String label, String value})>[
      if (director.isNotEmpty) (label: 'Director', value: director),
      if (movie.releaseDate != null && movie.releaseDate!.isNotEmpty)
        (label: 'Released', value: movie.releaseDate!),
      if (movie.country.isNotEmpty) (label: 'Country', value: movie.country),
      if (movie.language.isNotEmpty) (label: 'Language', value: movie.language.toUpperCase()),
      if (movie.runtimeSec > 0) (label: 'Runtime', value: movie.runtimeLabel),
      if (movie.width > 0) (label: 'Resolution', value: '${movie.width}×${movie.height}'),
      if (movie.videoCodec.isNotEmpty) (label: 'Video', value: _codecLabel(movie.videoCodec)),
      if (movie.audioCodec.isNotEmpty) (label: 'Audio', value: _codecLabel(movie.audioCodec)),
      if (movie.fileBytes > 0) (label: 'File size', value: formatBytes(movie.fileBytes)),
      if (movie.viewCount > 0) (label: 'Views', value: '${movie.viewCount}'),
    ];

    if (facts.isEmpty) return const SizedBox.shrink();

    return LayoutBuilder(
      builder: (context, constraints) {
        final width = constraints.maxWidth;
        final columns = width >= 1000
            ? 4
            : width >= 700
                ? 3
                : width >= 460
                    ? 2
                    : 1;
        final tileWidth = (width - Gap.lg * (columns - 1)) / columns;

        return Wrap(
          spacing: Gap.lg,
          runSpacing: Gap.lg,
          children: [
            for (final fact in facts)
              SizedBox(
                width: tileWidth,
                child: _Fact(label: fact.label, value: fact.value),
              ),
          ],
        );
      },
    );
  }

  /// The cast, with actors and actresses listed separately.
  ///
  /// Splitting on role is the entire reason TMDB's gender field is stored with a
  /// credit: the admin panel exposes the two lists as two lists, and the site
  /// shows them the same way rather than flattening everyone into one run of
  /// faces.
  Widget _cast(Movie movie) {
    final actors = movie.credits.where((c) => c.role == 'actor').toList(growable: false)
      ..sort((a, b) => a.billingOrder.compareTo(b.billingOrder));
    final actresses = movie.credits.where((c) => c.role == 'actress').toList(growable: false)
      ..sort((a, b) => a.billingOrder.compareTo(b.billingOrder));
    final tmdbEnabled = context.watch<SiteProvider>().config.tmdbEnabled;

    if (actors.isEmpty && actresses.isEmpty) {
      return SectionHeading(
        title: 'Cast',
        subtitle: tmdbEnabled
            ? 'No cast yet — add a TMDB id in the admin panel to fill this in automatically.'
            : 'No cast information yet.',
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (actors.isNotEmpty) ...[
          SectionHeading(
            title: 'Actors',
            subtitle: '${actors.length} billed',
          ),
          Gap.hLg,
          _CastStrip(credits: actors),
        ],
        if (actresses.isNotEmpty) ...[
          if (actors.isNotEmpty) Gap.hXl,
          SectionHeading(
            title: 'Actresses',
            subtitle: '${actresses.length} billed',
          ),
          Gap.hLg,
          _CastStrip(credits: actresses),
        ],
      ],
    );
  }
}

/// The film's poster, with a typographic fallback that is never a grey box.
class _Poster extends StatelessWidget {
  const _Poster({required this.movie, required this.poster, required this.width});

  final Movie movie;
  final String? poster;
  final double width;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return SizedBox(
      width: width,
      child: DecoratedBox(
        decoration: const BoxDecoration(
          borderRadius: Radii.cardRadius,
          boxShadow: [BoxShadow(color: Color(0x99000000), blurRadius: 40, offset: Offset(0, 16))],
        ),
        child: ClipRRect(
          borderRadius: Radii.cardRadius,
          child: AspectRatio(
            aspectRatio: 2 / 3,
            child: poster == null
                ? _PosterFallback(title: movie.title)
                : Image.network(
                    poster!,
                    fit: BoxFit.cover,
                    errorBuilder: (context, _, _) => _PosterFallback(title: movie.title),
                    loadingBuilder: (context, child, progress) => progress == null
                        ? child
                        : DecoratedBox(
                            decoration: BoxDecoration(color: t.void3),
                            child: const SizedBox.expand(),
                          ),
                  ),
          ),
        ),
      ),
    );
  }
}

/// A missing poster, rendered as the film's initials over the page's own ground.
///
/// The original did this for the same reason it is done here: a blank grey
/// rectangle reads as a broken page, and initials read as a film whose artwork has
/// not been uploaded yet.
class _PosterFallback extends StatelessWidget {
  const _PosterFallback({required this.title});

  final String title;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final initials = title
        .split(RegExp(r'\s+'))
        .where((word) => word.isNotEmpty)
        .take(2)
        .map((word) => word[0].toUpperCase())
        .join();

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
          initials.isEmpty ? '?' : initials,
          style: TextStyle(
            fontFamily: Typo.display,
            fontSize: 44,
            color: t.inkFaint.withValues(alpha: 0.75),
          ),
        ),
      ),
    );
  }
}

/// One label/value tile in the details table.
class _Fact extends StatelessWidget {
  const _Fact({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Glass(
      padding: const EdgeInsets.symmetric(horizontal: Gap.lg, vertical: Gap.md),
      borderRadius: Radii.controlRadius,
      sheen: false,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            label.toUpperCase(),
            style: TextStyle(
              fontFamily: Typo.mono,
              fontSize: 10,
              letterSpacing: 1.2,
              color: t.inkFaint,
            ),
          ),
          Gap.hXs,
          Text(
            value,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(fontFamily: Typo.sans, fontSize: 14, color: t.ink),
          ),
        ],
      ),
    );
  }
}

/// A horizontally scrolling run of cast members.
class _CastStrip extends StatelessWidget {
  const _CastStrip({required this.credits});

  final List<Credit> credits;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: 168,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        itemCount: credits.length,
        separatorBuilder: (context, index) => Gap.wLg,
        itemBuilder: (context, index) => _CreditTile(credit: credits[index]),
      ),
    );
  }
}

/// One cast member: a round portrait, their name, their character and their role.
class _CreditTile extends StatelessWidget {
  const _CreditTile({required this.credit});

  final Credit credit;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final photo = mediaUrl(credit.photoPath);

    return SizedBox(
      width: 104,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          ClipOval(
            child: Container(
              width: 96,
              height: 96,
              color: t.void3,
              child: photo == null
                  ? Icon(Icons.person_outline, size: 30, color: t.inkFaint)
                  : Image.network(
                      photo,
                      fit: BoxFit.cover,
                      errorBuilder: (context, _, _) =>
                          Icon(Icons.person_outline, size: 30, color: t.inkFaint),
                      loadingBuilder: (context, child, progress) =>
                          progress == null ? child : const SizedBox.shrink(),
                    ),
            ),
          ),
          Gap.hSm,
          Text(
            credit.name,
            maxLines: 2,
            textAlign: TextAlign.center,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(fontFamily: Typo.sans, fontSize: 13, height: 1.2, color: t.ink),
          ),
          if (credit.character != null && credit.character!.isNotEmpty) ...[
            Gap.hXs,
            Text(
              credit.character!,
              maxLines: 1,
              textAlign: TextAlign.center,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontFamily: Typo.sans, fontSize: 11, color: t.inkFaint),
            ),
          ],
        ],
      ),
    );
  }
}

/// A tappable genre pill that links into a filtered browse.
///
/// Not [MetaChip] for the same reason the browse filters are not: those are
/// display elements, and this one is a link.
class _GenreLink extends StatelessWidget {
  const _GenreLink({required this.label, required this.onTap});

  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Material(
      color: t.glass,
      borderRadius: Radii.chipRadius,
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: Gap.md, vertical: 7),
          decoration: BoxDecoration(
            borderRadius: Radii.chipRadius,
            border: Border.all(color: t.stroke),
          ),
          child: Text(
            label,
            style: TextStyle(fontFamily: Typo.sans, fontSize: 12, color: t.inkDim),
          ),
        ),
      ),
    );
  }
}

/// The film page while it loads.
///
/// Shaped like the real page — artwork, poster, title, a block of text — so the
/// arrival of the data is a fill-in rather than a re-layout.
class _DetailSkeleton extends StatelessWidget {
  const _DetailSkeleton();

  @override
  Widget build(BuildContext context) {
    final size = MediaQuery.sizeOf(context);
    final gutter = size.width < 560 ? Gap.lg : Gap.xxl;
    final heroHeight = (size.height * 0.46).clamp(260.0, 520.0);

    return SingleChildScrollView(
      padding: EdgeInsets.fromLTRB(gutter, Gap.xl, gutter, Gap.xxxl),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Skeleton(width: double.infinity, height: heroHeight),
          Gap.hXl,
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Skeleton(width: 120, height: 180, borderRadius: Radii.cardRadius),
              Gap.wXl,
              const Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Skeleton(width: 240, height: 30, borderRadius: Radii.controlRadius),
                    Gap.hMd,
                    Skeleton(width: 180, height: 16, borderRadius: Radii.controlRadius),
                    Gap.hMd,
                    Skeleton(width: 300, height: 16, borderRadius: Radii.controlRadius),
                    Gap.hMd,
                    Skeleton(width: 220, height: 16, borderRadius: Radii.controlRadius),
                  ],
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// A codec name for display, or a neutral placeholder when it is unknown.
String _codecLabel(String codec) => codec.isEmpty ? 'unknown' : codec.toUpperCase();
