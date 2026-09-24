import 'dart:io';

import 'package:path/path.dart' as p;

/// Reads a string from the environment, treating both "unset" and "empty" as
/// "use the fallback".
String _env(String name, String fallback) {
  final v = Platform.environment[name];
  return (v == null || v.isEmpty) ? fallback : v;
}

/// Resolved, absolute location for every path the server touches.
///
/// This is the Dart counterpart of the original `server/config.ts`: the same
/// environment variable names, the same defaults, and the same derived paths —
/// so an existing `.env` and an existing `docker-compose.yml` keep working
/// unchanged.
///
/// It is a singleton (`AppConfig.instance`) because the orchestration layer
/// (`_orchestrator.dart`) wires shared runtime objects such as the database and
/// the activity registry together. It is fully testable: [AppConfig.overrideForTest]
/// swaps in a throwaway configuration, and [AppConfig.resetForTest] puts the
/// environment-driven one back.
class AppConfig {
  AppConfig._({
    required this.port,
    required this.host,
    required this.mediaRoot,
    required this.inboxRoot,
    required this.cacheRoot,
    required this.dbPath,
    required this.assetsRoot,
    required this.uploadsRoot,
    required this.webRoot,
    required this.siteName,
    required this.adminPassword,
    required this.sessionSecret,
    required this.tmdbApiKey,
    required this.niceLevel,
    required this.freeSpaceReserveBytes,
  });

  /// Builds a configuration from the process environment.
  ///
  /// Every path is resolved against the current working directory so that the
  /// Docker layout (`WORKDIR /app`) and a local `dart run` behave identically.
  factory AppConfig.fromEnvironment() {
    final cwd = Directory.current.path;

    final dbPath = _env('DB_PATH', p.join(cwd, 'data', 'media.db'));
    final cacheRoot = p.absolute(_env('CACHE_ROOT', p.join(cwd, 'cache')));

    return AppConfig._(
      port: int.tryParse(_env('PORT', '8080')) ?? 8080,
      host: _env('HOST', '0.0.0.0'),
      mediaRoot: p.absolute(_env('MEDIA_ROOT', p.join(cwd, 'media'))),
      inboxRoot: p.absolute(_env('INBOX_ROOT', p.join(cwd, 'inbox'))),
      cacheRoot: cacheRoot,
      dbPath: dbPath,
      // Served at /media — posters, backdrops, filmstrips. Never uploads.
      assetsRoot: p.join(cacheRoot, 'assets'),
      // In-progress resumable uploads. Deliberately outside anything we serve,
      // and beside the database rather than beside the media so that a failed
      // upload cannot masquerade as a library film.
      uploadsRoot: p.join(p.dirname(dbPath), 'uploads'),
      // The built Flutter Web app. Overridable because the runtime image keeps
      // it beside the compiled bundle at /app/web rather than under the working
      // directory, and a container should not have to guess.
      webRoot: p.absolute(_env('WEB_ROOT', p.join(cwd, 'web'))),
      siteName: _env('SITE_NAME', 'Amber Cinema'),
      adminPassword: _env('ADMIN_PASSWORD', 'changeme'),
      sessionSecret: _env('SESSION_SECRET', 'dev-only-secret-change-me'),
      tmdbApiKey: _env('TMDB_API_KEY', ''),
      niceLevel: int.tryParse(_env('NICE_LEVEL', '10')) ?? 10,
      // Keep this much free on the media disk before refusing new uploads.
      freeSpaceReserveBytes: 5 * 1024 * 1024 * 1024,
    );
  }

  static AppConfig? _instance;

  /// The process-wide configuration.
  static AppConfig get instance => _instance ??= AppConfig.fromEnvironment();

  /// Swap in a configuration for tests. Returns the previous value.
  static AppConfig? overrideForTest(AppConfig config) {
    final previous = _instance;
    _instance = config;
    return previous;
  }

