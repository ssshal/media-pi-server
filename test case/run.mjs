#!/usr/bin/env node
/**
 * The reported scenario, run N times in a real browser.
 *
 * The flow under test, exactly as it was described:
 *
 *   1. land somewhere (the lobby, or the film list)
 *   2. open a film's detail page
 *   3. press Play and watch for a while
 *   4. press Back — once, or twice — and see whether an error page appears
 *
 * What makes this worth automating rather than eyeballing: the report is
 * explicitly intermittent ("some time, not everytime") and explicitly about
 * *after watching*. So the harness keeps one browser session for the whole run
 * and never resets between iterations beyond reloading the entry route, which
 * means anything that accumulates across a watch cycle — rate-limit budget,
 * localStorage progress, player state — accumulates here too.
 *
 * Usage:
 *   node "test case/run.mjs" --iterations=20
 *   node "test case/run.mjs" --iterations=30 --mode=during --watch-seconds=10
 *
 * See README.md for every option.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import { Browser } from "./lib/browser.mjs";
import { snapshot, classify, isErrorPage, describeFailure, problemOf } from "./lib/observe.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ----------------------------------------------------------------- options

const argv = process.argv.slice(2);

const MODES = ["during", "after-end", "mixed"];
const ENTRIES = ["home", "browse", "mixed"];

const HELP = `
Amber Cinema — "watch then go back" scenario.

  node "test case/run.mjs" [options]

Options (both --name=value and --name value are accepted):
  --base <url>              site to test            (default http://entertainment.local)
  --iterations <n>          how many cycles         (default 20)
  --mode <m>                during | after-end | mixed   (default mixed)
  --entry <e>               home | browse | mixed        (default mixed)
  --watch-seconds <n>       seconds of playback per cycle (default 8)
  --backs <n>               back presses per cycle  (default 2)
  --cooldown <ms>           pause between cycles    (default 0)
  --start-after <ms>        settle time after the warm-up load (default 2000)
  --playback-timeout <ms>   how long to wait for the media clock (default 25000)
  --movie-limit <n>         films to fetch from /api/movies (default 50, max 100)
  --headful                 show the browser instead of running headless
  --keep-profile            keep the throwaway Chrome profile for inspection
  --out <dir>               report directory      (default reports/run-<timestamp>)
  --server-logs             also fetch the Pi's docker logs for the run window
  --ssh-host <host>         Pi host for --server-logs  (default entertainment.local)
  --ssh-user <user>         Pi user for --server-logs  (default sss)
  --ssh-key <path>          key for --server-logs      (default ~/.ssh/pi_ed25519)
  --help                    this text

Every option, and what the report means, is explained in README.md next to this
file. A run exits 0 when no error page was seen, 1 when the harness itself
failed, and 2 on a bad option.
`;

if (argv.includes("--help") || argv.includes("-h")) {
  process.stdout.write(HELP);
  process.exit(0);
}

/**
 * Read one option.
 *
 * The bare form is the common typo, so `--headful --iterations=3` must not read
 * `--iterations=3` as the value of `--headful`: a next token that starts with
 * `--` is never swallowed, and the caller sees `true` for a switch instead.
 */
function arg(name, fallback) {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === `--${name}`) {
      const next = argv[i + 1];
      return next === undefined || next.startsWith("--") ? true : next;
    }
    if (a.startsWith(`--${name}=`)) return a.slice(name.length + 3);
  }
  return fallback;
}

/** A number option. A switch given where a number was expected falls back. */
const num = (name, fallback) => {
  const raw = arg(name, fallback);
  if (typeof raw === "boolean") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
};

const bool = (name, fallback = false) => {
  const raw = arg(name, fallback);
  if (typeof raw === "boolean") return raw;
  return !/^(0|false|no|off)$/i.test(String(raw));
};

const OPTIONS = {
  base: String(arg("base", "http://entertainment.local")).replace(/\/$/, ""),
  iterations: num("iterations", 20),
  mode: String(arg("mode", "mixed")), // during | after-end | mixed
  entry: String(arg("entry", "mixed")), // home | browse | mixed
  watchSeconds: num("watch-seconds", 8),
  backPresses: num("backs", 2),
  cooldownMs: num("cooldown", 0),
  startAfterMs: num("start-after", 2000),
  playbackTimeoutMs: num("playback-timeout", 25000),
  headful: bool("headful"),
  keepProfile: bool("keep-profile"),
  serverLogs: bool("server-logs"),
  sshHost: String(arg("ssh-host", "entertainment.local")),
  sshUser: String(arg("ssh-user", "sss")),
  sshKey: String(arg("ssh-key", `${process.env.HOME}/.ssh/pi_ed25519`)),
  out: arg("out", null),
  movieLimit: num("movie-limit", 50)
};

/**
 * Refuse a run that cannot mean what the operator intended.
 *
 * A typo'd `--mode=druing` or `--iterations=0` would otherwise produce a report
 * that looks fine and tests the wrong thing, which is the worst outcome for a
 * bug that only shows up occasionally.
 */
