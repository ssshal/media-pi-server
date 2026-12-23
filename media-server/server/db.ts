import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config";

// This module opens the database the moment it is imported, and imports are
// hoisted above the app's startup sequence — so the directory has to exist
// here rather than relying on ensureDirectories() having already run.
fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });

export const db = new Database(config.dbPath);

// WAL lets readers run while a writer holds the lock — important because the
// player writes a resume position every few seconds while others are browsing.
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.pragma("busy_timeout = 5000");

const SCHEMA = `
-- Film categories.
--
-- Deliberately NOT the same thing as \`genres\`. A genre is what TMDB says a film
-- is, arrives with the metadata, and a film has several of them. A category is
-- the owner's own single filing — "Action", "Kids", "Sunday night" — chosen by
-- hand in the admin panel, one per film.
--
-- The row named "Unknown" is seeded in migrate() and is protected: it can be
-- neither renamed nor deleted, because it is the fallback every film lands in
-- when no category was chosen. Keeping it a real row rather than a NULL column
-- is what lets the public tag cloud and the admin list treat it like any other.
--
-- Defined before \`movies\` only so the foreign key below has a parent table to
-- point at when the schema is created from scratch.
CREATE TABLE IF NOT EXISTS movie_categories (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL UNIQUE,
  slug       TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_categories_order ON movie_categories(sort_order, id);

CREATE TABLE IF NOT EXISTS movies (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  slug            TEXT NOT NULL UNIQUE,
  tmdb_id         INTEGER,
  title           TEXT NOT NULL,
  original_title  TEXT DEFAULT '',
  year            INTEGER,
  release_date    TEXT,
  runtime_sec     INTEGER DEFAULT 0,
  overview        TEXT DEFAULT '',
  tagline         TEXT DEFAULT '',
  director        TEXT,
  country         TEXT DEFAULT '',
  language        TEXT DEFAULT '',
  content_rating  TEXT,

  rating          REAL DEFAULT 0,
  poster_path     TEXT,
  backdrop_path   TEXT,
  trailer_url     TEXT,

  file_path       TEXT NOT NULL,
  file_bytes      INTEGER DEFAULT 0,
  width           INTEGER DEFAULT 0,
  height          INTEGER DEFAULT 0,
  video_codec     TEXT DEFAULT '',
  audio_codec     TEXT DEFAULT '',
  bitrate         INTEGER DEFAULT 0,
  browser_safe    INTEGER DEFAULT 1,
  needs_conversion INTEGER DEFAULT 0,

  status          TEXT NOT NULL DEFAULT 'published',
  is_featured     INTEGER DEFAULT 0,
  view_count      INTEGER DEFAULT 0,
  -- The owner's filing, one per film. SET NULL rather than RESTRICT is only a
  -- backstop: the delete route re-files a category's films under Unknown before
  -- removing it, so NULL is not reachable through the API. Should it ever appear
  -- anyway, hydrate() reports it as Unknown rather than as a film with none.
  category_id     INTEGER REFERENCES movie_categories(id) ON DELETE SET NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_movies_status  ON movies(status);
CREATE INDEX IF NOT EXISTS idx_movies_slug    ON movies(slug);
CREATE INDEX IF NOT EXISTS idx_movies_created ON movies(created_at DESC);

CREATE TABLE IF NOT EXISTS genres (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS movie_genres (
  movie_id INTEGER NOT NULL REFERENCES movies(id) ON DELETE CASCADE,
  genre_id INTEGER NOT NULL REFERENCES genres(id) ON DELETE CASCADE,
  PRIMARY KEY (movie_id, genre_id)
);

CREATE TABLE IF NOT EXISTS credits (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  movie_id     INTEGER NOT NULL REFERENCES movies(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  character    TEXT,
  role         TEXT NOT NULL DEFAULT 'actor',
  photo_path   TEXT,
  billing_order INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_credits_movie ON credits(movie_id);

CREATE TABLE IF NOT EXISTS playback_progress (
  device_key    TEXT NOT NULL,
  movie_id      INTEGER NOT NULL REFERENCES movies(id) ON DELETE CASCADE,
  position_sec  REAL NOT NULL DEFAULT 0,
  duration_sec  REAL NOT NULL DEFAULT 0,
  completed     INTEGER NOT NULL DEFAULT 0,
  updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (device_key, movie_id)
);
CREATE INDEX IF NOT EXISTS idx_progress_device ON playback_progress(device_key, updated_at DESC);

CREATE TABLE IF NOT EXISTS watchlist (
  device_key TEXT NOT NULL,
  movie_id   INTEGER NOT NULL REFERENCES movies(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (device_key, movie_id)
);

CREATE TABLE IF NOT EXISTS upload_sessions (
  id             TEXT PRIMARY KEY,
  filename       TEXT NOT NULL,
  -- What the session is carrying: 'movie', 'track' or 'book'. Written when the
  -- session is created and never read from the client again, so a session cannot
  -- be completed as something other than what it was opened as.
  kind           TEXT NOT NULL DEFAULT 'movie',
  total_bytes    INTEGER NOT NULL DEFAULT 0,
  received_bytes INTEGER NOT NULL DEFAULT 0,
  status         TEXT NOT NULL DEFAULT 'in_progress',
  error          TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS conversion_jobs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  movie_id    INTEGER NOT NULL REFERENCES movies(id) ON DELETE CASCADE,
  status      TEXT NOT NULL DEFAULT 'queued',
  progress    REAL NOT NULL DEFAULT 0,
  message     TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Slides for the home page carousel. Uploaded from the admin panel; the home
-- page hero is built from these rather than from a featured film.
CREATE TABLE IF NOT EXISTS carousel_slides (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  path        TEXT NOT NULL,
  caption     TEXT NOT NULL DEFAULT '',
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_carousel_order ON carousel_slides(sort_order, id);

-- Music. Deliberately the plainest table in the schema: a song is a title, a
-- singer and a file. There is no artwork column and no album/cover concept,
-- because the public site shows text only — see the music pages.
CREATE TABLE IF NOT EXISTS tracks (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  title         TEXT NOT NULL,
  artist        TEXT NOT NULL DEFAULT '',
  file_path     TEXT NOT NULL,
  file_bytes    INTEGER NOT NULL DEFAULT 0,
  duration_sec  INTEGER NOT NULL DEFAULT 0,
  audio_codec   TEXT NOT NULL DEFAULT '',
  bitrate       INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tracks_created ON tracks(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tracks_artist  ON tracks(artist COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_tracks_title   ON tracks(title COLLATE NOCASE);

-- Resource history for the admin Server status page (round 11).
--
-- One row per minute, rolled up from the five-second collector in
-- lib/metrics.ts, pruned to 24 hours. The live series is NOT here: it lives in
-- memory only, because it describes this moment and resurrecting it after a
-- restart would draw a present that never happened. Two lifetimes, on purpose —
-- see architecture/05-server-metrics.md §3.
--
-- The bucket column is the primary key and is the unix second floored to the
-- minute. The write is INSERT OR REPLACE, so a restart inside a minute overwrites
-- that minute rather than adding a second row — two rows for one minute would
-- double-weight it in every average the history endpoint computes, and would
-- look exactly like a spike the machine never had.
--
-- temp_c is the only nullable column, because it is the only reading that may
-- genuinely not exist: the SoC sensor is absent on most machines this runs on
-- outside the Pi, and a missing sensor must read as NULL rather than as 0 °C.
CREATE TABLE IF NOT EXISTS metrics_samples (
  bucket      INTEGER PRIMARY KEY,
  cpu_pct     REAL    NOT NULL,
  mem_used    INTEGER NOT NULL,
  mem_total   INTEGER NOT NULL,
  swap_used   INTEGER NOT NULL DEFAULT 0,
  load1       REAL    NOT NULL DEFAULT 0,
  temp_c      REAL,
  disk_used   INTEGER NOT NULL DEFAULT 0,
  disk_total  INTEGER NOT NULL DEFAULT 0,
  sampled_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Books. PDFs, read in the browser's own viewer. No cover art either, for the
-- same reason: the library is a list of titles and authors.
CREATE TABLE IF NOT EXISTS books (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  title       TEXT NOT NULL,
  author      TEXT NOT NULL DEFAULT '',
  file_path   TEXT NOT NULL,
  file_bytes  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_books_created ON books(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_books_title   ON books(title COLLATE NOCASE);
`;

