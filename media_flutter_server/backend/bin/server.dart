import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:shelf/shelf.dart';
import 'package:shelf/shelf_io.dart' as shelf_io;
import 'package:shelf_static/shelf_static.dart';

import 'package:media_flutter_backend/api_router.dart';

import 'package:media_flutter_backend/routes/admin.dart' as admin_routes;
import 'package:media_flutter_backend/routes/public.dart' as public_routes;
import 'package:media_flutter_backend/routes/stream.dart' as stream_routes;
import 'package:media_flutter_backend/src/activity.dart';
import 'package:media_flutter_backend/src/config.dart';
import 'package:media_flutter_backend/src/db.dart';
import 'package:media_flutter_backend/src/http.dart';

/// Everything the request pipeline needs, wired once at startup.
///
/// Explicit rather than global so that a test can build a server against a
/// temporary database and a temporary media root without touching the real ones.
class ServerContext {
  ServerContext({
    required this.config,
    required this.db,
    required this.activity,
    required this.gate,
  });

  final AppConfig config;
  final MediaDatabase db;
  final ActivityRegistry activity;
  final DbGate gate;

  /// Builds the real, environment-driven context.
  static ServerContext fromEnvironment() {
    final config = AppConfig.instance;
    config.ensureDirectories();

    final db = MediaDatabase.instance();
    db.migrate();

    final activity = ActivityRegistry()..start();

    return ServerContext(
      config: config,
      db: db,
      activity: activity,
      gate: DbGate(),
    );
  }

  void dispose() {
    activity.stop();
    db.close();
  }
}

/// Builds the complete request handler.
///
/// Three surfaces in one process, matching the original:
///   * `/api/*`        — the JSON API (public, stream, admin)
///   * `/media/*       — posters, backdrops, cast photos, carousel slides
///   * everything else — the built Flutter Web app, falling back to index.html
///                       so client-side routes deep-link correctly
Handler buildHandler(ServerContext context) {
  final publicRouter = ApiRouter();
  public_routes.registerPublicRoutes(
    publicRouter,
    db: context.db,
    activity: context.activity,
  );

  final streamRouter = ApiRouter();
  stream_routes.registerStreamRoutes(
    streamRouter,
    db: context.db,
    activity: context.activity,
  );

  // The admin tree is gated as a whole, before routing. The gate is held on the
  // router and consulted for every request, so a newly added admin endpoint is
  // protected automatically — the failure mode of forgetting is a 401, never an
  // open endpoint, and an unregistered path under /api/admin is a 401 too.
  final adminRouter = ApiRouter(mountPrefix: '/api/admin').guardedBy(
    admin_routes.adminAuthGate,
  );
  admin_routes.registerAdminRoutes(
    adminRouter,
    db: context.db,
    activity: context.activity,
    gate: context.gate,
  );

  // Static asset tree. `immutable` is safe because filenames are derived from
  // the slug and replaced rather than mutated in place, so a URL's content never
  // changes underneath a cached copy.
  final assetHandler = createStaticHandler(
    context.config.assetsRoot,
    defaultDocument: null,
    serveFilesOutsidePath: false,
  );

  // Taken from configuration, not from the working directory: the runtime image
  // keeps the build at /app/web while the process runs from the bundle directory.
  final webRoot = context.config.webRoot;
  final hasWebBuild = Directory(webRoot).existsSync();
  final webHandler = hasWebBuild
      ? createStaticHandler(webRoot, defaultDocument: 'index.html')
      : null;

  return (Request request) async {
    final path = request.url.path;

    try {
      if (path.startsWith('api/')) {
        return await _routeApi(
          request,
          publicRouter: publicRouter,
          streamRouter: streamRouter,
          adminRouter: adminRouter,
        );
      }

      if (path.startsWith('media/')) {
        // `createStaticHandler` resolves `[root, ...request.url.pathSegments]`,
        // so the mount prefix has to be stripped first. Without this it looks
        // for `<assetsRoot>/media/posters/x.jpg` and every artwork request is a
        // 404. `Request.change` needs a *relative* handler path, so no leading
        // slash here.
        return await assetHandler(request.change(path: 'media'));
      }

      if (webHandler != null) {
        // SPA fallback: a request for /admin/library is not a file, so serving
        // index.html lets the Flutter router resolve it. Without this, a page
        // refresh on any route other than / returns 404.
        final response = await webHandler(request);
        if (response.statusCode != 404) return response;

        if (request.method == 'GET' || request.method == 'HEAD') {
          return await webHandler(
            Request('GET', request.requestedUri.replace(path: '/')),
          );
        }
        return response;
      }

      return errorJson(
        404,
        'API only: no web/ build was found. Run `flutter build web` or use '
        '`flutter run -d chrome` against this server.',
      );
    } catch (err, stack) {
      stderr.writeln('Unhandled error for ${request.method} /$path: $err');
      stderr.writeln(stack);
      return errorJson(500, 'Internal server error');
    }
  };
}

