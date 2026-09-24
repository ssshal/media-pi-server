import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/site_provider.dart';
import '../../design/glass.dart';
import '../../design/tokens.dart';
import '../../design/ui.dart';
import 'artwork_panel.dart';

/// The film editor.
///
/// There is no single-film admin endpoint, so the film is found in the admin
/// list. That is not a shortcut: the list carries every editable field plus its
/// genres and credits, and the admin library is a few hundred rows at most — one
/// request that is already needed elsewhere beats a second endpoint that would
/// have to be kept in step with this screen.
class EditMovieScreen extends StatefulWidget {
  const EditMovieScreen({
    super.key,
    required this.movieId,
    required this.onNavigate,
  });

  /// The film to edit.
  final int movieId;

  /// Navigates to an app location.
  final void Function(String location) onNavigate;

  @override
  State<EditMovieScreen> createState() => _EditMovieScreenState();
}

class _EditMovieScreenState extends State<EditMovieScreen> {
  late final ApiClient _api = context.read<SiteProvider>().api;

  /// How long "Saved" stays on the button before it goes back to "Save changes".
  static const Duration _savedLinger = Duration(milliseconds: 2500);

  /// The film as the server last reported it, for the artwork preview and the
  /// read-only file facts. The draft below is what the form edits.
  Movie? _movie;

  bool _loading = true;
  String? _loadError;

  bool _saving = false;
  bool _saved = false;
  String? _saveError;
  Timer? _savedTimer;

  // Every editable text field.
  final TextEditingController _title = TextEditingController();
  final TextEditingController _originalTitle = TextEditingController();
  final TextEditingController _year = TextEditingController();
  final TextEditingController _releaseDate = TextEditingController();
  final TextEditingController _runtimeSec = TextEditingController();
  final TextEditingController _tagline = TextEditingController();
  final TextEditingController _overview = TextEditingController();
  final TextEditingController _director = TextEditingController();
  final TextEditingController _rating = TextEditingController();
  final TextEditingController _country = TextEditingController();
  final TextEditingController _language = TextEditingController();
  final TextEditingController _contentRating = TextEditingController();
  final TextEditingController _trailerUrl = TextEditingController();
  final TextEditingController _newGenre = TextEditingController();

  /// Selected, not typed: the two values the server accepts.
  String _status = 'published';
  bool _isFeatured = false;

  List<String> _genres = const [];

