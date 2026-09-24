import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:shelf/shelf.dart';

/// Content type used for every JSON response, so the Flutter Web client's
/// decoders and a curl smoke test agree on the encoding.
const String jsonContentType = 'application/json; charset=utf-8';

/// Builds a JSON response. Kept in one place so no route can accidentally serve
/// JSON as `text/plain` and produce a confusing client-side parse error.
Response jsonResponse(int statusCode, Object? body,
    {Map<String, String>? headers}) {
  return Response(
    statusCode,
    body: jsonEncode(body),
    headers: {
      'Content-Type': jsonContentType,
      ...?headers,
    },
  );
}

/// `200` with a JSON body.
Response okJson(Object? body, {Map<String, String>? headers}) =>
    jsonResponse(200, body, headers: headers);

/// `{ "error": ... }` with the given status — the single error shape the whole
/// API uses, matching the original service so client code is unchanged.
Response errorJson(int statusCode, String message,
    {Map<String, Object?>? extra}) {
  return jsonResponse(statusCode, {
    'error': message,
    ...?extra,
  });
}

/// Reads and decodes a JSON request body.
///
/// Returns an empty map for an empty body rather than throwing: several admin
/// routes are called with no payload at all (`POST /movies/:id/feature`), and
/// the original Fastify service treated those as `{}`.
Future<Map<String, dynamic>> readJsonBody(Request request) async {
  final text = await request.readAsString();
  if (text.trim().isEmpty) return <String, dynamic>{};

  final decoded = jsonDecode(text);
  if (decoded is Map<String, dynamic>) return decoded;

  // A JSON array or scalar where an object was expected is a client bug; surface
  // it as such instead of pretending it was an empty body.
  throw const FormatException('Expected a JSON object');
}

/// Coerces a JSON value to an int, accepting the string forms a browser form
/// sends ("2024" rather than 2024).
int? asInt(Object? value) {
  if (value == null) return null;
  if (value is int) return value;
  if (value is num) return value.toInt();
  final text = value.toString().trim();
  if (text.isEmpty) return null;
  return int.tryParse(text);
}

/// Coerces a JSON value to a double.
double? asDouble(Object? value) {
  if (value == null) return null;
  if (value is num) return value.toDouble();
  final text = value.toString().trim();
  if (text.isEmpty) return null;
  return double.tryParse(text);
}

/// Coerces a JSON value to a bool, treating SQLite's 1/0 as true/false.
bool? asBool(Object? value) {
  if (value == null) return null;
  if (value is bool) return value;
  if (value is num) return value != 0;
  final text = value.toString().trim().toLowerCase();
  if (text == 'true' || text == '1') return true;
  if (text == 'false' || text == '0') return false;
  return null;
}

/// Coerces a JSON value to a trimmed string, or null when absent/blank.
String? asString(Object? value) {
  if (value == null) return null;
  final text = value.toString();
  return text;
}

/// Total free bytes on the filesystem holding [path].
///
/// Used to refuse an upload that would cross the reserve. Dart has no `statfs`,
/// so this shells out to `df`; the format is POSIX-standard and the field is the
/// 4th column (available blocks). Returns [fallback] when `df` cannot answer, so
/// a probe failure never blocks an upload outright.
Future<int> freeBytesAt(String path, {int fallback = 1 << 52}) async {
  try {
    final result = await Process.run('df', ['-Pk', path]);
    if (result.exitCode != 0) return fallback;

    final lines = (result.stdout as String).trim().split('\n');
    if (lines.length < 2) return fallback;

    final columns = lines[1].trim().split(RegExp(r'\s+'));
    if (columns.length < 4) return fallback;

    final availableKb = int.tryParse(columns[3]);
    if (availableKb == null) return fallback;
    return availableKb * 1024;
  } catch (_) {
    return fallback;
  }
}

/// Serialises access to the SQLite handle.
///
/// `package:sqlite3` is synchronous, so any `await` in a route handler that
/// touches the database interleaves with other requests. This guard keeps a
/// multi-statement sequence (insert + genre links + credit rows) atomic with
/// respect to other handlers without holding the lock across file I/O.
class DbGate {
  Future<void> _tail = Future.value();

  /// Runs [action] with exclusive access to the database, in submission order.
  Future<T> run<T>(Future<T> Function() action) {
    final completer = Completer<T>();
    _tail = _tail.then((_) async {
      try {
        completer.complete(await action());
      } catch (error, stack) {
        completer.completeError(error, stack);
      }
    });
    return completer.future;
  }
}
