import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/site_provider.dart';
import '../../design/glass.dart';
import '../../design/tokens.dart';
import '../../design/ui.dart';

/// The library: every film on the server, with the controls an operator needs.
///
/// The bin is a view of the same table rather than a separate screen, because
/// the two questions — "what is in the library" and "what did I delete" — are
/// answered by the same columns, and an admin who mistyped a delete should not
/// have to hunt for where it went.
class LibraryScreen extends StatefulWidget {
  const LibraryScreen({super.key, required this.onNavigate});

  /// Navigates to an app location.
  final void Function(String location) onNavigate;

  @override
  State<LibraryScreen> createState() => _LibraryScreenState();
}

class _LibraryScreenState extends State<LibraryScreen> {
  /// How long to wait after the last keystroke before searching. Searching on
  /// every character would put a request per letter on a Pi.
  static const Duration _searchDebounce = Duration(milliseconds: 350);

  /// The narrowest the table is allowed to get before it scrolls sideways.
  static const double _minTableWidth = 1120;

  late final ApiClient _api = context.read<SiteProvider>().api;
  final TextEditingController _search = TextEditingController();

  /// `null` while the first page is loading, so the table can show skeletons
  /// rather than an empty-state that would be a lie.
  List<Movie>? _movies = const [];

  bool _loading = false;
  bool _trash = false;

  /// `null` means every status; otherwise `published` or `draft`.
  String? _status;

  /// The film whose action is in flight. Only one at a time: these actions move
  /// files around on the server, and queueing several by accident is worse than
  /// waiting.
  int? _busyId;

  String? _note;
  bool _noteOk = true;
  String? _error;

