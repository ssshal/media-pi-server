import { useEffect, useState } from "react";
import { BookOpen, Search as SearchIcon } from "lucide-react";
import BookList from "../components/BookList";
import EmptyState from "../components/EmptyState";
import ErrorState from "../components/ErrorState";
import { api } from "../lib/api";
import type { AuthorName, Book } from "../lib/types";

const PAGE_SIZE = 50;

const SORTS = [
  { key: "recent", label: "Recently added" },
  { key: "title", label: "Title A–Z" },
  { key: "author", label: "Author A–Z" },
  { key: "size", label: "Largest" }
];

/**
 * The book library.
 *
 * The same shape as the music page — one search box over both text columns, an
 * author filter, and an explicit "load more" — because it is the same problem:
 * a list of things that have a name and a person attached, and nothing to look
 * at until you open one.
 */
export default function Books() {
  const [books, setBooks] = useState<Book[] | null>(null);
  const [authors, setAuthors] = useState<AuthorName[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [author, setAuthor] = useState("");
  const [sort, setSort] = useState("recent");

  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(query.trim()), 250);
    return () => window.clearTimeout(id);
  }, [query]);

  useEffect(() => {
    let alive = true;
    api.bookAuthors().then((list) => alive && setAuthors(list)).catch(() => {});
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setBooks(null);
    setError(null);
    api.books({ q: debounced, author, sort, limit: PAGE_SIZE, page: 1 })
      .then((data) => {
        if (!alive) return;
        setBooks(data.books);
        setTotal(data.total);
        setPage(1);
      })
      .catch((err) => alive && setError(err.message))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [debounced, author, sort]);

  const loadMore = async () => {
    setLoading(true);
    try {
      const data = await api.books({ q: debounced, author, sort, limit: PAGE_SIZE, page: page + 1 });
      setBooks((prev) => [...(prev ?? []), ...data.books]);
      setPage((p) => p + 1);
      setTotal(data.total);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  if (error && !books) return <ErrorState message={error} />;

  const filtered = Boolean(debounced || author);
  const remaining = Math.max(total - (books?.length ?? 0), 0);

  const field =
    "w-full rounded-full border border-stroke bg-fill px-4 py-2.5 text-[13px] text-ink placeholder:text-ink-faint focus:border-accent/60 focus:outline-none focus:ring-1 focus:ring-accent/40";

  return (
    <div className="px-4 pt-10 sm:px-6 lg:px-10">
      <div>
        <h1 className="font-display text-3xl sm:text-4xl">Books</h1>
        <p className="mt-1 font-mono text-[11px] text-ink-faint">
          {books === null
            ? "Loading…"
            : filtered
              ? `${total} ${total === 1 ? "book" : "books"} matched`
              : `${total} ${total === 1 ? "book" : "books"}`}
        </p>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <div className="relative min-w-[240px] flex-1">
          <SearchIcon className="pointer-events-none absolute left-4 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by title or author…"
            aria-label="Search by title or author"
            className={`${field} pl-10`}
          />
        </div>

        <select
          value={author}
          onChange={(e) => setAuthor(e.target.value)}
          aria-label="Filter by author"
          className={`${field} w-auto min-w-[180px]`}
        >
          <option value="">Every author</option>
          {authors.map((a) => (
            <option key={a.name} value={a.name}>
              {a.name} ({a.count})
            </option>
          ))}
        </select>

        <select
          value={sort}
          onChange={(e) => setSort(e.target.value)}
          aria-label="Sort books"
          className={`${field} w-auto min-w-[160px]`}
        >
          {SORTS.map((s) => (
            <option key={s.key} value={s.key}>{s.label}</option>
          ))}
        </select>

        {(query || author) && (
          <button
            type="button"
            onClick={() => { setQuery(""); setAuthor(""); }}
            className="glass rounded-full px-4 py-2.5 text-[12px] text-ink-dim transition hover:text-accent"
          >
            Clear
          </button>
        )}
      </div>

      <div className="mt-8">
        {books === null ? (
          <div className="space-y-2">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="skeleton h-[52px] rounded-[14px]" />
            ))}
          </div>
        ) : books.length === 0 ? (
          <EmptyState
            icon={<BookOpen className="h-6 w-6" />}
            title={filtered ? "Nothing matched" : "No books yet"}
            body={
              filtered
                ? "No title or author matches that search. Try a different word, or clear the filter."
                : "The shelf is empty. Upload PDFs from the admin panel and they will appear here."
            }
          />
        ) : (
          <>
            <BookList books={books} />

            <div className="flex flex-col items-center gap-3 pt-8">
              {remaining > 0 ? (
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void loadMore()}
                  className="glass inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-[13px] text-ink-dim transition hover:text-accent disabled:opacity-40"
                >
                  {loading ? "Loading…" : "Load more books"}
                  <span className="font-mono text-[10px] text-ink-faint">{remaining} left</span>
                </button>
              ) : (
                <p className="font-mono text-[11px] text-ink-faint">
                  That is the whole shelf — {total} {total === 1 ? "book" : "books"}.
                </p>
              )}
              {error && <p className="text-[11px] text-danger">{error}</p>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
