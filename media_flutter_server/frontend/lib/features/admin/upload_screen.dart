import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/site_provider.dart';
import '../../core/upload.dart';
import '../../design/glass.dart';
import '../../design/tokens.dart';
import '../../design/ui.dart';
import 'artwork_panel.dart' show pickFileBytes;

/// Adding a film: from this machine, or from the server's inbox folder.
///
/// The file travels in resumable 8 MB chunks through [uploadMovie], so a Wi-Fi
/// drop mid-transfer continues where it stopped instead of starting again.
///
/// The one honest limitation is memory. The browser hands the file over as a
/// whole `Uint8List`, so before the first chunk is sent the entire film is in
/// the page's heap — fine for a 700 MB rip, uncomfortable for a 6 GB remux on a
/// laptop, and impossible on a phone. The screen says so before the upload
/// starts, and points at the inbox path, which never touches browser memory.
class UploadScreen extends StatefulWidget {
  const UploadScreen({super.key, required this.onNavigate});

  /// Navigates to an app location.
  final void Function(String location) onNavigate;

  @override
  State<UploadScreen> createState() => _UploadScreenState();
}

class _UploadScreenState extends State<UploadScreen> {
  /// Above this, reading the file into browser memory is worth warning about.
  static const int _largeFileBytes = 1024 * 1024 * 1024; // 1 GB

  late final ApiClient _api = context.read<SiteProvider>().api;

  bool _inboxTab = false;

  // ------------------------------------------------------------ the upload
  ({String name, Uint8List bytes})? _file;

  final TextEditingController _tmdbId = TextEditingController();
  final TextEditingController _title = TextEditingController();
  final TextEditingController _year = TextEditingController();
  final TextEditingController _overview = TextEditingController();

  TmdbPreview? _preview;
  bool _previewBusy = false;

  /// True once the preview has been carried into the metadata fields, so the
  /// admin can see that pressing "Use this" did something.
  bool _applied = false;

  UploadProgress? _progress;
  String _stage = '';
  String? _error;
  Movie? _done;
  bool _busy = false;
  UploadHandle? _handle;

  // ------------------------------------------------------------- the inbox
  ({String path, List<InboxFile> files})? _inbox;
  bool _inboxLoading = false;
  String? _inboxError;

  /// Per-file title and TMDB id overrides, keyed by file name.
  final Map<String, TextEditingController> _inboxTitles = {};
  final Map<String, TextEditingController> _inboxIds = {};

  /// The inbox file whose import is in flight.
  String? _importing;

  String? _inboxNote;
  bool _inboxNoteOk = true;

  @override
  void initState() {
    super.initState();
    unawaited(_loadInbox());
  }

  @override
  void dispose() {
    for (final controller in [_tmdbId, _title, _year, _overview]) {
      controller.dispose();
    }
    for (final controller in _inboxTitles.values) {
      controller.dispose();
    }
    for (final controller in _inboxIds.values) {
      controller.dispose();
    }
    // An upload already in flight is deliberately NOT cancelled here. The
    // chunks are already landing in a file on the server, and a screen that
    // cancels the transfer because the admin looked at another page would be
    // a worse bug than a transfer that finishes quietly. The operator has the
    // Cancel button for that decision.
    super.dispose();
  }

  Future<void> _pickFile() async {
    final picked = await pickFileBytes(accept: 'video/*,.mkv,.mp4,.m4v,.mov,.webm,.avi');
    if (picked == null || !mounted) return;

    setState(() {
      _file = picked;
      _done = null;
      _error = null;
      _progress = null;
    });
  }

  /// Looks the film up on TMDB so the upload arrives titled and illustrated.
  Future<void> _fetchPreview() async {
    final id = int.tryParse(_tmdbId.text.trim());
    if (id == null) {
      setState(() => _error = 'A TMDB id is a number — find it in a film URL, e.g. /movie/27205.');
      return;
    }

    setState(() {
      _previewBusy = true;
      _error = null;
    });

    try {
      final preview = await _api.adminTmdb(id);
      if (!mounted) return;
      setState(() {
        _preview = preview;
        _applied = false;
      });
    } on ApiError catch (err) {
      if (!mounted) return;
      if (err.isUnauthorized) {
        widget.onNavigate('/admin');
        return;
      }
      setState(() {
        _preview = null;
        _error = err.message;
      });
    } catch (_) {
      if (mounted) {
        setState(() {
          _preview = null;
          _error = 'Could not reach TMDB.';
        });
      }
    } finally {
      if (mounted) setState(() => _previewBusy = false);
    }
  }