  Timer? _debounce;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _search.dispose();
    super.dispose();
  }

  /// Re-reads the table.
  ///
  /// [keepRows] keeps what is on screen while the next answer is in flight: a
  /// search should refine the table, not blank it and make the admin wait.
  Future<void> _load({bool keepRows = false}) async {
    if (!keepRows && mounted) setState(() => _movies = null);

    setState(() {
      _loading = true;
      _error = null;
    });

    final query = _search.text.trim();

    try {
      final movies = await _api.adminMovies(
        q: query.isEmpty ? null : query,
        status: _status,
        trash: _trash,
      );
      if (!mounted) return;
      setState(() => _movies = movies);
    } on ApiError catch (err) {
      if (!mounted) return;
      if (err.isUnauthorized) {
        widget.onNavigate('/admin');
        return;
      }
      setState(() => _error = err.message);
    } catch (_) {
      if (mounted) setState(() => _error = 'Could not load the library.');
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  void _onSearchChanged(String _) {
    _debounce?.cancel();
    _debounce = Timer(_searchDebounce, () => unawaited(_load(keepRows: true)));
  }

  /// Runs one row action with a visible busy state and a reported outcome.
  Future<void> _act(int movieId, Future<void> Function() action, String success) async {
    setState(() {
      _busyId = movieId;
      _note = null;
    });

    try {
      await action();
      if (!mounted) return;
      setState(() {
        _note = success;
        _noteOk = true;
      });
      await _load(keepRows: true);
    } on ApiError catch (err) {
      if (!mounted) return;
      if (err.isUnauthorized) {
        widget.onNavigate('/admin');
        return;
      }
      setState(() {
        _note = err.message;
        _noteOk = false;
      });
    } catch (_) {
      if (mounted) {
        setState(() {
          _note = 'That did not go through. Check the server log.';
          _noteOk = false;
        });
      }
    } finally {
      if (mounted) setState(() => _busyId = null);
    }
  }

  /// Soft delete: the film leaves the site, the file stays on disk.
  Future<void> _delete(Movie movie) async {
    final ok = await ConfirmDialog.show(
      context,
      title: 'Move to the bin?',
      message: '“${movie.title}” disappears from the public site and from search. '
          'Its file stays on the server, so you can restore it from the bin.',
      confirmLabel: 'Move to bin',
    );
    if (!ok || !mounted) return;
    await _act(movie.id, () => _api.adminDeleteMovie(movie.id), '“${movie.title}” is in the bin.');
  }

  /// Permanent delete. Two things are destroyed here, and the wording has to
  /// say both: the database row and the film file on the server's disk.
  Future<void> _purge(Movie movie) async {
    final ok = await ConfirmDialog.show(
      context,
      title: 'Delete “${movie.title}” for good?',
      message: 'This deletes the entry AND its file from the server\'s disk. The film is gone — '
          'not hidden, not moved to the bin — and the only way back is to copy the file over and '
          'upload it again. This cannot be undone.',
      confirmLabel: 'Delete the file',
      destructive: true,
    );
    if (!ok || !mounted) return;
    await _act(movie.id, () => _api.adminPurgeMovie(movie.id), '“${movie.title}” was deleted from disk.');
  }

  @override
  Widget build(BuildContext context) {
    final movies = _movies;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        _LibraryBar(
          search: _search,
          onSearchChanged: _onSearchChanged,
          onSearchSubmitted: () => unawaited(_load(keepRows: true)),
          loading: _loading,
          trash: _trash,
          onToggleTrash: () {
            setState(() => _trash = !_trash);
            unawaited(_load());
          },
          status: _status,
          onStatusChanged: (value) {
            setState(() => _status = value);
            unawaited(_load());
          },
          onRefresh: () => unawaited(_load(keepRows: true)),
          onAddFilm: () => widget.onNavigate('/admin/upload'),
          note: _note,
          noteOk: _noteOk,
        ),
        Gap.hLg,
        if (_error != null)
          ErrorState(message: _error!, onRetry: () => unawaited(_load()))
        else if (movies == null)
          const _LibrarySkeleton()
        else if (movies.isEmpty)
          EmptyState(
            icon: _trash ? Icons.delete_outline : Icons.movie_outlined,
            title: _trash ? 'The bin is empty' : 'No films match',
            message: _trash
                ? 'Films you delete appear here until you purge them, which is when the file on disk goes.'
                : 'Nothing in the library matches that search or filter. Clear it, or upload a film.',
            action: AccentButton(
              label: _trash ? 'Back to the library' : 'Add a film',
              icon: _trash ? Icons.arrow_back : Icons.add,
              variant: AccentButtonVariant.ghost,
              onPressed: () {
                if (_trash) {
                  setState(() => _trash = false);
                  unawaited(_load());
                } else {
                  widget.onNavigate('/admin/upload');
                }
              },
            ),
          )
        else
          LayoutBuilder(
            builder: (context, constraints) {
              // Below ~760px a table cannot hold these columns legibly, so the
              // same rows are drawn as cards instead.
              if (constraints.maxWidth < 760) {
                return _LibraryCards(
                  movies: movies,
                  trash: _trash,
                  busyId: _busyId,
                  onEdit: (id) => widget.onNavigate('/admin/movie/$id'),
                  onFeature: (movie) => unawaited(
                    _act(movie.id, () => _api.adminFeatureMovie(movie.id), '“${movie.title}” is now featured.'),
                  ),
                  onConvert: (movie) => unawaited(
                    _act(movie.id, () => _api.adminConvertMovie(movie.id), 'Queued a conversion for “${movie.title}”.'),
                  ),
                  onDelete: (movie) => unawaited(_delete(movie)),
                  onRestore: (movie) => unawaited(
                    _act(movie.id, () => _api.adminRestoreMovie(movie.id), 'Restored “${movie.title}”.'),
                  ),
                  onPurge: (movie) => unawaited(_purge(movie)),
                );
              }
              return _LibraryTable(
                movies: movies,
                trash: _trash,
                busyId: _busyId,
                minWidth: _minTableWidth,
                onEdit: (id) => widget.onNavigate('/admin/movie/$id'),
                onFeature: (movie) => unawaited(
                  _act(movie.id, () => _api.adminFeatureMovie(movie.id), '“${movie.title}” is now featured.'),
                ),
                onConvert: (movie) => unawaited(
                  _act(movie.id, () => _api.adminConvertMovie(movie.id), 'Queued a conversion for “${movie.title}”.'),
                ),
                onDelete: (movie) => unawaited(_delete(movie)),
                onRestore: (movie) => unawaited(
                  _act(movie.id, () => _api.adminRestoreMovie(movie.id), 'Restored “${movie.title}”.'),
                ),
                onPurge: (movie) => unawaited(_purge(movie)),
              );
            },
          ),
      ],
    );
  }
}

