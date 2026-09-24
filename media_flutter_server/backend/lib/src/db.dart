import 'dart:io';

import 'package:path/path.dart' as p;
import 'package:sqlite3/sqlite3.dart';

import 'config.dart';

/// The schema, created idempotently at startup.
///
/// Byte-for-byte the same tables, columns, constraints and indexes as the
/// original Node service, so an existing `media.db` can be opened by either
/// implementation — that is a hard requirement for a drop-in replacement.
const String schemaSql = '''
CREATE TABLE IF NOT EXISTS movies (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  slug            TEXT NOT NULL UNIQUE,
  tmdb_id         INTEGER,
  title           TEXT NOT NULL,
  original_title  TEXT DEFAULT '',
  year            INTEGER,
  release_date    TEXT,
  runtime_sec     INTEGER DEFAULT 0,
  overview        TEXT DEFAULT '',
  tagline         TEXT DEFAULT '',
  director        TEXT,
  country         TEXT DEFAULT '',
  language        TEXT DEFAULT '',
  content_rating  TEXT,

  rating          REAL DEFAULT 0,
  poster_path     TEXT,
  backdrop_path   TEXT,
  trailer_url     TEXT,

  file_path       TEXT NOT NULL,
  file_bytes      INTEGER DEFAULT 0,
  width           INTEGER DEFAULT 0,
  height          INTEGER DEFAULT 0,
  video_codec     TEXT DEFAULT '',
  audio_codec     TEXT DEFAULT '',
  bitrate         INTEGER DEFAULT 0,
  browser_safe    INTEGER DEFAULT 1,
  needs_conversion INTEGER DEFAULT 0,

  status          TEXT NOT NULL DEFAULT 'published',
  is_featured     INTEGER DEFAULT 0,
  view_count      INTEGER DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_movies_status  ON movies(status);
CREATE INDEX IF NOT EXISTS idx_movies_slug    ON movies(slug);
CREATE INDEX IF NOT EXISTS idx_movies_created ON movies(created_at DESC);

CREATE TABLE IF NOT EXISTS genres (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS movie_genres (
  movie_id INTEGER NOT NULL REFERENCES movies(id) ON DELETE CASCADE,
  genre_id INTEGER NOT NULL REFERENCES genres(id) ON DELETE CASCADE,
  PRIMARY KEY (movie_id, genre_id)
);

CREATE TABLE IF NOT EXISTS credits (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  movie_id     INTEGER NOT NULL REFERENCES movies(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  character    TEXT,
  role         TEXT NOT NULL DEFAULT 'actor',
  photo_path   TEXT,
  billing_order INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_credits_movie ON credits(movie_id);

CREATE TABLE IF NOT EXISTS playback_progress (
  device_key    TEXT NOT NULL,
  movie_id      INTEGER NOT NULL REFERENCES movies(id) ON DELETE CASCADE,
  position_sec  REAL NOT NULL DEFAULT 0,
  duration_sec  REAL NOT NULL DEFAULT 0,
  completed     INTEGER NOT NULL DEFAULT 0,
  updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (device_key, movie_id)
);
CREATE INDEX IF NOT EXISTS idx_progress_device ON playback_progress(device_key, updated_at DESC);

CREATE TABLE IF NOT EXISTS watchlist (
  device_key TEXT NOT NULL,
  movie_id   INTEGER NOT NULL REFERENCES movies(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (device_key, movie_id)
);

CREATE TABLE IF NOT EXISTS upload_sessions (
  id             TEXT PRIMARY KEY,
  filename       TEXT NOT NULL,
  total_bytes    INTEGER NOT NULL DEFAULT 0,
  received_bytes INTEGER NOT NULL DEFAULT 0,
  status         TEXT NOT NULL DEFAULT 'in_progress',
  error          TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS conversion_jobs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  movie_id    INTEGER NOT NULL REFERENCES movies(id) ON DELETE CASCADE,
  status      TEXT NOT NULL DEFAULT 'queued',
  progress    REAL NOT NULL DEFAULT 0,
  message     TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Slides for the home page carousel. Uploaded from the admin panel; the home
-- page hero is built from these rather than from a featured film.
CREATE TABLE IF NOT EXISTS carousel_slides (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  path        TEXT NOT NULL,
  caption     TEXT NOT NULL DEFAULT '',
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_carousel_order ON carousel_slides(sort_order, id);
''';

/// A film as stored, already shaped for JSON output.
typedef MovieRow = Map<String, dynamic>;

/// One cast or crew entry.
typedef CreditRow = Map<String, dynamic>;

/// A carousel slide.
typedef SlideRow = Map<String, dynamic>;

/// The database.
///
/// Synchronous by design: `package:sqlite3` is the Dart counterpart of
/// better-sqlite3, and the original chose it precisely because it is synchronous
/// and dependency-light. The workload is one writer and many readers on one
/// machine with a few thousand rows, so blocking on a microsecond-scale write is
/// cheaper than the machinery needed to avoid it.
///
/// WAL is enabled, so a reader is never blocked by the writer.
class MediaDatabase {
  MediaDatabase._(this._db);