  /// Carries the preview into what will actually be sent.
  void _applyPreview() {
    final preview = _preview;
    if (preview == null) return;

    _title.text = preview.title;
    _overview.text = preview.overview;
    if (preview.year != null) _year.text = '${preview.year}';

    setState(() => _applied = true);
  }

  /// Starts the transfer.
  Future<void> _start() async {
    final file = _file;
    if (file == null || _busy) return;

    setState(() {
      _busy = true;
      _error = null;
      _done = null;
      _stage = 'Preparing…';
      _progress = UploadProgress(
        uploadedBytes: 0,
        totalBytes: file.bytes.length,
        percent: 0,
        bytesPerSecond: 0,
        etaSeconds: 0,
      );
    });

    final meta = <String, String>{
      if (_tmdbId.text.trim().isNotEmpty) 'tmdbId': _tmdbId.text.trim(),
      if (_title.text.trim().isNotEmpty) 'title': _title.text.trim(),
      if (_year.text.trim().isNotEmpty) 'year': _year.text.trim(),
      if (_overview.text.trim().isNotEmpty) 'overview': _overview.text,
    };

    final handle = uploadMovie(
      api: _api,
      source: UploadSource.fromBytes(file.bytes, name: file.name),
      meta: meta,
      onProgress: (progress) {
        if (mounted) setState(() => _progress = progress);
      },
      onStage: (stage) {
        if (mounted) setState(() => _stage = stage);
      },
    );
    _handle = handle;

    try {
      final movie = await handle.done;
      if (!mounted) return;
      setState(() {
        _done = movie;
        _file = null;
        _progress = null;
        _stage = '';
      });
    } on UploadCancelled {
      if (mounted) {
        setState(() {
          _error = 'Upload cancelled. The partial file was discarded on the server.';
          _progress = null;
          _stage = '';
        });
      }
    } on ApiError catch (err) {
      if (!mounted) return;
      if (err.isUnauthorized) {
        widget.onNavigate('/admin');
        return;
      }
      setState(() {
        _error = err.message;
        _progress = null;
        _stage = '';
      });
    } catch (err) {
      if (mounted) {
        setState(() {
          _error = 'The upload failed: $err';
          _progress = null;
          _stage = '';
        });
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
        _handle = null;
      }
    }
  }

  /// Asks the server to discard the partial file as well as stopping locally.
  void _cancel() {
    _handle?.cancel();
    setState(() => _stage = 'Cancelling…');
  }

  /// Clears the form for the next film.
  void _reset() {
    setState(() {
      _file = null;
      _done = null;
      _error = null;
      _preview = null;
      _applied = false;
      _progress = null;
      _stage = '';
      _tmdbId.clear();
      _title.clear();
      _year.clear();
      _overview.clear();
    });
  }

  Future<void> _loadInbox() async {
    setState(() {
      _inboxLoading = true;
      _inboxError = null;
    });

    try {
      final inbox = await _api.adminInbox();
      if (!mounted) return;
      setState(() {
        _inbox = inbox;
        _inboxNote = null;
      });
      _syncInboxControllers(inbox.files);
    } on ApiError catch (err) {
      if (!mounted) return;
      if (err.isUnauthorized) {
        widget.onNavigate('/admin');
        return;
      }
      setState(() => _inboxError = err.message);
    } catch (_) {
      if (mounted) setState(() => _inboxError = 'Could not read the inbox folder.');
    } finally {
      if (mounted) setState(() => _inboxLoading = false);
    }
  }

  /// Creates the per-file fields once, and keeps a name that reappeared after a
  /// refresh from losing what was typed into it.
  void _syncInboxControllers(List<InboxFile> files) {
    for (final file in files) {
      _inboxIds.putIfAbsent(file.name, TextEditingController.new);
      _inboxTitles.putIfAbsent(
        file.name,
        () => TextEditingController(text: file.suggestedTitle),
      );
    }
  }