/// Search, filters, the bin toggle and the row of feedback under them.
class _LibraryBar extends StatelessWidget {
  const _LibraryBar({
    required this.search,
    required this.onSearchChanged,
    required this.onSearchSubmitted,
    required this.loading,
    required this.trash,
    required this.onToggleTrash,
    required this.status,
    required this.onStatusChanged,
    required this.onRefresh,
    required this.onAddFilm,
    required this.note,
    required this.noteOk,
  });

  final TextEditingController search;
  final ValueChanged<String> onSearchChanged;
  final VoidCallback onSearchSubmitted;
  final bool loading;
  final bool trash;
  final VoidCallback onToggleTrash;
  final String? status;
  final ValueChanged<String?> onStatusChanged;
  final VoidCallback onRefresh;
  final VoidCallback onAddFilm;
  final String? note;
  final bool noteOk;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Glass(
      padding: const EdgeInsets.all(Gap.lg),
      borderRadius: Radii.cardRadius,
      sheen: false,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Wrap(
            spacing: Gap.md,
            runSpacing: Gap.md,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              SizedBox(
                width: 280,
                child: GlassTextField(
                  controller: search,
                  hint: 'Search by title…',
                  prefixIcon: Icons.search,
                  onChanged: onSearchChanged,
                  onSubmitted: (_) => onSearchSubmitted(),
                ),
              ),
              _StatusFilter(
                value: status,
                onChanged: onStatusChanged,
                enabled: !trash,
              ),
              _TogglePill(
                label: trash ? 'Viewing the bin' : 'Bin',
                active: trash,
                activeTone: t.danger,
                hint: 'Show films that were deleted but whose files are still on disk',
                onTap: onToggleTrash,
              ),
              if (loading)
                SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(strokeWidth: 1.8, color: t.accent),
                )
              else
                IconButton(
                  onPressed: onRefresh,
                  icon: Icon(Icons.refresh, size: 18, color: t.inkDim),
                  tooltip: 'Reload the library',
                ),
              AccentButton(
                label: 'Add film',
                icon: Icons.add,
                onPressed: onAddFilm,
              ),
            ],
          ),
          if (note != null) ...[
            Gap.hMd,
            Text(
              note!,
              style: TextStyle(
                fontFamily: Typo.mono,
                fontSize: 11,
                color: noteOk ? t.accent : t.danger,
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// The published/draft filter.
class _StatusFilter extends StatelessWidget {
  const _StatusFilter({
    required this.value,
    required this.onChanged,
    required this.enabled,
  });

  /// `null` for "any status".
  final String? value;
  final ValueChanged<String?> onChanged;
  final bool enabled;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final effective = enabled ? value : null;

    return Opacity(
      opacity: enabled ? 1 : 0.4,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: Gap.md),
        decoration: BoxDecoration(
          borderRadius: Radii.chipRadius,
          border: Border.all(color: t.stroke),
          color: t.glass,
        ),
        child: DropdownButtonHideUnderline(
          child: DropdownButton<String?>(
            value: effective,
            onChanged: enabled ? onChanged : null,
            dropdownColor: t.void3,
            borderRadius: Radii.controlRadius,
            icon: Icon(Icons.expand_more, size: 16, color: t.inkDim),
            style: TextStyle(fontFamily: Typo.sans, fontSize: 12, color: t.ink),
            items: const [
              DropdownMenuItem<String?>(value: null, child: Text('All statuses')),
              DropdownMenuItem<String?>(value: 'published', child: Text('Published')),
              DropdownMenuItem<String?>(value: 'draft', child: Text('Draft')),
            ],
          ),
        ),
      ),
    );
  }
}

