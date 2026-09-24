// TEMPORARY verification entrypoint — deleted before hand-off.
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import 'core/models.dart';
import 'core/site_provider.dart';
import 'design/aurora.dart';
import 'design/glass.dart';
import 'design/tokens.dart';
import 'design/tilt.dart';
import 'design/ui.dart';
import 'widgets/app_header.dart';
import 'widgets/carousel.dart';
import 'widgets/movie_card.dart';
import 'widgets/movie_grid.dart';
import 'widgets/movie_row.dart';

void main() => runApp(const ProbeApp());

Movie _movie(int id, {String? poster, int convert = 0, double rating = 7.8}) => Movie(
      id: id,
      slug: 'film-$id',
      title: 'The Incredibly Long Film Title Number $id',
      originalTitle: '',
      year: 1999 + (id % 20),
      runtimeSec: 8040,
      overview: '',
      tagline: '',
      country: '',
      language: '',
      rating: rating,
      posterPath: poster,
      filePath: '',
      fileBytes: 0,
      width: 0,
      height: 0,
      videoCodec: '',
      audioCodec: '',
      bitrate: 0,
      browserSafe: 1,
      needsConversion: convert,
      status: 'published',
      isFeatured: 0,
      viewCount: 0,
      createdAt: '',
      updatedAt: '2024-01-01',
    );

const List<CarouselSlide> _slides = <CarouselSlide>[
  CarouselSlide(
    id: 1,
    path: 'carousel/missing-a.jpg',
    caption: 'A very long caption that should wrap onto two lines on a narrow phone screen',
    sortOrder: 0,
    createdAt: '',
  ),
  CarouselSlide(
    id: 2,
    path: 'carousel/missing-b.jpg',
    caption: 'Second slide',
    sortOrder: 1,
    createdAt: '',
  ),
];

class ProbeApp extends StatelessWidget {
  const ProbeApp({super.key});

  @override
  Widget build(BuildContext context) {
    return ChangeNotifierProvider<SiteProvider>(
      create: (_) => SiteProvider()..load(),
      child: Builder(
        builder: (context) {
          final site = context.watch<SiteProvider>();
          final tokens = DesignTokens.amber(liteMode: site.lite)
              .withPreset(site.accent);
          return MaterialApp(
            debugShowCheckedModeBanner: false,
            theme: ThemeData(
              brightness: Brightness.dark,
              scaffoldBackgroundColor: tokens.voidBase,
              extensions: <ThemeExtension<dynamic>>[tokens],
            ),
            home: const ProbePage(),
          );
        },
      ),
    );
  }
}

class ProbePage extends StatelessWidget {
  const ProbePage({super.key});

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final probeCase = Uri.base.fragment.isEmpty ? 'all' : Uri.base.fragment;
    final movies = List<Movie>.generate(30, _movie);

