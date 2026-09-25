import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Sparkles } from "lucide-react";
import Carousel from "../components/Carousel";
import MovieRow from "../components/MovieRow";
import MovieCard from "../components/MovieCard";
import MovieGrid from "../components/MovieGrid";
import { HeroSkeleton, RowSkeleton } from "../components/Skeletons";
import ErrorState from "../components/ErrorState";
import { api } from "../lib/api";
import type { CarouselSlide, Movie, ProgressEntry } from "../lib/types";
import { percent } from "../lib/format";
import { useSite } from "../lib/site";
import { getAllLocalProgress } from "../lib/device";

/** How many films the "Recently added" shelf holds. The grid below carries the rest. */
const RECENT_SHELF = 16;

/**
 * The home page, in three bands.
 *
 *   1. A carousel of images the admin uploaded — this replaced the old
 *      full-bleed hero, which showed a featured film's backdrop and title.
 *   2. The "Recently added" shelf.
 *   3. The whole library as a grid, paged in as the viewer scrolls.
 *
 * "Continue watching" rides between the two shelves. It is built from THIS
 * browser's own progress: the server is never told what this viewer has watched
 * or how far they got, only asked to resolve ids the browser already holds.
 */
export default function Home() {
  const { config } = useSite();
  const [slides, setSlides] = useState<CarouselSlide[] | null>(null);
  const [recent, setRecent] = useState<Movie[] | null>(null);
  const [recentTotal, setRecentTotal] = useState(0);
  const [continueWatching, setContinueWatching] = useState<ProgressEntry[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;

    const entries = Object.entries(getAllLocalProgress())
      .map(([id, p]) => ({ movieId: Number(id), ...p }))
      .filter(
        (p) =>
          Number.isInteger(p.movieId) &&
          !p.completed &&
          p.positionSec > 10 &&
          p.durationSec > 0 &&
          percent(p.positionSec, p.durationSec) < 92
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 20);

    const ids = entries.map((e) => e.movieId);

    Promise.all([
      api.movies({ sort: "recent", limit: RECENT_SHELF }),
      // A missing carousel must never take the home page down with it — the
      // slides are decoration, the library is the page.
      api.carousel().catch(() => ({ slides: [] as CarouselSlide[] })),
      ids.length
        ? api.lookupMovies(ids).catch(() => ({ movies: [] as Movie[] }))
        : Promise.resolve({ movies: [] as Movie[] })
    ])
      .then(([recentData, carouselData, found]) => {
        if (!alive) return;
        setRecent(recentData.movies);
        setRecentTotal(recentData.total);
        setSlides(carouselData.slides);

        const byId = new Map(found.movies.map((m) => [m.id, m]));
        setContinueWatching(
          entries.flatMap<ProgressEntry>((e) => {
            const movie = byId.get(e.movieId);
            if (!movie) return [];
            return [{
              movie_id: e.movieId,
              position_sec: e.positionSec,
              duration_sec: e.durationSec,
              completed: 0,
              updated_at: new Date(e.updatedAt).toISOString(),
              movie
            }];
          })
        );
      })
      .catch((err) => alive && setError(err.message));

    return () => { alive = false; };
  }, []);

  if (error) return <ErrorState message={error} hint="Is the server running on port 8080?" />;

  return (
    <div>
      {/* --------------------------------------------------------- carousel */}
      {slides === null ? (
        <HeroSkeleton />
      ) : slides.length > 0 ? (
        <Carousel slides={slides} />
      ) : (
        <BrandStrip siteName={config.siteName} total={recentTotal} />
      )}

      {/* ----------------------------------------------------------- shelves */}
      <div className="relative z-10 mt-10 space-y-12">
        {recent === null ? (
          <>
            <RowSkeleton />
            <RowSkeleton />
          </>
        ) : (
          recent.length > 0 && (
            <MovieRow
              title="Recently added"
              subtitle={`The ${recent.length} newest of ${recentTotal}`}
            >
              {recent.map((m) => <MovieCard key={m.id} movie={m} />)}
            </MovieRow>
          )
        )}

        {continueWatching.length > 0 && (
          <MovieRow title="Continue watching" subtitle="Picks up exactly where you stopped">
            {continueWatching.map((entry) => (
              <MovieCard
                key={entry.movie_id}
                movie={entry.movie}
                progress={{ positionSec: entry.position_sec, durationSec: entry.duration_sec }}
              />
            ))}
          </MovieRow>
        )}
      </div>

      {/* -------------------------------------------------------- full grid */}
      <div className="relative z-10 mt-14">
        <MovieGrid title="All films" sort="recent" emptyState={<EmptyLibrary />} />
      </div>
    </div>
  );
}

/**
 * Shown when no slides have been uploaded yet.
 *
 * Deliberately not the old hero: it carries no film, only the site's own name,
 * so it cannot be mistaken for a featured title. Uploading a single slide
 * replaces it entirely.
 */
function BrandStrip({ siteName, total }: { siteName: string; total: number }) {
  return (
    <section className="relative -mt-[72px] flex h-[clamp(240px,42vh,420px)] items-end overflow-hidden">
      <div className="absolute inset-0 bg-gradient-to-br from-void-3 via-void-2 to-void" />
      <div className="pointer-events-none absolute -left-24 -top-16 h-[380px] w-[380px] rounded-full bg-accent/20 blur-[130px]" />
      <div className="absolute inset-0 bg-gradient-to-b from-void/70 via-transparent to-void" />

      <div className="relative z-10 w-full px-4 pb-10 pt-32 sm:px-6 lg:px-10">
        <span className="glass inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-mono text-[10px] uppercase tracking-[0.16em] text-accent">
          <Sparkles className="h-3 w-3" />
          Your private cinema
        </span>
        <h1 className="mt-4 font-display text-[clamp(1.9rem,5vw,3.2rem)] font-semibold tracking-tight text-glow">
          {siteName}
        </h1>
        <p className="mt-2 font-mono text-[11px] text-ink-faint">
          {total > 0
            ? `${total} ${total === 1 ? "film" : "films"} ready to stream`
            : "Add films from the admin panel and they will appear here."}
        </p>
      </div>
    </section>
  );
}

function EmptyLibrary() {
  return (
    <div className="glass rounded-[28px] px-8 py-14 text-center">
      <h3 className="font-display text-2xl">The screen is dark</h3>
      <p className="mx-auto mt-2 max-w-md text-sm text-ink-dim">
        No films yet. Sign in to the admin panel to upload your first one.
      </p>
      <Link to="/admin" className="glass accent-glow mt-6 inline-flex rounded-full px-5 py-2.5 text-sm text-accent">
        Open admin panel
      </Link>
    </div>
  );
}