/// A pill toggle, used for the bin. Tintable so "viewing the bin" reads as a
/// warning rather than as just another filter.
class _TogglePill extends StatelessWidget {
  const _TogglePill({
    required this.label,
    required this.active,
    required this.activeTone,
    required this.hint,
    required this.onTap,
  });

  final String label;
  final bool active;
  final Color activeTone;
  final String hint;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Tooltip(
      message: hint,
      child: Material(
        color: active ? activeTone.withValues(alpha: 0.15) : t.glass,
        borderRadius: Radii.chipRadius,
        child: InkWell(
          onTap: onTap,
          borderRadius: Radii.chipRadius,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: Gap.lg, vertical: Gap.md),
            child: Text(
              label,
              style: TextStyle(
                fontFamily: Typo.sans,
                fontSize: 12,
                color: active ? activeTone : t.inkDim,
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Fixed widths shared by the table's header and its rows. Kept in one place so
/// a column can never drift out of alignment with its heading.
class _Cols {
  static const double year = 68;
  static const double runtime = 88;
  static const double size = 100;
  static const double format = 190;
  static const double views = 68;
  static const double status = 108;
  static const double actions = 196;
}

/// The wide-screen table.
class _LibraryTable extends StatelessWidget {
  const _LibraryTable({
    required this.movies,
    required this.trash,
    required this.busyId,
    required this.minWidth,
    required this.onEdit,
    required this.onFeature,
    required this.onConvert,
    required this.onDelete,
    required this.onRestore,
    required this.onPurge,
  });

  final List<Movie> movies;
  final bool trash;
  final int? busyId;
  final double minWidth;
  final void Function(int movieId) onEdit;
  final void Function(Movie movie) onFeature;
  final void Function(Movie movie) onConvert;
  final void Function(Movie movie) onDelete;
  final void Function(Movie movie) onRestore;
  final void Function(Movie movie) onPurge;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Glass(
      padding: EdgeInsets.zero,
      sheen: false,
      child: LayoutBuilder(
        builder: (context, constraints) {
          final width = constraints.maxWidth < minWidth ? minWidth : constraints.maxWidth;

          return SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: SizedBox(
              width: width,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(Gap.xl, Gap.lg, Gap.lg, Gap.md),
                    child: Row(
                      children: [
                        const Expanded(child: _Heading('Film')),
                        const SizedBox(width: _Cols.year, child: _Heading('Year')),
                        const SizedBox(width: _Cols.runtime, child: _Heading('Runtime')),
                        const SizedBox(width: _Cols.size, child: _Heading('Size')),
                        const SizedBox(width: _Cols.format, child: _Heading('Format')),
                        const SizedBox(width: _Cols.views, child: _Heading('Views')),
                        const SizedBox(width: _Cols.status, child: _Heading('Status')),
                        const SizedBox(width: _Cols.actions, child: _Heading('Actions', end: true)),
                      ],
                    ),
                  ),
                  Divider(height: 1, color: t.stroke),
                  for (final movie in movies)
                    _LibraryRow(
                      movie: movie,
                      trash: trash,
                      busy: busyId == movie.id,
                      onEdit: () => onEdit(movie.id),
                      onFeature: () => onFeature(movie),
                      onConvert: () => onConvert(movie),
                      onDelete: () => onDelete(movie),
                      onRestore: () => onRestore(movie),
                      onPurge: () => onPurge(movie),
                    ),
                ],
              ),
            ),
          );
        },
      ),
    );
  }
}

/// One film in the wide table.
class _LibraryRow extends StatelessWidget {
  const _LibraryRow({
    required this.movie,
    required this.trash,
    required this.busy,
    required this.onEdit,
    required this.onFeature,
    required this.onConvert,
    required this.onDelete,
    required this.onRestore,
    required this.onPurge,
  });