  /// Billing order is the list order, so reordering the rows is reordering the
  /// credits — there is no separate order field to keep in step.
  List<_CreditDraft> _credits = const [];

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  @override
  void dispose() {
    _savedTimer?.cancel();
    for (final controller in [
      _title,
      _originalTitle,
      _year,
      _releaseDate,
      _runtimeSec,
      _tagline,
      _overview,
      _director,
      _rating,
      _country,
      _language,
      _contentRating,
      _trailerUrl,
      _newGenre,
    ]) {
      controller.dispose();
    }
    for (final credit in _credits) {
      credit.dispose();
    }
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _loadError = null;
    });

    try {
      final movies = await _api.adminMovies();
      Movie? found;
      for (final movie in movies) {
        if (movie.id == widget.movieId) {
          found = movie;
          break;
        }
      }

      if (!mounted) return;
      if (found == null) {
        setState(() {
          _loading = false;
          _loadError = 'That film is not in the library. It may have been deleted.';
        });
        return;
      }

      _fill(found);
      setState(() {
        _movie = found;
        _loading = false;
      });
    } on ApiError catch (err) {
      if (!mounted) return;
      if (err.isUnauthorized) {
        widget.onNavigate('/admin');
        return;
      }
      setState(() {
        _loading = false;
        _loadError = err.message;
      });
    } catch (_) {
      if (mounted) {
        setState(() {
          _loading = false;
          _loadError = 'Could not load that film.';
        });
      }
    }
  }

  /// Copies a film into the form.
  void _fill(Movie movie) {
    _title.text = movie.title;
    _originalTitle.text = movie.originalTitle;
    _year.text = movie.year == null ? '' : '${movie.year}';
    _releaseDate.text = movie.releaseDate ?? '';
    _runtimeSec.text = movie.runtimeSec == 0 ? '' : '${movie.runtimeSec}';
    _tagline.text = movie.tagline;
    _overview.text = movie.overview;
    _director.text = movie.director ?? '';
    _rating.text = movie.rating == 0 ? '' : _trimNumber(movie.rating);
    _country.text = movie.country;
    _language.text = movie.language;
    _contentRating.text = movie.contentRating ?? '';
    _trailerUrl.text = movie.trailerUrl ?? '';
    _status = movie.isPublished ? 'published' : 'draft';
    _isFeatured = movie.isFeatured == 1;
    _genres = List<String>.from(movie.genres);

    for (final credit in _credits) {
      credit.dispose();
    }
    _credits = [
      for (final credit in movie.credits) _CreditDraft.from(credit),
    ];
  }

  /// `7.0` reads as `7`, but `7.4` keeps its decimal.
  static String _trimNumber(double value) {
    if (value == value.roundToDouble()) return '${value.toInt()}';
    return value.toString();
  }

  /// Re-reads the film after an artwork change.
  ///
  /// Deliberately not a full reload: the form may hold unsaved edits, and
  /// swapping a poster must never silently discard a half-typed synopsis.
  Future<void> _refreshArtwork() async {
    try {
      final movies = await _api.adminMovies();
      for (final movie in movies) {
        if (movie.id == widget.movieId) {
          if (mounted) setState(() => _movie = movie);
          return;
        }
      }
    } catch (_) {
      // The artwork panel already surfaced its own failure; nothing to add.
    }
  }

  void _addGenre() {
    final value = _newGenre.text.trim();
    _newGenre.clear();
    if (value.isEmpty || _genres.contains(value)) return;
    setState(() => _genres = [..._genres, value]);
  }

  void _addCredit() {
    setState(() => _credits = [..._credits, _CreditDraft.empty()]);
  }

  void _removeCredit(int index) {
    final next = [..._credits];
    next.removeAt(index).dispose();
    setState(() => _credits = next);
  }

  /// Moves a credit one place, which is one place in the billing order.
  void _moveCredit(int index, int direction) {
    final target = index + direction;
    if (target < 0 || target >= _credits.length) return;

    final next = [..._credits];
    final moved = next.removeAt(index);
    next.insert(target, moved);
    setState(() => _credits = next);
  }

  /// Builds and sends the patch.
  ///
  /// Empty strings become nulls for the nullable columns, because the server
  /// distinguishes "no release date" from "the empty release date" and a
  /// cleared field means the former.
  Future<void> _save() async {
    final movie = _movie;
    if (movie == null || _saving) return;

    if (_title.text.trim().isEmpty) {
      setState(() => _saveError = 'A film needs a title.');
      return;
    }

    _savedTimer?.cancel();
    setState(() {
      _saving = true;
      _saved = false;
      _saveError = null;
    });

    final patch = <String, dynamic>{
      'title': _title.text.trim(),
      'original_title': _originalTitle.text.trim(),
      'year': int.tryParse(_year.text.trim()),
      'release_date': _nullIfEmpty(_releaseDate.text),
      'runtime_sec': int.tryParse(_runtimeSec.text.trim()) ?? 0,
      'overview': _overview.text,
      'tagline': _tagline.text.trim(),
      'director': _nullIfEmpty(_director.text),
      'country': _country.text.trim(),
      'language': _language.text.trim(),
      'content_rating': _nullIfEmpty(_contentRating.text),
      'rating': double.tryParse(_rating.text.trim().replaceAll(',', '.')) ?? 0,
      'trailer_url': _nullIfEmpty(_trailerUrl.text),
      'status': _status,
      'is_featured': _isFeatured ? 1 : 0,
      'genres': _genres,
      // The order in the list is the billing order, so `order` is just the
      // index — which cannot drift out of step with what the admin sees.
      'credits': [
        for (var i = 0; i < _credits.length; i++)
          {
            'name': _credits[i].name.text.trim(),
            'character': _nullIfEmpty(_credits[i].character.text),
            'role': _credits[i].role,
            'photo_path': _credits[i].photoPath,
            'order': i,
          },
      ],
    };

    try {
      final updated = await _api.adminUpdateMovie(widget.movieId, patch);
      if (!mounted) return;
      setState(() {
        _movie = updated;
        _saving = false;
        _saved = true;
      });
      _savedTimer = Timer(_savedLinger, () {
        if (mounted) setState(() => _saved = false);
      });
    } on ApiError catch (err) {
      if (!mounted) return;
      if (err.isUnauthorized) {
        widget.onNavigate('/admin');
        return;
      }
      setState(() {
        _saving = false;
        _saveError = err.message;
      });
    } catch (_) {
      if (mounted) {
        setState(() {
          _saving = false;
          _saveError = 'Saving failed. Nothing was changed on the server.';
        });
      }
    }
  }

  static String? _nullIfEmpty(String value) {
    final trimmed = value.trim();
    return trimmed.isEmpty ? null : trimmed;
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) {
      return const Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          Skeleton(height: 96),
          Gap.hLg,
          Skeleton(height: 240),
          Gap.hLg,
          Skeleton(height: 200),
        ],
      );
    }

    if (_loadError != null) {
      return ErrorState(
        message: _loadError!,
        onRetry: () => unawaited(_load()),
        hint: 'Film #${widget.movieId}',
      );
    }

    final movie = _movie;
    if (movie == null) {
      return ErrorState(
        message: 'That film could not be loaded.',
        onRetry: () => unawaited(_load()),
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        _EditorHeader(
          movie: movie,
          saving: _saving,
          saved: _saved,
          onBack: () => widget.onNavigate('/admin/library'),
          onViewPublic: () => widget.onNavigate('/movie/${movie.slug}'),
          onSave: () => unawaited(_save()),
        ),
        if (_saveError != null) ...[
          Gap.hMd,
          Glass(
            padding: const EdgeInsets.all(Gap.md),
            borderRadius: Radii.cardRadius,
            sheen: false,
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Icon(Icons.error_outline, size: 15, color: context.tokens.danger),
                Gap.wSm,
                Expanded(
                  child: Text(
                    _saveError!,
                    style: TextStyle(
                      fontFamily: Typo.sans,
                      fontSize: 12,
                      color: context.tokens.danger,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ],
        Gap.hLg,
        ArtworkPanel(
          movieId: widget.movieId,
          onChanged: () => unawaited(_refreshArtwork()),
        ),
        Gap.hLg,
        LayoutBuilder(
          builder: (context, constraints) {
            final identity = _IdentitySection(
              title: _title,
              originalTitle: _originalTitle,
              year: _year,
              releaseDate: _releaseDate,
              runtimeSec: _runtimeSec,
              tagline: _tagline,
              overview: _overview,
            );
            final metadata = _MetadataSection(
              director: _director,
              rating: _rating,
              country: _country,
              language: _language,
              contentRating: _contentRating,
              trailerUrl: _trailerUrl,
              status: _status,
              onStatusChanged: (value) => setState(() => _status = value),
              isFeatured: _isFeatured,
              onFeaturedChanged: (value) => setState(() => _isFeatured = value),
              tmdbId: movie.tmdbId,
            );

            if (constraints.maxWidth < 900) {
              return Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                mainAxisSize: MainAxisSize.min,
                children: [identity, Gap.hLg, metadata],
              );
            }

            return Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(child: identity),
                Gap.wLg,
                Expanded(child: metadata),
              ],
            );
          },
        ),
        Gap.hLg,
        _GenresSection(
          genres: _genres,
          newGenre: _newGenre,
          onAdd: _addGenre,
          onRemove: (genre) => setState(
            () => _genres = _genres.where((g) => g != genre).toList(),
          ),
        ),
        Gap.hLg,
        _CreditsSection(
          credits: _credits,
          onAdd: _addCredit,
          onRemove: _removeCredit,
          onMove: _moveCredit,
          onChanged: () => setState(() {}),
        ),
      ],
    );
  }
}

