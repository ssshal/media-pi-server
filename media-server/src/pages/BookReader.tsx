import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { Link, useParams } from "@tanstack/react-router";
import { ArrowLeft, BookOpen, Download, ExternalLink, FileText, Loader2 } from "lucide-react";
import ErrorState from "../components/ErrorState";
import { api, bookDownloadUrl, bookFileUrl } from "../lib/api";
import { useSite } from "../lib/site";
import type { Book } from "../lib/types";
import { formatBytes } from "../lib/format";

/*
 * The flip book is a lazy chunk, and that is the whole reason the round that
 * introduced it could be argued for.
 *
 * This project deliberately refused to bundle pdf.js once (task 68, and the
 * decision recorded on 2026-09-27): a megabyte of JavaScript and a worker to
 * re-implement what every browser already ships. That reasoning is still right
 * for *reading a document*. It is not an argument against a flip animation
 * existing — it is an argument against everybody paying for it. Dynamic import
 * means the cost is paid once, by a reader who actually opened a book in flip
 * mode, and is then cached. A visitor who never opens a book downloads none of
 * it, and the plain viewer below still works with JavaScript for pdf.js absent
 * entirely.
 */
const FlipBook = lazy(() => import("../components/FlipBook"));

/** Where a reader's chosen mode is remembered. A viewer preference, not a setting. */
const MODE_KEY = "ac_book_mode";

type Mode = "flip" | "plain";

function storedMode(): Mode {
  try {
    return localStorage.getItem(MODE_KEY) === "plain" ? "plain" : "flip";
  } catch {
    // A browser with storage disabled gets the default rather than an error.
    return "flip";
  }
}

/**
 * The book reader.
 *
 * Two ways to read the same file, and both are honest about what they are.
 *
 * **Flip** is the default and the reason for this round: the PDF is rendered in
 * the browser by pdf.js and turned by StPageFlip, so a book opens and reads like
 * a book. The work happens on the reading device, never on the Pi — the server's
 * only job is still to hand over bytes.
 *
 * **Plain** is the browser's own PDF viewer in an iframe, exactly as before. It
 * is kept rather than replaced because it is genuinely better at things a flip
 * animation cannot do: text search, text selection, printing, and the document's
 * own outline. It is also the fallback when pdf.js cannot start.
 *
 * The route sits outside the site chrome, like the film player: a reader wants
 * the window.
 */
