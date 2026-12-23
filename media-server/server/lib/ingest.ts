import path from "node:path";
import fsp from "node:fs/promises";
import { config } from "../config";
import {
  db, setMovieGenres, replaceCredits, categoryById, ensureUnknownCategory,
  UNKNOWN_CATEGORY_NAME, type MovieRow
} from "../db";
import { probe, extractArtwork } from "./ffprobe";
import { ensureProgressiveMp4 } from "./mp4";
import { lookupById, downloadImage, tmdbEnabled } from "./tmdb";
import { slugify, extensionOf, moveFile } from "./paths";

function uniqueSlug(title: string, year: number | null): string {
  const base = slugify(year ? title + " " + year : title);
  let candidate = base;
  let n = 2;
  while (db.prepare("SELECT 1 FROM movies WHERE slug = ?").get(candidate)) {
    candidate = base + "-" + n++;
  }
  return candidate;
}

/**
 * Best guess at a film's title and year from a scene-style filename.
 *
 * The tricky case is a title that itself contains a number — "Blade Runner
 * 2049 2017 1080p" must yield the title "Blade Runner 2049" and the year 2017,
 * not the title "Blade Runner" and the year 2049. So we take the *last*
 * plausible year, and only accept a candidate that could actually be a release
 * year (not a number that merely looks like one).
 */