/// The sticky-feeling summary bar: what is being edited, and how to save it.
class _EditorHeader extends StatelessWidget {
  const _EditorHeader({
    required this.movie,
    required this.saving,
    required this.saved,
    required this.onBack,
    required this.onViewPublic,
    required this.onSave,
  });

  final Movie movie;
  final bool saving;
  final bool saved;
  final VoidCallback onBack;
  final VoidCallback onViewPublic;
  final VoidCallback onSave;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final poster = artworkUrl(movie, ArtworkKind.poster);

    final facts = StringBuffer()
      ..write(movie.filePath.isEmpty ? 'no file path' : movie.filePath)
      ..write(' · ${formatBytes(movie.fileBytes)}');
    if (movie.videoCodec.isNotEmpty) facts.write(' · ${movie.videoCodec.toUpperCase()}');
    if (movie.width > 0) facts.write(' · ${movie.width}×${movie.height}');

    return Glass(
      padding: const EdgeInsets.all(Gap.lg),
      borderRadius: Radii.cardRadius,
      sheen: false,
      child: Wrap(
        spacing: Gap.lg,
        runSpacing: Gap.md,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          IconButton(
            onPressed: onBack,
            tooltip: 'Back to the library',
            icon: Icon(Icons.arrow_back, size: 18, color: t.inkDim),
          ),
          ClipRRect(
            borderRadius: BorderRadius.circular(6),
            child: Container(
              width: 44,
              height: 64,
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
          ConstrainedBox(
            constraints: const BoxConstraints(minWidth: 220),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  movie.title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontFamily: Typo.display, fontSize: 20, color: t.ink),
                ),
                Gap.hXs,
                Text(
                  facts.toString(),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontFamily: Typo.mono, fontSize: 10, color: t.inkFaint),
                ),
              ],
            ),
          ),
          Wrap(
            spacing: Gap.sm,
            runSpacing: Gap.sm,
            children: [
              AccentButton(
                label: 'View public page',
                icon: Icons.open_in_new,
                variant: AccentButtonVariant.ghost,
                onPressed: onViewPublic,
              ),
              AccentButton(
                label: saved ? 'Saved' : 'Save changes',
                icon: saved ? Icons.check : Icons.save_outlined,
                loading: saving,
                onPressed: saving ? null : onSave,
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// A titled glass panel. Every editor section is the same shape.
class _Section extends StatelessWidget {
  const _Section({required this.title, required this.child});

  final String title;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Glass(
      padding: const EdgeInsets.all(Gap.xl),
      sheen: false,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          SectionHeading(title: title),
          Gap.hLg,
          child,
        ],
      ),
    );
  }
}

