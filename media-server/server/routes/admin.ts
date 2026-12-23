import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import crypto from "node:crypto";
import type { Readable } from "node:stream";
import path from "node:path";
import fsp from "node:fs/promises";
import fs from "node:fs";
import {
  db, hydrate, getSetting, setSetting, setMovieGenres, replaceCredits, readAdsBanner,
  ensureUnknownCategory, categoryById, slugifyCategory, nextCategoryOrder,
  isProtectedCategory, UNKNOWN_CATEGORY_SLUG,
  type MovieRow, type CreditRow, type CarouselSlideRow, type AdsBanner
} from "../db";
import { config } from "../config";
import { checkPassword, setSessionCookie, clearSessionCookie, isAdmin } from "../lib/auth";
import { slugify } from "../lib/paths";
import { lookupById, tmdbEnabled, downloadImage, resetArtworkHost, artworkHostBlocked } from "../lib/tmdb";
import { ingestFile, titleFromFilename } from "../lib/ingest";
import { saveTrack, saveBook } from "../lib/library";
import { parseIds } from "../lib/parse-ids";
import { convertToWebMp4, probe, extractArtwork, normalizeArtwork, normalizeImage, normalizeBanner, CAROUSEL_SIZE } from "../lib/ffprobe";
import { subscribe, snapshot, broadcast } from "../lib/activity";
import { pipeline } from "node:stream/promises";
import adminLibraryRoutes from "./admin-library";
import adminSystemRoutes from "./admin-system";

const MAX_CHUNK_BYTES = 64 * 1024 * 1024;

/**
 * What an upload session can be carrying. One transfer protocol serves all
 * three, and each kind has its own ingest at the end of it.
 */
const UPLOAD_KINDS = ["movie", "track", "book"] as const;
type UploadKind = (typeof UPLOAD_KINDS)[number];

/** Trimmed string from a completion body; empty means "not supplied". */
function bodyText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text === "" ? null : text;
}

/**
 * Turn a finished upload session into a library record.
 *
 * One transfer protocol carries three kinds of media, and this is the single
 * place that knows what each kind means. The kind is read from the session row
 * rather than the request, so a session opened for a song can only ever become a
 * song — the completion body carries metadata, never a decision about storage.
 */
async function finishUpload(
  session: { filename: string; kind: string },
  partPath: string,
  body: Record<string, unknown>,
  log: (message: string) => void
): Promise<unknown> {
  if (session.kind === "track") {
    return saveTrack({
      tempPath: partPath,
      originalFilename: session.filename,
      title: bodyText(body.title),
      artist: bodyText(body.artist)
    });
  }

  if (session.kind === "book") {
    return saveBook({
      tempPath: partPath,
      originalFilename: session.filename,
      title: bodyText(body.title),
      author: bodyText(body.author)
    });
  }

  const rawId = body.tmdbId;
  const parsedId = rawId !== undefined && rawId !== null && String(rawId).trim() !== "" ? Number(rawId) : null;

  const movie = await ingestFile({
    tempPath: partPath,
    originalFilename: session.filename,
    tmdbId: parsedId !== null && Number.isFinite(parsedId) ? parsedId : null,
    titleOverride: bodyText(body.title),
    yearOverride: body.year !== undefined && body.year !== null && body.year !== "" ? Number(body.year) : null,
    overviewOverride: bodyText(body.overview),
    categoryId: body.categoryId !== undefined && body.categoryId !== null && body.categoryId !== ""
      ? Number(body.categoryId)
      : null,
    log
  });
  return hydrate([movie])[0];
}