export function parseFilename(filename: string): { title: string; year: number | null } {
  // Year detection happens on the raw name, before brackets are stripped —
  // "(2024)" is one of the most reliable year signals there is.
  const raw = path.basename(filename, path.extname(filename)).replace(/[._]+/g, " ");

  const thisYear = new Date().getFullYear();
  const candidates = [...raw.matchAll(/\b(19\d{2}|20\d{2})\b/g)]
    .map((m) => ({ value: Number(m[0]), index: m.index ?? 0 }))
    .filter((c) => c.value >= 1900 && c.value <= thisYear + 1);

  let year: number | null = null;
  let head = raw;
  if (candidates.length > 0) {
    const last = candidates[candidates.length - 1];
    year = last.value;
    head = raw.slice(0, last.index);
  }

  const title = head
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(1080p|720p|480p|2160p|4k|uhd|bluray|blu-?ray|bdrip|brrip|dvdrip|webrip|web-?dl|hdtv|hdrip|x264|x265|h\.?264|h\.?265|hevc|avc|aac|ac3|dts|ddp?5|10bit|8bit|proper|repack|remux|extended|unrated|yts|yify|rarbg|multi|dual)\b/gi, " ")
    .replace(/\s{2,}/g, " ")
    // A trailing separator or dangling bracket is left behind when the year was
    // sliced off mid-group, e.g. "Dune Part Two (2024)" -> "Dune Part Two (".
    .replace(/[\s([{<\-–—|]+$/, "")
    .trim();

  return { title: title || "Untitled", year };
}

/** Convenience wrapper for callers that only need the title. */
function titleFromFilename(filename: string): string {
  return parseFilename(filename).title;
}

export type IngestOptions = {
  tempPath: string;
  originalFilename: string;
  tmdbId?: number | null;
  titleOverride?: string | null;
  yearOverride?: number | null;
  overviewOverride?: string | null;
  /**
   * The owner's category for this film. Optional because two callers exist: the
   * admin upload screen always supplies one (its dropdown is never empty), while
   * the inbox importer may have been given none at all. Either way the film is
   * filed somewhere — see the resolution below.
   */
  categoryId?: number | null;
  log?: (message: string) => void;
};

/**
 * Turn an uploaded file into a fully-formed, playable library entry.
 *
 * Order matters: the file is moved into the library first so the stored path is
 * final, then probed, then enriched from TMDB, then written. If TMDB is
 * unavailable the film is still published with whatever we could derive — a
 * missing poster should never block adding a film.
 */
export async function ingestFile(options: IngestOptions): Promise<MovieRow> {
  const log = options.log ?? (() => {});
  const ext = extensionOf(options.originalFilename);

  // The container guard runs before the probe and before anything is moved into
  // the library.
  //
  // "It is an MP4 and ffprobe reads it" is not the same as "a browser can play
  // it". A fragmented MP4 passes every check this project used to make — right
  // extension, H.264, AAC, correct duration — and then makes Chrome spend ten
  // seconds retrying the stream before it plays, because the browser wants a
  // segment index the file does not have. Nine films arrived that way from a USB
  // drive and looked perfectly healthy in the library.
  //
  // Rewriting a fragmented file is a stream copy, so this costs about a second
  // and does not touch the picture. See lib/mp4.ts.
  await ensureProgressiveMp4(options.tempPath, ext, log);

  log("Probing the file…");
  let probeResult;
  try {
    probeResult = await probe(options.tempPath, ext);
  } catch {
    throw Object.assign(new Error("Could not read that file as video. Is it a valid movie file?"), { statusCode: 400 });
  }

  let meta = null;
  if (options.tmdbId && tmdbEnabled()) {
    log("Fetching TMDB details for id " + options.tmdbId + "…");
    try {
      meta = await lookupById(options.tmdbId);
    } catch (err) {
      log("TMDB lookup failed: " + (err as Error).message + " — continuing with manual details.");
    }
  }

  const guessed = parseFilename(options.originalFilename);
  const title = (options.titleOverride?.trim() || meta?.title || guessed.title).trim();
  const year = options.yearOverride ?? meta?.year ?? guessed.year;
  const slug = uniqueSlug(title, year);

  const finalName = slug + ext;
  const absolute = path.join(config.mediaRoot, finalName);
  await moveFile(options.tempPath, absolute);
  const stat = await fsp.stat(absolute);
  log("Stored as " + finalName);

  // Artwork: prefer TMDB, then fall back to frames from the film itself — a
  // portrait crop for the poster and a 16:9 crop for the backdrop — so a card is
  // never a grey placeholder and the hero always has a cover image.
  //
  // Both are generated in one pass, and only the ones TMDB did not supply are
  // kept, so a partial TMDB failure does not waste the frame extraction.
  let posterPath: string | null = null;
  let backdropPath: string | null = null;
  if (meta) {
    log("Downloading artwork…");
    posterPath = await downloadImage(meta.posterUrl, "posters", slug, log);
    backdropPath = await downloadImage(meta.backdropUrl, "backdrops", slug, log);
  }
  if (!posterPath || !backdropPath) {
    log("Generating artwork from the film…");
    const made = await extractArtwork(absolute, {
      poster: posterPath ? null : path.join(config.assetsRoot, "posters", slug + ".jpg"),
      backdrop: backdropPath ? null : path.join(config.assetsRoot, "backdrops", slug + ".jpg"),
      durationSec: probeResult.durationSec
    });
    if (!posterPath && made.poster) posterPath = "posters/" + slug + ".jpg";
    if (!backdropPath && made.backdrop) backdropPath = "backdrops/" + slug + ".jpg";
  }

  // The owner's filing.
  //
  // The server never guesses a real category. A valid id is used as given; an
  // omitted one, or one that no longer exists — a category deleted in another tab
  // while this upload was in flight — lands in Unknown, which is exactly what
  // that bucket is for. The "first category in your list" default lives in the
  // upload screen, where the admin can see which category is selected, rather
  // than here, where a wrong guess would be silent. Either way the film is filed:
  // NULL is never written.
  const requestedCategory = options.categoryId ?? null;
  const categoryId = (requestedCategory !== null && categoryById(requestedCategory)?.id) || ensureUnknownCategory();
  log("Filing under " + (categoryById(categoryId)?.name ?? UNKNOWN_CATEGORY_NAME) + ".");

  const info = db.prepare(`
    INSERT INTO movies (
      slug, tmdb_id, title, original_title, year, release_date, runtime_sec, overview, tagline,
      director, country, language, content_rating, rating, poster_path, backdrop_path,
      file_path, file_bytes, width, height, video_codec, audio_codec, bitrate,
      browser_safe, needs_conversion, category_id, status
    ) VALUES (
      @slug, @tmdb_id, @title, @original_title, @year, @release_date, @runtime_sec, @overview, @tagline,
      @director, @country, @language, @content_rating, @rating, @poster_path, @backdrop_path,
      @file_path, @file_bytes, @width, @height, @video_codec, @audio_codec, @bitrate,
      @browser_safe, @needs_conversion, @category_id, 'published'
    )
  `).run({
    slug,
    tmdb_id: meta?.tmdbId ?? options.tmdbId ?? null,
    title,
    original_title: meta?.originalTitle ?? "",
    year,
    release_date: meta?.releaseDate ?? null,
    runtime_sec: meta?.runtimeSec || Math.round(probeResult.durationSec),
    overview: options.overviewOverride?.trim() || meta?.overview || "",
    tagline: meta?.tagline ?? "",
    director: meta?.director ?? null,
    country: (meta?.countries ?? []).join(", "),
    language: meta?.language ?? "",
    content_rating: meta?.contentRating ?? null,
    rating: meta?.rating ?? 0,
    poster_path: posterPath,
    backdrop_path: backdropPath,
    file_path: finalName,
    file_bytes: stat.size,
    width: probeResult.width,
    height: probeResult.height,
    video_codec: probeResult.videoCodec,
    audio_codec: probeResult.audioCodec,
    bitrate: probeResult.bitrate,
    browser_safe: probeResult.browserSafe ? 1 : 0,
    needs_conversion: probeResult.browserSafe ? 0 : 1,
    category_id: categoryId
  });

  const movieId = Number(info.lastInsertRowid);
  if (meta?.genres?.length) setMovieGenres(movieId, meta.genres);

  if (meta?.credits?.length) {
    log("Saving cast…");
    const saved = [];
    for (const c of meta.credits) {
      const photo = await downloadImage(c.photoUrl, "people", slug + "-" + slugify(c.name), log);
      saved.push({ name: c.name, character: c.character, role: c.role, photo_path: photo, order: c.order });
    }
    replaceCredits(movieId, saved);
  }

  log(probeResult.browserSafe
    ? "Ready to stream."
    : "Note: " + probeResult.reason + ". Queue a conversion before it will play in a browser.");

  return db.prepare("SELECT * FROM movies WHERE id = ?").get(movieId) as MovieRow;
}

export { titleFromFilename };