export default function BookReader() {
  const { id } = useParams({ from: "/books/$id" });
  const { config } = useSite();
  const [book, setBook] = useState<Book | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>(storedMode);
  /** Pages rendered by the flip book so far, and the document's total. */
  const [progress, setProgress] = useState<{ rendered: number; total: number } | null>(null);
  /** A flip-book failure, which is recoverable — the plain viewer still works. */
  const [flipError, setFlipError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setBook(null);
    setError(null);
    setProgress(null);
    setFlipError(null);
    api.book(Number(id))
      .then((b) => alive && setBook(b))
      .catch((err) => alive && setError(err.message));
    return () => { alive = false; };
  }, [id]);

  const choose = useCallback((next: Mode) => {
    setMode(next);
    // Switching back to flip clears a previous failure: the mode is per-viewer,
    // and a browser that failed once is not permanently broken.
    if (next === "flip") setFlipError(null);
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {
      // Remembering the choice is a convenience, not a requirement.
    }
  }, []);

  const onProgress = useCallback((rendered: number, total: number) => {
    setProgress({ rendered, total });
  }, []);

  const onFlipError = useCallback((message: string) => {
    setFlipError(message);
  }, []);

  if (error) {
    return (
      <div className="grid h-screen place-items-center px-6">
        <ErrorState message={error} />
      </div>
    );
  }

  if (!book) {
    return (
      <div className="grid h-screen place-items-center">
        <div className="text-center">
          <Loader2 className="mx-auto h-7 w-7 animate-spin text-accent" />
          <p className="mt-3 font-mono text-[11px] text-ink-faint">Opening the book…</p>
        </div>
      </div>
    );
  }

  /*
   * What the second line of the bar says.
   *
   * While the flip book is filling in, it reports real rendered-page counts
   * rather than a spinner, because rendering a 300-page scan is genuinely slow
   * and a reader deserves to know it is progressing rather than stuck.
   */
  const subtitle = (() => {
    const who = book.author ? `${book.author} · ` : "";
    if (mode === "flip" && progress && progress.rendered < progress.total) {
      return `${who}rendering page ${progress.rendered} of ${progress.total}`;
    }
    if (mode === "flip" && progress && progress.total > 0) {
      return `${who}${progress.total} ${progress.total === 1 ? "page" : "pages"} · ${formatBytes(book.file_bytes)}`;
    }
    return `${who}${formatBytes(book.file_bytes)}`;
  })();

  return (
    <div className="flex h-screen flex-col bg-void">
      {/* ------------------------------------------------------------- bar */}
      <header className="flex shrink-0 items-center gap-3 border-b border-stroke px-3 py-2.5 sm:gap-4 sm:px-5">
        <Link
          to="/books"
          aria-label="Back to the shelf"
          className="glass grid h-9 w-9 shrink-0 place-items-center rounded-full text-ink-dim transition hover:text-accent"
        >
          <ArrowLeft className="h-4 w-4" />
        </Link>

        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[14px] leading-tight text-ink">{book.title}</h1>
          <p className="truncate font-mono text-[10px] text-ink-faint">{subtitle}</p>
        </div>

        {/*
          The mode switch.

          Only offered in flip mode when pdf.js could not start: there is nothing
          to switch away from if the book never rendered. Otherwise it is the one
          control that changes what this page *is*, so it sits with the title
          rather than among the icon buttons.
        */}
        {!(mode === "flip" && flipError) && (
          <div
            role="group"
            aria-label="Reading mode"
            className="glass flex shrink-0 items-center gap-0.5 rounded-full p-0.5"
          >
            <button
              type="button"
              onClick={() => choose("flip")}
              aria-pressed={mode === "flip"}
              title="Flip book — turn the pages"
              className={`flex h-8 items-center gap-1.5 rounded-full px-3 text-[11px] transition ${
                mode === "flip" ? "bg-fill-max text-accent" : "text-ink-dim hover:text-ink"
              }`}
            >
              <BookOpen className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Flip</span>
            </button>
            <button
              type="button"
              onClick={() => choose("plain")}
              aria-pressed={mode === "plain"}
              title="Plain viewer — search, select and print"
              className={`flex h-8 items-center gap-1.5 rounded-full px-3 text-[11px] transition ${
                mode === "plain" ? "bg-fill-max text-accent" : "text-ink-dim hover:text-ink"
              }`}
            >
              <FileText className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Plain</span>
            </button>
          </div>
        )}

        {/*
          Two controls an embedded viewer cannot reliably offer.

          Download saves the PDF itself — a phone's in-frame viewer often has no
          save button at all — and the external link opens the document on its
          own, which is how a reader prints it or hands it to another app.
        */}
        {config.allowDownloads && (
          <a
            href={bookDownloadUrl(book.id)}
            download
            title={`Download ${book.title}`}
            aria-label={`Download ${book.title}`}
            className="glass grid h-9 w-9 shrink-0 place-items-center rounded-full text-ink-dim transition hover:text-accent"
          >
            <Download className="h-4 w-4" />
          </a>
        )}

        <a
          href={bookFileUrl(book.id)}
          target="_blank"
          rel="noreferrer"
          title="Open in a new tab"
          className="glass grid h-9 w-9 shrink-0 place-items-center rounded-full text-ink-dim transition hover:text-accent"
        >
          <ExternalLink className="h-4 w-4" />
        </a>
      </header>

      {/* -------------------------------------------------------- the book */}
      {mode === "flip" && !flipError ? (
        <div className="min-h-0 flex-1 p-2 sm:p-4">
          <div className="h-full w-full">
            <Suspense
              fallback={
                <div className="grid h-full place-items-center">
                  <div className="text-center">
                    <Loader2 className="mx-auto h-7 w-7 animate-spin text-accent" />
                    <p className="mt-3 font-mono text-[11px] text-ink-faint">
                      Loading the flip book…
                    </p>
                  </div>
                </div>
              }
            >
              <FlipBook
                bookId={book.id}
                title={book.title}
                onProgress={onProgress}
                onError={onFlipError}
              />
            </Suspense>
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1">
          {/*
            A flip-book failure is shown *above* the plain viewer rather than
            replacing it. Reaching for pdf.js does not mean giving up the
            browser's own renderer when pdf.js is the thing that broke.
          */}
          {flipError && (
            <div className="flex items-start gap-2 border-b border-stroke bg-fill-soft px-3 py-2 sm:px-5">
              <p className="min-w-0 flex-1 text-[11px] leading-relaxed text-ink-dim">
                <span className="text-danger">The flip book could not start.</span>{" "}
                {/*
                  The browser's own words are kept — "Invalid PDF structure" and
                  "Failed to fetch" mean different things and a reader who sees
                  one should not be told the other. Only the punctuation is
                  normalised, so two sentences cannot run together.
                */}
                {flipError.trim().replace(/[.!?]*$/, ".")}{" "}
                The browser&apos;s own viewer is shown instead.
              </p>
              <button
                type="button"
                onClick={() => choose("flip")}
                className="shrink-0 rounded-full bg-fill-max px-3 py-1 text-[11px] text-accent transition hover:bg-fill-strong"
              >
                Try again
              </button>
            </div>
          )}

          {/*
            `#view=FitH` asks the viewer to fit the page width, which is what
            reads best on a phone or a laptop. Browsers that do not understand
            the hint simply ignore it.
          */}
          <iframe
            id="book-frame"
            src={`${bookFileUrl(book.id)}#view=FitH`}
            title={book.title}
            className="h-full w-full border-0 bg-void-2"
          />
        </div>
      )}
    </div>
  );
}
