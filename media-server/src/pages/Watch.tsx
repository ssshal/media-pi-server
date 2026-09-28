import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, Download, Loader2, VolumeX, X } from "lucide-react";
import {
  MediaPlayer,
  MediaProvider,
  Poster,
  type MediaKeyShortcuts,
  type MediaPlayerInstance,
  type MediaStorage,
} from "@vidstack/react";
import { DefaultVideoLayout, defaultLayoutIcons } from "@vidstack/react/player/layouts/default";

import { api, artworkUrl, movieDownloadUrl, streamUrlWithDevice } from "../lib/api";
import type { Movie } from "../lib/types";
import { formatClock } from "../lib/format";
import { getDeviceKey, getLocalProgress, saveLocalProgress, shouldCountView } from "../lib/device";
import { useSite } from "../lib/site";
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

/**
 * Below this width the player is treated as a phone, and the cover switches to
 * the portrait poster. It matches Tailwind's `md` breakpoint, so the image
 * changes at the same width the rest of the layout does.
 */
const NARROW_QUERY = "(max-width: 767px)";

function isNarrowScreen(): boolean {
  return typeof window !== "undefined" && window.matchMedia(NARROW_QUERY).matches;
}

/**
 * Pick the cover image that suits the screen rather than the film.
 *
 * A film has two artworks of very different shapes: a 2:3 portrait poster and a
 * 16:9 backdrop. The player fills the whole viewport, so which one is the better
 * cover depends entirely on the window: on a phone held upright the backdrop has
 * to be scaled up hard to fill a tall frame, while on a laptop the poster would
 * have to be cropped to a sliver. Both are the same film — this just chooses the
 * one that needs the least cropping — and it re-chooses when the window is
 * resized or the device is rotated.
 */
