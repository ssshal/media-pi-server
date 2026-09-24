import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:path/path.dart' as p;
import 'package:shelf/shelf.dart';
import '../api_router.dart';

import '../src/activity.dart';
import '../src/db.dart';
import '../src/paths.dart';

/// Container extension → MIME type, matching the original exactly.
const Map<String, String> streamMimeTypes = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.ogv': 'video/ogg',
  '.srt': 'application/x-subrip',
  '.vtt': 'text/vtt',
};

/// Device keys are opaque random ids minted in the viewer's browser.
final RegExp _deviceKeyPattern = RegExp(r'^[A-Za-z0-9_-]{8,64}$');

/// A parsed single-range request.
class ByteRange {
  const ByteRange(this.start, this.end);

  final int start;
  final int end;

  /// Number of bytes in the range, inclusive of both ends.
  int get length => end - start + 1;
}

/// Registers the film streaming and subtitle routes.
///
/// `/api/movies/<id>/stream` and `/api/movies/<id>/subtitles`.
void registerStreamRoutes(
  ApiRouter router, {
  required MediaDatabase db,
  required ActivityRegistry activity,
}) {
  /// The hot path. Serves the film itself with HTTP Range support so the browser
  /// can start instantly, seek freely, and resume after a dropped connection.
  ///
  /// Nothing is ever buffered into memory: a 6 GB film costs the server a file
  /// descriptor and a socket. This is what makes concurrent viewing possible on
  /// a 4-core Raspberry Pi with no hardware video encoder.
  router.get('/movies/<id>/stream', (request, params) async {
    final id = params['id'] ?? '';
    final movieId = int.tryParse(id);
    if (movieId == null) {
      return _json(404, {'error': 'Film not found'});
    }

    final movie = db.selectOne(
      'SELECT * FROM movies WHERE id = ? AND deleted_at IS NULL',
      [movieId],
    );
    if (movie == null) return _json(404, {'error': 'Film not found'});

    final absolute = resolveMediaPath(movie['file_path'] as String?);
    if (absolute == null) {
      stderr.writeln('media path escaped the media root for movie $movieId');
      return _json(400, {'error': 'Invalid media path'});
    }

    final file = File(absolute);
    final FileStat stat;
    try {
      stat = await file.stat();
    } on FileSystemException {
      return _json(410, {'error': 'Media file is missing from the server'});
    }
    if (stat.type != FileSystemEntityType.file) {
      return _json(410, {'error': 'Media file is missing from the server'});
    }

    final total = stat.size;
    final mime = streamMimeTypes[p.extension(absolute).toLowerCase()] ??
        'application/octet-stream';

    // A `<video src>` request does not inherit custom headers from the API
    // client. Accept the identity in the query string as well so native mobile
    // playback and Safari follow the same path as desktop browsers.
    final headerDevice = request.headers['x-device-key'] ?? '';
    final queryDevice = request.url.queryParameters['device'] ?? '';
    final deviceKey = headerDevice.isNotEmpty
        ? headerDevice
        : (_deviceKeyPattern.hasMatch(queryDevice) ? queryDevice : '');

    if (deviceKey.isNotEmpty) {
      activity.touch(deviceKey, movieId, movie['title'] as String);
    }

    final rangeHeader = request.headers['range'];

    // Android Chrome commonly starts with a full-file request and then seeks.
    // Always return a bounded 206 response so it receives an explicit
    // Content-Range instead of a potentially unseekable 200 stream.
    if (rangeHeader == null || rangeHeader.isEmpty) {
      final end = total > 0 ? (total - 1).clamp(0, 1024 * 1024 - 1) : 0;
      return _streamingResponse(
        file: file,
        mime: mime,
        statusCode: 206,
        start: 0,
        end: end,
        total: total,
        contentRange: 'bytes 0-$end/$total',
      );
    }

    final range = _parseRange(rangeHeader, total);
    if (range == null) {
      return Response(
        416,
        headers: {
          'Content-Range': 'bytes */$total',
          'Accept-Ranges': 'bytes',
        },
      );
    }

    return _streamingResponse(
      file: file,
      mime: mime,
      statusCode: 206,
      start: range.start,
      end: range.end,
      total: total,
      contentRange: 'bytes ${range.start}-${range.end}/$total',
    );
  });

  /// Subtitle tracks attached to a film, as WebVTT.
  router.get('/movies/<id>/subtitles', (request, params) async {
    final id = params['id'] ?? '';
    final movieId = int.tryParse(id);
    if (movieId == null) return _json(404, {'error': 'Film not found'});

    final movie = db.selectOne('SELECT * FROM movies WHERE id = ?', [movieId]);
    if (movie == null) return _json(404, {'error': 'Film not found'});

    final resolved = resolveMediaPath(movie['file_path'] as String?);
    if (resolved == null) return _json(200, const <Object>[]);

    final dir = p.dirname(resolved);
    final base = p.basenameWithoutExtension(movie['file_path'] as String);

    try {
      final entries = await Directory(dir).list().toList();
      final tracks = <Map<String, String>>[];

      for (final entry in entries) {
        if (entry is! File) continue;
        final name = p.basename(entry.path);
        if (!RegExp(r'\.(vtt|srt)$', caseSensitive: false).hasMatch(name)) {
          continue;
        }
        if (!name.startsWith(base)) continue;

        // "film.en.vtt" -> "en"; "film.srt" -> "en" as the default track code.
        final suffix = name
            .replaceFirst(base, '')
            .replaceAll(RegExp(r'\.(vtt|srt)$', caseSensitive: false), '')
            .replaceFirst(RegExp(r'^[.\-_]'), '');
        final lang = suffix.isEmpty ? 'en' : suffix.toLowerCase();
        tracks.add({'file': name, 'label': lang.toUpperCase(), 'lang': lang});
      }

      return _json(200, tracks.cast<Object>());
    } on FileSystemException {
      return _json(200, const <Object>[]);
    }
  });
}

