import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/site_provider.dart';
import '../../design/glass.dart';
import '../../design/tokens.dart';
import '../../design/ui.dart';

/// The admin's front page: what is in the library, what is being watched right
/// now, what is converting, and how full the disk is.
///
/// Two things here are deliberately live rather than fetched on demand:
///
///   * **Viewers** ride a server-sent event stream. It is one-directional in
///     practice — the server ticks every few seconds and the client only
///     listens — so SSE is a better fit than a socket, and it reconnects on its
///     own after a server restart. The subscription is cancelled in [dispose]:
///     an open `EventSource` per visit would pile up connections on a server
///     that has to spend its time streaming video, not answering abandoned
///     dashboards.
///   * **Counts** are polled every ten seconds, which is fast enough to watch a
///     conversion progress and slow enough not to matter on a Pi.
class DashboardScreen extends StatefulWidget {
  const DashboardScreen({super.key, required this.onNavigate});

  /// Navigates to an app location.
  final void Function(String location) onNavigate;

  @override
  State<DashboardScreen> createState() => _DashboardScreenState();
}

class _DashboardScreenState extends State<DashboardScreen> {
  /// How often the counters are re-read while the dashboard is on screen.
  static const Duration _pollInterval = Duration(seconds: 10);

  late final ApiClient _api = context.read<SiteProvider>().api;

  AdminStats? _stats;
  List<ConversionJob> _jobs = const [];

  /// Films whose container or codec a browser may not play, so the dashboard can
  /// offer the Convert action the queue itself cannot — a film is only in the
  /// queue once someone has already asked for the conversion.
  List<Movie> _toConvert = const [];

  String? _error;
  String? _note;
  int? _busyMovieId;

  Timer? _poll;
  StreamSubscription<({int count, List<LiveViewer> viewers})>? _activity;

  int _liveCount = 0;
  List<LiveViewer> _viewers = const [];
  bool _liveStale = false;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
    _poll = Timer.periodic(_pollInterval, (_) => unawaited(_load(silent: true)));