    final body = switch (probeCase) {
      'hoverBoth' => const Center(
          child: _HoverLayout(exitSetsState: true),
        ),
      'hoverEnterOnly' => const Center(
          child: _HoverLayout(exitSetsState: false),
        ),
      'glass' => const Center(
          child: Glass(child: SizedBox(width: 200, height: 100)),
        ),
      'glassNoSheen' => const Center(
          child: Glass(sheen: false, child: SizedBox(width: 200, height: 100)),
        ),
      'glassLite' => Center(child: _lite(const Glass(child: SizedBox(width: 200, height: 100)))),
      'tilt' => const Center(
          child: TiltCard(child: SizedBox(width: 200, height: 100)),
        ),
      'tiltLite' => Center(child: _lite(const TiltCard(child: SizedBox(width: 200, height: 100)))),
      'plain' => const Center(
          child: MouseRegion(
            cursor: SystemMouseCursors.click,
            child: SizedBox(width: 100, height: 100),
          ),
        ),
      'plainGd' => Center(
          child: MouseRegion(
            cursor: SystemMouseCursors.click,
            child: GestureDetector(
              onTap: _noop,
              child: const SizedBox(width: 100, height: 100),
            ),
          ),
        ),
      'btn' => Center(
          child: Wrap(
            spacing: Gap.md,
            children: [
              AccentButton(label: 'Primary', onPressed: _noop),
              AccentButton(
                label: 'Ghost',
                icon: Icons.refresh,
                variant: AccentButtonVariant.ghost,
                onPressed: _noop,
              ),
              AccentButton(
                label: 'Danger',
                icon: Icons.delete_outline,
                variant: AccentButtonVariant.danger,
                onPressed: _noop,
              ),
            ],
          ),
        ),
      'btnLoading' => Center(
          child: Wrap(
            spacing: Gap.md,
            children: [
              const AccentButton(label: 'Loading', loading: true),
              const AccentButton(label: 'Disabled'),
            ],
          ),
        ),
      'chip' => const Center(
          child: Wrap(
            spacing: Gap.sm,
            children: [
              MetaChip(label: 'CONVERT', tone: ChipTone.warn),
              MetaChip(label: 'Ready', tone: ChipTone.success),
              LiveDot(label: '2 watching'),
            ],
          ),
        ),
      'field' => const Center(
          child: SizedBox(
            width: 320,
            child: GlassTextField(
              label: 'Title',
              hint: 'Film title',
              prefixIcon: Icons.search,
            ),
          ),
        ),
      'tile' => Center(
          child: Padding(
            padding: const EdgeInsets.all(Gap.lg),
            child: Row(
              children: [
                const Expanded(
                  child: StatTile(
                    label: 'Films',
                    value: '240',
                    icon: Icons.movie_outlined,
                    tone: ChipTone.accent,
                  ),
                ),
                Gap.wMd,
                const Expanded(
                  child: StatTile(
                    label: 'Live viewers',
                    value: '3',
                    icon: Icons.visibility_outlined,
                    tone: ChipTone.success,
                  ),
                ),
              ],
            ),
          ),
        ),
      'bar' => const Center(
          child: SizedBox(
            width: 320,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                ProgressBar(value: 0.42),
                Gap.hMd,
                ProgressBar(value: 0.75, showShimmer: true),
              ],
            ),
          ),
        ),
      'skel' => const Center(
          child: SizedBox(width: 240, child: Skeleton(height: 24)),
        ),
      'empty' => Center(
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                EmptyState(
                  icon: Icons.inbox_outlined,
                  title: 'Nothing saved yet',
                  message: 'Tap the heart on a film to keep it here.',
                  action: AccentButton(
                    label: 'Browse films',
                    variant: AccentButtonVariant.ghost,
                    onPressed: _noop,
                  ),
                ),
                ErrorState(
                  message: 'Could not reach the library.',
                  hint: 'Is the server running on port 8080?',
                  onRetry: _noop,
                ),
              ],
            ),
          ),
        ),
      'head' => Center(
          child: Padding(
            padding: const EdgeInsets.all(Gap.lg),
            child: SectionHeading(
              title: 'Primitives',
              subtitle: 'buttons, chips, tiles',
              trailing: const MetaChip(label: 'admin', tone: ChipTone.accent),
            ),
          ),
        ),
      'card' => Center(
          child: SizedBox(
            width: 212,
            height: 370,
            child: MovieCard(movie: _movie(1)),
          ),
        ),
      'cardLoose' => SingleChildScrollView(
          child: Column(
            children: [MovieCard(movie: _movie(1), width: 212)],
          ),
        ),
      'row' => SingleChildScrollView(
          child: MovieRow(
            title: 'Recently added',
            subtitle: 'The 10 newest of 240',
            movies: movies.take(10).toList(),
            onSeeAll: _noop,
            onTap: (m) {},
          ),
        ),
      'grid' => SingleChildScrollView(
          child: MovieGrid(
            title: 'All films',
            total: 240,
            movies: movies,
            onTap: (m) {},
          ),
        ),
      'header' => const AppHeader(onNavigate: _noopNav, currentPath: '/browse'),
      'carousel' => const SingleChildScrollView(child: HomeCarousel(slides: _slides)),
      'prims' => SingleChildScrollView(
          child: Padding(
            padding: const EdgeInsets.all(Gap.lg),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const SectionHeading(
                  title: 'Primitives',
                  subtitle: 'buttons, chips, tiles',
                  trailing: MetaChip(label: 'admin', tone: ChipTone.accent),
                ),
                Gap.hLg,
                Wrap(
                  spacing: Gap.md,
                  runSpacing: Gap.md,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    AccentButton(label: 'Primary', onPressed: _noop),
                    AccentButton(
                      label: 'Secondary',
                      icon: Icons.refresh,
                      variant: AccentButtonVariant.ghost,
                      onPressed: _noop,
                    ),
                    AccentButton(
                      label: 'Delete',
                      icon: Icons.delete_outline,
                      variant: AccentButtonVariant.danger,
                      onPressed: _noop,
                    ),
                    const AccentButton(label: 'Loading', loading: true),
                    const AccentButton(label: 'Disabled'),
                    const MetaChip(label: 'CONVERT', tone: ChipTone.warn),
                    const LiveDot(label: '2 watching'),
                  ],
                ),
                Gap.hLg,
                const GlassTextField(
                  label: 'Title',
                  hint: 'Film title',
                  prefixIcon: Icons.search,
                ),
                Gap.hLg,
                Row(
                  children: [
                    const Expanded(
                      child: StatTile(
                        label: 'Films',
                        value: '240',
                        icon: Icons.movie_outlined,
                        tone: ChipTone.accent,
                      ),
                    ),
                    Gap.wMd,
                    const Expanded(
                      child: StatTile(
                        label: 'Live viewers',
                        value: '3',
                        icon: Icons.visibility_outlined,
                        tone: ChipTone.success,
                      ),
                    ),
                  ],
                ),
                Gap.hLg,
                const ProgressBar(value: 0.42),
                Gap.hMd,
                const ProgressBar(value: 0.75, showShimmer: true),
                Gap.hLg,
                const Skeleton(height: 24),
                Gap.hXxl,
                EmptyState(
                  icon: Icons.inbox_outlined,
                  title: 'Nothing saved yet',
                  message: 'Tap the heart on a film to keep it here.',
                  action: AccentButton(
                    label: 'Browse films',
                    variant: AccentButtonVariant.ghost,
                    onPressed: _noop,
                  ),
                ),
                Gap.hXxl,
                ErrorState(
                  message: 'Could not reach the library.',
                  hint: 'Is the server running on port 8080?',
                  onRetry: _noop,
                ),
              ],
            ),
          ),
        ),
      _ => SingleChildScrollView(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const AppHeader(onNavigate: _noopNav, currentPath: '/browse'),
              Gap.hXl,
              const HomeCarousel(slides: _slides),
              Gap.hXxl,
              MovieRow(
                title: 'Recently added',
                subtitle: 'The 30 newest of 240',
                movies: movies.take(10).toList(),
                onSeeAll: _noop,
                onTap: (m) {},
              ),
              Gap.hXxl,
              MovieRow(
                title: 'Continue watching',
                subtitle: 'Picks up exactly where you stopped',
                movies: movies.take(6).toList(),
                onTap: (m) {},
                progressFor: (m) => const LocalProgress(
                  positionSec: 900,
                  durationSec: 8040,
                  completed: false,
                  updatedAt: 0,
                ),
              ),
              Gap.hXxl,
              MovieGrid(
                title: 'All films',
                total: 240,
                movies: movies,
                onTap: (m) {},
              ),
              Gap.hXxl,
              Text('end of probe', style: TextStyle(color: t.inkFaint)),
            ],
          ),
        ),
    };

    final page = Scaffold(backgroundColor: Colors.transparent, body: body);

    // The aurora is left out of the isolated cases so a failure inside it cannot
    // be mistaken for a failure in the widget under test.
    return probeCase == 'all' || probeCase == 'aurora'
        ? Aurora(child: page)
        : ColoredBox(color: t.voidBase, child: page);
  }
}

