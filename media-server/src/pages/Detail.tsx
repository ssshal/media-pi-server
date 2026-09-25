import { useEffect, useState } from "react";
import { Link, useParams } from "@tanstack/react-router";
import { motion } from "framer-motion";
import { Play, Plus, Check, Clock, Star, Calendar, Globe, User } from "lucide-react";
import MovieRow from "../components/MovieRow";
import MovieCard from "../components/MovieCard";
import { BlockSkeleton } from "../components/Skeletons";
import ErrorState from "../components/ErrorState";
import { api, artworkUrl, mediaUrl } from "../lib/api";
import type { Movie } from "../lib/types";
import { formatRuntime } from "../lib/format";
import { getLocalProgress, readWatchlist } from "../lib/device";
import { useSite } from "../lib/site";

function Credit({ person }: { person: Movie["credits"][number] }) {
  const photo = mediaUrl(person.photo_path);
  return (
    <div className="w-[104px] shrink-0 text-center">
      <div className="mx-auto h-[104px] w-[104px] overflow-hidden rounded-full border border-stroke bg-void-3">
        {photo ? (
          <img src={photo} alt={person.name} loading="lazy" className="h-full w-full object-cover" />
        ) : (
          <div className="grid h-full w-full place-items-center text-ink-faint">
            <User className="h-7 w-7" />
          </div>
        )}
      </div>
      <p className="mt-2 line-clamp-2 text-[13px] leading-tight text-ink">{person.name}</p>
      {person.character && <p className="mt-0.5 line-clamp-1 text-[11px] text-ink-faint">{person.character}</p>}
      <p className="mt-0.5 font-mono text-[9px] uppercase tracking-wider text-accent/70">{person.role}</p>
    </div>
  );
}

