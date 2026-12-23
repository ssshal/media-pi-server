import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { motion, AnimatePresence } from "framer-motion";
import {
  UploadCloud, FileVideo, Loader2, CheckCircle2, XCircle, Sparkles, RefreshCw, Tags
} from "lucide-react";
import Glass from "../../components/Glass";
import { api } from "../../lib/api";
import { uploadMovie, type UploadProgress } from "../../lib/upload";
import { formatBytes } from "../../lib/format";
import type { Movie, MovieCategory, TmdbPreview } from "../../lib/types";

function Inbox() {
  const [data, setData] = useState<{ path: string; files: { name: string; bytes: number; suggestedTitle: string }[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [ids, setIds] = useState<Record<string, string>>({});

  const load = () => api.admin.inbox().then(setData).catch((e) => setMessage(e.message));
  useEffect(() => { void load(); }, []);

  const importOne = async (name: string) => {
    setBusy(name);
    setMessage(null);
    try {
      const movie = await api.admin.importFromInbox(name, ids[name]);
      setMessage(`Imported "${movie.title}"`);
      void load();
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Glass className="p-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-display text-xl">Inbox</h2>
          <p className="mt-1 text-[13px] text-ink-dim">
            Drop files into this folder to load a library in bulk — far faster than uploading through the browser.
          </p>
          {data && <p className="mt-2 font-mono text-[11px] text-accent">{data.path}</p>}
        </div>
        <button onClick={() => void load()} className="glass grid h-9 w-9 place-items-center rounded-full text-ink-dim hover:text-accent">
          <RefreshCw className="h-4 w-4" />
        </button>
      </div>

      {message && <p className="mt-3 font-mono text-[11px] text-accent">{message}</p>}

      <div className="mt-5 space-y-2">
        {!data || data.files.length === 0 ? (
          <p className="py-8 text-center text-[13px] text-ink-faint">
            Nothing in the inbox. Copy a film into the folder above and refresh.
          </p>
        ) : (
          data.files.map((f) => (
            <div key={f.name} className="flex flex-wrap items-center gap-3 rounded-[14px] bg-fill-soft px-4 py-3">
              <FileVideo className="h-4 w-4 shrink-0 text-accent" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px]">{f.suggestedTitle}</p>
                <p className="truncate font-mono text-[10px] text-ink-faint">{f.name} · {formatBytes(f.bytes)}</p>
              </div>
              <input
                value={ids[f.name] ?? ""}
                onChange={(e) => setIds({ ...ids, [f.name]: e.target.value })}
                placeholder="TMDB id (optional)"
                className="w-36 rounded-full border border-stroke bg-fill px-3.5 py-2 font-mono text-[11px] focus:border-accent/60 focus:outline-none"
              />
              <button
                onClick={() => void importOne(f.name)}
                disabled={busy === f.name}
                className="rounded-full bg-accent/15 px-4 py-2 text-[12px] text-accent transition hover:bg-accent/25 disabled:opacity-40"
              >
                {busy === f.name ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Import"}
              </button>
            </div>
          ))
        )}
      </div>
    </Glass>
  );
}

/**
 * Upload flow.
 *
 * The admin supplies a TMDB id while uploading, so the film arrives already
 * titled, illustrated and populated with cast — no manual data entry. The file
 * itself is sent in resumable chunks by lib/upload.ts.
 */
export default function Upload({ defaultTab = "upload" }: { defaultTab?: "upload" | "inbox" }) {
  const navigate = useNavigate();
  const [tab, setTab] = useState<"upload" | "inbox">(defaultTab);
  const fileInput = useRef<HTMLInputElement>(null);

  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [tmdbId, setTmdbId] = useState("");
  const [title, setTitle] = useState("");
  const [year, setYear] = useState("");
  const [preview, setPreview] = useState<TmdbPreview | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  // The owner's category, chosen here and applied when the upload lands.
  // `categories` is null until the list arrives, so the box can say "loading"
  // rather than briefly claiming there is nothing to choose.
  const [categories, setCategories] = useState<MovieCategory[] | null>(null);
  const [categoryId, setCategoryId] = useState<number | null>(null);
  // Set the moment the admin touches the box, so a slow list arriving afterwards
  // cannot overwrite a choice that was already made.
  const categoryPicked = useRef(false);

  // The list arrives already ordered by the owner, with Unknown last, so its
  // first entry IS the default this upload will be filed under. The server
  // resolves the same default if this fetch never lands and nothing is sent.
  useEffect(() => {
    let alive = true;
    api.admin.categories.list()
      .then((data) => {
        if (!alive) return;
        setCategories(data.categories);
        if (!categoryPicked.current) setCategoryId(data.categories[0]?.id ?? null);
      })
      .catch(() => alive && setCategories([]));
    return () => { alive = false; };
  }, []);

  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [stage, setStage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Movie | null>(null);
  const [busy, setBusy] = useState(false);
  const cancelRef = useRef<(() => void) | null>(null);

  const pickFile = (f: File | null) => {
    setFile(f);
    setError(null);
    setDone(null);
  };

  const fetchPreview = async () => {
    if (!tmdbId.trim()) return;
    setPreviewBusy(true);
    setError(null);
    try {
      setPreview(await api.admin.tmdb(tmdbId.trim()));
    } catch (err) {
      setPreview(null);
      setError((err as Error).message);
    } finally {
      setPreviewBusy(false);
    }
  };

  const start = () => {
    if (!file) return;
    setBusy(true);
    setError(null);
    setDone(null);
    setProgress({ uploadedBytes: 0, totalBytes: file.size, percent: 0, bytesPerSecond: 0, etaSeconds: 0 });

    const handle = uploadMovie(
      file,
      {
        tmdbId: tmdbId.trim() || undefined,
        title: title.trim() || undefined,
        year: year.trim() || undefined,
        // Sent explicitly rather than left to the server's fallback, so the film
        // is filed under the category the admin can actually see selected.
        categoryId: categoryId ?? undefined
      },
      setProgress,
      setStage
    );
    cancelRef.current = handle.cancel;

    handle.promise
      .then((movie) => { setDone(movie); setFile(null); })
      .catch((err) => setError((err as Error).message))
      .finally(() => { setBusy(false); setProgress(null); cancelRef.current = null; });
  };

  const field = "w-full rounded-full border border-stroke bg-fill px-5 py-3 text-[13px] text-ink placeholder:text-ink-faint focus:border-accent/60 focus:outline-none focus:ring-1 focus:ring-accent/40";

  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        {([
          ["upload", "Upload a file"],
          ["inbox", "Inbox"]
        ] as const).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`rounded-full px-4 py-2 text-[12px] transition ${
              tab === key ? "bg-accent/15 text-accent" : "bg-fill-strong text-ink-dim hover:text-ink"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "inbox" ? <Inbox /> : (
        <div className="grid gap-5 lg:grid-cols-[1.15fr_1fr]">
          {/* ------------------------------------------------ left: file */}
          <Glass className="p-6">
            <h2 className="font-display text-xl">The film file</h2>
            <p className="mt-1 text-[13px] text-ink-dim">
              Files are sent in resumable chunks, so a dropped connection continues where it left off.
            </p>

            <div
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                const f = e.dataTransfer.files?.[0];
                if (f) pickFile(f);
              }}
              onClick={() => fileInput.current?.click()}
              className={`mt-5 cursor-pointer rounded-[20px] border-2 border-dashed px-6 py-12 text-center transition ${
                dragging ? "border-accent bg-accent/10" : "border-stroke hover:border-accent/50 hover:bg-fill-soft"
              }`}
            >
              <input
                ref={fileInput}
                type="file"
                accept="video/*,.mkv,.mp4,.m4v,.mov,.webm,.avi"
                className="hidden"
                onChange={(e) => pickFile(e.target.files?.[0] ?? null)}
              />
              <motion.div animate={{ y: dragging ? -6 : 0 }} transition={{ type: "spring", stiffness: 300, damping: 20 }}>
                {file ? <FileVideo className="mx-auto h-9 w-9 text-accent" /> : <UploadCloud className="mx-auto h-9 w-9 text-ink-faint" />}
              </motion.div>
              <p className="mt-3 font-display text-lg">
                {file ? file.name : "Drop a film here, or click to choose"}
              </p>
              <p className="mt-1 font-mono text-[11px] text-ink-faint">
                {file ? formatBytes(file.size) : "MP4 · MKV · MOV · WEBM · AVI"}
              </p>
            </div>

            <div className="mt-5">
              <label className="mb-2 block font-mono text-[10px] uppercase tracking-[0.16em] text-ink-faint">
                TMDB movie id
              </label>
              <div className="flex gap-2">
                <input
                  value={tmdbId}
                  onChange={(e) => setTmdbId(e.target.value.replace(/[^0-9]/g, ""))}
                  onBlur={() => { if (tmdbId.trim() && !preview) void fetchPreview(); }}
                  inputMode="numeric"
                  placeholder="e.g. 27205"
                  className={field}
                />
                <button
                  onClick={() => void fetchPreview()}
                  disabled={!tmdbId.trim() || previewBusy}
                  className="glass inline-flex shrink-0 items-center gap-2 rounded-full px-4 text-[12px] text-accent transition disabled:opacity-40"
                >
                  {previewBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                  Fetch
                </button>
              </div>
              <p className="mt-2 font-mono text-[10px] leading-relaxed text-ink-faint">
                Find the id in a TMDB film URL — themoviedb.org/movie/<span className="text-accent">27205</span>.
                Without it, the title is guessed from the filename and you can edit everything afterwards.
              </p>
            </div>

            {/*
              The owner's category, directly under the TMDB box.

              Always has a value: the list arrives ordered by the owner with
              Unknown last, so it opens on the first real category, and on Unknown
              while that is the only one there is. That is what "the admin must
              choose one" means here — the choice is never empty, and whatever is
              showing is what the film is filed under.
            */}
            <div className="mt-5">
              <label
                htmlFor="upload-category"
                className="mb-2 block font-mono text-[10px] uppercase tracking-[0.16em] text-ink-faint"
              >
                Movie category
              </label>
              <div className="flex gap-2">
                <select
                  id="upload-category"
                  value={categoryId ?? ""}
                  onChange={(e) => {
                    categoryPicked.current = true;
                    setCategoryId(Number(e.target.value));
                  }}
                  disabled={categories === null}
                  className={field + " appearance-none disabled:opacity-50"}
                >
                  {categories === null && <option value="">Loading categories…</option>}
                  {categories?.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}{c.count > 0 ? ` (${c.count})` : ""}
                    </option>
                  ))}
                </select>
                <Link
                  to="/admin/categories"
                  title="Manage movie categories"
                  className="glass inline-flex shrink-0 items-center gap-2 rounded-full px-4 text-[12px] text-accent transition"
                >
                  <Tags className="h-3.5 w-3.5" />
                  Manage
                </Link>
              </div>
              <p className="mt-2 font-mono text-[10px] leading-relaxed text-ink-faint">
                Your own filing — not a genre. One category per film; change it later from the library
                or a film's edit page.
              </p>
            </div>

            <button
              onClick={() => setShowAdvanced((v) => !v)}
              className="mt-4 text-[12px] text-ink-faint transition hover:text-accent"
            >
              {showAdvanced ? "− Hide" : "+ Override"} title and year manually
            </button>

            <AnimatePresence>
              {showAdvanced && (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  className="overflow-hidden"
                >
                  <div className="mt-3 grid gap-2 sm:grid-cols-[2fr_1fr]">
                    <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title override" className={field} />
                    <input
                      value={year} onChange={(e) => setYear(e.target.value.replace(/[^0-9]/g, ""))}
                      placeholder="Year" inputMode="numeric" className={field}
                    />
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </Glass>

          {/* ------------------------------------------ right: preview */}
          <Glass className="p-6">
            <h2 className="font-display text-xl">Preview</h2>
            <p className="mt-1 text-[13px] text-ink-dim">What will be added to the library.</p>

            {preview ? (
              <div className="mt-5">
                <div className="flex gap-4">
                  {preview.posterUrl && (
                    <img
                      src={preview.posterUrl} alt={preview.title}
                      className="h-40 w-[106px] shrink-0 rounded-[12px] border border-stroke object-cover"
                    />
                  )}
                  <div className="min-w-0">
                    <h3 className="font-display text-xl leading-tight">{preview.title}</h3>
                    <p className="mt-1 font-mono text-[11px] text-ink-faint">
                      {[preview.year, preview.contentRating, preview.rating > 0 ? `★ ${preview.rating.toFixed(1)}` : null]
                        .filter(Boolean).join(" · ")}
                    </p>
                    {preview.director && (
                      <p className="mt-2 text-[12px] text-ink-dim">Directed by <span className="text-ink">{preview.director}</span></p>
                    )}
                    <p className="mt-2 line-clamp-4 text-[12px] leading-relaxed text-ink-dim">{preview.overview}</p>
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap gap-1.5">
                  {preview.genres.map((g) => (
                    <span key={g} className="rounded-full bg-fill-strong px-2.5 py-1 text-[11px] text-ink-dim">{g}</span>
                  ))}
                </div>

                <p className="mt-4 font-mono text-[11px] text-accent">
                  ✓ {preview.castCount} cast members will be fetched with photos
                </p>
              </div>
            ) : (
              <div className="mt-5 grid place-items-center rounded-[18px] border border-dashed border-stroke px-6 py-12 text-center">
                <Sparkles className="h-7 w-7 text-ink-faint" />
                <p className="mt-3 text-[13px] text-ink-faint">
                  Enter a TMDB id and press Fetch to see the poster, synopsis and cast.
                </p>
              </div>
            )}

            {/* progress */}
            <AnimatePresence>
              {progress && (
                <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="mt-6">
                  <div className="flex items-baseline justify-between font-mono text-[11px] text-ink-dim">
                    <span>{stage}</span>
                    <span className="text-accent">{progress.percent.toFixed(1)}%</span>
                  </div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-track">
                    <motion.div
                      className="h-full rounded-full bg-gradient-to-r from-accent to-accent-2"
                      animate={{ width: `${progress.percent}%` }}
                      transition={{ ease: "linear", duration: 0.3 }}
                    />
                  </div>
                  <div className="mt-2 flex justify-between font-mono text-[10px] text-ink-faint">
                    <span>{formatBytes(progress.uploadedBytes)} / {formatBytes(progress.totalBytes)}</span>
                    <span>
                      {progress.bytesPerSecond > 0 && `${formatBytes(progress.bytesPerSecond)}/s · ${Math.ceil(progress.etaSeconds)}s left`}
                    </span>
                  </div>
                  <button onClick={() => cancelRef.current?.()} className="mt-3 text-[12px] text-danger hover:underline">
                    Cancel upload
                  </button>
                </motion.div>
              )}
            </AnimatePresence>

            {error && (
              <div className="mt-5 flex items-start gap-2 rounded-[14px] border border-danger/30 bg-danger/10 px-4 py-3 text-[12px] text-danger">
                <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {error}
              </div>
            )}

            {done && (
              <div className="mt-5 rounded-[16px] border border-success/30 bg-success/10 px-4 py-4">
                <div className="flex items-center gap-2 text-success">
                  <CheckCircle2 className="h-4 w-4" />
                  <span className="text-[13px] font-semibold">Added to the library</span>
                </div>
                <p className="mt-1 text-[13px] text-ink-dim">“{done.title}” is now live on the public site.</p>
                <div className="mt-3 flex gap-2">
                  <button
                    onClick={() => navigate({ to: "/admin/movie/$id", params: { id: String(done.id) } })}
                    className="rounded-full bg-fill-strong px-4 py-2 text-[12px] text-ink hover:bg-fill-max"
                  >
                    Edit details
                  </button>
                  <button
                    onClick={() => { setDone(null); setPreview(null); setTmdbId(""); setTitle(""); setYear(""); }}
                    className="rounded-full px-4 py-2 text-[12px] text-ink-faint hover:text-ink"
                  >
                    Add another
                  </button>
                </div>
              </div>
            )}

            <button
              onClick={start}
              disabled={!file || busy}
              className="accent-glow mt-6 inline-flex w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-accent to-accent-2 py-3.5 text-sm font-semibold text-on-accent transition hover:scale-[1.02] disabled:opacity-35 disabled:hover:scale-100"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <UploadCloud className="h-4 w-4" />}
              {busy ? "Uploading…" : "Upload film"}
            </button>
          </Glass>
        </div>
      )}
    </div>
  );
}