void _noop() {}

void _noopNav(String location) {}

/// Rebuilds the tree with a lite-mode token set, so a case can compare the
/// expensive code path against the cheap one.
Widget _lite(Widget child) => Builder(
      builder: (context) => Theme(
        data: Theme.of(context).copyWith(
          extensions: <ThemeExtension<dynamic>>[
            context.tokens.copyWith(liteMode: true),
          ],
        ),
        child: child,
      ),
    );

/// Minimal control: exactly the pattern `Glass` and `TiltCard` use — a
/// `MouseRegion` built *inside* a `LayoutBuilder` whose handlers call
/// `setState`. Kept free of anything from this project so a failure here
/// blames the pattern, not the caller.
class _HoverLayout extends StatefulWidget {
  const _HoverLayout({required this.exitSetsState});

  /// When false, `onExit` only rebuilds if something actually changed, which is
  /// what an exit dispatch during layout would otherwise turn into a rebuild.
  final bool exitSetsState;

  @override
  State<_HoverLayout> createState() => _HoverLayoutState();
}

class _HoverLayoutState extends State<_HoverLayout> {
  Offset? _pointer;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        return MouseRegion(
          onHover: (event) => setState(() => _pointer = event.localPosition),
          onExit: widget.exitSetsState
              ? (_) => setState(() => _pointer = null)
              : (_) {
                  if (_pointer != null) setState(() => _pointer = null);
                },
          child: SizedBox(
            width: 200,
            height: 100,
            child: ColoredBox(color: _pointer == null ? const Color(0xFF222222) : const Color(0xFF333333)),
          ),
        );
      },
    );
  }
}
