/**
 * Identity, without accounts.
 *
 * The whole "remember where you were" feature rests on one opaque random id
 * held in localStorage. There is no login, no cookie requirement and nothing
 * server-side that identifies a person — clearing site data is a complete reset.
 */

const KEY = "ac_device";
const PROGRESS_KEY = "ac_progress";
const WATCHLIST_KEY = "ac_watchlist";

export function getDeviceKey(): string {
  let key = localStorage.getItem(KEY);
  if (!key || !/^[A-Za-z0-9_-]{8,64}$/.test(key)) {
    key = crypto.randomUUID().replace(/-/g, "");
    localStorage.setItem(KEY, key);
  }
  return key;
}

export type LocalProgress = Record<string, { positionSec: number; durationSec: number; completed: boolean; updatedAt: number }>;

function readProgress(): LocalProgress {
  try {
    return JSON.parse(localStorage.getItem(PROGRESS_KEY) ?? "{}");
  } catch {
    return {};
  }
}

/**
 * A local mirror of the server record. The server is the source of truth for
 * cross-session data, but the mirror lets the player offer "resume" on the very
 * first paint without waiting for a round trip.
 */
export function getLocalProgress(movieId: number) {
  return readProgress()[String(movieId)] ?? null;
}

export function getAllLocalProgress(): LocalProgress {
  return readProgress();
}

export function saveLocalProgress(
  movieId: number,
  positionSec: number,
  durationSec: number,
  completed = false
): void {
  const all = readProgress();
  all[String(movieId)] = { positionSec, durationSec, completed, updatedAt: Date.now() };
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(all));
  } catch {
    // Quota exceeded — drop the oldest half rather than failing the playback.
    const entries = Object.entries(all).sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, 60);
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(Object.fromEntries(entries)));
  }
}

const COUNTED_KEY = "ac_counted";

/**
 * True the first time this browser reports a given film as played.
 *
 * Keeps the dashboard's popularity counter meaningful: without it, every page
 * reload would count as another view. This is aggregate bookkeeping only — the
 * server learns that a film was played, never by whom.
 */
export function shouldCountView(movieId: number): boolean {
  try {
    const raw = JSON.parse(localStorage.getItem(COUNTED_KEY) ?? "[]");
    const ids: number[] = Array.isArray(raw) ? raw.filter((n) => typeof n === "number") : [];
    if (ids.includes(movieId)) return false;
    ids.push(movieId);
    localStorage.setItem(COUNTED_KEY, JSON.stringify(ids.slice(-500)));
    return true;
  } catch {
    return false;
  }
}

export function readWatchlist(): number[] {
  try {
    const raw = JSON.parse(localStorage.getItem(WATCHLIST_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((n) => typeof n === "number") : [];
  } catch {
    return [];
  }
}

export function setWatchlistCache(ids: number[]): void {
  localStorage.setItem(WATCHLIST_KEY, JSON.stringify(ids));
}

export function isLite(): boolean {
  return localStorage.getItem("ac_lite") === "true";
}

export function setLite(on: boolean): void {
  localStorage.setItem("ac_lite", String(on));
  if (on) document.documentElement.dataset.lite = "true";
  else delete document.documentElement.dataset.lite;
}
