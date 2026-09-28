import { useCallback, useEffect, useRef, useState } from "react";
import { Image as ImageIcon, Loader2, Megaphone, Trash2, UploadCloud } from "lucide-react";
import Glass from "../../components/Glass";
import { api, adsBannerUrl } from "../../lib/api";
import type { AdsBanner } from "../../lib/types";

/**
 * Manage the single ad image shown on the home page, under the carousel.
 *
 * Unlike the carousel's slides this is one image, not a collection — there is no
 * ordering and no caption. Uploading replaces whatever was there, and removing
 * it takes the whole section off the home page rather than showing an empty
 * frame.
 *
 * The upload is stored at its own aspect ratio. That is the visible difference
 * from every other image in this admin area (posters, backdrops and slides are
 * all cropped into a fixed slot), and it is why the preview below is rendered at
 * the file's real proportions rather than in a fixed frame.
 */
export default function AdsPanel() {
  const [banner, setBanner] = useState<AdsBanner | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const data = await api.admin.ads.status();
      setBanner(data.banner);
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setNote(null);
    try {
      const data = await api.admin.ads.upload(file);
      setBanner(data.banner);
      setNote({ ok: true, text: "Banner saved. It is live on the home page now." });
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!window.confirm("Remove the ads banner? The image file is deleted too, and the section disappears from the home page.")) {
      return;
    }
    setBusy(true);
    setNote(null);
    try {
      await api.admin.ads.remove();
      setBanner(null);
      setNote({ ok: true, text: "Banner removed. The home page no longer shows the section." });
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const hasRatio = !!banner && banner.width > 0 && banner.height > 0;

  return (
    <div className="space-y-4">
      <Glass className="p-6">
        <h2 className="font-display text-xl">Ads banner</h2>
        <p className="mt-1 max-w-[70ch] text-[13px] leading-relaxed text-ink-dim">
          One image, shown on the home page directly under the carousel. It is displayed exactly
          as you upload it — no crop, no overlay — so it keeps its own proportions, and it is
          inset from the edges of the screen rather than stretched across them. Nothing is shown
          at all while no image is set, so the section simply does not appear.
        </p>

        <div
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            void upload(Array.from(e.dataTransfer.files).find((f) => f.type.startsWith("image/")));
          }}
          onClick={() => !busy && input.current?.click()}
          className={`mt-5 cursor-pointer rounded-[20px] border border-dashed px-6 py-9 text-center transition ${
            dragOver ? "border-accent/70 bg-accent/10" : "border-stroke hover:border-stroke-hi"
          }`}
        >
          <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-fill-strong">
            {busy ? <Loader2 className="h-5 w-5 animate-spin text-accent" /> : <UploadCloud className="h-5 w-5 text-accent" />}
          </span>
          <p className="mt-3 text-[13px] text-ink">
            {busy ? "Saving…" : banner ? "Drop an image here to replace the current banner" : "Drop an image here, or click to choose"}
          </p>
          <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint">
            JPEG · PNG · WebP · any shape
          </p>
        </div>

        <input
          ref={input}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            void upload(file);
          }}
        />

        {note && (
          <p className={`mt-4 text-[11px] ${note.ok ? "text-accent" : "text-danger"}`}>{note.text}</p>
        )}
      </Glass>

      <Glass className="p-6">
        <h2 className="font-display text-lg">Current banner</h2>

        {!loaded ? (
          <p className="mt-4 font-mono text-[11px] text-ink-faint">Loading…</p>
        ) : !banner ? (
          <div className="mt-4 flex items-start gap-3 rounded-[14px] bg-fill-soft px-4 py-3">
            <ImageIcon className="mt-0.5 h-4 w-4 shrink-0 text-ink-faint" />
            <p className="text-[13px] text-ink-dim">
              No banner yet. The home page is skipping the section entirely until you upload one.
            </p>
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            {/* Rendered at the file's real proportions, so this preview is an
                honest picture of what the home page will show. */}
            <img
              src={adsBannerUrl(banner)}
              alt=""
              className="block h-auto w-full rounded-[16px] border border-stroke object-cover"
              style={{ aspectRatio: hasRatio ? `${banner.width} / ${banner.height}` : "16 / 9" }}
            />

            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="font-mono text-[10px] text-ink-faint">
                {hasRatio ? `${banner.width}×${banner.height} — ` : ""}{banner.path}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => input.current?.click()}
                  className="glass inline-flex items-center gap-2 rounded-full px-4 py-2 text-[12px] text-ink-dim transition hover:text-accent disabled:opacity-40"
                >
                  <UploadCloud className="h-3.5 w-3.5" />
                  Replace
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void remove()}
                  className="glass inline-flex items-center gap-2 rounded-full px-4 py-2 text-[12px] text-ink-dim transition hover:text-danger disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Remove
                </button>
              </div>
            </div>
          </div>
        )}
      </Glass>

      <Glass className="p-6">
        <div className="flex items-start gap-3">
          <Megaphone className="mt-0.5 h-4 w-4 shrink-0 text-ink-faint" />
          <p className="text-[12px] leading-relaxed text-ink-faint">
            Replace uploads a new file and deletes the previous one, so the folder never grows.
            The banner is public, like the carousel — anyone who can see the home page can see it.
          </p>
        </div>
      </Glass>
    </div>
  );
}
