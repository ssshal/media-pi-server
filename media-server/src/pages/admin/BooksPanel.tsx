import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, CheckCircle2, ExternalLink, FolderOpen, Loader2, Trash2, UploadCloud, XCircle } from "lucide-react";
import Glass from "../../components/Glass";
import BulkBar from "../../components/BulkBar";
import UploadBar from "../../components/UploadBar";
import { api, bookFileUrl } from "../../lib/api";
import { bulkMessage } from "../../lib/bulk";
import { filesFromDrop, filesFromPicker, isPdfFile } from "../../lib/drop";
import { useUploadQueue } from "../../lib/use-upload-queue";
import { uploadFile } from "../../lib/upload";
import type { Book } from "../../lib/types";
import { formatBytes } from "../../lib/format";

/** The two fields a book has. */
type Meta = { title: string; author: string };

/** "Author - Title.pdf" or just "Title.pdf", same convention as the music side. */
function guessFromFilename(name: string): Meta {
  const base = name.replace(/\.[^.]+$/, "").replace(/_+/g, " ").replace(/\s{2,}/g, " ").trim();
  const match = /^(.*?)\s+[-–—]\s+(.*)$/.exec(base);
  if (match && match[1].trim() && match[2].trim()) {
    return { author: match[1].trim(), title: match[2].trim() };
  }
  return { title: base, author: "" };
}

/**
 * The book admin: add PDFs, correct their titles and authors, remove them.
 *
 * There is no cover to upload and no page count to compute — the browser's own
 * PDF viewer does the work when a reader opens the file, so adding a book is one
 * file plus two text fields. The "Open" link is here for the same reason: it is
 * the only way to check that a PDF actually renders before letting readers see
 * it, and it is exactly what a viewer will get.
 *
 * Round 5 gave this panel the same transfer as everything else, so an upload shows
 * a real progress bar — which matters more here than the file size suggests,
 * because a scanned book can be a couple of hundred megabytes.
 *
 * Round 6 gave it a selection and a bulk delete: a shelf of books is more often
 * removed wholesale than one at a time, and each of those deletes takes a PDF with
 * it, so the confirmation says the count out loud.
 */
