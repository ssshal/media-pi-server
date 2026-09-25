import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, Loader2, X } from "lucide-react";
import {
  MediaPlayer,
  MediaProvider,
  Poster,
  type MediaKeyShortcuts,
  type MediaPlayerInstance,
  type MediaStorage,
} from "@vidstack/react";
import { DefaultVideoLayout, defaultLayoutIcons } from "@vidstack/react/player/layouts/default";

import { api, artworkUrl, streamUrlWithDevice } from "../lib/api";
import type { Movie } from "../lib/types";
import { formatClock } from "../lib/format";
import { getDeviceKey, getLocalProgress, saveLocalProgress, shouldCountView } from "../lib/device";
import ErrorState from "../components/ErrorState";

/** How far playback has to move before the position is written to localStorage. */
const SAVE_EVERY_SEC = 5;

/**
 * A position shorter than this is not worth offering to resume from — it is
 * almost always the first few seconds of a film the viewer barely started,
 * and the pill would be more interruption than help.
 */
const RESUME_MIN_SEC = 15;

/** Volume, mute and speed live under this app's own localStorage prefix. */
const SETTINGS_KEY = "ac_player";

/** The app's speed ladder, which is narrower than the library's default. */
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

type SavedSettings = { volume?: number; muted?: boolean; rate?: number };

function readSettings(): SavedSettings {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") as SavedSettings;
  } catch {
    return {};
  }
}

function writeSettings(patch: SavedSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...readSettings(), ...patch }));
  } catch {
    // A full quota must never be allowed to interrupt playback.
  }
}

/**
 * Keyboard, in this app's own dialect.
 *
 * The arrows nudge by ten seconds and J/L jump by thirty, which is what the
 * previous player did and what the help text promises. One entry can carry both
 * keys as long as the callback decides which step applies, so the pair cannot
 * drift apart.
 */
const KEY_SHORTCUTS: MediaKeyShortcuts = {
  togglePaused: ["k", " "],
  toggleMuted: "m",
  toggleFullscreen: "f",
  toggleCaptions: "c",
  togglePictureInPicture: "i",
  volumeUp: "ArrowUp",
  volumeDown: "ArrowDown",
  seekForward: {
    keys: ["ArrowRight", "l"],
    onKeyDown: ({ event, player }) => {
      const step = event.key === "l" ? 30 : 10;
      const end = player.duration || 0;
      player.currentTime = end ? Math.min(end, player.currentTime + step) : player.currentTime + step;
    },
  },
  seekBackward: {
    keys: ["ArrowLeft", "j"],
    onKeyDown: ({ event, player }) => {
      const step = event.key === "j" ? 30 : 10;
      player.currentTime = Math.max(0, player.currentTime - step);
    },
  },
};

/**
 * The film player.
 *
 * The controls, gestures, menus and buffering display are all
 * [Vidstack](https://vidstack.io)'s. What stays here is everything the library
 * knows nothing about: where the viewer left off, the aggregate popularity
 * counter, the live-viewer heartbeat, the amber chrome around the picture, and
 * the plain-language explanation shown when a file turns out to be unplayable
 * in this browser.
 *
 * Because the player is a React component rather than a class that takes over
 * a DOM node, React owns the whole tree — there is no imperative teardown step
 * and no clone-left-behind hazard to work around.
 */