    // Subscribed once and cancelled in dispose. The stream reconnects itself, so
    // there is nothing to re-arm on error.
    _activity = _api.activityStream().listen(
      (snapshot) {
        if (!mounted) return;
        setState(() {
          _liveCount = snapshot.count;
          _viewers = snapshot.viewers;
          _liveStale = false;
        });
      },
      onError: (Object _) {
        if (mounted) setState(() => _liveStale = true);
      },
    );
  }

  @override
  void dispose() {
    _poll?.cancel();
    _activity?.cancel();
    super.dispose();
  }

  /// Reads the counters, the job queue and — only when there is anything to act
  /// on — the short list of films needing a conversion.
  ///
  /// [silent] is used by the poll: a single failed background request must not
  /// blank a dashboard that is showing perfectly good data from ten seconds ago.
  Future<void> _load({bool silent = false}) async {
    try {
      final stats = await _api.adminStats();
      final jobs = await _api.adminJobs();

      var toConvert = _toConvert;
      if (stats.needsConversion > 0) {
        final movies = await _api.adminMovies();
        toConvert = movies
            .where((m) => m.needsConverting && !m.isTrashed)
            .toList(growable: false);
      } else {
        toConvert = const [];
      }

      if (!mounted) return;
      setState(() {
        _stats = stats;
        _jobs = jobs;
        _toConvert = toConvert;
        _error = null;
      });
    } on ApiError catch (err) {
      if (!mounted) return;
      if (err.isUnauthorized) {
        widget.onNavigate('/admin');
        return;
      }
      if (!silent || _stats == null) setState(() => _error = err.message);
    } catch (_) {
      if (!mounted) return;
      if (!silent || _stats == null) {
        setState(() => _error = 'The server did not answer. Is it still running?');
      }
    }
  }

  /// Queues a conversion and reports the outcome.
  Future<void> _convert(Movie movie) async {
    setState(() {
      _busyMovieId = movie.id;
      _note = null;
    });

    try {
      final jobId = await _api.adminConvertMovie(movie.id);
      if (!mounted) return;
      setState(() => _note = 'Conversion queued for “${movie.title}” (job #$jobId).');
      await _load(silent: true);
    } on ApiError catch (err) {
      if (mounted) setState(() => _note = err.message);
    } catch (_) {
      if (mounted) {
        setState(() => _note = 'Could not queue a conversion for “${movie.title}”.');
      }
    } finally {
      if (mounted) setState(() => _busyMovieId = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final stats = _stats;

    if (_error != null && stats == null) {
      return ErrorState(message: _error!, onRetry: () => unawaited(_load()));
    }

    if (stats == null) {
      return const _DashboardSkeleton();
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        if (stats.needsConversion > 0) ...[
          _ConversionWarning(
            count: stats.needsConversion,
            onOpenLibrary: () => widget.onNavigate('/admin/library'),
          ),
          Gap.hLg,
        ],
        _StatGrid(stats: stats),
        Gap.hLg,
        LayoutBuilder(
          builder: (context, constraints) {
            final wide = constraints.maxWidth >= 980;
            final storage = _StoragePanel(
              stats: stats,
              onAddFilm: () => widget.onNavigate('/admin/upload'),
            );
            final live = _LivePanel(
              count: _liveCount,
              viewers: _viewers,
              stale: _liveStale,
            );

            if (!wide) {
              return Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                mainAxisSize: MainAxisSize.min,
                children: [storage, Gap.hLg, live],
              );
            }

            return Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                SizedBox(width: constraints.maxWidth * 0.32, child: storage),
                Gap.wLg,
                Expanded(child: live),
              ],
            );
          },
        ),
        Gap.hLg,
        _ConversionsPanel(
          jobs: _jobs,
          toConvert: _toConvert,
          busyMovieId: _busyMovieId,
          onConvert: _convert,
          onEdit: (id) => widget.onNavigate('/admin/movie/$id'),
        ),
        if (_note != null) ...[
          Gap.hMd,
          Text(
            _note!,
            style: TextStyle(fontFamily: Typo.sans, fontSize: 12, color: t.accent),
          ),
        ],
        if (stats.recent.isNotEmpty) ...[
          Gap.hLg,
          _RecentStrip(recent: stats.recent, onOpen: (id) => widget.onNavigate('/admin/movie/$id')),
        ],
        Gap.hLg,
        Align(
          alignment: Alignment.centerLeft,
          child: AccentButton(
            label: 'Refresh now',
            icon: Icons.refresh,
            variant: AccentButtonVariant.ghost,
            onPressed: () => unawaited(_load()),
          ),
        ),
      ],
    );
  }
}

/// The warning strip shown while any film still needs a conversion.
class _ConversionWarning extends StatelessWidget {
  const _ConversionWarning({required this.count, required this.onOpenLibrary});

  final int count;
  final VoidCallback onOpenLibrary;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final plural = count == 1 ? 'film uses' : 'films use';

    return Glass(
      padding: const EdgeInsets.all(Gap.lg),
      borderRadius: Radii.cardRadius,
      sheen: false,
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 2),
            child: Icon(Icons.warning_amber_outlined, size: 17, color: t.warn),
          ),
          Gap.wMd,
          Expanded(
            child: Text.rich(
              TextSpan(
                children: [
                  TextSpan(
                    text: '$count ',
                    style: TextStyle(
                      fontFamily: Typo.sans,
                      fontSize: 13,
                      fontWeight: FontWeight.w600,
                      color: t.warn,
                    ),
                  ),
                  TextSpan(
                    text: '$plural ${count == 1 ? 'a format' : 'formats'} browsers may not play '
                        'directly — the container or codec needs a one-off conversion.',
                    style: TextStyle(fontFamily: Typo.sans, fontSize: 13, color: t.warn),
                  ),
                ],
              ),
            ),
          ),
          Gap.wSm,
          TextButton(
            onPressed: onOpenLibrary,
            child: Text('Open the library', style: TextStyle(fontSize: 12, color: t.warn)),
          ),
        ],
      ),
    );
  }
}