function optionProblems(o) {
  const problems = [];
  if (!Number.isInteger(o.iterations) || o.iterations < 1) problems.push(`--iterations must be a whole number of 1 or more (got ${o.iterations})`);
  if (!Number.isFinite(o.watchSeconds) || o.watchSeconds < 0) problems.push(`--watch-seconds must be 0 or more (got ${o.watchSeconds})`);
  if (!Number.isInteger(o.backPresses) || o.backPresses < 1) problems.push(`--backs must be a whole number of 1 or more (got ${o.backPresses})`);
  if (!Number.isFinite(o.cooldownMs) || o.cooldownMs < 0) problems.push(`--cooldown must be 0 or more ms (got ${o.cooldownMs})`);
  if (!Number.isFinite(o.playbackTimeoutMs) || o.playbackTimeoutMs < 1000) problems.push(`--playback-timeout must be at least 1000ms (got ${o.playbackTimeoutMs})`);
  if (!Number.isFinite(o.movieLimit) || o.movieLimit < 1) problems.push(`--movie-limit must be 1 or more (got ${o.movieLimit})`);
  if (!MODES.includes(o.mode)) problems.push(`--mode must be one of ${MODES.join(", ")} (got ${o.mode})`);
  if (!ENTRIES.includes(o.entry)) problems.push(`--entry must be one of ${ENTRIES.join(", ")} (got ${o.entry})`);
  if (!/^https?:\/\//i.test(o.base)) problems.push(`--base must be an http(s) URL (got ${o.base})`);
  if (o.serverLogs && !o.sshKey) problems.push("--server-logs needs --ssh-key");
  return problems;
}

const problems = optionProblems(OPTIONS);
if (problems.length) {
  process.stderr.write(`\n${problems.map((p) => `  - ${p}`).join("\n")}\n\nRun with --help to see every option.\n\n`);
  process.exit(2);
}

const runId = new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);
const OUT_DIR = path.resolve(HERE, String(OPTIONS.out ?? path.join("reports", `run-${runId}`)));
const FAIL_DIR = path.join(OUT_DIR, "failures");

// ------------------------------------------------------------------- logger

const C = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  cyan: (s) => `\x1b[36m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`
};

function log(message) {
  process.stdout.write(message + "\n");
}

// ---------------------------------------------------------------- recorder

/** A header by name, whatever case the server chose — HTTP/2 lower-cases, HTTP/1.1 may not. */
function header(headers, name) {
  if (!headers) return null;
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return null;
}

/**
 * Everything the browser tells us, kept in one timestamped stream and sliced per
 * iteration. Network events are joined by requestId so a response or a failure
 * can be attributed to the URL that caused it.
 */
class Recorder {
  constructor(conn, sessionId, base) {
    this.conn = conn;
    this.base = base;
    this.events = [];
    this.byRequestId = new Map();
    this.console = [];
    this.exceptions = [];
    this.rateLimitMin = null;
    this.rateLimitLimit = null;
    this.bodiesInFlight = new Set();

    conn.on("Network.requestWillBeSent", (params, sid) => {
      if (sid !== sessionId) return;

      // The initiator stack is what turns "something requested the film again"
      // into "the Detail page's load effect requested the film again".
      const stack = params.initiator?.stack?.callFrames ?? [];
      const record = {
        requestId: params.requestId,
        url: params.request?.url ?? "",
        method: params.request?.method ?? "GET",
        type: params.type ?? "Other",
        t: Date.now(),
        status: null,
        failure: null,
        rlRemaining: null,
        initiator: params.initiator?.type ?? null,
        initiatorAt: stack.length
          ? stack
              .slice(0, 4)
              .map((f) => `${f.functionName || "(anon)"} @ ${(f.url || "").split("/").pop()}:${f.lineNumber}`)
              .join(" <- ")
          : null,
        durationMs: null
      };
      this.byRequestId.set(params.requestId, record);
      this.events.push({ t: record.t, kind: "request", record });
    });

    conn.on("Network.loadingFinished", (params, sid) => {
      if (sid !== sessionId) return;
      const record = this.byRequestId.get(params.requestId);
      if (!record) return;
      // How long the Pi actually took to answer — the number that matters when
      // asking whether a slow server is what makes the failure intermittent.
      record.durationMs = Date.now() - record.t;
      record.endT = Date.now();
      record.encodedDataLength = params.encodedDataLength ?? null;
    });

    conn.on("Network.responseReceived", (params, sid) => {
      if (sid !== sessionId) return;
      const record = this.byRequestId.get(params.requestId);
      if (!record) return;
      record.status = params.response?.status ?? null;
      record.endT = Date.now();
      record.mimeType = params.response?.mimeType ?? null;
      record.fromDiskCache = Boolean(params.response?.fromDiskCache);
      const headers = params.response?.headers ?? {};

      // The rate-limit headers are the whole reason this recorder exists. The
      // server allows 600 requests a minute globally (server/index.ts), and the
      // working theory for the intermittent error page is that one watch cycle
      // spends enough of that budget that a later navigation is refused — so the
      // floor reached, and how long until the budget refills, both matter.
      const remaining = header(headers, "x-ratelimit-remaining");
      if (remaining != null) {
        record.rlRemaining = Number(remaining);
        if (Number.isFinite(record.rlRemaining)) {
          this.rateLimitMin = this.rateLimitMin == null ? record.rlRemaining : Math.min(this.rateLimitMin, record.rlRemaining);
        }
      }
      const limit = header(headers, "x-ratelimit-limit");
      if (limit != null && Number.isFinite(Number(limit))) this.rateLimitLimit = Number(limit);
      const reset = header(headers, "x-ratelimit-reset");
      if (reset != null) record.rlReset = String(reset);
      const retryAfter = header(headers, "retry-after");
      if (retryAfter != null) record.retryAfter = String(retryAfter);

      this.events.push({ t: Date.now(), kind: "response", record });

      // A failing API call is worth one extra round trip, because the response
      // *body* is what separates "the server refused this" from "the server
      // broke": a 429 says so in words, and those words are what the viewer
      // reads off the error card.
      if (record.url.includes("/api/") && record.status != null && record.status >= 400) {
        this.captureBody(record, params.requestId, sid);
      }
    });

    conn.on("Network.loadingFailed", (params, sid) => {
      if (sid !== sessionId) return;
      const record = this.byRequestId.get(params.requestId);
      if (!record) return;
      record.failure = { errorText: params.errorText ?? "unknown", canceled: Boolean(params.canceled) };
      record.endT = Date.now();
      this.events.push({ t: Date.now(), kind: "failure", record });
    });

    conn.on("Runtime.consoleAPICalled", (params, sid) => {
      if (sid !== sessionId) return;
      const text = (params.args ?? [])
        .map((a) => a.value ?? a.description ?? a.unserializableValue ?? `[${a.type}]`)
        .join(" ");
      this.console.push({ t: Date.now(), level: params.type, text: text.slice(0, 4000) });
    });

    conn.on("Runtime.exceptionThrown", (params, sid) => {
      if (sid !== sessionId) return;
      const d = params.exceptionDetails ?? {};
      this.exceptions.push({
        t: Date.now(),
        text: d.exception?.description ?? d.text ?? "unknown exception",
        url: d.url ?? null,
        line: d.lineNumber ?? null
      });
    });

    conn.on("Log.entryAdded", (params, sid) => {
      if (sid !== sessionId) return;
      const e = params.entry ?? {};
      if (e.level === "error" || e.level === "warning") {
        this.console.push({ t: Date.now(), level: `log:${e.level}`, text: `${e.text ?? ""} ${e.url ?? ""}`.slice(0, 4000) });
      }
    });
  }

