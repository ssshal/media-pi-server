import { useEffect, useState } from "react";
import { Link, useParams } from "@tanstack/react-router";
import { ArrowLeft, Download, ExternalLink, Loader2 } from "lucide-react";
import ErrorState from "../components/ErrorState";
import { api, bookDownloadUrl, bookFileUrl } from "../lib/api";
import { useSite } from "../lib/site";
import type { Book } from "../lib/types";
import { formatBytes } from "../lib/format";

/**
 * The book reader.
 *
 * The document is rendered by the browser's own PDF viewer, in an iframe fed by
 * `/api/books/:id/file`. That is a deliberate choice rather than a shortcut:
 * bundling pdf.js would add a megabyte of JavaScript, a worker and a canvas
 * renderer to re-implement — badly, on a Raspberry Pi — what every browser
 * already ships. Page layout, zoom, text search, text selection, printing and
 * the outline all come free, and they keep improving without this project
 * touching them.
 *
 * The route sits outside the site chrome, like the film player: a reader wants
 * the window. The bar above the document is the only chrome, and it is small
 * enough to leave the page mostly to the book.
 */
export default function BookReader() {
  const { id } = useParams({ from: "/books/$id" });
  const { config } = useSite();
  const [book, setBook] = useState<Book | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setBook(null);
    setError(null);
    api.book(Number(id))
      .then((b) => alive && setBook(b))
      .catch((err) => alive && setError(err.message));
    return () => { alive = false; };
  }, [id]);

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
          <p className="truncate font-mono text-[10px] text-ink-faint">
            {book.author ? `${book.author} · ` : ""}{formatBytes(book.file_bytes)}
          </p>
        </div>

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
      {/*
        `#view=FitH` asks the viewer to fit the page width, which is what reads
        best on a phone or a laptop. Browsers that do not understand the hint
        simply ignore it.
      */}
      <iframe
        id="book-frame"
        src={`${bookFileUrl(book.id)}#view=FitH`}
        title={book.title}
        className="min-h-0 flex-1 border-0 bg-void-2"
      />
    </div>
  );
}
