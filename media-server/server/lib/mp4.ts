import fsp from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * Containers we can inspect and repair ourselves. Matroska and WebM are not in
 * here on purpose: they have no moov atom and no fragmentation flag to worry
 * about, so there is nothing for this module to say about them.
 */
const ISO_BMFF_EXTENSIONS = new Set([".mp4", ".m4v", ".mov"]);

/** One ISO-BMFF box header, as read off disk. */
type Box = { type: string; offset: number; size: number; headerSize: number };

export type Mp4Layout = {
  /** True when the file starts with `ftyp` — i.e. it really is an ISO-BMFF file. */
  isIsoBmff: boolean;
  /** The `moov` atom, which carries the sample tables every player needs. */
  hasMoov: boolean;
  /** A `mvex` inside `moov` means the file is fragmented (DASH/HLS style). */
  fragmented: boolean;
  /** Duration from `mvhd`, in seconds. Null when there is no readable `moov`. */
  durationSec: number | null;
};

/**
 * Walk the boxes in `[start, end)`, yielding one header at a time.
 *
 * Only headers are read — 16 bytes each — and the file is then seeked past the
 * payload, so a 4 GB film costs a handful of small reads rather than a scan.
 * A box that claims a size the file cannot hold ends the walk: that is what a
 * truncated download looks like, and inventing boxes past it would only
 * manufacture a layout the file does not have.
 */
async function* boxesIn(
  fh: fsp.FileHandle,
  start: number,
  end: number
): AsyncGenerator<Box> {
  let pos = start;
  while (pos + 8 <= end) {
    const header = Buffer.alloc(16);
    const { bytesRead } = await fh.read(header, 0, 16, pos);
    if (bytesRead < 8) return;

    let size = header.readUInt32BE(0);
    const type = header.toString("latin1", 4, 8);
    let headerSize = 8;

    if (size === 1) {
      // 64-bit extended size, for boxes past 4 GB.
      if (bytesRead < 16) return;
      size = Number(header.readBigUInt64BE(8));
      headerSize = 16;
    } else if (size === 0) {
      // "To the end of the file", which is legal and used by mdat.
      size = end - pos;
    }

    if (size < headerSize || pos + size > end) return;
    yield { type, offset: pos, size, headerSize };
    pos += size;
  }
}

/** Read `mvhd` (movie header) and return its duration in seconds. */
async function readMvhdDuration(fh: fsp.FileHandle, box: Box): Promise<number | null> {
  const buf = Buffer.alloc(32);
  const { bytesRead } = await fh.read(buf, 0, 32, box.offset + box.headerSize);
  if (bytesRead < 20) return null;

  const version = buf.readUInt8(0);
  // version 0: creation(4) modification(4) timescale(4) duration(4)
  // version 1: creation(8) modification(8) timescale(4) duration(8)
  const timescale = version === 1 ? buf.readUInt32BE(20) : buf.readUInt32BE(12);
  const duration =
    version === 1 ? Number(buf.readBigUInt64BE(24)) : buf.readUInt32BE(16);

  if (!timescale) return null;
  return duration / timescale;
}

/**
 * Describe an MP4's container layout without decoding it.
 *
 * This exists because "is it an MP4?" is not the question that matters. A
 * fragmented MP4 (one with `mvex` in its `moov`) is a perfectly valid file that
 * ffprobe reads happily — and that Chrome will spend ten seconds thrashing
 * against before it plays, because the browser looks for a `sidx` segment index
 * to build its seek bar from, finds none, and has no `mvhd` duration to fall
 * back on. The film plays, eventually, so nothing looks broken enough to fix.
 *
 * So the useful question is "does this file carry a duration and a sample table
 * a browser can start from?", which is what this answers.
 */