async function freeBytes(): Promise<number> {
  try {
    const stat = await fsp.statfs(config.mediaRoot);
    return stat.bavail * stat.bsize;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

/**
 * The themes the client knows how to render. Kept here as well as in index.css so
 * a bad value is refused at the API instead of silently falling through to the
 * default palette. Adding a theme means adding it in both places, plus a row in
 * the admin Settings picker.
 */
const THEMES = ["amber", "midnight", "nord", "forest", "daylight", "blush"];

export default async function adminRoutes(app: FastifyInstance) {
  // -------------------------------------------------------------- session
  app.post("/login", {
    // `public` exempts this route from the auth hook below; `rateLimit`
    // throttles password guessing.
    config: { public: true, rateLimit: { max: 10, timeWindow: "1 minute" } }
  }, async (req, reply) => {
    const { password } = req.body as { password?: string };
    if (!checkPassword(password ?? "")) {
      return reply.code(401).send({ error: "Incorrect password" });
    }
    setSessionCookie(reply);
    return { ok: true };
  });

  app.post("/logout", { config: { public: true } }, async (_req, reply) => {
    clearSessionCookie(reply);
    return { ok: true };
  });

  // A hook registered on this plugin covers every route in it — including the
  // ones above — so the sign-in and sign-out routes carry an explicit
  // `public: true` marker. Using route *config* rather than matching the URL
  // means this stays correct regardless of the registration prefix.
  app.addHook("preHandler", async (req: FastifyRequest, reply: FastifyReply) => {
    const routeConfig = req.routeOptions?.config as { public?: boolean } | undefined;
    if (routeConfig?.public) return;
    if (!isAdmin(req)) return reply.code(401).send({ error: "Admin sign-in required" });
  });

  app.get("/me", async () => ({ ok: true, tmdbEnabled: tmdbEnabled() }));

  // Music and books are handled in their own module — this file is long enough
  // with films alone. Registering it as a child plugin of this one means it
  // inherits both the `/api/admin` prefix and the sign-in hook above, rather
  // than having to repeat either.
  await app.register(adminLibraryRoutes);

  // The Server status page's readings. Registered here rather than at the top
  // level for one reason: this plugin is what puts them behind the sign-in hook.
  await app.register(adminSystemRoutes);

  // ---------------------------------------------------------------- stats
  app.get("/stats", async () => {
    const m = db.prepare(`SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS trashed,
        SUM(CASE WHEN needs_conversion = 1 AND deleted_at IS NULL THEN 1 ELSE 0 END) AS needs_conversion,
        COALESCE(SUM(file_bytes), 0) AS bytes,
        COALESCE(SUM(view_count), 0) AS views,
        COALESCE(SUM(runtime_sec), 0) AS runtime
      FROM movies`).get() as any;

    const free = await freeBytes();
    const viewers = snapshot();

    return {
      total: m.total,
      trashed: m.trashed ?? 0,
      needsConversion: m.needs_conversion ?? 0,
      libraryBytes: m.bytes,
      views: m.views,
      runtimeHours: Math.round((m.runtime ?? 0) / 3600),
      diskFreeBytes: free,
      diskTotalBytes: free + m.bytes,
      liveViewers: viewers.count,
      liveViewerList: viewers.viewers,
      jobs: db.prepare("SELECT * FROM conversion_jobs ORDER BY created_at DESC LIMIT 10").all(),
      recent: db.prepare(`SELECT id, title, poster_path, created_at, view_count FROM movies
                         WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT 8`).all()
    };
  });

  /** Live viewer feed for the dashboard widget. */
  app.get("/activity/stream", async (_req, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no"
    });
    reply.raw.write("data: " + JSON.stringify(snapshot()) + "\n\n");
    subscribe(reply);
  });

  // ---------------------------------------------------------- TMDB lookup
  app.get("/tmdb/:id", async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: "Enter a numeric TMDB id, for example 27205" });
    }
    const meta = await lookupById(id);
    return {
      tmdbId: meta.tmdbId,
      title: meta.title,
      year: meta.year,
      runtimeSec: meta.runtimeSec,
      rating: meta.rating,
      overview: meta.overview,
      tagline: meta.tagline,
      director: meta.director,
      genres: meta.genres,
      contentRating: meta.contentRating,
      posterUrl: meta.posterUrl,
      backdropUrl: meta.backdropUrl,
      castCount: meta.credits.length
    };
  });

  // -------------------------------------------------------- library (admin)
  app.get("/movies", async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const where: string[] = [];
    const params: (string | number)[] = [];

    where.push(q.trash === "true" ? "deleted_at IS NOT NULL" : "deleted_at IS NULL");
    if (q.q) { where.push("(title LIKE ? OR original_title LIKE ?)"); params.push("%" + q.q + "%", "%" + q.q + "%"); }
    if (q.status) { where.push("status = ?"); params.push(q.status); }

    const rows = db.prepare("SELECT * FROM movies WHERE " + where.join(" AND ") + " ORDER BY created_at DESC LIMIT 500")
      .all(...params) as MovieRow[];
    return { movies: hydrate(rows).map((m) => ({ ...m, credits: m.credits.slice(0, 6) })) };
  });

  app.patch("/movies/:id", async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const existing = db.prepare("SELECT * FROM movies WHERE id = ?").get(id) as MovieRow | undefined;
    if (!existing) return reply.code(404).send({ error: "Film not found" });

    const b = req.body as Record<string, any>;
    const fields: string[] = [];
    const values: any[] = [];
    const editable = [
      "title", "original_title", "year", "release_date", "runtime_sec", "overview",
      "tagline", "director", "country", "language", "content_rating", "rating",
      "trailer_url", "poster_path", "backdrop_path", "status", "is_featured", "tmdb_id"
    ];
    for (const key of editable) {
      if (b[key] === undefined) continue;
      fields.push(key + " = ?");
      values.push(typeof b[key] === "boolean" ? (b[key] ? 1 : 0) : b[key]);
    }

    // The owner's category is handled outside the loop above because it is the
    // one field that cannot be stored as given: a film must always be filed
    // somewhere. A valid id is honoured; anything else — an emptied field, or an
    // id whose category was deleted in another tab — goes to Unknown rather than
    // to some other real category the admin did not pick. The tag cloud can
    // therefore never lose a film, and a stale editor cannot mis-file one.
    if (b.category_id !== undefined) {
      const requested = b.category_id === null || b.category_id === "" ? null : Number(b.category_id);
      const resolved = requested !== null && Number.isInteger(requested) && categoryById(requested)
        ? requested
        : ensureUnknownCategory();
      fields.push("category_id = ?");
      values.push(resolved);
    }

    if (fields.length > 0) {
      fields.push("updated_at = datetime('now')");
      db.prepare("UPDATE movies SET " + fields.join(", ") + " WHERE id = ?").run(...values, id);
    }

    if (Array.isArray(b.genres)) setMovieGenres(id, b.genres.map((g: any) => String(g)));
    if (Array.isArray(b.credits)) {
      replaceCredits(id, b.credits.map((c: any, i: number) => ({
        name: String(c.name ?? ""),
        character: c.character ? String(c.character) : null,
        role: ["actor", "actress", "director", "writer"].includes(c.role) ? c.role : "actor",
        photo_path: c.photo_path ?? null,
        order: Number(c.order ?? i)
      })));
    }

    return hydrate([db.prepare("SELECT * FROM movies WHERE id = ?").get(id) as MovieRow])[0];
  });

  /** Soft delete — the file stays on disk until an explicit purge. */
  app.delete("/movies/:id", async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const info = db.prepare("UPDATE movies SET deleted_at = datetime('now') WHERE id = ? AND deleted_at IS NULL").run(id);
    if (info.changes === 0) return reply.code(404).send({ error: "Film not found, or already in the bin" });
    return { ok: true };
  });

  app.post("/movies/:id/restore", async (req) => {
    const id = Number((req.params as { id: string }).id);
    db.prepare("UPDATE movies SET deleted_at = NULL WHERE id = ?").run(id);
    return { ok: true };
  });

  /**
   * Remove a film's file and its generated artwork.
   *
   * The path came out of our own database, but it is still a stored string that
   * becomes an unlink, so it goes through the same containment check the streaming
   * routes use. Shared with the bulk purge so the two cannot drift.
   */
  async function purgeMovieFiles(movie: MovieRow): Promise<void> {
    const root = path.resolve(config.mediaRoot) + path.sep;
    const absolute = path.resolve(config.mediaRoot, movie.file_path);
    if (absolute.startsWith(root)) await fsp.rm(absolute, { force: true });

    if (movie.poster_path) await fsp.rm(path.join(config.assetsRoot, movie.poster_path), { force: true });
    if (movie.backdrop_path) await fsp.rm(path.join(config.assetsRoot, movie.backdrop_path), { force: true });
  }

  /** Permanent deletion: removes the database row AND the file on disk. */
  app.delete("/movies/:id/purge", async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const movie = db.prepare("SELECT * FROM movies WHERE id = ?").get(id) as MovieRow | undefined;
    if (!movie) return reply.code(404).send({ error: "Film not found" });

    await purgeMovieFiles(movie);
    db.prepare("DELETE FROM movies WHERE id = ?").run(id);
    return { ok: true };
  });

  // ------------------------------------------------------ bulk actions
  /**
   * One action applied to a selection of films.
   *
   * Deliberately the *same* three actions as the single row — bin, restore, purge —
   * rather than a new, more powerful "bulk delete". Selecting twenty films is not
   * consent to delete their files; only `purge` does that, in bulk or not.
   *
   * The answer is per item. A stale list is the realistic failure here (a film
   * binned in another tab), and the admin should read "17 moved to the bin, 1 was
   * already there" rather than a bare ok or an unexplained error.
   */
  app.post("/movies/bulk", async (req, reply) => {
    const { ids, action } = (req.body ?? {}) as { ids?: unknown; action?: unknown };
    const clean = parseIds(ids);
    if (clean === null) return reply.code(400).send({ error: "ids must be an array of numbers" });
    if (action !== "bin" && action !== "restore" && action !== "purge") {
      return reply.code(400).send({ error: "action must be bin, restore or purge" });
    }

    const failed: { id: number; error: string }[] = [];
    let done = 0;

    for (const id of clean) {
      const movie = db.prepare("SELECT * FROM movies WHERE id = ?").get(id) as MovieRow | undefined;
      if (!movie) {
        failed.push({ id, error: "Film not found" });
        continue;
      }

      try {
        if (action === "bin") {
          const info = db.prepare("UPDATE movies SET deleted_at = datetime('now') WHERE id = ? AND deleted_at IS NULL").run(id);
          if (info.changes === 0) {
            failed.push({ id, error: "Already in the bin" });
            continue;
          }
        } else if (action === "restore") {
          db.prepare("UPDATE movies SET deleted_at = NULL WHERE id = ?").run(id);
        } else {
          await purgeMovieFiles(movie);
          db.prepare("DELETE FROM movies WHERE id = ?").run(id);
        }
        done += 1;
      } catch (err) {
        failed.push({ id, error: (err as Error).message });
      }
    }

    return { requested: clean.length, done, failed };
  });

  app.post("/movies/:id/feature", async (req) => {
    const id = Number((req.params as { id: string }).id);
    db.prepare("UPDATE movies SET is_featured = 0").run();
    db.prepare("UPDATE movies SET is_featured = 1 WHERE id = ?").run(id);
    setSetting("featured_movie_id", String(id));
    return { ok: true };
  });

  // ------------------------------------------------------------------ artwork
  //
  // Posters and backdrops can be replaced by hand. This matters because TMDB's
  // image host is not reachable from every network: when it is not, ingest falls
  // back to a frame from the film, and the admin needs a way to put real cover
  // art in without re-uploading the film.

  type ArtworkKind = "poster" | "backdrop";

  function artworkKindOf(req: FastifyRequest, reply: FastifyReply): ArtworkKind | null {
    const raw = String((req.params as { kind?: string }).kind ?? "");
    if (raw === "poster" || raw === "backdrop") return raw;
    void reply.code(400).send({ error: "Artwork kind must be 'poster' or 'backdrop'" });
    return null;
  }

  /**
   * Write the column explicitly rather than interpolating a column name into the
   * SQL. The value is only ever a validated literal, but a query built by string
   * concatenation is the kind of thing that becomes an injection later.
   */
  function setArtworkColumn(id: number, kind: ArtworkKind, value: string | null): void {
    if (kind === "poster") {
      db.prepare("UPDATE movies SET poster_path = ?, updated_at = datetime('now') WHERE id = ?").run(value, id);
    } else {
      db.prepare("UPDATE movies SET backdrop_path = ?, updated_at = datetime('now') WHERE id = ?").run(value, id);
    }
  }

  function artworkTarget(kind: ArtworkKind, slug: string) {
    const dir = kind === "poster" ? "posters" : "backdrops";
    return { relative: dir + "/" + slug + ".jpg", absolute: path.join(config.assetsRoot, dir, slug + ".jpg") };
  }

  async function movieById(id: number) {
    return db.prepare("SELECT * FROM movies WHERE id = ?").get(id) as MovieRow | undefined;
  }

  /** Which artworks are missing, so the editor can explain what it is showing. */
  app.get("/movies/:id/artwork", async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const movie = await movieById(id);
    if (!movie) return reply.code(404).send({ error: "Film not found" });
    return {
      posterPath: movie.poster_path,
      backdropPath: movie.backdrop_path,
      tmdbId: movie.tmdb_id,
      tmdbEnabled: tmdbEnabled(),
      imageHostBlocked: artworkHostBlocked()
    };
  });

  // Replace artwork with an image the admin supplies. The body is the raw file.
  app.post("/movies/:id/artwork/:kind", async (req, reply) => {
    const kind = artworkKindOf(req, reply);
    if (!kind) return;
    const id = Number((req.params as { id: string }).id);
    const movie = await movieById(id);
    if (!movie) return reply.code(404).send({ error: "Film not found" });

    await fsp.mkdir(config.uploadsRoot, { recursive: true });
    const temp = path.join(config.uploadsRoot, "artwork-" + crypto.randomUUID());

    try {
      // Fastify hands us the raw request stream via the octet-stream parser.
      await pipeline(req.body as unknown as Readable, fs.createWriteStream(temp));

      const target = artworkTarget(kind, movie.slug);
      await fsp.mkdir(path.dirname(target.absolute), { recursive: true });

      // Re-encode to the exact slot size. An image of the wrong ratio is
      // centre-cropped rather than squashed, so the grid stays aligned.
      const ok = await normalizeArtwork(temp, target.absolute, kind);
      if (!ok) {
        return reply.code(400).send({
          error: "That file could not be read as an image. Use a JPEG, PNG or WebP."
        });
      }

      setArtworkColumn(id, kind, target.relative);
      return { ok: true, path: target.relative };
    } finally {
      await fsp.rm(temp, { force: true });
    }
  });

  // Remove artwork, leaving the film with none.
  app.delete("/movies/:id/artwork/:kind", async (req, reply) => {
    const kind = artworkKindOf(req, reply);
    if (!kind) return;
    const id = Number((req.params as { id: string }).id);
    const movie = await movieById(id);
    if (!movie) return reply.code(404).send({ error: "Film not found" });

    const current = kind === "poster" ? movie.poster_path : movie.backdrop_path;
    if (current) await fsp.rm(path.join(config.assetsRoot, current), { force: true });
    setArtworkColumn(id, kind, null);
    return { ok: true };
  });

  // Re-extract artwork from the film itself.
  app.post("/movies/:id/artwork/:kind/regenerate", async (req, reply) => {
    const kind = artworkKindOf(req, reply);
    if (!kind) return;
    const id = Number((req.params as { id: string }).id);
    const movie = await movieById(id);
    if (!movie) return reply.code(404).send({ error: "Film not found" });

    const source = path.join(config.mediaRoot, movie.file_path);
    if (!fs.existsSync(source)) {
      return reply.code(409).send({ error: "The film file is missing, so no frame can be read" });
    }

    const target = artworkTarget(kind, movie.slug);
    await fsp.mkdir(path.dirname(target.absolute), { recursive: true });
    const made = await extractArtwork(source, {
      poster: kind === "poster" ? target.absolute : null,
      backdrop: kind === "backdrop" ? target.absolute : null,
      durationSec: movie.runtime_sec ?? 0
    });

    if (!(kind === "poster" ? made.poster : made.backdrop)) {
      return reply.code(500).send({ error: "Could not read a frame from the film" });
    }
    setArtworkColumn(id, kind, target.relative);
    return { ok: true, path: target.relative };
  });

  // Re-download artwork from TMDB. Clears the unreachable-host latch first so
  // this is a genuine retry rather than a guaranteed no-op.
  app.post("/movies/:id/artwork/:kind/tmdb", async (req, reply) => {
    const kind = artworkKindOf(req, reply);
    if (!kind) return;
    const id = Number((req.params as { id: string }).id);
    const movie = await movieById(id);
    if (!movie) return reply.code(404).send({ error: "Film not found" });
    if (!movie.tmdb_id) return reply.code(409).send({ error: "This film has no TMDB id" });
    if (!tmdbEnabled()) return reply.code(409).send({ error: "TMDB is not configured" });

    resetArtworkHost();
    const meta = await lookupById(movie.tmdb_id).catch(() => null);
    if (!meta) return reply.code(502).send({ error: "TMDB lookup failed" });

    const url = kind === "poster" ? meta.posterUrl : meta.backdropUrl;
    if (!url) return reply.code(404).send({ error: "TMDB has no " + kind + " for this film" });

    const dir = kind === "poster" ? "posters" : "backdrops";
    const downloaded = await downloadImage(url, dir, movie.slug, (m) => req.log.info(m));
    if (!downloaded) {
      return reply.code(502).send({
        error:
          "Could not download from image.tmdb.org. That host is unreachable from this network — " +
          "upload an image instead, or use 'From the film'."
      });
    }

    setArtworkColumn(id, kind, downloaded);
    return { ok: true, path: downloaded };
  });

  // ----------------------------------------------------- resumable upload
  // Chunked rather than multipart so a multi-GB file over Wi-Fi survives a
  // dropped connection: the client asks where it got to and continues.
  app.post("/uploads", async (req, reply) => {
    const { filename, size, kind } = req.body as { filename?: string; size?: number; kind?: string };
    if (!filename) return reply.code(400).send({ error: "filename is required" });

    // Films are the default because they were the only caller before round 5;
    // an unknown kind is refused rather than quietly treated as a film.
    const uploadKind: UploadKind = kind === undefined || kind === "" ? "movie" : (kind as UploadKind);
    if (!UPLOAD_KINDS.includes(uploadKind)) {
      return reply.code(400).send({ error: `Unknown upload kind: ${String(kind)}` });
    }

    const total = Number(size ?? 0);
    if (total > 0) {
      const free = await freeBytes();
      if (total > free - config.freeSpaceReserveBytes) {
        return reply.code(507).send({
          error: "Not enough space. That file needs " + (total / 1e9).toFixed(1) + " GB and the server keeps a reserve."
        });
      }
    }

    const id = crypto.randomUUID();
    db.prepare("INSERT INTO upload_sessions (id, filename, kind, total_bytes, received_bytes) VALUES (?, ?, ?, ?, 0)")
      .run(id, path.basename(filename), uploadKind, total);
    await fsp.writeFile(path.join(config.uploadsRoot, id + ".part"), Buffer.alloc(0));
    return { id, received: 0 };
  });

  app.get("/uploads/:id", async (req, reply) => {
    const row = db.prepare("SELECT * FROM upload_sessions WHERE id = ?").get((req.params as any).id) as any;
    if (!row) return reply.code(404).send({ error: "Upload not found" });
    return { id: row.id, received: row.received_bytes, total: row.total_bytes, status: row.status };
  });

  app.patch("/uploads/:id", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const row = db.prepare("SELECT * FROM upload_sessions WHERE id = ?").get(id) as any;
    if (!row) return reply.code(404).send({ error: "Upload not found" });
    if (row.status !== "in_progress") return reply.code(409).send({ error: "Upload is " + row.status });

    const offset = Number(req.headers["x-upload-offset"] ?? 0);
    if (!Number.isInteger(offset) || offset < 0) {
      return reply.code(400).send({ error: "x-upload-offset must be a non-negative integer" });
    }
    // A client may re-send a chunk after a network blip; accept the exact case.
    if (offset !== row.received_bytes) {
      return reply.code(409).send({ error: "Offset mismatch", expected: row.received_bytes });
    }

    const partPath = path.join(config.uploadsRoot, id + ".part");
    // Fastify hands us the raw request stream because of the octet-stream parser.
    const payload = req.body as unknown as Readable;

    let written = 0;
    await new Promise<void>((resolve, reject) => {
      const out = fs.createWriteStream(partPath, { flags: "a" });
      payload.on("data", (chunk: Buffer) => {
        written += chunk.length;
        if (written > MAX_CHUNK_BYTES) {
          payload.destroy();
          out.destroy();
          reject(Object.assign(new Error("Chunk too large"), { statusCode: 413 }));
        }
      });
      payload.on("error", reject);
      out.on("error", reject);
      out.on("finish", resolve);
      payload.pipe(out);
    });

    const received = row.received_bytes + written;
    db.prepare("UPDATE upload_sessions SET received_bytes = ?, updated_at = datetime('now') WHERE id = ?")
      .run(received, id);
    return { id, received, total: row.total_bytes };
  });

  app.post("/uploads/:id/cancel", async (req) => {
    const id = (req.params as { id: string }).id;
    db.prepare("UPDATE upload_sessions SET status = 'cancelled' WHERE id = ?").run(id);
    await fsp.rm(path.join(config.uploadsRoot, id + ".part"), { force: true });
    return { ok: true };
  });

  /** Finalise: move into the library, probe, enrich from TMDB, publish. */
  app.post("/uploads/:id/complete", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const session = db.prepare("SELECT * FROM upload_sessions WHERE id = ?").get(id) as any;
    if (!session) return reply.code(404).send({ error: "Upload not found" });

    const partPath = path.join(config.uploadsRoot, id + ".part");
    if (!fs.existsSync(partPath)) return reply.code(410).send({ error: "Upload data is gone" });

    const body = (req.body ?? {}) as Record<string, unknown>;

    try {
      const record = await finishUpload(session, partPath, body, (m) => app.log.info("[" + id + "] " + m));
      db.prepare("UPDATE upload_sessions SET status = 'complete', updated_at = datetime('now') WHERE id = ?").run(id);
      return record;
    } catch (err) {
      const message = (err as Error).message;
      db.prepare("UPDATE upload_sessions SET status = 'failed', error = ?, updated_at = datetime('now') WHERE id = ?")
        .run(message, id);
      req.log.error({ err }, "ingest failed");
      return reply.code((err as any).statusCode ?? 500).send({ error: message });
    }
  });

  // ------------------------------------------------------ conversion queue
  app.post("/movies/:id/convert", async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const movie = db.prepare("SELECT * FROM movies WHERE id = ?").get(id) as MovieRow | undefined;
    if (!movie) return reply.code(404).send({ error: "Film not found" });

    const active = db.prepare("SELECT 1 FROM conversion_jobs WHERE movie_id = ? AND status IN ('queued','running')").get(id);
    if (active) return reply.code(409).send({ error: "This film is already queued for conversion" });

    const info = db.prepare("INSERT INTO conversion_jobs (movie_id, status) VALUES (?, 'queued')").run(id);
    const jobId = Number(info.lastInsertRowid);

    // Fire and forget. Deliberately one job at a time — conversion is CPU-bound
    // and the box may be shared, so it runs at a low nice level.
    void (async () => {
      const sourcePath = path.join(config.mediaRoot, movie.file_path);
      const targetName = movie.slug + "-web.mp4";
      const targetPath = path.join(config.mediaRoot, targetName);
      db.prepare("UPDATE conversion_jobs SET status = 'running', updated_at = datetime('now') WHERE id = ?").run(jobId);
      try {
        let probed = null;
        try { probed = await probe(sourcePath); } catch { probed = null; }
        await convertToWebMp4(sourcePath, targetPath, (percent) => {
          db.prepare("UPDATE conversion_jobs SET progress = ?, updated_at = datetime('now') WHERE id = ?").run(percent, jobId);
        });
        const newStat = await fsp.stat(targetPath);
        db.prepare(`UPDATE movies SET file_path = ?, file_bytes = ?, browser_safe = 1,
                    needs_conversion = 0, video_codec = 'h264', audio_codec = 'aac',
                    runtime_sec = COALESCE(NULLIF(runtime_sec,0), ?), updated_at = datetime('now')
                    WHERE id = ?`)
          .run(targetName, newStat.size, Math.round(probed?.durationSec ?? 0), id);
        db.prepare("UPDATE conversion_jobs SET status = 'done', progress = 100, updated_at = datetime('now') WHERE id = ?").run(jobId);
        await fsp.rm(sourcePath, { force: true });
      } catch (err) {
        db.prepare("UPDATE conversion_jobs SET status = 'failed', message = ?, updated_at = datetime('now') WHERE id = ?")
          .run((err as Error).message, jobId);
        await fsp.rm(targetPath, { force: true });
      }
    })();

    return { jobId };
  });

  app.get("/jobs", async () => db.prepare(`
    SELECT j.*, m.title, m.poster_path FROM conversion_jobs j
    JOIN movies m ON m.id = j.movie_id ORDER BY j.created_at DESC LIMIT 50
  `).all());

  // ------------------------------------------------------------- carousel
  //
  // The home page hero is a slideshow of images uploaded here, not a featured
  // film. Slides are wide banners: whatever the admin supplies is centre-cropped
  // to CAROUSEL_SIZE, so a phone photo, a screenshot and a still all work.

  /** A generous ceiling: a modern camera photo is several megabytes. */
  const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

  const carouselSlide = (id: number) =>
    db.prepare("SELECT * FROM carousel_slides WHERE id = ?").get(id) as CarouselSlideRow | undefined;

  /** Append to the end of the running order. */
  function nextSlideOrder(): number {
    const row = db.prepare("SELECT COALESCE(MAX(sort_order), -1) AS n FROM carousel_slides").get() as { n: number };
    return row.n + 1;
  }

  app.get("/carousel", async () => ({
    slides: db.prepare("SELECT * FROM carousel_slides ORDER BY sort_order, id").all()
  }));

  // Add a slide. The body is the raw image file, matching the artwork route.
  app.post("/carousel", { bodyLimit: MAX_IMAGE_BYTES }, async (req, reply) => {
    await fsp.mkdir(config.uploadsRoot, { recursive: true });
    const temp = path.join(config.uploadsRoot, "carousel-" + crypto.randomUUID());

    try {
      await pipeline(req.body as unknown as Readable, fs.createWriteStream(temp));

      // Random filename rather than a slug: slides have no stable identity, and
      // a unique name is what makes the long /media cache safe to leave alone.
      const name = crypto.randomUUID() + ".jpg";
      const absolute = path.join(config.assetsRoot, "carousel", name);
      await fsp.mkdir(path.dirname(absolute), { recursive: true });

      const ok = await normalizeImage(temp, absolute, CAROUSEL_SIZE);
      if (!ok) {
        await fsp.rm(absolute, { force: true });
        return reply.code(400).send({
          error: "That file could not be read as an image. Use a JPEG, PNG or WebP."
        });
      }

      const caption = String((req.query as { caption?: string }).caption ?? "").slice(0, 200);
      const info = db.prepare("INSERT INTO carousel_slides (path, caption, sort_order) VALUES (?, ?, ?)")
        .run("carousel/" + name, caption, nextSlideOrder());
      return reply.code(201).send(carouselSlide(Number(info.lastInsertRowid)));
    } finally {
      await fsp.rm(temp, { force: true });
    }
  });

  // Caption and running order. Reordering is driven by the list UI.
  app.patch("/carousel/:id", async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!carouselSlide(id)) return reply.code(404).send({ error: "Slide not found" });

    const body = req.body as { caption?: unknown; sort_order?: unknown };
    if (body.caption !== undefined) {
      db.prepare("UPDATE carousel_slides SET caption = ? WHERE id = ?").run(String(body.caption).slice(0, 200), id);
    }
    if (body.sort_order !== undefined) {
      const order = Number(body.sort_order);
      if (!Number.isInteger(order)) return reply.code(400).send({ error: "sort_order must be an integer" });
      db.prepare("UPDATE carousel_slides SET sort_order = ? WHERE id = ?").run(order, id);
    }
    return carouselSlide(id);
  });

  /** Apply a whole running order at once, so a reorder cannot half-fail. */
  app.post("/carousel/reorder", async (req, reply) => {
    const { ids } = req.body as { ids?: unknown };
    if (!Array.isArray(ids)) return reply.code(400).send({ error: "ids must be an array" });

    const clean = ids.map(Number).filter((n) => Number.isInteger(n) && n > 0);
    const update = db.prepare("UPDATE carousel_slides SET sort_order = ? WHERE id = ?");
    db.transaction((list: number[]) => {
      list.forEach((id, index) => update.run(index, id));
    })(clean);

    return { ok: true };
  });

  app.delete("/carousel/:id", async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const slide = carouselSlide(id);
    if (!slide) return reply.code(404).send({ error: "Slide not found" });

    // The path came out of our own database, but it is still a stored string —
    // keep the delete inside the asset root rather than trusting the column.
    const absolute = path.resolve(config.assetsRoot, slide.path);
    const root = path.resolve(config.assetsRoot) + path.sep;
    if (absolute.startsWith(root)) await fsp.rm(absolute, { force: true });

    db.prepare("DELETE FROM carousel_slides WHERE id = ?").run(id);
    return { ok: true };
  });

  // ---------------------------------------------------------- ads banner
  //
  // A single optional image on the home page, directly under the carousel. It is
  // the one image on the site that is NOT cropped into a fixed slot: the admin
  // draws their own artwork, so it is stored at its original proportions and the
  // home page renders it at that same ratio. Uploading again replaces it (the
  // previous file is deleted), and removing it clears the settings keys, which
  // is what makes the home page drop the section entirely.

  /** Where the current banner lives on disk, or null when there is none. */
  function adsBannerAbsolute(): { absolute: string; banner: AdsBanner } | null {
    const banner = readAdsBanner();
    if (!banner) return null;
    // Rebuilt from the asset root rather than trusted as a path: the value came
    // out of our own database, but it is still a stored string.
    const absolute = path.resolve(config.assetsRoot, banner.path);
    const root = path.resolve(config.assetsRoot) + path.sep;
    if (!absolute.startsWith(root)) return null;
    return { absolute, banner };
  }

  async function deleteAdsBannerFile(): Promise<void> {
    const existing = adsBannerAbsolute();
    if (existing) await fsp.rm(existing.absolute, { force: true });
  }

  app.get("/ads", async () => ({ banner: readAdsBanner() }));

  // Upload or replace. The body is the raw image, matching the carousel route.
  app.post("/ads", { bodyLimit: MAX_IMAGE_BYTES }, async (req, reply) => {
    await fsp.mkdir(config.uploadsRoot, { recursive: true });
    const temp = path.join(config.uploadsRoot, "ads-" + crypto.randomUUID());

    try {
      await pipeline(req.body as unknown as Readable, fs.createWriteStream(temp));

      // A fresh random name each time: that is what makes replacing the banner
      // safe under the long /media cache, exactly as with carousel slides.
      const name = crypto.randomUUID() + ".jpg";
      const absolute = path.join(config.assetsRoot, "ads", name);
      await fsp.mkdir(path.dirname(absolute), { recursive: true });

      const size = await normalizeBanner(temp, absolute);
      if (!size) {
        await fsp.rm(absolute, { force: true });
        return reply.code(400).send({
          error: "That file could not be read as an image. Use a JPEG, PNG or WebP."
        });
      }

      // Only once the new file is safely written is the old one removed.
      await deleteAdsBannerFile();

      setSetting("ads_banner_path", "ads/" + name);
      setSetting("ads_banner_width", String(size.width));
      setSetting("ads_banner_height", String(size.height));

      return reply.code(201).send({ banner: readAdsBanner() });
    } finally {
      await fsp.rm(temp, { force: true });
    }
  });

  app.delete("/ads", async () => {
    await deleteAdsBannerFile();
    setSetting("ads_banner_path", "");
    setSetting("ads_banner_width", "0");
    setSetting("ads_banner_height", "0");
    return { ok: true };
  });

  // ------------------------------------------------------ movie categories
  //
  // The owner's own filing: one category per film, chosen by hand. Deliberately
  // not genres — a genre arrives from TMDB in the plural and is not the admin's
  // to decide, while a category exists only because the owner made it, and it is
  // the only thing the public tag cloud shows.
  //
  // "Unknown" is protected. It is where an upload lands when nothing was picked
  // and where a deleted category's films are re-filed, so it can be neither
  // renamed nor removed: the alternative would be a server with no guaranteed
  // place to put a film.

  /** A slug that no other category already holds. */
  function uniqueCategorySlug(base: string): string {
    let candidate = base;
    let n = 2;
    while (db.prepare("SELECT 1 FROM movie_categories WHERE slug = ?").get(candidate)) {
      candidate = base + "-" + n++;
    }
    return candidate;
  }

  const categoryTaken = (name: string, exceptId: number) =>
    !!db.prepare("SELECT 1 FROM movie_categories WHERE name = ? COLLATE NOCASE AND id != ?").get(name, exceptId);

  const categoryWithCount = (id: number) => db.prepare(`
    SELECT c.*, (SELECT COUNT(*) FROM movies m WHERE m.category_id = c.id AND m.deleted_at IS NULL) AS count
    FROM movie_categories c WHERE c.id = ?
  `).get(id);

  /**
   * Every category, each with how many films are filed under it.
   *
   * Unlike the public tag cloud this is an outer count: an empty category is
   * still listed here, because the admin made it and needs to see it to fill it.
   * Unknown sorts last rather than first, matching the order an upload offers.
   */
  app.get("/categories", async () => ({
    categories: db.prepare(`
      SELECT c.*, (SELECT COUNT(*) FROM movies m WHERE m.category_id = c.id AND m.deleted_at IS NULL) AS count
      FROM movie_categories c
      ORDER BY (c.slug = ?), c.sort_order, c.id
    `).all(UNKNOWN_CATEGORY_SLUG)
  }));

  app.post("/categories", async (req, reply) => {
    const raw = (req.body ?? {}) as { name?: unknown };
    const name = String(raw.name ?? "").trim().slice(0, 60);
    if (!name) return reply.code(400).send({ error: "A category needs a name" });
    if (categoryTaken(name, 0)) return reply.code(409).send({ error: `“${name}” is already a category` });

    const info = db.prepare("INSERT INTO movie_categories (name, slug, sort_order) VALUES (?, ?, ?)")
      .run(name, uniqueCategorySlug(slugifyCategory(name)), nextCategoryOrder());
    return reply.code(201).send(categoryWithCount(Number(info.lastInsertRowid)));
  });

  /**
   * Rename.
   *
   * The slug follows the name, because the slug is what the browse page's URL
   * carries and a tag that reads "Kids" pointing at `?category=cartoons` would be
   * a puzzle for whoever reads the address bar next. A bookmarked filter can
   * therefore go stale after a rename, which is accepted: it is a filter, not a
   * permalink, and it degrades to "no films" rather than to an error.
   */
  app.patch("/categories/:id", async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const category = categoryById(id);
    if (!category) return reply.code(404).send({ error: "Category not found" });
    if (isProtectedCategory(category.slug)) {
      return reply.code(400).send({ error: "Unknown is the fallback category and cannot be renamed" });
    }

    const raw = (req.body ?? {}) as { name?: unknown };
    const name = String(raw.name ?? "").trim().slice(0, 60);
    if (!name) return reply.code(400).send({ error: "A category needs a name" });
    if (categoryTaken(name, id)) return reply.code(409).send({ error: `“${name}” is already a category` });

    const slug = name === category.name ? category.slug : uniqueCategorySlug(slugifyCategory(name));
    db.prepare("UPDATE movie_categories SET name = ?, slug = ? WHERE id = ?").run(name, slug, id);
    return categoryWithCount(id);
  });

  /**
   * Delete.
   *
   * A category that is in use is not refused — its films are re-filed under
   * Unknown and the answer says how many moved, so the admin reads "4 films moved
   * to Unknown" rather than discovering later that films went missing from the
   * tag cloud. Both statements run in one transaction: a half-applied delete
   * would either orphan films or leave an empty category behind.
   */
  app.delete("/categories/:id", async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const category = categoryById(id);
    if (!category) return reply.code(404).send({ error: "Category not found" });
    if (isProtectedCategory(category.slug)) {
      return reply.code(400).send({
        error: "Unknown cannot be deleted — it is where films go when no category is chosen"
      });
    }

    const unknown = ensureUnknownCategory();
    const moved = db.transaction(() => {
      const info = db.prepare("UPDATE movies SET category_id = ? WHERE category_id = ?").run(unknown, id);
      db.prepare("DELETE FROM movie_categories WHERE id = ?").run(id);
      return info.changes;
    })();

    return { ok: true, moved, to: unknown };
  });

  // ------------------------------------------------------------- settings
  app.get("/settings", async () => ({
    site_name: getSetting("site_name"),
    theme: getSetting("theme"),
    accent: getSetting("accent"),
    featured_movie_id: getSetting("featured_movie_id"),
    allow_downloads: getSetting("allow_downloads"),
    tmdbEnabled: tmdbEnabled()
  }));

  app.put("/settings", async (req, reply) => {
    const body = req.body as Record<string, unknown>;

    // The theme is checked against the list rather than stored as given: an
    // unknown `data-theme` matches no block in index.css, so the site would fall
    // back to its bare :root defaults — a broken-looking page rather than an
    // error anyone could act on.
    if (body.theme !== undefined && !THEMES.includes(String(body.theme))) {
      return reply.code(400).send({ error: `Unknown theme: ${String(body.theme)}` });
    }

    for (const key of ["site_name", "theme", "accent", "featured_movie_id", "allow_downloads"]) {
      if (body[key] !== undefined) setSetting(key, String(body[key]));
    }
    broadcast();
    return { ok: true };
  });

  /** Files dropped into the inbox folder outside the browser. */
  app.get("/inbox", async () => {
    try {
      const entries = await fsp.readdir(config.inboxRoot, { withFileTypes: true });
      const files = [];
      for (const entry of entries) {
        if (!entry.isFile() || entry.name.startsWith(".")) continue;
        const stat = await fsp.stat(path.join(config.inboxRoot, entry.name));
        files.push({ name: entry.name, bytes: stat.size, suggestedTitle: titleFromFilename(entry.name) });
      }
      return { path: config.inboxRoot, files };
    } catch {
      return { path: config.inboxRoot, files: [] };
    }
  });

  /** Import a file that was copied into the inbox rather than uploaded. */
  app.post("/inbox/import", async (req, reply) => {
    const { name, tmdbId, title, categoryId } = req.body as {
      name?: string; tmdbId?: number | string; title?: string; categoryId?: number | string;
    };
    if (!name) return reply.code(400).send({ error: "name is required" });

    const safeName = path.basename(name);
    const source = path.join(config.inboxRoot, safeName);
    if (!fs.existsSync(source)) return reply.code(404).send({ error: "File is not in the inbox" });

    const temp = path.join(config.uploadsRoot, "inbox-" + crypto.randomUUID() + path.extname(safeName));
    await fsp.copyFile(source, temp);

    const parsed = tmdbId !== undefined && String(tmdbId).trim() !== "" ? Number(tmdbId) : null;
    try {
      const movie = await ingestFile({
        tempPath: temp,
        originalFilename: safeName,
        tmdbId: parsed !== null && Number.isFinite(parsed) ? parsed : null,
        titleOverride: title ?? null,
        categoryId: categoryId !== undefined && categoryId !== null && String(categoryId).trim() !== ""
          ? Number(categoryId)
          : null,
        log: (m) => app.log.info("[inbox] " + m)
      });
      await fsp.rm(source, { force: true });
      return hydrate([movie])[0];
    } catch (err) {
      await fsp.rm(temp, { force: true });
      return reply.code((err as any).statusCode ?? 500).send({ error: (err as Error).message });
    }
  });

  app.post("/movies/:id/genres", async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const { genres } = req.body as { genres?: string[] };
    if (!Array.isArray(genres)) return reply.code(400).send({ error: "genres must be an array" });
    setMovieGenres(id, genres.map(String));
    return { ok: true };
  });

  app.post("/movies/:id/credits", async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const { credits } = req.body as { credits?: CreditRow[] };
    if (!Array.isArray(credits)) return reply.code(400).send({ error: "credits must be an array" });
    replaceCredits(id, credits.map((c, i) => ({
      name: String(c.name ?? ""),
      character: c.character ?? null,
      role: c.role ?? "actor",
      photo_path: c.photo_path ?? null,
      order: Number(c.billing_order ?? i)
    })));
    return { ok: true };
  });

  app.post("/movies", async (req, reply) => {
    const b = req.body as Record<string, any>;
    if (!b?.title) return reply.code(400).send({ error: "title is required" });
    const slug = slugify(String(b.title) + " " + (b.year ?? ""));
    if (db.prepare("SELECT 1 FROM movies WHERE slug = ?").get(slug)) {
      return reply.code(409).send({ error: "A film with that title and year already exists" });
    }
    const info = db.prepare("INSERT INTO movies (slug, title, year, overview, file_path, status) VALUES (?, ?, ?, ?, '', 'draft')")
      .run(slug, String(b.title), b.year ?? null, b.overview ?? "");
    return reply.code(201).send({ id: Number(info.lastInsertRowid), slug });
  });
}
