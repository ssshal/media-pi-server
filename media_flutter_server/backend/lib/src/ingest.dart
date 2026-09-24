import 'dart:io';

import 'package:path/path.dart' as p;

import 'config.dart';
import 'db.dart';
import 'ffprobe.dart';
import 'paths.dart';
import 'tmdb.dart';

/// Best guess at a film's title and year from a scene-style filename.
///
/// The tricky case is a title that itself contains a number — "Blade Runner
/// 2049 2017 1080p" must yield the title "Blade Runner 2049" and the year 2017,
/// not the title "Blade Runner" and the year 2049. So we take the *last*
/// plausible year, and only accept a candidate that could actually be a release
/// year (not a number that merely looks like one).
///
/// Year detection runs on the raw name *before* brackets are stripped, because
/// "(2024)" is one of the most reliable year signals there is.
({String title, int? year}) parseFilename(String filename) {
  final raw =
      p.basenameWithoutExtension(filename).replaceAll(RegExp(r'[._]+'), ' ');

  final thisYear = DateTime.now().year;
  final candidates = <({int value, int index})>[];

  for (final match in RegExp(r'\b(19\d{2}|20\d{2})\b').allMatches(raw)) {
    final value = int.parse(match.group(0)!);
    if (value >= 1900 && value <= thisYear + 1) {
      candidates.add((value: value, index: match.start));
    }
  }

  int? year;
  var head = raw;
  if (candidates.isNotEmpty) {
    final last = candidates.last;
    year = last.value;
    head = raw.substring(0, last.index);
  }

  final title = head
      .replaceAll(RegExp(r'\[[^\]]*\]'), ' ')
      .replaceAll(RegExp(r'\([^)]*\)'), ' ')
      .replaceAll(
        RegExp(
          r'\b(1080p|720p|480p|2160p|4k|uhd|bluray|blu-?ray|bdrip|brrip|dvdrip|webrip|web-?dl|'
          r'hdtv|hdrip|x264|x265|h\.?264|h\.?265|hevc|avc|aac|ac3|dts|ddp?5|10bit|8bit|'
          r'proper|repack|remux|extended|unrated|yts|yify|rarbg|multi|dual)\b',
          caseSensitive: false,
        ),
        ' ',
      )
      .replaceAll(RegExp(r'\s{2,}'), ' ')
      // A trailing separator or dangling bracket is left behind when the year
      // was sliced off mid-group, e.g. "Dune Part Two (2024)" -> "Dune Part Two (".
      .replaceAll(RegExp(r'[\s([{<\-–—|]+$'), '')
      .trim();

  return (title: title.isEmpty ? 'Untitled' : title, year: year);
}

/// Convenience wrapper for callers that only need the title.
String titleFromFilename(String filename) => parseFilename(filename).title;

/// Arguments for [ingestFile].
class IngestOptions {
  const IngestOptions({
    required this.tempPath,
    required this.originalFilename,
    this.tmdbId,
    this.titleOverride,
    this.yearOverride,
    this.overviewOverride,
    this.log,
  });

  /// The uploaded file, sitting in the uploads directory beside the database.
  final String tempPath;

  /// The name the file arrived under, used to guess title and year.
  final String originalFilename;

  final int? tmdbId;
  final String? titleOverride;
  final int? yearOverride;
  final String? overviewOverride;
  final void Function(String message)? log;
}

/// Raised when a file cannot be ingested; [statusCode] is the HTTP status the
/// admin route should return.
class IngestException implements Exception {
  IngestException(this.message, {this.statusCode = 500});

  final String message;
  final int statusCode;

  @override
  String toString() => message;
}

/// Finds a slug not already in use, appending `-2`, `-3`, … as needed.
///
/// Unique slugs are a database constraint, and two different uploads of the same
/// film must both be storable rather than the second silently overwriting the
/// first.
String _uniqueSlug(MediaDatabase db, String title, int? year) {
  final base = slugify(year != null ? '$title $year' : title);
  var candidate = base;
  var n = 2;
  while (db.selectOne('SELECT 1 FROM movies WHERE slug = ?', [candidate]) !=
      null) {
    candidate = '$base-${n++}';
  }
  return candidate;
}

