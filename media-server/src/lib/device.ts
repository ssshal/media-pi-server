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

/**
 * A 128-bit random id, as 32 lowercase hex characters.
 *
 * `crypto.randomUUID()` is only defined in a **secure context**. The Pi is
 * reached over plain HTTP on a LAN IP — http://10.0.80.125:9099 — which is not
 * one, so `crypto.randomUUID` is `undefined` there and calling it threw
 * "crypto.randomUUID is not a function" while the watch page was rendering.
 * That took the whole tree down with it, which is what read as a black screen.
 *
 * It never reproduced on the dev machine or in mobile emulation because
 * `localhost` and `127.0.0.1` ARE secure contexts, so the API exists there.
 *
 * `crypto.getRandomValues` carries no such restriction and is present on plain
 * HTTP, so it is the fallback. The final branch exists only so that an exotic
 * browser without `crypto` degrades to a working device id instead of taking
 * the page down; this value is an opaque local identifier for resume progress
 * and the watchlist, never a secret or an auth token.
 */
function randomDeviceKey(): string {
  const c = globalThis.crypto;

  if (typeof c?.randomUUID === "function") {
    return c.randomUUID().replace(/-/g, "");
  }

  if (typeof c?.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  let out = "";
  while (out.length < 32) out += Math.floor(Math.random() * 16).toString(16);
  return out;
}

export function getDeviceKey(): string {
  let key: string | null = null;
  try {
    key = localStorage.getItem(KEY);
  } catch {
    // Private mode / blocked storage: fall through to a fresh id.
  }
  if (!key || !/^[A-Za-z0-9_-]{8,64}$/.test(key)) {
    key = randomDeviceKey();
    try {
      localStorage.setItem(KEY, key);
    } catch {
      // Not fatal — the id simply will not persist between visits.
    }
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
