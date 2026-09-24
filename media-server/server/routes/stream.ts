import type { FastifyInstance } from "fastify";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { db, type MovieRow } from "../db";
import { resolveMediaPath } from "../lib/paths";
import { touch } from "../lib/activity";

const MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".ogv": "video/ogg",
  ".srt": "application/x-subrip",
  ".vtt": "text/vtt"
};

function contentLength(range?: { start: number; end: number }, total?: number): number | undefined {
  if (range) return range.end - range.start + 1;
  return total;
}

export default async function streamRoutes(app: FastifyInstance) {
  /**
   * The hot path. Serves the film itself with HTTP Range support so the browser
   * can start instantly, seek freely, and resume after a dropped connection.
   *
   * Nothing is ever buffered into memory: a 6 GB film costs the server a file
   * descriptor and a socket. This is what makes concurrent viewing possible on
   * a 4-core Raspberry Pi with no hardware video encoder.
   */
  app.get("/movies/:id/stream", async (req, reply) => {
    const movieId = Number((req.params as { id: string }).id);
    const movie = db.prepare("SELECT * FROM movies WHERE id = ? AND deleted_at IS NULL")
      .get(movieId) as MovieRow | undefined;
    if (!movie) return reply.code(404).send({ error: "Film not found" });

    const absolute = resolveMediaPath(movie.file_path);
    if (!absolute) {
      req.log.error({ movieId, filePath: movie.file_path }, "media path escaped the media root");
      return reply.code(400).send({ error: "Invalid media path" });
    }

    let stat: fs.Stats;
    try {
      stat = await fsp.stat(absolute);
    } catch {
      return reply.code(410).send({ error: "Media file is missing from the server" });
    }
    if (!stat.isFile()) return reply.code(410).send({ error: "Media file is missing from the server" });

    const total = stat.size;
    const mime = MIME[path.extname(absolute).toLowerCase()] ?? "application/octet-stream";
    // A <video src> request does not inherit custom headers from the API
    // client. Accept the identity in the query string as well so native mobile
    // playback and Safari follow the same path as desktop browsers.
    const query = req.query as { device?: string };
    const headerDevice = typeof req.headers["x-device-key"] === "string" ? req.headers["x-device-key"] : "";
    const queryDevice = typeof query.device === "string" ? query.device : "";
    const deviceKey = headerDevice || (/^[A-Za-z0-9_-]{8,64}$/.test(queryDevice) ? queryDevice : "");
    if (deviceKey) touch(deviceKey, movie.id, movie.title);

    const rangeHeader = req.headers.range;

    // Android Chrome commonly starts with a full-file request and then seeks.
    // Always return a bounded 206 response so it receives an explicit
    // Content-Range instead of a potentially unseekable 200 stream.
    if (!rangeHeader) {
      const end = Math.min(total - 1, 1024 * 1024 - 1);
      const stream = fs.createReadStream(absolute, { start: 0, end });
      reply.raw.on("close", () => stream.destroy());
      reply
        .code(206)
        .header("Content-Range", `bytes 0-${end}/${total}`)
        .header("Content-Length", String(end + 1))
        .header("Content-Type", mime)
        .header("Accept-Ranges", "bytes")
        .header("Cache-Control", "private, max-age=0");
      return reply.send(stream);
    }

    // Only single ranges are handled, which is what every browser sends.
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match) {
      return reply.code(416).header("Content-Range", `bytes */${total}`).send();
    }

    let start: number;
    let end: number;
    if (match[1] === "") {
      // Suffix range: "bytes=-500" means the final 500 bytes.
      const suffix = Number(match[2]);
      if (!Number.isFinite(suffix) || suffix <= 0) {
        return reply.code(416).header("Content-Range", `bytes */${total}`).send();
      }
      start = Math.max(0, total - suffix);
      end = total - 1;
    } else {
      start = Number(match[1]);
      end = match[2] === "" ? total - 1 : Number(match[2]);
    }

    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
      return reply.code(416).header("Content-Range", `bytes */${total}`).send();
    }
    end = Math.min(end, total - 1);

    const stream = fs.createReadStream(absolute, { start, end });

    // If the viewer seeks away or closes the tab, stop reading immediately
    // instead of streaming the rest of the file into a dead socket.
    reply.raw.on("close", () => stream.destroy());

    reply
      .code(206)
      .header("Content-Range", `bytes ${start}-${end}/${total}`)
      .header("Accept-Ranges", "bytes")
      .header("Content-Length", String(contentLength({ start, end })))
      .header("Content-Type", mime)
      .header("Cache-Control", "private, max-age=0");

    return reply.send(stream);
  });

  /** Subtitle tracks attached to a film, as WebVTT. */
  app.get("/movies/:id/subtitles", async (req, reply) => {
    const movieId = Number((req.params as { id: string }).id);
    const movie = db.prepare("SELECT * FROM movies WHERE id = ?").get(movieId) as MovieRow | undefined;
    if (!movie) return reply.code(404).send({ error: "Film not found" });

    const dir = path.dirname(resolveMediaPath(movie.file_path) ?? "");
    try {
      const entries = await fsp.readdir(dir);
      const base = path.basename(movie.file_path, path.extname(movie.file_path));
      return entries
        .filter((f) => /\.(vtt|srt)$/i.test(f) && f.startsWith(base))
        .map((f) => {
          const lang = f.replace(base, "").replace(/\.(vtt|srt)$/i, "").replace(/^[.\-_]/, "") || "en";
          return { file: f, label: lang.toUpperCase(), lang };
        });
    } catch {
      return [];
    }
  });
}
