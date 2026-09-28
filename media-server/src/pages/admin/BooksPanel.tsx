import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, ExternalLink, Loader2, Trash2, UploadCloud } from "lucide-react";
import Glass from "../../components/Glass";
import { api, bookFileUrl } from "../../lib/api";
import type { Book } from "../../lib/types";
import { formatBytes } from "../../lib/format";

type Staged = { file: File; title: string; author: string };

/** "Author - Title.pdf" or just "Title.pdf", same convention as the music side. */
function guessFromFilename(name: string): { title: string; author: string } {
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
 */
export default function BooksPanel() {
  const [books, setBooks] = useState<Book[] | null>(null);
  const [staged, setStaged] = useState<Staged[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [filter, setFilter] = useState("");
  const input = useRef<HTMLInputElement>(null);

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

  const stage = (files: File[]) => {
    const pdfs = files.filter((f) => /\.pdf$/i.test(f.name));
    const rejected = files.length - pdfs.length;
    if (rejected > 0) {
      setNote({ ok: false, text: `${rejected} file${rejected === 1 ? " was" : "s were"} skipped — only PDFs can be added.` });
    } else {
      setNote(null);
    }
    if (pdfs.length === 0) return;
    setStaged((prev) => [...prev, ...pdfs.map((file) => ({ file, ...guessFromFilename(file.name) }))]);
  };

  const patchStaged = (index: number, patch: Partial<Staged>) => {
    setStaged((prev) => prev.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  };

  const uploadAll = async () => {
    if (staged.length === 0) return;
    setBusy(true);
    setNote(null);

    let added = 0;
    const failures: string[] = [];
    for (const [index, item] of staged.entries()) {
      setProgress(`Uploading ${index + 1} of ${staged.length}…`);
      try {
        await api.admin.books.upload(item.file, { title: item.title, author: item.author });
        added += 1;
      } catch (err) {
        failures.push(`${item.file.name}: ${(err as Error).message}`);
      }
    }

    setProgress(null);
    setBusy(false);
    setStaged([]);
    setNote(
      failures.length > 0
        ? { ok: false, text: failures.join(" · ") }
        : { ok: true, text: added === 1 ? "Book added." : `${added} books added.` }
    );
    await load();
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
    setBusy(true);
    setNote(null);
    try {
      await api.admin.books.remove(book.id);
      setBooks((prev) => (prev ?? []).filter((b) => b.id !== book.id));
      setNote({ ok: true, text: "Book deleted." });
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return books ?? [];
    return (books ?? []).filter(
      (b) => b.title.toLowerCase().includes(needle) || b.author.toLowerCase().includes(needle)
    );
  }, [books, filter]);

  const field =
    "w-full rounded-[12px] border border-stroke bg-fill px-3 py-2 text-[13px] text-ink placeholder:text-ink-faint focus:border-accent/60 focus:outline-none focus:ring-1 focus:ring-accent/40";

  return (
    <div className="space-y-4">
      <Glass className="p-6">
        <h2 className="font-display text-xl">Add books</h2>
        <p className="mt-1 max-w-[70ch] text-[13px] leading-relaxed text-ink-dim">
          Drop PDFs here. Names are guessed from the filename — “Author - Title.pdf” — and you can
          correct them before uploading. Readers open them in the browser’s own PDF viewer, so
          there is nothing to convert and no cover image to supply.
        </p>

        <div
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            stage(Array.from(e.dataTransfer.files));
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
            {progress ?? "Drop PDF files here, or click to choose"}
          </p>
          <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint">
            PDF only
          </p>
        </div>

        <input
          ref={input}
          type="file"
          accept="application/pdf,.pdf"
          multiple
          className="hidden"
          onChange={(e) => {
            stage(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />

        {staged.length > 0 && (
          <div className="mt-5 rounded-[18px] border border-stroke p-4">
            <div className="mb-3 flex items-center justify-between gap-3">
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint">
                Ready to upload · {staged.length}
              </p>
              <button
                type="button"
                onClick={() => setStaged([])}
                className="text-[12px] text-ink-faint transition hover:text-danger"
              >
                Clear all
              </button>
            </div>

            <ul className="space-y-2">
              {staged.map((item, index) => (
                <li key={`${item.file.name}-${index}`} className="flex flex-wrap items-center gap-2">
                  <input
                    value={item.author}
                    onChange={(e) => patchStaged(index, { author: e.target.value })}
                    placeholder="Author"
                    aria-label={`Author of ${item.file.name}`}
                    className={`${field} sm:w-[32%]`}
                  />
                  <input
                    value={item.title}
                    onChange={(e) => patchStaged(index, { title: e.target.value })}
                    placeholder="Title"
                    aria-label={`Title of ${item.file.name}`}
                    className={`${field} sm:flex-1`}
                  />
                  <span className="hidden max-w-[26%] truncate font-mono text-[10px] text-ink-faint lg:block">
                    {item.file.name}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${item.file.name}`}
                    onClick={() => setStaged((prev) => prev.filter((_, i) => i !== index))}
                    className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-faint transition hover:text-danger"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>

            <button
              type="button"
              disabled={busy}
              onClick={() => void uploadAll()}
              className="accent-glow mt-4 inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-accent to-accent-2 px-5 py-2.5 text-[13px] font-semibold text-on-accent disabled:opacity-40"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UploadCloud className="h-3.5 w-3.5" />}
              Add {staged.length} {staged.length === 1 ? "book" : "books"}
            </button>
          </div>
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
                  disabled={busy}
                  onClick={() => void remove(book)}
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-faint transition hover:text-danger disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}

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
            the file as well.
          </p>
        </div>
      </Glass>
    </div>
  );
}