/// Title, year, synopsis and the rest of what a viewer reads first.
class _IdentitySection extends StatelessWidget {
  const _IdentitySection({
    required this.title,
    required this.originalTitle,
    required this.year,
    required this.releaseDate,
    required this.runtimeSec,
    required this.tagline,
    required this.overview,
  });

  final TextEditingController title;
  final TextEditingController originalTitle;
  final TextEditingController year;
  final TextEditingController releaseDate;
  final TextEditingController runtimeSec;
  final TextEditingController tagline;
  final TextEditingController overview;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final seconds = int.tryParse(runtimeSec.text.trim()) ?? 0;

    return _Section(
      title: 'Identity',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          GlassTextField(controller: title, label: 'Title'),
          Gap.hMd,
          GlassTextField(controller: originalTitle, label: 'Original title'),
          Gap.hMd,
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: GlassTextField(
                  controller: year,
                  label: 'Year',
                  keyboardType: TextInputType.number,
                ),
              ),
              Gap.wMd,
              Expanded(
                child: GlassTextField(
                  controller: runtimeSec,
                  label: 'Runtime (seconds)',
                  hint: seconds == 0 ? 'e.g. 8280' : formatRuntime(seconds),
                  keyboardType: TextInputType.number,
                ),
              ),
            ],
          ),
          Gap.hMd,
          GlassTextField(
            controller: releaseDate,
            label: 'Release date',
            hint: 'YYYY-MM-DD',
          ),
          Gap.hMd,
          GlassTextField(controller: tagline, label: 'Tagline'),
          Gap.hMd,
          GlassTextField(controller: overview, label: 'Synopsis', maxLines: 6),
          Gap.hSm,
          Text(
            'The synopsis is shown on the film page and in search results.',
            style: TextStyle(fontFamily: Typo.sans, fontSize: 11, color: t.inkFaint),
          ),
        ],
      ),
    );
  }
}

/// Everything factual about the print: who made it, how long, what it is rated.
class _MetadataSection extends StatelessWidget {
  const _MetadataSection({
    required this.director,
    required this.rating,
    required this.country,
    required this.language,
    required this.contentRating,
    required this.trailerUrl,
    required this.status,
    required this.onStatusChanged,
    required this.isFeatured,
    required this.onFeaturedChanged,
    required this.tmdbId,
  });

