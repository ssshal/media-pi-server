# Architecture

The port keeps the original's architecture exactly. What changed is the
implementation language underneath it, and one structural addition: a hand-written
router.

## The one invariant everything else follows from

**The Raspberry Pi 5 has no hardware H.264 encoder.**

    $ vcgencmd codec_enabled H264
    H264=disabled

That single hardware fact rules out live transcoding, and almost every other
decision falls out of it. Software H.264 encoding on four ARM cores cannot keep up
with a feature film, so:

- Films are served as **the original bytes over HTTP Range requests**. The server
  reads from a file descriptor and writes to a socket; it never buffers a frame.
- A 6 GB film costs **one file descriptor and one socket**, so several viewers at
  once are cheap.
- Seeking is instant, because the browser already knows how to ask for a byte
  offset.
- Anything the browser cannot play is converted **offline**, in a queue, at low
  `nice` — never on demand.

This is why the server can be a single native binary on a Pi and still serve
multiple films at once.

## Process layout

One process, three surfaces, matching the original:

    /api/*     -> the JSON API (public, stream, admin)
    /media/*   -> posters, backdrops, cast photos, carousel slides
    /*         -> the built Flutter bundle, falling back to index.html

The SPA fallback is load-bearing: a request for `/admin/library` is not a file, so
serving `index.html` is what lets the client router resolve it. Without it, a page
refresh on any route other than `/` returns 404.

## The three API sub-trees

They are separate routers because they have genuinely different requirements:

| Tree | Mount | Why separate |
|---|---|---|
| Public | `/api` | Unauthenticated by design. Nothing here may identify a person. |
| Stream | `/api` | The hot path. Must not buffer, must destroy the stream on client disconnect. |
| Admin | `/api/admin` | Gated as a whole, before routing. |

Public and stream share a prefix and are told apart only by path, so the stream
router is consulted when the public router reports that it owns nothing.

### Why a hand-written router

Shelf cannot mount a sub-router, and the admin tree needs its gate applied *around*
it rather than per-route. Each avenue fails a different invariant:

- `Request.change(path:)` appends to `handlerPath`; it can extend a path but never
  shorten one. Passing a shorter path throws
  `handlerPath "/health/" must be a prefix of requestedUri path "/api/health"`.
- Passing a stripped path as `url` instead requires it to be a **relative suffix**
  of the request path that recombines with `handlerPath` to reproduce the original
  path exactly — which cannot express a prefix being removed.
- `Router.mount` passes `'api/'`, failing the root-relative check.
- Rebuilding a `Request` by hand is worse: a `Request`'s body is a
  **single-subscription stream**, and the rebuilt object consumes it. The real
  handler then fails with *"The 'read' method can only be called once on a
  shelf.Request"* — in the login handler, far from the actual cause.

So `lib/api_router.dart` matches on the real request path and hands the gate the
sub-path as a plain string. The request itself is never rebuilt, so the body,
headers, query string and original URI all reach the handler untouched.

**The gate lives on the router, not on the routes.** Stamping it onto routes at the
time `guardedBy` is called silently leaves every route registered *afterwards*
ungated — which is exactly the hole the gate exists to close. It is therefore
consulted during dispatch, which makes ordering irrelevant.

## Streaming

The stream route is the only place that does real work, and it does it lazily:

- A `StreamController` is fed with 64 KiB chunks read from a `RandomAccessFile`.
- Ranges are parsed centrally. A single range is honoured; the request is answered
  `206` with `Content-Range`.
- **A request with no `Range` header at all is answered with a bounded `206` of the
  first 1 MiB**, not a `200` with the whole file. A browser that opens a media URL
  directly must not be able to make the server read a 6 GB file in one response.
- An unsatisfiable range is `416` with `bytes */total`, which is what tells the
  player the real length.
- `onCancel` closes the file handle. Without it, a viewer who seeks twenty times
  leaves twenty file descriptors open, and the server dies of `EMFILE` — on a Pi
  with a low limit, surprisingly quickly.

Verified byte-exact against a real file: open range, open-ended range, suffix range,
the no-Range bounded case, and 416.

## Identity, and what is deliberately absent

There is **no `users` table and no progress endpoint**.

- Each browser mints one opaque random id, stored in `localStorage` under
  `ac_device`, and sends it where the API needs it.
- Resume positions live **only** in the browser, under `ac_progress`. The server
  cannot say who watched what or how far they got, because it is never told.
- The watchlist is server-side but keyed on that opaque device id, so it syncs
  nothing either.
- What the server does keep is an aggregate `view_count` per film, for the admin's
  popularity sort.

The honest limitation: history belongs to a browser, not a person. Clearing site
data resets it, and it does not follow you to another device.

The `localStorage` keys are byte-identical to the original — `ac_device`,
`ac_progress`, `ac_watchlist`, `ac_counted`, `ac_lite` — so an existing browser
keeps its device key, watchlist and resume history across the swap.

## Admin authentication

One password, no username. On sign-in the server sets a signed
(HttpOnly, SameSite=Strict, 14-day) cookie containing `admin.<expiry>.<hmac>`.
There is no session table: the signature *is* the session. Rotating
`SESSION_SECRET` signs everyone out, which is the intended way to revoke access.

Sign-in is rate-limited to **10 attempts per minute per IP**, held in process
memory. Without it the single-password design would be trivially brute-forceable
from the LAN.

## Database

SQLite in WAL mode, synchronous, opened at startup. No ORM: the queries are written
out, which keeps the schema visible in one file.

Two things that have bitten this project and are now handled explicitly:

- **The parent directory must exist before opening.** `package:sqlite3` creates the
  file but not the directory, and a fresh Docker volume has none. The original hit
  exactly this as "Cannot open database because the directory does not exist".
- **The database must not live on an SD card.** SQLite's WAL does a great deal of
  small writing, which is the worst possible access pattern for flash. It belongs
  on the SSD with the media.

The schema is unchanged from the original, so an existing `media.db` opens in
either implementation.

## Packaging

Multi-stage, and the runtime image carries **no interpreter**:

| Stage | Base | Produces |
|---|---|---|
| `dart-build` | `dart:stable` | A native executable bundle |
| `flutter-build` | `ghcr.io/cirruslabs/flutter:stable` | Static web output |
| `runtime` | `debian:bookworm-slim` | ffmpeg, the bundle, the web output |

The original shipped Node plus a compiled TypeScript tree plus `node_modules`. This
ships one binary and some static files, which is the difference between comfortable
and tight on a Pi's SD card.

Three details that are easy to get wrong:

- **`dart compile exe` no longer works** once a package declares native assets, and
  `package:sqlite3` does. The build uses **`dart build cli`**, which emits a
  *bundle* — `bin/server` plus `lib/libsqlite3.so`. The two must stay siblings.
  Ship the binary alone and it cannot load SQLite.
- **Build output goes to `/out`, not `build/`.** `.dockerignore` excludes
  `**/build/`, so writing there produces a bundle the later `COPY` cannot see.
- **`apt-get update` exits 0 even when every mirror fails.** A plain
  `apt-get update && apt-get install` therefore does not fail on a dead network — it
  proceeds to `install` and reports "Unable to locate package", which looks like a
  wrong package name. `docker/apt-install.sh` verifies the package index actually
  landed and retries against a fallback mirror.

The container runs as **UID 1000**, matching the first user on Raspberry Pi OS, so
bind-mounted media needs no `chown` dance. `tini` reaps ffmpeg children and
forwards `SIGTERM`, which is what makes graceful shutdown — and therefore a clean
WAL — actually happen on `docker compose down`.

## The Flutter client

Three structural points, all of which the original taught:

1. **The player is outside the site chrome.** `/watch/:id` renders with no header,
   no aurora and no scroll, because a film should get the whole window. It is still
   a *matched route* — the original learned this the hard way: a component rendered
   outside the route tree has no params, so it received nothing to play and sat on
   its loading state forever.

2. **The admin panel is outside the public chrome** too, but for a different
   reason: it is a working tool, and the hero styling would be in the way.

3. **Screens never import the router.** They take an `onNavigate` callback, which
   keeps each screen testable in isolation and keeps every routing decision in
   `lib/shell/router.dart`.

The theme is Flutter's `ThemeExtension` rather than a stylesheet. The original set
`data-accent` on the document element and let a CSS attribute selector swap three
custom properties; Flutter has no cascade, so the resolved token set lives in
`DesignTokens` and the whole `MaterialApp` rebuilds when the accent changes. Same
three colours, same four presets, one place that decides them.

**No web font is loaded.** The serif/sans pairing uses system fonts, so the app
works fully offline on a LAN with no internet — which is the stated deployment.

The Flutter service worker is **disabled** (`frontend/web/flutter_bootstrap.js`).
It caches `main.dart.js` aggressively, and because this app lives at a fixed LAN
address a stale copy is served indefinitely: an update appears simply not to have
happened. That cost real debugging time here and presented as an app that booted to
an empty pane with no error anywhere.