  /**
   * Fetch a failing response's body, off the event path.
   *
   * `Network.getResponseBody` is asynchronous and the event that tells us a
   * response arrived is not, so the fetch is started here and awaited in
   * `slice()`, where the iteration's evidence is assembled. The 2 kB cap is
   * deliberate: a Fastify error reply is a few dozen bytes, and anything larger
   * is an HTML error page whose first lines already say what it is.
   */
  captureBody(record, requestId, sessionId) {
    const task = (async () => {
      try {
        const { body, base64Encoded } = await this.conn.send(
          "Network.getResponseBody",
          { requestId },
          sessionId,
          { timeoutMs: 5000 }
        );
        const text = base64Encoded ? Buffer.from(String(body), "base64").toString("utf8") : String(body ?? "");
        record.body = text.slice(0, 2000);
      } catch (err) {
        // A body can be gone by the time we ask (evicted, or served from cache);
        // that is not a reason to lose the failure itself.
        record.bodyError = err.message;
      }
    })();
    this.bodiesInFlight.add(task);
    task.finally(() => this.bodiesInFlight.delete(task));
  }

  /** Start a slice. Everything recorded from now on belongs to this iteration. */
  mark() {
    return Date.now();
  }

  /** Everything recorded since `since`, summarised. */
  async slice(since) {
    // A body fetch started moments ago may still be in flight. Waiting here
    // costs nothing and is the difference between a report that names the reason
    // and one that only names the status code.
    if (this.bodiesInFlight.size) await Promise.allSettled([...this.bodiesInFlight]);

    // A request belongs to this iteration if it started in it *or* finished in
    // it: the call that is in flight at the moment of a failure is usually the
    // interesting one, and filtering on start time alone would drop it.
    const requests = [...this.byRequestId.values()].filter((r) => r.t >= since || (r.endT ?? r.t) >= since);
    const byStatus = {};
    const apiRequests = [];
    const aborted = [];
    let rlRemaining = null;

    for (const r of requests) {
      const key = r.status != null ? String(r.status) : r.failure ? "aborted/failed" : "no-response";
      byStatus[key] = (byStatus[key] ?? 0) + 1;

      if (r.url.includes("/api/")) {
        apiRequests.push({
          url: r.url.replace(this.base, ""),
          method: r.method,
          status: r.status,
          failure: r.failure?.errorText ?? null,
          rlRemaining: r.rlRemaining,
          rlReset: r.rlReset ?? null,
          retryAfter: r.retryAfter ?? null,
          body: r.body ?? null,
          bodyError: r.bodyError ?? null,
          durationMs: r.durationMs,
          initiator: r.initiatorAt ?? r.initiator
        });
      }
      if (r.failure) {
        aborted.push({ url: r.url.replace(this.base, ""), errorText: r.failure.errorText, canceled: r.failure.canceled });
      }
      if (r.rlRemaining != null) rlRemaining = r.rlRemaining;
    }

    return {
      requestCount: requests.length,
      byStatus,
      apiRequests,
      aborted,
      rateLimitRemainingAfter: rlRemaining,
      consoleErrors: this.console.filter((c) => c.t >= since && /error|assert/i.test(c.level)),
      exceptions: this.exceptions.filter((e) => e.t >= since)
    };
  }
}

// -------------------------------------------------------------- page helpers

/** A real mouse click at the element's centre — a real user gesture, not `.click()`. */
async function realClick(page, findExpression) {
  const rect = await page.eval(`(() => {
    const el = ${findExpression};
    if (!el) return null;
    el.scrollIntoView({ block: "center", inline: "center" });
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return { x: r.x, y: r.y, width: r.width, height: r.height, text: (el.textContent || "").trim().slice(0, 60), href: el.getAttribute("href") };
  })()`);

  if (!rect) return null;

  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", clickCount: 0 });
  await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  return rect;
}

/**
 * An expression yielding the n-th distinct visible film link on the page.
 *
 * Links are de-duplicated by href first, because a card normally renders the
 * poster and the title as two anchors to the same film; counting them apart
 * would silently make "the third film" mean the second one. The index is taken
 * modulo however many films are present, so counting upwards walks the library
 * and never falls off the end.
 *
 * Varying the film matters: always opening the first one would test a single
 * file's codec, size and disk locality, and would quietly warm the same pages
 * of the same file on every pass.
 */
function movieLinkAt(index) {
  return `(() => {
    const seen = new Set();
    const links = [];
    for (const a of document.querySelectorAll('a[href^="/movie/"]')) {
      const r = a.getBoundingClientRect();
      if (r.width <= 4 || r.height <= 4) continue;
      const href = a.getAttribute("href");
      if (seen.has(href)) continue;
      seen.add(href);
      links.push(a);
    }
    return links[${index} % Math.max(links.length, 1)] ?? null;
  })()`;
}

/** The detail page's Play / Resume button. */
const PLAY_LINK = `[...document.querySelectorAll('a[href^="/watch/"]')].find((a) => { const r = a.getBoundingClientRect(); return r.width > 4 && r.height > 4; }) || document.querySelector('a[href^="/watch/"]')`;

