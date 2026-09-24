import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Loader2, RotateCcw } from "lucide-react";
import MovieCard from "./MovieCard";
import { PosterSkeleton } from "./Skeletons";
import { api } from "../lib/api";
import type { Movie } from "../lib/types";

/** Same responsive column widths the Browse page uses, so the two grids match. */
const GRID_WIDTH = "w-[calc(50%-8px)] sm:w-[calc(33.333%-11px)] lg:w-[calc(20%-13px)] xl:w-[calc(16.666%-14px)]";

/**
 * The library grid, loaded a page at a time as the viewer scrolls.
 *
 * The whole collection is never fetched in one request: a large library would
 * otherwise mean a multi-megabyte JSON payload and every poster requested at
 * once, on a box that is usually a Raspberry Pi. The sentinel below is watched
 * with a generous root margin, so the next page is normally already in flight by
 * the time it is actually needed.
 */
export default function MovieGrid({
  title,
  sort = "recent",
  pageSize = 24,
  emptyState
}: {
  title: string;
  sort?: "recent" | "title" | "year" | "rating" | "popular";
  pageSize?: number;
  emptyState?: ReactNode;
}) {
  const [movies, setMovies] = useState<Movie[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const sentinel = useRef<HTMLDivElement>(null);
  // Guards against a second page being requested while one is still in flight,
  // which is otherwise easy to trigger: the observer re-fires the moment it is
  // re-attached after a page arrives.
  const inFlight = useRef(false);

  const load = useCallback(
    async (nextPage: number) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setLoading(true);
      setError(null);
      try {
        const data = await api.movies({ sort, limit: pageSize, page: nextPage });
        setMovies((prev) => {
          // A retry can overlap a slow attempt, so dedupe by id rather than
          // trusting that each page arrives exactly once.
          const seen = new Set(prev.map((m) => m.id));
          return [...prev, ...data.movies.filter((m) => !seen.has(m.id))];
        });
        setTotal(data.total);
        setPage(nextPage);
        setDone(nextPage * data.limit >= data.total);
      } catch (err) {
        setError((err as Error).message);
      } finally {
        inFlight.current = false;
        setLoading(false);
      }
    },
    [sort, pageSize]
  );

  // First page, and a full reset if the sort ever changes.
  useEffect(() => {
    setMovies([]);
    setTotal(0);
    setPage(0);
    setDone(false);
    setError(null);
    void load(1);
  }, [load]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || done || error || !("IntersectionObserver" in window)) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void load(page + 1);
      },
      { rootMargin: "800px 0px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [done, error, page, load]);

  const exhausted = done && movies.length > 0;

  return (
    <section className="px-4 sm:px-6 lg:px-10">
      <div className="mb-5 flex items-end justify-between gap-4">
        <div>
          <h2 className="font-display text-xl text-ink sm:text-2xl">{title}</h2>
          <p className="mt-0.5 font-mono text-[11px] text-ink-faint">
            {error
              ? "Could not load the library"
              : total === 0 && loading
                ? "Loading…"
                : `${movies.length} of ${total} ${total === 1 ? "film" : "films"}`}
          </p>
        </div>
      </div>

      {!loading && !error && movies.length === 0 ? (
        emptyState ?? null
      ) : (
        <div className="flex flex-wrap gap-4">
          {movies.map((m) => (
            <MovieCard key={m.id} movie={m} width={GRID_WIDTH} />
          ))}
          {loading &&
            Array.from({ length: page === 0 ? pageSize : 8 }).map((_, i) => (
              <PosterSkeleton key={`skeleton-${i}`} width={GRID_WIDTH} />
            ))}
        </div>
      )}

      {/* Scroll sentinel. It stays mounted even once the library is exhausted,
          or the effect above would have nothing to observe. */}
      <div ref={sentinel} aria-hidden className="h-px w-full" />

      <div className="flex min-h-[64px] items-center justify-center pt-6">
        {error ? (
          <button
            type="button"
            onClick={() => void load(page + 1)}
            className="glass inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-[13px] text-ink-dim transition hover:text-accent"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Try again
          </button>
        ) : loading ? (
          <span className="inline-flex items-center gap-2 font-mono text-[11px] text-ink-faint">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
            Loading more films…
          </span>
        ) : exhausted ? (
          <span className="font-mono text-[11px] text-ink-faint">
            That is the whole collection — {total} {total === 1 ? "film" : "films"}.
          </span>
        ) : (
          /* The next page normally arrives on its own as the sentinel below the
             grid comes into range. This is the explicit control: the keyboard
             path to it, and what is left if the observer never fires. */
          <button
            type="button"
            onClick={() => void load(page + 1)}
            className="glass inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-[13px] text-ink-dim transition hover:text-accent"
          >
            Load more films
            <span className="font-mono text-[10px] text-ink-faint">
              {Math.max(total - movies.length, 0)} left
            </span>
          </button>
        )}
      </div>
    </section>
  );
}