/// Turns an uploaded file into a fully-formed, playable library entry.
///
/// Order matters: the file is moved into the library first so the stored path is
/// final, then probed, then enriched from TMDB, then written. If TMDB is
/// unavailable the film is still published with whatever we could derive — a
/// missing poster should never block adding a film.
///
/// Throws [IngestException] with a 400 when the file is not readable as video,
/// which is the case that must reach the operator as a clear message rather than
/// a 500.
Future<MovieRow> ingestFile(IngestOptions options,
    {MediaDatabase? database}) async {
  final db = database ?? MediaDatabase.instance();
  final config = AppConfig.instance;
  final log = options.log ?? (_) {};

  final ext = extensionOf(options.originalFilename);

  log('Probing the file…');
  ProbeResult probeResult;
  try {
    probeResult = await probe(options.tempPath, containerExtension: ext);
  } catch (_) {
    throw IngestException(
      'Could not read that file as video. Is it a valid movie file?',
      statusCode: 400,
    );
  }

  TmdbMeta? meta;
  if (options.tmdbId != null && tmdbEnabled()) {
    log('Fetching TMDB details for id ${options.tmdbId}…');
    try {
      meta = await lookupById(options.tmdbId!);
    } catch (err) {
      log('TMDB lookup failed: $err — continuing with manual details.');
    }
  }

  final guessed = parseFilename(options.originalFilename);
  final override = options.titleOverride?.trim();
  final title = ((override != null && override.isNotEmpty)
          ? override
          : (meta?.title ?? guessed.title))
      .trim();
  final year = options.yearOverride ?? meta?.year ?? guessed.year;
  final slug = _uniqueSlug(db, title, year);

  final finalName = '$slug$ext';
  final absolute = p.join(config.mediaRoot, finalName);
  await moveFile(options.tempPath, absolute);
  final stat = await File(absolute).stat();
  log('Stored as $finalName');

  // Artwork: prefer TMDB, then fall back to frames from the film itself — a
  // portrait crop for the poster and a 16:9 crop for the backdrop — so a card is
  // never a grey placeholder and the hero always has a cover image.
  //
  // Both are generated in one pass, and only the ones TMDB did not supply are
  // kept, so a partial TMDB failure does not waste the frame extraction.
  String? posterPath;
  String? backdropPath;

  if (meta != null) {
    log('Downloading artwork…');
    posterPath = await downloadImage(meta.posterUrl, 'posters', slug, log);
    backdropPath =
        await downloadImage(meta.backdropUrl, 'backdrops', slug, log);
  }

  if (posterPath == null || backdropPath == null) {
    log('Generating artwork from the film…');
    final made = await extractArtwork(
      absolute,
      poster: posterPath == null
          ? p.join(config.assetsRoot, 'posters', '$slug.jpg')
          : null,
      backdrop: backdropPath == null
          ? p.join(config.assetsRoot, 'backdrops', '$slug.jpg')
          : null,
      durationSec: probeResult.durationSec,
    );
    if (posterPath == null && made.poster) posterPath = 'posters/$slug.jpg';
    if (backdropPath == null && made.backdrop) {
      backdropPath = 'backdrops/$slug.jpg';
    }
  }

  final result = db.run(
    '''
    INSERT INTO movies (
      slug, tmdb_id, title, original_title, year, release_date, runtime_sec, overview, tagline,
      director, country, language, content_rating, rating, poster_path, backdrop_path,
      file_path, file_bytes, width, height, video_codec, audio_codec, bitrate,
      browser_safe, needs_conversion, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published')
    ''',
    [
      slug,
      meta?.tmdbId ?? options.tmdbId,
      title,
      meta?.originalTitle ?? '',
      year,
      meta?.releaseDate,
      (meta?.runtimeSec ?? 0) != 0
          ? meta!.runtimeSec
          : probeResult.durationSec.round(),
      (options.overviewOverride?.trim().isNotEmpty ?? false)
          ? options.overviewOverride!.trim()
          : (meta?.overview ?? ''),
      meta?.tagline ?? '',
      meta?.director,
      (meta?.countries ?? const <String>[]).join(', '),
      meta?.language ?? '',
      meta?.contentRating,
      meta?.rating ?? 0,
      posterPath,
      backdropPath,
      finalName,
      stat.size,
      probeResult.width,
      probeResult.height,
      probeResult.videoCodec,
      probeResult.audioCodec,
      probeResult.bitrate,
      probeResult.browserSafe ? 1 : 0,
      probeResult.browserSafe ? 0 : 1,
    ],
  );

  final movieId = result.lastInsertRowId;

  if (meta != null && meta.genres.isNotEmpty) {
    db.setMovieGenres(movieId, meta.genres);
  }

  if (meta != null && meta.credits.isNotEmpty) {
    log('Saving cast…');
    final saved = <Map<String, dynamic>>[];
    for (final credit in meta.credits) {
      final photo = await downloadImage(
        credit.photoUrl,
        'people',
        '$slug-${slugify(credit.name)}',
        log,
      );
      saved.add({
        'name': credit.name,
        'character': credit.character,
        'role': credit.role,
        'photo_path': photo,
        'order': credit.order,
      });
    }
    db.replaceCredits(movieId, saved);
  }

  log(probeResult.browserSafe
      ? 'Ready to stream.'
      : 'Note: ${probeResult.reason}. Queue a conversion before it will play in a browser.');

  return db.movieById(movieId)!;
}