async function waitForApp(page, { timeoutMs = 20000 } = {}) {
  await page.waitFor(
    `(() => { const r = document.getElementById("root"); return r && r.childElementCount > 0 && document.body.innerText.trim().length > 10; })()`,
    { timeoutMs, label: "app to render" }
  );
}

/**
 * Wait for the film to actually be playing.
 *
 * "Playing" means the media clock is moving, which is the only signal that
 * proves the stream request went out — which is the traffic this whole
 * investigation is about. A player that mounted but never opened a stream would
 * otherwise look like a success.
 */
async function waitForPlayback(page, { timeoutMs }) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const s = await snapshot(page);
    if (s.playerError) return { started: false, reason: "player-error-overlay", snapshot: s };
    if (s.errorState || s.blank || s.boundary) return { started: false, reason: "error-page", snapshot: s };
    const v = s.videoState;
    if (v?.error) return { started: false, reason: `media-error-code-${v.error.code}`, snapshot: s };
    if (v && v.currentTime != null && v.currentTime > 0.4) {
      return { started: true, currentTime: v.currentTime, snapshot: s };
    }
    await sleep(200);
  }
  return { started: false, reason: "playback-timeout", snapshot: await snapshot(page) };
}

/** Let the film run until the media clock has advanced by `seconds`. */
async function watchFor(page, seconds) {
  const start = await page.eval(`(() => { const v = document.querySelector("video"); return v ? v.currentTime : null; })()`);
  if (start == null) return { advanced: 0, reason: "no video element" };

  const deadline = Date.now() + (seconds + 25) * 1000;
  let last = start;
  while (Date.now() < deadline) {
    const now = await page.eval(`(() => { const v = document.querySelector("video"); return v ? v.currentTime : null; })()`);
    if (now == null) return { advanced: last - start, reason: "video element disappeared" };
    last = now;
    if (now - start >= seconds) return { advanced: now - start, reason: "watched" };
    const s = await snapshot(page);
    if (s.playerError) return { advanced: now - start, reason: "player-error-overlay", snapshot: s };
    // The player being swapped out for the app's error card mid-playback is a
    // real symptom, so it is reported with its snapshot for inspection.
    if (isErrorPage(s)) return { advanced: now - start, reason: "error-page", snapshot: s };
    await sleep(250);
  }
  return { advanced: last - start, reason: "watch-timeout", snapshot: await snapshot(page) };
}

/**
 * Jump close to the end so `ended` can actually fire.
 *
 * Waiting out a real 2-hour film is not possible in a test, but the `ended` path
 * is a genuinely different code path — it is the one that writes progress with
 * `completed: true`, which is what turns the detail page's button from "Resume"
 * back into "Play". So this mode simulates *having finished the film* rather
 * than *having watched it for a long time*, and it is labelled as such.
 */
async function watchToEnd(page, { tailSeconds = 6, timeoutMs = 30000 } = {}) {
  const set = await page.eval(`(() => {
    const v = document.querySelector("video");
    if (!v || !Number.isFinite(v.duration) || v.duration <= 0) return null;
    v.currentTime = Math.max(0, v.duration - ${tailSeconds});
    return { duration: v.duration, seekedTo: v.currentTime };
  })()`);
  if (!set) return { ended: false, reason: "no duration yet" };

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await page.eval(
      `(() => { const v = document.querySelector("video"); return v ? { ended: v.ended, t: v.currentTime, d: v.duration } : null; })()`
    );
    if (state?.ended) return { ended: true, ...set };
    if (!state) {
      // The player is gone. Either the page broke or it navigated; either way
      // the snapshot says which, and it is worth keeping.
      const s = await snapshot(page);
      if (isErrorPage(s)) return { ended: false, reason: "error-page", snapshot: s };
    }
    await sleep(250);
  }
  return { ended: false, reason: "did not reach the end in time", ...set };
}

// --------------------------------------------------------------- server logs

function piTime(sshHost, sshUser, sshKey) {
  const res = spawnSync("ssh", ["-i", sshKey, "-o", "ConnectTimeout=10", "-o", "BatchMode=yes", `${sshUser}@${sshHost}`, "date -Is"], {
    encoding: "utf8"
  });
  if (res.status !== 0) return null;
  return res.stdout.trim();
}

function fetchServerLogs(sshHost, sshUser, sshKey, since, outFile) {
  const res = spawnSync(
    "ssh",
    ["-i", sshKey, "-o", "ConnectTimeout=10", "-o", "BatchMode=yes", `${sshUser}@${sshHost}`, `docker logs amber-cinema --since ${since}`],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
  );
  if (res.status !== 0) return { ok: false, error: res.stderr?.slice(0, 500) ?? "ssh failed" };
  fs.writeFileSync(outFile, res.stdout);
  return { ok: true, bytes: res.stdout.length };
}

// ----------------------------------------------------------------- the run

