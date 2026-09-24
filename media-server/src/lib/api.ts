import { getDeviceKey } from "./device";
import type { AdminStats, CarouselSlide, Genre, Movie, SiteConfig, TmdbPreview, ConversionJob } from "./types";

// Re-exported so components can import the API client and the media URL helper
// from a single place.
export { mediaUrl, artworkUrl, carouselImageUrl } from "./types";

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

export const api = {
  // ---- public ----------------------------------------------------------
  config: () => request<SiteConfig>("/config"),
  stats: () => request<{ movies: number; genres: number; hours: number }>("/stats/public"),
  genres: () => request<Genre[]>("/genres"),
  carousel: () => request<{ slides: CarouselSlide[] }>("/carousel"),
  movies: (params: Record<string, string | number | undefined> = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") qs.set(k, String(v));
    return request<{ total: number; page: number; limit: number; movies: Movie[] }>(`/movies?${qs}`);
  },
  movie: (slug: string) => request<Movie>(`/movies/${slug}`),
  similar: (slug: string) => request<Movie[]>(`/movies/${slug}/similar`),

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
    feature: (id: number) => post<{ ok: true }>(`/admin/movies/${id}/feature`),
    convert: (id: number) => post<{ jobId: number }>(`/admin/movies/${id}/convert`),
    jobs: () => request<ConversionJob[]>("/admin/jobs"),

    tmdb: (id: string | number) => request<TmdbPreview>(`/admin/tmdb/${id}`),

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

    // Chunked resumable upload. The raw chunk is sent by lib/upload.ts.
    uploads: {
      create: (filename: string, size: number) =>
        post<{ id: string; received: number }>("/admin/uploads", { filename, size }),
      status: (id: string) =>
        request<{ id: string; received: number; total: number; status: string }>(`/admin/uploads/${id}`),
      cancel: (id: string) => post<{ ok: true }>(`/admin/uploads/${id}/cancel`),
      complete: (id: string, meta: { tmdbId?: string; title?: string; year?: string; overview?: string }) =>
        post<Movie>(`/admin/uploads/${id}/complete`, meta)
    },

    settings: () => request<Record<string, string | null>>("/admin/settings"),
    saveSettings: (patch: Record<string, string>) =>
      request<{ ok: true }>("/admin/settings", { method: "PUT", body: JSON.stringify(patch) }),

    inbox: () => request<{ path: string; files: { name: string; bytes: number; suggestedTitle: string }[] }>("/admin/inbox"),
    importFromInbox: (name: string, tmdbId?: string, title?: string) =>
      post<Movie>("/admin/inbox/import", { name, tmdbId, title })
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
