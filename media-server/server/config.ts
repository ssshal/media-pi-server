import path from "node:path";
import fs from "node:fs";

function env(name: string, fallback: string): string {
  const v = process.env[name];
  return v === undefined || v === "" ? fallback : v;
}

const DB_PATH = env("DB_PATH", path.join(process.cwd(), "data", "media.db"));
const DB_DIR = path.dirname(DB_PATH);

export const config = {
  port: Number(env("PORT", "8080")),
  host: env("HOST", "0.0.0.0"),

  mediaRoot: path.resolve(env("MEDIA_ROOT", path.join(process.cwd(), "media"))),
  inboxRoot: path.resolve(env("INBOX_ROOT", path.join(process.cwd(), "inbox"))),
  cacheRoot: path.resolve(env("CACHE_ROOT", path.join(process.cwd(), "cache"))),
  dbPath: DB_PATH,
  /**
   * The directory holding the catalogue, and therefore the filesystem the Server
   * status page reports as the **system** volume.
   *
   * ⚠️ This is a deliberate choice rather than a shortcut. The database is the
   * one thing kept on the SD card when the media moves to the NVMe, so the
   * filesystem under it *is* the system disk — and it costs nothing to read,
   * because it is a path the app already holds.
   */
  systemRoot: DB_DIR,

  /** Served at /media — posters, backdrops, filmstrips. Never contains uploads. */
  assetsRoot: path.join(path.resolve(env("CACHE_ROOT", path.join(process.cwd(), "cache"))), "assets"),
  /**
   * In-progress resumable uploads.
   *
   * ⚠️ **This must share a filesystem with `mediaRoot`.** It used to be
   * `DB_DIR/uploads` — the *database's* volume — which was harmless while one
   * disk held everything. Once the media moved to the NVMe it stopped being
   * harmless in two separate ways:
   *
   *   1. `routes/admin.ts` refuses an upload when `bavail(mediaRoot)` is short of
   *      the reserve. Measuring the 1 TB media disk while the bytes land on a
   *      58 GB card means the check passes right up to the moment the card fills.
   *   2. `moveFile()` only copies on `EXDEV`, so the finished upload would be
   *      copied in full instead of renamed — twice the time and twice the space.
   *
   * ⚠️ And it is deliberately **not** inside `mediaRoot`: a half-written `.part`
   * file in the media directory risks being read as a film. `auditConfig()`
   * warns if it is ever pointed there.
   */
  uploadsRoot: path.resolve(env("UPLOADS_ROOT", path.join(DB_DIR, "uploads"))),

  siteName: env("SITE_NAME", "Amber Cinema"),
  adminPassword: env("ADMIN_PASSWORD", "changeme"),
  sessionSecret: env("SESSION_SECRET", "dev-only-secret-change-me"),
  tmdbApiKey: env("TMDB_API_KEY", ""),
  niceLevel: Number(env("NICE_LEVEL", "10")),

  /** Keep this much free on the media disk before refusing new uploads. */
  freeSpaceReserveBytes: 5 * 1024 * 1024 * 1024
};

/** Warn loudly about unsafe defaults rather than silently running insecurely. */
export function auditConfig(): string[] {
  const warnings: string[] = [];
  if (config.adminPassword === "changeme") {
    warnings.push("ADMIN_PASSWORD is still the default 'changeme' — set a real one in .env");
  }
  if (config.sessionSecret === "dev-only-secret-change-me") {
    warnings.push("SESSION_SECRET is the development default — generate one with: openssl rand -hex 32");
  }
  if (!config.tmdbApiKey) {
    warnings.push("TMDB_API_KEY is not set — TMDB auto-fill is disabled, add films manually");
  }
  // ⚠️ Not cosmetic: an upload being staged inside the media directory can be
  // read as a film by the library scan while it is still half written.
  if (isInside(config.uploadsRoot, config.mediaRoot)) {
    warnings.push(
      "UPLOADS_ROOT is inside MEDIA_ROOT — a half-written upload can be picked up as a film. " +
        "Point it at a sibling directory on the same filesystem instead."
    );
  }
  return warnings;
}

/** True when `child` is `parent` itself or sits underneath it. */
function isInside(child: string, parent: string): boolean {
  const c = path.resolve(child);
  const p = path.resolve(parent);
  return c === p || c.startsWith(p + path.sep);
}

export function ensureDirectories(): void {
  for (const dir of [
    config.mediaRoot, config.inboxRoot, config.dbPath ? path.dirname(config.dbPath) : "",
    config.assetsRoot, path.join(config.assetsRoot, "posters"),
    path.join(config.assetsRoot, "backdrops"), path.join(config.assetsRoot, "sprites"),
    path.join(config.assetsRoot, "carousel"),
    path.join(config.assetsRoot, "ads"),
    // Songs and books live in the media volume beside the films, not in the
    // asset cache: they are streamed through the API with range requests rather
    // than served statically, and on a Pi they are the same disk either way.
    path.join(config.mediaRoot, "music"), path.join(config.mediaRoot, "books"),
    config.uploadsRoot
  ]) {
    if (dir) fs.mkdirSync(dir, { recursive: true });
  }
}