async function main() {
  fs.mkdirSync(FAIL_DIR, { recursive: true });

  log(C.bold(`\nAmber Cinema — "watch then go back" scenario`));
  log(C.dim(`target      ${OPTIONS.base}`));
  log(C.dim(`iterations  ${OPTIONS.iterations}   mode=${OPTIONS.mode}   entry=${OPTIONS.entry}`));
  log(C.dim(`watch       ${OPTIONS.watchSeconds}s   back presses=${OPTIONS.backPresses}   cooldown=${OPTIONS.cooldownMs}ms`));
  log(C.dim(`output      ${OUT_DIR}\n`));

  // --- the film list, fetched once so the harness does not spend the very
  //     rate-limit budget it is trying to measure.
  const listRes = await fetch(`${OPTIONS.base}/api/movies?limit=${OPTIONS.movieLimit}`);
  if (!listRes.ok) throw new Error(`GET /api/movies -> ${listRes.status} ${listRes.statusText}`);
  const list = await listRes.json();
  const movies = (list.movies ?? []).filter((m) => m.status === "published");
  if (!movies.length) throw new Error("no published films to test with");
  log(C.dim(`films       ${movies.length} available\n`));

  let piStart = null;
  if (OPTIONS.serverLogs) {
    piStart = piTime(OPTIONS.sshHost, OPTIONS.sshUser, OPTIONS.sshKey);
    log(piStart ? C.dim(`pi clock    ${piStart}\n`) : C.yellow("pi clock unavailable — server logs will be skipped\n"));
  }

  const browser = await Browser.launch({ headful: OPTIONS.headful });
  const page = await browser.newPage();
  const recorder = new Recorder(browser.conn, page.sessionId, OPTIONS.base);

  const results = [];
  const startedAt = Date.now();

  try {
    // A first, unhurried warm-up load so the bundle and artwork are cached and
    // iteration 1 is not measuring cold-start cost.
    await page.send("Page.navigate", { url: `${OPTIONS.base}/` });
    await waitForApp(page);
    await sleep(OPTIONS.startAfterMs);

    for (let i = 1; i <= OPTIONS.iterations; i++) {
      const mode = OPTIONS.mode === "mixed" ? (i % 2 === 0 ? "after-end" : "during") : OPTIONS.mode;
      const entryRoute = OPTIONS.entry === "mixed" ? (i % 2 === 0 ? "/browse" : "/") : OPTIONS.entry === "browse" ? "/browse" : "/";
      const movie = movies[(i - 1) % movies.length];
      // Which film actually gets opened. It is a different film on each pass,
      // so a failure that only ever happens on one file cannot hide inside a
      // run that always opened the same one.
      const filmIndex = i - 1;

      const result = {
        iteration: i,
        mode,
        entryRoute,
        plannedFilm: { id: movie.id, slug: movie.slug, title: movie.title },
        film: null,
        steps: [],
        failure: null,
        // Reasons this cycle did not measure what it was supposed to. A cycle
        // where playback never started, or the player vanished without an error
        // page, is NOT a pass — it is a cycle that proved nothing, and it must
        // not be counted as evidence that the bug is absent.
        warnings: [],
        startedAt: new Date().toISOString()
      };

      // The routes this cycle really visited, in order (see the back-press step).
      const visited = [];

      log(C.bold(`\n[${i}/${OPTIONS.iterations}]`) + ` ${C.dim(`entry=${entryRoute} mode=${mode} film#${filmIndex}`)}`);

      const since = recorder.mark();
      const iterStart = Date.now();

      /**
       * Run one step and keep its outcome.
       *
       * `ok` is only ever *narrowed* here: a step that decided it failed keeps
       * its verdict, and a step that said nothing about it is treated as having
       * succeeded (the step would otherwise have thrown). Anything else would
       * make every step in the report look clean, which is exactly the wrong
       * thing to hand to someone debugging an intermittent failure.
       */
      const step = async (name, fn) => {
        const t0 = Date.now();
        const entry = { name, ok: null, ms: 0, t0 };
        try {
          const value = await fn(entry);
          if (entry.ok === null) entry.ok = true;
          if (value && typeof value === "object") Object.assign(entry, value);
        } catch (err) {
          entry.ok = false;
          entry.error = err.message;
        }
        entry.ms = Date.now() - t0;
        // Wall-clock bounds, so every captured request can be attributed to the
        // step that caused it rather than merely to the iteration as a whole.
        entry.t1 = Date.now();
        result.steps.push(entry);

        const verdict = entry.verdict ? ` ${verdictColor(entry.verdict)}` : "";
        log(`   ${entry.ok ? C.green("·") : C.red("x")} ${name.padEnd(18)} ${C.dim(`${entry.ms}ms`)}${verdict}${entry.error ? C.red(` — ${entry.error}`) : ""}`);
        return entry;
      };

      /**
       * Record the first failure of an iteration, with a screenshot.
       *
       * Only the first is kept: once the page is broken, everything downstream
       * is noise, and the interesting evidence is what was on screen at the
       * moment it broke.
       */
      const captureFailure = async (label, s, expectPathPrefix) => {
        if (result.failure) return;
        result.failure = {
          at: label,
          verdict: classify(s),
          problem: problemOf(s),
          described: describeFailure(s),
          expectedPath: expectPathPrefix ?? "(not asserted)",
          actualPath: s.pathname,
          snapshot: s
        };
        try {
          const shot = await page.send("Page.captureScreenshot", { format: "png" });
          const file = path.join(FAIL_DIR, `iter-${String(i).padStart(2, "0")}-${label}.png`);
          fs.writeFileSync(file, Buffer.from(shot.data, "base64"));
          result.failure.screenshot = path.relative(OUT_DIR, file);
        } catch {
          /* a screenshot is a nice-to-have, never a reason to fail the run */
        }
      };

      /** Snapshot + classify, and record a failure the first time one appears. */
      const observe = async (label, expectPathPrefix) => {
        const s = await snapshot(page);
        const verdict = classify(s);
        const failed = isErrorPage(s);
        if (failed) await captureFailure(label, s, expectPathPrefix);
        return { verdict, failed, snapshot: s };
      };

      try {
        // ---- 1. land somewhere ------------------------------------------
        await step("goto-entry", async (entry) => {
          await page.send("Page.navigate", { url: `${OPTIONS.base}${entryRoute}` });
          await waitForApp(page);
          const s = await snapshot(page);
          entry.verdict = classify(s);
          entry.url = s.pathname;
          entry.ok = !isErrorPage(s);
          visited.push(s.pathname || entryRoute);
        });

        // ---- 2. open the film's detail page ------------------------------
        await step("open-detail", async (entry) => {
          const clicked = await realClick(page, movieLinkAt(filmIndex));
          if (!clicked) throw new Error("no film link on the entry page");
          entry.clickedHref = clicked.href;
          // The film actually opened, read back from the URL rather than
          // assumed — the log then says what was tested, not what was planned.
          result.film = { slug: String(clicked.href).replace("/movie/", ""), href: clicked.href };
          await page.waitForPath("/movie/", { timeoutMs: 15000 });
          await page.waitFor(`document.querySelectorAll('a[href^="/watch/"]').length > 0 || document.body.innerText.includes("Something went wrong")`, {
            timeoutMs: 15000,
            label: "detail page to load"
          });
          const { verdict, failed } = await observe("detail", "/movie/");
          entry.verdict = verdict;
          entry.ok = !failed;
          entry.url = await page.eval("location.pathname");
          visited.push(entry.url);
        });

        // Everything past here is only meaningful while the page still renders.
        // Once it has broken, the remaining steps would describe the wreckage
        // rather than the crash, so the cycle stops and the evidence stands.
        if (!result.failure) {
          // ---- 3. press Play --------------------------------------------
          await step("play", async (entry) => {
            const clicked = await realClick(page, PLAY_LINK);
            if (!clicked) throw new Error("no Play button on the detail page");
            entry.clickedHref = clicked.href;
            await page.waitForPath("/watch/", { timeoutMs: 15000 });

            const played = await waitForPlayback(page, { timeoutMs: OPTIONS.playbackTimeoutMs });
            entry.playbackStarted = played.started;
            entry.playbackReason = played.reason;
            entry.currentTime = played.currentTime ?? null;
            entry.videoSrc = played.snapshot?.videoState?.src?.replace(OPTIONS.base, "") ?? null;
            entry.verdict = played.started ? "playing" : played.reason;
            if (!played.started) warnings.push(`playback did not start (${played.reason})`);

            // A codec or container failure is a real problem but a different
            // one from the reported bug, so it is recorded without failing the
            // step. A broken *page* is the bug, and does fail it.
            if (played.reason === "error-page" && played.snapshot) {
              await captureFailure("play", played.snapshot, "/watch/");
              entry.ok = false;
            } else {
              entry.ok = true;
            }
            visited.push(await page.eval("location.pathname"));
          });
        }

        if (!result.failure) {
          // ---- 3b. watch -------------------------------------------------
          await step(mode === "after-end" ? "watch-to-end" : "watch", async (entry) => {
            const r = mode === "after-end" ? await watchToEnd(page) : await watchFor(page, OPTIONS.watchSeconds);
            entry.reason = r.reason ?? "ended";
            entry.verdict = r.reason ?? "ended";
            if (r.advanced != null) entry.advancedSec = Number(r.advanced.toFixed(1));
            if (r.ended != null) entry.ended = r.ended;
            if (!["watched", "ended"].includes(entry.reason)) {
              warnings.push(`the watch did not complete (${entry.reason})`);
            }

            // The player being swapped out for an error card *while* someone is
            // watching is its own symptom, and a different moment from the
            // reported "after pressing back" — so it is labelled as such.
            if (r.reason === "error-page" && r.snapshot) {
              await captureFailure("during-watch", r.snapshot, "/watch/");
              entry.ok = false;
            } else {
              entry.ok = true;
            }
          });
        }

        if (!result.failure) {
          // ---- 4. the back presses ---------------------------------------
          //
          // `visited` is the harness's own navigation stack — where this cycle
          // actually went, in order. It is what lets a failure after a back press
          // say "expected /movie/bholaa-2023, got this instead" rather than only
          // "an error page appeared", which is the difference between the two
          // moments the report describes and which one the viewer hit.
          let backMoves = 0;

          for (let b = 1; b <= OPTIONS.backPresses; b++) {
            const label = `back-${b}`;
            await step(label, async (entry) => {
              const before = await page.eval("location.pathname");
              const expected = visited[visited.length - 1 - (backMoves + 1)] ?? null;
              await page.eval("history.back()");

              // Let the router settle: the URL has to change and the page has
              // to re-render before the snapshot means anything.
              let changed = true;
              try {
                await page.waitFor(`location.pathname !== ${JSON.stringify(before)}`, { timeoutMs: 8000, label: "url to change" });
              } catch {
                entry.urlUnchanged = true;
                changed = false;
                warnings.push(`back-${b} left the URL on ${before}`);
              }
              await sleep(1200);
              await waitForApp(page, { timeoutMs: 8000 }).catch(() => {});

              const { verdict, failed, snapshot: s } = await observe(label, expected ?? undefined);
              entry.verdict = verdict;
              entry.from = before;
              entry.expected = expected;
              entry.url = s.pathname;
              entry.ok = !failed;
              if (changed) backMoves++;
            });

            if (result.failure) break;
          }
        }
      } catch (err) {
        result.harnessError = err.message;
        log(`   ${C.red("harness error:")} ${err.message}`);
      }

      result.network = await recorder.slice(since);
      result.durationMs = Date.now() - iterStart;
      results.push(result);

      if (result.failure) {
        log(`   ${C.red("!")} ${C.bold(result.failure.described)}  ${C.dim(`(at ${result.failure.at})`)}`);
      } else if (result.harnessError) {
        log(`   ${C.yellow("?")} harness error, no verdict`);
      } else if (result.warnings.length) {
        // Not a failure, but not a pass either: say so where the operator is
        // actually looking, rather than only in run.json.
        log(`   ${C.yellow("~")} clean, with caveats: ${result.warnings.join("; ")}`);
      } else {
        log(`   ${C.green("✓")} clean`);
      }

      const rl = result.network.rateLimitRemainingAfter;
      log(C.dim(`   requests=${result.network.requestCount} rate-limit-remaining=${rl ?? "?"}`));

      if (OPTIONS.cooldownMs) await sleep(OPTIONS.cooldownMs);
    }
  } finally {
    await browser.close();
    if (!OPTIONS.keepProfile) {
      try {
        fs.rmSync(browser.profileDir, { recursive: true, force: true });
      } catch {
        /* temp dir */
      }
    }
  }

  // ------------------------------------------------------------- reporting

  let serverLog = null;
  if (OPTIONS.serverLogs && piStart) {
    const file = path.join(OUT_DIR, "server.log");
    serverLog = fetchServerLogs(OPTIONS.sshHost, OPTIONS.sshUser, OPTIONS.sshKey, piStart, file);
    log(serverLog.ok ? C.dim(`\nserver log  ${file}`) : C.yellow(`\nserver log unavailable: ${serverLog.error}`));
  }

  const report = {
    runId,
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    options: OPTIONS,
    target: OPTIONS.base,
    filmsAvailable: movies.length,
    summary: summarise(results),
    results,
    rateLimitFloor: recorder.rateLimitMin,
    rateLimitLimit: recorder.rateLimitLimit,
    serverLog: serverLog?.ok ? { file: "server.log", bytes: serverLog.bytes } : serverLog
  };

  fs.writeFileSync(path.join(OUT_DIR, "run.json"), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, "summary.md"), markdown(report));

  printSummary(report);
  log(C.dim(`\nfull evidence  ${path.join(OUT_DIR, "run.json")}`));
  log(C.dim(`summary        ${path.join(OUT_DIR, "summary.md")}\n`));
}