/// The headline counters, laid out as a wrapping grid that reflows from four
/// columns on a laptop down to one on a phone.
class _StatGrid extends StatelessWidget {
  const _StatGrid({required this.stats});

  final AdminStats stats;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final width = constraints.maxWidth;
        final columns = width >= 1180
            ? 4
            : width >= 860
                ? 3
                : width >= 520
                    ? 2
                    : 1;
        final tileWidth = (width - Gap.lg * (columns - 1)) / columns;

        final tiles = <Widget>[
          StatTile(
            label: 'Films',
            value: '${stats.total}',
            icon: Icons.movie_outlined,
            tone: ChipTone.accent,
          ),
          StatTile(
            label: 'In the bin',
            value: '${stats.trashed}',
            icon: Icons.delete_outline,
            tone: ChipTone.neutral,
          ),
          StatTile(
            label: 'Needs conversion',
            value: '${stats.needsConversion}',
            icon: Icons.warning_amber_outlined,
            tone: stats.needsConversion > 0 ? ChipTone.warn : ChipTone.neutral,
          ),
          StatTile(
            label: 'Library size',
            value: formatBytes(stats.libraryBytes),
            icon: Icons.storage_outlined,
            tone: ChipTone.neutral,
          ),
          StatTile(
            label: 'Total views',
            value: '${stats.views}',
            icon: Icons.visibility_outlined,
            tone: ChipTone.neutral,
          ),
          StatTile(
            label: 'Runtime',
            value: '${stats.runtimeHours} h',
            icon: Icons.schedule_outlined,
            tone: ChipTone.neutral,
          ),
        ];

        return Wrap(
          spacing: Gap.lg,
          runSpacing: Gap.lg,
          children: [
            for (final tile in tiles) SizedBox(width: tileWidth, child: tile),
          ],
        );
      },
    );
  }
}

/// Disk usage, with the honesty the API's numbers deserve.
class _StoragePanel extends StatelessWidget {
  const _StoragePanel({required this.stats, required this.onAddFilm});

  final AdminStats stats;
  final VoidCallback onAddFilm;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    final total = stats.diskTotalBytes;
    final free = stats.diskFreeBytes;
    final used = math.max(0, total - free);
    final ratio = total > 0 ? (used / total).clamp(0.0, 1.0) : 0.0;

    return Glass(
      padding: const EdgeInsets.all(Gap.xl),
      sheen: false,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          SectionHeading(
            title: 'Storage',
            subtitle: '${(ratio * 100).toStringAsFixed(0)}% of the volume in use',
          ),
          Gap.hLg,
          ProgressBar(value: ratio, height: 10),
          Gap.hMd,
          Text(
            '${formatBytes(used)} used · ${formatBytes(free)} free',
            style: TextStyle(fontFamily: Typo.sans, fontSize: 13, color: t.ink),
          ),
          Gap.hSm,
          Text(
            // Read this off the API: diskTotalBytes is free space plus the size
            // of the film library, not the size of the volume. Anything else
            // stored on the same disk is invisible here, so the total is a lower
            // bound and "used" means "used by films".
            'Measured as free space plus the film library, so the total is a lower bound — '
            'other files on the same volume are not counted.',
            style: TextStyle(
              fontFamily: Typo.sans,
              fontSize: 11,
              height: 1.5,
              color: t.inkFaint,
            ),
          ),
          Gap.hLg,
          AccentButton(
            label: 'Add a film',
            icon: Icons.add,
            variant: AccentButtonVariant.ghost,
            onPressed: onAddFilm,
          ),
        ],
      ),
    );
  }
}

/// The live viewer feed.
class _LivePanel extends StatelessWidget {
  const _LivePanel({required this.count, required this.viewers, required this.stale});

  final int count;
  final List<LiveViewer> viewers;
  final bool stale;