  final Database _db;

  static MediaDatabase? _instance;

  /// Opens (and migrates) the database described by [AppConfig.instance].
  ///
  /// The parent directory is created first: `sqlite3_open` will not create it,
  /// and a fresh Docker volume has none. The original hit exactly this as
  /// "Cannot open database because the directory does not exist".
  static MediaDatabase instance() {
    final existing = _instance;
    if (existing != null) return existing;

    final config = AppConfig.instance;
    Directory(p.dirname(config.dbPath)).createSync(recursive: true);

    final db = sqlite3.open(config.dbPath);

    // WAL lets readers run while a writer holds the lock — important because the
    // admin writes while several people are browsing and streaming.
    db.execute('PRAGMA journal_mode = WAL');
    db.execute('PRAGMA foreign_keys = ON');
    db.execute('PRAGMA busy_timeout = 5000');

    final instance = MediaDatabase._(db);
    _instance = instance;
    return instance;
  }

  /// Injects a pre-opened database. Used by tests.
  static MediaDatabase forTest(Database db) => MediaDatabase._(db);

  /// The underlying handle, for callers that need to run their own SQL.
  Database get raw => _db;

  /// Creates the schema and seeds default settings.
  ///
  /// Idempotent: every statement is `IF NOT EXISTS` and settings are inserted
  /// with `OR IGNORE`, so restarting never overwrites what the owner configured.
  void migrate() {
    _db.execute(schemaSql);

    final defaults = <String, String>{
      'site_name': AppConfig.instance.siteName,
      'accent': 'amber',
      'featured_movie_id': '',
      'allow_downloads': 'false',
    };

    final insert = _db
        .prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
    try {
      for (final entry in defaults.entries) {
        insert.execute([entry.key, entry.value]);
      }
    } finally {
      insert.close();
    }
  }

  void close() {
    _db.close();
    _instance = null;
  }

  // ------------------------------------------------------------ row helpers

  /// Runs a SELECT and returns every row as a JSON-ready map.
  List<Map<String, dynamic>> select(String sql,
      [List<Object?> params = const []]) {
    final stmt = _db.prepare(sql);
    try {
      return _rowsToMaps(stmt.select(params));
    } finally {
      stmt.close();
    }
  }

  /// Runs a SELECT and returns the first row, or null.
  Map<String, dynamic>? selectOne(String sql,
      [List<Object?> params = const []]) {
    final rows = select(sql, params);
    return rows.isEmpty ? null : rows.first;
  }

  /// Runs a SELECT and returns the first column of the first row, or null.
  Object? scalar(String sql, [List<Object?> params = const []]) {
    final row = selectOne(sql, params);
    if (row == null || row.isEmpty) return null;
    return row.values.first;
  }

  /// Runs a COUNT-style query and coerces the result to an int.
  int count(String sql, [List<Object?> params = const []]) {
    final value = scalar(sql, params);
    if (value is int) return value;
    if (value is num) return value.toInt();
    return 0;
  }

  /// Runs an INSERT/UPDATE/DELETE. Returns the number of affected rows and, for
  /// inserts, the new rowid.
  WriteResult run(String sql, [List<Object?> params = const []]) {
    final stmt = _db.prepare(sql);
    try {
      stmt.execute(params);
      return WriteResult(
          changes: _db.updatedRows, lastInsertRowId: _db.lastInsertRowId);
    } finally {
      stmt.close();
    }
  }

  /// Runs [action] inside a transaction, rolling back on any exception.
  T transaction<T>(T Function() action) {
    _db.execute('BEGIN');
    try {
      final result = action();
      _db.execute('COMMIT');
      return result;
    } catch (_) {
      _db.execute('ROLLBACK');
      rethrow;
    }
  }

  static List<Map<String, dynamic>> _rowsToMaps(ResultSet resultSet) {
    final out = <Map<String, dynamic>>[];
    for (final row in resultSet) {
      final map = <String, dynamic>{};
      // `row.values` is positional and aligns with the result columns.
      final values = row.values;
      for (var i = 0; i < resultSet.columnNames.length; i++) {
        map[resultSet.columnNames[i]] = values[i];
      }
      out.add(map);
    }
    return out;
  }

  // -------------------------------------------------------------- hydration