function verdictColor(verdict) {
  if (/^(ok|playing|ended|watched)$/.test(verdict)) return C.green(verdict);
  if (/error|blank|not-found/i.test(verdict)) return C.red(verdict);
  return C.yellow(verdict);
}

function summarise(results) {
  const failures = results.filter((r) => r.failure);
  const at = {};
  for (const f of failures) at[f.failure.at] = (at[f.failure.at] ?? 0) + 1;

  const messages = {};
  for (const f of failures) {
    const m = f.failure.snapshot?.errorState?.message ?? f.failure.verdict;
    messages[m] = (messages[m] ?? 0) + 1;
  }

  const statuses = {};
  let totalRequests = 0;
  for (const r of results) {
    totalRequests += r.network?.requestCount ?? 0;
    for (const [k, v] of Object.entries(r.network?.byStatus ?? {})) statuses[k] = (statuses[k] ?? 0) + v;
  }

  const counts = results.map((r) => r.network?.requestCount ?? 0).sort((a, b) => a - b);
  const median = counts.length ? counts[Math.floor(counts.length / 2)] : 0;

  // Cycles that ran but did not verify anything. They are reported separately
  // from failures on purpose: "the bug did not appear" and "this cycle never
  // reached the point where the bug could appear" are different claims, and a
  // 30-cycle run that quietly contained 10 of the latter is not 30 cycles of
  // evidence.
  const caveats = {};
  for (const r of results) {
    for (const w of r.warnings ?? []) {
      const key = w.replace(/\d+/g, "N");
      caveats[key] = (caveats[key] ?? 0) + 1;
    }
  }

  return {
    iterations: results.length,
    failures: failures.length,
    failureRate: results.length ? Number(((failures.length / results.length) * 100).toFixed(1)) : 0,
    failuresByStep: at,
    failureMessages: messages,
    cleanIterations: results.length - failures.length,
    cyclesWithCaveats: results.filter((r) => (r.warnings ?? []).length).length,
    caveats,
    totalRequests,
    medianRequestsPerIteration: median,
    requestsByStatus: statuses,
    harnessErrors: results.filter((r) => r.harnessError).length
  };
}

