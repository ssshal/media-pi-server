import 'dart:async';
import 'dart:js_interop';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:web/web.dart' as web;

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/site_provider.dart';
import '../../design/glass.dart';
import '../../design/tokens.dart';
import '../../design/ui.dart';

/// Replace, regenerate or remove a film's poster and cover image.
///
/// This exists because TMDB's image host is not reachable from every network.
/// When it is blocked, ingest falls back to a frame taken from the film itself —
/// which beats a grey placeholder, but is not real cover art. This panel is the
/// way to put real cover art in without re-uploading a multi-gigabyte file.
///
/// The server re-encodes whatever arrives to the exact size the site uses, so a
/// wrongly shaped image is centre-cropped rather than squashed.
class ArtworkPanel extends StatefulWidget {
  const ArtworkPanel({
    super.key,
    required this.movieId,
    required this.onChanged,
  });

  /// The film being edited. There is no single-film admin GET, so this panel
  /// keeps its own view of the artwork paths rather than taking a whole [Movie].
  final int movieId;

  /// Called after a successful change so the host screen can refresh its own
  /// copy of the film — the paths and `updated_at` it is holding are now stale.
  final void Function() onChanged;

  @override
  State<ArtworkPanel> createState() => _ArtworkPanelState();
}

class _ArtworkPanelState extends State<ArtworkPanel> {
  late final ApiClient _api = context.read<SiteProvider>().api;

  ({
    String? posterPath,
    String? backdropPath,
    int? tmdbId,
    bool tmdbEnabled,
    bool imageHostBlocked,
  })? _status;

  /// Which slot is working, so only that slot dims and spins.
  ArtworkKind? _busy;

  String? _note;
  bool _noteOk = true;
  String? _loadError;

