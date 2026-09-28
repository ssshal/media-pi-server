export type Credit = {
  id: number;
  movie_id: number;
  name: string;
  character: string | null;
  role: "actor" | "actress" | "director" | "writer" | string;
  photo_path: string | null;
  billing_order: number;
};

export type Movie = {
  id: number;
  slug: string;
  tmdb_id: number | null;
  title: string;
  original_title: string;
  year: number | null;
  release_date: string | null;
  runtime_sec: number;
  overview: string;
  tagline: string;
  director: string | null;
  country: string;
  language: string;
  content_rating: string | null;
  rating: number;
  poster_path: string | null;
  backdrop_path: string | null;
  trailer_url: string | null;
  file_path: string;
  file_bytes: number;
  width: number;
  height: number;
  video_codec: string;
  audio_codec: string;
  bitrate: number;
  browser_safe: number;
  needs_conversion: number;
  status: string;
  is_featured: number;
  view_count: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  genres: string[];
  credits: Credit[];
};

export type Genre = { id: number; name: string; slug: string; count: number };

/** A home page carousel slide. Uploaded from the admin panel. */
export type CarouselSlide = {
  id: number;
  /** Path relative to the asset root, e.g. "carousel/<uuid>.jpg". */
  path: string;
  caption: string;
  sort_order: number;
  created_at: string;
};

/**
 * The optional ad image shown under the home page hero.
 *
 * `width`/`height` are the pixel dimensions of the stored file, which is kept at
 * its original aspect ratio — the home page renders it at that same ratio, so
 * the space it will occupy is known before the image has loaded.
 */
export type AdsBanner = {
  path: string;
  width: number;
  height: number;
};

/**
 * A song. Name and singer, and nothing else — there is no artwork column in the
 * schema and no cover to render, by design.
 */
export type Track = {
  id: number;
  title: string;
  artist: string;
  file_path: string;
  file_bytes: number;
  duration_sec: number;
  audio_codec: string;
  bitrate: number;
  created_at: string;
  updated_at: string;
};

/** A PDF in the book library. */
export type Book = {
  id: number;
  title: string;
  author: string;
  file_path: string;
  file_bytes: number;
  created_at: string;
  updated_at: string;
};

/** A distinct singer (solo or group — the same thing here) and how many songs they have. */
export type ArtistName = { name: string; count: number };

/** A distinct author, for the books filter. */
export type AuthorName = { name: string; count: number };

export type ProgressEntry = {
  movie_id: number;
  position_sec: number;
  duration_sec: number;
  completed: number;
  updated_at: string;
  movie: Movie;
};

export type SiteConfig = {
  siteName: string;
  /** One of THEMES in src/lib/theme.ts. Applied as `data-theme` on <html>. */
  theme: string;
  accent: string;
  tmdbEnabled: boolean;
  allowDownloads: boolean;
};

export type AdminStats = {
  total: number;
  trashed: number;
  needsConversion: number;
  libraryBytes: number;
  views: number;
  runtimeHours: number;
  diskFreeBytes: number;
  diskTotalBytes: number;
  liveViewers: number;
  liveViewerList: { deviceKey: string; title: string; minutes: number }[];
  jobs: ConversionJob[];
  recent: { id: number; title: string; poster_path: string | null; created_at: string; view_count: number }[];
};

export type ConversionJob = {
  id: number;
  movie_id: number;
  status: "queued" | "running" | "done" | "failed";
  progress: number;
  message: string | null;
  created_at: string;
  title?: string;
  poster_path?: string | null;
};

export type TmdbPreview = {
  tmdbId: number;
  title: string;
  year: number | null;
  runtimeSec: number;
  rating: number;
  overview: string;
  tagline: string;
  director: string | null;
  genres: string[];
  contentRating: string | null;
  posterUrl: string | null;
  backdropUrl: string | null;
  castCount: number;
};

export const mediaUrl = (p: string | null | undefined) => (p ? `/media/${p}` : null);

/**
 * Carousel slides need no cache-busting version: the file is written once under
 * a random name and is never rewritten in place, which is exactly what the long
 * /media cache assumes.
 */
export const carouselImageUrl = (slide: { path: string }) => `/media/${slide.path}`;

/**
 * The ads banner, like carousel slides, is written once under a random filename
 * and replaced rather than mutated in place, so no cache-busting version is
 * needed either.
 */
export const adsBannerUrl = (banner: { path: string }) => `/media/${banner.path}`;

/**
 * Artwork URL for a film, versioned by the film's `updated_at`.
 *
 * `/media` is served with a long immutable cache, which is right — viewers load
 * posters far more often than they change. But the admin CAN replace a poster at
 * the same path, and without a version the browser would keep showing the old
 * image for a week. The version turns a replaced image into a new URL.
 */
export const artworkUrl = (
  movie: { poster_path?: string | null; backdrop_path?: string | null; updated_at?: string | null },
  kind: "poster" | "backdrop"
): string | null => {
  const p = kind === "poster" ? movie.poster_path : movie.backdrop_path;
  if (!p) return null;
  return movie.updated_at ? `/media/${p}?v=${encodeURIComponent(movie.updated_at)}` : `/media/${p}`;
};
