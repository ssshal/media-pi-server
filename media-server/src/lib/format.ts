export function formatRuntime(seconds: number): string {
  if (!seconds || seconds <= 0) return "—";
  // Very short clips (test footage, trailers) would otherwise round to "0m".
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, i);
  return `${value.toFixed(value >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

/** "1h 12m left", used on continue-watching cards. */
export function timeLeft(positionSec: number, durationSec: number): string {
  const remaining = Math.max(0, durationSec - positionSec);
  if (remaining < 60) return "almost done";
  const h = Math.floor(remaining / 3600);
  const m = Math.round((remaining % 3600) / 60);
  return h > 0 ? `${h}h ${m}m left` : `${m}m left`;
}

export function percent(positionSec: number, durationSec: number): number {
  if (!durationSec || durationSec <= 0) return 0;
  return Math.min(100, Math.max(0, (positionSec / durationSec) * 100));
}
