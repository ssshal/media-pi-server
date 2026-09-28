import { Link } from "@tanstack/react-router";
import { Download } from "lucide-react";
import type { Track } from "../lib/types";
import { formatClock } from "../lib/format";
import { trackDownloadUrl } from "../lib/api";
import { useSite } from "../lib/site";
import { isLite } from "../lib/device";

/**
 * The music list: a tracklist, and nothing more.
 *
 * There is deliberately no artwork here — no cover, no placeholder tile, no
 * avatar for the singer, not even an icon. A song is a name and a singer, and
 * the row says exactly that. The only other marks on it are typographic: the
 * track number and the running time, which is what a printed tracklist carries
 * and what a listener scans for.
 *
 * The row itself is the link to the player, so there is no separate play button
 * competing for the tap on a phone. The one control beside it is Download — it
 * is the only other thing anyone wants from a tracklist row, and it is a link to
 * its own route rather than a script, so the browser saves the file with its own
 * downloader.
 */
export default function TrackList({ tracks, startIndex = 0 }: { tracks: Track[]; startIndex?: number }) {
  const lite = isLite();
  const { config } = useSite();

  return (
    <ol className="divide-y divide-stroke/60">
      {tracks.map((track, index) => (
        <li key={track.id} className="flex items-center gap-3">
          <Link
            to="/music/$id"
            params={{ id: String(track.id) }}
            className={`flex min-w-0 flex-1 items-baseline gap-4 py-3.5 ${lite ? "" : "transition-colors"} hover:text-accent`}
          >
            <span className="w-7 shrink-0 text-right font-mono text-[11px] text-ink-faint">
              {startIndex + index + 1}
            </span>

            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] text-ink">{track.title}</span>
              {track.artist && (
                <span className="mt-0.5 block truncate text-[13px] text-ink-dim">{track.artist}</span>
              )}
            </span>

            <span className="shrink-0 font-mono text-[11px] text-ink-faint">
              {track.duration_sec > 0 ? formatClock(track.duration_sec) : "—"}
            </span>
          </Link>

          {config.allowDownloads && (
            <a
              href={trackDownloadUrl(track.id)}
              download
              aria-label={`Download ${track.title}`}
              title={`Download ${track.title}`}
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