  /// Drop any test override and fall back to the environment.
  static void resetForTest() => _instance = null;

  final int port;
  final String host;

  /// Where finished films live. Every stored `movies.file_path` is relative to
  /// this, and nothing outside it is ever served or deleted.
  final String mediaRoot;

  /// Watch folder for bulk imports: files copied here can be imported without
  /// going through the browser uploader.
  final String inboxRoot;

  /// Root of the served asset tree (posters, backdrops, people, carousel).
  final String cacheRoot;

  /// Absolute path of the SQLite database file.
  final String dbPath;

  /// `cacheRoot/assets` — what the `/media` route serves.
  final String assetsRoot;

  /// `<db dir>/uploads` — `.part` files for in-flight resumable uploads.
  final String uploadsRoot;

  final String siteName;
  final String adminPassword;
  final String sessionSecret;
  final String tmdbApiKey;

  /// `nice` level applied to background conversions so that a transcode can
  /// never starve playback on the four-core Pi.
  final int niceLevel;

  final int freeSpaceReserveBytes;

  /// Alias kept for readability at call sites that talk about the database.
  String get databasePath => dbPath;

  /// The built Flutter Web app: `index.html`, `main.dart.js`, `assets/`.
  ///
  /// Served at `/`, with every unmatched GET falling back to `index.html` so a
  /// deep link such as `/admin/library` survives a page refresh.
  final String webRoot;

  /// Alias for [assetsRoot].
  String get mediaAssetsRoot => assetsRoot;

  /// Alias for [mediaRoot]; the films themselves.
  String get libraryRoot => mediaRoot;

  /// True when a TMDB credential is present. Note that a credential being
  /// present does not mean the *image* host is reachable — see `tmdb.dart`.
  bool get tmdbConfigured => tmdbApiKey.trim().isNotEmpty;

  /// Compares two paths for equality after normalising them, which is how the
  /// root-escape checks in [resolveMediaPath] decide whether a candidate is
  /// inside the media tree.
  bool isInsideMediaRoot(String absolute) {
    final root = p.normalize(p.absolute(mediaRoot));
    final candidate = p.normalize(p.absolute(absolute));
    if (candidate == root) return true;
    return p.isWithin(root, candidate);
  }

  /// Warn loudly about unsafe defaults rather than silently running insecurely.
  List<String> auditConfig() {
    final warnings = <String>[];
    if (adminPassword == 'changeme') {
      warnings.add(
          "ADMIN_PASSWORD is still the default 'changeme' — set a real one in .env");
    }
    if (sessionSecret == 'dev-only-secret-change-me') {
      warnings.add(
          'SESSION_SECRET is the development default — generate one with: openssl rand -hex 32');
    }
    if (tmdbApiKey.isEmpty) {
      warnings.add(
          'TMDB_API_KEY is not set — TMDB auto-fill is disabled, add films manually');
    }
    return warnings;
  }

  /// Creates every directory the server writes to.
  ///
  /// Called before the database is opened: `package:sqlite3` will not create a
  /// missing parent directory, and a fresh Docker volume has none — the original
  /// hit exactly this as "Cannot open database because the directory does not
  /// exist" on first boot.
  void ensureDirectories() {
    final dirs = <String>[
      mediaRoot,
      inboxRoot,
      p.dirname(dbPath),
      assetsRoot,
      p.join(assetsRoot, 'posters'),
      p.join(assetsRoot, 'backdrops'),
      p.join(assetsRoot, 'sprites'),
      p.join(assetsRoot, 'people'),
      p.join(assetsRoot, 'carousel'),
      uploadsRoot,
    ];

    for (final dir in dirs) {
      if (dir.isEmpty) continue;
      Directory(dir).createSync(recursive: true);
    }
  }

  @override
  String toString() =>
      'AppConfig(host: $host, port: $port, media: $mediaRoot, db: $dbPath)';
}