  final Movie movie;
  final bool trash;
  final bool busy;
  final VoidCallback onEdit;
  final VoidCallback onFeature;
  final VoidCallback onConvert;
  final VoidCallback onDelete;
  final VoidCallback onRestore;
  final VoidCallback onPurge;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final poster = artworkUrl(movie, ArtworkKind.poster);

    return DecoratedBox(
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: t.stroke.withValues(alpha: 0.5))),
      ),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(Gap.xl, Gap.md, Gap.lg, Gap.md),
        child: Row(
          children: [
            Expanded(
              child: Row(
                children: [
                  ClipRRect(
                    borderRadius: BorderRadius.circular(6),
                    child: Container(
                      width: 40,
                      height: 56,
                      decoration: BoxDecoration(
                        color: t.void3,
                        border: Border.all(color: t.stroke),
                      ),
                      child: poster == null
                          ? null
                          : Image.network(
                              poster,
                              fit: BoxFit.cover,
                              errorBuilder: (context, error, stack) => const SizedBox.shrink(),
                            ),
                    ),
                  ),
                  Gap.wMd,
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        InkWell(
                          onTap: onEdit,
                          child: Text(
                            movie.title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontFamily: Typo.sans, fontSize: 13, color: t.ink),
                          ),
                        ),
                        Gap.hXs,
                        Row(
                          children: [
                            Flexible(
                              child: Text(
                                movie.genres.isEmpty
                                    ? 'no genres'
                                    : movie.genres.take(3).join(' · '),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontFamily: Typo.mono,
                                  fontSize: 10,
                                  color: t.inkFaint,
                                ),
                              ),
                            ),
                            if (movie.isFeatured == 1) ...[
                              Gap.wSm,
                              MetaChip(label: 'featured', icon: Icons.star, tone: ChipTone.accent),
                            ],
                          ],
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
            SizedBox(
              width: _Cols.year,
              child: _Mono(movie.displayYear),
            ),
            SizedBox(width: _Cols.runtime, child: _Mono(movie.runtimeLabel)),
            SizedBox(width: _Cols.size, child: _Mono(formatBytes(movie.fileBytes))),
            SizedBox(width: _Cols.format, child: _FormatCell(movie: movie)),
            SizedBox(width: _Cols.views, child: _Mono('${movie.viewCount}')),
            SizedBox(
              width: _Cols.status,
              child: MetaChip(
                label: movie.status,
                icon: movie.isPublished ? Icons.public : Icons.visibility_off_outlined,
                tone: movie.isPublished ? ChipTone.success : ChipTone.warn,
              ),
            ),
            SizedBox(
              width: _Cols.actions,
              child: _RowActions(
                movie: movie,
                trash: trash,
                busy: busy,
                onEdit: onEdit,
                onFeature: onFeature,
                onConvert: onConvert,
                onDelete: onDelete,
                onRestore: onRestore,
                onPurge: onPurge,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// The narrow-screen rendering of the same rows.
class _LibraryCards extends StatelessWidget {
  const _LibraryCards({
    required this.movies,
    required this.trash,
    required this.busyId,
    required this.onEdit,
    required this.onFeature,
    required this.onConvert,
    required this.onDelete,
    required this.onRestore,
    required this.onPurge,
  });

  final List<Movie> movies;
  final bool trash;
  final int? busyId;
  final void Function(int movieId) onEdit;
  final void Function(Movie movie) onFeature;
  final void Function(Movie movie) onConvert;
  final void Function(Movie movie) onDelete;
  final void Function(Movie movie) onRestore;
  final void Function(Movie movie) onPurge;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      children: [
        for (final movie in movies)
          Padding(
            padding: const EdgeInsets.only(bottom: Gap.md),
            child: Glass(
              padding: const EdgeInsets.all(Gap.lg),
              borderRadius: Radii.cardRadius,
              sheen: false,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      ClipRRect(
                        borderRadius: BorderRadius.circular(6),
                        child: Container(
                          width: 44,
                          height: 64,
                          decoration: BoxDecoration(
                            color: t.void3,
                            border: Border.all(color: t.stroke),
                          ),
                          child: artworkUrl(movie, ArtworkKind.poster) == null
                              ? null
                              : Image.network(
                                  artworkUrl(movie, ArtworkKind.poster)!,
                                  fit: BoxFit.cover,
                                  errorBuilder: (context, error, stack) => const SizedBox.shrink(),
                                ),
                        ),
                      ),
                      Gap.wMd,
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            InkWell(
                              onTap: () => onEdit(movie.id),
                              child: Text(
                                movie.title,
                                style: TextStyle(
                                  fontFamily: Typo.sans,
                                  fontSize: 14,
                                  color: t.ink,
                                ),
                              ),
                            ),
                            Gap.hXs,
                            Wrap(
                              spacing: Gap.xs,
                              runSpacing: Gap.xs,
                              children: [
                                MetaChip(label: movie.displayYear, tone: ChipTone.neutral),
                                MetaChip(label: movie.runtimeLabel, tone: ChipTone.neutral),
                                MetaChip(label: formatBytes(movie.fileBytes), tone: ChipTone.neutral),
                                MetaChip(
                                  label: movie.status,
                                  tone: movie.isPublished ? ChipTone.success : ChipTone.warn,
                                ),
                                if (movie.isFeatured == 1)
                                  const MetaChip(label: 'featured', icon: Icons.star, tone: ChipTone.accent),
                              ],
                            ),
                            Gap.hSm,
                            _FormatCell(movie: movie),
                          ],
                        ),
                      ),
                    ],
                  ),
                  Gap.hMd,
                  Align(
                    alignment: Alignment.centerRight,
                    child: _RowActions(
                      movie: movie,
                      trash: trash,
                      busy: busyId == movie.id,
                      onEdit: () => onEdit(movie.id),
                      onFeature: () => onFeature(movie),
                      onConvert: () => onConvert(movie),
                      onDelete: () => onDelete(movie),
                      onRestore: () => onRestore(movie),
                      onPurge: () => onPurge(movie),
                    ),
                  ),
                ],
              ),
            ),
          ),
      ],
    );
  }
}

