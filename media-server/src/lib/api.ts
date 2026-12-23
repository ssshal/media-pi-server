import { getDeviceKey } from "./device";
import type { UploadKind } from "./upload";
import type {
  AdminStats, AdsBanner, ArtistName, AuthorName, Book, CarouselSlide, Genre, Movie, MovieCategory,
  SiteConfig, TmdbPreview, Track, ConversionJob, ServerHistory, ServerHistoryWindow, ServerStatus
} from "./types";

// Re-exported so components can import the API client and the media URL helper
// from a single place.
export { mediaUrl, artworkUrl, carouselImageUrl, adsBannerUrl } from "./types";

/**
 * The answer to a bulk action, per item.
 *
 * Deliberately not a bare `ok`: a stale selection is the realistic failure — a film
 * binned in another tab, a song already deleted — and the panel needs to say
 * "17 moved to the bin, 1 was already there" rather than claim the whole batch.
 */
export type BulkResult = {
  requested: number;
  done: number;
  failed: { id: number; error: string }[];
};

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);

  // Advertise a JSON body only when one is actually being sent.
  //
  // This used to set `Content-Type: application/json` on every non-Blob call,
  // including the bodyless DELETEs. Fastify parses the body before the route
  // handler runs and rejects an empty JSON payload outright with
  // FST_ERR_CTP_EMPTY_JSON_BODY (400), so deleting a slide — or a film, or a
  // poster — silently did nothing: the record stayed in the database and the
  // image file stayed on disk, still rendering on the public home page.
  if (init.body != null && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(`/api${path}`, {
    credentials: "same-origin",
    ...init,
    headers
  });
  if (!res.ok) {
    let message = res.statusText;
    try {
      const data = await res.json();
      if (data?.error) message = data.error;
    } catch { /* body was not JSON */ }
    throw new ApiError(message, res.status);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

const post = <T,>(p: string, body?: unknown) => request<T>(p, { method: "POST", body: JSON.stringify(body ?? {}) });

/**
 * Build a query string from the parameters that actually have a value.
 *
 * `limit: 20` and `q: undefined` have to be distinguished: an empty search box
 * must send nothing at all, not `q=`, or the server would filter on the empty
 * string.
 */
function toQuery(params: Record<string, string | number | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") qs.set(k, String(v));
  }
  return qs.toString();
}

export const api = {
  // ---- public ----------------------------------------------------------
  config: () => request<SiteConfig>("/config"),
  stats: () => request<{ movies: number; genres: number; hours: number }>("/stats/public"),
  genres: () => request<Genre[]>("/genres"),
  /**
   * The owner's categories, for the browse page's tag cloud.
   *
   * Only categories that actually hold a published film come back, in the
   * owner's own order with Unknown last, so the tag cloud never offers a tag
   * that leads to an empty page.
   */
  categories: () => request<MovieCategory[]>("/categories"),
  carousel: () => request<{ slides: CarouselSlide[] }>("/carousel"),
  /**
   * The home page ad image. `banner` is null until an admin uploads one, and the
   * home page renders nothing at all in that case.
   */
  ads: () => request<{ banner: AdsBanner | null }>("/ads"),
  movies: (params: Record<string, string | number | undefined> = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") qs.set(k, String(v));
    return request<{ total: number; page: number; limit: number; movies: Movie[] }>(`/movies?${qs}`);
  },
  movie: (slug: string) => request<Movie>(`/movies/${slug}`),
  similar: (slug: string) => request<Movie[]>(`/movies/${slug}/similar`),

  // ---- music -----------------------------------------------------------
  //
  // `q` searches song names AND singers, because a listener who types a name is
  // asking about both at once. `artist` is the exact-match filter behind the
  // list of singers on the music page.
  tracks: (params: Record<string, string | number | undefined> = {}) =>
    request<{ tracks: Track[]; total: number; page: number; limit: number }>(
      `/tracks?${toQuery(params)}`
    ),
  track: (id: number) => request<Track>(`/tracks/${id}`),
  trackArtists: () => request<ArtistName[]>("/tracks/artists"),

  // ---- books -----------------------------------------------------------
  books: (params: Record<string, string | number | undefined> = {}) =>
    request<{ books: Book[]; total: number; page: number; limit: number }>(
      `/books?${toQuery(params)}`
    ),
  book: (id: number) => request<Book>(`/books/${id}`),
  bookAuthors: () => request<AuthorName[]>("/books/authors"),

  // Watch progress is NOT fetched from or sent to the server — it lives only in
  // this browser. "Continue watching" resolves the ids the browser already holds.
  lookupMovies: (ids: number[]) =>
    request<{ movies: Movie[] }>(`/movies/lookup?ids=${ids.join(",")}`),

  // Aggregate popularity counter for the admin dashboard. No viewer identity.
  markViewed: (movieId: number) => post<{ ok: true }>(`/movies/${movieId}/viewed`),

  watchlist: () => request<{ movies: Movie[] }>(`/watchlist/${getDeviceKey()}`),
  toggleWatchlist: (movieId: number, action: "add" | "remove") =>
    post<{ ok: true }>("/watchlist", { deviceKey: getDeviceKey(), movieId, action }),

  presence: (movieId: number, leave = false) =>
    post<{ ok: true; viewers: number }>("/presence", { deviceKey: getDeviceKey(), movieId, leave }),

  // ---- admin -----------------------------------------------------------
  admin: {
    login: (password: string) => post<{ ok: true }>("/admin/login", { password }),
    logout: () => post<{ ok: true }>("/admin/logout"),
    me: () => request<{ ok: true; tmdbEnabled: boolean }>("/admin/me"),
    stats: () => request<AdminStats>("/admin/stats"),

    movies: (params: { q?: string; status?: string; trash?: string } = {}) => {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) if (v) qs.set(k, String(v));
      return request<{ movies: Movie[] }>(`/admin/movies?${qs}`);
    },
    update: (id: number, patch: Partial<Movie> & { genres?: string[]; credits?: any[] }) =>
      request<Movie>(`/admin/movies/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
    remove: (id: number) => request<{ ok: true }>(`/admin/movies/${id}`, { method: "DELETE" }),
    restore: (id: number) => post<{ ok: true }>(`/admin/movies/${id}/restore`),
    purge: (id: number) => request<{ ok: true }>(`/admin/movies/${id}/purge`, { method: "DELETE" }),
    // The same three actions, over a selection. Not a different, stronger delete:
    // only "purge" touches files, however many films are selected.
    bulk: (ids: number[], action: "bin" | "restore" | "purge") =>
      post<BulkResult>("/admin/movies/bulk", { ids, action }),
    feature: (id: number) => post<{ ok: true }>(`/admin/movies/${id}/feature`),
    convert: (id: number) => post<{ jobId: number }>(`/admin/movies/${id}/convert`),
    jobs: () => request<ConversionJob[]>("/admin/jobs"),

    tmdb: (id: string | number) => request<TmdbPreview>(`/admin/tmdb/${id}`),

    /**
     * The owner's film categories.
     *
     * `update` renames, and the server moves the slug with the name; `remove`
     * re-files the category's films under Unknown and answers with how many
     * moved. Unknown itself is refused by the server, not hidden here — the panel
     * shows it, marked, and explains why it cannot be changed.
     */
    categories: {
      list: () => request<{ categories: MovieCategory[] }>("/admin/categories"),
      create: (name: string) => post<MovieCategory>("/admin/categories", { name }),
      update: (id: number, name: string) =>
        request<MovieCategory>(`/admin/categories/${id}`, { method: "PATCH", body: JSON.stringify({ name }) }),
      remove: (id: number) =>
        request<{ ok: true; moved: number; to: number }>(`/admin/categories/${id}`, { method: "DELETE" })
    },

    // Poster and backdrop management. `replace` posts the raw image file, which
    // the server re-encodes to the exact slot size.
    artwork: {
      status: (id: number) =>
        request<{
          posterPath: string | null;
          backdropPath: string | null;
          tmdbId: number | null;
          tmdbEnabled: boolean;
          imageHostBlocked: boolean;
        }>(`/admin/movies/${id}/artwork`),
      replace: (id: number, kind: "poster" | "backdrop", file: Blob) =>
        request<{ ok: true; path: string }>(`/admin/movies/${id}/artwork/${kind}`, {
          method: "POST",
          body: file,
          headers: { "Content-Type": "application/octet-stream" }
        }),
      remove: (id: number, kind: "poster" | "backdrop") =>
        request<{ ok: true }>(`/admin/movies/${id}/artwork/${kind}`, { method: "DELETE" }),
      regenerate: (id: number, kind: "poster" | "backdrop") =>
        post<{ ok: true; path: string }>(`/admin/movies/${id}/artwork/${kind}/regenerate`),
      fromTmdb: (id: number, kind: "poster" | "backdrop") =>
        post<{ ok: true; path: string }>(`/admin/movies/${id}/artwork/${kind}/tmdb`)
    },

    // Home page carousel slides. Uploads post the raw image bytes, exactly like
    // the artwork endpoints, so no multipart parser is required.
    carousel: {
      list: () => request<{ slides: CarouselSlide[] }>("/admin/carousel"),
      upload: (file: Blob, caption = "") => {
        const qs = caption ? `?caption=${encodeURIComponent(caption)}` : "";
        return request<CarouselSlide>(`/admin/carousel${qs}`, {
          method: "POST",
          body: file,
          headers: { "Content-Type": "application/octet-stream" }
        });
      },
      update: (id: number, patch: { caption?: string; sort_order?: number }) =>
        request<CarouselSlide>(`/admin/carousel/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
      reorder: (ids: number[]) => post<{ ok: true }>("/admin/carousel/reorder", { ids }),
      remove: (id: number) => request<{ ok: true }>(`/admin/carousel/${id}`, { method: "DELETE" })
    },

    // The single home page ads banner. `upload` posts the raw image bytes,
    // exactly like the artwork and carousel endpoints, and doubles as the
    // replace action: the server swaps the file and deletes the old one.
    ads: {
      status: () => request<{ banner: AdsBanner | null }>("/admin/ads"),
      upload: (file: Blob) =>
        request<{ banner: AdsBanner | null }>("/admin/ads", {
          method: "POST",
          body: file,
          headers: { "Content-Type": "application/octet-stream" }
        }),
      remove: () => request<{ ok: true }>("/admin/ads", { method: "DELETE" })
    },

    // Music and books. Same raw-body upload convention as the artwork,
    // carousel and ads endpoints; the metadata the file needs (a song's title
    // and singer, a book's title and author) rides in the query string, so no
    // multipart encoding is involved anywhere in the admin panel.
    music: {
      list: (q = "") => request<{ tracks: Track[] }>(`/admin/tracks${q ? `?q=${encodeURIComponent(q)}` : ""}`),
      upload: (file: File, meta: { title: string; artist: string }) => {
        const qs = new URLSearchParams({ filename: file.name, title: meta.title, artist: meta.artist });
        return request<Track>(`/admin/tracks?${qs}`, {
          method: "POST",
          body: file,
          headers: { "Content-Type": "application/octet-stream" }
        });
      },
      update: (id: number, patch: { title?: string; artist?: string }) =>
        request<Track>(`/admin/tracks/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
      remove: (id: number) => request<{ ok: true }>(`/admin/tracks/${id}`, { method: "DELETE" }),
      bulkRemove: (ids: number[]) => post<BulkResult>("/admin/tracks/bulk-delete", { ids })
    },

    books: {
      list: (q = "") => request<{ books: Book[] }>(`/admin/books${q ? `?q=${encodeURIComponent(q)}` : ""}`),
      upload: (file: File, meta: { title: string; author: string }) => {
        const qs = new URLSearchParams({ filename: file.name, title: meta.title, author: meta.author });
        return request<Book>(`/admin/books?${qs}`, {
          method: "POST",
          body: file,
          headers: { "Content-Type": "application/octet-stream" }
        });
      },
      update: (id: number, patch: { title?: string; author?: string }) =>
        request<Book>(`/admin/books/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
      remove: (id: number) => request<{ ok: true }>(`/admin/books/${id}`, { method: "DELETE" }),
      bulkRemove: (ids: number[]) => post<BulkResult>("/admin/books/bulk-delete", { ids })
    },

    // Chunked resumable upload — one protocol for every media type. The raw
    // chunk is sent by lib/upload.ts; the kind is fixed when the session is
    // created, and the metadata that kind needs rides in the completion body.
    uploads: {
      create: (filename: string, size: number, kind: UploadKind = "movie") =>
        post<{ id: string; received: number }>("/admin/uploads", { filename, size, kind }),
      status: (id: string) =>
        request<{ id: string; received: number; total: number; status: string }>(`/admin/uploads/${id}`),
      cancel: (id: string) => post<{ ok: true }>(`/admin/uploads/${id}/cancel`),
      complete: <T>(id: string, meta: Record<string, unknown>) =>
        post<T>(`/admin/uploads/${id}/complete`, meta)
    },

    settings: () => request<Record<string, string | null>>("/admin/settings"),
    saveSettings: (patch: Record<string, string>) =>
      request<{ ok: true }>("/admin/settings", { method: "PUT", body: JSON.stringify(patch) }),

    inbox: () => request<{ path: string; files: { name: string; bytes: number; suggestedTitle: string }[] }>("/admin/inbox"),
    importFromInbox: (name: string, tmdbId?: string, title?: string) =>
      post<Movie>("/admin/inbox/import", { name, tmdbId, title }),

    /**
     * The Pi's resource readings (round 11) — CPU, memory, storage, temperature.
     *
     * The live feed is **not** here: it is Server-Sent Events, which the page
     * opens with its own `EventSource` exactly as the dashboard's live-viewer
     * widget does. `snapshot()` is the one-shot reading used on mount and as the
     * fallback when the stream cannot be opened.
     */
    system: {
      snapshot: () => request<ServerStatus>("/admin/system"),
      history: (window: ServerHistoryWindow = "24h") =>
        request<ServerHistory>(`/admin/system/history?window=${window}`)
    }
  }
};

/** URL for the video element. `id` rather than slug: ids never change. */
export function streamUrl(movieId: number): string {
  return `/api/movies/${movieId}/stream`;
}

/**
 * The video element cannot use the API client's fetch wrapper, so it also
 * cannot attach the device identity as a request header. Keep it in the URL
 * instead; this works consistently for desktop, Safari, and mobile browsers.
 */
export function streamUrlWithDevice(movieId: number, deviceKey: string): string {
  const params = new URLSearchParams({ device: deviceKey });
  return `/api/movies/${movieId}/stream?${params}`;
}

/**
 * The song file, for an `<audio src>`.
 *
 * No device key, unlike the film stream: nothing about a track is tracked, so
 * there is no identity to carry and no query string at all.
 */
export function trackStreamUrl(trackId: number): string {
  return `/api/tracks/${trackId}/stream`;
}

/** The PDF, for the reader's iframe. */
export function bookFileUrl(bookId: number): string {
  return `/api/books/${bookId}/file`;
}

/*
 * The download URLs.
 *
 * Each one is the same bytes as the stream or file URL beside it, on a route
 * whose only difference is a `Content-Disposition: attachment` header — so the
 * browser saves the file under the title the server chose, with the real
 * extension, instead of navigating to it. Nothing is generated or re-encoded:
 * a download is a file transfer, and the server hands over exactly what plays.
 *
 * A plain <a href> rather than a fetch: the browser's own downloader streams to
 * disk and shows its progress, which is the only sane way to save a 6 GB film.
 */
export function movieDownloadUrl(movieId: number): string {
  return `/api/movies/${movieId}/download`;
}

export function trackDownloadUrl(trackId: number): string {
  return `/api/tracks/${trackId}/download`;
}

export function bookDownloadUrl(bookId: number): string {
  return `/api/books/${bookId}/download`;
}
