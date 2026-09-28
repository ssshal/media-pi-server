import type { FastifyInstance } from "fastify";
import type { Readable } from "node:stream";
import path from "node:path";
import fsp from "node:fs/promises";
import fs from "node:fs";
import crypto from "node:crypto";
import { pipeline } from "node:stream/promises";
import { db, type TrackRow, type BookRow } from "../db";
import { config } from "../config";
import { resolveMediaPath } from "../lib/paths";
import { parseIds } from "../lib/parse-ids";
import { saveTrack, saveBook } from "../lib/library";

/**
 * Admin CRUD for music and books.
 *
 * Registered as a child plugin of the admin routes, so it inherits both the
 * `/api/admin` prefix and the sign-in hook above it without restating either.
 *
 * The body of every upload is the raw file, matching the artwork, carousel and
 * ads endpoints — no multipart parser, and the bytes are piped straight to disk
 * rather than buffered. Titles and singers travel in the query string, which is
 * what lets one POST carry a file and its metadata without a form encoding.
 */

/** A generous ceiling; a long lossless track or a scanned book can be large. */
const MAX_UPLOAD_BYTES = 256 * 1024 * 1024;

/**
 * Delete a stored file, refusing anything outside the media volume.
 *
 * The path came out of our own database, but it is still a stored string that
 * gets turned into an unlink — so it goes through the same traversal guard the
 * streaming routes use.
 */
async function removeStoredFile(relative: string): Promise<void> {
  const absolute = resolveMediaPath(relative);
  if (!absolute) return;
  const root = path.resolve(config.mediaRoot) + path.sep;
  if (!path.resolve(absolute).startsWith(root)) return;
  await fsp.rm(absolute, { force: true });
}

/** Write a raw request body to a temporary file and hand back the path. */
async function receiveUpload(body: unknown): Promise<string> {
  await fsp.mkdir(config.uploadsRoot, { recursive: true });
  const temp = path.join(config.uploadsRoot, "library-" + crypto.randomUUID());
  await pipeline(body as Readable, fs.createWriteStream(temp));
  return temp;
}

/** Trimmed, length-capped string from a query parameter. */
function textParam(value: unknown, max = 200): string | null {
  if (value === undefined || value === null) return null;
  return String(value).trim().slice(0, max);
}

