import path from "node:path";
import fsp from "node:fs/promises";
import { config } from "../config";

/**
 * Move a file, falling back to copy-and-delete when source and destination live
 * on different filesystems.
 *
 * fs.rename fails with EXDEV across mount points, and that is the *normal*
 * deployment here: in Docker, media/inbox/cache/db are separate volumes, so a
 * finished upload sitting beside the database cannot simply be renamed into the
 * media volume.
 */
export async function moveFile(from: string, to: string): Promise<void> {
  try {
    await fsp.rename(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    await fsp.copyFile(from, to);
    await fsp.unlink(from);
  }
}

/**
 * Resolve a stored (relative) media path against MEDIA_ROOT and refuse anything
 * that escapes it. This is the single security-critical helper in the project:
 * hand-rolled streaming servers are routinely broken by path traversal.
 */
export function resolveMediaPath(relative: string): string | null {
  if (!relative) return null;
  // Reject absolute paths and anything with a parent-directory segment outright.
  if (path.isAbsolute(relative)) return null;
  const normalized = path.normalize(relative);
  if (normalized.startsWith("..") || normalized.includes(`..${path.sep}`)) return null;

  const absolute = path.resolve(config.mediaRoot, normalized);
  const root = path.resolve(config.mediaRoot);
  if (absolute !== root && !absolute.startsWith(root + path.sep)) return null;
  return absolute;
}

/** Turn a title into a URL-safe, collision-resistant filename stem. */
export function slugify(input: string, fallback = "movie"): string {
  const base = input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 72);
  return base || fallback;
}

const SAFE_EXTENSIONS = new Set([
  ".mp4", ".m4v", ".webm", ".mov", ".mkv", ".avi", ".ogv",
  ".srt", ".vtt", ".ass"
]);

export function isSafeExtension(filename: string): boolean {
  return SAFE_EXTENSIONS.has(path.extname(filename).toLowerCase());
}

export function extensionOf(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  return isSafeExtension(filename) ? ext : ".mp4";
}

/**
 * Audio the browser can be asked to play.
 *
 * Every one of these is decodable by current Chrome, Firefox and Safari. The
 * upload is still probed with ffprobe — this set only decides the filename and
 * the `Content-Type`, so an unusual but valid container is never rejected on
 * its extension alone.
 */
const AUDIO_EXTENSIONS = new Set([
  ".mp3", ".m4a", ".m4b", ".aac", ".ogg", ".oga", ".opus", ".flac", ".wav", ".weba"
]);

export function isAudioExtension(filename: string): boolean {
  return AUDIO_EXTENSIONS.has(path.extname(filename).toLowerCase());
}

export function audioExtensionOf(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  return isAudioExtension(filename) ? ext : ".mp3";
}

/**
 * The MIME type for a stored audio file.
 *
 * This is not cosmetic: `<audio src>` gets no filename extension to sniff when
 * the URL ends in `/stream`, and a wrong type makes Safari refuse the file
 * outright.
 */
const AUDIO_MIME: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".m4b": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".flac": "audio/flac",
  ".wav": "audio/wav",
  ".weba": "audio/webm"
};

export function audioMimeType(filename: string): string {
  return AUDIO_MIME[path.extname(filename).toLowerCase()] ?? "application/octet-stream";
}

/** Books are PDFs and nothing else — there is no reader for anything else. */
export function isPdf(filename: string): boolean {
  return path.extname(filename).toLowerCase() === ".pdf";
}
