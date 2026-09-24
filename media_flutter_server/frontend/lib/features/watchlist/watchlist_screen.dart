import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/site_provider.dart';
import '../../design/tokens.dart';
import '../../design/ui.dart';
import '../../widgets/movie_card.dart';
import '../../widgets/movie_grid.dart';

/// Saved films for this browser's device key.
///
/// There are no accounts, so "your watchlist" means "the list this browser's
/// device key owns". The original said so out loud on the page — "Saved on this
/// device — no account needed" — because a viewer who expects a login would
/// otherwise assume the list follows them to another machine. It does not, and
/// saying so is cheaper than a support question.
class WatchlistScreen extends StatefulWidget {
  /// Creates the watchlist screen.
  const WatchlistScreen({super.key, required this.onNavigate});

  /// Receives an app location, e.g. `/movie/heat` or `/browse`.
  final void Function(String location) onNavigate;

  @override
  State<WatchlistScreen> createState() => _WatchlistScreenState();
}

class _WatchlistScreenState extends State<WatchlistScreen> {
  /// Null while the first load is in flight.
  List<Movie>? _movies;

  String? _error;

  /// Ids currently being removed, so each card can show its own progress without
  /// freezing the rest of the grid.
  final Set<int> _removing = <int>{};

  /// A failed remove is reported inline rather than in a snack bar: the app shell
  /// is not guaranteed to own a [Scaffold], and a message that vanishes on its own
  /// is the wrong shape for "this did not happen".
  String? _actionError;

  /// True while the viewer is tidying the list.
  bool _editing = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final api = context.read<SiteProvider>().api;
    setState(() {
      _error = null;
      _actionError = null;
    });

    try {
      final movies = await api.watchlist();
      if (!mounted) return;
      setState(() => _movies = movies);
    } on ApiError catch (err) {
      if (!mounted) return;
      setState(() => _error = err.message);
    } catch (_) {
      if (!mounted) return;
      setState(() => _error = 'The watchlist could not be loaded.');
    }
  }

  /// Removes one film, from the server and from the local mirror.
  Future<void> _remove(Movie movie) async {
    if (_removing.contains(movie.id)) return;

    final site = context.read<SiteProvider>();
    setState(() {
      _removing.add(movie.id);
      _actionError = null;
    });

    try {
      if (site.isSaved(movie.id)) {
        // Through the provider, so the local mirror and every heart icon on the
        // page stay in step with the server.
        await site.toggleSaved(movie.id);
      } else {
        // The mirror does not know this id — it was added from another profile
        // on this browser, or the mirror was cleared. `toggleSaved` would ADD
        // it, so the removal goes straight to the server instead.
        await site.api.toggleWatchlist(movie.id, add: false);
      }

      if (!mounted) return;
      setState(() => _movies = _movies?.where((m) => m.id != movie.id).toList());
    } on ApiError catch (err) {
      if (!mounted) return;
      setState(() => _actionError = err.message);
    } catch (_) {
      if (!mounted) return;
      setState(() => _actionError = 'Could not remove ${movie.title}.');
    } finally {
      if (mounted) setState(() => _removing.remove(movie.id));
    }
  }

  void _openMovie(Movie movie) => widget.onNavigate('/movie/${movie.slug}');

  @override
  Widget build(BuildContext context) {
    final movies = _movies;

    // The public shell hands each screen a bare box inside its header row, so
    // every screen owns its own scrolling — the original's pages scrolled with
    // the document, which Flutter has no equivalent of here.
    return LayoutBuilder(
      builder: (context, constraints) {
        // `MovieGrid` insets itself by this rule, so the heading and the error
        // panels have to use the same numbers to line up with the posters.
        final pad = EdgeInsets.symmetric(horizontal: _gutterFor(constraints.maxWidth));

        return SingleChildScrollView(
          padding: const EdgeInsets.only(top: Gap.xl, bottom: Gap.xxxl),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Padding(
                padding: pad,
                child: SectionHeading(
                  title: 'Watchlist',
                  subtitle: 'Saved on this device — no account needed',
                  trailing: (movies == null || movies.isEmpty)
                      ? null
                      : AccentButton(
                          label: _editing ? 'Done' : 'Edit',
                          icon: _editing ? Icons.check : Icons.edit_outlined,
                          variant: AccentButtonVariant.ghost,
                          onPressed: () => setState(() => _editing = !_editing),
                        ),
                ),
              ),
              Gap.hLg,

              if (_error != null)
                Padding(
                  padding: pad,
                  child: ErrorState(message: _error!, onRetry: () => unawaited(_load())),
                )
              else if (_actionError != null) ...[
                Padding(
                  padding: pad,
                  child: _InlineError(
                    message: _actionError!,
                    onDismiss: () => setState(() => _actionError = null),
                  ),
                ),
                Gap.hLg,
              ],

              if (_error == null) _body(movies, pad),
            ],
          ),
        );
      },
    );
  }

  Widget _body(List<Movie>? movies, EdgeInsets pad) {
    if (movies == null) {
      // The grid's own skeletons, so the placeholders are the same size as the
      // posters that replace them and the page does not jump on arrival.
      return MovieGrid(movies: const [], onTap: _openMovie, loading: true);
    }

    if (movies.isEmpty) {
      return Padding(
        padding: pad,
        child: EmptyState(
          icon: Icons.bookmark_border,
          title: 'Nothing saved yet',
          message: 'Add films from any poster card and they will collect here.',
          action: AccentButton(
            label: 'Browse the collection',
            icon: Icons.grid_view_outlined,
            variant: AccentButtonVariant.ghost,
            onPressed: () => widget.onNavigate('/browse'),
          ),
        ),
      );
    }

    if (!_editing) {
      return MovieGrid(movies: movies, onTap: _openMovie);
    }

    return Padding(
      padding: pad,
      child: _EditableGrid(
        movies: movies,
        removing: _removing,
        onRemove: _remove,
      ),
    );
  }
}

