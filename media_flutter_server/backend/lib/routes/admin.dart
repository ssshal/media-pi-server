import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:path/path.dart' as p;
import 'package:shelf/shelf.dart';
import '../api_router.dart';

import '../src/activity.dart';
import '../src/auth.dart';
import '../src/config.dart';
import '../src/db.dart';
import '../src/ffprobe.dart' as ff;
import '../src/http.dart';
import '../src/ingest.dart';
import '../src/paths.dart';
import '../src/tmdb.dart';

/// Chunk ceiling for a resumable upload. Matches the client's 8 MB chunk with a
/// generous multiple, so a retry burst still fits but a runaway body does not.
const int maxChunkBytes = 64 * 1024 * 1024;

/// A generous ceiling for an admin-supplied image: a modern camera photo is
/// several megabytes.
const int maxImageBytes = 32 * 1024 * 1024;

/// Fields the editor may change on a film.
///
/// A fixed allow-list rather than "whatever the body contains": the body is
/// attacker-controlled in principle, and a dynamic column list built from it is
/// how an update endpoint becomes an injection.
const List<String> editableMovieFields = [
  'title',
  'original_title',
  'year',
  'release_date',
  'runtime_sec',
  'overview',
  'tagline',
  'director',
  'country',
  'language',
  'content_rating',
  'rating',
  'trailer_url',
  'poster_path',
  'backdrop_path',
  'status',
  'is_featured',
  'tmdb_id',
];

/// Routes that must work *without* an admin session.
const Set<String> _publicAdminPaths = {'/login', '/logout'};

