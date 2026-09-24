/// ffmpeg / ffprobe helpers.
///
/// Dart port of the Node module `server/lib/ffprobe.ts`. Everything here shells
/// out to the system `ffprobe` / `ffmpeg` binaries; there is no Dart media
/// library involved and there is no native transcoding on the Pi.
///
/// Three rules the original module lived by, kept intact here:
///
///  * Probing only reads. It never rewrites the file it is given.
///  * "Not browser safe" does not mean "broken": it means the file is handed to
///    the one-off background conversion instead of a live transcode, because the
///    Pi has no hardware video encoder and cannot transcode in realtime.
///  * Failing to produce artwork is never fatal. Every art helper returns
///    `false` (or an all-false result) rather than throwing, so a missing poster
///    can never block adding a film.
library;

// POSTER_SIZE / BACKDROP_SIZE / CAROUSEL_SIZE keep the SCREAMING_CASE names of
// the original module: they are part of the ported API that the admin routes
// already refer to, and renaming them would churn every call site for no gain.
// ignore_for_file: constant_identifier_names

import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;
import 'dart:typed_data';

import 'package:path/path.dart' as p;

import 'config.dart';

// --------------------------------------------------------------- result types

/// The technical properties of a media file, plus whether a browser can play it
/// directly.
class ProbeResult {
  /// Creates a probe result. Prefer [probe] over building one by hand.
  const ProbeResult({
    required this.durationSec,
    required this.width,
    required this.height,
    required this.videoCodec,
    required this.audioCodec,
    required this.bitrate,
    required this.browserSafe,
    this.reason,
  });

  /// Duration in seconds. `0` when ffprobe could not determine one.
  final double durationSec;

  /// Pixel width of the first video stream, `0` when there is none.
  final int width;

  /// Pixel height of the first video stream, `0` when there is none.
  final int height;

  /// Video codec name as ffprobe reports it, e.g. `h264`, or `unknown`.
  final String videoCodec;

  /// Audio codec name as ffprobe reports it, e.g. `aac`, or `none`.
  final String audioCodec;

  /// Overall bitrate in bits per second, `0` when ffprobe does not report one.
  final int bitrate;

  /// Whether a browser is expected to play this file as-is.
  final bool browserSafe;

  /// Human-readable explanation of why [browserSafe] is `false`, for the admin
  /// UI. `null` when the file is browser safe.
  final String? reason;

  @override
  String toString() => 'ProbeResult($width x $height, $videoCodec/$audioCodec, '
      '${durationSec}s, ${bitrate}bps, browserSafe: $browserSafe'
      '${reason == null ? '' : ', reason: $reason'})';
}

/// An exact pixel box an image is fitted into.
class ImageSize {
  /// Creates a size box. See [POSTER_SIZE], [BACKDROP_SIZE], [CAROUSEL_SIZE].
  const ImageSize(this.width, this.height);

  /// Target width in pixels.
  final int width;

  /// Target height in pixels.
  final int height;

  /// The ffmpeg filter that crops any source to exactly this box.
  String get coverFilter =>
      'scale=$width:$height:force_original_aspect_ratio=increase,crop=$width:$height';

  @override
  String toString() => '${width}x$height';
}

/// Which slot an admin-supplied image is being normalised for.
///
/// The original used the string literals `"poster" | "backdrop"`; an enum makes
/// the same choice unrepresentable-if-wrong.
enum ArtworkKind {
  /// The 2:3 portrait card image.
  poster,

  /// The 16:9 image behind the hero and the film page.
  backdrop,
}

/// What [extractArtwork] managed to write.
class ArtworkResult {
  /// Creates a result. Both fields are `false` when nothing usable was written.
  const ArtworkResult({required this.poster, required this.backdrop});

  /// Whether the poster file exists after the run.
  final bool poster;

  /// Whether the backdrop file exists after the run.
  final bool backdrop;

  @override
  String toString() => 'ArtworkResult(poster: $poster, backdrop: $backdrop)';
}

/// What [runProcess] resolved with — the Dart stand-in for the object Node's
/// `child_process.execFile` hands back through `promisify`.
class ProcessOutput {
  /// Creates a captured process result.
  const ProcessOutput(this.exitCode, this.stdout, this.stderr);

  /// The process exit code. [runProcess] only returns for a zero exit code.
  final int exitCode;

  /// Everything the process wrote to stdout, decoded as UTF-8.
  final String stdout;

  /// Everything the process wrote to stderr, decoded as UTF-8.
  final String stderr;

