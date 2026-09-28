import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "@tanstack/react-router";
import { ArrowLeft, Download, Loader2 } from "lucide-react";
import ErrorState from "../components/ErrorState";
import { api, trackDownloadUrl, trackStreamUrl } from "../lib/api";
import type { Track } from "../lib/types";
import { formatClock } from "../lib/format";
import { useSite } from "../lib/site";
import Glass from "../components/Glass";

/**
 * The music player.
 *
 * This is the smallest player in the project on purpose. A film page is a
 * theatre — poster, title, chrome, resume, next-up — but a song is a name and a
 * singer, and that is the entire interface here: the two lines, and the
 * transport. No cover, no placeholder art, no visualiser, not even the amber
 * play button from the film page.
 *
 * The control itself is the browser's own `<audio controls>`, not a Vidstack
 * player. That is a deliberate trade: it renders inside the page in every
 * browser, brings seeking, volume, playback speed and keyboard support with it,
 * costs nothing to download on a Pi, and — unlike a re-skinned custom bar —
 * cannot accidentally grow artwork or a title banner.
 */
export default function TrackPage() {
  const { id } = useParams({ from: "/site/music/$id" });
  const { config } = useSite();
  const [track, setTrack] = useState<Track | null>(null);
  const [error, setError] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    let alive = true;
    setTrack(null);
    setError(null);
    api.track(Number(id))
      .then((t) => alive && setTrack(t))
      .catch((err) => alive && setError(err.message));
    return () => { alive = false; };
  }, [id]);

  /**
   * Start the song when the page is built.
   *
   * Best-effort, with no fallback dance: if a browser refuses an unrequested
   * start, the play button is right there — and unlike a film, a muted retry
   * would be pointless, because silence is the whole content.
   */
  const autoStart = useCallback(() => {
    void audioRef.current?.play().catch(() => {});
  }, []);

  if (error) return <ErrorState message={error} />;

  if (!track) {
    return (
      <div className="grid min-h-[60vh] place-items-center">
        <div className="text-center">
          <Loader2 className="mx-auto h-7 w-7 animate-spin text-accent" />
          <p className="mt-3 font-mono text-[11px] text-ink-faint">Loading the song…</p>
        </div>
      </div>
    );
  }

  return (
    <div className="px-4 pt-10 sm:px-6 lg:px-10">
      <Link
        to="/music"
        className="inline-flex items-center gap-2 text-[13px] text-ink-dim transition hover:text-accent"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        All music
      </Link>

      <div className="mx-auto mt-8 max-w-xl">
        <Glass className="px-6 py-10 text-center sm:px-10">
          <h1 className="font-display text-[clamp(1.5rem,4vw,2.1rem)] leading-tight text-ink">
            {track.title}
          </h1>
          {track.artist && <p className="mt-2 text-[15px] text-ink-dim">{track.artist}</p>}

          <audio
            ref={audioRef}
            src={trackStreamUrl(track.id)}
            controls
            preload="metadata"
            autoPlay
            onCanPlay={autoStart}
            className="mt-8 w-full"
          />

          <p className="mt-4 font-mono text-[11px] text-ink-faint">
            {track.duration_sec > 0 ? formatClock(track.duration_sec) : "—"}
            {track.audio_codec ? ` · ${track.audio_codec.toUpperCase()}` : ""}
          </p>

          {/* The song as a file, for keeping — a link, so the browser's own
              downloader names it and shows its progress. */}
          {config.allowDownloads && (
            <a
              href={trackDownloadUrl(track.id)}
              download
              className="glass mt-5 inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-[13px] text-ink-dim transition hover:text-accent"
            >
              <Download className="h-3.5 w-3.5" />
              Download
            </a>
          )}
        </Glass>
      </div>
    </div>
  );
}