  final TextEditingController director;
  final TextEditingController rating;
  final TextEditingController country;
  final TextEditingController language;
  final TextEditingController contentRating;
  final TextEditingController trailerUrl;
  final String status;
  final ValueChanged<String> onStatusChanged;
  final bool isFeatured;
  final ValueChanged<bool> onFeaturedChanged;
  final int? tmdbId;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return _Section(
      title: 'Metadata',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(child: GlassTextField(controller: director, label: 'Director')),
              Gap.wMd,
              Expanded(
                child: GlassTextField(
                  controller: rating,
                  label: 'Rating',
                  hint: '0–10',
                  keyboardType: const TextInputType.numberWithOptions(decimal: true),
                ),
              ),
            ],
          ),
          Gap.hMd,
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(child: GlassTextField(controller: country, label: 'Country')),
              Gap.wMd,
              Expanded(child: GlassTextField(controller: language, label: 'Language')),
            ],
          ),
          Gap.hMd,
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(child: GlassTextField(controller: contentRating, label: 'Certification')),
              Gap.wMd,
              Expanded(
                child: GlassTextField(
                  controller: trailerUrl,
                  label: 'Trailer URL',
                  hint: 'https://…',
                ),
              ),
            ],
          ),
          Gap.hMd,
          Text(
            'VISIBILITY',
            style: TextStyle(
              fontFamily: Typo.mono,
              fontSize: 10,
              letterSpacing: 1.4,
              color: t.inkFaint,
            ),
          ),
          Gap.hSm,
          Wrap(
            spacing: Gap.sm,
            runSpacing: Gap.sm,
            children: [
              _ChoicePill(
                label: 'Published',
                hint: 'Visible to everyone on the network',
                selected: status == 'published',
                onTap: () => onStatusChanged('published'),
              ),
              _ChoicePill(
                label: 'Draft',
                hint: 'Hidden from the public site while you finish the metadata',
                selected: status == 'draft',
                onTap: () => onStatusChanged('draft'),
              ),
            ],
          ),
          Gap.hLg,
          _ChoicePill(
            label: isFeatured ? 'Featured on the home page' : 'Not featured',
            hint: 'The featured film is the one the home page hero promotes',
            selected: isFeatured,
            icon: Icons.star,
            onTap: () => onFeaturedChanged(!isFeatured),
          ),
          Gap.hLg,
          Text(
            tmdbId == null
                ? 'No TMDB id is stored for this film, so artwork cannot be fetched from TMDB.'
                : 'TMDB id #$tmdbId. The id is set at upload time and is not editable here — '
                    'changing it would point the film at the wrong metadata.',
            style: TextStyle(
              fontFamily: Typo.sans,
              fontSize: 11,
              height: 1.5,
              color: t.inkFaint,
            ),
          ),
        ],
      ),
    );
  }
}

/// A pill that behaves like a radio button, used instead of a dropdown where the
/// options are few and the consequence is worth spelling out.
class _ChoicePill extends StatelessWidget {
  const _ChoicePill({
    required this.label,
    required this.hint,
    required this.selected,
    required this.onTap,
    this.icon,
  });

