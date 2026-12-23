import type { FastifyInstance } from "fastify";
import { db, hydrate, getSetting, readAdsBanner, UNKNOWN_CATEGORY_SLUG, type MovieRow } from "../db";
import { tmdbEnabled } from "../lib/tmdb";
import { touch, detach, snapshot } from "../lib/activity";

const DEVICE_KEY = /^[A-Za-z0-9_-]{8,64}$/;

function requireDeviceKey(value: unknown): string | null {
  return typeof value === "string" && DEVICE_KEY.test(value) ? value : null;
}

/** Only ever expose published, non-deleted films to the public API. */
const PUBLIC_MOVIE = "status = 'published' AND deleted_at IS NULL";

/**
 * The same rule, qualified for queries that join another table. Keeping this as
 * a function rather than string-patching PUBLIC_MOVIE avoids producing a
 * double-prefixed column like `m.m.status`.
 */
const publicMovie = (alias: string) =>
  `${alias}.status = 'published' AND ${alias}.deleted_at IS NULL`;

export default async function publicRoutes(app: FastifyInstance) {
  app.get("/health", async () => ({ status: "ok", time: new Date().toISOString() }));

  app.get("/config", async () => ({
    siteName: getSetting("site_name") ?? "Amber Cinema",
    theme: getSetting("theme") ?? "amber",
    accent: getSetting("accent") ?? "amber",
    tmdbEnabled: tmdbEnabled(),
    allowDownloads: getSetting("allow_downloads") === "true"
  }));

  // ------------------------------------------------------------ ads banner
  //
  // One optional image shown on the home page. Returns null rather than a
  // placeholder when the admin has not uploaded one — the widget is skipped
  // entirely in that case, so an empty slot never appears on the public site.
  app.get("/ads", async () => ({ banner: readAdsBanner() }));

  // ------------------------------------------------------------ carousel
  //
  // Home page slides, uploaded from the admin panel. Public because they are
  // page decoration: anyone who can see the home page can see the images.
  app.get("/carousel", async () => ({
    slides: db.prepare("SELECT * FROM carousel_slides ORDER BY sort_order, id").all()
  }));

  // ------------------------------------------------------------- library
  app.get("/movies", async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const where: string[] = [PUBLIC_MOVIE];
    const params: (string | number)[] = [];

    if (q.q) { where.push("(title LIKE ? OR original_title LIKE ? OR overview LIKE ?)"); params.push(`%${q.q}%`, `%${q.q}%`, `%${q.q}%`); }
    if (q.year) { where.push("year = ?"); params.push(Number(q.year)); }
    if (q.genre) {
      where.push("id IN (SELECT mg.movie_id FROM movie_genres mg JOIN genres g ON g.id = mg.genre_id WHERE g.slug = ?)");
      params.push(q.genre);
    }
    if (q.category) {
      // A film whose category_id is NULL is counted as Unknown — the same rule
      // hydrate() applies and the same one /categories counts by — so the number
      // on a tag and the length of the list behind it can never disagree.
      where.push("(category_id IN (SELECT id FROM movie_categories WHERE slug = ?) OR (category_id IS NULL AND ? = ?))");
      params.push(q.category, q.category, UNKNOWN_CATEGORY_SLUG);
    }

    const sorts: Record<string, string> = {
      recent: "created_at DESC",
      title: "title COLLATE NOCASE ASC",
      year: "year DESC",
      rating: "rating DESC",
      popular: "view_count DESC"
    };
    const orderBy = sorts[q.sort ?? "recent"] ?? sorts.recent;

    const limit = Math.min(Number(q.limit ?? 40), 100);
    const page = Math.max(Number(q.page ?? 1), 1);
    const offset = (page - 1) * limit;

    const total = (db.prepare(`SELECT COUNT(*) AS n FROM movies WHERE ${where.join(" AND ")}`)
      .get(...params) as { n: number }).n;

    const rows = db.prepare(
      `SELECT * FROM movies WHERE ${where.join(" AND ")} ORDER BY ${orderBy} LIMIT ? OFFSET ?`
    ).all(...params, limit, offset) as MovieRow[];

    return { total, page, limit, movies: hydrate(rows) };
  });

  /**
   * Resolve a list of film ids to film records.
   *
   * "Continue watching" needs this because the list of films a viewer is part
   * way through lives in their browser, not here. The client sends the ids it
   * already holds and gets the records back — the server stores nothing about
   * the viewer, and learns only which ids were asked for in this one request.
   *
   * Registered before "/movies/:slug" so the static path is unambiguous.
   */
  app.get("/movies/lookup", async (req) => {
    const raw = String((req.query as { ids?: string }).ids ?? "");
    const ids = raw
      .split(",")
      .map((n) => Number(n.trim()))
      .filter((n) => Number.isInteger(n) && n > 0)
      .slice(0, 100);

    if (ids.length === 0) return { movies: [] };

    const rows = db.prepare(
      `SELECT * FROM movies WHERE id IN (${ids.map(() => "?").join(",")}) AND ${PUBLIC_MOVIE}`
    ).all(...ids) as MovieRow[];

    return { movies: hydrate(rows) };
  });

  app.get("/movies/:slug", async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const movie = db.prepare(`SELECT * FROM movies WHERE slug = ? AND ${PUBLIC_MOVIE}`).get(slug) as MovieRow | undefined;
    if (!movie) return reply.code(404).send({ error: "Film not found" });
    return hydrate([movie])[0];
  });

  app.get("/movies/:slug/similar", async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const movie = db.prepare(`SELECT * FROM movies WHERE slug = ? AND ${PUBLIC_MOVIE}`).get(slug) as MovieRow | undefined;
    if (!movie) return reply.code(404).send({ error: "Film not found" });

    // Same genre, excluding itself; falls back to "recently added" when the
    // genre data is too sparse to produce a meaningful set.
    const rows = db.prepare(`
      SELECT DISTINCT m.* FROM movies m
      JOIN movie_genres mg ON mg.movie_id = m.id
      WHERE ${publicMovie("m")} AND m.id != ?
        AND mg.genre_id IN (SELECT genre_id FROM movie_genres WHERE movie_id = ?)
      ORDER BY m.rating DESC LIMIT 12
    `).all(movie.id, movie.id) as MovieRow[];

    if (rows.length > 0) return hydrate(rows);

    const fallback = db.prepare(`SELECT * FROM movies WHERE ${PUBLIC_MOVIE} AND id != ? ORDER BY created_at DESC LIMIT 12`)
      .all(movie.id) as MovieRow[];
    return hydrate(fallback);
  });

  app.get("/genres", async () => db.prepare(`
    SELECT g.id, g.name, g.slug, COUNT(mg.movie_id) AS count
    FROM genres g
    JOIN movie_genres mg ON mg.genre_id = g.id
    JOIN movies m ON m.id = mg.movie_id AND ${publicMovie("m")}
    GROUP BY g.id ORDER BY g.name
  `).all());

  /**
   * The owner's film categories, for the tag cloud on the browse page.
   *
   * Deliberately an INNER JOIN: a category with no films is left out entirely
   * rather than offered as a tag that leads to an empty page. That is also why
   * Unknown appears only while it still holds films — once the admin has re-filed
   * the library, it drops off the public site on its own.
   *
   * Unknown is ordered last rather than first, because it is a leftover bucket
   * and not the beginning of the owner's list.
   */
  app.get("/categories", async () => db.prepare(`
    SELECT c.id, c.name, c.slug, COUNT(m.id) AS count
    FROM movie_categories c
    JOIN movies m ON (m.category_id = c.id OR (m.category_id IS NULL AND c.slug = ?))
      AND m.status = 'published' AND m.deleted_at IS NULL
    GROUP BY c.id
    ORDER BY (c.slug = ?), c.sort_order, c.id
  `).all(UNKNOWN_CATEGORY_SLUG, UNKNOWN_CATEGORY_SLUG));

  app.get("/stats/public", async () => ({
    movies: (db.prepare(`SELECT COUNT(*) AS n FROM movies WHERE ${PUBLIC_MOVIE}`).get() as { n: number }).n,
    genres: (db.prepare("SELECT COUNT(*) AS n FROM genres").get() as { n: number }).n,
    hours: Math.round(((db.prepare(`SELECT COALESCE(SUM(runtime_sec),0) AS s FROM movies WHERE ${PUBLIC_MOVIE}`)
      .get() as { s: number }).s) / 3600)
  }));

  // --------------------------------------------------------------- view count
  //
  // Watch progress is NOT stored here. Where a viewer got to in a film lives
  // only in their browser — see the client's lib/device.ts. There are no
  // accounts, and this server deliberately keeps no per-viewer history: it
  // cannot say who watched what, or how far they got.
  //
  // What remains is an aggregate popularity counter for the admin dashboard. It
  // records that a film was played, never by whom.
  app.post("/movies/:id/viewed", async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ error: "Invalid movie id" });

    const { changes } = db.prepare(`UPDATE movies SET view_count = view_count + 1 WHERE id = ? AND ${PUBLIC_MOVIE}`).run(id);
    if (changes === 0) return reply.code(404).send({ error: "Film not found" });

    return { ok: true };
  });

  // ------------------------------------------------------------ watchlist
  app.get("/watchlist/:deviceKey", async (req, reply) => {
    const deviceKey = requireDeviceKey((req.params as { deviceKey: string }).deviceKey);
    if (!deviceKey) return reply.code(400).send({ error: "Invalid device key" });

    const rows = db.prepare(`
      SELECT m.* FROM watchlist w JOIN movies m ON m.id = w.movie_id
      WHERE w.device_key = ? AND m.deleted_at IS NULL
      ORDER BY w.created_at DESC
    `).all(deviceKey) as MovieRow[];
    return { movies: hydrate(rows) };
  });

  app.post("/watchlist", async (req, reply) => {
    const body = req.body as { deviceKey?: string; movieId?: number; action?: "add" | "remove" };
    const deviceKey = requireDeviceKey(body.deviceKey);
    if (!deviceKey) return reply.code(400).send({ error: "Invalid device key" });
    const movieId = Number(body.movieId);

    if (body.action === "remove") {
      db.prepare("DELETE FROM watchlist WHERE device_key = ? AND movie_id = ?").run(deviceKey, movieId);
    } else {
      db.prepare("INSERT OR IGNORE INTO watchlist (device_key, movie_id) VALUES (?, ?)").run(deviceKey, movieId);
    }
    return { ok: true };
  });

  // -------------------------------------------------- presence (for stats)
  app.post("/presence", async (req, reply) => {
    const body = req.body as { deviceKey?: string; movieId?: number; leave?: boolean };
    const deviceKey = requireDeviceKey(body.deviceKey);
    if (!deviceKey) return reply.code(400).send({ error: "Invalid device key" });

    if (body.leave) {
      detach(deviceKey);
    } else {
      const movie = db.prepare("SELECT title FROM movies WHERE id = ?").get(Number(body.movieId)) as { title: string } | undefined;
      if (movie) touch(deviceKey, Number(body.movieId), movie.title);
    }
    return { ok: true, viewers: snapshot().count };
  });
}
