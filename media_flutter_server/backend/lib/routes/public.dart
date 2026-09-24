import '../api_router.dart';
import '../src/activity.dart';
import '../src/db.dart';
import '../src/http.dart';
import '../src/tmdb.dart';

/// Device keys are opaque random ids minted in the viewer's browser. Validating
/// the shape here means a malformed key is rejected as a 400 instead of becoming
/// a table scan for a string that cannot exist.
final RegExp _deviceKeyPattern = RegExp(r'^[A-Za-z0-9_-]{8,64}$');

String? _requireDeviceKey(Object? value) {
  if (value is! String) return null;
  return _deviceKeyPattern.hasMatch(value) ? value : null;
}

/// Registers every public (unauthenticated) endpoint under `/api`.
///
/// These are the routes a LAN viewer hits. There is no login on this surface by
/// design — see the project brief — so nothing here may read or write anything
/// that identifies a person.
void registerPublicRoutes(
  ApiRouter router, {
  required MediaDatabase db,
  required ActivityRegistry activity,
}) {
  /// Only ever expose published, non-deleted films to the public API.
  const publicMovie = MediaDatabase.publicMovie;

  /// The same rule, qualified for a query that joins another table.
  ///
  /// A function rather than string-patching [publicMovie], so a joined query
  /// cannot produce a double-prefixed column like `m.m.status`.
  String publicMovieFor(String alias) => MediaDatabase.publicMovieWhere(alias);

  // ------------------------------------------------------------------ meta

  router.get('/health', (request, params) async {
    return okJson({
      'status': 'ok',
      'time': DateTime.now().toUtc().toIso8601String(),
    });
  });

  router.get('/config', (request, params) async {
    return okJson({
      'siteName': db.getSetting('site_name') ?? 'Amber Cinema',
      'accent': db.getSetting('accent') ?? 'amber',
      'tmdbEnabled': tmdbEnabled(),
      'allowDownloads': db.getSetting('allow_downloads') == 'true',
    });
  });

  // -------------------------------------------------------------- carousel
  //
  // Home page slides, uploaded from the admin panel. Public because they are
  // page decoration: anyone who can see the home page can see the images.
  router.get('/carousel', (request, params) async {
    return okJson({
      'slides':
          db.select('SELECT * FROM carousel_slides ORDER BY sort_order, id'),
    });
  });

  // --------------------------------------------------------------- library

  router.get('/movies', (request, params) async {
    final q = request.url.queryParameters;

    final where = <String>[publicMovie];
    final args = <Object?>[];

    final search = q['q'];
    if (search != null && search.isNotEmpty) {
      where.add('(title LIKE ? OR original_title LIKE ? OR overview LIKE ?)');
      args.addAll(['%$search%', '%$search%', '%$search%']);
    }

    final year = asInt(q['year']);
    if (year != null) {
      where.add('year = ?');
      args.add(year);
    }

    final genre = q['genre'];
    if (genre != null && genre.isNotEmpty) {
      where.add(
        'id IN (SELECT mg.movie_id FROM movie_genres mg '
        'JOIN genres g ON g.id = mg.genre_id WHERE g.slug = ?)',
      );
      args.add(genre);
    }

    const sorts = <String, String>{
      'recent': 'created_at DESC',
      'title': 'title COLLATE NOCASE ASC',
      'year': 'year DESC',
      'rating': 'rating DESC',
      'popular': 'view_count DESC',
    };
    final orderBy = sorts[q['sort']] ?? sorts['recent']!;

    // Clamped server-side: an unbounded limit is how one request reads the whole
    // library into memory.
    final requestedLimit = asInt(q['limit']) ?? 40;
    final limit =
        requestedLimit > 100 ? 100 : (requestedLimit < 1 ? 1 : requestedLimit);
    // Parsed once. Calling asInt twice with a `!` on the second call is a
    // latent null-check crash, because nothing guarantees the two calls
    // agree.
    final requestedPage = asInt(q['page']) ?? 1;
    final page = requestedPage < 1 ? 1 : requestedPage;
    final offset = (page - 1) * limit;

    final total = db.count(
      'SELECT COUNT(*) AS n FROM movies WHERE ${where.join(' AND ')}',
      args,
    );

    final rows = db.select(
      'SELECT * FROM movies WHERE ${where.join(' AND ')} '
      'ORDER BY $orderBy LIMIT ? OFFSET ?',
      [...args, limit, offset],
    );

    return okJson({
      'total': total,
      'page': page,
      'limit': limit,
      'movies': db.hydrate(rows),
    });
  });

  /// Resolves a list of film ids to film records.
  ///
  /// "Continue watching" needs this because the list of films a viewer is part
  /// way through lives in their browser, not here. The client sends the ids it
  /// already holds and gets the records back — the server stores nothing about
  /// the viewer and learns only which ids were asked for in this one request.
  ///
  /// Registered before `/movies/<slug>` so the static path is not swallowed.
  router.get('/movies/lookup', (request, params) async {
    final raw = request.url.queryParameters['ids'] ?? '';

    final ids = raw
        .split(',')
        .map((n) => int.tryParse(n.trim()))
        .whereType<int>()
        .where((n) => n > 0)
        .take(100)
        .toList();

    if (ids.isEmpty) return okJson({'movies': const <Object>[]});

    final placeholders = List.filled(ids.length, '?').join(',');
    final rows = db.select(
      'SELECT * FROM movies WHERE id IN ($placeholders) AND $publicMovie',
      ids,
    );

    return okJson({'movies': db.hydrate(rows)});
  });

  router.get('/movies/<slug>', (request, params) async {
    final movie = db.publicMovieBySlug(params['slug'] ?? '');
    if (movie == null) return errorJson(404, 'Film not found');
    return okJson(db.hydrateOne(movie));
  });

  router.get('/movies/<slug>/similar', (request, params) async {
    final movie = db.publicMovieBySlug(params['slug'] ?? '');
    if (movie == null) return errorJson(404, 'Film not found');

    // Same genre, excluding itself; falls back to "recently added" when the genre
    // data is too sparse to produce a meaningful set.
    final rows = db.select('''
      SELECT DISTINCT m.* FROM movies m
      JOIN movie_genres mg ON mg.movie_id = m.id
      WHERE ${publicMovieFor('m')} AND m.id != ?
        AND mg.genre_id IN (SELECT genre_id FROM movie_genres WHERE movie_id = ?)
      ORDER BY m.rating DESC LIMIT 12
    ''', [movie['id'], movie['id']]);

    if (rows.isNotEmpty) return okJson(db.hydrate(rows));

    final fallback = db.select(
      'SELECT * FROM movies WHERE $publicMovie AND id != ? '
      'ORDER BY created_at DESC LIMIT 12',
      [movie['id']],
    );
    return okJson(db.hydrate(fallback));
  });

  router.get('/genres', (request, params) async {
    return okJson(db.select('''
      SELECT g.id, g.name, g.slug, COUNT(mg.movie_id) AS count
      FROM genres g
      JOIN movie_genres mg ON mg.genre_id = g.id
      JOIN movies m ON m.id = mg.movie_id AND ${publicMovieFor('m')}
      GROUP BY g.id ORDER BY g.name
    '''));
  });

  router.get('/stats/public', (request, params) async {
    final movies =
        db.count('SELECT COUNT(*) AS n FROM movies WHERE $publicMovie');
    final genres = db.count('SELECT COUNT(*) AS n FROM genres');
    final runtimeSeconds = db.scalar(
            'SELECT COALESCE(SUM(runtime_sec),0) AS s FROM movies WHERE $publicMovie') ??
        0;

    return okJson({
      'movies': movies,
      'genres': genres,
      'hours': ((runtimeSeconds as num) / 3600).round(),
    });
  });

  // ------------------------------------------------------------- view count
  //
  // Watch progress is NOT stored here. Where a viewer got to in a film lives only
  // in their browser. There are no accounts, and this server deliberately keeps no
  // per-viewer history: it cannot say who watched what, or how far they got.
  //
  // What remains is an aggregate popularity counter for the admin dashboard. It
  // records that a film was played, never by whom.
  router.post('/movies/<id>/viewed', (request, params) async {
    final movieId = int.tryParse(params['id'] ?? '');
    if (movieId == null || movieId <= 0) {
      return errorJson(400, 'Invalid movie id');
    }

    final result = db.run(
      'UPDATE movies SET view_count = view_count + 1 WHERE id = ? AND $publicMovie',
      [movieId],
    );
    if (result.changes == 0) return errorJson(404, 'Film not found');

    return okJson({'ok': true});
  });

  // -------------------------------------------------------------- watchlist

  router.get('/watchlist/<deviceKey>', (request, params) async {
    final key = _requireDeviceKey(params['deviceKey']);
    if (key == null) return errorJson(400, 'Invalid device key');

    final rows = db.select('''
      SELECT m.* FROM watchlist w JOIN movies m ON m.id = w.movie_id
      WHERE w.device_key = ? AND m.deleted_at IS NULL
      ORDER BY w.created_at DESC
    ''', [key]);

    return okJson({'movies': db.hydrate(rows)});
  });

  router.post('/watchlist', (request, params) async {
    final body = await decodeJsonBody(request);
    final key = _requireDeviceKey(body['deviceKey']);
    if (key == null) return errorJson(400, 'Invalid device key');

    final movieId = asInt(body['movieId']);
    if (movieId == null) return errorJson(400, 'Invalid film id');

    if (body['action'] == 'remove') {
      db.run('DELETE FROM watchlist WHERE device_key = ? AND movie_id = ?',
          [key, movieId]);
    } else {
      db.run(
        'INSERT OR IGNORE INTO watchlist (device_key, movie_id) VALUES (?, ?)',
        [key, movieId],
      );
    }
    return okJson({'ok': true});
  });

  // ---------------------------------------------------- presence (for stats)

  router.post('/presence', (request, params) async {
    final body = await decodeJsonBody(request);
    final key = _requireDeviceKey(body['deviceKey']);
    if (key == null) return errorJson(400, 'Invalid device key');

    if (asBool(body['leave']) == true) {
      activity.detach(key);
    } else {
      final movieId = asInt(body['movieId']);
      if (movieId != null) {
        final movie =
            db.selectOne('SELECT title FROM movies WHERE id = ?', [movieId]);
        if (movie != null) {
          activity.touch(key, movieId, movie['title'] as String);
        }
      }
    }

    return okJson({'ok': true, 'viewers': activity.snapshot()['count']});
  });
}