export function migrate(): void {
  db.exec(SCHEMA);
  const defaults: Record<string, string> = {
    site_name: config.siteName,
    accent: "amber",
    // The site-wide look. Validated on write in routes/admin.ts — an unknown
    // theme would leave the page on its bare :root defaults, which looks broken
    // rather than merely wrong.
    theme: "amber",
    featured_movie_id: "",
    allow_downloads: "false",
    // The ads banner is a single site-wide widget rather than a collection, so
    // it lives in settings rather than a table of its own. The width and height
    // are stored beside the path because the home page renders the image at its
    // own aspect ratio and must know the shape before it loads.
    ads_banner_path: "",
    ads_banner_width: "0",
    ads_banner_height: "0"
  };
  const insert = db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)");
  for (const [k, v] of Object.entries(defaults)) insert.run(k, v);

  // Round 5 added `kind` to an existing table. CREATE TABLE IF NOT EXISTS does
  // nothing to a database that already exists, so the column is added explicitly
  // here — and the default of 'movie' is exactly right for the sessions that
  // predate it, because films were the only thing using this protocol.
  const columns = db.prepare("PRAGMA table_info(upload_sessions)").all() as { name: string }[];
  if (!columns.some((column) => column.name === "kind")) {
    db.exec("ALTER TABLE upload_sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'movie'");
  }

  // Round 9 added categories. Two things have to happen to a database that
  // already holds films, and both are idempotent:
  //
  //   1. the column is added, because CREATE TABLE IF NOT EXISTS leaves an
  //      existing `movies` exactly as it found it;
  //   2. every film that predates categories is filed under Unknown — which is
  //      why they are not left as NULL. An owner who then creates a real
  //      category can move them out of Unknown one at a time.
  //
  // SQLite refuses a REFERENCES clause on ADD COLUMN unless the default is NULL,
  // which is what lets this column be added here rather than by rebuilding the
  // table. The constraint is therefore absent on migrated databases and present
  // on freshly created ones; the delete route re-files films itself and never
  // relies on the constraint.
  const movieColumns = db.prepare("PRAGMA table_info(movies)").all() as { name: string }[];
  if (!movieColumns.some((column) => column.name === "category_id")) {
    db.exec("ALTER TABLE movies ADD COLUMN category_id INTEGER");
  }

  const unknown = ensureUnknownCategory();
  db.prepare("UPDATE movies SET category_id = ? WHERE category_id IS NULL").run(unknown);
}