/// Registers everything under `/api/admin`.
///
/// Every route except sign-in and sign-out requires a valid signed session
/// cookie. The gate is applied as middleware over this whole sub-router rather
/// than per-route, so a newly added admin route is protected by default — the
/// failure mode of forgetting an annotation is a 401, not an open endpoint.
void registerAdminRoutes(
  ApiRouter router, {
  required MediaDatabase db,
  required ActivityRegistry activity,
  required DbGate gate,
}) {
  final config = AppConfig.instance;

  // ---------------------------------------------------------------- session

  /// Sign-in attempts are throttled in memory. Without it, the single-password
  /// design would be trivially brute-forceable from the LAN.
  final attempts = <String, List<int>>{};

  bool tooManyAttempts(String ip) {
    final now = DateTime.now().millisecondsSinceEpoch;
    final windowStart = now - 60 * 1000;
    final list = attempts[ip] ?? <int>[];
    list.removeWhere((t) => t < windowStart);
    attempts[ip] = list;
    return list.length >= 10;
  }

  void recordAttempt(String ip) {
    attempts
        .putIfAbsent(ip, () => <int>[])
        .add(DateTime.now().millisecondsSinceEpoch);
  }

  router.post('/login', (request, params) async {
    final ip = _clientIp(request);
    if (tooManyAttempts(ip)) {
      return errorJson(
          429, 'Too many sign-in attempts. Try again in a minute.');
    }

    final body = await readJsonBody(request);
    final password = asString(body['password']) ?? '';

    if (!checkPassword(password)) {
      recordAttempt(ip);
      return errorJson(401, 'Incorrect password');
    }

    attempts.remove(ip);
    return okJson({'ok': true}, headers: {'set-cookie': buildSessionCookie()});
  });

  router.post('/logout', (request, params) {
    return okJson({'ok': true},
        headers: {'set-cookie': buildClearSessionCookie()});
  });

  // ------------------------------------------------------------ auth gate
  //
  // NOTE: the gate itself is NOT a route. It is applied by the server bootstrap
  // as middleware over the whole `/api/admin` sub-tree (see `adminAuthGate`),
  // because a catch-all route here would shadow every registered handler below
  // it. Keeping it out of the route table means a newly added admin route is
  // protected by default: the failure mode of forgetting something is a 401,
  // never an open endpoint.

  // ------------------------------------------------------------------ stats

  router.get('/me', (request, params) {
    return okJson({'ok': true, 'tmdbEnabled': tmdbEnabled()});
  });

  router.get('/stats', (request, params) async {
    final row = db.selectOne('''
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS trashed,
        SUM(CASE WHEN needs_conversion = 1 AND deleted_at IS NULL THEN 1 ELSE 0 END) AS needs_conversion,
        COALESCE(SUM(file_bytes), 0) AS bytes,
        COALESCE(SUM(view_count), 0) AS views,
        COALESCE(SUM(runtime_sec), 0) AS runtime
      FROM movies
    ''')!;

    final libraryBytes = asInt(row['bytes']) ?? 0;
    final free = await freeBytesAt(config.mediaRoot);
    final viewers = activity.snapshot();

    return okJson({
      'total': asInt(row['total']) ?? 0,
      'trashed': asInt(row['trashed']) ?? 0,
      'needsConversion': asInt(row['needs_conversion']) ?? 0,
      'libraryBytes': libraryBytes,
      'views': asInt(row['views']) ?? 0,
      'runtimeHours': ((asInt(row['runtime']) ?? 0) / 3600).round(),
      'diskFreeBytes': free,
      'diskTotalBytes': free + libraryBytes,
      'liveViewers': viewers['count'],
      'liveViewerList': viewers['viewers'],
      'jobs': db.select(
          'SELECT * FROM conversion_jobs ORDER BY created_at DESC LIMIT 10'),
      'recent': db.select('''
        SELECT id, title, poster_path, created_at, view_count FROM movies
        WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT 8
      '''),
    });
  });

  // ---------------------------------------------------- live viewer feed
  //
  // SSE rather than WebSockets: the data flows one way, SSE reconnects
  // automatically, and it needs no extra protocol handling behind a simple
  // proxy. The response never completes, so the sink is handed to the activity
  // registry and closed when the client goes away.
  router.get('/activity/stream', (request, params) {
    final controller = StreamController<List<int>>();

    // The registry identifies subscribers by their write function, so it is
    // created once and reused for both subscribe and unsubscribe — a fresh
    // closure on cancel would fail to match and leak the subscriber.
    void write(String payload) {
      if (controller.isClosed) return;
      controller.add(utf8.encode(payload));
    }

    controller.onListen = () {
      // Send the current state immediately so the widget is populated on open
      // rather than after the first 5-second broadcast.
      write('data: ${jsonEncode(activity.snapshot())}\n\n');
      activity.subscribe(
        write: write,
        close: () {
          if (!controller.isClosed) controller.close();
        },
      );
    };

    controller.onCancel = () => activity.unsubscribe(write);

    return Response.ok(
      controller.stream,
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    );
  });

  // ------------------------------------------------------------ TMDB lookup

  router.get('/tmdb/<id>', (request, params) async {
    final id = params['id'] ?? '';
    final tmdbId = int.tryParse(id);
    if (tmdbId == null || tmdbId <= 0) {
      return errorJson(400, 'Enter a numeric TMDB id, for example 27205');
    }

    try {
      final meta = await lookupById(tmdbId);
      return okJson({
        'tmdbId': meta.tmdbId,
        'title': meta.title,
        'year': meta.year,
        'runtimeSec': meta.runtimeSec,
        'rating': meta.rating,
        'overview': meta.overview,
        'tagline': meta.tagline,
        'director': meta.director,
        'genres': meta.genres,
        'contentRating': meta.contentRating,
        'posterUrl': meta.posterUrl,
        'backdropUrl': meta.backdropUrl,
        'castCount': meta.credits.length,
      });
    } on TmdbException catch (err) {
      return errorJson(err.statusCode, err.message);
    }
  });

  // --------------------------------------------------------- library (admin)

  router.get('/movies', (request, params) {
    final q = request.url.queryParameters;

    final where = <String>[];
    final params = <Object?>[];

    where.add(
        q['trash'] == 'true' ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL');

    final search = q['q'];
    if (search != null && search.isNotEmpty) {
      where.add('(title LIKE ? OR original_title LIKE ?)');
      params.addAll(['%$search%', '%$search%']);
    }

    final status = q['status'];
    if (status != null && status.isNotEmpty) {
      where.add('status = ?');
      params.add(status);
    }

    final rows = db.select(
      'SELECT * FROM movies WHERE ${where.join(' AND ')} '
      'ORDER BY created_at DESC LIMIT 500',
      params,
    );

    // Trim to six credits: the library table shows a cast preview, and shipping
    // 40 rows per film to render six names is wasted bytes on a phone.
    return okJson({
      'movies': db.hydrate(rows).map((m) {
        final credits = m['credits'] as List<dynamic>;
        return {...m, 'credits': credits.take(6).toList()};
      }).toList(),
    });
  });

  router.patch('/movies/<id>', (request, params) async {
    final id = params['id'] ?? '';
    final movieId = int.tryParse(id);
    if (movieId == null) return errorJson(404, 'Film not found');

    final existing = db.movieById(movieId);
    if (existing == null) return errorJson(404, 'Film not found');

    final body = await readJsonBody(request);

    final fields = <String>[];
    final values = <Object?>[];

    for (final key in editableMovieFields) {
      if (!body.containsKey(key)) continue;
      final value = body[key];
      // Booleans arrive as JSON booleans and are stored as 1/0, which is what
      // the column and every reader expect.
      fields.add('$key = ?');
      values.add(value is bool ? (value ? 1 : 0) : value);
    }

    if (fields.isNotEmpty) {
      fields.add("updated_at = datetime('now')");
      db.run('UPDATE movies SET ${fields.join(', ')} WHERE id = ?',
          [...values, movieId]);
    }

    final genres = body['genres'];
    if (genres is List) {
      db.setMovieGenres(movieId, genres.map((g) => g.toString()).toList());
    }

    final credits = body['credits'];
    if (credits is List) {
      db.replaceCredits(
        movieId,
        credits.asMap().entries.map((entry) {
          final c = entry.value as Map<String, dynamic>;
          return <String, dynamic>{
            'name': asString(c['name']) ?? '',
            'character':
                c['character'] == null ? null : asString(c['character']),
            'role':
                ['actor', 'actress', 'director', 'writer'].contains(c['role'])
                    ? c['role']
                    : 'actor',
            'photo_path': c['photo_path'],
            'order': asInt(c['order']) ?? entry.key,
          };
        }).toList(),
      );
    }

    return okJson(db.hydrateOne(db.movieById(movieId)));
  });

  /// Soft delete — the file stays on disk until an explicit purge.
  router.delete('/movies/<id>', (request, params) {
    final id = params['id'] ?? '';
    final movieId = int.tryParse(id);
    if (movieId == null) return errorJson(404, 'Film not found');

    final result = db.run(
      "UPDATE movies SET deleted_at = datetime('now') WHERE id = ? AND deleted_at IS NULL",
      [movieId],
    );
    if (result.changes == 0) {
      return errorJson(404, 'Film not found, or already in the bin');
    }
    return okJson({'ok': true});
  });

  router.post('/movies/<id>/restore', (request, params) {
    final id = params['id'] ?? '';
    final movieId = int.tryParse(id);
    if (movieId == null) return errorJson(404, 'Film not found');

    db.run('UPDATE movies SET deleted_at = NULL WHERE id = ?', [movieId]);
    return okJson({'ok': true});
  });

  /// Permanent deletion: removes the database row AND the files on disk.
  router.delete('/movies/<id>/purge', (request, params) async {
    final id = params['id'] ?? '';
    final movieId = int.tryParse(id);
    if (movieId == null) return errorJson(404, 'Film not found');

    final movie = db.movieById(movieId);
    if (movie == null) return errorJson(404, 'Film not found');

    // Every path is re-resolved and re-checked against its root before deleting.
    // The values came out of our own database, but a stored string is still a
    // stored string, and this is an unlink of arbitrary width if it is trusted.
    final media = resolveMediaPath(movie['file_path'] as String?);
    if (media != null) await removeQuietly(media);

    final poster = movie['poster_path'] as String?;
    if (poster != null && poster.isNotEmpty) {
      final absolute = p.join(config.assetsRoot, poster);
      if (isInsideAssetsRoot(absolute)) await removeQuietly(absolute);
    }

    final backdrop = movie['backdrop_path'] as String?;
    if (backdrop != null && backdrop.isNotEmpty) {
      final absolute = p.join(config.assetsRoot, backdrop);
      if (isInsideAssetsRoot(absolute)) await removeQuietly(absolute);
    }

    db.run('DELETE FROM movies WHERE id = ?', [movieId]);
    return okJson({'ok': true});
  });

  router.post('/movies/<id>/feature', (request, params) {
    final id = params['id'] ?? '';
    final movieId = int.tryParse(id);
    if (movieId == null) return errorJson(404, 'Film not found');

    // Exactly one featured film: clear then set, in one transaction so no reader
    // ever sees two featured films or none.
    db.transaction(() {
      db.run('UPDATE movies SET is_featured = 0');
      db.run('UPDATE movies SET is_featured = 1 WHERE id = ?', [movieId]);
      db.setSetting('featured_movie_id', '$movieId');
    });

    return okJson({'ok': true});
  });

  // ---------------------------------------------------------------- artwork
  //
  // Posters and backdrops can be replaced by hand. This matters because TMDB's
  // image host is not reachable from every network: when it is not, ingest falls
  // back to a frame from the film, and the admin needs a way to put real cover
  // art in without re-uploading the film.

  /// Validates the `:kind` path segment, returning null for anything else.
  ff.ArtworkKind? artworkKindOrNull(String raw) {
    switch (raw) {
      case 'poster':
        return ff.ArtworkKind.poster;
      case 'backdrop':
        return ff.ArtworkKind.backdrop;
      default:
        return null;
    }
  }

  /// Writes the column explicitly rather than interpolating a column name into
  /// the SQL. The value is only ever a validated literal, but a query built by
  /// string concatenation is the kind of thing that becomes an injection later.
  void setArtworkColumn(int movieId, ff.ArtworkKind kind, String? value) {
    final column =
        kind == ff.ArtworkKind.poster ? 'poster_path' : 'backdrop_path';
    if (column == 'poster_path') {
      db.run(
        "UPDATE movies SET poster_path = ?, updated_at = datetime('now') WHERE id = ?",
        [value, movieId],
      );
    } else {
      db.run(
        "UPDATE movies SET backdrop_path = ?, updated_at = datetime('now') WHERE id = ?",
        [value, movieId],
      );
    }
  }

  ({String relative, String absolute}) artworkTarget(
      ff.ArtworkKind kind, String slug) {
    final dir = kind == ff.ArtworkKind.poster ? 'posters' : 'backdrops';
    return (
      relative: '$dir/$slug.jpg',
      absolute: p.join(config.assetsRoot, dir, '$slug.jpg'),
    );
  }

  /// Which artworks are missing, so the editor can explain what it is showing.
  router.get('/movies/<id>/artwork', (request, params) {
    final id = params['id'] ?? '';
    final movieId = int.tryParse(id);
    if (movieId == null) return errorJson(404, 'Film not found');

    final movie = db.movieById(movieId);
    if (movie == null) return errorJson(404, 'Film not found');

    return okJson({
      'posterPath': movie['poster_path'],
      'backdropPath': movie['backdrop_path'],
      'tmdbId': movie['tmdb_id'],
      'tmdbEnabled': tmdbEnabled(),
      'imageHostBlocked': artworkHostBlocked(),
    });
  });

  // Replace artwork with an image the admin supplies. The body is the raw file.
  router.post('/movies/<id>/artwork/<kind>', (request, params) async {
    final id = params['id'] ?? '';
    final kind = params['kind'] ?? '';

    final artworkKind = artworkKindOrNull(kind);
    if (artworkKind == null) {
      return errorJson(400, "Artwork kind must be 'poster' or 'backdrop'");
    }

    final movieId = int.tryParse(id);
    if (movieId == null) return errorJson(404, 'Film not found');

    final movie = db.movieById(movieId);
    if (movie == null) return errorJson(404, 'Film not found');

    Directory(config.uploadsRoot).createSync(recursive: true);
    final temp = p.join(config.uploadsRoot, 'artwork-${_uuid()}');

    try {
      final received = await _writeBodyToFile(request, temp);
      if (received == 0) return errorJson(400, 'The upload was empty');
      if (received > maxImageBytes) {
        return errorJson(413, 'That image is too large');
      }

      final target = artworkTarget(artworkKind, movie['slug'] as String);
      Directory(p.dirname(target.absolute)).createSync(recursive: true);

      // Re-encode to the exact slot size. An image of the wrong ratio is
      // centre-cropped rather than squashed, so the grid stays aligned.
      final succeeded =
          await ff.normalizeArtwork(temp, target.absolute, artworkKind);
      if (!succeeded) {
        return errorJson(
          400,
          'That file could not be read as an image. Use a JPEG, PNG or WebP.',
        );
      }

      setArtworkColumn(movieId, artworkKind, target.relative);
      return okJson({'ok': true, 'path': target.relative});
    } finally {
      await removeQuietly(temp);
    }
  });

  // Remove artwork, leaving the film with none.
  router.delete('/movies/<id>/artwork/<kind>', (request, params) async {
    final id = params['id'] ?? '';
    final kind = params['kind'] ?? '';

    final artworkKind = artworkKindOrNull(kind);
    if (artworkKind == null) {
      return errorJson(400, "Artwork kind must be 'poster' or 'backdrop'");
    }

    final movieId = int.tryParse(id);
    if (movieId == null) return errorJson(404, 'Film not found');

    final movie = db.movieById(movieId);
    if (movie == null) return errorJson(404, 'Film not found');

    final current = artworkKind == ff.ArtworkKind.poster
        ? movie['poster_path'] as String?
        : movie['backdrop_path'] as String?;

    if (current != null && current.isNotEmpty) {
      final absolute = p.join(config.assetsRoot, current);
      if (isInsideAssetsRoot(absolute)) await removeQuietly(absolute);
    }

    setArtworkColumn(movieId, artworkKind, null);
    return okJson({'ok': true});
  });

  // Re-extract artwork from the film itself.
  router.post('/movies/<id>/artwork/<kind>/regenerate',
      (request, params) async {
    final id = params['id'] ?? '';
    final kind = params['kind'] ?? '';

    final artworkKind = artworkKindOrNull(kind);
    if (artworkKind == null) {
      return errorJson(400, "Artwork kind must be 'poster' or 'backdrop'");
    }

    final movieId = int.tryParse(id);
    if (movieId == null) return errorJson(404, 'Film not found');

    final movie = db.movieById(movieId);
    if (movie == null) return errorJson(404, 'Film not found');

    final source = resolveMediaPath(movie['file_path'] as String?);
    if (source == null || !File(source).existsSync()) {
      return errorJson(
          409, 'The film file is missing, so no frame can be read');
    }

    final target = artworkTarget(artworkKind, movie['slug'] as String);
    Directory(p.dirname(target.absolute)).createSync(recursive: true);

    final made = await ff.extractArtwork(
      source,
      poster: artworkKind == ff.ArtworkKind.poster ? target.absolute : null,
      backdrop: artworkKind == ff.ArtworkKind.backdrop ? target.absolute : null,
      durationSec: (asInt(movie['runtime_sec']) ?? 0).toDouble(),
    );

    final produced =
        artworkKind == ff.ArtworkKind.poster ? made.poster : made.backdrop;
    if (!produced) {
      return errorJson(500, 'Could not read a frame from the film');
    }

    setArtworkColumn(movieId, artworkKind, target.relative);
    return okJson({'ok': true, 'path': target.relative});
  });

  // Re-download artwork from TMDB. Clears the unreachable-host latch first so
  // this is a genuine retry rather than a guaranteed no-op.
  router.post('/movies/<id>/artwork/<kind>/tmdb', (request, params) async {
    final id = params['id'] ?? '';
    final kind = params['kind'] ?? '';

    final artworkKind = artworkKindOrNull(kind);
    if (artworkKind == null) {
      return errorJson(400, "Artwork kind must be 'poster' or 'backdrop'");
    }

    final movieId = int.tryParse(id);
    if (movieId == null) return errorJson(404, 'Film not found');

    final movie = db.movieById(movieId);
    if (movie == null) return errorJson(404, 'Film not found');

    final tmdbId = asInt(movie['tmdb_id']);
    if (tmdbId == null) return errorJson(409, 'This film has no TMDB id');
    if (!tmdbEnabled()) return errorJson(409, 'TMDB is not configured');

    resetArtworkHost();

    TmdbMeta? meta;
    try {
      meta = await lookupById(tmdbId);
    } catch (_) {
      meta = null;
    }
    if (meta == null) return errorJson(502, 'TMDB lookup failed');

    final url = artworkKind == ff.ArtworkKind.poster
        ? meta.posterUrl
        : meta.backdropUrl;
    if (url == null || url.isEmpty) {
      return errorJson(404, 'TMDB has no ${artworkKind.name} for this film');
    }

    final dir = artworkKind == ff.ArtworkKind.poster ? 'posters' : 'backdrops';
    final downloaded = await downloadImage(url, dir, movie['slug'] as String);
    if (downloaded == null) {
      return errorJson(
        502,
        'Could not download from image.tmdb.org. That host is unreachable from this '
        "network — upload an image instead, or use 'From the film'.",
      );
    }

    setArtworkColumn(movieId, artworkKind, downloaded);
    return okJson({'ok': true, 'path': downloaded});
  });

  // ------------------------------------------------------ resumable upload
  // Chunked rather than multipart so a multi-GB file over Wi-Fi survives a
  // dropped connection: the client asks where it got to and continues.
  router.post('/uploads', (request, params) async {
    final body = await readJsonBody(request);
    final filename = asString(body['filename']);
    if (filename == null || filename.isEmpty) {
      return errorJson(400, 'filename is required');
    }

    final total = asInt(body['size']) ?? 0;

    // Refuse up front rather than filling the disk and breaking Docker and
    // SQLite for every other request.
    if (total > 0) {
      final free = await freeBytesAt(config.mediaRoot);
      if (total > free - config.freeSpaceReserveBytes) {
        return errorJson(
          507,
          'Not enough space. That file needs ${(total / 1e9).toStringAsFixed(1)} GB '
          'and the server keeps a reserve.',
        );
      }
    }

    final id = _uuid();
    db.run(
      'INSERT INTO upload_sessions (id, filename, total_bytes, received_bytes) VALUES (?, ?, ?, 0)',
      [id, p.basename(filename), total],
    );

    Directory(config.uploadsRoot).createSync(recursive: true);
    await File(p.join(config.uploadsRoot, '$id.part')).writeAsBytes(const []);

    return okJson({'id': id, 'received': 0});
  });

  router.get('/uploads/<id>', (request, params) {
    final id = params['id'] ?? '';
    final row =
        db.selectOne('SELECT * FROM upload_sessions WHERE id = ?', [id]);
    if (row == null) return errorJson(404, 'Upload not found');

    return okJson({
      'id': row['id'],
      'received': row['received_bytes'],
      'total': row['total_bytes'],
      'status': row['status'],
    });
  });

  router.patch('/uploads/<id>', (request, params) async {
    final id = params['id'] ?? '';
    final row =
        db.selectOne('SELECT * FROM upload_sessions WHERE id = ?', [id]);
    if (row == null) return errorJson(404, 'Upload not found');
    if (row['status'] != 'in_progress') {
      return errorJson(409, 'Upload is ${row['status']}');
    }

    final offset = asInt(request.headers['x-upload-offset'] ?? '0') ?? -1;
    if (offset < 0) {
      return errorJson(400, 'x-upload-offset must be a non-negative integer');
    }

    final received = asInt(row['received_bytes']) ?? 0;

    // A client may re-send a chunk after a network blip, so the exact case is
    // accepted. Anything else is rejected with the *expected* offset, which lets
    // the client correct itself instead of silently corrupting the file.
    if (offset != received) {
      return errorJson(409, 'Offset mismatch', extra: {'expected': received});
    }

    final partPath = p.join(config.uploadsRoot, '$id.part');
    final written = await _appendBodyToFile(request, partPath);

    if (written > maxChunkBytes) {
      return errorJson(413, 'Chunk too large');
    }

    final newReceived = received + written;
    db.run(
      "UPDATE upload_sessions SET received_bytes = ?, updated_at = datetime('now') WHERE id = ?",
      [newReceived, id],
    );

    return okJson(
        {'id': id, 'received': newReceived, 'total': row['total_bytes']});
  });

  router.post('/uploads/<id>/cancel', (request, params) async {
    final id = params['id'] ?? '';
    db.run(
        "UPDATE upload_sessions SET status = 'cancelled' WHERE id = ?", [id]);
    await removeQuietly(p.join(config.uploadsRoot, '$id.part'));
    return okJson({'ok': true});
  });

  /// Finalise: move into the library, probe, enrich from TMDB, publish.
  router.post('/uploads/<id>/complete', (request, params) async {
    final id = params['id'] ?? '';
    final session =
        db.selectOne('SELECT * FROM upload_sessions WHERE id = ?', [id]);
    if (session == null) return errorJson(404, 'Upload not found');

    final partPath = p.join(config.uploadsRoot, '$id.part');
    if (!File(partPath).existsSync()) {
      return errorJson(410, 'Upload data is gone');
    }

    final body = await readJsonBody(request);

    final rawTmdbId = body['tmdbId'];
    final tmdbId = (rawTmdbId == null || rawTmdbId.toString().trim().isEmpty)
        ? null
        : asInt(rawTmdbId);

    try {
      final movie = await ingestFile(
        IngestOptions(
          tempPath: partPath,
          originalFilename: session['filename'] as String,
          tmdbId: tmdbId,
          titleOverride: asString(body['title']),
          yearOverride: asInt(body['year']),
          overviewOverride: asString(body['overview']),
          log: (message) => stdout.writeln('[$id] $message'),
        ),
        database: db,
      );

      db.run(
        "UPDATE upload_sessions SET status = 'complete', updated_at = datetime('now') WHERE id = ?",
        [id],
      );

      return okJson(db.hydrateOne(movie));
    } on IngestException catch (err) {
      db.run(
        "UPDATE upload_sessions SET status = 'failed', error = ?, updated_at = datetime('now') WHERE id = ?",
        [err.message, id],
      );
      return errorJson(err.statusCode, err.message);
    } catch (err) {
      db.run(
        "UPDATE upload_sessions SET status = 'failed', error = ?, updated_at = datetime('now') WHERE id = ?",
        ['$err', id],
      );
      return errorJson(500, '$err');
    }
  });

  // ----------------------------------------------------- conversion queue

  router.post('/movies/<id>/convert', (request, params) {
    final id = params['id'] ?? '';
    final movieId = int.tryParse(id);
    if (movieId == null) return errorJson(404, 'Film not found');

    final movie = db.movieById(movieId);
    if (movie == null) return errorJson(404, 'Film not found');

    final active = db.selectOne(
      "SELECT 1 FROM conversion_jobs WHERE movie_id = ? AND status IN ('queued','running')",
      [movieId],
    );
    if (active != null) {
      return errorJson(409, 'This film is already queued for conversion');
    }

    final result = db.run(
      "INSERT INTO conversion_jobs (movie_id, status) VALUES (?, 'queued')",
      [movieId],
    );
    final jobId = result.lastInsertRowId;

    // Fire and forget. Deliberately one job at a time — conversion is CPU-bound
    // and the box may be shared, so it runs at a low nice level. The response
    // returns immediately; the dashboard polls /jobs.
    unawaited(_runConversion(
      db: db,
      config: config,
      jobId: jobId,
      movieId: movieId,
      slug: movie['slug'] as String,
      filePath: movie['file_path'] as String,
      runtimeSec: asInt(movie['runtime_sec']) ?? 0,
    ));

    return okJson({'jobId': jobId});
  });

  router.get('/jobs', (request, params) {
    return okJson(db.select('''
      SELECT j.*, m.title, m.poster_path FROM conversion_jobs j
      JOIN movies m ON m.id = j.movie_id ORDER BY j.created_at DESC LIMIT 50
    '''));
  });

  // --------------------------------------------------------------- carousel
  //
  // The home page hero is a slideshow of images uploaded here, not a featured
  // film. Slides are wide banners: whatever the admin supplies is centre-cropped
  // to CAROUSEL_SIZE, so a phone photo, a screenshot and a still all work.

  Map<String, dynamic>? carouselSlide(int id) =>
      db.selectOne('SELECT * FROM carousel_slides WHERE id = ?', [id]);

  /// Appends to the end of the running order.
  int nextSlideOrder() {
    final value = db.scalar(
        'SELECT COALESCE(MAX(sort_order), -1) AS n FROM carousel_slides');
    return (asInt(value) ?? -1) + 1;
  }

  router.get('/carousel', (request, params) {
    return okJson({
      'slides':
          db.select('SELECT * FROM carousel_slides ORDER BY sort_order, id'),
    });
  });

  // Add a slide. The body is the raw image file, matching the artwork route.
  router.post('/carousel', (request, params) async {
    Directory(config.uploadsRoot).createSync(recursive: true);
    final temp = p.join(config.uploadsRoot, 'carousel-${_uuid()}');

    try {
      final received = await _writeBodyToFile(request, temp);
      if (received == 0) return errorJson(400, 'The upload was empty');
      if (received > maxImageBytes) {
        return errorJson(413, 'That image is too large');
      }

      // Random filename rather than a slug: slides have no stable identity, and a
      // unique name is what makes the long /media cache safe to leave alone.
      final name = '${_uuid()}.jpg';
      final absolute = p.join(config.assetsRoot, 'carousel', name);
      Directory(p.dirname(absolute)).createSync(recursive: true);

      final succeeded =
          await ff.normalizeImage(temp, absolute, ff.CAROUSEL_SIZE);
      if (!succeeded) {
        await removeQuietly(absolute);
        return errorJson(
          400,
          'That file could not be read as an image. Use a JPEG, PNG or WebP.',
        );
      }

      final rawCaption = request.url.queryParameters['caption'] ?? '';
      final caption =
          rawCaption.length > 200 ? rawCaption.substring(0, 200) : rawCaption;

      final inserted = db.run(
        'INSERT INTO carousel_slides (path, caption, sort_order) VALUES (?, ?, ?)',
        ['carousel/$name', caption, nextSlideOrder()],
      );

      return jsonResponse(201, carouselSlide(inserted.lastInsertRowId));
    } finally {
      await removeQuietly(temp);
    }
  });

  // Caption and running order. Reordering is driven by the list UI.
  router.patch('/carousel/<id>', (request, params) async {
    final id = params['id'] ?? '';
    final slideId = int.tryParse(id);
    if (slideId == null) return errorJson(404, 'Slide not found');
    if (carouselSlide(slideId) == null) {
      return errorJson(404, 'Slide not found');
    }

    final body = await readJsonBody(request);

    if (body.containsKey('caption')) {
      final caption = asString(body['caption']) ?? '';
      db.run('UPDATE carousel_slides SET caption = ? WHERE id = ?', [
        caption.length > 200 ? caption.substring(0, 200) : caption,
        slideId,
      ]);
    }

    if (body.containsKey('sort_order')) {
      final order = asInt(body['sort_order']);
      if (order == null) return errorJson(400, 'sort_order must be an integer');
      db.run('UPDATE carousel_slides SET sort_order = ? WHERE id = ?',
          [order, slideId]);
    }

    return okJson(carouselSlide(slideId));
  });

  /// Applies a whole running order at once, so a reorder cannot half-fail.
  router.post('/carousel/reorder', (request, params) async {
    final body = await readJsonBody(request);
    final rawIds = body['ids'];
    if (rawIds is! List) return errorJson(400, 'ids must be an array');

    final clean =
        rawIds.map(asInt).whereType<int>().where((n) => n > 0).toList();

    db.transaction(() {
      for (var i = 0; i < clean.length; i++) {
        db.run('UPDATE carousel_slides SET sort_order = ? WHERE id = ?',
            [i, clean[i]]);
      }
    });

    return okJson({'ok': true});
  });

  router.delete('/carousel/<id>', (request, params) async {
    final id = params['id'] ?? '';
    final slideId = int.tryParse(id);
    if (slideId == null) return errorJson(404, 'Slide not found');

    final slide = carouselSlide(slideId);
    if (slide == null) return errorJson(404, 'Slide not found');

    // The path came out of our own database, but it is still a stored string —
    // keep the delete inside the asset root rather than trusting the column.
    final absolute = p.join(config.assetsRoot, slide['path'] as String);
    if (isInsideAssetsRoot(absolute)) await removeQuietly(absolute);

    db.run('DELETE FROM carousel_slides WHERE id = ?', [slideId]);
    return okJson({'ok': true});
  });

  // --------------------------------------------------------------- settings

  router.get('/settings', (request, params) {
    return okJson({
      'site_name': db.getSetting('site_name'),
      'accent': db.getSetting('accent'),
      'featured_movie_id': db.getSetting('featured_movie_id'),
      'allow_downloads': db.getSetting('allow_downloads'),
      'tmdbEnabled': tmdbEnabled(),
    });
  });

  router.put('/settings', (request, params) async {
    final body = await readJsonBody(request);

    for (final key in const [
      'site_name',
      'accent',
      'featured_movie_id',
      'allow_downloads'
    ]) {
      if (body.containsKey(key)) db.setSetting(key, asString(body[key]) ?? '');
    }

    // The site name and accent are shown on the public page, so a connected
    // dashboard should see the change without a reload.
    activity.broadcast();
    return okJson({'ok': true});
  });

  /// Files dropped into the inbox folder outside the browser.
  router.get('/inbox', (request, params) async {
    try {
      final entries = await Directory(config.inboxRoot).list().toList();
      final files = <Map<String, Object?>>[];

      for (final entry in entries) {
        if (entry is! File) continue;
        final name = p.basename(entry.path);
        if (name.startsWith('.')) continue;

        final stat = await entry.stat();
        files.add({
          'name': name,
          'bytes': stat.size,
          'suggestedTitle': titleFromFilename(name),
        });
      }

      return okJson({'path': config.inboxRoot, 'files': files});
    } on FileSystemException {
      return okJson({'path': config.inboxRoot, 'files': const <Object>[]});
    }
  });

  /// Import a file that was copied into the inbox rather than uploaded.
  router.post('/inbox/import', (request, params) async {
    final body = await readJsonBody(request);
    final name = asString(body['name']);
    if (name == null || name.isEmpty) return errorJson(400, 'name is required');

    final safeName = p.basename(name);
    final source = p.join(config.inboxRoot, safeName);
    if (!File(source).existsSync()) {
      return errorJson(404, 'File is not in the inbox');
    }

    final temp = p.join(
      config.uploadsRoot,
      'inbox-${_uuid()}${p.extension(safeName)}',
    );
    Directory(config.uploadsRoot).createSync(recursive: true);

    // Copy rather than move: ingest needs to move the file itself, and a failure
    // must leave the inbox file where the operator put it.
    await File(source).copy(temp);

    final rawTmdbId = body['tmdbId'];
    final tmdbId = (rawTmdbId == null || rawTmdbId.toString().trim().isEmpty)
        ? null
        : asInt(rawTmdbId);

    try {
      final movie = await ingestFile(
        IngestOptions(
          tempPath: temp,
          originalFilename: safeName,
          tmdbId: tmdbId,
          titleOverride: asString(body['title']),
          log: (message) => stdout.writeln('[inbox] $message'),
        ),
        database: db,
      );

      await removeQuietly(source);
      return okJson(db.hydrateOne(movie));
    } on IngestException catch (err) {
      await removeQuietly(temp);
      return errorJson(err.statusCode, err.message);
    } catch (err) {
      await removeQuietly(temp);
      return errorJson(500, '$err');
    }
  });

  router.post('/movies/<id>/genres', (request, params) async {
    final id = params['id'] ?? '';
    final movieId = int.tryParse(id);
    if (movieId == null) return errorJson(404, 'Film not found');

    final body = await readJsonBody(request);
    final genres = body['genres'];
    if (genres is! List) return errorJson(400, 'genres must be an array');

    db.setMovieGenres(movieId, genres.map((g) => g.toString()).toList());
    return okJson({'ok': true});
  });

  router.post('/movies/<id>/credits', (request, params) async {
    final id = params['id'] ?? '';
    final movieId = int.tryParse(id);
    if (movieId == null) return errorJson(404, 'Film not found');

    final body = await readJsonBody(request);
    final credits = body['credits'];
    if (credits is! List) return errorJson(400, 'credits must be an array');

    db.replaceCredits(
      movieId,
      credits.asMap().entries.map((entry) {
        final c = entry.value as Map<String, dynamic>;
        return <String, dynamic>{
          'name': asString(c['name']) ?? '',
          'character': c['character'],
          'role': c['role'] ?? 'actor',
          'photo_path': c['photo_path'],
          'order': asInt(c['billing_order']) ?? entry.key,
        };
      }).toList(),
    );

    return okJson({'ok': true});
  });

  /// Creates a metadata-only draft, for a film whose file arrives later.
  router.post('/movies', (request, params) async {
    final body = await readJsonBody(request);
    final title = asString(body['title']);
    if (title == null || title.isEmpty) {
      return errorJson(400, 'title is required');
    }

    final year = asInt(body['year']);
    final slug = slugify('$title ${year ?? ''}');

    if (db.selectOne('SELECT 1 FROM movies WHERE slug = ?', [slug]) != null) {
      return errorJson(409, 'A film with that title and year already exists');
    }

    final inserted = db.run(
      "INSERT INTO movies (slug, title, year, overview, file_path, status) "
      "VALUES (?, ?, ?, ?, '', 'draft')",
      [slug, title, year, asString(body['overview']) ?? ''],
    );

    return jsonResponse(201, {'id': inserted.lastInsertRowId, 'slug': slug});
  });
}

/// The admin auth gate, applied by the server bootstrap as middleware over the
/// whole `/api/admin` sub-tree.
///
/// Returns null when the request may proceed, or a 401 response when it may not.
/// Sign-in and sign-out are the only routes that work without a session — every
/// other admin route, including any added later, requires a valid signed cookie.
/// [subPath] is the path *below* `/api/admin`, so this compares against
/// `/login` rather than `/api/admin/login`. It is passed in rather than derived
/// from the request because shelf cannot express a request with a stripped path —
/// see [subPathOf] for why rebuilding one breaks the body stream.
Response? adminAuthGate(Request request, String subPath) {
  for (final open in _publicAdminPaths) {
    if (subPath == open || subPath == '$open/') return null;
  }

  if (isAdmin(request)) return null;
  return errorJson(401, 'Admin sign-in required');
}

String _clientIp(Request request) {
  final forwarded = request.headers['x-forwarded-for'];
  if (forwarded != null && forwarded.isNotEmpty) {
    return forwarded.split(',').first.trim();
  }
  return 'lan';
}

String _uuid() {
  final random = Random.secure();
  final bytes = List<int>.generate(16, (_) => random.nextInt(256));
  // RFC 4122 version 4 / variant 1, so ids are recognisable UUIDs anywhere they
  // are echoed back — the original used crypto.randomUUID().
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  final hex = bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
  return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-'
      '${hex.substring(16, 20)}-${hex.substring(20)}';
}

/// Streams a request body to [path], returning the number of bytes written.
///
/// Written incrementally rather than buffered: a 64 MB chunk must not become a
/// 64 MB allocation, and the same helper backs both the resumable upload path
/// and the raw image uploads. The caller checks the returned size against the
/// limit it cares about, so this stays a single streaming primitive.
Future<int> _writeBodyToFile(Request request, String path) async {
  final sink = File(path).openWrite();
  var written = 0;
  try {
    await for (final chunk in request.read()) {
      written += chunk.length;
      sink.add(chunk);
    }
  } finally {
    await sink.flush();
    await sink.close();
  }
  return written;
}

/// Appends a request body to [path].
Future<int> _appendBodyToFile(Request request, String path) async {
  final sink = File(path).openWrite(mode: FileMode.append);
  var written = 0;
  try {
    await for (final chunk in request.read()) {
      written += chunk.length;
      sink.add(chunk);
    }
  } finally {
    await sink.flush();
    await sink.close();
  }
  return written;
}

/// Runs one conversion job to completion, updating its progress row.
///
/// Extracted from the route so the fire-and-forget closure cannot capture
/// request-scoped state, and so a failure always clears the job rather than
/// leaving it `running` forever.
Future<void> _runConversion({
  required MediaDatabase db,
  required AppConfig config,
  required int jobId,
  required int movieId,
  required String slug,
  required String filePath,
  required int runtimeSec,
}) async {
  final sourcePath = p.join(config.mediaRoot, filePath);
  final targetName = '$slug-web.mp4';
  final targetPath = p.join(config.mediaRoot, targetName);

  db.run(
    "UPDATE conversion_jobs SET status = 'running', updated_at = datetime('now') WHERE id = ?",
    [jobId],
  );

  try {
    var probedDuration = 0.0;
    try {
      probedDuration = (await ff.probe(sourcePath)).durationSec;
    } catch (_) {
      probedDuration = 0;
    }

    await ff.convertToWebMp4(
      sourcePath,
      targetPath,
      durationSec: probedDuration,
      onProgress: (percent, _) {
        db.run(
          "UPDATE conversion_jobs SET progress = ?, updated_at = datetime('now') WHERE id = ?",
          [percent, jobId],
        );
      },
    );

    final stat = await File(targetPath).stat();

    db.run('''
      UPDATE movies SET file_path = ?, file_bytes = ?, browser_safe = 1,
      needs_conversion = 0, video_codec = 'h264', audio_codec = 'aac',
      runtime_sec = COALESCE(NULLIF(runtime_sec,0), ?), updated_at = datetime('now')
      WHERE id = ?
    ''', [
      targetName,
      stat.size,
      probedDuration.round() > 0 ? probedDuration.round() : runtimeSec,
      movieId
    ]);

    db.run(
      "UPDATE conversion_jobs SET status = 'done', progress = 100, updated_at = datetime('now') WHERE id = ?",
      [jobId],
    );

    // The original is removed only after the replacement is in place and the
    // record points at it.
    await removeQuietly(sourcePath);
  } catch (err) {
    db.run(
      "UPDATE conversion_jobs SET status = 'failed', message = ?, updated_at = datetime('now') WHERE id = ?",
      ['$err', jobId],
    );
    await removeQuietly(targetPath);
  }
}