  /// Moves a file out of the inbox and into the library.
  Future<void> _import(InboxFile file) async {
    setState(() {
      _importing = file.name;
      _inboxNote = null;
    });

    final title = _inboxTitles[file.name]?.text.trim();
    final tmdbId = _inboxIds[file.name]?.text.trim();

    try {
      final movie = await _api.adminImportFromInbox(
        file.name,
        tmdbId: tmdbId,
        title: title,
      );
      if (!mounted) return;
      setState(() {
        _inboxNote = 'Imported “${movie.title}”.';
        _inboxNoteOk = true;
      });
      await _loadInbox();
    } on ApiError catch (err) {
      if (!mounted) return;
      if (err.isUnauthorized) {
        widget.onNavigate('/admin');
        return;
      }
      setState(() {
        _inboxNote = err.message;
        _inboxNoteOk = false;
      });
    } catch (_) {
      if (mounted) {
        setState(() {
          _inboxNote = 'Importing ${file.name} failed.';
          _inboxNoteOk = false;
        });
      }
    } finally {
      if (mounted) setState(() => _importing = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      children: [
        Wrap(
          spacing: Gap.sm,
          runSpacing: Gap.sm,
          children: [
            _TabPill(
              label: 'Upload a file',
              selected: !_inboxTab,
              onTap: () => setState(() => _inboxTab = false),
            ),
            _TabPill(
              label: 'Inbox',
              selected: _inboxTab,
              onTap: () => setState(() => _inboxTab = true),
            ),
          ],
        ),
        Gap.hLg,
        if (_inboxTab) _inboxView(_inbox) else _uploadView(),
      ],
    );
  }

  // ------------------------------------------------------------- the upload

  Widget _uploadView() {
    return LayoutBuilder(
      builder: (context, constraints) {
        final filePanel = _filePanel();
        final previewPanel = _previewPanel();

        if (constraints.maxWidth < 900) {
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            mainAxisSize: MainAxisSize.min,
            children: [filePanel, Gap.hLg, previewPanel],
          );
        }

        return Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(flex: 6, child: filePanel),
            Gap.wLg,
            Expanded(flex: 5, child: previewPanel),
          ],
        );
      },
    );
  }

  Widget _filePanel() {
    final t = context.tokens;
    final file = _file;
    final tooBig = file != null && file.bytes.length > _largeFileBytes;

    return Glass(
      padding: const EdgeInsets.all(Gap.xl),
      sheen: false,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          const SectionHeading(
            title: 'The film file',
            subtitle: 'Sent in 8 MB chunks, so a dropped connection resumes where it left off.',
          ),
          Gap.hLg,
          InkWell(
            onTap: _busy ? null : () => unawaited(_pickFile()),
            borderRadius: Radii.cardRadius,
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: Gap.xl, vertical: Gap.xxl),
              decoration: BoxDecoration(
                borderRadius: Radii.cardRadius,
                border: Border.all(
                  color: file == null ? t.stroke : t.accent.withValues(alpha: 0.5),
                ),
                color: file == null ? null : t.accent.withValues(alpha: 0.06),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(
                    file == null ? Icons.cloud_upload_outlined : Icons.movie_outlined,
                    size: 32,
                    color: file == null ? t.inkFaint : t.accent,
                  ),
                  Gap.hMd,
                  Text(
                    file == null ? 'Choose a film file' : file.name,
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      fontFamily: Typo.display,
                      fontSize: 17,
                      color: file == null ? t.inkDim : t.ink,
                    ),
                  ),
                  Gap.hXs,
                  Text(
                    // The size is stated before anything starts, because it is
                    // the number that decides whether this is a good idea.
                    file == null
                        ? 'MP4 · MKV · MOV · WEBM · AVI'
                        : formatBytes(file.bytes.length),
                    style: TextStyle(fontFamily: Typo.mono, fontSize: 11, color: t.inkFaint),
                  ),
                ],
              ),
            ),
          ),
          if (tooBig) ...[
            Gap.hMd,
            _WarnBox(
              icon: Icons.memory,
              title: 'This file must be read into browser memory first',
              message: 'At ${formatBytes(file.bytes.length)} it is a lot to hold in a page. '
                  'The upload works, but a low-memory machine can stall while the file is '
                  'loaded — and the tab has to stay open for the whole transfer. For files '
                  'this size, copying it into the server\'s inbox folder and importing from '
                  'there is faster and safer.',
              action: TextButton(
                onPressed: () => setState(() => _inboxTab = true),
                child: const Text('Use the inbox instead'),
              ),
            ),
          ],
          Gap.hXl,
          GlassTextField(
            controller: _tmdbId,
            label: 'TMDB movie id',
            hint: 'e.g. 27205',
            keyboardType: TextInputType.number,
            enabled: !_busy,
            onSubmitted: (_) => unawaited(_fetchPreview()),
          ),
          Gap.hSm,
          Row(
            children: [
              AccentButton(
                label: 'Fetch from TMDB',
                icon: Icons.auto_awesome,
                variant: AccentButtonVariant.ghost,
                loading: _previewBusy,
                onPressed: _busy || _previewBusy ? null : () => unawaited(_fetchPreview()),
              ),
            ],
          ),
          Gap.hSm,
          Text(
            'Find the id in a film URL — themoviedb.org/movie/27205. Without one, the title '
            'is guessed from the filename and every field can be edited afterwards.',
            style: TextStyle(
              fontFamily: Typo.sans,
              fontSize: 11,
              height: 1.5,
              color: t.inkFaint,
            ),
          ),
          Gap.hXl,
          Text(
            'OVERRIDES',
            style: TextStyle(
              fontFamily: Typo.mono,
              fontSize: 10,
              letterSpacing: 1.4,
              color: t.inkFaint,
            ),
          ),
          Gap.hSm,
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                flex: 3,
                child: GlassTextField(
                  controller: _title,
                  label: 'Title',
                  hint: 'from the filename',
                  enabled: !_busy,
                ),
              ),
              Gap.wMd,
              Expanded(
                child: GlassTextField(
                  controller: _year,
                  label: 'Year',
                  keyboardType: TextInputType.number,
                  enabled: !_busy,
                ),
              ),
            ],
          ),
          Gap.hMd,
          GlassTextField(
            controller: _overview,
            label: 'Synopsis',
            hint: 'optional',
            maxLines: 3,
            enabled: !_busy,
          ),
          Gap.hXl,
          if (_progress != null) ...[
            _UploadProgressView(
              progress: _progress!,
              stage: _stage,
              onCancel: _cancel,
            ),
            Gap.hLg,
          ],
          if (_error != null) ...[
            _ErrorBox(message: _error!),
            Gap.hLg,
          ],
          if (_done != null) ...[
            _DoneBox(
              movie: _done!,
              onEdit: () => widget.onNavigate('/admin/movie/${_done!.id}'),
              onViewPublic: () => widget.onNavigate('/movie/${_done!.slug}'),
              onAddAnother: _reset,
            ),
            Gap.hLg,
          ],
          AccentButton(
            label: _busy ? 'Uploading…' : 'Upload film',
            icon: Icons.cloud_upload_outlined,
            loading: _busy,
            expanded: true,
            onPressed: _file == null || _busy ? null : () => unawaited(_start()),
          ),
        ],
      ),
    );
  }

  Widget _previewPanel() {
    final t = context.tokens;
    final preview = _preview;

    return Glass(
      padding: const EdgeInsets.all(Gap.xl),
      sheen: false,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          const SectionHeading(
            title: 'Preview',
            subtitle: 'What this upload will add to the library.',
          ),
          Gap.hLg,
          if (preview == null)
            Container(
              padding: const EdgeInsets.symmetric(horizontal: Gap.xl, vertical: Gap.xxl),
              decoration: BoxDecoration(
                borderRadius: Radii.cardRadius,
                border: Border.all(color: t.stroke),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(Icons.auto_awesome, size: 26, color: t.inkFaint),
                  Gap.hMd,
                  Text(
                    'Enter a TMDB id and fetch it to see the poster, synopsis and cast before '
                    'you commit to a multi-gigabyte upload.',
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      fontFamily: Typo.sans,
                      fontSize: 12,
                      height: 1.6,
                      color: t.inkFaint,
                    ),
                  ),
                ],
              ),
            )
          else ...[
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (preview.posterUrl != null)
                  ClipRRect(
                    borderRadius: Radii.controlRadius,
                    child: SizedBox(
                      width: 106,
                      height: 159,
                      child: Image.network(
                        preview.posterUrl!,
                        fit: BoxFit.cover,
                        errorBuilder: (context, error, stack) => Container(
                          color: t.void3,
                          child: Icon(
                            Icons.image_not_supported_outlined,
                            size: 18,
                            color: t.inkFaint,
                          ),
                        ),
                      ),
                    ),
                  ),
                Gap.wLg,
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(
                        preview.title,
                        style: TextStyle(fontFamily: Typo.display, fontSize: 19, color: t.ink),
                      ),
                      Gap.hXs,
                      Text(
                        [
                          if (preview.year != null) '${preview.year}',
                          if (preview.contentRating != null) preview.contentRating!,
                          if (preview.rating > 0) '★ ${preview.rating.toStringAsFixed(1)}',
                          if (preview.runtimeSec > 0) formatRuntime(preview.runtimeSec),
                        ].join(' · '),
                        style: TextStyle(fontFamily: Typo.mono, fontSize: 11, color: t.inkFaint),
                      ),
                      if (preview.director != null) ...[
                        Gap.hSm,
                        Text(
                          'Directed by ${preview.director}',
                          style: TextStyle(fontFamily: Typo.sans, fontSize: 12, color: t.inkDim),
                        ),
                      ],
                      if (preview.tagline.isNotEmpty) ...[
                        Gap.hSm,
                        Text(
                          '“${preview.tagline}”',
                          style: TextStyle(
                            fontFamily: Typo.display,
                            fontSize: 12,
                            color: t.inkFaint,
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ),
            if (preview.genres.isNotEmpty) ...[
              Gap.hLg,
              Wrap(
                spacing: Gap.sm,
                runSpacing: Gap.sm,
                children: [
                  for (final genre in preview.genres)
                    MetaChip(label: genre, tone: ChipTone.neutral),
                ],
              ),
            ],
            if (preview.overview.isNotEmpty) ...[
              Gap.hLg,
              Text(
                preview.overview,
                maxLines: 6,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontFamily: Typo.sans,
                  fontSize: 12,
                  height: 1.6,
                  color: t.inkDim,
                ),
              ),
            ],
            Gap.hLg,
            Text(
              '${preview.castCount} cast members will be fetched, with photos.',
              style: TextStyle(fontFamily: Typo.mono, fontSize: 11, color: t.accent),
            ),
            Gap.hLg,
            AccentButton(
              label: _applied ? 'Applied to the upload' : 'Use this metadata',
              icon: _applied ? Icons.check : Icons.download_done,
              variant: _applied ? AccentButtonVariant.ghost : AccentButtonVariant.filled,
              onPressed: _applied ? null : _applyPreview,
            ),
          ],
        ],
      ),
    );
  }

  // -------------------------------------------------------------- the inbox

  Widget _inboxView(({String path, List<InboxFile> files})? inbox) {
    final t = context.tokens;

    return Glass(
      padding: const EdgeInsets.all(Gap.xl),
      sheen: false,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          SectionHeading(
            title: 'Inbox',
            subtitle: 'Files copied into the server\'s inbox folder load in bulk — far faster '
                'than pushing gigabytes through a browser, and with no memory ceiling.',
            trailing: IconButton(
              onPressed: _inboxLoading ? null : () => unawaited(_loadInbox()),
              tooltip: 'Rescan the folder',
              icon: Icon(Icons.refresh, size: 18, color: t.inkDim),
            ),
          ),
          if (inbox != null && inbox.path.isNotEmpty) ...[
            Gap.hSm,
            Text(
              inbox.path,
              style: TextStyle(fontFamily: Typo.mono, fontSize: 11, color: t.accent),
            ),
          ],
          if (_inboxNote != null) ...[
            Gap.hMd,
            Text(
              _inboxNote!,
              style: TextStyle(
                fontFamily: Typo.mono,
                fontSize: 11,
                color: _inboxNoteOk ? t.accent : t.danger,
              ),
            ),
          ],
          Gap.hLg,
          if (_inboxError != null)
            ErrorState(message: _inboxError!, onRetry: () => unawaited(_loadInbox()))
          else if (_inboxLoading && inbox == null)
            const Skeleton(height: 120)
          else if (inbox == null || inbox.files.isEmpty)
            EmptyState(
              icon: Icons.inbox_outlined,
              title: 'The inbox is empty',
              message: 'Copy a film into the folder above, then rescan. Each file is imported, '
                  'probed and enriched exactly as an upload is.',
              action: AccentButton(
                label: 'Rescan',
                icon: Icons.refresh,
                variant: AccentButtonVariant.ghost,
                onPressed: () => unawaited(_loadInbox()),
              ),
            )
          else
            for (final file in inbox.files)
              Padding(
                padding: const EdgeInsets.only(bottom: Gap.md),
                child: _InboxRow(
                  file: file,
                  titleController: _inboxTitles[file.name],
                  tmdbController: _inboxIds[file.name],
                  busy: _importing == file.name,
                  disabled: _importing != null,
                  onImport: () => unawaited(_import(file)),
                ),
              ),
        ],
      ),
    );
  }
}