  final String label;
  final String hint;
  final bool selected;
  final VoidCallback onTap;
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Tooltip(
      message: hint,
      child: Material(
        color: selected ? t.accent.withValues(alpha: 0.15) : t.glass,
        borderRadius: Radii.chipRadius,
        child: InkWell(
          onTap: onTap,
          borderRadius: Radii.chipRadius,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: Gap.lg, vertical: Gap.md),
            decoration: BoxDecoration(
              borderRadius: Radii.chipRadius,
              border: Border.all(color: selected ? t.accent.withValues(alpha: 0.5) : t.stroke),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (icon != null) ...[
                  Icon(icon, size: 14, color: selected ? t.accent : t.inkDim),
                  Gap.wSm,
                ],
                Text(
                  label,
                  style: TextStyle(
                    fontFamily: Typo.sans,
                    fontSize: 12,
                    color: selected ? t.accent : t.inkDim,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Genre chips.
class _GenresSection extends StatelessWidget {
  const _GenresSection({
    required this.genres,
    required this.newGenre,
    required this.onAdd,
    required this.onRemove,
  });

  final List<String> genres;
  final TextEditingController newGenre;
  final VoidCallback onAdd;
  final ValueChanged<String> onRemove;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return _Section(
      title: 'Genres (${genres.length})',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          if (genres.isEmpty)
            Text(
              'No genres yet. They drive the browse filters, so a film with none is hard to find.',
              style: TextStyle(fontFamily: Typo.sans, fontSize: 12, color: t.inkFaint),
            )
          else
            Wrap(
              spacing: Gap.sm,
              runSpacing: Gap.sm,
              children: [
                for (final genre in genres)
                  InputChip(
                    label: Text(genre),
                    onDeleted: () => onRemove(genre),
                    deleteIcon: const Icon(Icons.close, size: 14),
                    backgroundColor: t.accent.withValues(alpha: 0.15),
                    side: BorderSide(color: t.accent.withValues(alpha: 0.35)),
                    labelStyle: TextStyle(fontFamily: Typo.sans, fontSize: 12, color: t.accent),
                    deleteIconColor: t.accent,
                  ),
              ],
            ),
          Gap.hLg,
          Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Expanded(
                child: GlassTextField(
                  controller: newGenre,
                  label: 'Add a genre',
                  hint: 'Drama, Thriller, Animation…',
                  onSubmitted: (_) => onAdd(),
                ),
              ),
              Gap.wMd,
              AccentButton(
                label: 'Add',
                icon: Icons.add,
                variant: AccentButtonVariant.ghost,
                onPressed: onAdd,
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// Cast and crew, in billing order.
class _CreditsSection extends StatelessWidget {
  const _CreditsSection({
    required this.credits,
    required this.onAdd,
    required this.onRemove,
    required this.onMove,
    required this.onChanged,
  });

  final List<_CreditDraft> credits;
  final VoidCallback onAdd;
  final ValueChanged<int> onRemove;

  /// Direction is -1 for earlier, +1 for later.
  final void Function(int index, int direction) onMove;

  /// Called when a field inside a row changed, so the screen can rebuild.
  final VoidCallback onChanged;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return _Section(
      title: 'Cast & crew (${credits.length})',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            'The order here is the billing order shown on the film page.',
            style: TextStyle(fontFamily: Typo.sans, fontSize: 11, color: t.inkFaint),
          ),
          Gap.hLg,
          if (credits.isEmpty)
            Text(
              'Nobody is credited yet.',
              style: TextStyle(fontFamily: Typo.sans, fontSize: 12, color: t.inkFaint),
            )
          else
            for (var i = 0; i < credits.length; i++)
              Padding(
                padding: const EdgeInsets.only(bottom: Gap.md),
                child: _CreditRow(
                  index: i,
                  total: credits.length,
                  draft: credits[i],
                  onRemove: () => onRemove(i),
                  onMoveUp: i == 0 ? null : () => onMove(i, -1),
                  onMoveDown: i == credits.length - 1 ? null : () => onMove(i, 1),
                  onChanged: onChanged,
                ),
              ),
          Gap.hSm,
          Align(
            alignment: Alignment.centerLeft,
            child: AccentButton(
              label: 'Add cast member',
              icon: Icons.person_add_alt,
              variant: AccentButtonVariant.ghost,
              onPressed: onAdd,
            ),
          ),
        ],
      ),
    );
  }
}

/// One cast or crew row.
class _CreditRow extends StatelessWidget {
  const _CreditRow({
    required this.index,
    required this.total,
    required this.draft,
    required this.onRemove,
    required this.onMoveUp,
    required this.onMoveDown,
    required this.onChanged,
  });

  final int index;
  final int total;
  final _CreditDraft draft;
  final VoidCallback onRemove;

  /// Null on the first and last rows, where there is nowhere to move to.
  final VoidCallback? onMoveUp;
  final VoidCallback? onMoveDown;
  final VoidCallback onChanged;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Container(
      padding: const EdgeInsets.all(Gap.md),
      decoration: BoxDecoration(
        color: t.glass,
        borderRadius: Radii.cardRadius,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              ClipRRect(
                borderRadius: BorderRadius.circular(99),
                child: Container(
                  width: 34,
                  height: 34,
                  decoration: BoxDecoration(
                    color: t.void3,
                    border: Border.all(color: t.stroke),
                  ),
                  child: draft.photoPath == null
                      ? Icon(Icons.person_outline, size: 16, color: t.inkFaint)
                      : Image.network(
                          mediaUrl(draft.photoPath)!,
                          fit: BoxFit.cover,
                          errorBuilder: (context, error, stack) =>
                              Icon(Icons.person_outline, size: 16, color: t.inkFaint),
                        ),
                ),
              ),
              Gap.wSm,
              Text(
                '#${index + 1}',
                style: TextStyle(fontFamily: Typo.mono, fontSize: 11, color: t.inkFaint),
              ),
              const Spacer(),
              IconButton(
                onPressed: onMoveUp,
                tooltip: 'Move up in the billing order',
                iconSize: 16,
                visualDensity: VisualDensity.compact,
                icon: Icon(Icons.keyboard_arrow_up, size: 16, color: t.inkDim),
              ),
              IconButton(
                onPressed: onMoveDown,
                tooltip: 'Move down in the billing order',
                iconSize: 16,
                visualDensity: VisualDensity.compact,
                icon: Icon(Icons.keyboard_arrow_down, size: 16, color: t.inkDim),
              ),
              IconButton(
                onPressed: onRemove,
                tooltip: 'Remove this credit',
                iconSize: 16,
                visualDensity: VisualDensity.compact,
                icon: Icon(Icons.delete_outline, size: 16, color: t.danger),
              ),
            ],
          ),
          Gap.hMd,
          LayoutBuilder(
            builder: (context, constraints) {
              final narrow = constraints.maxWidth < 620;

              final name = GlassTextField(
                controller: draft.name,
                label: 'Name',
                onChanged: (_) => onChanged(),
              );
              final character = GlassTextField(
                controller: draft.character,
                label: 'Character',
                hint: draft.role == 'director' || draft.role == 'writer' ? 'optional' : null,
                onChanged: (_) => onChanged(),
              );
              final role = _RolePicker(
                value: draft.role,
                onChanged: (value) {
                  draft.role = value;
                  onChanged();
                },
              );

              if (narrow) {
                return Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    name,
                    Gap.hSm,
                    character,
                    Gap.hSm,
                    Align(alignment: Alignment.centerLeft, child: role),
                  ],
                );
              }

              return Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(flex: 3, child: name),
                  Gap.wSm,
                  Expanded(flex: 3, child: character),
                  Gap.wSm,
                  role,
                ],
              );
            },
          ),
        ],
      ),
    );
  }
}

