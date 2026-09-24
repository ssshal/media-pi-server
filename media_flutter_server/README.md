# Amber Cinema — Media Server (Dart + Flutter)

A self-hosted **movie streaming website** for a Raspberry Pi: a public
cinema-style site anyone on the network can watch, plus a password-protected
admin panel for uploading films and their details.

This is a **full port of the React/Fastify original to Dart and Flutter**. The
HTTP API, the SQLite schema, the URLs, the on-disk layout and the browser
`localStorage` keys are all unchanged, so an existing library and an existing
browser both keep working across the swap.

Runs in **Docker**. Amber-accented glassmorphism, 3D card tilt, motion throughout.

---

## Quick start (Docker)

    cp .env.example .env
    # edit .env — at minimum set ADMIN_PASSWORD and SESSION_SECRET
    docker compose up --build

Then open:

- **http://localhost:8080** — the public site
- **http://localhost:8080/admin** — the admin panel

Add a film from **Admin → Upload**: pick the file, paste a TMDB id, upload. It
appears on the public site immediately.

> On the Raspberry Pi the same `docker compose up --build` builds **natively for
> arm64** — the image is built on the Pi rather than cross-built, so the result is
> guaranteed to run there. See [docs/01-pi-recon.md](docs/01-pi-recon.md) for the
> recommended storage layout and [docs/02-architecture.md](docs/02-architecture.md)
> for how the container is put together.

## Local development

    ./scripts/dev.sh              # builds the UI, serves everything on :8080
    ./scripts/dev.sh --watch      # Flutter hot reload on :5173, API on :8080

Unlike the original there is no dev proxy: the server serves the built Flutter
bundle itself, so in the default mode the browser is on a single origin and the
admin cookie behaves exactly as it does in production. `--watch` runs the Flutter
dev server separately and points the UI at the API with
`--dart-define=API_BASE_URL`.

---

## What it does

### Public site — no login, ever

- **Home**: an image carousel at the top, then a Continue Watching shelf, a
  Recently Added shelf, and the whole library below it.
- **Browse**: genre, year and sort filters, plus debounced search. Filters live in
  the URL, so a filtered view is shareable and survives a refresh.
- **Film detail**: backdrop, synopsis, genre chips, technical details, and a cast
  list that separates actors and actresses.
- **Player**: a purpose-built player — scrubbing, playback speed, volume,
  fullscreen, keyboard shortcuts, auto-hiding controls, and **"Resume from
  42:17"**.
- **Watchlist**, saved per device.
- Responsive from 360 px up, with a **Lite mode** toggle that disables blur and
  animation for low-powered devices.

### Continue watching without accounts

There is no login and no user table. Each browser generates one opaque random id
stored in `localStorage`, and progress is saved against it every few seconds and
on any seek. That is the entire identity system.

The honest limitation: history belongs to a browser, not a person. Clearing site
data resets it, and it does not follow you to another device.

### Admin panel

- **Dashboard**: library stats, disk usage, a **live viewer feed** over SSE, and
  the conversion queue.
- **Library**: table of every film with inline actions — edit, feature, queue
  conversion, move to bin, restore, purge.
- **Upload**: file picker, **TMDB id input** with a live preview of the poster,
  synopsis and cast, then a resumable upload. Plus an **Inbox** section for files
  copied onto the Pi directly.
- **Carousel**: upload, caption, reorder and delete the images shown at the top of
  the home page. Every upload is re-encoded to a 1920x1080 frame, so any photo
  shape fits without the layout shifting.
- **Settings**: site name, four accent presets with live preview, featured film,
  downloads toggle, and the Lite mode switch.

---

## How it works

### Direct play — no live transcoding

The Raspberry Pi 5 has no hardware video *encoder* (`vcgencmd codec_enabled H264`
reports `disabled`), so the design deliberately avoids transcoding entirely:

    upload -> ffprobe reads codec/size/duration
           -> browser-safe (MP4/MOV, H.264 + AAC)?  -> publish as-is
           -> not safe (MKV, HEVC, AC3)?            -> queue an OFFLINE ffmpeg
                                                       conversion, then publish