/// One file waiting in the inbox folder.
class _InboxRow extends StatelessWidget {
  const _InboxRow({
    required this.file,
    required this.titleController,
    required this.tmdbController,
    required this.busy,
    required this.disabled,
    required this.onImport,
  });

  final InboxFile file;
  final TextEditingController? titleController;
  final TextEditingController? tmdbController;
  final bool busy;
  final bool disabled;
  final VoidCallback onImport;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Container(
      padding: const EdgeInsets.all(Gap.lg),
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
              Icon(Icons.movie_outlined, size: 16, color: t.accent),
              Gap.wSm,
              Expanded(
                child: Text(
                  file.name,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontFamily: Typo.mono, fontSize: 11, color: t.inkDim),
                ),
              ),
              Text(
                formatBytes(file.bytes),
                style: TextStyle(fontFamily: Typo.mono, fontSize: 11, color: t.inkFaint),
              ),
            ],
          ),
          Gap.hMd,
          LayoutBuilder(
            builder: (context, constraints) {
              final narrow = constraints.maxWidth < 620;

              final title = GlassTextField(
                controller: titleController,
                label: 'Title',
                hint: file.suggestedTitle,
                enabled: !disabled,
              );
              final tmdb = GlassTextField(
                controller: tmdbController,
                label: 'TMDB id',
                hint: 'optional',
                keyboardType: TextInputType.number,
                enabled: !disabled,
              );
              final button = AccentButton(
                label: 'Import',
                icon: Icons.download,
                loading: busy,
                onPressed: disabled ? null : onImport,
              );

              if (narrow) {
                return Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    title,
                    Gap.hSm,
                    tmdb,
                    Gap.hMd,
                    Align(alignment: Alignment.centerLeft, child: button),
                  ],
                );
              }

              return Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Expanded(flex: 3, child: title),
                  Gap.wMd,
                  Expanded(flex: 2, child: tmdb),
                  Gap.wMd,
                  button,
                ],
              );
            },
          ),
        ],
      ),
    );
  }
}