// ------------------------------------------------------------- categories

/** The protected fallback category. Its slug is fixed; its name is fixed too. */
export const UNKNOWN_CATEGORY_SLUG = "unknown";
export const UNKNOWN_CATEGORY_NAME = "Unknown";

/** A category plus how many publisheable films are filed under it. */
export type CategoryRow = {
  id: number; name: string; slug: string; sort_order: number; created_at: string;
};

export function slugifyCategory(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  // A name of only punctuation would slugify to "", which is not a usable URL
  // segment and would collide with the next such name.
  return slug || "category";
}

/**
 * Create Unknown if it is missing, and return its id.
 *
 * Called on every boot rather than only on migration: the category list must
 * never be able to exist without it, because it is what an upload falls back to
 * and where a deleted category's films are re-filed.
 */
export function ensureUnknownCategory(): number {
  db.prepare("INSERT OR IGNORE INTO movie_categories (name, slug, sort_order) VALUES (?, ?, -1)")
    .run(UNKNOWN_CATEGORY_NAME, UNKNOWN_CATEGORY_SLUG);
  const row = db.prepare("SELECT id FROM movie_categories WHERE slug = ?")
    .get(UNKNOWN_CATEGORY_SLUG) as { id: number };
  return row.id;
}

export function isProtectedCategory(slug: string): boolean {
  return slug === UNKNOWN_CATEGORY_SLUG;
}

