import { Link } from "@tanstack/react-router";
import { Download } from "lucide-react";
import type { Book } from "../lib/types";
import { formatBytes } from "../lib/format";
import { bookDownloadUrl } from "../lib/api";
import { useSite } from "../lib/site";

/**
 * The book list, in the same text-only spirit as the music list: title, author,
 * size, and a link that opens the reader. No cover, no spine, no thumbnail to
 * generate — which is also why adding a book costs the Pi nothing at all.
 *
 * The button on the right is the same document as a download. It is a plain
 * link, so the browser's own downloader names the file and reports progress —
 * and it means a book can be kept without first opening a reader for it.
 */
export default function BookList({ books, startIndex = 0 }: { books: Book[]; startIndex?: number }) {
  const { config } = useSite();

  return (
    <ol className="divide-y divide-stroke/60">
      {books.map((book, index) => (
        <li key={book.id} className="flex items-center gap-3">
          <Link
            to="/books/$id"
            params={{ id: String(book.id) }}
            className="flex min-w-0 flex-1 items-baseline gap-4 py-3.5 transition-colors hover:text-accent"
          >
            <span className="w-7 shrink-0 text-right font-mono text-[11px] text-ink-faint">
              {startIndex + index + 1}
            </span>

            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] text-ink">{book.title}</span>
              {book.author && (
                <span className="mt-0.5 block truncate text-[13px] text-ink-dim">{book.author}</span>
              )}
            </span>

            <span className="shrink-0 font-mono text-[11px] text-ink-faint">{formatBytes(book.file_bytes)}</span>
          </Link>

          {config.allowDownloads && (
            <a
              href={bookDownloadUrl(book.id)}
              download
              aria-label={`Download ${book.title}`}
              title={`Download ${book.title}`}
              className="glass grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-faint transition hover:text-accent"
            >
              <Download className="h-3.5 w-3.5" />
            </a>
          )}
        </li>
      ))}
    </ol>
  );
}