  /// Attaches genres and credits to a batch of films.
  ///
  /// Two queries for the whole batch rather than two per film — with 40 films in
  /// a grid that is the difference between 3 queries and 81.
  List<Map<String, dynamic>> hydrate(List<Map<String, dynamic>> movies) {
    if (movies.isEmpty) return [];

    final ids = movies.map((m) => m['id'] as int).toList();
    final placeholders = List.filled(ids.length, '?').join(',');

    final genreRows = select('''
      SELECT mg.movie_id, g.name FROM movie_genres mg
      JOIN genres g ON g.id = mg.genre_id
      WHERE mg.movie_id IN ($placeholders)
      ORDER BY g.name
    ''', ids);

    final creditRows = select(
      'SELECT * FROM credits WHERE movie_id IN ($placeholders) ORDER BY billing_order',
      ids,
    );

    final genresByMovie = <int, List<String>>{};
    for (final row in genreRows) {
      genresByMovie
          .putIfAbsent(row['movie_id'] as int, () => <String>[])
          .add(row['name'] as String);
    }

    final creditsByMovie = <int, List<CreditRow>>{};
    for (final row in creditRows) {
      creditsByMovie
          .putIfAbsent(row['movie_id'] as int, () => <CreditRow>[])
          .add(row);
    }

    return movies
        .map((m) => <String, dynamic>{
              ...m,
              'genres': genresByMovie[m['id'] as int] ?? const <String>[],
              'credits': creditsByMovie[m['id'] as int] ?? const <CreditRow>[],
            })
        .toList();
  }

  /// Hydrates a single film, or returns null when it does not exist.
  Map<String, dynamic>? hydrateOne(Map<String, dynamic>? movie) {
    if (movie == null) return null;
    return hydrate([movie]).first;
  }

  // --------------------------------------------------------------- settings

  String? getSetting(String key) {
    final row = selectOne('SELECT value FROM settings WHERE key = ?', [key]);
    return row?['value'] as String?;
  }

  /// Upsert. Used by the settings endpoint and by "feature this film".
  void setSetting(String key, String value) {
    run(
      'INSERT INTO settings (key, value) VALUES (?, ?) '
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      [key, value],
    );
  }

  /// Convenience reader for boolean-ish settings stored as text.
  bool getBoolSetting(String key) => getSetting(key) == 'true';

  // ----------------------------------------------------------------- genres

  /// Returns the id of [name], creating the genre if it is new.
  int ensureGenre(String name) {
    final slug = name
        .toLowerCase()
        .replaceAll(RegExp(r'[^a-z0-9]+'), '-')
        .replaceAll(RegExp(r'^-+|-+$'), '');
    run('INSERT OR IGNORE INTO genres (name, slug) VALUES (?, ?)',
        [name, slug]);
    final row = selectOne('SELECT id FROM genres WHERE name = ?', [name]);
    return row!['id'] as int;
  }

  /// Replaces a film's genres wholesale, which is what the editor sends.
  void setMovieGenres(int movieId, List<String> genres) {
    run('DELETE FROM movie_genres WHERE movie_id = ?', [movieId]);

    for (final genre in genres) {
      final trimmed = genre.trim();
      if (trimmed.isEmpty) continue;
      run('INSERT OR IGNORE INTO movie_genres (movie_id, genre_id) VALUES (?, ?)',
          [movieId, ensureGenre(trimmed)]);
    }
  }

  /// Replaces a film's cast and crew wholesale.
  ///
  /// [credits] entries are `{name, character, role, photo_path, order}`; the
  /// role is validated against the same allow-list as the original so a typo
  /// cannot create a new category.
  void replaceCredits(int movieId, List<Map<String, dynamic>> credits) {
    run('DELETE FROM credits WHERE movie_id = ?', [movieId]);

    const allowedRoles = {'actor', 'actress', 'director', 'writer'};

    for (final credit in credits) {
      final name = (credit['name'] as String? ?? '').trim();
      if (name.isEmpty) continue;

      final role = credit['role'] as String? ?? 'actor';
      run(
        'INSERT INTO credits (movie_id, name, character, role, photo_path, billing_order) '
        'VALUES (?, ?, ?, ?, ?, ?)',
        [
          movieId,
          name,
          credit['character'],
          allowedRoles.contains(role) ? role : 'actor',
          credit['photo_path'],
          credit['order'] ?? 0,
        ],
      );
    }
  }

  // ---------------------------------------------------------------- lookups

  /// Fetches a film by id, deleted ones included — admin paths need those.
  MovieRow? movieById(int id) =>
      selectOne('SELECT * FROM movies WHERE id = ?', [id]);

  /// Fetches a published, non-deleted film by slug — the public read path.
  MovieRow? publicMovieBySlug(String slug) => selectOne(
        "SELECT * FROM movies WHERE slug = ? AND status = 'published' AND deleted_at IS NULL",
        [slug],
      );

  /// The public visibility rule, qualified for a query that aliases `movies`.
  ///
  /// A function rather than a string constant so callers cannot accidentally
  /// produce a double-prefixed column like `m.m.status`.
  static String publicMovieWhere(String alias) =>
      "$alias.status = 'published' AND $alias.deleted_at IS NULL";

  /// The same rule unqualified.
  static const String publicMovie =
      "status = 'published' AND deleted_at IS NULL";
}

/// Result of a write statement.
class WriteResult {
  const WriteResult({required this.changes, required this.lastInsertRowId});

  final int changes;
  final int lastInsertRowId;
}
