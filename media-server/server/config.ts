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

  /** Served at /media — posters, backdrops, filmstrips. Never contains uploads. */
  assetsRoot: path.join(path.resolve(env("CACHE_ROOT", path.join(process.cwd(), "cache"))), "assets"),
  /** In-progress resumable uploads. Deliberately outside anything we serve. */
  uploadsRoot: path.join(DB_DIR, "uploads"),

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
  return warnings;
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
