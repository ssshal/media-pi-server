import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronDown, ChevronUp, Image as ImageIcon, Images, Loader2, Trash2, UploadCloud
} from "lucide-react";
import Glass from "../../components/Glass";
import { api, carouselImageUrl } from "../../lib/api";
import type { CarouselSlide } from "../../lib/types";

/**
 * Manage the pictures shown in the home page carousel.
 *
 * This is the whole of that feature's controls: upload, caption, order, delete.
 * The server re-encodes every upload to a fixed 1920x1080 frame, so a photo from
 * a phone and a screenshot both end up as the same shape on the home page
 * instead of the layout shifting with whatever was uploaded.
 */
export default function CarouselPanel() {
  const [slides, setSlides] = useState<CarouselSlide[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const data = await api.admin.carousel.list();
      setSlides(data.slides);
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
      setSlides([]);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  /** Uploaded one at a time: each is decoded by ffmpeg on the server. */
  const upload = async (files: File[]) => {
    if (files.length === 0) return;
    setBusy(true);
    setNote(null);

    let added = 0;
    const failures: string[] = [];
    for (const [index, file] of files.entries()) {
      setProgress(`Uploading ${index + 1} of ${files.length}…`);
      try {
        await api.admin.carousel.upload(file);
        added += 1;
      } catch (err) {
        failures.push(`${file.name}: ${(err as Error).message}`);
      }
    }

    setProgress(null);
    setBusy(false);
    setNote(
      failures.length > 0
        ? { ok: false, text: failures.join(" · ") }
        : { ok: true, text: added === 1 ? "Slide added." : `${added} slides added.` }
    );
    await load();
  };

  const remove = async (slide: CarouselSlide) => {
    if (!window.confirm("Delete this slide? The image file is removed too.")) return;
    setBusy(true);
    setNote(null);
    try {
      await api.admin.carousel.remove(slide.id);
      setSlides((prev) => (prev ?? []).filter((s) => s.id !== slide.id));
      setNote({ ok: true, text: "Slide deleted." });
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  /** Move a slide one place and persist the whole running order. */
  const move = async (index: number, direction: -1 | 1) => {
    const list = slides ?? [];
    const target = index + direction;
    if (target < 0 || target >= list.length) return;

    const next = [...list];
    [next[index], next[target]] = [next[target], next[index]];
    setSlides(next); // optimistic: the order is already local state
    try {
      await api.admin.carousel.reorder(next.map((s) => s.id));
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
      await load();
    }
  };

  const saveCaption = async (slide: CarouselSlide, caption: string) => {
    if (caption === slide.caption) return;
    try {
      await api.admin.carousel.update(slide.id, { caption });
      setSlides((prev) => (prev ?? []).map((s) => (s.id === slide.id ? { ...s, caption } : s)));
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
    }
  };

  const field =
    "w-full rounded-[14px] border border-stroke bg-white/[0.04] px-4 py-2.5 text-[13px] text-ink " +
    "placeholder:text-ink-faint focus:border-accent/60 focus:outline-none focus:ring-1 focus:ring-accent/40";
  const actionButton =
    "glass grid h-9 w-9 place-items-center rounded-full text-ink-dim transition " +
    "hover:text-accent disabled:cursor-not-allowed disabled:opacity-40";

  return (
    <div className="space-y-4">
      <Glass className="p-6">
        <h2 className="font-display text-xl">Home carousel</h2>
        <p className="mt-1 max-w-[70ch] text-[13px] leading-relaxed text-ink-dim">
          These pictures are the first thing on the home page. Anything you upload is cropped to a
          16:9 frame at 1920x1080, so photos of any shape will fit — but a wide, well-lit image
          works best. Without at least one slide the home page falls back to a plain title banner.
        </p>

        <div
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            void upload(Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith("image/")));
          }}
          onClick={() => !busy && input.current?.click()}
          className={`mt-5 cursor-pointer rounded-[20px] border border-dashed px-6 py-9 text-center transition ${
            dragOver ? "border-accent/70 bg-accent/10" : "border-stroke hover:border-stroke-hi"
          }`}
        >
          <span className="grid h-12 w-12 place-items-center rounded-full bg-white/[0.05] mx-auto">
            {busy ? <Loader2 className="h-5 w-5 animate-spin text-accent" /> : <UploadCloud className="h-5 w-5 text-accent" />}
          </span>
          <p className="mt-3 text-[13px] text-ink">
            {progress ?? "Drop images here, or click to choose"}
          </p>
          <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint">
            JPEG · PNG · WebP
          </p>
        </div>

        <input
          ref={input}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            void upload(files);
          }}
        />

        {note && (
          <p className={`mt-4 text-[11px] ${note.ok ? "text-accent" : "text-danger"}`}>{note.text}</p>
        )}
      </Glass>

      <Glass className="p-6">
        <h2 className="font-display text-lg">
          Slides{" "}
          <span className="font-mono text-[11px] text-ink-faint">{slides?.length ?? 0}</span>
        </h2>

        {slides === null ? (
          <p className="mt-4 font-mono text-[11px] text-ink-faint">Loading…</p>
        ) : slides.length === 0 ? (
          <div className="mt-4 flex items-start gap-3 rounded-[14px] bg-white/[0.03] px-4 py-3">
            <ImageIcon className="mt-0.5 h-4 w-4 shrink-0 text-ink-faint" />
            <p className="text-[13px] text-ink-dim">
              No slides yet. The home page is showing its fallback banner until you add one.
            </p>
          </div>
        ) : (
          <ul className="mt-4 space-y-3">
            {slides.map((slide, index) => (
              <li
                key={slide.id}
                className="flex flex-col gap-3 rounded-[16px] border border-stroke bg-white/[0.02] p-3 sm:flex-row sm:items-center"
              >
                <img
                  src={carouselImageUrl(slide)}
                  alt=""
                  className="aspect-video w-full shrink-0 rounded-[12px] object-cover sm:w-[176px]"
                />

                <div className="min-w-0 flex-1">
                  <input
                    defaultValue={slide.caption}
                    placeholder="Caption (optional)"
                    disabled={busy}
                    onBlur={(e) => void saveCaption(slide, e.target.value.trim())}
                    onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                    className={field}
                  />
                  <p className="mt-1.5 font-mono text-[10px] text-ink-faint">
                    Slide {index + 1} · added {slide.created_at}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    className={actionButton}
                    aria-label="Move earlier"
                    disabled={busy || index === 0}
                    onClick={() => void move(index, -1)}
                  >
                    <ChevronUp className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    className={actionButton}
                    aria-label="Move later"
                    disabled={busy || index === slides.length - 1}
                    onClick={() => void move(index, 1)}
                  >
                    <ChevronDown className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    className={actionButton + " hover:text-danger"}
                    aria-label="Delete slide"
                    disabled={busy}
                    onClick={() => void remove(slide)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Glass>

      <Glass className="p-6">
        <div className="flex items-start gap-3">
          <Images className="mt-0.5 h-4 w-4 shrink-0 text-ink-faint" />
          <p className="text-[12px] leading-relaxed text-ink-faint">
            Slides rotate automatically every few seconds, and stop rotating while the pointer is over
            them. Deleting a slide removes its image file from the server as well as the entry here.
          </p>
        </div>
      </Glass>
    </div>
  );
}