  @override
  String toString() => 'ProcessOutput(exitCode: $exitCode)';
}

// ------------------------------------------------------------------ constants

/// Posters are rendered in a 2:3 portrait slot.
const ImageSize POSTER_SIZE = ImageSize(600, 900);

/// Backdrops are rendered 16:9 behind the hero and the film page.
const ImageSize BACKDROP_SIZE = ImageSize(1280, 720);

/// Carousel slides are full-bleed banners, so they are cut wider and larger than
/// a backdrop. 16:9 at 1920 keeps a screenshot or a phone photo usable without
/// the file being big enough to hurt on the Pi.
const ImageSize CAROUSEL_SIZE = ImageSize(1920, 1080);

/// Containers a browser can play without help.
const Set<String> _browserContainers = {'.mp4', '.m4v', '.mov', '.webm'};

/// Video codecs a browser can play without help.
const Set<String> _browserVideo = {'h264', 'avc1', 'vp8', 'vp9', 'av1'};

/// Audio codecs a browser can play without help.
const Set<String> _browserAudio = {'aac', 'mp3', 'opus', 'vorbis'};

/// Default capture ceiling for a child process, matching the `maxBuffer` the
/// Node module passed to every `execFile` call (16 MiB).
const int _defaultMaxBuffer = 16 * 1024 * 1024;

// -------------------------------------------------------------- process utils

/// Runs [executable] to completion and returns its decoded output.
///
/// Port of the module's `run = promisify(execFile)` plus its re-export as
/// `runProcess`. Like `execFile`, this **throws** a [ProcessException] when the
/// binary cannot be started, when it exits non-zero, or when the captured output
/// exceeds [maxBuffer] (Node's `stdout maxBuffer length exceeded`).
Future<ProcessOutput> runProcess(
  String executable,
  List<String> arguments, {
  int maxBuffer = _defaultMaxBuffer,
}) async {
  final Process process;
  try {
    process = await Process.start(executable, arguments);
  } on ProcessException catch (error) {
    // Spawn failures (binary missing, not executable) surface exactly like a
    // failing execFile call rather than as a raw OS error.
    throw ProcessException(
        executable, arguments, error.message, error.errorCode);
  }

  final stdoutChunks = BytesBuilder();
  final stderrChunks = BytesBuilder();
  var stdoutBytes = 0;
  var stderrBytes = 0;
  var overflowed = false;

  final stdoutDone = process.stdout.listen((List<int> chunk) {
    stdoutBytes += chunk.length;
    if (stdoutBytes > maxBuffer) {
      overflowed = true;
    } else {
      stdoutChunks.add(chunk);
    }
  }).asFuture<void>();

  final stderrDone = process.stderr.listen((List<int> chunk) {
    stderrBytes += chunk.length;
    if (stderrBytes > maxBuffer) {
      overflowed = true;
    } else {
      stderrChunks.add(chunk);
    }
  }).asFuture<void>();

  final exitCode = await process.exitCode;
  await stdoutDone;
  await stderrDone;

  final stdout = utf8.decode(stdoutChunks.takeBytes(), allowMalformed: true);
  final stderr = utf8.decode(stderrChunks.takeBytes(), allowMalformed: true);

  if (overflowed) {
    throw ProcessException(
      executable,
      arguments,
      'stdout maxBuffer length exceeded',
      exitCode,
    );
  }
  if (exitCode != 0) {
    throw ProcessException(executable, arguments, stderr.trim(), exitCode);
  }
  return ProcessOutput(exitCode, stdout, stderr);
}

// ---------------------------------------------------------------- JSON helpers

Map<String, Object?> _asMap(Object? value) {
  if (value is Map) {
    return value.map((key, item) => MapEntry(key.toString(), item));
  }
  return const <String, Object?>{};
}

double _toDouble(Object? value, [double fallback = 0]) {
  if (value == null) return fallback;
  if (value is num) return value.toDouble();
  return double.tryParse(value.toString()) ?? fallback;
}

/// `Number(x)` on a ffprobe field: ffprobe emits `width` as a number but
/// `duration` and `bit_rate` as strings inside `format`, and both must land in
/// the same typed fields.
int _toInt(Object? value) => _toDouble(value).toInt();

// ---------------------------------------------------------------------- probe