  /// Device keys are opaque and long; the admin only needs enough to tell two
  /// viewers apart, so the tail is dropped.
  static String _shortKey(String key) {
    if (key.length <= 10) return key;
    return '${key.substring(0, 8)}…';
  }

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Glass(
      padding: const EdgeInsets.all(Gap.xl),
      sheen: false,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              // Lit only when somebody is actually watching: a status light that
              // is always on is not a status light.
              LiveDot(color: count > 0 ? t.success : t.inkFaint),
              Gap.wSm,
              Expanded(
                child: Text(
                  'Watching right now',
                  style: TextStyle(fontFamily: Typo.display, fontSize: 18, color: t.ink),
                ),
              ),
              Text(
                '$count',
                style: TextStyle(fontFamily: Typo.mono, fontSize: 22, color: t.accent),
              ),
            ],
          ),
          if (stale) ...[
            Gap.hSm,
            Text(
              'The activity stream is reconnecting — these are the last known numbers.',
              style: TextStyle(fontFamily: Typo.sans, fontSize: 11, color: t.warn),
            ),
          ],
          Gap.hLg,
          if (viewers.isEmpty)
            Text(
              'Nobody is streaming at the moment.',
              style: TextStyle(fontFamily: Typo.sans, fontSize: 13, color: t.inkFaint),
            )
          else
            Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                for (final viewer in viewers)
                  Padding(
                    padding: const EdgeInsets.only(bottom: Gap.sm),
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: Gap.lg,
                        vertical: Gap.md,
                      ),
                      decoration: BoxDecoration(
                        color: t.glass,
                        borderRadius: Radii.controlRadius,
                      ),
                      child: Row(
                        children: [
                          Icon(Icons.radio, size: 14, color: t.success),
                          Gap.wMd,
                          Expanded(
                            child: Text(
                              viewer.title,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(fontFamily: Typo.sans, fontSize: 13, color: t.ink),
                            ),
                          ),
                          Gap.wSm,
                          Text(
                            '${viewer.minutes}m',
                            style: TextStyle(
                              fontFamily: Typo.mono,
                              fontSize: 11,
                              color: t.inkDim,
                            ),
                          ),
                          Gap.wMd,
                          Text(
                            _shortKey(viewer.deviceKey),
                            style: TextStyle(
                              fontFamily: Typo.mono,
                              fontSize: 10,
                              color: t.inkFaint,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
              ],
            ),
          Gap.hMd,
          Text(
            'Identified by anonymous device keys — no accounts, no personal data.',
            style: TextStyle(fontFamily: Typo.mono, fontSize: 10, color: t.inkFaint),
          ),
        ],
      ),
    );
  }
}

/// The conversion queue plus the films that still need one.
class _ConversionsPanel extends StatelessWidget {
  const _ConversionsPanel({
    required this.jobs,
    required this.toConvert,
    required this.busyMovieId,
    required this.onConvert,
    required this.onEdit,
  });

  final List<ConversionJob> jobs;
  final List<Movie> toConvert;
  final int? busyMovieId;
  final Future<void> Function(Movie movie) onConvert;
  final void Function(int movieId) onEdit;

  /// Colour for a job state, so the eye can find a failure without reading.
  static ChipTone _tone(String status) {
    switch (status) {
      case 'running':
        return ChipTone.accent;
      case 'done':
        return ChipTone.success;
      case 'failed':
        return ChipTone.danger;
      case 'queued':
      default:
        return ChipTone.neutral;
    }
  }

  /// A job that is queued or running is the conversion; one that is done or
  /// failed is a candidate for a retry.
  static bool _isFinishable(String status) => status == 'done' || status == 'failed';

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    final activeIds = {
      for (final job in jobs)
        if (job.status == 'queued' || job.status == 'running') job.movieId,
    };
    final waiting = toConvert.where((m) => !activeIds.contains(m.id)).toList(growable: false);