/// Dispatches an `/api` request to the right sub-router.
///
/// The routers are independent because the three surfaces have genuinely
/// different needs: the public tree is unauthenticated, the stream tree must not
/// be buffered, and the admin tree is gated as a whole. Each matches on the full
/// path (see [ApiRouter]) so no request rewriting happens here.
///
/// Order matters. The public and stream trees share the `/api` prefix and are
/// told apart only by path, so the stream router is tried when the public router
/// reports that it owns nothing here.
Future<Response> _routeApi(
  Request request, {
  required ApiRouter publicRouter,
  required ApiRouter streamRouter,
  required ApiRouter adminRouter,
}) async {
  // `url.path` has no leading slash, so it is normalised before comparison.
  final path = '/${request.url.path}';

  if (path == '/api/admin' || path.startsWith('/api/admin/')) {
    return adminRouter.call(request);
  }

  final publicResponse = await publicRouter.call(request);
  if (publicResponse.statusCode != 404) return publicResponse;

  final streamResponse = await streamRouter.call(request);
  if (streamResponse.statusCode != 404) return streamResponse;

  return _jsonNotFound();
}

Response _jsonNotFound() => errorJson(404, 'Not found');

/// Logs one line per request, matching the original's logger output closely
/// enough to be greppable in `docker compose logs`.
Middleware requestLogger() {
  return (Handler inner) {
    return (Request request) async {
      final started = DateTime.now();
      final response = await inner(request);
      final elapsed = DateTime.now().difference(started).inMilliseconds;
      // Streams stay open for the length of a film, so their duration is not a
      // useful signal; everything else is.
      if (!request.url.path.contains('/stream')) {
        stdout.writeln(
          '${request.method.padRight(6)} /${request.url.path} '
          '${response.statusCode} ${elapsed}ms',
        );
      }
      return response;
    };
  };
}

Future<void> main(List<String> args) async {
  final context = ServerContext.fromEnvironment();

  final handler = const Pipeline()
      .addMiddleware(requestLogger())
      .addMiddleware(_jsonErrorMiddleware())
      .addHandler(buildHandler(context));

  final server = await shelf_io.serve(
    handler,
    context.config.host,
    context.config.port,
  );

  for (final warning in context.config.auditConfig()) {
    stderr.writeln('WARNING: $warning');
  }

  stdout.writeln(
      'Amber Cinema (Dart) listening on http://${context.config.host}:${server.port}');
  stdout.writeln('media root : ${context.config.mediaRoot}');
  stdout.writeln('inbox      : ${context.config.inboxRoot}');
  stdout.writeln('cache      : ${context.config.assetsRoot}');
  stdout.writeln('database   : ${context.config.dbPath}');

  if (!Directory(AppConfig.instance.webRoot).existsSync()) {
    stderr.writeln(
      'WARNING: web/ not found — run `flutter build web` or use the Flutter dev '
      'server; the API is running but no UI will be served.',
    );
  }

  // Graceful shutdown so the SQLite WAL is not left dirty when Docker stops the
  // container. `tini` forwards the signal; this is what makes that useful.
  var shuttingDown = false;
  Future<void> shutdown(String signal) async {
    if (shuttingDown) return;
    shuttingDown = true;

    stdout.writeln('received $signal, shutting down');
    await server.close(force: false);
    context.dispose();
    exit(0);
  }

  ProcessSignal.sigterm.watch().listen((_) => unawaited(shutdown('SIGTERM')));
  ProcessSignal.sigint.watch().listen((_) => unawaited(shutdown('SIGINT')));
}

/// Turns an unexpected exception into a JSON 500 instead of a stack trace, so a
/// client always gets parseable output.
Middleware _jsonErrorMiddleware() {
  return (Handler inner) {
    return (Request request) async {
      try {
        return await inner(request);
      } catch (err) {
        return errorJson(500, jsonEncode({'error': '$err'}));
      }
    };
  };
}