export default async function adminLibraryRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------------ music
  app.get("/tracks", async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const where: string[] = [];
    const params: string[] = [];
    if (q.q?.trim()) {
      where.push("(title LIKE ? COLLATE NOCASE OR artist LIKE ? COLLATE NOCASE)");
      const needle = `%${q.q.trim()}%`;
      params.push(needle, needle);
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    return {
      tracks: db.prepare(`SELECT * FROM tracks ${clause} ORDER BY created_at DESC, id DESC LIMIT 500`)
        .all(...params) as TrackRow[]
    };
  });

  app.post("/tracks", { bodyLimit: MAX_UPLOAD_BYTES }, async (req, reply) => {
    const query = req.query as Record<string, string | undefined>;
    const temp = await receiveUpload(req.body);
    try {
      const track = await saveTrack({
        tempPath: temp,
        // The browser sends the original filename so the extension survives;
        // the temp file's own name is meaningless.
        originalFilename: textParam(query.filename) ?? "track.mp3",
        title: textParam(query.title),
        artist: textParam(query.artist)
      });
      return reply.code(201).send(track);
    } catch (err) {
      return reply.code((err as { statusCode?: number }).statusCode ?? 500).send({ error: (err as Error).message });
    } finally {
      // A no-op when the file was moved into the library; essential when the
      // upload was rejected and it is still sitting in the temp area.
      await fsp.rm(temp, { force: true });
    }
  });

  /** Rename a song or correct who sang it. The file is never touched. */
  app.patch("/tracks/:id", async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const track = db.prepare("SELECT * FROM tracks WHERE id = ?").get(id) as TrackRow | undefined;
    if (!track) return reply.code(404).send({ error: "Track not found" });

    const body = req.body as { title?: unknown; artist?: unknown };
    const fields: string[] = [];
    const values: (string | number)[] = [];

    if (body.title !== undefined) {
      const title = String(body.title).trim().slice(0, 200);
      if (!title) return reply.code(400).send({ error: "A song needs a name" });
      fields.push("title = ?");
      values.push(title);
    }
    if (body.artist !== undefined) {
      fields.push("artist = ?");
      values.push(String(body.artist).trim().slice(0, 200));
    }

    if (fields.length > 0) {
      fields.push("updated_at = datetime('now')");
      db.prepare(`UPDATE tracks SET ${fields.join(", ")} WHERE id = ?`).run(...values, id);
    }
    return db.prepare("SELECT * FROM tracks WHERE id = ?").get(id) as TrackRow;
  });

  /** Delete the song AND its file: there is no bin for music. */
  app.delete("/tracks/:id", async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const track = db.prepare("SELECT * FROM tracks WHERE id = ?").get(id) as TrackRow | undefined;
    if (!track) return reply.code(404).send({ error: "Track not found" });

    db.prepare("DELETE FROM tracks WHERE id = ?").run(id);
    await removeStoredFile(track.file_path);
    return { ok: true };
  });

  /**
   * Delete a selection of songs.
   *
   * The same hard delete as the single row — the file goes with it, because music
   * has no bin — run over a list. Answers per item so a stale selection reports
   * itself instead of pretending the whole batch worked.
   */
  app.post("/tracks/bulk-delete", async (req, reply) => {
    const clean = parseIds((req.body as { ids?: unknown } | undefined)?.ids);
    if (clean === null) return reply.code(400).send({ error: "ids must be an array of numbers" });

    const failed: { id: number; error: string }[] = [];
    let done = 0;

    for (const id of clean) {
      const track = db.prepare("SELECT * FROM tracks WHERE id = ?").get(id) as TrackRow | undefined;
      if (!track) {
        failed.push({ id, error: "Song not found" });
        continue;
      }
      try {
        db.prepare("DELETE FROM tracks WHERE id = ?").run(id);
        await removeStoredFile(track.file_path);
        done += 1;
      } catch (err) {
        failed.push({ id, error: (err as Error).message });
      }
    }

    return { requested: clean.length, done, failed };
  });

  // ------------------------------------------------------------------ books
  app.get("/books", async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const where: string[] = [];
    const params: string[] = [];
    if (q.q?.trim()) {
      where.push("(title LIKE ? COLLATE NOCASE OR author LIKE ? COLLATE NOCASE)");
      const needle = `%${q.q.trim()}%`;
      params.push(needle, needle);
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    return {
      books: db.prepare(`SELECT * FROM books ${clause} ORDER BY created_at DESC, id DESC LIMIT 500`)
        .all(...params) as BookRow[]
    };
  });

  app.post("/books", { bodyLimit: MAX_UPLOAD_BYTES }, async (req, reply) => {
    const query = req.query as Record<string, string | undefined>;
    const temp = await receiveUpload(req.body);
    try {
      const book = await saveBook({
        tempPath: temp,
        originalFilename: textParam(query.filename) ?? "book.pdf",
        title: textParam(query.title),
        author: textParam(query.author)
      });
      return reply.code(201).send(book);
    } catch (err) {
      return reply.code((err as { statusCode?: number }).statusCode ?? 500).send({ error: (err as Error).message });
    } finally {
      await fsp.rm(temp, { force: true });
    }
  });

  app.patch("/books/:id", async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const book = db.prepare("SELECT * FROM books WHERE id = ?").get(id) as BookRow | undefined;
    if (!book) return reply.code(404).send({ error: "Book not found" });

    const body = req.body as { title?: unknown; author?: unknown };
    const fields: string[] = [];
    const values: (string | number)[] = [];

    if (body.title !== undefined) {
      const title = String(body.title).trim().slice(0, 200);
      if (!title) return reply.code(400).send({ error: "A book needs a title" });
      fields.push("title = ?");
      values.push(title);
    }
    if (body.author !== undefined) {
      fields.push("author = ?");
      values.push(String(body.author).trim().slice(0, 200));
    }

    if (fields.length > 0) {
      fields.push("updated_at = datetime('now')");
      db.prepare(`UPDATE books SET ${fields.join(", ")} WHERE id = ?`).run(...values, id);
    }
    return db.prepare("SELECT * FROM books WHERE id = ?").get(id) as BookRow;
  });

  app.delete("/books/:id", async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const book = db.prepare("SELECT * FROM books WHERE id = ?").get(id) as BookRow | undefined;
    if (!book) return reply.code(404).send({ error: "Book not found" });

    db.prepare("DELETE FROM books WHERE id = ?").run(id);
    await removeStoredFile(book.file_path);
    return { ok: true };
  });

  /** Delete a selection of books, PDFs included — the same shape as the songs. */
  app.post("/books/bulk-delete", async (req, reply) => {
    const clean = parseIds((req.body as { ids?: unknown } | undefined)?.ids);
    if (clean === null) return reply.code(400).send({ error: "ids must be an array of numbers" });

    const failed: { id: number; error: string }[] = [];
    let done = 0;

    for (const id of clean) {
      const book = db.prepare("SELECT * FROM books WHERE id = ?").get(id) as BookRow | undefined;
      if (!book) {
        failed.push({ id, error: "Book not found" });
        continue;
      }
      try {
        db.prepare("DELETE FROM books WHERE id = ?").run(id);
        await removeStoredFile(book.file_path);
        done += 1;
      } catch (err) {
        failed.push({ id, error: (err as Error).message });
      }
    }

    return { requested: clean.length, done, failed };
  });
}
