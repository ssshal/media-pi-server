import type { FastifyReply } from "fastify";

/**
 * In-memory registry of who is watching what right now, powering the admin
 * dashboard's live-viewer widget over Server-Sent Events.
 *
 * Deliberately not persisted: it describes *this moment*, and a restart should
 * legitimately report zero viewers rather than resurrect stale ones.
 */
type Viewer = { deviceKey: string; movieId: number; title: string; startedAt: number; lastSeen: number };

const viewers = new Map<string, Viewer>();
const subscribers = new Set<FastifyReply>();
const IDLE_MS = 30_000;

function sweep(): void {
  const cutoff = Date.now() - IDLE_MS;
  for (const [key, v] of viewers) if (v.lastSeen < cutoff) viewers.delete(key);
}

export function touch(deviceKey: string, movieId: number, title: string): void {
  const existing = viewers.get(deviceKey);
  viewers.set(deviceKey, {
    deviceKey,
    movieId,
    title,
    startedAt: existing?.movieId === movieId ? existing.startedAt : Date.now(),
    lastSeen: Date.now()
  });
}

export function detach(deviceKey: string): void {
  viewers.delete(deviceKey);
}

export function snapshot() {
  sweep();
  return {
    count: viewers.size,
    viewers: [...viewers.values()].map((v) => ({
      deviceKey: v.deviceKey.slice(0, 8),
      title: v.title,
      minutes: Math.round((Date.now() - v.startedAt) / 60000)
    }))
  };
}

export function subscribe(reply: FastifyReply): void {
  subscribers.add(reply);
  reply.raw.on("close", () => subscribers.delete(reply));
}

export function broadcast(): void {
  const payload = `data: ${JSON.stringify(snapshot())}\n\n`;
  for (const reply of subscribers) {
    try { reply.raw.write(payload); } catch { subscribers.delete(reply); }
  }
}

setInterval(() => { sweep(); broadcast(); }, 5000).unref();