At watch time the server only reads bytes off disk and hands them to the browser
over **HTTP Range requests**, so playback starts instantly, seeking is free, and a
6 GB film costs the server one file descriptor and a socket — never memory.

**Multiple viewers work because the CPU is barely involved.** Live transcoding
could not work here even if it were wanted: software H.264 encoding on four cores
cannot keep up with a film, which is why the conversion queue is offline and
explicit rather than automatic.

### Resumable uploads

Files are sent in 8 MB chunks. If the connection drops mid-upload, the client asks
the server how far it got and continues from there. A repeated chunk at an offset
the server already has is idempotent, which is what makes the retry safe.

One honest limitation carried over from the original: the browser must read the
selected file into memory before uploading it, because chunking happens client
side. The upload screen warns before starting a file over ~1 GB.

### Stack

| Layer | Choice |
|---|---|
| Frontend | Flutter Web (Dart 3), `go_router`, `provider` |
| Animation / 3D | Custom `Matrix4` card tilt, `BackdropFilter` glass, `CustomPainter` aurora |
| Backend | Dart 3 + `shelf`, compiled to a **native executable** |
| Database | SQLite via `package:sqlite3` (WAL, bundled as a native asset) |
| Media | ffmpeg / ffprobe |
| Metadata | TMDB (optional) |
| Packaging | Docker, one image, multi-stage |

The runtime image contains **no interpreter and no `node_modules`**: the backend is
`dart build cli` output (a native binary plus its `libsqlite3` sibling), and the
frontend is static files. SQLite ships as an FFI native asset, so the runtime
image needs no `libsqlite3-dev`.

---

## Configuration

All via environment variables (see `.env.example`):

| Variable | Default | Meaning |
|---|---|---|
| `ADMIN_PASSWORD` | `changeme` | The single admin password |
| `SESSION_SECRET` | dev default | Signs the admin cookie — `openssl rand -hex 32` |
| `HOST_PORT` | `8080` | Published port |
| `TMDB_API_KEY` | *(empty)* | Enables metadata auto-fill; optional |
| `SITE_NAME` | `Amber Cinema` | Shown in the header |
| `MEDIA_ROOT` | `/data/media` | Where films live |
| `INBOX_ROOT` | `/data/inbox` | Watch folder for bulk imports |
| `CACHE_ROOT` | `/data/cache` | Posters, artwork |
| `DB_PATH` | `/data/db/media.db` | SQLite file |
| `WEB_ROOT` | `/app/web` | The built Flutter bundle |
| `NICE_LEVEL` | `10` | Priority for background ffmpeg jobs |

The server logs a warning on startup if it detects an unsafe default.

### Optional: TMDB metadata