function useCoverSource(movie: Movie | null): string {
  const [narrow, setNarrow] = useState(isNarrowScreen);

  useEffect(() => {
    const query = window.matchMedia(NARROW_QUERY);
    const onChange = () => setNarrow(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  if (!movie) return "";
  const poster = artworkUrl(movie, "poster");
  const backdrop = artworkUrl(movie, "backdrop");
  return narrow ? poster ?? backdrop ?? "" : backdrop ?? poster ?? "";
}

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
  const { config } = useSite();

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

  // Playback starts on its own, so the frame is never a black rectangle with no
  // explanation: the overlay below covers the wait from opening the page to the
  // first frame actually moving.
  const [ready, setReady] = useState(false);
  const [started, setStarted] = useState(false);
  const [overlayDismissed, setOverlayDismissed] = useState(false);
  /**
   * How long the overlay has been up.
   *
   * The browser reports nothing useful while a progressive MP4 is being
   * buffered — not a percentage, not an estimate — so the overlay cannot show a
   * progress bar. A ticking count is the honest substitute: a large film over a
   * slow link looks exactly like a broken page without it, and "12s" at least
   * says the page is alive and still working.
   */
  const [waitedSec, setWaitedSec] = useState(0);
  // Set only when the browser refused to autoplay with sound and the player
  // restarted muted, which is a state the viewer has to be told about or the
  // film appears to have no audio at all.
  const [soundBlocked, setSoundBlocked] = useState(false);

  // One forced-mute retry per page: a second attempt after a genuine playback
  // failure would only mute the film for no reason.
  const autoPlayRetryRef = useRef(false);
  /**
   * True while the mute in effect was imposed by the browser, not chosen by the
   * viewer. Read by the storage adapter below so that this forced mute is never
   * written to localStorage — otherwise a browser policy would silently become
   * the viewer's saved preference and every later film would open silent.
   */
  const forcedMuteRef = useRef(false);

  // The cover image, chosen for the shape of this screen. A hook, so it has to
  // run above the early returns below.
  const cover = useCoverSource(movie);

  // Where playback should begin, read before the player exists and applied the
  // moment the media will accept a seek. Cleared once it has been honoured.
  const resumeAtRef = useRef<number | null>(null);
  // The last position handed to localStorage. Playback advances continuously,
  // so without this the save would run on every single timeupdate.
  const lastSavedRef = useRef(0);
  const movieIdRef = useRef<number | null>(null);

  /**
   * Whether the loading overlay should be on screen.
   *
   * It covers three waits at once, and each has its own exit: the film has not
   * started (the player has not reported a first moving frame), the viewer has
   * not dismissed it, and the file has not failed outright. Defined up here
   * rather than next to the JSX because the counter below is a hook, and hooks
   * cannot sit after the early returns further down.
   */
  const showLoading = !started && !overlayDismissed && !playbackError;

  // Tick the wait counter for as long as — and only as long as — the overlay is
  // up. Restarted for each film by the reset in the slug effect below.
  useEffect(() => {
    if (!showLoading) return;
    const beganAt = Date.now();
    setWaitedSec(0);
    const id = window.setInterval(
      () => setWaitedSec(Math.round((Date.now() - beganAt) / 1000)),
      1000
    );
    return () => window.clearInterval(id);
  }, [showLoading]);

  // ------------------------------------------------------------- load film
  useEffect(() => {
    if (!slug) return;
    let alive = true;

    // The route component survives a move from one film to the next, so the
    // player's own states are reset here rather than left over from the last
    // film — otherwise the second film would open with no loading overlay and a
    // stale "sound is off" pill.
    setStarted(false);
    setReady(false);
    setOverlayDismissed(false);
    setSoundBlocked(false);
    // A decode failure belongs to the film that caused it, not to the next one:
    // left in place it would suppress the new film's loading overlay and show the
    // old film's error instead.
    setPlaybackError(null);
    setWaitedSec(0);
    autoPlayRetryRef.current = false;
    forcedMuteRef.current = false;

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
        // A mute imposed by the browser's autoplay policy is not a preference;
        // see forcedMuteRef.
        if (forcedMuteRef.current && muted) return;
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
    setReady(true);
    applyResume();
  }, [applyResume]);

  /** The first frame is moving: the loading overlay has done its job. */
  const onPlaying = useCallback(() => {
    setReady(true);
    setStarted(true);
  }, []);

  /**
   * Autoplay is a request, not a promise.
   *
   * Browsers refuse to start an unmuted film on their own until the reader has
   * shown enough interest in the site — Safari on iOS refuses outright, while
   * Chrome allows it once the domain is engaged enough. When that happens the
   * film is started again with the sound off, which is always permitted, and a
   * "tap to unmute" pill is put on screen: the alternative is a still poster
   * that looks like the page simply did not work.
   */
  const onAutoPlayFail = useCallback((detail: { muted: boolean }) => {
    const player = playerRef.current;
    if (!player || autoPlayRetryRef.current) return;
    // Already muted and still refused: this is not a policy refusal, and muting
    // again cannot help.
    if (detail.muted) return;

    autoPlayRetryRef.current = true;
    forcedMuteRef.current = true;
    player.muted = true;
    setSoundBlocked(true);
    void player.play().catch(() => { /* the overlay keeps the play button reachable */ });
  }, []);

  const unmute = useCallback(() => {
    // The viewer has now acted, so the sound setting is theirs to keep again.
    forcedMuteRef.current = false;
    const player = playerRef.current;
    if (player) player.muted = false;
    setSoundBlocked(false);
  }, []);

  /**
   * What the loading overlay does when it is clicked.
   *
   * The overlay is a state, not a wall: clicking it asks for playback from the
   * gesture the browser is waiting for and then gets out of the way, so the
   * ordinary controls are usable even if the source cannot be played at all.
   */
  const startPlayback = useCallback(() => {
    setOverlayDismissed(true);
    const player = playerRef.current;
    if (!player) return;
    void player.play().catch(() => {
      if (autoPlayRetryRef.current) return;
      autoPlayRetryRef.current = true;
      forcedMuteRef.current = true;
      player.muted = true;
      setSoundBlocked(true);
      void player.play().catch(() => {});
    });
  }, []);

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
          <p className="mt-3 text-sm">Loading film…</p>
          <p className="mt-1 font-mono text-[11px] text-ink-faint">Fetching the details and the stream</p>
        </div>
      </div>
    );
  }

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
        poster={cover}
        // The film starts on its own: this page exists to be watched, and it is
        // reached by pressing Play on the film page. Browsers may still refuse
        // an unmuted start (see onAutoPlayFail), in which case playback is
        // retried muted rather than left sitting on a still image.
        autoPlay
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
        // Autoplay needs more than metadata: with `metadata` the picture stays
        // on the poster until the browser decides to fetch the rest, which is
        // exactly the stall the loading overlay below is here to cover. The
        // player only ever requests one file, so this costs nothing extra.
        preload="auto"
        streamType="on-demand"
        keyTarget="document"
        keyShortcuts={KEY_SHORTCUTS}
        storage={storage}
        onCanPlay={onCanPlay}
        onPlaying={onPlaying}
        onAutoPlayFail={onAutoPlayFail}
        onLoadedMetadata={applyResume}
        onTimeUpdate={onTimeUpdate}
        onSeeked={onSeeked}
        onPause={onPause}
        onEnded={onEnded}
        onError={onError}
      >
        <MediaProvider>
          <Poster className="vds-poster" src={cover} alt={movie.title} />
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

                {/*
                  Saving the film from the film itself.

                  It sits inside the player's own chrome rather than over the top
                  of it, so it travels into fullscreen with the picture, and it
                  keeps the film's name — the server names the saved file after
                  the title, not after the route.
                */}
                {config.allowDownloads && (
                  <a
                    href={movieDownloadUrl(movie.id)}
                    download
                    aria-label={`Download ${movie.title}`}
                    title={`Download ${movie.title}`}
                    className="glass pointer-events-auto ml-auto grid h-9 w-9 shrink-0 place-items-center rounded-full text-ink-dim transition hover:text-accent"
                  >
                    <Download className="h-4 w-4" />
                  </a>
                )}
              </div>
            ),
          }}
        />

        {/*
          The wait, made visible.

          Opening a film is never instant: the page fetches the record, the
          player attaches a stream, and the browser buffers enough of it to
          start. Without this the viewer stares at a still poster and cannot tell
          a slow start from a page that has failed. The overlay names the film,
          says what is happening, and — because it is also a button — hands the
          browser the tap it needs if autoplay was refused outright.
        */}
        <AnimatePresence>
          {showLoading && (
            <motion.div
              key="loading"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.25 }}
              role="button"
              tabIndex={0}
              aria-label="Start playback"
              onClick={startPlayback}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  startPlayback();
                }
              }}
              className="absolute inset-0 z-40 grid cursor-pointer place-items-center bg-scrim/70 px-6 text-center backdrop-blur-sm"
            >
              <div className="flex max-w-md flex-col items-center">
                <Loader2 className="h-8 w-8 animate-spin text-accent" />
                <p className="mt-4 font-display text-xl leading-tight text-art-ink sm:text-2xl">
                  {movie.title}
                </p>
                <p className="mt-1.5 font-mono text-[11px] text-art-faint">
                  {ready ? "Starting playback…" : "Loading the film…"}
                </p>

                {/*
                  The wait, explained once it has gone on long enough to look
                  like a fault. Nothing here is a progress bar, because the
                  browser genuinely does not expose one for a progressive MP4
                  before playback begins; the film's own size is the fact that
                  actually explains the delay.
                */}
                {waitedSec >= 5 && (
                  <div className="mt-3 max-w-xs space-y-1 text-[12px] leading-relaxed text-art-dim">
                    <p>Still working — {waitedSec}s.</p>
                    <p>
                      {movie.file_bytes
                        ? `This film is ${(movie.file_bytes / 1e9).toFixed(2)} GB and starts once the browser has buffered enough of it.`
                        : "This film starts once the browser has buffered enough of it."}
                    </p>
                    <p>Tap anywhere to ask it to start now.</p>
                  </div>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/*
          The browser refused to start the film with sound, so it was started
          muted. Said plainly, with the fix one tap away — silent playback with
          no explanation reads as a broken film.
        */}
        <AnimatePresence>
          {soundBlocked && (
            <motion.button
              key="sound-blocked"
              type="button"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 12 }}
              onClick={unmute}
              className="glass accent-glow absolute bottom-24 left-1/2 z-40 inline-flex -translate-x-1/2 items-center gap-2 rounded-full px-5 py-2.5 text-[13px] text-ink"
            >
              <VolumeX className="h-4 w-4 text-accent" />
              Playing muted — tap for sound
            </motion.button>
          )}
        </AnimatePresence>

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
          <div className="absolute inset-0 z-50 grid place-items-center bg-scrim/85 px-6 backdrop-blur-sm">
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
                  className="rounded-full bg-gradient-to-r from-accent to-accent-2 px-5 py-2 text-[13px] font-semibold text-on-accent"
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
