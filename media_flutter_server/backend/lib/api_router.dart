import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:shelf/shelf.dart';

import 'src/http.dart';

/// A route handler: receives the request plus any captured path parameters.
///
/// The return type is deliberately `FutureOr<Response>` rather than
/// `Future<Response>`. Most routes here are synchronous — one SQLite query and
/// a return — and wrapping each in `async` purely to satisfy a typedef would add
/// a microtask turn to every request for no benefit. `await` on an
/// already-complete value costs nothing, so both shapes are accepted.
typedef RouteHandler = FutureOr<Response> Function(
  Request request,
  Map<String, String> params,
);

/// A small path router for the JSON API.
///
/// **Why not `shelf_router`'s mounting.** The API has three sub-trees that must
/// be registered independently — the public routes, the streaming routes, and the
/// admin routes — and the admin tree needs its auth gate applied around it as a
/// whole. shelf cannot express that:
///
///   * `Request.change(path:)` requires the new `handlerPath` to be a **prefix**
///     of the request path, so it can extend a path but never strip one. Passing
///     a shorter path throws `handlerPath "/health/" must be a prefix of
///     requestedUri path "/api/health"`.
///   * Passing a stripped path as `url` instead requires it to be a **relative
///     suffix** of the request path with an identical query, and to combine with
///     `handlerPath` to reproduce the original path exactly. Every combination
///     trips one assertion or another (`url "/health" must be relative`,
///     `handlerPath "/" and url "health" must combine to equal requestedUri path
///     "/api/health"`).
///   * `Router.mount` passes `'api/'` as the new path, which fails the
///     root-relative check for the same reason.
///
/// So this router matches on [Request.url]'s path — the real full path — and
/// carries the mount prefix as part of the pattern. That needs no request
/// rewriting at all, which also means query strings, headers and the original
/// URI reach every handler untouched.
///
/// Note that [Request.handlerPath] is deliberately *not* used: it is only `'/'`
/// for a top-level handler, because nothing has truncated the path yet.
///
/// Matching is a literal-prefix scan followed by a compiled pattern, which is
/// fast enough for a single-household server with a few dozen routes; the
/// streaming hot path does no matching work beyond one regex per request.
class ApiRouter {
  ApiRouter({this.mountPrefix = '/api'});

  /// Prefix every pattern is registered under, e.g. `/api` or `/api/admin`.
  final String mountPrefix;

  final List<_Route> _routes = [];

  /// Check applied to every route before it runs; see [guardedBy].
  ///
  /// Held on the *router* rather than copied into each route, so the order of
  /// `guardedBy(...)` and route registration does not matter. Stamping each
  /// route at the time `guardedBy` is called silently leaves every route
  /// registered afterwards ungated, which is exactly the hole the gate exists
  /// to close.
  Response? Function(Request request, String subPath)? _gate;

  /// Registers a handler for `METHOD <pattern>`.
  ///
  /// Pattern segments of the form `<name>` capture one path segment and are
  /// passed to the handler in its `params` map. A trailing `<name|.*>` captures
  /// the remainder of the path, which is how the SPA fallback is expressed.
  void add(String method, String pattern, RouteHandler handler) {
    _routes.add(
      _Route(
        method: method.toUpperCase(),
        pattern: '$mountPrefix$pattern',
        matcher: _compile('$mountPrefix$pattern'),
        handler: handler,
      ),
    );
  }

  /// Registers a `GET` handler.
  void get(String pattern, RouteHandler handler) =>
      add('GET', pattern, handler);

  /// Registers a `POST` handler.
  void post(String pattern, RouteHandler handler) =>
      add('POST', pattern, handler);

  /// Registers a `PATCH` handler.
  void patch(String pattern, RouteHandler handler) =>
      add('PATCH', pattern, handler);

  /// Registers a `PUT` handler.
  void put(String pattern, RouteHandler handler) =>
      add('PUT', pattern, handler);

  /// Registers a `DELETE` handler.
  void delete(String pattern, RouteHandler handler) =>
      add('DELETE', pattern, handler);

  /// True when any route is registered for [method] + [path].
  ///
  /// Used by the bootstrap to decide whether a 404 should be the API's JSON
  /// error or a fall-through to the next sub-router.
  bool matches(String method, String path) {
    final normalised = path.startsWith('/') ? path : '/$path';
    final upper = method.toUpperCase();
    for (final route in _routes) {
      if (route.method != upper && route.method != 'ALL') continue;
      if (route.matcher.matchAsPrefix(normalised) != null) return true;
    }
    return false;
  }

  /// Wraps every route so [gate] runs *before* matching, not inside a handler.
  ///
  /// This is how the admin tree is protected as a whole. Applying the gate per
  /// route would mean a newly added admin endpoint is unprotected until somebody
  /// remembers to add the check; a gate that runs first cannot be forgotten, and
  /// its failure mode is a 401 rather than an open endpoint.
  ///
  /// [gate] returns a response to reject the request with, or null to let it
  /// through.
  ApiRouter guardedBy(
      Response? Function(Request request, String subPath) gate) {
    _gate = gate;
    return this;
  }