export async function inspectMp4(filePath: string): Promise<Mp4Layout> {
  const stat = await fsp.stat(filePath);
  const fh = await fsp.open(filePath, "r");
  const empty: Mp4Layout = {
    isIsoBmff: false,
    hasMoov: false,
    fragmented: false,
    durationSec: null
  };

  try {
    let first: Box | null = null;
    let moov: Box | null = null;

    for await (const box of boxesIn(fh, 0, stat.size)) {
      if (!first) first = box;
      if (box.type === "moov") moov = box;
    }

    // Every ISO-BMFF file opens with `ftyp`. Without it this is not our file to
    // judge — an MPEG-TS or a raw stream can coincidentally contain the bytes
    // "moov" and must not be reported as broken.
    if (!first || first.type !== "ftyp") return empty;

    // No moov at all: the index was never written. A truncated download or an
    // interrupted conversion, and nothing downstream can reconstruct it.
    if (!moov) {
      return { isIsoBmff: true, hasMoov: false, fragmented: false, durationSec: null };
    }

    let fragmented = false;
    let durationSec: number | null = null;

    for await (const child of boxesIn(fh, moov.offset + moov.headerSize, moov.offset + moov.size)) {
      if (child.type === "mvex") fragmented = true;
      if (child.type === "mvhd") durationSec = await readMvhdDuration(fh, child);
    }

    return { isIsoBmff: true, hasMoov: true, fragmented, durationSec };
  } finally {
    await fh.close();
  }
}

/**
 * Guarantee that a freshly-arrived MP4 is one a browser can start playing from
 * its first request — rewriting the container when it is not.
 *
 * Called on the way in, before the file is moved into the library, so a bad
 * container never reaches the library at all. Two outcomes:
 *
 *  - **Fragmented or duration-less.** Rewritten as a plain progressive MP4 with
 *    `-movflags +faststart`. This is a stream copy, so the video and audio
 *    bitstreams are untouched and the picture is bit-for-bit what arrived; only
 *    the index is rebuilt. A 128 MB film takes about a second.
 *
 *  - **No moov.** Refused outright. There is no index to rebuild and no way to
 *    guess one, so accepting the file would only put a film in the library that
 *    can never play.
 *
 * Anything that is not an MP4 is left alone and reported as unchanged.
 */
export async function ensureProgressiveMp4(
  filePath: string,
  extension: string,
  log: (message: string) => void = () => {}
): Promise<{ repaired: boolean }> {
  if (!ISO_BMFF_EXTENSIONS.has(extension.toLowerCase())) return { repaired: false };

  let layout: Mp4Layout;
  try {
    layout = await inspectMp4(filePath);
  } catch {
    // Unreadable at this level is not this module's verdict to give; the probe
    // that follows reports it in the caller's own words.
    return { repaired: false };
  }
  if (!layout.isIsoBmff) return { repaired: false };

  if (!layout.hasMoov) {
    throw Object.assign(
      new Error(
        "That MP4 has no index (moov atom), so the file is incomplete — usually an " +
          "interrupted download or copy. It cannot be repaired; please supply the file again."
      ),
      { statusCode: 400 }
    );
  }

  // A progressive MP4 with a real duration is exactly what a browser wants.
  if (!layout.fragmented && layout.durationSec) return { repaired: false };

  log(
    layout.fragmented
      ? "Rewriting the MP4 index (the file is a fragmented MP4, which browsers load slowly)…"
      : "Rewriting the MP4 index (the file reports no duration)…"
  );

  // ffmpeg picks its output muxer from the extension, and an in-progress upload
  // is a `.part` file, so the rewrite target must carry a real `.mp4` suffix.
  // `-f mp4` is passed as well rather than relying on that alone.
  const temp = filePath.replace(/\.[^./\\]+$/, "") + ".progressive.mp4";
  try {
    await run(
      "ffmpeg",
      ["-y", "-v", "error", "-i", filePath, "-c", "copy", "-f", "mp4",
       "-movflags", "+faststart", temp],
      { maxBuffer: 32 * 1024 * 1024 }
    );

    // Never trust the rewrite: read the result back before it replaces the
    // original. A file that still cannot be seeked is worse than one that was
    // merely slow, because it would look fixed.
    const after = await inspectMp4(temp);
    if (!after.hasMoov || after.fragmented || !after.durationSec) {
      throw new Error("the rewrite did not produce a seekable index");
    }

    await fsp.rename(temp, filePath);
    return { repaired: true };
  } catch (err) {
    await fsp.rm(temp, { force: true });
    throw Object.assign(
      new Error(
        "That file is a fragmented MP4 and could not be rewritten for streaming: " +
          (err as Error).message
      ),
      { statusCode: 400 }
    );
  }
}
