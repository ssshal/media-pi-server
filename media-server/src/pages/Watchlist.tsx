import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Bookmark } from "lucide-react";
import MovieCard from "../components/MovieCard";
import { PosterSkeleton } from "../components/Skeletons";
import EmptyState from "../components/EmptyState";
import ErrorState from "../components/ErrorState";
import { api } from "../lib/api";
import type { Movie } from "../lib/types";

export default function Watchlist() {
  const [movies, setMovies] = useState<Movie[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api.watchlist()
      .then((data) => alive && setMovies(data.movies))
      .catch((err) => alive && setError(err.message));
    return () => { alive = false; };
  }, []);

  if (error) return <ErrorState message={error} />;

  return (
    <div className="px-4 pt-10 sm:px-6 lg:px-10">
      <h1 className="font-display text-3xl sm:text-4xl">Watchlist</h1>
      <p className="mt-1 font-mono text-[11px] text-ink-faint">
        Saved on this device — no account needed
      </p>

      {movies === null ? (
        <div className="mt-8 flex flex-wrap gap-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <PosterSkeleton key={i} width="w-[calc(50%-8px)] sm:w-[calc(33.333%-11px)] lg:w-[calc(20%-13px)]" />
          ))}
        </div>
      ) : movies.length === 0 ? (
        <EmptyState
          icon={<Bookmark className="h-6 w-6" />}
          title="Nothing saved yet"
          body="Add films from any poster card and they will collect here."
          action={
            <Link to="/browse" className="glass accent-glow inline-flex rounded-full px-5 py-2.5 text-sm text-accent">
              Browse the collection
            </Link>
          }
        />
      ) : (
        <div className="mt-8 flex flex-wrap gap-4">
          {movies.map((m) => (
            <MovieCard
              key={m.id}
              movie={m}
              width="w-[calc(50%-8px)] sm:w-[calc(33.333%-11px)] lg:w-[calc(20%-13px)] xl:w-[calc(16.666%-14px)]"
            />
          ))}
        </div>
      )}
    </div>
  );
}
