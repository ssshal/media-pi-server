/**
 * Reading the app's own failure surfaces off the page.
 *
 * The site has four distinct things that can be on screen when the flow breaks,
 * and telling them apart is most of the diagnosis:
 *
 *   1. ErrorState        — the app's own API-error card. Rendered by Detail and
 *                          Watch when `api.movie(slug)` rejects, and the text is
 *                          the server's message verbatim (so a 429 reads
 *                          "Too Many Requests").
 *   2. NotFound          — the router's unmatched-route page.
 *   3. Player error      — the player's "Cannot play this film" overlay. This is
 *                          a media problem, NOT a routing or API problem, and
 *                          conflating the two would send the whole investigation
 *                          the wrong way.
 *   4. Blank / crashed   — an empty React root, or the router's own error
 *                          boundary ("Something went wrong!" with a bang).
 *
 * Everything is read by text content rather than CSS class names, because the
 * classes are Tailwind utility soup and the strings are what a viewer actually
 * sees and reports.
 */

const PROBE = `(() => {
  const text = (el) => (el && el.textContent ? el.textContent.replace(/\\s+/g, " ").trim() : "");
  const nodes = Array.from(document.querySelectorAll("h1,h2,h3,h4,p,span,div,button,a"));
  const root = document.getElementById("root");

  // ---- 1. the app's API-error card -------------------------------------
  const errHeading = nodes.find((el) => el.tagName === "H3" && /^Something went wrong$/i.test(text(el)));
  let errorState = null;
  if (errHeading) {
    const wrap = errHeading.parentElement;
    const paragraphs = wrap ? Array.from(wrap.querySelectorAll("p")).map(text) : [];
    errorState = {
      heading: text(errHeading),
      message: paragraphs[0] || null,
      hint: paragraphs[1] || null,
    };
  }

  // ---- 2. the router's unmatched-route page ----------------------------
  const notFoundHeading = nodes.find((el) => /^This reel is missing$/i.test(text(el)));

  // ---- 3. the player's own overlay -------------------------------------
  const playerErrorHeading = nodes.find((el) => /^Cannot play this film$/i.test(text(el)));

  // ---- 4. the router's / React's error boundary ------------------------
  const boundary = nodes.find((el) => /something went wrong!?/i.test(text(el)) && !errorState);

  const video = document.querySelector("video");
  let videoState = null;
  if (video) {
    videoState = {
      currentTime: Number.isFinite(video.currentTime) ? video.currentTime : null,
      duration: Number.isFinite(video.duration) ? video.duration : null,
      paused: video.paused,
      ended: video.ended,
      readyState: video.readyState,
      networkState: video.networkState,
      src: video.currentSrc || video.src || null,
      error: video.error ? { code: video.error.code, message: video.error.message || null } : null,
    };
  }

  const bodyText = document.body ? document.body.innerText.replace(/\\n{2,}/g, "\\n").trim() : "";
  const h1 = document.querySelector("h1");

  // "Blank" has to mean the app really failed to render, not merely "this page
  // is terse". A player mid-playback with its overlay dismissed, or a page
  // caught between two route transitions, has very little text — calling either
  // one blank would invent failures that are not there.
  const noApp = !root || root.childElementCount === 0;
  const sparse = bodyText.length < 15;
  const blank = noApp || (sparse && !video);

  return {
    url: location.href,
    pathname: location.pathname,
    search: location.search,
    title: document.title,
    h1: h1 ? text(h1) : null,
    rootChildren: root ? root.childElementCount : -1,
    rootHtmlLength: root ? root.innerHTML.length : 0,
    bodyTextLength: bodyText.length,
    noApp,
    sparse,
    blank,
    errorState,
    notFound: Boolean(notFoundHeading),
    playerError: playerErrorHeading ? { heading: text(playerErrorHeading) } : null,
    boundary: boundary ? { text: text(boundary).slice(0, 300) } : null,
    hasVideo: Boolean(video),
    videoState,
    playOverlay: nodes.some((el) => el.getAttribute && el.getAttribute("aria-label") === "Start playback"),
    movieLinks: document.querySelectorAll('a[href^="/movie/"]').length,
    watchLinks: document.querySelectorAll('a[href^="/watch/"]').length,
    bodyText: bodyText.slice(0, 2500),
  };
})()`;

/** A one-word verdict for the page's state, used for the per-step log line. */
export function classify(snapshot) {
  if (!snapshot) return "unknown";
  if (snapshot.errorState) return "API-ERROR-PAGE";
  if (snapshot.boundary) return "RENDER-ERROR-BOUNDARY";
  if (snapshot.notFound) return "NOT-FOUND-PAGE";
  if (snapshot.playerError) return "PLAYER-ERROR-OVERLAY";
  if (snapshot.blank) return "BLANK-PAGE";
  if (snapshot.probeFailed) return "PROBE-FAILED";
  return "ok";
}

/**
 * Read the page.
 *
 * A probe failure is deliberately NOT reported as a blank page. Evaluation can
 * fail harmlessly while the main thread is busy or a navigation is in flight,
 * and treating that as "the app crashed" would manufacture exactly the
 * intermittent failure this harness is supposed to be measuring. It is still
 * surfaced, as `probeFailed`, so it can never hide silently.
 */
export async function snapshot(page) {
  try {
    const value = await page.eval(PROBE);
    if (!value || typeof value !== "object") {
      return { url: null, pathname: null, probeFailed: `probe returned ${JSON.stringify(value)}`, blank: false };
    }
    return value;
  } catch (err) {
    return {
      url: null,
      pathname: null,
      probeFailed: err.message,
      blank: false,
      errorState: null,
      notFound: false,
      playerError: null,
      boundary: null,
      hasVideo: false,
      videoState: null,
      bodyText: ""
    };
  }
}

/**
 * True when the page shows anything a viewer would call "an error page".
 *
 * The player's "Cannot play this film" overlay is deliberately excluded: it is a
 * codec/stream problem on the player route, not the broken page the report is
 * about, and mixing it in would drown the signal.
 */
export function isErrorPage(snapshot) {
  return Boolean(snapshot?.errorState || snapshot?.boundary || snapshot?.notFound || snapshot?.blank);
}

/**
 * A one-line description of what actually tripped, so a reported failure can
 * never be ambiguous about which surface it came from.
 */
export function problemOf(snapshot) {
  if (!snapshot) return null;
  if (snapshot.errorState) return "api-error-card";
  if (snapshot.boundary) return "render-error-boundary";
  if (snapshot.notFound) return "unmatched-route";
  if (snapshot.blank) return snapshot.noApp ? "empty-react-root" : "no-visible-content";
  return null;
}

/** A compact, human-readable reason string for a failing snapshot. */
export function describeFailure(snapshot) {
  if (!snapshot) return "no snapshot";
  if (snapshot.probeFailed) return `page probe failed: ${snapshot.probeFailed}`;
  if (snapshot.errorState) {
    return `error card: "${snapshot.errorState.message ?? "(no message)"}"` +
      (snapshot.errorState.hint ? ` (hint: ${snapshot.errorState.hint})` : "");
  }
  if (snapshot.boundary) return `error boundary: ${snapshot.boundary.text}`;
  if (snapshot.notFound) return "unmatched-route page (\"This reel is missing\")";
  if (snapshot.blank) {
    return snapshot.noApp
      ? `empty React root — the app did not render (root children=${snapshot.rootChildren})`
      : `no visible content (root children=${snapshot.rootChildren}, text=${snapshot.bodyTextLength} chars, no video)`;
  }
  return "ok";
}
