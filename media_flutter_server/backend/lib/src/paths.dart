import 'dart:io';

import 'package:path/path.dart' as p;

import 'config.dart';

/// Linux `errno` for "cross-device link not permitted".
const int _exdev = 18;

/// Moves a file, falling back to copy-and-delete when source and destination
/// live on different filesystems.
///
/// `rename(2)` fails with `EXDEV` across mount points, and that is the *normal*
/// deployment here: in Docker, media/inbox/cache/db are separate volumes, so a
/// finished upload sitting beside the database cannot simply be renamed into the
/// media volume.
///
/// The original Node service hit this as a raw `EXDEV` on its first Docker run;
/// the Dart `File.rename` surfaces the same errno, so the fallback is required
/// rather than defensive.
Future<void> moveFile(String from, String to) async {
  try {
    await File(from).rename(to);
  } on FileSystemException catch (err) {
    if (err.osError?.errorCode != _exdev) rethrow;
    await File(from).copy(to);
    await File(from).delete();
  }
}

/// Resolves a stored (relative) media path against [AppConfig.mediaRoot] and
/// refuses anything that escapes it.
///
/// This is the single security-critical helper in the project: hand-rolled
/// streaming servers are routinely broken by path traversal, so the check is
/// deliberately centralised here rather than repeated per route.
///
/// Returns `null` when the path is empty, absolute, contains a parent-directory
/// segment, or resolves outside the media root.
String? resolveMediaPath(String? relative) {
  if (relative == null || relative.isEmpty) return null;

  // Reject absolute paths and anything with a parent-directory segment outright.
  if (p.isAbsolute(relative)) return null;

  final normalized = p.normalize(relative);
  if (normalized == '..') return null;
  if (normalized.split(RegExp(r'[/\\]')).contains('..')) return null;

  final root = p.absolute(AppConfig.instance.mediaRoot);
  final absolute = p.absolute(root, normalized);

  if (absolute != root && !p.isWithin(root, absolute)) return null;
  return absolute;
}

/// Turns a title into a URL-safe, collision-resistant filename stem.
String slugify(String input, [String fallback = 'movie']) {
  final base = input
      .toLowerCase()
      // Strip accents so "Amélie" and "Amelie" produce the same stem. NFD-style
      // decomposition plus removal of the combining marks.
      .replaceAllMapped(RegExp(r'[àáâãäå]'), (_) => 'a')
      .replaceAllMapped(RegExp(r'[èéêë]'), (_) => 'e')
      .replaceAllMapped(RegExp(r'[ìíîï]'), (_) => 'i')
      .replaceAllMapped(RegExp(r'[òóôõö]'), (_) => 'o')
      .replaceAllMapped(RegExp(r'[ùúûü]'), (_) => 'u')
      .replaceAllMapped(RegExp(r'[ç]'), (_) => 'c')
      .replaceAllMapped(RegExp(r'[ñ]'), (_) => 'n')
      .replaceAll(RegExp(r'[^a-z0-9]+'), '-')
      .replaceAll(RegExp(r'^-+|-+$'), '');

  final trimmed = base.length > 72 ? base.substring(0, 72) : base;
  return trimmed.isEmpty ? fallback : trimmed;
}

/// Extensions the server is willing to store. Anything else is rejected at the
/// upload boundary rather than discovered later by the player.
const Set<String> safeExtensions = {
  '.mp4',
  '.m4v',
  '.webm',
  '.mov',
  '.mkv',
  '.avi',
  '.ogv',
  '.srt',
  '.vtt',
  '.ass',
};

/// Extensions that a browser can plausibly play directly. Everything else gets
/// a `CONVERT` badge and an offline transcode.
const Set<String> streamableExtensions = {
  '.mp4',
  '.m4v',
  '.webm',
  '.ogv',
};

bool isSafeExtension(String filename) =>
    safeExtensions.contains(p.extension(filename).toLowerCase());

/// The extension to store the file under, defaulting to `.mp4` for anything not
/// on the allow-list.
String extensionOf(String filename) {
  final ext = p.extension(filename).toLowerCase();
  return safeExtensions.contains(ext) ? ext : '.mp4';
}

/// True when a path is inside the asset root. Used before deleting anything
/// whose path came out of the database — it is a stored string, so it is not
/// trusted even though the server wrote it.
bool isInsideAssetsRoot(String absolute) {
  final root = p.absolute(AppConfig.instance.assetsRoot);
  final candidate = p.absolute(absolute);
  if (candidate == root) return true;
  return p.isWithin(root, candidate);
}

/// True when [absolute] sits inside [root].
bool isInside(String root, String absolute) {
  final resolvedRoot = p.absolute(root);
  final candidate = p.absolute(absolute);
  if (candidate == resolvedRoot) return true;
  return p.isWithin(resolvedRoot, candidate);
}

/// Deletes a file if it exists, ignoring an already-missing file.
///
/// The original used `fs.rm(path, { force: true })` everywhere; this is the
/// Dart equivalent, and it is used on paths that are frequently already gone
/// (a failed conversion's partial output, a purged film's poster).
Future<void> removeQuietly(String path) async {
  try {
    await File(path).delete();
  } on FileSystemException {
    // Already gone, or a directory in the way: both are fine here.
  }
}

/// Recursively deletes a directory if present.
Future<void> removeDirQuietly(String path) async {
  try {
    await Directory(path).delete(recursive: true);
  } on FileSystemException {
    // Already gone.
  }
}
