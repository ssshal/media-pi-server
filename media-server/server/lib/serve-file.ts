import fs from "node:fs";
import fsp from "node:fs/promises";
import type { FastifyReply, FastifyRequest } from "fastify";
import { getSetting } from "../db";

/**
 * Whether the owner has allowed viewers to keep copies.
 *
 * The site has one switch for this — "Downloads" in the admin settings, stored
 * as `allow_downloads` — and it defaults to streaming only. Every `/download`
 * route checks it, so the setting is enforced rather than merely respected in
 * the UI: hiding a button is a decoration, and a URL is not a secret.
 */
export function downloadsAllowed(): boolean {
  return getSetting("allow_downloads") === "true";
}

/**
 * Build a `Content-Disposition` header that survives an arbitrary title.
 *
 * A film called "Amélie" — or anything in Burmese, Japanese or Cyrillic — cannot
 * go into a header raw: Node encodes headers as latin1 and throws
 * `ERR_INVALID_CHAR` on anything outside it, which would turn a download into a
 * 500. So the plain `filename` carries an ASCII-only approximation for old
 * clients and `filename*` carries the real name, percent-encoded as RFC 5987
 * specifies. Every current browser prefers `filename*`.
 *
 * Path separators and quotes are stripped from both: a title is data, and no
 * part of it may be read as a directory.
 */
export function contentDisposition(
  disposition: "inline" | "attachment",
  filename: string
): string {
  const cleaned = filename.replace(/[\r\n]/g, " ").trim() || "download";
  const fallback =
    cleaned.replace(/[^\x20-\x7e]/g, "_").replace(/["\\/]/g, "").trim() || "download";
  const encoded = encodeURIComponent(cleaned).replace(
    /['()!*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/**
 * Serve a file off disk with HTTP Range support, without buffering it in memory.
 *
 * This is the second streaming path in the project, and it is deliberately NOT
 * the one in `routes/stream.ts`. That route answers a `<video>` element and
 * always replies `206` with a bounded first megabyte, a workaround for Android
 * Chrome discovering that a film is seekable only after it has seen a
 * Content-Range header.
 *
 * A song and a PDF want the ordinary behaviour instead: a `200` with the true
 * Content-Length when the client asks for the whole thing, and an honest `206`
 * when it asks for a slice. The browser's PDF viewer in particular will not lay
 * out a document progressively — or let you jump to page 40 — unless the ranges
 * it requests are answered exactly. Both files are played/read by exactly one
 * client at a time, so there is nothing to optimise away here.
 *
 * Returns the reply, already sent, rather than a plain value: Fastify treats a
 * value returned from an async handler as a payload to serialise, so a handler
 * that awaits this and returns its boolean result would overwrite the stream it
 * just started with an empty body. Returning the reply is the documented way to
 * say "this response is finished" — the same shape `routes/stream.ts` uses.
 */
export async function serveFileWithRanges(
  req: FastifyRequest,
  reply: FastifyReply,
  absolutePath: string,
  options: {
    contentType: string;
    downloadName?: string;
    missingMessage: string;
    /**
     * `inline` by default: a book opens in the viewer and a song plays in the
     * page. A download endpoint passes `attachment` so the browser saves the
     * file under its real name instead of navigating to it.
     */
    disposition?: "inline" | "attachment";
  }
): Promise<FastifyReply> {
  let stat: fs.Stats;
  try {
    stat = await fsp.stat(absolutePath);
  } catch {
    return reply.code(410).send({ error: options.missingMessage });
  }
  if (!stat.isFile()) {
    return reply.code(410).send({ error: options.missingMessage });
  }

  const total = stat.size;
  const headers: Record<string, string> = {
    "Content-Type": options.contentType,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=0"
  };
  // The filename is offered either way; only the disposition differs. `inline`
  // is what keeps a book in the viewer and a song in the page, and `attachment`
  // is what makes the download button save the file rather than open it.
  if (options.downloadName) {
    headers["Content-Disposition"] = contentDisposition(
      options.disposition ?? "inline",
      options.downloadName
    );
  }

  const rangeHeader = req.headers.range;

  if (!rangeHeader) {
    const stream = fs.createReadStream(absolutePath);
    // Stop reading the moment the reader navigates away or closes the tab.
    reply.raw.on("close", () => stream.destroy());
    return reply
      .code(200)
      .headers({ ...headers, "Content-Length": String(total) })
      .send(stream);
  }

  // Only single ranges, which is all a browser ever sends for these.
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!match) {
    return reply.code(416).header("Content-Range", `bytes */${total}`).send();
  }

  let start: number;
  let end: number;
  if (match[1] === "") {
    // Suffix range: "bytes=-500" is the final 500 bytes.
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

  const stream = fs.createReadStream(absolutePath, { start, end });
  reply.raw.on("close", () => stream.destroy());
  return reply.code(206).headers({
    ...headers,
    "Content-Range": `bytes ${start}-${end}/${total}`,
    "Content-Length": String(end - start + 1)
  }).send(stream);
}
