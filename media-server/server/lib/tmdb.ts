import fs from "node:fs/promises";
import path from "node:path";
import { config } from "../config";

const API = "https://api.themoviedb.org/3";
const IMAGE_BASE = "https://image.tmdb.org/t/p";

export type TmdbMovie = {
  tmdbId: number;
  title: string;
  originalTitle: string;
  year: number | null;
  releaseDate: string | null;
  overview: string;
  tagline: string;
  runtimeSec: number;
  rating: number;
  contentRating: string | null;
  language: string;
  countries: string[];
  director: string | null;
  genres: string[];
  posterUrl: string | null;
  backdropUrl: string | null;
  credits: { name: string; character: string | null; role: "actor" | "actress" | "director"; photoUrl: string | null; order: number }[];
};

export function tmdbEnabled(): boolean {
  return Boolean(config.tmdbApiKey);
}

/**
 * TMDB issues two kinds of credential and they authenticate differently:
 *
 *   - a v3 "API Key"            — 32 hex characters, sent as ?api_key=
 *   - a v4 "Read Access Token"  — a JWT (~200+ chars, starting "eyJ"), sent as
 *                                 an Authorization: Bearer header
 *
 * They are not interchangeable: passing a v4 token in the api_key parameter
 * returns 401. Detect which one we were given and use the right mechanism, so
 * either value pasted into TMDB_API_KEY just works.
 */
function isV4Token(key: string): boolean {
  return key.startsWith("eyJ") || key.split(".").length === 3;
}

async function tmdbFetch(endpoint: string, params: Record<string, string> = {}): Promise<any> {
  if (!tmdbEnabled()) {
    throw Object.assign(new Error("TMDB is not configured. Set TMDB_API_KEY in .env."), { statusCode: 400 });
  }
  const key = config.tmdbApiKey.trim();
  const url = new URL(`${API}${endpoint}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

  const headers: Record<string, string> = { Accept: "application/json" };
  if (isV4Token(key)) {
    headers.Authorization = `Bearer ${key}`;
  } else {
    url.searchParams.set("api_key", key);
  }

  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
  if (res.status === 401) {
    throw Object.assign(
      new Error(
        "TMDB rejected the credential (401). TMDB_API_KEY must be either a v3 API key or a v4 read access token."
      ),
      { statusCode: 502 }
    );
  }
  if (res.status === 404) {
    throw Object.assign(new Error("No film found for that TMDB id."), { statusCode: 404 });
  }
  if (!res.ok) {
    throw Object.assign(new Error(`TMDB request failed (${res.status})`), { statusCode: 502 });
  }
  return res.json();
}

/** Fetch a film by its numeric TMDB id, including cast and artwork URLs. */
export async function lookupById(tmdbId: number): Promise<TmdbMovie> {
  const data = await tmdbFetch(`/movie/${tmdbId}`, {
    append_to_response: "credits,release_dates",
    language: "en-US"
  });

  const crew = data.credits?.crew ?? [];
  const cast = data.credits?.cast ?? [];

  const credits: TmdbMovie["credits"] = [];
  const director = crew.find((c: any) => c.job === "Director");
  if (director) {
    credits.push({
      name: director.name,
      character: null,
      role: "director",
      photoUrl: director.profile_path ? `${IMAGE_BASE}/w185${director.profile_path}` : null,
      order: 0
    });
  }

  // TMDB exposes a gender field: 1 = female, 2 = male, 0/3 = unknown.
  // The UI surfaces actors and actresses separately, so we keep that here.
  for (const [i, person] of cast.slice(0, 40).entries()) {
    credits.push({
      name: person.name,
      character: person.character || null,
      role: person.gender === 1 ? "actress" : "actor",
      photoUrl: person.profile_path ? `${IMAGE_BASE}/w185${person.profile_path}` : null,
      order: i + 1
    });
  }

  const releaseDate: string | null = data.release_date || null;
  const year = releaseDate ? Number(releaseDate.slice(0, 4)) : null;

  // US certification, if present — used for the small rating chip on the page.
  const usRelease = (data.release_dates?.results ?? []).find((r: any) => r.iso_3166_1 === "US");
  const contentRating: string | null =
    usRelease?.release_dates?.find((d: any) => d.certification)?.certification ?? null;

  return {
    tmdbId: data.id,
    title: data.title || data.original_title || "Untitled",
    originalTitle: data.original_title || "",
    year: Number.isFinite(year) ? year : null,
    releaseDate,
    overview: data.overview || "",
    tagline: data.tagline || "",
    runtimeSec: (data.runtime ?? 0) * 60,
    rating: Number(data.vote_average ?? 0),
    contentRating,
    language: data.original_language || "",
    countries: (data.production_countries ?? []).map((c: any) => c.iso_3166_1),
    director: director?.name ?? null,
    genres: (data.genres ?? []).map((g: any) => g.name),
    posterUrl: data.poster_path ? `${IMAGE_BASE}/w500${data.poster_path}` : null,
    backdropUrl: data.backdrop_path ? `${IMAGE_BASE}/w1280${data.backdrop_path}` : null,
    credits
  };
}

// Set once the artwork host proves unreachable, so we stop paying a connection
// timeout for every poster, backdrop and cast photo. See downloadImage below.
let artworkHostUnreachable = false;

/**
 * Download a remote image into the local asset cache. Returns the relative path,
 * or null if the image could not be fetched.
 *
 * Failing to fetch artwork is never fatal — the caller falls back to a frame
 * grabbed from the film itself — but it IS reported through `log`, because a
 * silent fallback makes a blocked image host (image.tmdb.org is unreachable on
 * some filtered networks) look like a bug in the app.
 */
export async function downloadImage(
  url: string | null,
  kind: "posters" | "backdrops" | "people",
  stem: string,
  log?: (message: string) => void
): Promise<string | null> {
  if (!url) return null;
  if (artworkHostUnreachable) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) {
      log?.(`Artwork unavailable for ${kind} (HTTP ${res.status}).`);
      return null;
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    const dir = path.join(config.assetsRoot, kind);
    await fs.mkdir(dir, { recursive: true });
    const filename = `${stem}.jpg`;
    await fs.writeFile(path.join(dir, filename), buffer);
    return `${kind}/${filename}`;
  } catch (err) {
    const cause = (err as { cause?: { code?: string } }).cause?.code;
    const reason = cause ?? (err as Error).message;

    // On a filtered network the connection fails outright, and each attempt
    // costs a full timeout. One failure is enough to know the host is unusable.
    if (cause === "UND_ERR_CONNECT_TIMEOUT" || cause === "ECONNREFUSED" || cause === "ENOTFOUND") {
      if (!artworkHostUnreachable) {
        artworkHostUnreachable = true;
        log?.(
          `Artwork download failed for ${kind} (${reason}). The image host appears unreachable from ` +
          "this network, so the remaining posters, backdrops and cast photos are skipped and " +
          "frames from the films are used instead."
        );
      }
    } else {
      log?.(`Artwork download failed for ${kind} (${reason}).`);
    }
    return null;
  }
}

/**
 * Clear the "artwork host is unreachable" latch.
 *
 * The latch exists so a bulk import does not pay a connection timeout for every
 * poster, backdrop and cast photo. It must not, however, make a manual retry
 * impossible — so the admin's "fetch from TMDB" action clears it first and is
 * therefore a genuine retry after the network has been fixed.
 */
export function resetArtworkHost(): void {
  artworkHostUnreachable = false;
}

/** Whether artwork downloads are currently being skipped for this process. */
export function artworkHostBlocked(): boolean {
  return artworkHostUnreachable;
}