/// The four roles the server stores, as a compact dropdown.
class _RolePicker extends StatelessWidget {
  const _RolePicker({required this.value, required this.onChanged});

  final String value;
  final ValueChanged<String> onChanged;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: Gap.md),
      decoration: BoxDecoration(
        borderRadius: Radii.controlRadius,
        border: Border.all(color: t.stroke),
        color: t.glass,
      ),
      child: DropdownButtonHideUnderline(
        child: DropdownButton<String>(
          value: value,
          onChanged: (next) {
            if (next != null) onChanged(next);
          },
          dropdownColor: t.void3,
          borderRadius: Radii.controlRadius,
          icon: Icon(Icons.expand_more, size: 16, color: t.inkDim),
          style: TextStyle(fontFamily: Typo.sans, fontSize: 12, color: t.ink),
          items: const [
            DropdownMenuItem(value: 'actor', child: Text('Actor')),
            DropdownMenuItem(value: 'actress', child: Text('Actress')),
            DropdownMenuItem(value: 'director', child: Text('Director')),
            DropdownMenuItem(value: 'writer', child: Text('Writer')),
          ],
        ),
      ),
    );
  }
}

/// The editable state of one credit, including its own text controllers.
///
/// Controllers live on the row rather than in a parallel map keyed by index,
/// because reordering a map-keyed form is exactly how a row's text ends up
/// attached to the wrong person.
class _CreditDraft {
  _CreditDraft({
    required this.name,
    required this.character,
    required this.role,
    required this.photoPath,
  });

  factory _CreditDraft.empty() => _CreditDraft(
        name: TextEditingController(),
        character: TextEditingController(),
        role: 'actor',
        photoPath: null,
      );

  factory _CreditDraft.from(Credit credit) => _CreditDraft(
        name: TextEditingController(text: credit.name),
        character: TextEditingController(text: credit.character ?? ''),
        // The picker only offers the four roles the server stores, and a
        // dropdown asserts when its value is not among its items. The server
        // coerces anything else to `actor` on write, so this can only differ for
        // a row that was never written through it — and landing on `actor` is
        // better than the editor failing to open.
        role: _roles.contains(credit.role) ? credit.role : 'actor',
        photoPath: credit.photoPath,
      );

  /// The four roles the API accepts, matching `replaceCredits` on the server.
  static const Set<String> _roles = {'actor', 'actress', 'director', 'writer'};

  final TextEditingController name;
  final TextEditingController character;

  /// `actor` | `actress` | `director` | `writer`.
  String role;

  /// Kept as-is: this editor does not manage people's photos, but it must not
  /// wipe one that ingest already downloaded.
  final String? photoPath;

  void dispose() {
    name.dispose();
    character.dispose();
  }
}
