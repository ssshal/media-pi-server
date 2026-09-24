import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import fs from "node:fs";
import { config } from "../config";

const run = promisify(execFile);

export type ProbeResult = {
  durationSec: number;
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string;
  bitrate: number;
  browserSafe: boolean;
  reason?: string;
};

const BROWSER_CONTAINERS = new Set([".mp4", ".m4v", ".mov", ".webm"]);
const BROWSER_VIDEO = new Set(["h264", "avc1", "vp8", "vp9", "av1"]);
const BROWSER_AUDIO = new Set(["aac", "mp3", "opus", "vorbis"]);

/**
 * Read the technical properties of a media file.
 *
 * Also decides whether a browser can play it directly. The Pi has no hardware
 * video encoder, so "not browser safe" means the file goes through a one-off
 * background conversion rather than a live transcode.
 */
export async function probe(filePath: string, containerExtension?: string): Promise<ProbeResult> {
  const { stdout } = await run("ffprobe", [
    "-v", "error",
    "-print_format", "json",
    "-show_format",
    "-show_streams",
    filePath
  ], { maxBuffer: 16 * 1024 * 1024 });

  const info = JSON.parse(stdout);
  const video = (info.streams ?? []).find((s: any) => s.codec_type === "video") ?? {};
  const audio = (info.streams ?? []).find((s: any) => s.codec_type === "audio") ?? {};

  // Callers pass the *original* filename's extension when probing an upload,
  // because in-progress uploads live in a temp file ending in .part — reading
  // the extension off that path would wrongly flag every film as unconvertible.
  const ext = (containerExtension ?? path.extname(filePath)).toLowerCase();
  const durationSec = Number(info.format?.duration ?? 0);
  const videoCodec = String(video.codec_name ?? "unknown");
  const audioCodec = String(audio.codec_name ?? "none");

  let browserSafe = true;
  let reason: string | undefined;

  if (!BROWSER_CONTAINERS.has(ext)) {
    browserSafe = false;
    reason = `container ${ext.replace(".", "").toUpperCase()} is not directly playable in browsers`;
  } else if (!BROWSER_VIDEO.has(videoCodec)) {
    browserSafe = false;
    reason = `video codec ${videoCodec.toUpperCase()} is not widely supported in browsers`;
  } else if (audio.codec_name && !BROWSER_AUDIO.has(audioCodec)) {
    browserSafe = false;
    reason = `audio codec ${audioCodec.toUpperCase()} is not widely supported in browsers`;
  }

  return {
    durationSec,
    width: Number(video.width ?? 0),
    height: Number(video.height ?? 0),
    videoCodec,
    audioCodec,
    bitrate: Number(info.format?.bit_rate ?? 0),
    browserSafe,
    reason
  };
}

/** Posters are rendered in a 2:3 portrait slot. */
export const POSTER_SIZE = { width: 600, height: 900 };
/** Backdrops are rendered 16:9 behind the hero and the film page. */
export const BACKDROP_SIZE = { width: 1280, height: 720 };
/**
 * Carousel slides are full-bleed banners, so they are cut wider and larger than
 * a backdrop. 16:9 at 1920 keeps a screenshot or a phone photo usable without
 * the file being big enough to hurt on the Pi.
 */
export const CAROUSEL_SIZE = { width: 1920, height: 1080 };

/**
 * Build the ffmpeg filter that fits any source image into an exact box.
 *
 * `force_original_aspect_ratio=increase` scales the source until it *covers*
 * the target box and `crop` trims the overflow. Scaling to a fixed size would
 * distort the image; fitting it *inside* the box would letterbox it.
 *
 * This matters because a frame from a 16:9 film is landscape, but a poster slot
 * is 2:3 portrait. The previous `scale=600:-2` produced a 600x338 landscape
 * image that `object-cover` then cropped down to a thin vertical slice — which
 * looked like a broken poster rather than a frame from the film.
 */
function coverFilter(width: number, height: number): string {
  return `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`;
}

/**
 * Grab one representative frame and write a poster and/or a backdrop from it.
 *
 * Seeks to 20% through the film — the opening is often black leader and the end
 * is credits, so a fifth of the way in reliably looks like the film.
 *
 * When both images are wanted this does a single ffmpeg pass with two outputs:
 * the seek and decode are the expensive part on a Pi, so running it twice would
 * double the cost for identical input.
 */
