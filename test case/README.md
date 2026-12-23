# Amber Cinema — "watch a film, then press back" test case

A harness for one reported bug:

> Some people see an error page **sometimes** (not every time) after watching a
> film and going back to the previous route.

It reproduces the reported flow in a real browser, N times, and writes down what
happened — including the error text, the failing request, and a screenshot — so
the intermittent failure can be caught instead of waited for.

```
1. land somewhere            /  or  /browse
2. open a film's detail page  →  /movie/<slug>
3. press Play                →  /watch/<slug>   and watch a while
4. press Back (once or twice) →  /movie/<slug>  →  /
                                     ↑ the error page is reported here
```

## Requirements

- **Node 18+** (Node 22/24 recommended; the harness uses the built-in `fetch`
  and `WebSocket`). There are **no dependencies to install** — no `npm install`,
  no Playwright, no test framework.
- **Chrome or Chromium** installed. It is found automatically, or point at it
  with `CHROME_PATH`:

  ```bash
  export CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  ```

- **Network access to the site under test** — by default
  `http://entertainment.local`. Check it before a long run:

  ```bash
  curl -s -o /dev/null -w '%{http_code}\n' http://entertainment.local/api/movies
  ```

- Optional: **SSH access to the Pi** (`sss@entertainment.local`, key
  `~/.ssh/pi_ed25519`) only if you pass `--server-logs`.

## Running it

From the repository root:

```bash
# the reported scenario, 20 times
node "test case/run.mjs"

# 30 times, always pressing back while the film is still playing
node "test case/run.mjs" --iterations=30 --mode=during

# 30 times, always waiting for the film to end first
node "test case/run.mjs" --iterations=30 --mode=after-end --watch-seconds=20

# watch in a visible window, and keep the whole thing for inspection
node "test case/run.mjs" --iterations=5 --headful --keep-profile
```

Every option, and the whole option list, is available with:

```bash
node "test case/run.mjs" --help
```

Both `--option=value` and `--option value` are accepted. An unknown value for
`--mode`/`--entry`, or a number that cannot mean anything, stops the run with
exit code **2** rather than quietly testing the wrong thing.

### Exit codes

| code | meaning |
|---|---|
| `0` | the run finished (whether or not it found the error page) |
| `1` | the **harness itself** failed — e.g. no Chrome, `/api/movies` unreachable |
| `2` | a bad command-line option |

Exit `0` with failures in the report is a *successful* test that found the bug;
read the summary, not the exit code, to know which happened.

## Options

| option | default | what it does |
|---|---|---|
| `--base <url>` | `http://entertainment.local` | Site to test. Any `http(s)` URL. |
| `--iterations <n>` | `20` | How many watch-then-back cycles to run. 20–30 is the useful range for an intermittent bug. |
| `--mode <m>` | `mixed` | `during` presses back while the film is still playing, `after-end` waits for playback to finish first, `mixed` alternates (`during` on odd cycles, `after-end` on even). |
| `--entry <e>` | `mixed` | Where each cycle starts: `home` (the lobby `/`), `browse` (the film list `/browse`), or `mixed`, which alternates. |
| `--watch-seconds <n>` | `8` | Seconds of playback to watch before pressing back, in `during` mode. |
| `--backs <n>` | `2` | How many back presses to make per cycle. The report was ambiguous about whether the error appears after the first or the second, so both are exercised. |
| `--cooldown <ms>` | `0` | Pause between cycles. Use it to see whether the failure is about *speed* rather than sequence; a run with no cooldown is the harsher test. |
| `--start-after <ms>` | `2000` | Settle time after the initial warm-up page load, so cycle 1 does not measure cold-start cost. |
| `--playback-timeout <ms>` | `25000` | How long to wait for the media clock to start moving before calling it "not playing". |
| `--movie-limit <n>` | `50` | How many films to fetch from `/api/movies`. The list is fetched once, before the browser starts, so the harness does not spend the rate-limit budget it is trying to measure. |
| `--headful` | off | Show the browser window instead of running headless. Slower, but you can watch a failure happen. |
| `--keep-profile` | off | Keep the throwaway Chrome profile (cookies, `localStorage`, cache) after the run, and print where it is. |
| `--out <dir>` | `reports/run-<timestamp>` | Where to write the report. Relative paths are resolved inside `test case/`. |
| `--server-logs` | off | Also fetch the Pi's `docker logs` for the run window into `server.log`. Needs SSH. |
| `--ssh-host <host>` | `entertainment.local` | Pi host for `--server-logs`. |
| `--ssh-user <user>` | `sss` | Pi user for `--server-logs`. |
| `--ssh-key <path>` | `~/.ssh/pi_ed25519` | Key for `--server-logs`. If SSH or the key does not work the run still completes; it says so and writes `serverLog: {ok: false}` into `run.json` instead of failing. |
| `--help`, `-h` | — | Print the option list. |

## What the harness actually does

One browser session for the whole run. That is the point: the report says the
failure is intermittent and happens *after watching*, so anything that
accumulates across a cycle — rate-limit budget, `localStorage` playback
position, player state, HTTP cache — must be allowed to accumulate here too.
Between cycles the harness only reloads the entry route; it never restarts
Chrome, never clears storage, and never resets the connection.

A cycle:

