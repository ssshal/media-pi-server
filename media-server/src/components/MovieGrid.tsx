import { useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowRight, RotateCcw } from "lucide-react";
import MovieCard from "./MovieCard";
import { PosterSkeleton } from "./Skeletons";
import { api } from "../lib/api";
import type { Movie } from "../lib/types";

/** Same responsive column widths the Browse page uses, so the two grids match. */
const GRID_WIDTH = "w-[calc(50%-8px)] sm:w-[calc(33.333%-11px)] lg:w-[calc(20%-13px)] xl:w-[calc(16.666%-14px)]";

/**
 * The newest films, as a grid — one page of them, and a way to the rest.
 *
 * This used to page in the whole collection as the reader scrolled. It no
 * longer does: the home page asks for the twenty newest and then hands over to
 * `/browse`, which owns searching, filtering and the complete collection. That
 * keeps the front page to one small request and one screenful of posters,
 * instead of pulling a whole library — and a whole library's worth of images —
 * into a page most visitors scroll past.
 *
 * The sort is a fixed "recent" here; Browse is where sorting is a user choice.
 */
export default function MovieGrid({
  title,
  sort = "recent",
  pageSize = 20,
  emptyState,
  seeMoreTo,
  seeMoreLabel = "See more"
}: {
  title: string;
  sort?: "recent" | "title" | "year" | "rating" | "popular";
  pageSize?: number;
  emptyState?: ReactNode;
  seeMoreTo?: string;
  seeMoreLabel?: string;
}) {
  const [movies, setMovies] = useState<Movie[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    setMovies(null);
    setError(null);
    api.movies({ sort, limit: pageSize, page: 1 })
      .then((data) => {
        if (!alive) return;
        setMovies(data.movies);
        setTotal(data.total);
      })
      .catch((err) => alive && setError((err as Error).message));
    return () => { alive = false; };
  }, [sort, pageSize, reloadKey]);

  const remaining = Math.max(total - (movies?.length ?? 0), 0);

  return (
    <section className="px-4 sm:px-6 lg:px-10">
      <div className="mb-5 flex items-end justify-between gap-4">
        <div>
          <h2 className="font-display text-xl text-ink sm:text-2xl">{title}</h2>
          <p className="mt-0.5 font-mono text-[11px] text-ink-faint">
            {error
              ? "Could not load the library"
              : movies === null
                ? "Loading…"
                : `${total} ${total === 1 ? "film" : "films"} · newest first`}
          </p>
        </div>

        {seeMoreTo && total > 0 && (
          <Link
            to={seeMoreTo}
            className="glass group inline-flex shrink-0 items-center gap-2 rounded-full px-4 py-2 text-[12px] text-ink-dim transition hover:text-accent"
          >
            {seeMoreLabel}
            <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
          </Link>
        )}
      </div>

      {error ? (
        <div className="flex min-h-[120px] items-center justify-center">
          <button
            type="button"
            onClick={() => setReloadKey((k) => k + 1)}
            className="glass inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-[13px] text-ink-dim transition hover:text-accent"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Try again
          </button>
        </div>
      ) : movies === null ? (
        <div className="flex flex-wrap gap-4">
          {Array.from({ length: pageSize }).map((_, i) => (
            <PosterSkeleton key={`skeleton-${i}`} width={GRID_WIDTH} />
          ))}
        </div>
      ) : movies.length === 0 ? (
        emptyState ?? null
      ) : (
        <div className="flex flex-wrap gap-4">
          {movies.map((m) => (
            <MovieCard key={m.id} movie={m} width={GRID_WIDTH} />
          ))}
        </div>
      )}

      {/* The link is repeated below the posters, where a reader arrives after
          looking at them — the one in the heading is for someone who already
          knows they want the whole collection. */}
      {seeMoreTo && remaining > 0 && movies !== null && (
        <div className="flex justify-center pt-8">
          <Link
            to={seeMoreTo}
            className="glass group inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-[13px] text-ink-dim transition hover:text-accent"
          >
            See all {total} {total === 1 ? "film" : "films"}
            <span className="font-mono text-[10px] text-ink-faint">{remaining} more</span>
            <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
          </Link>
        </div>
      )}
    </section>
  );
}