/// Parses a single-range `Range` header.
///
/// Only single ranges are handled, which is what every browser sends. Returns
/// `null` for anything unsatisfiable, which the caller turns into a 416 with an
/// explicit `bytes */<total>` so the client can recover.
ByteRange? _parseRange(String header, int total) {
  final match = RegExp(r'^bytes=(\d*)-(\d*)$').firstMatch(header.trim());
  if (match == null) return null;
  if (total <= 0) return null;

  final rawStart = match.group(1)!;
  final rawEnd = match.group(2)!;

  int start;
  int end;

  if (rawStart.isEmpty) {
    // Suffix range: "bytes=-500" means the final 500 bytes.
    final suffix = int.tryParse(rawEnd);
    if (suffix == null || suffix <= 0) return null;
    start = total - suffix;
    if (start < 0) start = 0;
    end = total - 1;
  } else {
    final parsedStart = int.tryParse(rawStart);
    if (parsedStart == null) return null;
    start = parsedStart;
    end = rawEnd.isEmpty ? total - 1 : (int.tryParse(rawEnd) ?? -1);
    if (end < 0) return null;
  }

  // An unsatisfiable range (start past EOF, or end before start) is a 416, not
  // an attempt to read past the end of the file.
  if (start > end || start >= total) return null;

  if (end > total - 1) end = total - 1;
  return ByteRange(start, end);
}

/// Builds a 206 response whose body is a lazy windowed read of the file.
///
/// The stream is piped straight to the socket and destroyed when the client goes
/// away. An abandoned playback that kept reading would leak a file descriptor
/// until the process restarted — and after enough of them the server stops
/// accepting connections altogether.
Response _streamingResponse({
  required File file,
  required String mime,
  required int statusCode,
  required int start,
  required int end,
  required int total,
  required String contentRange,
}) {
  final length = (end - start + 1).clamp(0, total);
  final controller = StreamController<List<int>>();

  // Opened lazily so a client that disconnects before reading never opens the
  // file at all, and closed in one place so the descriptor cannot leak.
  RandomAccessFile? handle;
  var cancelled = false;

  controller.onListen = () async {
    try {
      handle = await file.open();
      await handle!.setPosition(start);

      var remaining = length;
      const chunkSize = 64 * 1024;

      while (remaining > 0 && !cancelled) {
        final want = remaining < chunkSize ? remaining : chunkSize;
        final chunk = await handle!.read(want);
        if (chunk.isEmpty) break;
        remaining -= chunk.length;
        controller.add(chunk);
      }

      if (!cancelled) await controller.close();
    } catch (err, stack) {
      if (!cancelled) {
        controller.addError(err, stack);
        await controller.close();
      }
    }
  };

  controller.onCancel = () async {
    cancelled = true;
    try {
      await handle?.close();
    } catch (_) {
      // Already closed.
    }
    handle = null;
  };

  return Response(
    statusCode,
    body: controller.stream,
    headers: {
      'Content-Range': contentRange,
      'Accept-Ranges': 'bytes',
      'Content-Length': '$length',
      'Content-Type': mime,
      'Cache-Control': 'private, max-age=0',
    },
  );
}

Response _json(int status, Object body) => Response(
      status,
      body: jsonEncode(body),
      headers: {'Content-Type': 'application/json; charset=utf-8'},
    );
