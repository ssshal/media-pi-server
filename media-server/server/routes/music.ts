import type { FastifyInstance } from "fastify";
import { db, type TrackRow } from "../db";
import { resolveMediaPath, audioMimeType } from "../lib/paths";
import { downloadsAllowed, serveFileWithRanges } from "../lib/serve-file";

const SORTS: Record<string, string> = {
  recent: "created_at DESC, id DESC",
  title: "title COLLATE NOCASE ASC",
  artist: "artist COLLATE NOCASE ASC, title COLLATE NOCASE ASC",
  duration: "duration_sec DESC"
};

/**
 * The music library — public, and deliberately the plainest API in the project.
 *
 * A track has no artwork, no album and no theme tune to fetch: it is a title, a
 * singer and a file. Everything the site shows comes from the two text columns,
 * which is also why search here matches on both at once — "who sang this" and
 * "what is this called" are the same question to a listener.
 */
export default async function musicRoutes(app: FastifyInstance) {
  app.get("/tracks", async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const where: string[] = [];
    const params: (string | number)[] = [];

    // One search box, two columns: song name or singer, whichever the viewer
    // happened to type.
    if (q.q?.trim()) {
      where.push("(title LIKE ? COLLATE NOCASE OR artist LIKE ? COLLATE NOCASE)");
      const needle = `%${q.q.trim()}%`;
      params.push(needle, needle);
    }
    if (q.artist?.trim()) {
      where.push("artist = ? COLLATE NOCASE");
      params.push(q.artist.trim());
    }

    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const orderBy = SORTS[q.sort ?? "recent"] ?? SORTS.recent;
    const limit = Math.min(Math.max(Number(q.limit ?? 50) || 50, 1), 200);
    const page = Math.max(Number(q.page ?? 1) || 1, 1);
    const offset = (page - 1) * limit;

    const total = (db.prepare(`SELECT COUNT(*) AS n FROM tracks ${clause}`).get(...params) as { n: number }).n;
    const tracks = db.prepare(
      `SELECT * FROM tracks ${clause} ORDER BY ${orderBy} LIMIT ? OFFSET ?`
    ).all(...params, limit, offset) as TrackRow[];

    return { total, page, limit, tracks };
  });

  /**
   * The distinct singers, for the filter on the music page.
   *
   * Registered before `/tracks/:id/...` so the static path can never be mistaken
   * for a track id. A group and a solo singer are the same thing here — there is
   * no "band" concept to model, only the name that appears on the record.
   */
  app.get("/tracks/artists", async () => db.prepare(`
    SELECT artist AS name, COUNT(*) AS count FROM tracks
    WHERE artist != ''
    GROUP BY artist COLLATE NOCASE
    ORDER BY artist COLLATE NOCASE
  `).all());

  /** One track on its own, for the player page. */
  app.get("/tracks/:id", async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ error: "Invalid track id" });
    const track = db.prepare("SELECT * FROM tracks WHERE id = ?").get(id) as TrackRow | undefined;
    if (!track) return reply.code(404).send({ error: "Track not found" });
    return track;
  });

  /**
   * The song itself, with Range support so the player can seek and resume.
   *
   * Streamed rather than served statically: the media volume is never exposed,
   * and the file path is resolved through the traversal guard.
   */
  app.get("/tracks/:id/stream", async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ error: "Invalid track id" });

    const track = db.prepare("SELECT * FROM tracks WHERE id = ?").get(id) as TrackRow | undefined;
    if (!track) return reply.code(404).send({ error: "Track not found" });

    const absolute = resolveMediaPath(track.file_path);
    if (!absolute) {
      req.log.error({ id, filePath: track.file_path }, "music path escaped the media root");
      return reply.code(400).send({ error: "Invalid media path" });
    }

    return serveFileWithRanges(req, reply, absolute, {
      contentType: audioMimeType(track.file_path),
      downloadName: `${track.title}${audioLabelExtension(track.file_path)}`,
      missingMessage: "The audio file is missing from the server"
    });
  });

  /**
   * The same song, saved rather than played.
   *
   * Identical bytes and identical range handling; only the disposition differs.
   * The download button on a track row points here so a listener can keep a song
   * on the device they are listening on, which is the point of a household
   * collection in the first place.
   */
  app.get("/tracks/:id/download", async (req, reply) => {
    if (!downloadsAllowed()) {
      return reply.code(403).send({ error: "Downloads are switched off for this library" });
    }

    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ error: "Invalid track id" });

    const track = db.prepare("SELECT * FROM tracks WHERE id = ?").get(id) as TrackRow | undefined;
    if (!track) return reply.code(404).send({ error: "Track not found" });

    const absolute = resolveMediaPath(track.file_path);
    if (!absolute) {
      req.log.error({ id, filePath: track.file_path }, "music path escaped the media root");
      return reply.code(400).send({ error: "Invalid media path" });
    }

    return serveFileWithRanges(req, reply, absolute, {
      contentType: audioMimeType(track.file_path),
      downloadName: `${track.title}${audioLabelExtension(track.file_path)}`,
      disposition: "attachment",
      missingMessage: "The audio file is missing from the server"
    });
  });
}

/** Keep the stored extension on the suggested filename, so it opens correctly. */
function audioLabelExtension(filePath: string): string {
  const ext = filePath.slice(filePath.lastIndexOf("."));
  return ext.startsWith(".") && ext.length <= 6 ? ext : ".mp3";
}
