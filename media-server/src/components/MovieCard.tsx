import { Link } from "@tanstack/react-router";
import { Play } from "lucide-react";
import TiltCard from "./TiltCard";
import { artworkUrl } from "../lib/api";
import type { Movie } from "../lib/types";
import { formatRuntime, percent, timeLeft } from "../lib/format";

export type CardProgress = { positionSec: number; durationSec: number } | null;

export function PosterFallback({ title, className }: { title: string; className?: string }) {
  const initials = title.split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  return (
    <div className={className + " grid place-items-center bg-gradient-to-br from-void-3 to-void"}>
      <span className="font-display text-4xl text-ink-faint/70">{initials}</span>
    </div>
  );
}

export default function MovieCard({
  movie,
  progress = null,
  width = "w-[168px] sm:w-[190px] lg:w-[212px]"
}: { movie: Movie; progress?: CardProgress; width?: string }) {
  const poster = artworkUrl(movie, "poster");
  const pct = progress ? percent(progress.positionSec, progress.durationSec) : 0;
  const finished = pct >= 92;

  return (
    <TiltCard className={`${width} shrink-0`}>
      <Link to="/movie/$slug" params={{ slug: movie.slug }} className="group block">
        <div className="relative overflow-hidden rounded-[18px] border border-stroke/70 shadow-[0_10px_40px_rgba(0,0,0,0.55)]">
          {poster ? (
            <img
              src={poster}
              alt={movie.title}
              width={400}
              height={600}
              loading="lazy"
              className="aspect-[2/3] w-full object-cover transition duration-700 group-hover:scale-[1.06]"
            />
          ) : (
            <PosterFallback title={movie.title} className="aspect-[2/3] w-full" />
          )}

          {/* Hover veil + play affordance */}
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-void via-void/10 to-transparent opacity-70" />
          <div className="absolute inset-0 grid place-items-center opacity-0 transition duration-300 group-hover:opacity-100">
            <span className="glass accent-glow grid h-14 w-14 place-items-center rounded-full">
              <Play className="ml-0.5 h-6 w-6 text-accent" fill="currentColor" />
            </span>
          </div>

          {movie.needs_conversion === 1 && (
            <span className="absolute left-2 top-2 rounded-full bg-warn/90 px-2 py-0.5 font-mono text-[10px] font-semibold text-void">
              CONVERT
            </span>
          )}
          {movie.rating > 0 && (
            <span className="absolute right-2 top-2 rounded-full bg-void/75 px-2 py-0.5 font-mono text-[10px] text-accent backdrop-blur">
              ★ {movie.rating.toFixed(1)}
            </span>
          )}

          {progress && !finished && (
            <div className="absolute inset-x-0 bottom-0 p-2">
              <div className="h-1 overflow-hidden rounded-full bg-white/20">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-accent to-accent-2"
                  style={{ width: `${pct}%` }}
                />
              </div>
              <p className="mt-1 font-mono text-[10px] text-ink-dim">
                {timeLeft(progress.positionSec, progress.durationSec)}
              </p>
            </div>
          )}
        </div>

        <div className="tilt-layer mt-2.5">
          <h3 className="truncate font-display text-[15px] leading-tight text-ink">{movie.title}</h3>
          <p className="mt-0.5 font-mono text-[11px] text-ink-faint">
            {movie.year ?? "—"} · {formatRuntime(movie.runtime_sec)}
          </p>
        </div>
      </Link>
    </TiltCard>
  );
}
