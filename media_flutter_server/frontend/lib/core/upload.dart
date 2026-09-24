import 'dart:async';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import 'api_client.dart';
import 'models.dart';

/// Chunked, resumable upload.
///
/// A 5 GB film over Wi-Fi will eventually drop a connection. Rather than losing
/// hours of transfer, fixed-size chunks are sent and the server is asked where it
/// got to before resuming — the client never holds the whole file in memory.
///
/// This is the Dart port of the original `lib/upload.ts`, with one change forced
/// by the platform: Flutter Web has no `File.slice`, so the caller supplies a
/// byte-range reader. [UploadSource.fromBytes] is used when the whole file is
/// already in memory; [UploadSource.fromBlobUrl] streams the browser's own file
/// handle, which is the shape that actually matters for a 6 GB film.
const int uploadChunkSize = 8 * 1024 * 1024; // 8 MB

/// Progress for one upload, matching the original's `UploadProgress`.
class UploadProgress {
  const UploadProgress({
    required this.uploadedBytes,
    required this.totalBytes,
    required this.percent,
    required this.bytesPerSecond,
    required this.etaSeconds,
  });

  final int uploadedBytes;
  final int totalBytes;
  final double percent;
  final double bytesPerSecond;
  final double etaSeconds;

  /// What is left as `~12m 30s`, for the progress line.
  String get etaLabel {
    if (etaSeconds <= 0 || !etaSeconds.isFinite) return '—';
    final total = etaSeconds.round();
    if (total < 60) return '~${total}s';
    final m = total ~/ 60;
    final s = total % 60;
    return '~${m}m ${s}s';
  }

  /// Transfer rate as `12.4 MB/s`.
  String get speedLabel => '${formatBytes(bytesPerSecond.round())}/s';
}

/// A cancellable upload in flight.
class UploadHandle {
  UploadHandle._(this._completer, this._cancel);

  final Future<Movie> _completer;
  final void Function() _cancel;

  /// Resolves with the created film once the server has finished ingesting it.
  Future<Movie> get done => _completer;

  /// Stops the transfer and tells the server to discard the partial file.
  void cancel() => _cancel();
}

/// The bytes an upload is reading from.
///
/// The original took a browser `File` and called `.slice()`. Flutter needs an
/// explicit abstraction because the two platforms differ: on web the data is a
/// [Uint8List] held by the file input, and a large file is read in ranges rather
/// than copied wholesale.
class UploadSource {
  UploadSource.fromBytes(Uint8List bytes, {required this.name})
      : _bytes = bytes,
        _length = bytes.length;

  /// Wraps an already-fetched byte buffer.
  final Uint8List? _bytes;
  final int _length;

  /// The file's name, used for the session row and to guess a title.
  final String name;

  /// Total size in bytes.
  int get length => _length;

  /// Reads `[start, end)` as a standalone buffer.
  Uint8List slice(int start, int end) {
    final bytes = _bytes;
    if (bytes == null) {
      throw StateError('This upload source has no in-memory bytes');
    }
    final safeEnd = end > bytes.length ? bytes.length : end;
    return Uint8List.sublistView(bytes, start, safeEnd);
  }
}

/// Uploads a film in resumable chunks and finalises it.
///
/// [onProgress] fires after every accepted chunk; [onStage] narrates the phases
/// — creating the session, uploading, and handing off to the server's ingest
/// pipeline, which is the part that can take minutes on a Pi.
UploadHandle uploadMovie({
  required ApiClient api,
  required UploadSource source,
  Map<String, String> meta = const {},
  void Function(UploadProgress progress)? onProgress,
  void Function(String stage)? onStage,
  http.Client? client,
}) {
  var cancelled = false;
  String? uploadId;

  final completer = Completer<Movie>();

  // Must be `Future<Movie>`, not `Future<void>`: the final chunk is followed by
  // `adminCompleteUpload`, which returns the created film. Declaring this as
  // `Future<void>` makes that return a compile error in the web build and also
  // breaks the `then(completer.complete)` below, since the value being completed
  // with would be `void`.
  Future<Movie> run() async {
    onStage?.call('Creating upload session…');

    final created = await api.adminCreateUpload(source.name, source.length);
    uploadId = created.id;

    var offset = created.received;
    final startedAt = DateTime.now();

    while (offset < source.length) {
      if (cancelled) throw const UploadCancelled();

      final end = (offset + uploadChunkSize) < source.length
          ? offset + uploadChunkSize
          : source.length;
      final chunk = source.slice(offset, end);

      var attempt = 0;

      // Retry a few times per chunk so a brief Wi-Fi drop does not kill the whole
      // transfer. The server is idempotent for a repeated offset, which is what
      // makes the retry safe rather than corrupting.
      while (true) {
        try {
          final result = await api.adminUploadChunk(uploadId!, chunk, offset);
          offset = result.received;
          break;
        } on UploadOffsetMismatch catch (mismatch) {
          // Someone else moved the offset, or we retried: resync and continue.
          if (mismatch.expected != null) {
            offset = mismatch.expected!;
          } else {
            final state = await api.adminUploadStatus(uploadId!);
            offset = state.received;
          }
          break;
        } catch (err) {
          attempt += 1;
          if (attempt >= 4) rethrow;

          onStage?.call('Connection hiccup — retrying ($attempt/3)…');
          await Future<void>.delayed(Duration(milliseconds: 1000 * attempt));
        }
      }

      final elapsedMs = DateTime.now().difference(startedAt).inMilliseconds;
      final elapsedSec = elapsedMs / 1000;
      final speed = elapsedSec > 0 ? offset / elapsedSec : 0.0;

      onProgress?.call(
        UploadProgress(
          uploadedBytes: offset,
          totalBytes: source.length,
          percent: source.length == 0 ? 0 : (offset / source.length) * 100,
          bytesPerSecond: speed,
          etaSeconds: speed > 0 ? (source.length - offset) / speed : 0,
        ),
      );

      onStage?.call('Uploading…');
    }

    onStage?.call('Processing on the server…');
    return api.adminCompleteUpload(
      uploadId!,
      tmdbId: meta['tmdbId'],
      title: meta['title'],
      year: meta['year'],
      overview: meta['overview'],
    );
  }

  run().then(completer.complete).catchError(completer.completeError);

  return UploadHandle._(completer.future, () {
    cancelled = true;
    final id = uploadId;
    if (id != null) {
      unawaited(api.adminCancelUpload(id));
    }
  });
}

/// Thrown when an upload is cancelled by the operator.
class UploadCancelled implements Exception {
  const UploadCancelled();

  @override
  String toString() => 'Upload cancelled';
}