  /// Cache-busting version for the artwork URLs.
  ///
  /// `/media` is served with a long immutable cache, so replacing a poster at
  /// the same path would leave the browser showing the old one for a week. The
  /// film's `updated_at` normally does this job — this panel does not hold the
  /// film, so it uses the time of the last reload instead, which changes for
  /// exactly the same reason.
  String _version = '';

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    try {
      final status = await _api.adminArtworkStatus(widget.movieId);
      if (!mounted) return;
      setState(() {
        _status = status;
        _version = DateTime.now().toIso8601String();
        _loadError = null;
      });
    } on ApiError catch (err) {
      if (mounted) setState(() => _loadError = err.message);
    } catch (_) {
      if (mounted) setState(() => _loadError = 'Could not read the artwork status.');
    }
  }

  /// Runs one artwork action with a per-slot busy state and a reported outcome.
  ///
  /// The action returns nothing on purpose: three of the four calls answer with
  /// the new path and one with nothing at all, and the panel only ever needs
  /// "did it work" — the path is re-read from the status endpoint either way.
  Future<void> _run(ArtworkKind kind, Future<void> Function() action, String success) async {
    setState(() {
      _busy = kind;
      _note = null;
    });

    try {
      await action();
      if (!mounted) return;
      setState(() {
        _note = success;
        _noteOk = true;
      });
      await _load();
      if (mounted) widget.onChanged();
    } on ApiError catch (err) {
      // The server's own explanation, verbatim: when image.tmdb.org is
      // unreachable its message says so, and that is more useful than anything
      // this screen could invent.
      if (mounted) {
        setState(() {
          _note = err.message;
          _noteOk = false;
        });
      }
    } catch (_) {
      if (mounted) {
        setState(() {
          _note = 'That did not go through.';
          _noteOk = false;
        });
      }
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  /// Uploads an image the operator chose from their own machine.
  Future<void> _upload(ArtworkKind kind) async {
    final picked = await pickFileBytes();
    if (picked == null || !mounted) return;

    await _run(
      kind,
      () => _api.adminReplaceArtwork(widget.movieId, kind, picked.bytes),
      'New ${kind.slug} saved from ${picked.name}.',
    );
  }

  /// The URL the panel draws, built through the same helper the public site
  /// uses so the versioning behaviour cannot drift between the two.
  String? _url(ArtworkKind kind, String? path) {
    if (path == null || path.isEmpty) return null;
    return artworkUrl(
      Movie.fromJson({
        'poster_path': _status?.posterPath,
        'backdrop_path': _status?.backdropPath,
        'updated_at': _version,
      }),
      kind,
    );
  }

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final status = _status;

    if (_loadError != null) {
      return ErrorState(message: _loadError!, onRetry: () => unawaited(_load()));
    }

    if (status == null) {
      return const Skeleton(height: 260);
    }

    return Glass(
      padding: const EdgeInsets.all(Gap.xl),
      sheen: false,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          const SectionHeading(
            title: 'Artwork',
            subtitle: 'A poster is cropped to 2:3 and a cover image to 16:9. Anything you upload '
                'is resized to match, so a differently shaped image is cropped rather than stretched.',
          ),
          Gap.hLg,
          _SourceNotes(status: status),
          Gap.hLg,
          LayoutBuilder(
            builder: (context, constraints) {
              final poster = _Slot(
                title: 'Poster',
                hint: 'Shown on cards, the watchlist and the film page.',
                url: _url(ArtworkKind.poster, status.posterPath),
                aspect: 2 / 3,
                width: 190,
                busy: _busy == ArtworkKind.poster,
                disabled: _busy != null,
                tmdbAvailable: status.tmdbId != null,
                onUpload: () => unawaited(_upload(ArtworkKind.poster)),
                onFromFilm: () => unawaited(
                  _run(
                    ArtworkKind.poster,
                    () async {
                      await _api.adminRegenerateArtwork(widget.movieId, ArtworkKind.poster);
                    },
                    'Poster taken from a frame of the film.',
                  ),
                ),
                onFromTmdb: () => unawaited(
                  _run(
                    ArtworkKind.poster,
                    () async {
                      await _api.adminArtworkFromTmdb(widget.movieId, ArtworkKind.poster);
                    },
                    'Poster downloaded from TMDB.',
                  ),
                ),
                onRemove: () => unawaited(
                  _run(
                    ArtworkKind.poster,
                    () => _api.adminRemoveArtwork(widget.movieId, ArtworkKind.poster),
                    'Poster removed.',
                  ),
                ),
              );

              final backdrop = _Slot(
                title: 'Cover image',
                hint: 'The wide image behind the hero and the film page.',
                url: _url(ArtworkKind.backdrop, status.backdropPath),
                aspect: 16 / 9,
                width: null,
                busy: _busy == ArtworkKind.backdrop,
                disabled: _busy != null,
                tmdbAvailable: status.tmdbId != null,
                onUpload: () => unawaited(_upload(ArtworkKind.backdrop)),
                onFromFilm: () => unawaited(
                  _run(
                    ArtworkKind.backdrop,
                    () async {
                      await _api.adminRegenerateArtwork(widget.movieId, ArtworkKind.backdrop);
                    },
                    'Cover image taken from a frame of the film.',
                  ),
                ),
                onFromTmdb: () => unawaited(
                  _run(
                    ArtworkKind.backdrop,
                    () async {
                      await _api.adminArtworkFromTmdb(widget.movieId, ArtworkKind.backdrop);
                    },
                    'Cover image downloaded from TMDB.',
                  ),
                ),
                onRemove: () => unawaited(
                  _run(
                    ArtworkKind.backdrop,
                    () => _api.adminRemoveArtwork(widget.movieId, ArtworkKind.backdrop),
                    'Cover image removed.',
                  ),
                ),
              );

              if (constraints.maxWidth < 620) {
                return Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  mainAxisSize: MainAxisSize.min,
                  children: [poster, Gap.hXl, backdrop],
                );
              }

              return Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  poster,
                  Gap.wXl,
                  Expanded(child: backdrop),
                ],
              );
            },
          ),
          if (_note != null) ...[
            Gap.hLg,
            Text(
              _note!,
              style: TextStyle(
                fontFamily: Typo.sans,
                fontSize: 12,
                height: 1.5,
                color: _noteOk ? t.accent : t.danger,
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// The two facts about *where* artwork can come from, stated plainly.
///
/// This is a deployment that has a real, documented failure mode: when the
/// server cannot reach image.tmdb.org, artwork falls back to a frame from the
/// film. That is a working fallback, not a broken state, and saying so here
/// saves an operator from filing a bug about "missing posters".
class _SourceNotes extends StatelessWidget {
  const _SourceNotes({required this.status});

  final ({String? posterPath, String? backdropPath, int? tmdbId, bool tmdbEnabled, bool imageHostBlocked})
      status;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        Wrap(
          spacing: Gap.sm,
          runSpacing: Gap.sm,
          children: [
            MetaChip(
              label: status.tmdbEnabled ? 'TMDB connected' : 'TMDB not configured',
              icon: status.tmdbEnabled ? Icons.check_circle_outline : Icons.link_off,
              tone: status.tmdbEnabled ? ChipTone.success : ChipTone.neutral,
            ),
            MetaChip(
              label: status.tmdbId == null ? 'No TMDB id' : 'TMDB #${status.tmdbId}',
              icon: Icons.tag,
              tone: status.tmdbId == null ? ChipTone.warn : ChipTone.neutral,
            ),
          ],
        ),
        if (status.imageHostBlocked) ...[
          Gap.hMd,
          Container(
            padding: const EdgeInsets.all(Gap.lg),
            decoration: BoxDecoration(
              color: t.warn.withValues(alpha: 0.10),
              borderRadius: Radii.cardRadius,
              border: Border.all(color: t.warn.withValues(alpha: 0.25)),
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Padding(
                  padding: const EdgeInsets.only(top: 2),
                  child: Icon(Icons.image_not_supported_outlined, size: 16, color: t.warn),
                ),
                Gap.wMd,
                Expanded(
                  child: Text(
                    'image.tmdb.org is unreachable from this network, so artwork is taken from '
                    'a frame of the film instead. That is a fallback, not a failure — the film '
                    'plays normally. To use real cover art, upload an image with the buttons below.',
                    style: TextStyle(
                      fontFamily: Typo.sans,
                      fontSize: 12,
                      height: 1.5,
                      color: t.inkDim,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ],
      ],
    );
  }
}

/// One artwork slot: the image, its four actions, and its own busy overlay.
class _Slot extends StatelessWidget {
  const _Slot({
    required this.title,
    required this.hint,
    required this.url,
    required this.aspect,
    required this.width,
    required this.busy,
    required this.disabled,
    required this.tmdbAvailable,
    required this.onUpload,
    required this.onFromFilm,
    required this.onFromTmdb,
    required this.onRemove,
  });

  final String title;
  final String hint;

  /// Null when the slot is empty.
  final String? url;

  final double aspect;

  /// Null for the backdrop, which fills whatever room is left.
  final double? width;

  final bool busy;
  final bool disabled;
  final bool tmdbAvailable;
  final VoidCallback onUpload;
  final VoidCallback onFromFilm;
  final VoidCallback onFromTmdb;
  final VoidCallback onRemove;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    final preview = AspectRatio(
      aspectRatio: aspect,
      child: Container(
        decoration: BoxDecoration(
          color: t.void3,
          borderRadius: Radii.controlRadius,
          border: Border.all(color: t.stroke),
        ),
        clipBehavior: Clip.antiAlias,
        child: url == null
            ? Icon(Icons.image_outlined, size: 20, color: t.inkFaint)
            : Image.network(
                url!,
                fit: BoxFit.cover,
                errorBuilder: (context, error, stack) =>
                    Icon(Icons.image_not_supported_outlined, size: 20, color: t.inkFaint),
              ),
      ),
    );

    final Widget body = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        Text(
          title.toUpperCase(),
          style: TextStyle(
            fontFamily: Typo.mono,
            fontSize: 10,
            letterSpacing: 1.4,
            color: t.inkFaint,
          ),
        ),
        Gap.hXs,
        Text(
          hint,
          style: TextStyle(fontFamily: Typo.sans, fontSize: 11, height: 1.5, color: t.inkFaint),
        ),
        Gap.hMd,
        Stack(
          children: [
            preview,
            if (busy)
              Positioned.fill(
                child: DecoratedBox(
                  decoration: BoxDecoration(
                    color: Colors.black.withValues(alpha: 0.55),
                    borderRadius: Radii.controlRadius,
                  ),
                  child: Center(
                    child: SizedBox(
                      width: 22,
                      height: 22,
                      child: CircularProgressIndicator(strokeWidth: 2, color: t.accent),
                    ),
                  ),
                ),
              ),
          ],
        ),
        Gap.hMd,
        Wrap(
          spacing: Gap.sm,
          runSpacing: Gap.sm,
          children: [
            AccentButton(
              label: 'Upload',
              icon: Icons.upload,
              variant: AccentButtonVariant.ghost,
              onPressed: disabled ? null : onUpload,
            ),
            AccentButton(
              label: 'From the film',
              icon: Icons.auto_fix_high,
              variant: AccentButtonVariant.ghost,
              onPressed: disabled ? null : onFromFilm,
            ),
            // TMDB needs an id on the film to fetch anything; without one this
            // would be a button that can only fail, so it is disabled with the
            // reason in its tooltip.
            Tooltip(
              message: tmdbAvailable ? 'Download this image from TMDB' : 'This film has no TMDB id',
              child: AccentButton(
                label: 'From TMDB',
                icon: Icons.download,
                variant: AccentButtonVariant.ghost,
                onPressed: disabled || !tmdbAvailable ? null : onFromTmdb,
              ),
            ),
            if (url != null)
              AccentButton(
                label: 'Remove',
                icon: Icons.delete_outline,
                variant: AccentButtonVariant.danger,
                onPressed: disabled ? null : onRemove,
              ),
          ],
        ),
      ],
    );

    if (width == null) return body;
    return SizedBox(width: width, child: body);
  }
}

/// Opens the browser's own file chooser and reads the chosen file into memory.
///
/// Flutter Web has no file-input widget and this project has no `file_picker`
/// package, so the DOM element is driven directly: create it, click it, wait for
/// `change`, then read the `File` the browser hands back. Cancelling — or
/// choosing nothing — resolves to null rather than leaving the caller waiting on
/// a future that will never complete.
///
/// It lives in this file because artwork was the first thing that needed it; the
/// upload and carousel screens use the same function rather than each keeping a
/// slightly different copy of this DOM dance.
///
/// The bytes come back whole, which is the honest limitation of a browser
/// upload: a multi-gigabyte film is read into memory before the first chunk is
/// sent. Callers are expected to say so before starting.
Future<({String name, Uint8List bytes})?> pickFileBytes({String accept = 'image/*'}) async {
  final input = web.document.createElement('input') as web.HTMLInputElement
    ..type = 'file'
    ..accept = accept
    ..style.display = 'none';

  web.document.body?.appendChild(input);

  final completer = Completer<({String name, Uint8List bytes})?>();

  void finish(({String name, Uint8List bytes})? result) {
    if (completer.isCompleted) return;
    input.remove();
    completer.complete(result);
  }

  // Chrome fires `cancel` when the chooser is dismissed; without it the panel
  // would sit in a "picking" state forever.
  input.addEventListener('cancel', ((web.Event _) => finish(null)).toJS);

  input.onchange = ((web.Event _) {
    final file = input.files?.item(0);
    if (file == null) {
      finish(null);
      return;
    }
    file.arrayBuffer().toDart.then(
      (buffer) => finish((name: file.name, bytes: Uint8List.view(buffer.toDart))),
      onError: (Object _) => finish(null),
    );
  }).toJS;

  input.click();

  return completer.future;
}
