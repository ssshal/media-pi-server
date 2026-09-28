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
  is_featured: number; view_count: number; created_at: string; updated_at: string;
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

/** Attach genres + credits to a batch of movies, in two queries rather than N. */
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

  return movies.map((m) => ({
    ...m,
    genres: genreMap.get(m.id) ?? [],
    credits: creditMap.get(m.id) ?? []
  }));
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