  /// Dispatches [request], or returns a 404 JSON response when nothing matches.
  Future<Response> call(Request request) async {
    // `request.url.path` is the real full path. `request.handlerPath` is only
    // '/' for a top-level handler, because nothing has truncated the path yet —
    // matching on it would find nothing.
    final path = '/${request.url.path}';
    final method = request.method.toUpperCase();

    // Applied before matching, not inside a handler: a request for a path no
    // route owns is still rejected, and a newly added route cannot miss it.
    final gate = _gate;
    if (gate != null) {
      final rejection = gate(request, subPathOf(request, mountPrefix));
      if (rejection != null) return rejection;
    }

    for (final route in _routes) {
      if (route.method != method && route.method != 'ALL') continue;

      final match = route.matcher.matchAsPrefix(path);
      if (match == null) continue;

      final params = <String, String>{};
      for (var i = 0; i < route.paramNames.length; i++) {
        params[route.paramNames[i]] = match.group(i + 1) ?? '';
      }

      // `await` here is what makes sync and async handlers interchangeable.
      return await route.handler(request, params);
    }

    return errorJson(404, 'Not found');
  }

  /// Turns `/api/movies/<id>/stream` into an anchored regex with named groups.
  ///
  /// Static segments are escaped so a literal `.` in a path cannot act as a
  /// wildcard, and the whole pattern is anchored so `/api/movies` does not match
  /// `/api/moviesomething`.
  static _CompiledPattern _compile(String pattern) {
    final buffer = StringBuffer('^');
    final names = <String>[];

    for (final segment in pattern.split('/')) {
      if (segment.isEmpty) continue;

      final capture = RegExp(r'^<([A-Za-z_][A-Za-z0-9_]*)(?:\|(.*))?>$')
          .firstMatch(segment);
      if (capture != null) {
        names.add(capture.group(1)!);
        final inner = capture.group(2);

        if (inner == null) {
          // A single segment, not including a slash.
          buffer.write(r'/([^/]+)');
        } else if (inner == '.*') {
          // The rest of the path, possibly empty — used for catch-alls.
          buffer.write(r'(?:/(.*))?');
        } else {
          buffer.write('/($inner)');
        }
      } else {
        buffer.write('/${RegExp.escape(segment)}');
      }
    }

    buffer.write(r'/?$');
    return _CompiledPattern(RegExp(buffer.toString()), names);
  }
}

/// A compiled route pattern plus its capture-group names.
class _CompiledPattern {
  const _CompiledPattern(this.regex, this.names);

  final RegExp regex;
  final List<String> names;

  /// Matches only at the start of [path], so `matchAsPrefix` semantics are
  /// explicit rather than relying on the `^` anchor alone.
  RegExpMatch? matchAsPrefix(String path) {
    // `pattern.matchAsPrefix` is declared to return `Match?`, but a `RegExp`
    // always produces a `RegExpMatch`, which is what carries named groups.
    final match = regex.matchAsPrefix(path);
    return match is RegExpMatch ? match : null;
  }
}

/// One registered route.
class _Route {
  _Route({
    required this.method,
    required this.pattern,
    required this.matcher,
    required this.handler,
  });

  final String method;
  final String pattern;
  final _CompiledPattern matcher;
  final RouteHandler handler;

  List<String> get paramNames => matcher.names;
}

/// Reads and decodes a JSON request body, tolerating an empty body.
///
/// Exposed here so route modules share one implementation and one error shape.
Future<Map<String, dynamic>> decodeJsonBody(Request request) async {
  final text = await request.readAsString();
  if (text.trim().isEmpty) return <String, dynamic>{};

  final decoded = jsonDecode(text);
  if (decoded is Map<String, dynamic>) return decoded;
  throw const FormatException('Expected a JSON object');
}

/// Streams a request body to a file, returning the bytes written.
///
/// Incremental rather than buffered: a 64 MB upload chunk must not become a
/// 64 MB allocation, and the same helper backs the raw image uploads.
Future<int> writeRequestBodyToFile(Request request, String path) async {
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

/// The part of [request]'s path that lies below [mountPrefix].
///
/// A gate needs to reason in its own namespace — the admin gate has to ask "is
/// this `/login`?" rather than "is this `/api/admin/login`?" — and the obvious way
/// to give it that is to rebuild the request with a shorter path. That does not
/// work: `shelf.Request` has no way to strip a prefix. `change(path:)` only
/// appends to `handlerPath`; `url` must be a relative suffix that recombines with
/// `handlerPath` to reproduce the original path exactly; `Router.mount` passes a
/// non-root-relative path; and rebuilding the request by hand is worse still,
/// because a `Request`'s body is a single-subscription stream. The rebuilt object
/// consumes it, and the real handler then fails with *"The 'read' method can only
/// be called once on a shelf.Request"* the moment it tries to read the body.
///
/// So the gate is handed the path as a plain string instead, and the original
/// request passes through untouched — body, headers, query and all.
String subPathOf(Request request, String mountPrefix) {
  final fullPath = '/${request.url.path}';
  if (fullPath == mountPrefix) return '/';

  final rest = fullPath.length > mountPrefix.length
      ? fullPath.substring(mountPrefix.length)
      : '/';

  return rest.startsWith('/') ? rest : '/$rest';
}
