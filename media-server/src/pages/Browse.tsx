import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { SlidersHorizontal, Search as SearchIcon } from "lucide-react";
import MovieCard from "../components/MovieCard";
import { PosterSkeleton } from "../components/Skeletons";
import ErrorState from "../components/ErrorState";
import EmptyState from "../components/EmptyState";
import { api } from "../lib/api";
import type { Genre, Movie, MovieCategory } from "../lib/types";

const SORTS = [
  { key: "recent", label: "Recently added" },
  { key: "title", label: "A–Z" },
  { key: "year", label: "Newest" },
  { key: "rating", label: "Top rated" },
  { key: "popular", label: "Most watched" }
];

export default function Browse() {
  const search = useSearch({ from: "/site/browse" });
  const navigate = useNavigate();
  const [movies, setMovies] = useState<Movie[] | null>(null);
  const [genres, setGenres] = useState<Genre[]>([]);
  // The owner's categories, shown as an open tag cloud rather than tucked into
  // the Filters panel — it is the easy chooser, so it is always on the page.
  const [categories, setCategories] = useState<MovieCategory[]>([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [showFilters, setShowFilters] = useState(false);

  const q = search.q ?? "";
  const genre = search.genre ?? "";
  const category = search.category ?? "";
  const sort = search.sort ?? "recent";

  useEffect(() => { api.genres().then(setGenres).catch(() => {}); }, []);
  useEffect(() => { api.categories().then(setCategories).catch(() => {}); }, []);

  useEffect(() => {
    let alive = true;
    setMovies(null);
    api.movies({ q, genre, category, sort, limit: 100 })
      .then((data) => {
        if (!alive) return;
        setMovies(data.movies);
        setTotal(data.total);
      })
      .catch((err) => alive && setError(err.message));
    return () => { alive = false; };
  }, [q, genre, category, sort]);

  const update = (patch: Record<string, string>) => {
    navigate({
      to: "/browse",
      // Functional update, so a patch merges over whatever is already in the URL
      // — the same behaviour `new URLSearchParams(params)` gave before.
      search: (prev) => {
        const next: Record<string, string | undefined> = { ...prev };
        for (const [k, v] of Object.entries(patch)) {
          if (v) next[k] = v;
          else delete next[k];
        }
        return next as { q?: string; genre?: string; category?: string; sort?: string };
      },
      replace: true
    });
  };

  const heading = useMemo(() => {
    if (q) return `Results for “${q}”`;
    if (category) return categories.find((c) => c.slug === category)?.name ?? "Browse";
    if (genre) return genres.find((g) => g.slug === genre)?.name ?? "Browse";
    return "The collection";
  }, [q, genre, category, genres, categories]);

  if (error) return <ErrorState message={error} />;

  return (
    <div className="px-4 pt-10 sm:px-6 lg:px-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl sm:text-4xl">{heading}</h1>
          <p className="mt-1 font-mono text-[11px] text-ink-faint">
            {movies === null ? "Loading…" : `${total} ${total === 1 ? "film" : "films"}`}
          </p>
        </div>

        <button
          onClick={() => setShowFilters((v) => !v)}
          className="glass inline-flex items-center gap-2 rounded-full px-4 py-2.5 text-[13px] text-ink-dim transition hover:text-accent"
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
          Filters
        </button>
      </div>

      {/*
        The category tag cloud.

        Deliberately outside the Filters panel and outside the genre list: this is
        the owner's own filing, it is meant to be picked at a glance, and a viewer
        should never have to open a menu to find it.

        Only categories that hold a film are sent by the server, so no tag here
        leads to an empty page. "All" is always present and is what an unselected
        category means; clicking the chosen tag again clears it, which is the same
        thing as pressing All.
      */}
      {categories.length > 0 && (
        <div className="mt-6 flex flex-wrap items-center gap-2">
          <span className="mr-1 font-mono text-[10px] uppercase tracking-[0.16em] text-ink-faint">
            Category
          </span>

          <button
            onClick={() => update({ category: "" })}
            className={`rounded-full px-4 py-1.5 text-[12px] transition ${
              !category ? "bg-accent/20 text-accent" : "bg-fill-strong text-ink-dim hover:text-ink"
            }`}
          >
            All
          </button>

          {categories.map((c) => (
            <button
              key={c.slug}
              // Clicking the active tag clears it — "unselect and choose to all".
              onClick={() => update({ category: category === c.slug ? "" : c.slug })}
              className={`rounded-full px-4 py-1.5 text-[12px] transition ${
                category === c.slug ? "bg-accent/20 text-accent" : "bg-fill-strong text-ink-dim hover:text-ink"
              }`}
            >
              {c.name} <span className="font-mono text-[10px] opacity-60">{c.count}</span>
            </button>
          ))}
        </div>
      )}

      {showFilters && (
        <div className="glass mt-5 rounded-[20px] p-4">
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => update({ genre: "" })}
              className={`rounded-full px-3.5 py-1.5 text-[12px] transition ${
                !genre ? "bg-accent/20 text-accent" : "bg-fill-strong text-ink-dim hover:text-ink"
              }`}
            >
              All genres
            </button>
            {genres.map((g) => (
              <button
                key={g.slug}
                onClick={() => update({ genre: g.slug })}
                className={`rounded-full px-3.5 py-1.5 text-[12px] transition ${
                  genre === g.slug ? "bg-accent/20 text-accent" : "bg-fill-strong text-ink-dim hover:text-ink"
                }`}
              >
                {g.name} <span className="font-mono text-[10px] opacity-60">{g.count}</span>
              </button>
            ))}
          </div>

          <div className="mt-4 flex flex-wrap gap-2 border-t border-stroke pt-4">
            {SORTS.map((s) => (
              <button
                key={s.key}
                onClick={() => update({ sort: s.key })}
                className={`rounded-full px-3.5 py-1.5 text-[12px] transition ${
                  sort === s.key ? "bg-accent/20 text-accent" : "bg-fill-strong text-ink-dim hover:text-ink"
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {movies === null ? (
        <div className="mt-8 flex flex-wrap gap-4">
          {Array.from({ length: 12 }).map((_, i) => (
            <PosterSkeleton key={i} width="w-[calc(50%-8px)] sm:w-[calc(33.333%-11px)] lg:w-[calc(20%-13px)] xl:w-[calc(16.666%-14px)]" />
          ))}
        </div>
      ) : movies.length === 0 ? (
        <EmptyState
          icon={<SearchIcon className="h-6 w-6" />}
          title="Nothing matched"
          body={q ? `No films found for “${q}”. Try a different title or clear the filters.` : "No films match these filters yet."}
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