/// Read the technical properties of a media file.
///
/// Also decides whether a browser can play it directly. The Pi has no hardware
/// video encoder, so "not browser safe" means the file goes through a one-off
/// background conversion rather than a live transcode.
///
/// [containerExtension] overrides the extension used for the container check.
/// Callers pass the *original* filename's extension when probing an upload,
/// because in-progress uploads live in a temp file ending in `.part` — reading
/// the extension off that path would wrongly flag every film as unconvertible.
///
/// Throws a [ProcessException] when ffprobe fails (no such binary, unreadable
/// file), matching the rejection the Node version propagated.
Future<ProbeResult> probe(String filePath, {String? containerExtension}) async {
  final result = await runProcess(
      'ffprobe',
      <String>[
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        filePath,
      ],
      maxBuffer: 16 * 1024 * 1024);

  final info = _asMap(jsonDecode(result.stdout));
  final streams = (info['streams'] as List?) ?? const <Object?>[];
  final maps = streams.map(_asMap).toList(growable: false);

  var video = const <String, Object?>{};
  var audio = const <String, Object?>{};
  for (final stream in maps) {
    if (video.isEmpty && stream['codec_type'] == 'video') video = stream;
    if (audio.isEmpty && stream['codec_type'] == 'audio') audio = stream;
  }

  final ext = (containerExtension ?? p.extension(filePath)).toLowerCase();
  final format = _asMap(info['format']);
  final durationSec = _toDouble(format['duration']);
  final videoCodec = video['codec_name']?.toString() ?? 'unknown';
  final audioCodec = audio['codec_name']?.toString() ?? 'none';

  var browserSafe = true;
  String? reason;

  if (!_browserContainers.contains(ext)) {
    browserSafe = false;
    reason =
        'container ${ext.replaceAll('.', '').toUpperCase()} is not directly playable in browsers';
  } else if (!_browserVideo.contains(videoCodec)) {
    browserSafe = false;
    reason =
        'video codec ${videoCodec.toUpperCase()} is not widely supported in browsers';
  } else if ((audio['codec_name']?.toString().isNotEmpty ?? false) &&
      !_browserAudio.contains(audioCodec)) {
    browserSafe = false;
    reason =
        'audio codec ${audioCodec.toUpperCase()} is not widely supported in browsers';
  }

  return ProbeResult(
    durationSec: durationSec,
    width: _toInt(video['width']),
    height: _toInt(video['height']),
    videoCodec: videoCodec,
    audioCodec: audioCodec,
    bitrate: _toInt(format['bit_rate']),
    browserSafe: browserSafe,
    reason: reason,
  );
}

// ------------------------------------------------------------------- artwork

/// Build the ffmpeg filter that fits any source image into an exact box.
///
/// `force_original_aspect_ratio=increase` scales the source until it *covers*
/// the target box and `crop` trims the overflow. Scaling to a fixed size would
/// distort the image; fitting it *inside* the box would letterbox it.
///
/// This matters because a frame from a 16:9 film is landscape, but a poster slot
/// is 2:3 portrait. The previous `scale=600:-2` produced a 600x338 landscape
/// image that `object-cover` then cropped down to a thin vertical slice — which
/// looked like a broken poster rather than a frame from the film.
String _coverFilter(int width, int height) =>
    'scale=$width:$height:force_original_aspect_ratio=increase,crop=$width:$height';