    if (jobs.isEmpty && waiting.isEmpty) {
      return Glass(
        padding: const EdgeInsets.all(Gap.xl),
        sheen: false,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            SectionHeading(
              title: 'Conversions',
              subtitle: 'Nothing to convert — every film plays in a browser as it is.',
            ),
          ],
        ),
      );
    }

    return Glass(
      padding: const EdgeInsets.all(Gap.xl),
      sheen: false,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          SectionHeading(
            title: 'Conversions',
            subtitle: jobs.isEmpty
                ? 'No job has run yet.'
                : '${jobs.length} job${jobs.length == 1 ? '' : 's'} recorded.',
          ),
          if (jobs.isNotEmpty) ...[
            Gap.hLg,
            for (final job in jobs)
              Padding(
                padding: const EdgeInsets.only(bottom: Gap.lg),
                child: _JobRow(
                  job: job,
                  busy: busyMovieId == job.movieId,
                  canConvert: _isFinishable(job.status),
                  onConvert: () {
                    final movie = _filmFor(job.movieId);
                    if (movie != null) unawaited(onConvert(movie));
                  },
                  onEdit: () => onEdit(job.movieId),
                ),
              ),
          ],
          if (waiting.isNotEmpty) ...[
            if (jobs.isNotEmpty) Divider(height: 1, color: t.stroke),
            Gap.hLg,
            Text(
              'Waiting for a conversion',
              style: TextStyle(fontFamily: Typo.sans, fontSize: 13, color: t.inkDim),
            ),
            Gap.hSm,
            for (final movie in waiting)
              Padding(
                padding: const EdgeInsets.only(bottom: Gap.sm),
                child: Row(
                  children: [
                    Expanded(
                      child: InkWell(
                        onTap: () => onEdit(movie.id),
                        child: Text(
                          movie.title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontFamily: Typo.sans, fontSize: 13, color: t.ink),
                        ),
                      ),
                    ),
                    Text(
                      '${movie.videoCodec.toUpperCase()} · ${movie.width}×${movie.height}',
                      style: TextStyle(fontFamily: Typo.mono, fontSize: 10, color: t.inkFaint),
                    ),
                    Gap.wMd,
                    if (busyMovieId == movie.id)
                      SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(strokeWidth: 1.8, color: t.accent),
                      )
                    else
                      AccentButton(
                        label: 'Convert',
                        variant: AccentButtonVariant.ghost,
                        onPressed: () => unawaited(onConvert(movie)),
                      ),
                  ],
                ),
              ),
          ],
        ],
      ),
    );
  }

  /// The film behind a job, when the dashboard has it loaded. The jobs payload
  /// carries a title but not the codec, so the row degrades to a title-only
  /// action when the film is not in the conversion list.
  Movie? _filmFor(int movieId) {
    for (final movie in toConvert) {
      if (movie.id == movieId) return movie;
    }
    // A film can need a retry while no longer being flagged as unconverted; the
    // row still has to be able to queue one, so fall back to a stub carrying the
    // id and the job's title.
    for (final job in jobs) {
      if (job.movieId == movieId && job.title != null) {
        return Movie.fromJson({
          'id': movieId,
          'title': job.title,
        });
      }
    }
    return null;
  }
}

/// One row of the conversion queue.
class _JobRow extends StatelessWidget {
  const _JobRow({
    required this.job,
    required this.busy,
    required this.canConvert,
    required this.onConvert,
    required this.onEdit,
  });

  final ConversionJob job;
  final bool busy;
  final bool canConvert;