export function categoryById(id: number): CategoryRow | undefined {
  return db.prepare("SELECT * FROM movie_categories WHERE id = ?").get(id) as CategoryRow | undefined;
}

export function categoryBySlug(slug: string): CategoryRow | undefined {
  return db.prepare("SELECT * FROM movie_categories WHERE slug = ?").get(slug) as CategoryRow | undefined;
}

/**
 * There is deliberately no `listCategories()` here, and no `defaultCategoryId()`.
 *
 * The two lists this feature needs are not the same list, and neither belongs in a
 * generic helper: the admin panel wants **every** category with a count, including
 * empty ones, because a category the owner just made must appear or it looks like the
 * save failed; the public tag cloud wants only the categories that hold a published
 * film, because a tag leading to an empty page is a dead end for a viewer. Each route
 * therefore owns its own query, and the difference between them is visible where it is
 * decided rather than hidden behind a flag.
 *
 * The "first category in the owner's order" default belongs to the upload screen, where
 * the admin can see which category is preselected. A server-side guess would be silent:
 * the same rule applied to a stale editor or a watch-folder import would drop a film
 * into a real category nobody chose. The server's own fallback is always Unknown — the
 * bucket that means "not sorted yet" — and its films can be re-filed from the library
 * in one click.
 */

/** Append a new category to the end of the list. */
export function nextCategoryOrder(): number {
  const row = db.prepare("SELECT COALESCE(MAX(sort_order), -1) AS n FROM movie_categories").get() as { n: number };
  return row.n + 1;
}

// ---------------------------------------------------------------- row shapes

export type MovieRow = {
  id: number; slug: string; tmdb_id: number | null; title: string; original_title: string;
  year: number | null; release_date: string | null; runtime_sec: number; overview: string;
  tagline: string; director: string | null; country: string; language: string;
  content_rating: string | null; rating: number; poster_path: string | null;
  backdrop_path: string | null; trailer_url: string | null; file_path: string;
  file_bytes: number; width: number; height: number; video_codec: string; audio_codec: string;
  bitrate: number; browser_safe: number; needs_conversion: number; status: string;
  is_featured: number; view_count: number; category_id: number | null;
  created_at: string; updated_at: string;
  deleted_at: string | null;
};

export type CarouselSlideRow = {
  id: number; path: string; caption: string; sort_order: number; created_at: string;
};

export type TrackRow = {
  id: number; title: string; artist: string; file_path: string; file_bytes: number;
  duration_sec: number; audio_codec: string; bitrate: number;
  created_at: string; updated_at: string;
};

export type BookRow = {
  id: number; title: string; author: string; file_path: string; file_bytes: number;
  created_at: string; updated_at: string;
};

export type CreditRow = {
  id: number; movie_id: number; name: string; character: string | null;
  role: string; photo_path: string | null; billing_order: number;
};