export default function Watch() {
  const { slug } = useParams({ from: "/watch/$slug" });
  const navigate = useNavigate();

  /**
   * The player is reached through this handle for the handful of things a
   * component tree cannot express: reading the live position when saving, and
   * re-requesting the source when the viewer presses "Try again".
   */
  const playerRef = useRef<MediaPlayerInstance>(null);

  const [movie, setMovie] = useState<Movie | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [resumedFrom, setResumedFrom] = useState<number | null>(null);
  const [deviceKey] = useState(() => getDeviceKey());

  // Where playback should begin, read before the player exists and applied the
  // moment the media will accept a seek. Cleared once it has been honoured.
  const resumeAtRef = useRef<number | null>(null);
  // The last position handed to localStorage. Playback advances continuously,
  // so without this the save would run on every single timeupdate.
  const lastSavedRef = useRef(0);
  const movieIdRef = useRef<number | null>(null);

  // ------------------------------------------------------------- load film
  useEffect(() => {
    if (!slug) return;
    let alive = true;
    api.movie(slug)
      .then((m) => {
        if (!alive) return;

        // Decide where to start BEFORE the player element exists.
        //
        // This is the fix for a real data-loss bug: the film used to start at
        // 0:00 while a "Resume?" pill was merely shown on top of it. The player
        // saves every 5 seconds, so within 5 seconds of opening the film it
        // wrote ~0:05 over the stored 45:00 — and if you missed the pill, your
        // place was gone for good. The position is now restored first, so the
        // film never plays from the beginning at all.
        const saved = getLocalProgress(m.id);
        if (saved && saved.positionSec > RESUME_MIN_SEC && saved.durationSec > 0) {
          const nearEnd = saved.positionSec / saved.durationSec >= 0.95;
          if (!saved.completed && !nearEnd) {
            resumeAtRef.current = saved.positionSec;
            setResumedFrom(saved.positionSec);
          }
        }

        setMovie(m);
      })
      .catch((err) => alive && setError(err.message));
    return () => { alive = false; };
  }, [slug]);

  // -------------------------------------------------------- progress saving
  /**
   * Record where the viewer is, in this browser only.
   *
   * Nothing is sent to the server: the position is written straight to
   * localStorage, which is synchronous, so it still completes when the tab is
   * closing.
   *
   * Reads everything through refs so it can be called from anywhere (event
   * handlers, unload listeners, an effect cleanup) without any of them having
   * to re-run when the film changes.
   */
  const flush = useCallback((completed = false) => {
    const player = playerRef.current;
    const id = movieIdRef.current;
    if (!player || id === null) return;
    const duration = player.duration;
    if (!duration || !Number.isFinite(duration)) return;
    saveLocalProgress(id, player.currentTime, duration, completed);
  }, []);

  // The notice is informational; it gets out of the way on its own.
  useEffect(() => {
    if (resumedFrom === null) return;
    const timer = window.setTimeout(() => setResumedFrom(null), 8000);
    return () => window.clearTimeout(timer);
  }, [resumedFrom]);

  // Count the play once for the dashboard's popularity figure. Aggregate only —
  // the server is told a film was played, never by whom or how far in.
  useEffect(() => {
    if (!movie) return;
    if (shouldCountView(movie.id)) void api.markViewed(movie.id).catch(() => {});
  }, [movie]);

  /**
   * Heartbeat, and a last save on the way out.
   *
   * A plain effect cleanup is enough now that the player is a React component:
   * React tears the tree down in order, so this still runs while the handle is
   * alive.
   */
  useEffect(() => {
    if (!movie) return;
    movieIdRef.current = movie.id;
    void api.presence(movie.id).catch(() => {});
    // Only true departures count — visibilitychange also fires on the way back in.
    const onHide = () => {
      if (document.visibilityState !== "hidden") return;
      flush();
      void api.presence(movie.id, true).catch(() => {});
    };
    window.addEventListener("beforeunload", onHide);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("beforeunload", onHide);
      document.removeEventListener("visibilitychange", onHide);
      onHide();
    };
  }, [movie, flush]);

  // ------------------------------------------------------------ the player
  /**
   * Volume, mute and speed are handed to the player's own storage so it can
   * restore them itself at the right moment in the load sequence.
   *
   * Position is deliberately NOT delegated: `getTime` returns null so the
   * library never seeks on its own, and the app keeps the single code path that
   * restores it. Two owners for that one value is exactly how the "resume
   * silently overwritten with 0:05" bug happened the first time.
   */
  const storage = useMemo<MediaStorage>(
    () => ({
      async getVolume() {
        const saved = readSettings().volume;
        return typeof saved === "number" ? saved : null;
      },
      async setVolume(volume) {
        writeSettings({ volume });
      },
      async getMuted() {
        const saved = readSettings().muted;
        return typeof saved === "boolean" ? saved : null;
      },
      async setMuted(muted) {
        writeSettings({ muted });
      },
      async getPlaybackRate() {
        const saved = readSettings().rate;
        return typeof saved === "number" ? saved : null;
      },
      async setPlaybackRate(rate) {
        writeSettings({ rate });
      },
      // The app owns resume; see above.
      async getTime() {
        return null;
      },
      async getLang() {
        return null;
      },
      async getCaptions() {
        return null;
      },
      async getVideoQuality() {
        return null;
      },
      async getAudioGain() {
        return null;
      },
    }),
    []
  );

  /**
   * Honour the stored position as soon as a seek can land.
   *
   * Called from two events because a seek needs a duration to be checked
   * against, and the order in which metadata and playability arrive is not
   * guaranteed. Repeats are harmless: the ref is cleared the first time the
   * seek actually happens.
   */
  const applyResume = useCallback(() => {
    const at = resumeAtRef.current;
    const player = playerRef.current;
    if (at === null || !player) return;
    const duration = player.duration;
    if (!Number.isFinite(duration) || duration <= 0) return;
    resumeAtRef.current = null;
    // Too close to the end to be worth resuming into.
    if (at >= duration - 5) return;
    player.currentTime = at;
    lastSavedRef.current = at;
  }, []);

  /**
   * Save on ANY movement of five seconds, in either direction.
   *
   * The check used to be one-directional (currentTime - lastSaved >= 5), which
   * assumed playback only ever moves forward. It does not: after restoring a
   * saved position, seeking backwards left the delta negative, so nothing was
   * saved until playback had passed the old mark again — quietly losing up to a
   * whole film's worth of progress.
   */
  const onTimeUpdate = useCallback(
    (detail: { currentTime: number }) => {
      if (Math.abs(detail.currentTime - lastSavedRef.current) < SAVE_EVERY_SEC) return;
      lastSavedRef.current = detail.currentTime;
      flush();
    },
    [flush]
  );

  const onSeeked = useCallback(() => {
    const player = playerRef.current;
    if (!player) return;
    lastSavedRef.current = player.currentTime;
    flush();
  }, [flush]);

  const onPause = useCallback(() => flush(), [flush]);
  const onEnded = useCallback(() => flush(true), [flush]);

  const onCanPlay = useCallback(() => {
    setPlaybackError(null);
    applyResume();
  }, [applyResume]);

  /**
   * A file this browser cannot decode used to fail silently — a black rectangle
   * with no explanation. Phones reject containers desktop Chrome accepts, and
   * this collection is full of them.
   */
  const onError = useCallback(
    (detail: { mediaError?: MediaError | null }) => {
      if (!movie) return;
      setPlaybackError(
        detail.mediaError?.code === 4
          ? `This browser cannot decode this file — ${movie.video_codec?.toUpperCase() ?? "unknown"} video, ${movie.audio_codec?.toUpperCase() ?? "unknown"} audio, ${movie.width}×${movie.height}. It may need converting first.`
          : "This film could not be played. The file may be missing or unreadable."
      );
    },
    [movie]
  );

  // ------------------------------------------------------------- keyboard
  /**
   * Escape leaves the film, and nothing else does.
   *
   * The library binds keys through its own `keyShortcuts`, but has no notion of
   * "back", so this one key is handled here. It stands down whenever a menu is
   * open, because Escape is also how the settings menu is dismissed and closing
   * it should not also throw the viewer out of the film.
   */
  useEffect(() => {
    if (!movie) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.fullscreenElement) return;
      if (document.querySelector('[data-media-player] [role="menu"][data-open], [data-media-player] [role="menu"][data-state="open"]')) return;
      navigate({ to: "/movie/$slug", params: { slug: movie.slug } });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, movie]);

  if (error) {
    return (
      <div className="grid h-screen place-items-center bg-black px-6 text-center text-white">
        <ErrorState message={error} />
      </div>
    );
  }

  if (!movie) {
    return (
      <div className="grid h-screen place-items-center bg-black text-white">
        <div className="text-center">
          <Loader2 className="mx-auto h-8 w-8 animate-spin text-accent" />
          <p className="mt-3 text-sm">Loading movie…</p>
        </div>
      </div>
    );
  }

  const poster = artworkUrl(movie, "backdrop") ?? artworkUrl(movie, "poster") ?? "";

  return (
    <div className="player-shell relative w-full overflow-hidden bg-black">
      {/*
        `type` is not optional here. The stream URL ends in a query string, so
        there is no file extension left for the player to sniff, and without an
        explicit MIME type it cannot tell that this is a plain progressive MP4
        it should hand straight to the browser.
      */}
      <MediaPlayer
        ref={playerRef}
        className="player-media"
        title={movie.title}
        src={{ src: streamUrlWithDevice(movie.id, deviceKey), type: "video/mp4" }}
        poster={poster}
        // Without this, iOS and Android Safari take the film fullscreen into
        // their own player the moment it starts, taking the amber chrome with it.
        playsInline
        // A dedicated film page is opened to be watched, so the source is
        // requested on mount rather than waiting for the viewer to press play —
        // the geometry and duration are needed for the scrubber regardless.
        // Android Chrome is more reliable when the native element is allowed to
        // use its normal metadata-loading path while the source remains attached.
        //
        // `load` is Vidstack's OWN loading strategy and is a different prop from
        // the native `preload` hint below — setting `preload` does not make the
        // player eager. Vidstack's default strategy is "visible", which defers
        // attaching the source until an IntersectionObserver reports the
        // provider on screen. When that callback never arrives the source is
        // never attached at all: the shell paints, the poster stays up, and the
        // screen stays black with no error and no /stream request in the
        // network tab. "eager" attaches the source on mount and removes the
        // observer from the critical path entirely.
        //
        // Note: this was NOT the cause of the Android black screen. That turned
        // out to be crypto.randomUUID() being undefined on a non-secure origin
        // (see lib/device.ts). This change stands on its own as hardening —
        // it makes the player do what the comment above claims it does.
        load="eager"
        preload="metadata"
        streamType="on-demand"
        keyTarget="document"
        keyShortcuts={KEY_SHORTCUTS}
        storage={storage}
        onCanPlay={onCanPlay}
        onLoadedMetadata={applyResume}
        onTimeUpdate={onTimeUpdate}
        onSeeked={onSeeked}
        onPause={onPause}
        onEnded={onEnded}
        onError={onError}
      >
        <MediaProvider>
          <Poster className="vds-poster" src={poster} alt={movie.title} />
        </MediaProvider>

        {/*
          Title and a way out.

          Passed as a layout slot rather than laid over the top from outside:
          the fullscreen button promotes the player element itself, so anything
          outside it — including this chrome — would be left behind on the black
          screen. Inside the layout it travels with the picture, which is the
          behaviour the hand-written player had.
        */}
        <DefaultVideoLayout
          icons={defaultLayoutIcons}
          // The app is dark throughout; following the operating system here
          // would put a white menu on a black player for light-mode viewers.
          colorScheme="dark"
          seekStep={10}
          playbackRates={SPEEDS}
          slots={{
            /*
              The video layout has no title of its own, so the app's bar goes in
              the top control group — the one slot that is already positioned
              there and, being inside the player, travels with it into
              fullscreen.
            */
            topControlsGroupStart: (
              <div className="player-title-bar">
                <button
                  onClick={() => navigate({ to: "/movie/$slug", params: { slug: movie.slug } })}
                  className="glass pointer-events-auto grid h-9 w-9 shrink-0 place-items-center rounded-full text-ink-dim transition hover:text-accent"
                  aria-label="Back to details"
                >
                  <ArrowLeft className="h-4 w-4" />
                </button>
                <div className="min-w-0">
                  <h2 className="truncate font-display text-lg leading-tight">{movie.title}</h2>
                  <p className="font-mono text-[10px] text-ink-faint">
                    {movie.year} · {movie.video_codec?.toUpperCase()} {movie.width}×{movie.height}
                  </p>
                </div>
              </div>
            ),
          }}
        />

        {/* resumed-from notice — the film has ALREADY resumed, this is a notice */}
        <AnimatePresence>
          {resumedFrom !== null && (
            <motion.div
              initial={{ opacity: 0, y: -20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -20 }}
              className="glass absolute left-1/2 top-20 z-40 flex max-w-[94vw] -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-2xl px-4 py-2.5 sm:top-24 sm:gap-3 sm:rounded-full sm:px-5 sm:py-3"
            >
              <span className="text-[13px] text-ink-dim">
                Resumed from <span className="font-mono text-accent">{formatClock(resumedFrom)}</span>
              </span>
              <button
                onClick={() => {
                  const player = playerRef.current;
                  if (player) {
                    player.currentTime = 0;
                    lastSavedRef.current = 0;
                    void player.play();
                  }
                  setResumedFrom(null);
                }}
                className="rounded-full border border-stroke px-4 py-2 text-[12px] text-ink-dim transition hover:text-accent"
              >
                Start over
              </button>
              <button
                onClick={() => setResumedFrom(null)}
                aria-label="Dismiss"
                className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-faint transition hover:text-ink"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* A decode failure is explained rather than left as a black screen. */}
        {playbackError && (
          <div className="absolute inset-0 z-50 grid place-items-center bg-void/85 px-6 backdrop-blur-sm">
            <div className="glass max-w-md rounded-2xl p-6 text-center">
              <p className="font-display text-lg text-ink">Cannot play this film</p>
              <p className="mt-2 text-[13px] leading-relaxed text-ink-dim">{playbackError}</p>
              <div className="mt-5 flex flex-wrap justify-center gap-3">
                <button
                  onClick={() => {
                    setPlaybackError(null);
                    // Re-requests the source. A plain `play()` would be refused
                    // forever: the element is in an error state, not a paused one.
                    playerRef.current?.startLoading();
                  }}
                  className="rounded-full border border-stroke px-5 py-2 text-[13px] text-ink-dim transition hover:text-accent"
                >
                  Try again
                </button>
                <button
                  onClick={() => navigate({ to: "/movie/$slug", params: { slug: movie.slug } })}
                  className="rounded-full bg-gradient-to-r from-accent to-accent-2 px-5 py-2 text-[13px] font-semibold text-void"
                >
                  Back to details
                </button>
              </div>
            </div>
          </div>
        )}
      </MediaPlayer>
    </div>
  );
}