/// Codec and container, or the CONVERT badge when the file needs a conversion.
class _FormatCell extends StatelessWidget {
  const _FormatCell({required this.movie});

  final Movie movie;

  /// The container, taken from the file extension the server stored. The
  /// container and the codec are different facts — an MKV usually holds H.264 —
  /// and an admin chasing a playback problem needs both.
  String get _container {
    final dot = movie.filePath.lastIndexOf('.');
    if (dot < 0 || dot == movie.filePath.length - 1) return '—';
    return movie.filePath.substring(dot + 1).toUpperCase();
  }

  String get _codec {
    final video = movie.videoCodec.toUpperCase();
    final audio = movie.audioCodec.toUpperCase();
    if (video.isEmpty && audio.isEmpty) return 'unknown codec';
    if (audio.isEmpty) return video;
    return '$video · $audio';
  }

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    if (movie.needsConverting) {
      return Row(
        children: [
          const MetaChip(label: 'CONVERT', tone: ChipTone.warn),
          Gap.wSm,
          Flexible(
            child: Text(
              '$_container · $_codec',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontFamily: Typo.mono, fontSize: 10, color: t.inkFaint),
            ),
          ),
        ],
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        Text(
          _codec,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(fontFamily: Typo.mono, fontSize: 11, color: t.inkDim),
        ),
        Text(
          '$_container${movie.width > 0 ? ' · ${movie.width}×${movie.height}' : ''}',
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(fontFamily: Typo.mono, fontSize: 10, color: t.inkFaint),
        ),
      ],
    );
  }
}

