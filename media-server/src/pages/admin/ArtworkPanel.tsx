import { useRef, useState } from "react";
import type { RefObject } from "react";
import { Image as ImageIcon, Loader2, RefreshCw, Trash2, Upload, Wand2 } from "lucide-react";
import Glass from "../../components/Glass";
import { api, artworkUrl } from "../../lib/api";
import type { Movie } from "../../lib/types";

type Kind = "poster" | "backdrop";

/**
 * Replace, regenerate or remove a film's poster and cover image.
 *
 * This exists because TMDB's image host is not reachable from every network.
 * When it is blocked, ingest falls back to a frame from the film — which beats a
 * grey placeholder, but is not real cover art. This is the way to put real cover
 * art in without re-uploading the film.
 *
 * The server re-encodes whatever is uploaded to the exact size the site uses, so
 * an image of the wrong shape is centre-cropped rather than squashed.
 */
export default function ArtworkPanel({ movie, onChange }: { movie: Movie; onChange: () => void }) {
  const [busy, setBusy] = useState<Kind | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const posterInput = useRef<HTMLInputElement>(null);
  const backdropInput = useRef<HTMLInputElement>(null);

  const run = async (kind: Kind, action: () => Promise<unknown>, okText: string) => {
    setBusy(kind);
    setNote(null);
    try {
      await action();
      setNote({ ok: true, text: okText });
      onChange();
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const actionButton =
    "glass inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] text-ink-dim " +
    "transition hover:text-accent disabled:cursor-not-allowed disabled:opacity-40";

  const panel = (
    kind: Kind,
    title: string,
    hint: string,
    input: RefObject<HTMLInputElement | null>,
    frame: string
  ) => {
    const src = artworkUrl(movie, kind);
    return (
      <div className="space-y-3">
        <div>
          <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint">{title}</span>
          <p className="mt-1 max-w-[34ch] text-[11px] leading-relaxed text-ink-faint">{hint}</p>
        </div>

        <div className={"relative overflow-hidden rounded-[14px] border border-stroke bg-void-3 " + frame}>
          {src ? (
            <img src={src} alt="" className="h-full w-full object-cover" />
          ) : (
            <div className="grid h-full place-items-center text-ink-faint">
              <ImageIcon className="h-5 w-5" />
            </div>
          )}
          {busy === kind && (
            <div className="absolute inset-0 grid place-items-center bg-void/70">
              <Loader2 className="h-5 w-5 animate-spin text-accent" />
            </div>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <button type="button" className={actionButton} disabled={busy !== null}
            onClick={() => input.current?.click()}>
            <Upload className="h-3 w-3" /> Upload
          </button>

          <button type="button" className={actionButton} disabled={busy !== null}
            onClick={() => void run(kind, () => api.admin.artwork.regenerate(movie.id, kind),
              "Taken from the film.")}>
            <Wand2 className="h-3 w-3" /> From the film
          </button>

          <button type="button" className={actionButton} disabled={busy !== null || !movie.tmdb_id}
            title={movie.tmdb_id ? undefined : "This film has no TMDB id"}
            onClick={() => void run(kind, () => api.admin.artwork.fromTmdb(movie.id, kind),
              "Downloaded from TMDB.")}>
            <RefreshCw className="h-3 w-3" /> From TMDB
          </button>

          {src && (
            <button type="button" className={actionButton + " hover:text-danger"} disabled={busy !== null}
              onClick={() => void run(kind, () => api.admin.artwork.remove(movie.id, kind), title + " removed.")}>
              <Trash2 className="h-3 w-3" /> Remove
            </button>
          )}
        </div>

        <input
          ref={input}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) {
              void run(kind, () => api.admin.artwork.replace(movie.id, kind, file), "New " + kind + " saved.");
            }
          }}
        />
      </div>
    );
  };

  return (
    <Glass className="p-6">
      <h2 className="mb-1 font-display text-lg">Artwork</h2>
      <p className="mb-5 text-[11px] leading-relaxed text-ink-faint">
        A poster is cropped to 2:3 and a cover image to 16:9. Anything you upload is resized to match,
        so a differently-shaped image is cropped rather than stretched.
      </p>

      <div className="grid gap-6 md:grid-cols-[190px_1fr]">
        {panel("poster", "Poster", "Shown on cards, the watchlist and the film page.", posterInput, "aspect-[2/3] w-[190px]")}
        {panel("backdrop", "Cover image", "The wide image behind the hero and the film page.", backdropInput, "aspect-video w-full")}
      </div>

      {note && (
        <p className={"mt-5 text-[11px] " + (note.ok ? "text-accent" : "text-danger")}>{note.text}</p>
      )}
    </Glass>
  );
}