/// Upload progress: percentage, transferred bytes, speed, ETA and stage.
class _UploadProgressView extends StatelessWidget {
  const _UploadProgressView({
    required this.progress,
    required this.stage,
    required this.onCancel,
  });

  final UploadProgress progress;
  final String stage;
  final VoidCallback onCancel;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                stage.isEmpty ? 'Uploading…' : stage,
                style: TextStyle(fontFamily: Typo.mono, fontSize: 11, color: t.inkDim),
              ),
            ),
            Text(
              '${progress.percent.toStringAsFixed(1)}%',
              style: TextStyle(fontFamily: Typo.mono, fontSize: 12, color: t.accent),
            ),
          ],
        ),
        Gap.hSm,
        ProgressBar(value: progress.percent / 100, height: 8, showShimmer: true),
        Gap.hSm,
        Wrap(
          spacing: Gap.lg,
          runSpacing: Gap.xs,
          children: [
            Text(
              '${formatBytes(progress.uploadedBytes)} of ${formatBytes(progress.totalBytes)}',
              style: TextStyle(fontFamily: Typo.mono, fontSize: 10, color: t.inkFaint),
            ),
            Text(
              progress.bytesPerSecond > 0 ? progress.speedLabel : 'measuring speed…',
              style: TextStyle(fontFamily: Typo.mono, fontSize: 10, color: t.inkFaint),
            ),
            Text(
              progress.bytesPerSecond > 0 ? '${progress.etaLabel} left' : '',
              style: TextStyle(fontFamily: Typo.mono, fontSize: 10, color: t.inkFaint),
            ),
          ],
        ),
        Gap.hMd,
        Align(
          alignment: Alignment.centerLeft,
          child: TextButton(
            onPressed: onCancel,
            child: Text(
              'Cancel the upload',
              style: TextStyle(fontSize: 12, color: t.danger),
            ),
          ),
        ),
      ],
    );
  }
}