| step | what it does | what it checks |
|---|---|---|
| `goto-entry` | navigates to `/` or `/browse` | the app rendered |
| `open-detail` | real mouse click on the n-th visible film link (a different film each cycle) | URL became `/movie/...`, and the page is not an error page |
| `play` | real mouse click on the Play/Resume button | URL became `/watch/...`, and the media clock started moving |
| `watch` / `watch-to-end` | watches for `--watch-seconds`, or seeks near the end and waits for `ended` | an error page did not replace the player mid-watch |
| `back-1`, `back-2`, … | `history.back()` — the browser's own back, not a simulated route change | the expected route came back and did not render an error page |

Details that make the result trustworthy:

- **Real input.** Clicks go through `Input.dispatchMouseEvent` at the element's
  centre, and back presses through `history.back()`, so the app sees genuine user
  gestures and a genuine history traversal — not a scripted `navigate()` that
  would skip the router's own restoration logic.
- **A different film each cycle.** Always opening the first film would test one
  file's codec, size and disk locality, and would keep warming the same pages.
- **Everything is recorded.** Console messages, uncaught exceptions, every
  request with its status, timing, failure text and initiator stack, plus the
  rate-limit headers. A failing API response has its **body** fetched too, which
  is what turns "the request failed" into `"message": "Rate limit exceeded,
  retry in 1 minute"`.

## Reading the report

Each run writes a directory:

```
test case/reports/run-<timestamp>/
├── run.json        every iteration, every request, every failure — the full evidence
├── summary.md      the same thing as a readable document, ending with a Reproduce block
├── server.log      only with --server-logs
└── failures/       only if something broke: iter-03-back-2.png, …
```

The console ends with the headline:

```
RESULT  2/20 iterations hit an error page (10.0%)
```

`summary.md` then answers, in order:

- **Where it broke** — which step (`back-1`? `back-2`? `during-watch`?) and how
  often.
- **What the page said** — the app's error text verbatim, e.g.
  `Too Many Requests`, or `Failed to fetch`.
- **Cycles that proved nothing** — cycles that finished without an error page
  but never reached the moment the report is about (playback never started, the
  player vanished, a back press left the URL where it was). They are *not*
  passes: a 30-cycle run that quietly contained 10 of them is 20 cycles of
  evidence, not 30. The console marks them with `~` instead of `✓`.
- **Requests by status** — the run's whole HTTP shape, including `429`s and
  aborted requests.
- **Per iteration** — film, mode, entry route, outcome, request count, API
  errors and the rate-limit floor reached.
- **Failure detail**, per broken iteration:
  - the film and mode being exercised at the time,
  - the error card's message and hint,
  - the **expected** path vs the path that actually rendered,
  - the player's state at the time (`currentTime`, `duration`, `readyState`, …),
  - the API calls that did not succeed, with their response bodies and
    `retry-after` / `x-ratelimit-reset` headers,
  - uncaught exceptions and console errors,
  - a screenshot of the broken page under `failures/`.

### The four surfaces the harness distinguishes

A failure is labelled by which one appeared, because they have different causes
and the label is the first thing to read:

| verdict | surface | likely meaning |
|---|---|---|
| `API-ERROR-PAGE` | the app's "Something went wrong" card | a fetch failed — the card's message is the server's own message, so `Too Many Requests` means rate limiting and `Failed to fetch` means the request never completed |
| `RENDER-ERROR-BOUNDARY` | the router/React error boundary | the page threw while rendering, usually bad data from an API |
| `NOT-FOUND-PAGE` | "This reel is missing" | a route or slug that does not resolve |
| `BLANK-PAGE` | nothing rendered | the app crashed, or the root is empty |

The player's own "Cannot play this film" overlay is deliberately recorded as a
*step* result rather than an error page: that is a codec/stream problem, not the
broken page this test is about, and mixing the two would drown the signal.

### If the run looks like it measured the wrong thing

- **`--rate-limit floor observed` is at or near 0.** The run is pushing the site
  to its 600-requests-per-minute limit (global, per the server's rate-limit
  config). That is a real finding, but it also means later cycles are being
  throttled, so a 429 near the end of a run may be the harness's own traffic
  rather than the reported bug. Add `--cooldown` or lower `--iterations` to tell
  the two apart.
- **Every cycle says `not playing`.** Autoplay was blocked or the stream never
  started; check `videoSrc` and `playbackReason` in that iteration's `play`
  step in `run.json` before reading anything else into the run. These cycles
  also appear under "cycles that proved nothing", which is the headline number
  to sanity-check before believing a clean result.
- **`harness errors: n` is greater than 0.** The browser or the page did
  something the harness could not interpret (a closed target, an evaluation that
  never returned). Those cycles carry `harnessError` in `run.json`; they are
  neither passes nor failures.

## Files

| file | what it is |
|---|---|
| `run.mjs` | the scenario, the recording, and the report |
| `lib/browser.mjs` | launching Chrome, one page, waiting helpers |
| `lib/cdp.mjs` | a small Chrome DevTools Protocol client over the built-in `WebSocket` |
| `lib/observe.mjs` | reading the app's failure surfaces off the page and naming them |
| `reports/` | run output (safe to delete; nothing else reads it) |

The harness is deliberately dependency-free and hand-rolled: the bug is about
timing and request volume, so it needs raw access to every console message,
exception, response status and rate-limit header — the things a higher-level
driver tends to smooth over.

## A sensible first run

```bash
# one 5-cycle smoke run to prove the harness works end to end
node "test case/run.mjs" --iterations=5 --headful

# then the long one
node "test case/run.mjs" --iterations=30 --mode=mixed --entry=mixed --watch-seconds=10
```

30 cycles at roughly 25–60 seconds each takes about 15–30 minutes, depending on
how long the films take to start playing.