export async function extractArtwork(
  filePath: string,
  out: { poster?: string | null; backdrop?: string | null; durationSec: number }
): Promise<{ poster: boolean; backdrop: boolean }> {
  const seek = out.durationSec > 0 ? Math.min(out.durationSec * 0.2, 600) : 5;
  const seekArg = String(seek.toFixed(2));
  const p = coverFilter(POSTER_SIZE.width, POSTER_SIZE.height);
  const b = coverFilter(BACKDROP_SIZE.width, BACKDROP_SIZE.height);

  if (out.poster && out.backdrop) {
    try {
      await run("ffmpeg", [
        "-y", "-ss", seekArg, "-i", filePath,
        "-filter_complex", `[0:v]${p}[p];[0:v]${b}[b]`,
        "-map", "[p]", "-frames:v", "1", "-q:v", "4", out.poster,
        "-map", "[b]", "-frames:v", "1", "-q:v", "4", out.backdrop
      ], { maxBuffer: 16 * 1024 * 1024 });
      return { poster: fs.existsSync(out.poster), backdrop: fs.existsSync(out.backdrop) };
    } catch {
      // Fall through and try each one on its own before giving up.
    }
  }

  const single = async (target: string | null | undefined, filter: string) => {
    if (!target) return false;
    try {
      await run("ffmpeg", [
        "-y", "-ss", seekArg, "-i", filePath,
        "-frames:v", "1", "-vf", filter, "-q:v", "4", target
      ], { maxBuffer: 8 * 1024 * 1024 });
      return fs.existsSync(target);
    } catch {
      return false;
    }
  };

  const poster = fs.existsSync(out.poster ?? "") || (await single(out.poster, p));
  const backdrop = fs.existsSync(out.backdrop ?? "") || (await single(out.backdrop, b));
  return { poster, backdrop };
}

/**
 * Re-encode an image the admin supplied so it fits the slot it will be shown in.
 *
 * Accepts anything ffmpeg can decode (JPEG, PNG, WebP…) and writes a JPEG at the
 * exact target size. An image that does not match the slot's ratio is
 * centre-cropped rather than squashed — the crop is what keeps the grid
 * alignment intact, and the admin sees the result immediately in the editor.
 */
export async function normalizeArtwork(
  sourcePath: string,
  outPath: string,
  kind: "poster" | "backdrop"
): Promise<boolean> {
  const size = kind === "poster" ? POSTER_SIZE : BACKDROP_SIZE;
  return normalizeImage(sourcePath, outPath, size);
}

/** Re-encode any image ffmpeg can decode into an exact-size, centre-cropped JPEG. */
export async function normalizeImage(
  sourcePath: string,
  outPath: string,
  size: { width: number; height: number }
): Promise<boolean> {
  try {
    await run("ffmpeg", [
      "-y", "-i", sourcePath,
      "-frames:v", "1", "-vf", coverFilter(size.width, size.height),
      "-q:v", "3", outPath
    ], { maxBuffer: 32 * 1024 * 1024 });
    return fs.existsSync(outPath);
  } catch {
    return false;
  }
}

/**
 * Convert an incompatible file into a web-ready MP4.
 *
 * Runs once, in the background, at low priority. Deliberately NOT realtime —
 * the Pi cannot transcode live, so this trades time for a file that will always
 * play. `+faststart` moves the moov atom to the front so playback and seeking
 * can begin before the whole file has been transferred.
 */
export function convertToWebMp4(
  inputPath: string,
  outputPath: string,
  onProgress?: (percent: number, durationSec: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const args = [
      "ffmpeg", "-y",
      "-i", inputPath,
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-profile:v", "high", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "192k", "-ac", "2",
      "-movflags", "+faststart",
      "-progress", "pipe:1", "-nostats",
      outputPath
    ];

    const child = execFile(
      "nice", ["-n", String(config.niceLevel), ...args],
      { maxBuffer: 32 * 1024 * 1024 },
      (err) => (err ? reject(err) : resolve())
    );

    if (onProgress && child.stdout) {
      let duration = 0;
      child.stdout.on("data", (buf: Buffer) => {
        for (const line of buf.toString().split("\n")) {
          const [key, value] = line.split("=");
          if (key === "out_time_ms" && duration > 0) {
            onProgress(Math.min(100, (Number(value) / 1_000_000 / duration) * 100), duration);
          }
        }
      });
    }
  });
}

export { run as runProcess };