function markdown(report) {
  const s = report.summary;
  const lines = [];

  lines.push(`# Watch-then-back scenario — ${report.runId}`);
  lines.push("");
  lines.push(`- **Target:** ${report.target}`);
  lines.push(`- **Iterations:** ${s.iterations} (mode \`${report.options.mode}\`, entry \`${report.options.entry}\`, watch ${report.options.watchSeconds}s, ${report.options.backPresses} back press(es))`);
  lines.push(`- **Failures:** ${s.failures} of ${s.iterations} (${s.failureRate}%)`);
  lines.push(`- **Harness errors:** ${s.harnessErrors}`);
  if (s.cyclesWithCaveats) {
    lines.push(`- **Cycles that proved nothing:** ${s.cyclesWithCaveats} — clean, but they never reached the moment the report is about (see below)`);
  }
  lines.push(`- **Rate-limit floor observed:** ${report.rateLimitFloor ?? "n/a"} of ${report.rateLimitLimit ?? 600}/min`);
  lines.push(`- **Median requests per iteration:** ${s.medianRequestsPerIteration}`);
  lines.push("");
  lines.push(`## Where it broke`);
  lines.push("");
  if (!s.failures) {
    lines.push("No error page was seen in this run.");
  } else {
    lines.push("| step | count |");
    lines.push("|---|---|");
    for (const [k, v] of Object.entries(s.failuresByStep)) lines.push(`| ${k} | ${v} |`);
    lines.push("");
    lines.push("## What the page said");
    lines.push("");
    lines.push("| message | count |");
    lines.push("|---|---|");
    for (const [k, v] of Object.entries(s.failureMessages)) lines.push(`| \`${k}\` | ${v} |`);
  }
  lines.push("");
  if (s.cyclesWithCaveats) {
    // Kept apart from the failure list, because these are not bugs — they are
    // cycles that did not test anything, and counting them as quiet passes is
    // how an intermittent bug survives a 30-run sweep.
    lines.push("## Cycles that proved nothing");
    lines.push("");
    lines.push("These cycles finished without an error page, but never reached the moment the report is about, so they are not evidence that the bug is absent.");
    lines.push("");
    lines.push("| what happened | cycles |");
    lines.push("|---|---|");
    for (const [k, v] of Object.entries(s.caveats)) lines.push(`| ${k} | ${v} |`);
    lines.push("");
    for (const r of report.results.filter((x) => (x.warnings ?? []).length)) {
      lines.push(`- iteration ${r.iteration} (\`${r.film?.slug ?? r.plannedFilm?.slug ?? "?"}\`, ${r.mode}): ${r.warnings.join("; ")}`);
    }
    lines.push("");
  }
  lines.push("## Requests by status");
  lines.push("");
  lines.push("| status | count |");
  lines.push("|---|---|");
  for (const [k, v] of Object.entries(s.requestsByStatus)) lines.push(`| ${k} | ${v} |`);
  lines.push("");
  lines.push("## Per iteration");
  lines.push("");
  lines.push("| # | film | mode | entry | result | requests | api errors | rl-remaining |");
  lines.push("|---|---|---|---|---|---|---|---|");
  for (const r of report.results) {
    const outcome = r.failure
      ? `**${r.failure.verdict}** at ${r.failure.at}`
      : r.harnessError
        ? "harness error"
        : (r.warnings ?? []).length
          ? `clean *(not verified: ${r.warnings.length})*`
          : "clean";
    // The film actually opened, not the one the schedule intended: a report that
    // names the wrong film sends the next person to the wrong file.
    const film = r.film?.slug ?? r.plannedFilm?.slug ?? "?";
    const apiErrors = (r.network?.apiRequests ?? []).filter((a) => a.status == null || a.status >= 400).length;
    lines.push(
      `| ${r.iteration} | \`${film}\` | ${r.mode} | ${r.entryRoute} | ${outcome} | ${r.network?.requestCount ?? "?"} | ${apiErrors} | ${r.network?.rateLimitRemainingAfter ?? "?"} |`
    );
  }
  lines.push("");

  if (s.failures) {
    lines.push("## Failure detail");
    lines.push("");
    for (const r of report.results.filter((x) => x.failure)) {
      const f = r.failure;
      const film = r.film?.slug ?? r.plannedFilm?.slug ?? "?";
      lines.push(`### Iteration ${r.iteration} — ${f.verdict} at \`${f.at}\``);
      lines.push("");
      lines.push(`- film: \`${film}\` (${r.mode} mode, entered at \`${r.entryRoute}\`)`);
      lines.push(`- ${f.described}`);
      lines.push(`- surface: \`${f.problem ?? "unknown"}\``);
      lines.push(`- expected path \`${f.expectedPath}\`, actual \`${f.actualPath}\``);
      if (f.snapshot?.videoState) {
        lines.push(`- player at the time: \`${JSON.stringify(f.snapshot.videoState)}\``);
      }
      if (f.screenshot) lines.push(`- screenshot: \`${f.screenshot}\``);
      lines.push("");
      const failedApi = (r.network?.apiRequests ?? []).filter((a) => a.status == null || a.status >= 400);
      if (failedApi.length) {
        lines.push("API calls that did not succeed in this iteration:");
        lines.push("");
        lines.push("| url | method | status | error | rl-remaining | initiator |");
        lines.push("|---|---|---|---|---|---|");
        for (const a of failedApi) {
          lines.push(`| \`${a.url}\` | ${a.method} | ${a.status ?? "-"} | ${a.failure ?? "-"} | ${a.rlRemaining ?? "-"} | ${a.initiator ?? "-"} |`);
        }
        lines.push("");
        // What the server actually sent back. This is the line that separates a
        // rate limit from a crash, so it is quoted rather than summarised.
        for (const a of failedApi) {
          if (!a.body && !a.retryAfter && !a.rlReset) continue;
          const notes = [];
          if (a.retryAfter) notes.push(`\`retry-after: ${a.retryAfter}\``);
          if (a.rlReset) notes.push(`\`x-ratelimit-reset: ${a.rlReset}\``);
          lines.push(`\`${a.url}\` → ${a.status ?? "no response"}${notes.length ? `, ${notes.join(", ")}` : ""}`);
          lines.push("");
          if (a.body) {
            lines.push("```json");
            lines.push(a.body.slice(0, 1200));
            lines.push("```");
            lines.push("");
          } else if (a.bodyError) {
            lines.push(`_(response body unavailable: ${a.bodyError})_`);
            lines.push("");
          }
        }
      }
      if (r.network?.exceptions?.length) {
        lines.push("Uncaught exceptions:");
        lines.push("");
        for (const e of r.network.exceptions) lines.push("```\n" + e.text.slice(0, 1500) + "\n```");
        lines.push("");
      }
      if (r.network?.consoleErrors?.length) {
        lines.push("Console errors:");
        lines.push("");
        for (const c of r.network.consoleErrors.slice(0, 10)) lines.push(`- \`${c.level}\` ${c.text.slice(0, 400)}`);
        lines.push("");
      }
    }
  }

  lines.push("## Reproduce");
  lines.push("");
  lines.push("```bash");
  lines.push(`cd ${JSON.stringify(path.resolve(HERE, ".."))}`);
  lines.push(`node "test case/run.mjs" --iterations=${report.options.iterations} --mode=${report.options.mode} --entry=${report.options.entry} --watch-seconds=${report.options.watchSeconds} --backs=${report.options.backPresses}`);
  lines.push("```");
  lines.push("");

  return lines.join("\n");
}

