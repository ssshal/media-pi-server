import { api } from "./api";
import type { Movie } from "./types";

/**
 * Chunked, resumable upload — the single transfer path for every media type.
 *
 * A 5 GB film over Wi-Fi will eventually drop a connection, so the file goes up
 * in fixed-size chunks and the client asks the server where it got to before
 * resuming. The browser never holds the whole file in memory.
 *
 * Round 5 made this the path for songs and books as well, and that is what makes
 * a progress bar possible for them at all: a single raw POST reports nothing
 * back while it is in flight. Here the byte offset is known after every chunk, so
 * the number on the bar is measured rather than guessed.
 */

const CHUNK_SIZE = 8 * 1024 * 1024; // 8 MB

/** What a session is carrying. Fixed at creation; the server never takes it back. */
export type UploadKind = "movie" | "track" | "book";

export type UploadProgress = {
  uploadedBytes: number;
  totalBytes: number;
  percent: number;
  bytesPerSecond: number;
  etaSeconds: number;
};

export type UploadHandle<T> = {
  promise: Promise<T>;
  cancel: () => void;
};

type ChunkResult = { ok: boolean; status: number; body: { received?: number; error?: string } | null };

/**
 * Send one chunk, reporting bytes as they leave the browser.
 *
 * XMLHttpRequest rather than fetch, for one reason: fetch has no upload-progress
 * event. With an 8 MB chunk there would be no movement on the bar for as long as
 * that chunk took to go out — seconds on a LAN, much longer over a weak Wi-Fi
 * link. `upload.onprogress` is the only way the browser tells us how much of the
 * request body has actually been transmitted, and it costs one small helper to
 * use it.
 */
function sendChunk(
  uploadId: string,
  offset: number,
  chunk: Blob,
  onBytesSent: (sentInThisChunk: number) => void
): { promise: Promise<ChunkResult>; abort: () => void } {
  const xhr = new XMLHttpRequest();

  const promise = new Promise<ChunkResult>((resolve, reject) => {
    xhr.open("PATCH", `/api/admin/uploads/${uploadId}`);
    xhr.withCredentials = true;
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.setRequestHeader("x-upload-offset", String(offset));

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onBytesSent(event.loaded);
    };

    xhr.onload = () => {
      let body: ChunkResult["body"] = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* an error page, not JSON */ }
      resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, body });
    };
    xhr.onerror = () => reject(new Error("The connection dropped while sending. Reconnect and try again."));
    xhr.onabort = () => reject(new Error("Upload cancelled"));
    xhr.ontimeout = () => reject(new Error("The server stopped responding."));

    xhr.send(chunk);
  });

  return { promise, abort: () => xhr.abort() };
}

/**
 * Upload one file through a resumable session and return the record it created.
 *
 * `kind` decides what the server does with it when the last chunk lands — a film
 * is probed and enriched from TMDB, a song is probed as audio, a book is checked
 * for its PDF header. `meta` carries what that kind needs.
 */
export function uploadFile<T>(
  file: File,
  kind: UploadKind,
  meta: Record<string, unknown>,
  onProgress: (progress: UploadProgress) => void,
  onStage?: (stage: string) => void
): UploadHandle<T> {
  let cancelled = false;
  let active: { abort: () => void } | null = null;
  let uploadId: string | null = null;

  const promise = (async (): Promise<T> => {
    onStage?.("Creating upload session…");
    const created = await api.admin.uploads.create(file.name, file.size, kind);
    uploadId = created.id;

    const total = file.size;
    let offset = created.received;

    // Speed is smoothed over the last few reports: one stalled tick should not
    // swing the estimate, and one burst should not promise a finish that is not
    // going to happen.
    let lastAt = Date.now();
    let lastBytes = offset;
    let speed = 0;

    const report = (transferred: number) => {
      const now = Date.now();
      const seconds = (now - lastAt) / 1000;
      if (seconds >= 0.25) {
        // Clamped at zero: after a rejected chunk the offset resyncs backwards,
        // and a negative speed would produce a nonsense time remaining.
        const instant = Math.max(0, (transferred - lastBytes) / seconds);
        speed = speed === 0 ? instant : speed * 0.7 + instant * 0.3;
        lastAt = now;
        lastBytes = transferred;
      }
      const percent = total > 0 ? Math.min(100, (transferred / total) * 100) : 100;
      onProgress({
        uploadedBytes: transferred,
        totalBytes: total,
        percent,
        bytesPerSecond: speed,
        etaSeconds: speed > 0 ? (total - transferred) / speed : 0
      });
    };

    report(offset);

    while (offset < total) {
      if (cancelled) throw new Error("Upload cancelled");

      const end = Math.min(offset + CHUNK_SIZE, total);
      const chunk = file.slice(offset, end);
      const chunkStart = offset;

      let attempt = 0;
      // Retry a few times per chunk so a brief Wi-Fi drop does not kill the
      // whole transfer — the server is idempotent for a repeated offset.
      for (;;) {
        if (cancelled) throw new Error("Upload cancelled");

        const sent = sendChunk(uploadId, offset, chunk, (inChunk) => report(chunkStart + inChunk));
        active = sent;
        try {
          const result = await sent.promise;
          active = null;

          if (result.status === 409) {
            // Someone else moved the offset, or we retried. Resync and continue
            // from what the server actually holds.
            const state = await api.admin.uploads.status(uploadId);
            offset = state.received;
            lastAt = Date.now();
            lastBytes = offset;
            report(offset);
            break;
          }
          if (!result.ok) throw new Error(result.body?.error ?? `Chunk rejected (${result.status})`);

          offset = result.body?.received ?? end;
          report(offset);
          break;
        } catch (err) {
          active = null;
          if (cancelled) throw new Error("Upload cancelled");
          attempt += 1;
          if (attempt >= 4) throw err;
          onStage?.(`Connection hiccup — retrying (${attempt}/3)…`);
          // The resend starts from this chunk, so the bar is told where it
          // really is rather than left showing bytes that did not arrive.
          lastAt = Date.now();
          lastBytes = chunkStart;
          report(chunkStart);
          await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
        }
      }

      onStage?.("Uploading…");
    }

    // The bytes are in, but nothing has been probed, moved or recorded yet. The
    // bar must stop claiming to be a transfer at this point.
    onStage?.("Processing on the server…");
    report(total);
    return api.admin.uploads.complete<T>(uploadId, meta);
  })();

  return {
    promise,
    cancel: () => {
      cancelled = true;
      active?.abort();
      if (uploadId) void api.admin.uploads.cancel(uploadId);
    }
  };
}

/** The film upload — the one path that existed before round 5. */
export function uploadMovie(
  file: File,
  meta: { tmdbId?: string; title?: string; year?: string; overview?: string; categoryId?: number },
  onProgress: (progress: UploadProgress) => void,
  onStage?: (stage: string) => void
): UploadHandle<Movie> {
  return uploadFile<Movie>(file, "movie", meta, onProgress, onStage);
}