/// The gutters `MovieGrid` applies to itself.
///
/// Mirrored here so the heading and the empty and error panels line up with the
/// posters between them.
double _gutterFor(double width) => width < 640 ? Gap.lg : (width < 1024 ? Gap.xl : 40);

/// The grid in edit mode.
///
/// Built from the same [MovieCard] the read-only grid uses so the two views are
/// visually identical, with a remove affordance stacked over the poster.
/// [MovieGrid] has no per-card trailing slot, and adding one would mean changing
/// a widget this screen does not own.
class _EditableGrid extends StatelessWidget {
  const _EditableGrid({
    required this.movies,
    required this.removing,
    required this.onRemove,
  });

  final List<Movie> movies;
  final Set<int> removing;
  final void Function(Movie movie) onRemove;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        // Two columns at 360px up to six on a wide desktop, matching the poster
        // grid's own breakpoints so switching in and out of edit mode does not
        // reshuffle the page.
        final width = constraints.maxWidth;
        final columns = width < 560
            ? 2
            : width < 900
                ? 3
                : width < 1240
                    ? 4
                    : width < 1560
                        ? 5
                        : 6;

        const gap = Gap.lg;
        final cardWidth = (width - gap * (columns - 1)) / columns;

        return Wrap(
          spacing: gap,
          runSpacing: gap,
          children: [
            for (final movie in movies)
              SizedBox(
                width: cardWidth,
                child: _EditableCard(
                  movie: movie,
                  removing: removing.contains(movie.id),
                  onRemove: () => onRemove(movie),
                ),
              ),
          ],
        );
      },
    );
  }
}

/// One poster with a remove button during edit mode.
class _EditableCard extends StatelessWidget {
  const _EditableCard({
    required this.movie,
    required this.removing,
    required this.onRemove,
  });

  final Movie movie;
  final bool removing;
  final VoidCallback onRemove;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Stack(
      children: [
        // The card's own tap is deliberately inert here: while the viewer is
        // tidying the list, a stray tap on a poster navigating away would lose
        // whatever they were in the middle of. The remove button is the only
        // action edit mode offers.
        Opacity(
          opacity: removing ? 0.45 : 1,
          child: MovieCard(movie: movie, onTap: null, showSaveAction: false),
        ),
        Positioned(
          top: Gap.sm,
          right: Gap.sm,
          child: Tooltip(
            message: 'Remove from watchlist',
            child: Material(
              color: t.voidBase.withValues(alpha: 0.72),
              shape: const CircleBorder(),
              clipBehavior: Clip.antiAlias,
              child: InkWell(
                onTap: removing ? null : onRemove,
                child: SizedBox(
                  width: 34,
                  height: 34,
                  child: removing
                      ? Padding(
                          padding: const EdgeInsets.all(Gap.sm),
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: t.danger,
                          ),
                        )
                      : Icon(Icons.close, size: 18, color: t.danger),
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }
}

/// A one-line failure notice with a dismiss control.
class _InlineError extends StatelessWidget {
  const _InlineError({required this.message, required this.onDismiss});

  final String message;
  final VoidCallback onDismiss;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: Gap.md, vertical: Gap.sm),
      decoration: BoxDecoration(
        color: t.danger.withValues(alpha: 0.10),
        borderRadius: Radii.controlRadius,
        border: Border.all(color: t.danger.withValues(alpha: 0.35)),
      ),
      child: Row(
        children: [
          Icon(Icons.error_outline, size: 16, color: t.danger),
          Gap.wSm,
          Expanded(
            child: Text(
              message,
              style: TextStyle(fontFamily: Typo.sans, fontSize: 13, color: t.ink),
            ),
          ),
          IconButton(
            onPressed: onDismiss,
            icon: Icon(Icons.close, size: 16, color: t.inkFaint),
            tooltip: 'Dismiss',
            visualDensity: VisualDensity.compact,
          ),
        ],
      ),
    );
  }
}