function printSummary(report) {
  const s = report.summary;
  log(C.bold("\n────────────────────────────────────────────"));
  log(C.bold(`RESULT  ${s.failures}/${s.iterations} iterations hit an error page (${s.failureRate}%)`));

  if (s.failures) {
    log("");
    log("  broken at:");
    for (const [k, v] of Object.entries(s.failuresByStep)) log(`    ${k.padEnd(12)} ${v}`);
    log("  page said:");
    for (const [k, v] of Object.entries(s.failureMessages)) log(`    ${C.red(k).padEnd(20)} ${v}`);
  }

  log("");
  log(`  rate-limit floor observed : ${report.rateLimitFloor ?? "n/a"} / ${report.rateLimitLimit ?? 600} per minute`);
  log(`  median requests/iteration : ${s.medianRequestsPerIteration}`);
  log(`  total requests            : ${s.totalRequests}`);
  if (s.harnessErrors) log(C.yellow(`  harness errors            : ${s.harnessErrors} (see run.json)`));
  if (s.cyclesWithCaveats) log(C.yellow(`  cycles that proved nothing : ${s.cyclesWithCaveats} — see the summary`));
  log(C.bold("────────────────────────────────────────────"));
}

main().catch((err) => {
  console.error(C.red("\nrun failed:"), err);
  process.exit(1);
});