/// Grab one representative frame and write a poster and/or a backdrop from it.
///
/// Seeks to 20% through the film — the opening is often black leader and the end
/// is credits, so a fifth of the way in reliably looks like the film.
///
/// When both images are wanted this does a single ffmpeg pass with two outputs:
/// the seek and decode are the expensive part on a Pi, so running it twice would
/// double the cost for identical input.
///
/// [poster] and [backdrop] are absolute target paths; pass `null` for the one
/// that is not wanted (the original caller skips whichever TMDB already
/// supplied). [durationSec] comes from [probe] and drives the seek; a file of
/// unknown length falls back to a 5 second offset.
///
/// Never throws: an ffmpeg failure just yields `false` for that image, because a
/// missing poster must not block adding a film.
Future<ArtworkResult> extractArtwork(
  String filePath, {
  String? poster,
  String? backdrop,
  required double durationSec,
  void Function(String message)? log,
}) async {
  final seek = durationSec > 0 ? math.min(durationSec * 0.2, 600.0) : 5.0;
  final seekArg = seek.toStringAsFixed(2);
  final posterFilter = _coverFilter(POSTER_SIZE.width, POSTER_SIZE.height);
  final backdropFilter =
      _coverFilter(BACKDROP_SIZE.width, BACKDROP_SIZE.height);

  if (poster != null && backdrop != null) {
    try {
      await runProcess(
          'ffmpeg',
          <String>[
            '-y',
            '-ss',
            seekArg,
            '-i',
            filePath,
            '-filter_complex',
            '[0:v]$posterFilter[p];[0:v]$backdropFilter[b]',
            '-map',
            '[p]',
            '-frames:v',
            '1',
            '-q:v',
            '4',
            poster,
            '-map',
            '[b]',
            '-frames:v',
            '1',
            '-q:v',
            '4',
            backdrop,
          ],
          maxBuffer: 16 * 1024 * 1024);
      return ArtworkResult(
        poster: File(poster).existsSync(),
        backdrop: File(backdrop).existsSync(),
      );
    } on ProcessException catch (error) {
      // Fall through and try each one on its own before giving up.
      log?.call(
          'Combined artwork extraction failed (${error.message}); retrying per image.');
    }
  }

  Future<bool> single(String? target, String filter) async {
    if (target == null) return false;
    try {
      await runProcess(
          'ffmpeg',
          <String>[
            '-y',
            '-ss',
            seekArg,
            '-i',
            filePath,
            '-frames:v',
            '1',
            '-vf',
            filter,
            '-q:v',
            '4',
            target,
          ],
          maxBuffer: 8 * 1024 * 1024);
      return File(target).existsSync();
    } on ProcessException catch (error) {
      log?.call('Artwork extraction failed for $target (${error.message}).');
      return false;
    }
  }

  // The combined pass may have written one image before failing, so an existing
  // file short-circuits the single pass exactly as the original did.
  final posterOk = (poster != null && File(poster).existsSync()) ||
      await single(poster, posterFilter);
  final backdropOk = (backdrop != null && File(backdrop).existsSync()) ||
      await single(backdrop, backdropFilter);
  return ArtworkResult(poster: posterOk, backdrop: backdropOk);
}

/// Re-encode an image the admin supplied so it fits the slot it will be shown in.
///
/// Accepts anything ffmpeg can decode (JPEG, PNG, WebP…) and writes a JPEG at the
/// exact target size. An image that does not match the slot's ratio is
/// centre-cropped rather than squashed — the crop is what keeps the grid
/// alignment intact, and the admin sees the result immediately in the editor.
Future<bool> normalizeArtwork(
  String sourcePath,
  String outPath,
  ArtworkKind kind, {
  void Function(String message)? log,
}) {
  final size = kind == ArtworkKind.poster ? POSTER_SIZE : BACKDROP_SIZE;
  return normalizeImage(sourcePath, outPath, size, log: log);
}

/// Re-encode any image ffmpeg can decode into an exact-size, centre-cropped JPEG.
///
/// Returns `false` when the source is not a decodable image or the output could
/// not be written — the caller turns that into a 400 for the admin rather than a
/// 500, because "that file could not be read as an image" is user input, not a
/// server fault.
Future<bool> normalizeImage(
  String sourcePath,
  String outPath,
  ImageSize size, {
  void Function(String message)? log,
}) async {
  try {
    await runProcess(
        'ffmpeg',
        <String>[
          '-y',
          '-i',
          sourcePath,
          '-frames:v',
          '1',
          '-vf',
          _coverFilter(size.width, size.height),
          '-q:v',
          '3',
          outPath,
        ],
        maxBuffer: 32 * 1024 * 1024);
    return File(outPath).existsSync();
  } on ProcessException catch (error) {
    log?.call('Could not normalise image $sourcePath (${error.message}).');
    return false;
  }
}

// ----------------------------------------------------------------- conversion

/// Matches ffmpeg's `Duration: HH:MM:SS.ss` banner line.
final RegExp _durationPattern =
    RegExp(r'Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)');

/// Matches a legacy `time=HH:MM:SS.ss` progress line on ffmpeg's stderr.
final RegExp _timePattern = RegExp(r'time=\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)');

/// Matches a bare `HH:MM:SS.ss` clock, as used by the `out_time` progress key.
final RegExp _clockPattern = RegExp(r'^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$');

double? _matchClock(RegExp pattern, String line) {
  final match = pattern.firstMatch(line);
  if (match == null) return null;
  final hours = int.tryParse(match.group(1)!) ?? 0;
  final minutes = int.tryParse(match.group(2)!) ?? 0;
  final seconds = double.tryParse(match.group(3)!) ?? 0;
  return hours * 3600 + minutes * 60 + seconds;
}

