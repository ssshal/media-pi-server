import path from "node:path";
import fsp from "node:fs/promises";
import crypto from "node:crypto";
import { config } from "../config";
import { db, type TrackRow, type BookRow } from "../db";
import { probeAudio } from "./ffprobe";
import { moveFile, slugify, audioExtensionOf, isPdf } from "./paths";

/**
 * Ingestion for the two small libraries: music and books.
 *
 * Films get the full treatment — TMDB enrichment, generated artwork, a
 * conversion queue — because a film has metadata worth chasing and a picture
 * worth showing. A song is a title, a singer and a file, and a book is a title,
 * an author and a PDF. Anything else would be metadata nobody asked for and, on
 * the public side, artwork that must not be shown anyway.
 *
 * What the two share with film ingestion is the ordering: the file is written
 * into the media volume FIRST, and only then is a row inserted. A row whose file
 * is missing is worse than no row — the library would offer a track that cannot
 * play, and the admin would have nothing to delete.
 */

/** Filenames are readable and collision-free: a slug, plus a short random tag. */
function storageName(dir: string, title: string, ext: string): string {
  const slug = slugify(title, dir === "books" ? "book" : "track").slice(0, 60);
  return `${dir}/${slug}-${crypto.randomUUID().slice(0, 8)}${ext}`;
}

/**
 * Best guess at "artist" and "song" from a filename.
 *
 * "Artist - Title.mp3" is the convention nearly every ripper and downloader
 * uses, so it is worth honouring; anything else is treated as a bare title. The
 * admin sees both fields pre-filled and can simply type over them, which is why
 * a wrong guess costs nothing.
 */
export function parseTrackFilename(filename: string): { title: string; artist: string } {
  const base = path.basename(filename, path.extname(filename))
    .replace(/[_]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();

  // Split on the first separator — a title may legitimately contain a dash.
  const match = /^(.*?)\s+[-–—]\s+(.*)$/.exec(base);
  if (match && match[1].trim() && match[2].trim()) {
    return { artist: match[1].trim(), title: match[2].trim() };
  }
  return { title: base || "Untitled track", artist: "" };
}

/** Same idea for books: "Author - Title.pdf" or just "Title.pdf". */
export function parseBookFilename(filename: string): { title: string; author: string } {
  const base = path.basename(filename, path.extname(filename))
    .replace(/[_]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();

  const match = /^(.*?)\s+[-–—]\s+(.*)$/.exec(base);
  if (match && match[1].trim() && match[2].trim()) {
    return { author: match[1].trim(), title: match[2].trim() };
  }
  return { title: base || "Untitled book", author: "" };
}

export type SaveTrackInput = {
  /** The uploaded file, already written to a temporary path. */
  tempPath: string;
  originalFilename: string;
  title?: string | null;
  artist?: string | null;
};

/**
 * Move an uploaded song into the media volume and record it.
 *
 * The probe is not decoration: ffprobe is what distinguishes a real audio file
 * from a renamed document, and it is the only source of the duration the list
 * shows. A file that cannot be probed as audio is refused and the temporary
 * upload is left for the caller to clean up.
 */
export async function saveTrack(input: SaveTrackInput): Promise<TrackRow> {
  const guessed = parseTrackFilename(input.originalFilename);
  const title = (input.title?.trim() || guessed.title).trim();
  const artist = (input.artist?.trim() ?? guessed.artist).trim();

  let probed;
  try {
    probed = await probeAudio(input.tempPath);
  } catch {
    throw Object.assign(
      new Error("That file could not be read as audio. Use MP3, M4A, AAC, OGG, OPUS, FLAC or WAV."),
      { statusCode: 400 }
    );
  }

  const relative = storageName("music", title, audioExtensionOf(input.originalFilename));
  const absolute = path.join(config.mediaRoot, relative);
  await fsp.mkdir(path.dirname(absolute), { recursive: true });
  await moveFile(input.tempPath, absolute);
  const stat = await fsp.stat(absolute);

  const info = db.prepare(`
    INSERT INTO tracks (title, artist, file_path, file_bytes, duration_sec, audio_codec, bitrate)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    title,
    artist,
    relative,
    stat.size,
    Math.round(probed.durationSec),
    probed.audioCodec,
    Math.round(probed.bitrate)
  );

  return db.prepare("SELECT * FROM tracks WHERE id = ?").get(Number(info.lastInsertRowid)) as TrackRow;
}

export type SaveBookInput = {
  tempPath: string;
  originalFilename: string;
  title?: string | null;
  author?: string | null;
};

/**
 * Move an uploaded PDF into the media volume and record it.
 *
 * The extension is checked, but the magic bytes are what decide: a reader that
 * opens a document which is not actually a PDF shows an error page, and the
 * admin would have no idea why. A file starting with `%PDF-` is a PDF whatever
 * it is called.
 */
export async function saveBook(input: SaveBookInput): Promise<BookRow> {
  if (!isPdf(input.originalFilename)) {
    throw Object.assign(new Error("Books must be PDF files."), { statusCode: 400 });
  }

  const handle = await fsp.open(input.tempPath, "r");
  try {
    const header = Buffer.alloc(5);
    const { bytesRead } = await handle.read(header, 0, 5, 0);
    if (bytesRead < 5 || header.toString("latin1") !== "%PDF-") {
      throw Object.assign(new Error("That file is not a PDF."), { statusCode: 400 });
    }
  } finally {
    await handle.close();
  }

  const guessed = parseBookFilename(input.originalFilename);
  const title = (input.title?.trim() || guessed.title).trim();
  const author = (input.author?.trim() ?? guessed.author).trim();

  const relative = storageName("books", title, ".pdf");
  const absolute = path.join(config.mediaRoot, relative);
  await fsp.mkdir(path.dirname(absolute), { recursive: true });
  await moveFile(input.tempPath, absolute);
  const stat = await fsp.stat(absolute);

  const info = db.prepare(`
    INSERT INTO books (title, author, file_path, file_bytes) VALUES (?, ?, ?, ?)
  `).run(title, author, relative, stat.size);

  return db.prepare("SELECT * FROM books WHERE id = ?").get(Number(info.lastInsertRowid)) as BookRow;
}