export default function BooksPanel() {
  const [books, setBooks] = useState<Book[] | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [skipped, setSkipped] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const [filter, setFilter] = useState("");
  const [removing, setRemoving] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const data = await api.admin.books.list();
      setBooks(data.books);
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
      setBooks([]);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const queue = useUploadQueue<Meta>((file, meta, onProgress, onStage) =>
    uploadFile<Book>(file, "book", meta, onProgress, onStage)
  );

  const stage = (files: File[]) => {
    if (files.length === 0) return;
    const pdfs = files.filter(isPdfFile);
    setSkipped(files.length - pdfs.length);
    setNote(null);
    if (pdfs.length === 0) return;
    queue.add(pdfs, (file) => guessFromFilename(file.name));
  };

  const save = async (book: Book, patch: { title?: string; author?: string }) => {
    try {
      const updated = await api.admin.books.update(book.id, patch);
      setBooks((prev) => (prev ?? []).map((b) => (b.id === updated.id ? updated : b)));
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
      await load();
    }
  };

  const remove = async (book: Book) => {
    if (!window.confirm(`Delete “${book.title}”? The PDF is removed from the server too.`)) return;
    setRemoving(true);
    setNote(null);
    try {
      await api.admin.books.remove(book.id);
      setBooks((prev) => (prev ?? []).filter((b) => b.id !== book.id));
      setNote({ ok: true, text: "Book deleted." });
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
    } finally {
      setRemoving(false);
    }
  };

  const run = async () => {
    await queue.start();
    await load();
  };

  const toggle = (id: number) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  /** Delete every selected book, PDFs included — the same hard delete as one row. */
  const removeSelected = async () => {
    if (selected.length === 0) return;
    if (!window.confirm(
      `Delete ${selected.length} book${selected.length === 1 ? "" : "s"}? The PDFs are removed from the server too.`
    )) return;

    setBulkBusy(true);
    setNote(null);
    try {
      const result = await api.admin.books.bulkRemove(selected);
      const summary = bulkMessage(result, "deleted");
      setNote({ ok: summary.ok, text: summary.text });
      setSelected([]);
      await load();
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
    } finally {
      setBulkBusy(false);
    }
  };

  // A selection only means anything against what is on screen, so narrowing the
  // list drops it rather than leaving ids a bulk delete would hit blind.
  useEffect(() => { setSelected([]); }, [filter]);

  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return books ?? [];
    return (books ?? []).filter(
      (b) => b.title.toLowerCase().includes(needle) || b.author.toLowerCase().includes(needle)
    );
  }, [books, filter]);

  const field =
    "w-full rounded-[12px] border border-stroke bg-fill px-3 py-2 text-[13px] text-ink placeholder:text-ink-faint focus:border-accent/60 focus:outline-none focus:ring-1 focus:ring-accent/40 disabled:opacity-50";

  return (
    <div className="space-y-4">
      <Glass className="p-6">
        <h2 className="font-display text-xl">Add books</h2>
        <p className="mt-1 max-w-[70ch] text-[13px] leading-relaxed text-ink-dim">
          Drop PDFs here — or a folder of them. Names are guessed from the filename,
          “Author - Title.pdf”, and you can correct them before uploading. Each file shows its
          own progress bar while it transfers. Readers open them in the browser’s own PDF
          viewer, so there is nothing to convert and no cover image to supply.
        </p>

        <div
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            if (queue.running) return;
            void filesFromDrop(e.dataTransfer).then(stage);
          }}
          onClick={() => !queue.running && input.current?.click()}
          className={`mt-5 cursor-pointer rounded-[20px] border border-dashed px-6 py-9 text-center transition ${
            dragOver ? "border-accent/70 bg-accent/10" : "border-stroke hover:border-stroke-hi"
          } ${queue.running ? "opacity-60" : ""}`}
        >
          <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-fill-strong">
            {queue.running ? <Loader2 className="h-5 w-5 animate-spin text-accent" /> : <UploadCloud className="h-5 w-5 text-accent" />}
          </span>
          <p className="mt-3 text-[13px] text-ink">
            {queue.running ? "Uploading — see each file below" : "Drop PDF files or a folder here, or click to choose"}
          </p>
          <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint">
            PDF only
          </p>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={queue.running}
            onClick={() => input.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-full bg-fill-strong px-3.5 py-2 text-[12px] text-ink-dim transition hover:text-ink disabled:opacity-40"
          >
            <UploadCloud className="h-3.5 w-3.5" />
            Choose files
          </button>
          <button
            type="button"
            disabled={queue.running}
            onClick={() => folderInput.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-full bg-fill-strong px-3.5 py-2 text-[12px] text-ink-dim transition hover:text-ink disabled:opacity-40"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            Choose a folder
          </button>
          {skipped > 0 && (
            <span className="font-mono text-[10px] text-ink-faint">
              {skipped} file{skipped === 1 ? "" : "s"} skipped — not a PDF
            </span>
          )}
        </div>

        <input
          ref={input}
          type="file"
          accept="application/pdf,.pdf"
          multiple
          className="hidden"
          onChange={(e) => {
            stage(filesFromPicker(e.target));
            e.target.value = "";
          }}
        />
        <input
          ref={folderInput}
          type="file"
          multiple
          className="hidden"
          {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
          onChange={(e) => {
            stage(filesFromPicker(e.target));
            e.target.value = "";
          }}
        />

        {queue.items.length > 0 && (
          <div className="mt-5 rounded-[18px] border border-stroke p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint">
                Ready to upload · {queue.pendingCount}
                {queue.summary && ` · ${queue.summary.added} added`}
                {queue.summary?.failed ? ` · ${queue.summary.failed} failed` : ""}
              </p>
              <div className="flex items-center gap-3">
                {queue.summary && (queue.summary.added > 0 || queue.summary.failed > 0) && (
                  <button
                    type="button"
                    onClick={queue.clearFinished}
                    className="text-[12px] text-ink-faint transition hover:text-ink"
                  >
                    Clear finished
                  </button>
                )}
                <button
                  type="button"
                  onClick={queue.clear}
                  disabled={queue.running}
                  className="text-[12px] text-ink-faint transition hover:text-danger disabled:opacity-40"
                >
                  Clear all
                </button>
              </div>
            </div>

            <ul className="space-y-3">
              {queue.items.map((item) => {
                const state = queue.stateOf(item.key);
                const locked = state.phase === "uploading";
                return (
                  <li key={item.key} className="rounded-[14px] bg-fill-soft px-3 py-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        value={item.meta.author}
                        disabled={locked}
                        onChange={(e) => queue.patchMeta(item.key, { author: e.target.value })}
                        placeholder="Author"
                        aria-label={`Author of ${item.file.name}`}
                        className={`${field} sm:w-[30%]`}
                      />
                      <input
                        value={item.meta.title}
                        disabled={locked}
                        onChange={(e) => queue.patchMeta(item.key, { title: e.target.value })}
                        placeholder="Title"
                        aria-label={`Title of ${item.file.name}`}
                        className={`${field} sm:flex-1`}
                      />

                      {state.phase === "done" && (
                        <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px] text-success">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Added
                        </span>
                      )}
                      {state.phase === "failed" && (
                        <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px] text-danger">
                          <XCircle className="h-3.5 w-3.5" /> Failed
                        </span>
                      )}
                      {state.phase === "queued" && queue.running && (
                        <span className="shrink-0 font-mono text-[10px] text-ink-faint">Waiting…</span>
                      )}

                      <span className="hidden max-w-[24%] truncate font-mono text-[10px] text-ink-faint lg:block">
                        {item.file.name} · {formatBytes(item.file.size)}
                      </span>
                      <button
                        type="button"
                        aria-label={`Remove ${item.file.name}`}
                        disabled={locked}
                        onClick={() => queue.remove(item.key)}
                        className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-faint transition hover:text-danger disabled:opacity-30"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {locked && state.progress && (
                      <div className="mt-2">
                        <UploadBar rows={1} progress={state.progress} stage={state.stage} />
                      </div>
                    )}
                    {state.phase === "failed" && state.error && (
                      <p className="mt-1.5 text-[11px] text-danger">{state.error}</p>
                    )}
                  </li>
                );
              })}
            </ul>

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={queue.running || queue.pendingCount === 0}
                onClick={() => void run()}
                className="accent-glow inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-accent to-accent-2 px-5 py-2.5 text-[13px] font-semibold text-on-accent disabled:opacity-40"
              >
                {queue.running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UploadCloud className="h-3.5 w-3.5" />}
                Add {queue.pendingCount} {queue.pendingCount === 1 ? "book" : "books"}
              </button>
              {queue.running && (
                <button
                  type="button"
                  onClick={queue.stop}
                  className="text-[12px] text-ink-faint transition hover:text-danger"
                >
                  Stop after this file
                </button>
              )}
            </div>
          </div>
        )}

        {queue.summary && queue.summary.failed > 0 && (
          <p className="mt-4 text-[11px] text-danger">{queue.summary.failures.join(" · ")}</p>
        )}
        {note && <p className={`mt-4 text-[11px] ${note.ok ? "text-accent" : "text-danger"}`}>{note.text}</p>}
      </Glass>

      <Glass className="p-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-display text-lg">Book list</h2>
            <p className="mt-0.5 font-mono text-[11px] text-ink-faint">
              {books === null ? "Loading…" : `${books.length} ${books.length === 1 ? "book" : "books"}`}
            </p>
          </div>
          <label className="flex items-center gap-2 text-[12px] text-ink-faint">
            <input
              type="checkbox"
              aria-label={selected.length === shown.length && shown.length > 0 ? "Deselect all books" : "Select all books shown"}
              checked={shown.length > 0 && selected.length === shown.length}
              onChange={() =>
                setSelected(selected.length === shown.length ? [] : shown.map((b) => b.id))
              }
              className="h-3.5 w-3.5 accent-accent"
            />
            Select all
          </label>
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter by title or author…"
            aria-label="Filter the book list"
            className={`${field} sm:max-w-xs`}
          />
        </div>

        {books !== null && books.length === 0 ? (
          <p className="mt-4 text-[13px] text-ink-dim">
            No books yet. PDFs you add appear here, and on the public books page.
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-stroke/60">
            {shown.map((book) => (
              <li key={book.id} className="flex flex-wrap items-center gap-2 py-3">
                <input
                  type="checkbox"
                  aria-label={`Select ${book.title}`}
                  checked={selected.includes(book.id)}
                  onChange={() => toggle(book.id)}
                  className="h-3.5 w-3.5 shrink-0 accent-accent"
                />
                <input
                  defaultValue={book.author}
                  placeholder="Author"
                  aria-label={`Author of ${book.title}`}
                  onBlur={(e) => e.target.value !== book.author && void save(book, { author: e.target.value })}
                  className={`${field} sm:w-[30%]`}
                />
                <input
                  defaultValue={book.title}
                  placeholder="Title"
                  aria-label={`Title of ${book.title}`}
                  onBlur={(e) => e.target.value !== book.title && void save(book, { title: e.target.value })}
                  className={`${field} sm:flex-1`}
                />

                <span className="shrink-0 font-mono text-[10px] text-ink-faint">
                  {formatBytes(book.file_bytes)}
                </span>

                <a
                  href={bookFileUrl(book.id)}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`Open ${book.title}`}
                  title="Open the PDF"
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-faint transition hover:text-accent"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>

                <button
                  type="button"
                  aria-label={`Delete ${book.title}`}
                  disabled={removing}
                  onClick={() => void remove(book)}
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-faint transition hover:text-danger disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}

        <BulkBar count={selected.length} onClear={() => setSelected([])} busy={bulkBusy}>
          <button
            type="button"
            disabled={bulkBusy}
            onClick={() => void removeSelected()}
            className="inline-flex items-center gap-1.5 rounded-full bg-danger/15 px-3.5 py-1.5 text-[12px] text-danger transition hover:bg-danger/25 disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Delete {selected.length} book{selected.length === 1 ? "" : "s"}
          </button>
          {bulkBusy && <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />}
        </BulkBar>

        {books !== null && books.length > 0 && shown.length === 0 && (
          <p className="mt-4 text-[13px] text-ink-dim">Nothing matches “{filter}”.</p>
        )}
      </Glass>

      <Glass className="p-6">
        <div className="flex items-start gap-3">
          <BookOpen className="mt-0.5 h-4 w-4 shrink-0 text-ink-faint" />
          <p className="text-[12px] leading-relaxed text-ink-faint">
            Fields save when you click away from them. The server checks the file’s own header, not
            its name, so a document that is not really a PDF is refused. Deleting a book removes
            the file as well. A block of books uploads one at a time, with a progress bar on each.
          </p>
        </div>
      </Glass>
    </div>
  );
}
