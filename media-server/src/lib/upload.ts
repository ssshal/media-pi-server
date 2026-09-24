import { api } from "./api";
import type { Movie } from "./types";

/**
 * Chunked, resumable upload.
 *
 * A 5 GB film over Wi-Fi will eventually drop a connection. Rather than losing
 * hours of transfer, we send fixed-size chunks and ask the server where it got
 * to before resuming — the browser never holds the whole file in memory.
 */

const CHUNK_SIZE = 8 * 1024 * 1024; // 8 MB

export type UploadProgress = {
  uploadedBytes: number;
  totalBytes: number;
  percent: number;
  bytesPerSecond: number;
  etaSeconds: number;
};

export type UploadHandle = {
  promise: Promise<Movie>;
  cancel: () => void;
};

export function uploadMovie(
  file: File,
  meta: { tmdbId?: string; title?: string; year?: string; overview?: string },
  onProgress: (p: UploadProgress) => void,
  onStage?: (stage: string) => void
): UploadHandle {
  let cancelled = false;
  let uploadId: string | null = null;

  const promise = (async (): Promise<Movie> => {
    onStage?.("Creating upload session…");
    const created = await api.admin.uploads.create(file.name, file.size);
    uploadId = created.id;

    let offset = created.received;
    const startedAt = Date.now();

    while (offset < file.size) {
      if (cancelled) throw new Error("Upload cancelled");

      const end = Math.min(offset + CHUNK_SIZE, file.size);
      const chunk = file.slice(offset, end);

      let attempt = 0;
      // Retry a few times per chunk so a brief Wi-Fi drop does not kill the
      // whole transfer — the server is idempotent for a repeated offset.
      for (;;) {
        try {
          const res = await fetch(`/api/admin/uploads/${uploadId}`, {
            method: "PATCH",
            credentials: "same-origin",
            headers: { "Content-Type": "application/octet-stream", "x-upload-offset": String(offset) },
            body: chunk
          });
          if (res.status === 409) {
            // Someone else moved the offset (or we retried); resync and continue.
            const state = await api.admin.uploads.status(uploadId);
            offset = state.received;
            break;
          }
          if (!res.ok) throw new Error(`Chunk rejected (${res.status})`);
          const data = await res.json();
          offset = data.received;
          break;
        } catch (err) {
          attempt += 1;
          if (attempt >= 4) throw err;
          onStage?.(`Connection hiccup — retrying (${attempt}/3)…`);
          await new Promise((r) => setTimeout(r, 1000 * attempt));
        }
      }

      const elapsed = (Date.now() - startedAt) / 1000;
      const speed = elapsed > 0 ? offset / elapsed : 0;
      onProgress({
        uploadedBytes: offset,
        totalBytes: file.size,
        percent: (offset / file.size) * 100,
        bytesPerSecond: speed,
        etaSeconds: speed > 0 ? (file.size - offset) / speed : 0
      });
      onStage?.("Uploading…");
    }

    onStage?.("Processing on the server…");
    return api.admin.uploads.complete(uploadId, meta);
  })();

  return {
    promise,
    cancel: () => {
      cancelled = true;
      if (uploadId) void api.admin.uploads.cancel(uploadId);
    }
  };
}