Without a key everything still works — you type the details yourself. With a free
[key](https://www.themoviedb.org/settings/api), entering a film's TMDB id fills in
the title, year, runtime, rating, age rating, synopsis, genres and the **full cast
with photos**, and downloads the poster and backdrop.

Find the id in a TMDB URL: `themoviedb.org/movie/`**`27205`**.

**Both credential types work.** TMDB issues two, and they are not
interchangeable — a v3 *API Key* (32 hex characters) and a v4 *Read Access Token*
(a long JWT starting `eyJ`). Either one pasted into `TMDB_API_KEY` is detected and
authenticated the right way.

**If posters look like video frames**, your network is blocking
`image.tmdb.org` while allowing `api.themoviedb.org`. Metadata still arrives
correctly; only the artwork is substituted with a frame grabbed from the film. The
server logs this once per run and then stops retrying, rather than stalling every
import on a connection timeout. The artwork panel says so in words, because it is
a network condition rather than a fault in the film.

---

## API

**Public** (no auth): `GET /api/health`, `/api/config`, `/api/carousel`,
`/api/movies` (search, filter, sort, paginate), `/api/movies/lookup`,
`/api/movies/:slug`, `/api/movies/:slug/similar`, `/api/movies/:id/stream`
(Range-aware), `/api/movies/:id/subtitles`, `/api/genres`, `/api/stats/public`,
`POST /api/movies/:id/viewed`, `/api/watchlist/:deviceKey`, `POST /api/watchlist`,
`POST /api/presence`.

**Admin** (cookie): `POST /api/admin/login|logout`, `GET /api/admin/me`,
`/api/admin/stats`, `/api/admin/movies` (CRUD, `/restore`, `/purge`, `/feature`,
`/convert`, `/genres`, `/credits`, `/artwork...`), `/api/admin/jobs`,
`/api/admin/uploads` (chunked), `/api/admin/tmdb/:id`, `/api/admin/inbox`,
`/api/admin/carousel`, `/api/admin/settings`,
`/api/admin/activity/stream` (SSE).

There is deliberately **no `/api/progress`**. Resume positions never leave the
browser — see *Continue watching without accounts* above.

---

## Project structure

    backend/             Dart API, compiled to a native executable
      bin/server.dart    bootstrap, routing, SPA fallback, graceful shutdown
      lib/api_router.dart  the path router (see the note below)
      lib/routes/        public, stream (the hot path), admin
      lib/src/           ffprobe, tmdb, ingest, auth, paths, activity, config, db
    frontend/            Flutter Web client
      lib/design/        tokens, glass, aurora, tilt, shared primitives
      lib/widgets/       MovieCard, MovieRow, MovieGrid, AppHeader, Carousel
      lib/features/      home, browse, detail, watch, watchlist, admin/*
      lib/core/          API client, device identity, resumable uploader
    docker/              apt-install.sh (mirror fallback)
    docs/                design and planning documents
    scripts/             dev.sh, deploy-pi.sh

### Why there is a hand-written router

`backend/lib/api_router.dart` exists because shelf cannot express mounting a
sub-router, and the admin tree needs its auth gate applied *around* it rather than
per-route. Every avenue fails a different invariant: `Request.change(path:)` only
extends `handlerPath`, never strips it; a stripped `url` must recombine with
`handlerPath` to reproduce the original path exactly; `Router.mount` passes a
non-root-relative path; and rebuilding a request by hand breaks the body, because a
`Request`'s body is a single-subscription stream and the rebuilt object consumes
it. The router therefore matches on the real path and passes the sub-path to the
gate as a plain string. The reasoning is recorded in full in that file.

---

## Security

- The admin area is protected by a signed, HttpOnly, SameSite=Strict cookie;
  sign-in is rate-limited to 10 attempts per minute.
- **The gate runs before routing**, so an unregistered path under `/api/admin` is a
  401 rather than an open endpoint. Forgetting to annotate a new admin route fails
  closed.
- **Every media request is resolved against the media root and rejected if it
  escapes it** — the classic vulnerability in hand-rolled streaming servers. The
  check is centralised in one helper so no route can bypass it.
- Uploads are restricted to a known extension list, and storage keeps a 5 GB
  free-space reserve so the machine can never be filled to failure.
- No internet exposure by default. Add a tunnel or VPN deliberately if you want
  remote access.

---

## Troubleshooting

**A page reload shows an old build.** The Flutter service worker is **disabled** in
`frontend/web/flutter_bootstrap.js`. It caches `main.dart.js` aggressively, and
because this app lives at a fixed LAN address a stale copy is served indefinitely —
an update appears simply not to have happened. If you have an old browser tab from
before this change, clear its service worker once via DevTools → Application →
Service Workers → Unregister.

**The build fails at `apt-get` with "Could not connect to deb.debian.org".**
Some networks — corporate proxies, filtered DNS — block Debian's mirrors from
inside a container. `apt-get update` **exits 0 even when every mirror fails**, so
`docker/apt-install.sh` verifies the package index actually landed and retries
against a fallback mirror. If that is blocked too, point it at one you can reach:

    docker compose build --build-arg APT_MIRROR=http://your.mirror.example

**A film plays as a black screen or refuses to start.**
It is probably not browser-safe (MKV, HEVC, or AC3 audio). The library shows a
**CONVERT** badge on those; open the film in **Admin → Library** and choose
*Convert*. It runs in the background at low priority.

**Storage looks full.** The admin dashboard shows free space and says plainly that
the total is a lower bound — it is computed as free space plus the library, so
other files on the volume are invisible to it. The server refuses uploads that
would leave less than 5 GB free.

---

## Status

Built and verified: the Dart backend compiles to a clean native binary
(`dart analyze` clean), the Flutter client passes `flutter analyze` clean and builds
for web, the API answers every public and admin route with the correct status codes,
and **HTTP Range streaming is byte-exact** for open ranges, open-ended ranges, suffix
ranges, the no-Range bounded case, and the 416 case.

`flutter test` runs 15 tests and passes in about seven seconds. Twelve of them mount
the **real app** at every route — the public site, browse with query parameters, a
film detail page, the watchlist, the admin sign-in, a deep admin link, the 404, the
player, a malformed watch id, and three phone-width layouts — using the app's own
route table rather than a stand-in. With no API in a test, each screen lands on its
own error or empty state, so what those tests verify is that the shell, the router,
the theme and every screen's failure path construct without throwing: exactly the
state a fresh deployment is in before the server is up.

The backend has also been run from its compiled bundle with `WEB_ROOT` pointed at the
Flutter build, and checked for the things that go wrong silently — the admin gate
returns 401 both unauthenticated and for an unregistered path (so it fails closed),
and a percent-encoded path traversal in a slug returns 404.

Bugs found and fixed during the port, none of which were visible from reading the
original:

- **shelf cannot mount a sub-router.** Four separate approaches each tripped a
  different `Request` invariant, including one that consumes the request body
  (surfacing later as *"The 'read' method can only be called once"* inside the
  login handler). Hence the hand-written router.
- **The admin gate was applied at the wrong time.** Stamping the gate onto routes
  at registration left every route registered afterwards ungated; the gate now
  lives on the router and is consulted at dispatch, so ordering cannot defeat it.
- **`dart compile exe` no longer works** once a package declares native assets, and
  `package:sqlite3` does. The build uses `dart build cli` and ships the resulting
  bundle.
- **A hand-rolled poster skeleton overflowed its shelf by 20 px**, painting
  overflow stripes over the home page's loading state. Caught by a widget test, not
  by inspection; the strip height is now derived from the card width instead of
  hard-coded.
- **`Glass.blur` was computed and then discarded**, so glass panels were tinted but
  never actually blurred the backdrop behind them. `BackdropGlass` had the same
  variable misnamed as a radius while holding a blur sigma.
- **The Flutter service worker silently served a stale build**, which presented as
  an app that booted to an empty pane with no error anywhere.
- **`TiltCard` hangs `flutter test`**, burning a core with no error. Bisected to that
  widget: all of its primitives pass individually, and so does the same nesting with
  the gloss bypassed. The card's layout coverage is therefore parked under
  `frontend/test/parked/` rather than left in the suite, where it would hang CI. This
  is a harness limitation, not a production defect — the app builds and runs with the
  widget — but it is the reason no test renders a `MovieCard` with film data.

Not yet done: the WebGL hero (Phase 7 in [docs/00-plan.md](docs/00-plan.md)) and
deployment to real Pi hardware.

**The Docker image does not build on the development machine.** `docker build` was
run and got as far as the Flutter stage — which succeeded, in 101 seconds — and every
runtime-stage step, including the apt install and the UID-1000 user creation. It then
failed at one step, and only one:

    Got TLS error trying to find package lints at https://pub.dev.

Every outbound TLS connection from inside a container on that machine fails, which is
an environment problem rather than a Dockerfile problem: DNS resolves, the clock
matches, image pulls work, and the same requests succeed from the host. So the
multi-stage assembly, the `COPY --from` paths, the apt helper and the Flutter build
are all demonstrated, while the final image assembly is not. Three real Dockerfile
bugs were found and fixed during the attempt — a shadowed `APT_MIRROR` build arg, an
`--offline` pub get that could never work in a stage with an empty cache, and an inert
`.dockerignore` negation. See
[docs/04-open-questions.md](docs/04-open-questions.md) for the full breakdown, and for
the confirmed workaround.