/// The success panel, which has to lead somewhere: the film is in the library,
/// and the next thing an admin usually wants is to fix its metadata.
class _DoneBox extends StatelessWidget {
  const _DoneBox({
    required this.movie,
    required this.onEdit,
    required this.onViewPublic,
    required this.onAddAnother,
  });

  final Movie movie;
  final VoidCallback onEdit;
  final VoidCallback onViewPublic;
  final VoidCallback onAddAnother;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Container(
      padding: const EdgeInsets.all(Gap.lg),
      decoration: BoxDecoration(
        color: t.success.withValues(alpha: 0.10),
        borderRadius: Radii.cardRadius,
        border: Border.all(color: t.success.withValues(alpha: 0.3)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              Icon(Icons.check_circle_outline, size: 16, color: t.success),
              Gap.wSm,
              Text(
                'Added to the library',
                style: TextStyle(
                  fontFamily: Typo.sans,
                  fontSize: 13,
                  fontWeight: FontWeight.w600,
                  color: t.success,
                ),
              ),
            ],
          ),
          Gap.hSm,
          Text(
            '“${movie.title}” is live on the public site'
            '${movie.needsConverting ? ' — but its format needs a conversion before browsers can play it.' : '.'}',
            style: TextStyle(fontFamily: Typo.sans, fontSize: 12, color: t.inkDim),
          ),
          if (movie.needsConverting) ...[
            Gap.hXs,
            Text(
              'Open the library to queue the conversion.',
              style: TextStyle(fontFamily: Typo.sans, fontSize: 12, color: t.warn),
            ),
          ],
          Gap.hMd,
          Wrap(
            spacing: Gap.sm,
            runSpacing: Gap.sm,
            children: [
              AccentButton(
                label: 'Edit details',
                icon: Icons.edit_outlined,
                onPressed: onEdit,
              ),
              AccentButton(
                label: 'View on the site',
                icon: Icons.open_in_new,
                variant: AccentButtonVariant.ghost,
                onPressed: onViewPublic,
              ),
              AccentButton(
                label: 'Add another',
                variant: AccentButtonVariant.ghost,
                onPressed: onAddAnother,
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// A warning with a heading, for the things an operator must read before
/// pressing a button rather than after.
class _WarnBox extends StatelessWidget {
  const _WarnBox({
    required this.icon,
    required this.title,
    required this.message,
    this.action,
  });

  final IconData icon;
  final String title;
  final String message;
  final Widget? action;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Container(
      padding: const EdgeInsets.all(Gap.lg),
      decoration: BoxDecoration(
        color: t.warn.withValues(alpha: 0.10),
        borderRadius: Radii.cardRadius,
        border: Border.all(color: t.warn.withValues(alpha: 0.28)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Padding(
                padding: const EdgeInsets.only(top: 1),
                child: Icon(icon, size: 16, color: t.warn),
              ),
              Gap.wSm,
              Expanded(
                child: Text(
                  title,
                  style: TextStyle(
                    fontFamily: Typo.sans,
                    fontSize: 12,
                    fontWeight: FontWeight.w600,
                    color: t.warn,
                  ),
                ),
              ),
            ],
          ),
          Gap.hSm,
          Text(
            message,
            style: TextStyle(
              fontFamily: Typo.sans,
              fontSize: 12,
              height: 1.55,
              color: t.inkDim,
            ),
          ),
          if (action != null) ...[
            Gap.hSm,
            Align(alignment: Alignment.centerLeft, child: action!),
          ],
        ],
      ),
    );
  }
}

/// A failure, in the server's own words when it has any.
class _ErrorBox extends StatelessWidget {
  const _ErrorBox({required this.message});

  final String message;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Container(
      padding: const EdgeInsets.all(Gap.lg),
      decoration: BoxDecoration(
        color: t.danger.withValues(alpha: 0.10),
        borderRadius: Radii.cardRadius,
        border: Border.all(color: t.danger.withValues(alpha: 0.3)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 1),
            child: Icon(Icons.error_outline, size: 15, color: t.danger),
          ),
          Gap.wSm,
          Expanded(
            child: Text(
              message,
              style: TextStyle(
                fontFamily: Typo.sans,
                fontSize: 12,
                height: 1.5,
                color: t.danger,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// The tab pills above the two views.
class _TabPill extends StatelessWidget {
  const _TabPill({required this.label, required this.selected, required this.onTap});

  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Material(
      color: selected ? t.accent.withValues(alpha: 0.15) : t.glass,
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
              color: selected ? t.accent : t.inkDim,
            ),
          ),
        ),
      ),
    );
  }
}