  /// Ignored when [canConvert] is false.
  final VoidCallback onConvert;
  final VoidCallback onEdit;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final done = job.status == 'done';
    final fraction = done ? 1.0 : (job.progress / 100).clamp(0.0, 1.0);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        Row(
          children: [
            Expanded(
              child: InkWell(
                onTap: onEdit,
                child: Text(
                  job.title ?? 'Film #${job.movieId}',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontFamily: Typo.sans, fontSize: 13, color: t.ink),
                ),
              ),
            ),
            Gap.wSm,
            MetaChip(label: job.status, tone: _ConversionsPanel._tone(job.status)),
            Gap.wSm,
            Text(
              done ? '100%' : '${job.progress.toStringAsFixed(0)}%',
              style: TextStyle(fontFamily: Typo.mono, fontSize: 11, color: t.inkFaint),
            ),
            if (canConvert) ...[
              Gap.wMd,
              if (busy)
                SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(strokeWidth: 1.8, color: t.accent),
                )
              else
                AccentButton(
                  label: job.status == 'failed' ? 'Retry' : 'Convert again',
                  variant: AccentButtonVariant.ghost,
                  onPressed: onConvert,
                ),
            ],
          ],
        ),
        Gap.hSm,
        ProgressBar(value: fraction, showShimmer: !done && job.status == 'running'),
        Gap.hXs,
        Text(
          'Job #${job.id} · film ${job.movieId}'
          '${job.message == null || job.message!.isEmpty ? '' : ' · ${job.message}'}',
          style: TextStyle(fontFamily: Typo.mono, fontSize: 10, color: t.inkFaint),
        ),
      ],
    );
  }
}

/// The recently added strip: posters, newest first, linking to the editor.
class _RecentStrip extends StatelessWidget {
  const _RecentStrip({required this.recent, required this.onOpen});

  /// Rows from the stats payload. The API sends the poster path rather than a
  /// whole film, because that is all this strip draws.
  final List<Map<String, dynamic>> recent;
  final void Function(int movieId) onOpen;

  @override
  Widget build(BuildContext context) {
    return Glass(
      padding: const EdgeInsets.all(Gap.xl),
      sheen: false,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          const SectionHeading(title: 'Recently added'),
          Gap.hLg,
          LayoutBuilder(
            builder: (context, constraints) {
              final width = constraints.maxWidth;
              final columns = width >= 1200
                  ? 8
                  : width >= 900
                      ? 6
                      : width >= 620
                          ? 4
                          : width >= 380
                              ? 3
                              : 2;
              final tileWidth = (width - Gap.md * (columns - 1)) / columns;

              return Wrap(
                spacing: Gap.md,
                runSpacing: Gap.md,
                children: [
                  for (final entry in recent)
                    SizedBox(
                      width: tileWidth,
                      child: _RecentTile(entry: entry, onOpen: onOpen),
                    ),
                ],
              );
            },
          ),
        ],
      ),
    );
  }
}

/// One poster in the recently added strip.
class _RecentTile extends StatelessWidget {
  const _RecentTile({required this.entry, required this.onOpen});

  final Map<String, dynamic> entry;
  final void Function(int movieId) onOpen;

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;
    final id = (entry['id'] as num?)?.toInt() ?? 0;
    final title = entry['title'] as String? ?? 'Untitled';
    final poster = mediaUrl(entry['poster_path'] as String?);

    return InkWell(
      onTap: () => onOpen(id),
      borderRadius: Radii.controlRadius,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          AspectRatio(
            aspectRatio: 2 / 3,
            child: Container(
              decoration: BoxDecoration(
                borderRadius: Radii.controlRadius,
                border: Border.all(color: t.stroke),
                color: t.void3,
              ),
              clipBehavior: Clip.antiAlias,
              child: poster == null
                  ? Icon(Icons.auto_awesome_outlined, size: 16, color: t.inkFaint)
                  : Image.network(
                      poster,
                      fit: BoxFit.cover,
                      errorBuilder: (context, error, stack) =>
                          Icon(Icons.auto_awesome_outlined, size: 16, color: t.inkFaint),
                    ),
            ),
          ),
          Gap.hXs,
          Text(
            title,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(fontFamily: Typo.sans, fontSize: 12, color: t.inkDim),
          ),
        ],
      ),
    );
  }
}

/// Held on the first paint and during a manual refresh.
class _DashboardSkeleton extends StatelessWidget {
  const _DashboardSkeleton();

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      children: const [
        Skeleton(height: 96),
        Gap.hLg,
        Skeleton(height: 140),
        Gap.hLg,
        Skeleton(height: 180),
      ],
    );
  }
}