export default function Detail() {
  const { slug } = useParams({ from: "/site/movie/$slug" });
  const { config } = useSite();
  const [movie, setMovie] = useState<Movie | null>(null);
  const [similar, setSimilar] = useState<Movie[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"details" | "cast">("details");
  const [inWatchlist, setInWatchlist] = useState(false);

  useEffect(() => {
    if (!slug) return;
    let alive = true;
    setMovie(null);
    api.movie(slug)
      .then((m) => {
        if (!alive) return;
        setMovie(m);
        setInWatchlist(readWatchlist().includes(m.id));
        return api.similar(slug);
      })
      .then((s) => alive && s && setSimilar(s))
      .catch((err) => alive && setError(err.message));
    return () => { alive = false; };
  }, [slug]);

  if (error) return <ErrorState message={error} />;
  if (!movie) {
    return (
      <div className="space-y-4 px-4 pt-24 sm:px-6 lg:px-10">
        <BlockSkeleton className="h-[46vh]" />
        <BlockSkeleton className="h-40" />
      </div>
    );
  }

  const poster = artworkUrl(movie, "poster");
  const backdrop = artworkUrl(movie, "backdrop") ?? poster;
  const resume = getLocalProgress(movie.id);
  const canResume = resume && resume.positionSec > 15 && !resume.completed && resume.durationSec > 0;

  const toggleWatchlist = async () => {
    const next = !inWatchlist;
    setInWatchlist(next);
    await api.toggleWatchlist(movie.id, next ? "add" : "remove").catch(() => setInWatchlist(!next));
  };

  const actors = movie.credits.filter((c) => c.role === "actor" || c.role === "actress");

  return (
    <div>
      {/* ------------------------------------------------------ backdrop */}
      <div className="relative -mt-[72px] h-[58vh] min-h-[380px] overflow-hidden">
        {backdrop && <img src={backdrop} alt="" className="h-full w-full scale-105 object-cover blur-[2px]" />}
        <div className="absolute inset-0 bg-gradient-to-t from-void via-void/80 to-void/40" />
      </div>

      <div className="relative z-10 -mt-52 px-4 sm:px-6 lg:px-10">
        <div className="flex flex-col gap-8 md:flex-row">
          {/* poster */}
          <motion.div
            initial={{ opacity: 0, y: 30 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: "spring", stiffness: 220, damping: 26 }}
            className="w-[190px] shrink-0 sm:w-[230px]"
          >
            <div className="overflow-hidden rounded-[20px] border border-stroke shadow-[0_20px_60px_rgba(0,0,0,0.7)]">
              {poster
                ? <img src={poster} alt={movie.title} width={460} height={690} className="aspect-[2/3] w-full object-cover" />
                : <div className="grid aspect-[2/3] w-full place-items-center bg-void-3 font-display text-5xl text-ink-faint">{movie.title[0]}</div>}
            </div>
          </motion.div>

          {/* meta */}
          <div className="flex-1 pb-2">
            <h1 className="font-display text-[clamp(2rem,5vw,3.4rem)] font-semibold leading-[1.02] tracking-tight text-glow">
              {movie.title}
            </h1>
            {movie.tagline && <p className="mt-2 font-display text-lg italic text-accent/80">{movie.tagline}</p>}

            <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 font-mono text-[11px] text-ink-dim">
              {movie.year && <span className="inline-flex items-center gap-1.5"><Calendar className="h-3 w-3" />{movie.year}</span>}
              <span className="inline-flex items-center gap-1.5"><Clock className="h-3 w-3" />{formatRuntime(movie.runtime_sec)}</span>
              {movie.rating > 0 && (
                <span className="inline-flex items-center gap-1.5 text-accent"><Star className="h-3 w-3" fill="currentColor" />{movie.rating.toFixed(1)}</span>
              )}
              {movie.content_rating && (
                <span className="rounded border border-stroke px-1.5 py-0.5">{movie.content_rating}</span>
              )}
              {movie.language && <span className="inline-flex items-center gap-1.5"><Globe className="h-3 w-3" />{movie.language.toUpperCase()}</span>}
              {movie.width > 0 && <span>{movie.width}×{movie.height}</span>}
              <span>{movie.video_codec.toUpperCase()}</span>
            </div>

            <div className="mt-5 flex flex-wrap gap-2">
              {movie.genres.map((g) => (
                <Link
                  key={g}
                  to="/browse"
                  search={{ genre: g.toLowerCase().replace(/[^a-z0-9]+/g, "-") }}
                  className="glass rounded-full px-3.5 py-1.5 text-[12px] text-ink-dim transition hover:text-accent"
                >
                  {g}
                </Link>
              ))}
            </div>

            <p className="mt-5 max-w-2xl text-[15px] leading-relaxed text-ink-dim">
              {movie.overview || "No synopsis yet. Add one from the admin panel."}
            </p>

            {movie.needs_conversion === 1 && (
              <div className="mt-5 rounded-[16px] border border-warn/30 bg-warn/10 px-4 py-3 text-[13px] text-warn">
                This file ({movie.video_codec.toUpperCase()}) may not play directly in a browser.
                An admin can queue a one-off conversion from the dashboard.
              </div>
            )}

            <div className="mt-7 flex flex-wrap items-center gap-3">
              <Link
                to="/watch/$slug"
                params={{ slug: movie.slug }}
                className="accent-glow inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-accent to-accent-2 px-6 py-3 text-sm font-semibold text-void transition hover:scale-[1.03]"
              >
                <Play className="h-4 w-4" fill="currentColor" />
                {canResume ? "Resume" : "Play"}
              </Link>
              <button
                onClick={toggleWatchlist}
                className="glass inline-flex items-center gap-2 rounded-full px-5 py-3 text-sm text-ink transition hover:text-accent"
              >
                {inWatchlist ? <Check className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
                {inWatchlist ? "In watchlist" : "Watchlist"}
              </button>
            </div>
          </div>
        </div>

        {/* -------------------------------------------------------- tabs */}
        <div className="mt-12 flex gap-2 border-b border-stroke pb-px">
          {(["details", "cast"] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`relative px-4 py-2.5 text-[13px] capitalize transition ${
                tab === t ? "text-accent" : "text-ink-faint hover:text-ink"
              }`}
            >
              {t === "cast" ? `Cast (${actors.length})` : t}
              {tab === t && (
                <motion.span
                  layoutId="tab-underline"
                  className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-gradient-to-r from-accent to-accent-2"
                />
              )}
            </button>
          ))}
        </div>

        <div className="py-8">
          {tab === "details" ? (
            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
              {[
                ["Director", movie.director],
                ["Released", movie.release_date],
                ["Country", movie.country],
                ["Language", movie.language?.toUpperCase()],
                ["Runtime", formatRuntime(movie.runtime_sec)],
                ["Resolution", movie.width ? `${movie.width}×${movie.height}` : null],
                ["Video", movie.video_codec?.toUpperCase()],
                ["Audio", movie.audio_codec?.toUpperCase()],
                ["File size", movie.file_bytes ? `${(movie.file_bytes / 1e9).toFixed(2)} GB` : null],
                ["Views", movie.view_count ? String(movie.view_count) : null]
              ]
                .filter(([, v]) => v)
                .map(([label, value]) => (
                  <div key={String(label)} className="glass rounded-[16px] px-4 py-3">
                    <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint">{label}</p>
                    <p className="mt-1 truncate text-[14px] text-ink">{value}</p>
                  </div>
                ))}
            </div>
          ) : actors.length === 0 ? (
            <p className="text-sm text-ink-faint">
              No cast information yet{config.tmdbEnabled ? " — add a TMDB id in the admin panel to fill this automatically." : "."}
            </p>
          ) : (
            <div className="no-scrollbar flex gap-5 overflow-x-auto pb-2">
              {actors.map((c) => <Credit key={c.id} person={c} />)}
            </div>
          )}
        </div>
      </div>

      {similar.length > 0 && (
        <div className="mt-4">
          <MovieRow title="More like this">
            {similar.map((m) => <MovieCard key={m.id} movie={m} />)}
          </MovieRow>
        </div>
      )}
    </div>
  );
}