/// Convert an incompatible file into a web-ready MP4.
///
/// Runs once, in the background, at low priority. Deliberately NOT realtime —
/// the Pi cannot transcode live, so this trades time for a file that will always
/// play. `+faststart` moves the moov atom to the front so playback and seeking
/// can begin before the whole file has been transferred.
///
/// Completion means "ffmpeg exited zero", the same contract as the original: the
/// caller stats the output and deletes the source itself.
///
/// Progress is reported through [onProgress] as `(percent, durationSec)`.
/// The original never reported anything, for a real reason worth recording: it
/// declared `let duration = 0` from the probed runtime but never assigned it, so
/// its `duration > 0` guard was always false. Porting that literally would ship
/// a progress bar that never moves, so duration is taken from [durationSec]
/// (pass the result of [probe]) and, failing that, parsed from the `Duration:`
/// line ffmpeg prints on stderr — and both the `-progress pipe:1` keys
/// (`out_time_ms` / `out_time_us` / `out_time`) and the `time=` stderr lines are
/// read, so either reporting path is honoured.
///
/// [niceLevel] is passed to `nice -n` so a conversion can never starve the web
/// server on a shared Pi. It defaults to the configured
/// [AppConfig.niceLevel] (10 unless the config says otherwise); `nice` is not
/// used on Windows, and it is skipped entirely when the level is `0`.
Future<void> convertToWebMp4(
  String inputPath,
  String outputPath, {
  void Function(double percent, double durationSec)? onProgress,
  int? niceLevel,
  double? durationSec,
  void Function(String message)? log,
}) async {
  final level = niceLevel ?? AppConfig.instance.niceLevel;

  final ffmpegArgs = <String>[
    '-y',
    '-i',
    inputPath,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '21',
    '-profile:v',
    'high',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-ac',
    '2',
    '-movflags',
    '+faststart',
    '-progress',
    'pipe:1',
    '-nostats',
    outputPath,
  ];

  // The Node version always wrapped ffmpeg in `nice`. Keep that on every
  // platform that has the binary; on Windows there is no `nice`, so ffmpeg runs
  // directly rather than failing to start.
  //
  // `ffmpeg` is an *argument* of `nice`, not the executable being started, so it
  // has to sit inside the argument list. Dropping it makes `nice` itself try to
  // parse ffmpeg's own flags and the whole thing dies with
  // `nice: illegal option -- y`.
  final useNice = !Platform.isWindows && level != 0;
  final executable = useNice ? 'nice' : 'ffmpeg';
  final arguments =
      useNice ? <String>['-n', '$level', 'ffmpeg', ...ffmpegArgs] : ffmpegArgs;

  final Process process;
  try {
    process = await Process.start(executable, arguments);
  } on ProcessException catch (error) {
    throw ProcessException(
        executable, arguments, error.message, error.errorCode);
  }

  var duration = durationSec ?? 0;
  final stderrTail = StringBuffer();

  void report(double elapsedSeconds) {
    if (onProgress == null || duration <= 0) return;
    final percent = math.min(100.0, (elapsedSeconds / duration) * 100);
    onProgress(percent, duration);
  }

  // ffmpeg's `-progress pipe:1` keys. `out_time_ms` is microseconds in practice
  // despite the name — that is what the Node code divided by 1_000_000, and
  // changing the divisor here would report progress 1000x off.
  final progressDone = process.stdout
      .transform(utf8.decoder)
      .transform(const LineSplitter())
      .listen((line) {
    final split = line.indexOf('=');
    if (split <= 0) return;
    final key = line.substring(0, split).trim();
    final value = line.substring(split + 1).trim();
    switch (key) {
      case 'out_time_ms':
      case 'out_time_us':
        final micros = double.tryParse(value);
        if (micros != null) report(micros / 1000000);
      case 'out_time':
        final parsed = _matchClock(_clockPattern, value);
        if (parsed != null) report(parsed);
    }
  }).asFuture<void>();

  // stderr carries the `Duration:` banner and the human-readable `time=` lines.
  final stderrDone = process.stderr
      .transform(utf8.decoder)
      .transform(const LineSplitter())
      .listen((line) {
    if (stderrTail.length < 4096) {
      stderrTail.write(line);
      stderrTail.write('\n');
    }
    if (duration <= 0) {
      final parsed = _matchClock(_durationPattern, line);
      if (parsed != null && parsed > 0) duration = parsed;
    }
    final elapsed = _matchClock(_timePattern, line);
    if (elapsed != null) report(elapsed);
  }).asFuture<void>();

  final exitCode = await process.exitCode;
  await progressDone;
  await stderrDone;

  if (exitCode != 0) {
    final message = stderrTail.toString().trim();
    log?.call('Conversion of $inputPath failed (exit $exitCode): $message');
    throw ProcessException(executable, arguments, message, exitCode);
  }
}
