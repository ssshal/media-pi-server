import type { FastifyInstance } from "fastify";
import {
  isWindowKey,
  readHistory,
  snapshotPayload,
  subscribeMetrics
} from "../lib/metrics";

/**
 * The readings behind the admin **Server status** page (round 11).
 *
 * Registered as a child plugin of `routes/admin.ts`, exactly as
 * `admin-library.ts` is. That registration is load bearing and is the whole
 * security model here: it is what gives these three routes the `/api/admin`
 * prefix **and the sign-in hook**, so there is no per-handler check that a future
 * route could forget. ⚠️ A metrics route registered on any other plugin would be
 * public, and this page reports the host's internals on a site whose public side
 * has no authentication at all by explicit requirement.
 *
 * See the project vault, `architecture/05-server-metrics.md` §4.
 */
export default async function adminSystemRoutes(app: FastifyInstance) {
  /** The current snapshot — one reading, plus how fresh it is. */
  app.get("/system", async (_req, reply) => {
    const payload = snapshotPayload();
    if (!payload) {
      // Only reachable in the handful of milliseconds between boot and the first
      // collector tick. A readable 503 is better than a page full of zeroes.
      return reply.code(503).send({ error: "The metrics collector has not produced a reading yet" });
    }
    return payload;
  });

  /** A series for the chart. `24h` unless asked for otherwise. */
  app.get("/system/history", async (req, reply) => {
    const raw = String((req.query as { window?: string } | undefined)?.window ?? "24h");
    if (!isWindowKey(raw)) {
      return reply.code(400).send({ error: `Unknown window "${raw}". Use live, 1h or 24h.` });
    }
    return readHistory(raw);
  });

  /**
   * The live feed, over Server-Sent Events — the same mechanism the dashboard's
   * live-viewer widget already uses, and for the same reason: polling would put a
   * request on the wire every five seconds for a number the server already has.
   *
   * The browser's own `EventSource` rides the admin cookie on the same origin, so
   * no token travels in the URL.
   */
  app.get("/system/stream", async (_req, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no"
    });

    // One frame immediately, so a client that connects between ticks is not blank
    // for five seconds.
    const initial = snapshotPayload();
    if (initial) reply.raw.write("data: " + JSON.stringify(initial) + "\n\n");

    subscribeMetrics(reply);
  });
}