/** Attach genres, credits and the owner's category to a batch of movies. */
export function hydrate(movies: MovieRow[]) {
  if (movies.length === 0) return [];
  const ids = movies.map((m) => m.id);
  const placeholders = ids.map(() => "?").join(",");

  const genreRows = db.prepare(`
    SELECT mg.movie_id, g.name FROM movie_genres mg
    JOIN genres g ON g.id = mg.genre_id
    WHERE mg.movie_id IN (${placeholders})
    ORDER BY g.name
  `).all(...ids) as { movie_id: number; name: string }[];

  const creditRows = db.prepare(`
    SELECT * FROM credits WHERE movie_id IN (${placeholders}) ORDER BY billing_order
  `).all(...ids) as CreditRow[];

  // One query for the whole batch rather than one per film, and keyed by slug so
  // a film whose category_id is NULL still gets the Unknown row rather than
  // nothing — the public site must never have to render "no category".
  const categoryRows = db.prepare("SELECT id, name, slug FROM movie_categories").all() as
    { id: number; name: string; slug: string }[];
  const categoryById = new Map(categoryRows.map((c) => [c.id, c]));
  const unknown = categoryRows.find((c) => c.slug === UNKNOWN_CATEGORY_SLUG);

  const genreMap = new Map<number, string[]>();
  for (const row of genreRows) {
    const list = genreMap.get(row.movie_id) ?? [];
    list.push(row.name);
    genreMap.set(row.movie_id, list);
  }
  const creditMap = new Map<number, CreditRow[]>();
  for (const row of creditRows) {
    const list = creditMap.get(row.movie_id) ?? [];
    list.push(row);
    creditMap.set(row.movie_id, list);
  }

  return movies.map((m) => {
    const category = (m.category_id !== null ? categoryById.get(m.category_id) : undefined) ?? unknown ?? null;
    return {
      ...m,
      genres: genreMap.get(m.id) ?? [],
      credits: creditMap.get(m.id) ?? [],
      // Both shapes are returned on purpose: the id is what the admin editor
      // writes back, the name is what the public pages and tag cloud show.
      category_id: category?.id ?? m.category_id,
      category: category?.name ?? null,
      category_slug: category?.slug ?? null
    };
  });
}

export function getSetting(key: string): string | null {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setSetting(key: string, value: string): void {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(key, value);
}

/** The ads banner image, as stored. Null until an admin uploads one. */
export type AdsBanner = { path: string; width: number; height: number };

/**
 * Read the home page ads banner.
 *
 * Returns null when no image has been uploaded — deliberately not a default or
 * a placeholder, because the home page is meant to skip the widget entirely
 * rather than advertise an empty frame.
 */
export function readAdsBanner(): AdsBanner | null {
  const stored = getSetting("ads_banner_path");
  if (!stored) return null;
  return {
    path: stored,
    width: Number(getSetting("ads_banner_width") ?? 0) || 0,
    height: Number(getSetting("ads_banner_height") ?? 0) || 0
  };
}

export function ensureGenre(name: string): number {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  db.prepare("INSERT OR IGNORE INTO genres (name, slug) VALUES (?, ?)").run(name, slug);
  const row = db.prepare("SELECT id FROM genres WHERE name = ?").get(name) as { id: number };
  return row.id;
}

export function setMovieGenres(movieId: number, genres: string[]): void {
  db.prepare("DELETE FROM movie_genres WHERE movie_id = ?").run(movieId);
  const link = db.prepare("INSERT OR IGNORE INTO movie_genres (movie_id, genre_id) VALUES (?, ?)");
  for (const name of genres) {
    if (!name?.trim()) continue;
    link.run(movieId, ensureGenre(name.trim()));
  }
}

export function replaceCredits(
  movieId: number,
  credits: { name: string; character: string | null; role: string; photo_path: string | null; order: number }[]
): void {
  db.prepare("DELETE FROM credits WHERE movie_id = ?").run(movieId);
  const insert = db.prepare(`
    INSERT INTO credits (movie_id, name, character, role, photo_path, billing_order)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  for (const c of credits) {
    if (!c.name?.trim()) continue;
    insert.run(movieId, c.name.trim(), c.character, c.role, c.photo_path, c.order);
  }
}
