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
  /** The owner's category. Never null in practice — see `category` below. */
  category_id: number | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  genres: string[];
  credits: Credit[];
  /**
   * The category's name, denormalised onto the film by the server's `hydrate()`.
   *
   * A film that has no category_id — which only a hand-edited database can
   * produce — is reported as "Unknown" rather than as empty, so no page has to
   * decide what to draw for a film with no category.
   */
  category: string | null;
  category_slug: string | null;
};

export type Genre = { id: number; name: string; slug: string; count: number };

/**
 * A film category — the admin's own filing, one per film.
 *
 * Not a genre, and deliberately a separate type: genres come from TMDB, belong to
 * a film in the plural, and cannot be created or renamed here.
 */
export type MovieCategory = {
  id: number;
  name: string;
  slug: string;
  sort_order: number;
  created_at: string;
  /** How many films are filed under it. In the admin list this counts binned films out. */
  count: number;
};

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

// ------------------------------------------------------- server status (round 11)

/**
 * A resource reading from the Pi.
 *
 * ⚠️ **Every block carries `available`, and a missing reading is `null` rather
 * than `0`.** `0 °C` asserts a frozen Pi and `0%` an idle one; neither is
 * "unknown", and the difference is the whole point of the page. The temperature is
 * the reading that is actually absent in practice — the development Docker host
 * has no `/sys/class/thermal/thermal_zone0/temp` at all — and `cpu.usagePct` is
 * `null` for the five seconds after a restart, before there are two readings to
 * subtract.
 */
export type ServerStorageSlice = { label: string; bytes: number };

/** One filesystem, as the Server status page reports it. */
export type ServerStorageVolume = {
  key: "media" | "system";
  label: string;
  mount: string;
  available: boolean;
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  usedPct: number;
};

export type ServerStatus = {
  now: number;
  host: {
    hostname: string;
    platform: string;
    arch: string;
    cores: number;
    cpuModel: string;
    model: string | null;
    /** ⚠️ Docker does not namespace /proc: inside a container these are the host's. */
    containerized: boolean;
    memorySource: "host";
  };
  cpu: {
    available: boolean;
    usagePct: number | null;
    perCore: (number | null)[];
    load1: number | null;
    load5: number | null;
    load15: number | null;
  };
  memory: {
    available: boolean;
    totalBytes: number;
    usedBytes: number;
    availableBytes: number;
    usedPct: number;
    swapTotalBytes: number;
    swapUsedBytes: number;
  };
  storage: {
    available: boolean;
    mount: string;
    totalBytes: number;
    usedBytes: number;
    freeBytes: number;
    usedPct: number;
    /** Every filesystem worth naming — the media library first. */
    volumes: ServerStorageVolume[];
    breakdown: ServerStorageSlice[];
    breakdownAt: number | null;
  };
  thermal: { available: boolean; tempC: number | null; source: string };
  container: { available: boolean; memUsedBytes: number | null; memLimitBytes: number | null };
  uptimeSec: number | null;
  processUptimeSec: number;
  collector: {
    intervalSec: number;
    lastSampleAgeMs: number;
    ticks: number;
    samples: number;
    oldestBucket: number | null;
    newestBucket: number | null;
    retentionHours: number;
  };
};

export type ServerHistoryPoint = {
  t: number;
  cpuPct: number | null;
  memPct: number | null;
  memUsedBytes: number | null;
  tempC: number | null;
  diskUsedPct: number | null;
  load1: number | null;
};

export type ServerHistoryWindow = "live" | "1h" | "24h";

export type ServerHistory = {
  window: ServerHistoryWindow;
  bucketSec: number;
  from: number;
  to: number;
  points: ServerHistoryPoint[];
  summary: {
    cpu: { avg: number | null; max: number | null; p95: number | null };
    mem: { avg: number | null; max: number | null; p95: number | null };
    tempC: { available: boolean; max: number | null };
    /** ⚠️ The fraction of the window that is real. A restart leaves a hole. */
    coverage: number;
  };
};