/// The per-row action cluster.
///
/// A busy film shows a spinner instead of its buttons, so the admin gets an
/// unambiguous "this one is working" rather than a row of dead-looking icons.
class _RowActions extends StatelessWidget {
  const _RowActions({
    required this.movie,
    required this.trash,
    required this.busy,
    required this.onEdit,
    required this.onFeature,
    required this.onConvert,
    required this.onDelete,
    required this.onRestore,
    required this.onPurge,
  });

  final Movie movie;
  final bool trash;
  final bool busy;
  final VoidCallback onEdit;
  final VoidCallback onFeature;
  final VoidCallback onConvert;
  final VoidCallback onDelete;
  final VoidCallback onRestore;
  final VoidCallback onPurge;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    if (busy) {
      return Align(
        alignment: Alignment.centerRight,
        child: SizedBox(
          width: 18,
          height: 18,
          child: CircularProgressIndicator(strokeWidth: 1.8, color: t.accent),
        ),
      );
    }

    if (trash) {
      return Row(
        mainAxisAlignment: MainAxisAlignment.end,
        children: [
          _IconAction(
            icon: Icons.restore,
            tooltip: 'Restore to the library',
            onPressed: onRestore,
          ),
          _IconAction(
            icon: Icons.delete_forever,
            tooltip: 'Delete forever — removes the file from disk',
            tone: t.danger,
            onPressed: onPurge,
          ),
        ],
      );
    }

    return Row(
      mainAxisAlignment: MainAxisAlignment.end,
      children: [
        _IconAction(
          icon: Icons.star,
          tooltip: movie.isFeatured == 1 ? 'Already featured' : 'Make this the featured film',
          tone: movie.isFeatured == 1 ? t.accent : null,
          onPressed: onFeature,
        ),
        if (movie.needsConverting)
          _IconAction(
            icon: Icons.auto_fix_high,
            tooltip: 'Queue a conversion for this file',
            tone: t.warn,
            onPressed: onConvert,
          ),
        _IconAction(
          icon: Icons.edit_outlined,
          tooltip: 'Edit this film',
          onPressed: onEdit,
        ),
        _IconAction(
          icon: Icons.delete_outline,
          tooltip: 'Move to the bin (keeps the file)',
          onPressed: onDelete,
        ),
      ],
    );
  }
}

/// A compact icon button for the table's action column.
class _IconAction extends StatelessWidget {
  const _IconAction({
    required this.icon,
    required this.tooltip,
    required this.onPressed,
    this.tone,
  });

  final IconData icon;
  final String tooltip;
  final VoidCallback onPressed;

  /// Defaults to the dim ink colour, brightening to the accent on hover.
  final Color? tone;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Padding(
      padding: const EdgeInsets.only(left: Gap.xs),
      child: IconButton(
        onPressed: onPressed,
        tooltip: tooltip,
        iconSize: 17,
        visualDensity: VisualDensity.compact,
        icon: Icon(icon, size: 17, color: tone ?? t.inkDim),
      ),
    );
  }
}

/// A mono cell, for the columns that are pure data.
class _Mono extends StatelessWidget {
  const _Mono(this.text);

  final String text;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Text(
      text,
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
      style: TextStyle(fontFamily: Typo.mono, fontSize: 12, color: t.inkDim),
    );
  }
}

/// A column heading in the table's header row.
class _Heading extends StatelessWidget {
  const _Heading(this.text, {this.end = false});

  final String text;
  final bool end;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Text(
      text.toUpperCase(),
      textAlign: end ? TextAlign.right : TextAlign.left,
      style: TextStyle(
        fontFamily: Typo.mono,
        fontSize: 10,
        letterSpacing: 1.4,
        color: t.inkFaint,
      ),
    );
  }
}

/// Held on the first paint.
class _LibrarySkeleton extends StatelessWidget {
  const _LibrarySkeleton();

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      children: const [
        Skeleton(height: 72),
        Gap.hMd,
        Skeleton(height: 72),
        Gap.hMd,
        Skeleton(height: 72),
        Gap.hMd,
        Skeleton(height: 72),
      ],
    );
  }
}
