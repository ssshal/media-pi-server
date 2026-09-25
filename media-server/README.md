# Amber Cinema — Media Server

A self-hosted **movie streaming website** for a Raspberry Pi: a public cinema-style
site anyone on the network can watch, plus a password-protected admin panel for
uploading films and their details.

Runs in **Docker**. Amber-accented glassmorphism, 3D card tilt, motion throughout.

---

## Quick start (Docker)

    cp .env.example .env
    # edit .env — at minimum set ADMIN_PASSWORD and SESSION_SECRET
    docker compose up --build

Then open:

- **http://localhost:8080** — the public site
- **http://localhost:8080/admin** — the admin panel

Add a film from **Admin → Add a film**: pick the file, paste a TMDB id, upload.
It appears on the public site immediately.

> On the Raspberry Pi the same `docker compose up --build` builds natively for
> arm64. See [docs/01-pi-recon.md](docs/01-pi-recon.md) for the recommended
> storage layout, and use `./scripts/deploy-pi.sh` to deploy from your machine.

## Local development (hot reload)

    ./scripts/dev.sh

API on `:8080`, UI with HMR on `:5173` (Vite proxies `/api` and `/media`).

---

## What it does

### Public site — no login, ever

- **Home**: an image carousel at the top, then a Continue Watching shelf, a
  Recently Added shelf, and the whole library below it as a grid that loads the
  next page as you scroll to the bottom.
- **Browse**: genre, year and sort filters, plus instant search.
- **Film detail**: backdrop, synopsis, genre chips, technical details, and a cast
  carousel that separates actors and actresses.
- **Player**: [Vidstack](https://vidstack.io) re-skinned onto the amber theme —
  scrubbing, playback speed, volume, picture-in-picture, AirPlay and Chromecast,
  captions, double-tap-to-seek gestures, fullscreen, keyboard shortcuts,
  auto-hiding controls, and **"Resume from 42:17"**. Everything ships in the
  bundle, so playback needs no outbound network.

  Note for anyone touching `package.json`: `@vidstack/react`'s npm `latest` tag
  still points at a stale 0.6.x, so the version is pinned explicitly. Installing
  it as an unpinned dependency silently downgrades the player by years.
- **Watchlist**, saved per device.
- Responsive from 360 px up, with a **Lite mode** toggle that disables blur and
  animation for low-powered devices.

### Continue watching without accounts

There is no login and no user table. Each browser generates one opaque random id
stored in `localStorage`, and progress is saved against it every few seconds and
on tab close (`sendBeacon`). That is the entire identity system.

The honest limitation: history belongs to a browser, not a person. Clearing site
data resets it, and it does not follow you to another device.

### Admin panel

- **Dashboard**: library stats with animated counters, a storage ring, a
  **live viewer feed** over SSE, and the conversion queue.
- **Library**: table of every film with inline actions — edit, feature, queue
  conversion, move to bin, restore, purge.
- **Add a film**: drag-and-drop file, **TMDB id input** with a live preview of the
  poster, synopsis and cast, then a resumable upload.
- **Inbox**: bulk import for files copied onto the Pi directly.
- **Carousel**: upload, caption, reorder and delete the images shown at the top of
  the home page. Every upload is re-encoded to a 1920x1080 frame, so any photo
  shape fits without the layout shifting.
- **Settings**: site name, four accent presets with live preview, downloads toggle.

---

## How it works

### Direct play — no live transcoding

The Raspberry Pi 5 has no hardware video encoder, so the design deliberately
avoids transcoding entirely:

    upload -> ffprobe reads codec/size/duration
           -> browser-safe (MP4/MOV, H.264 + AAC)?  -> publish as-is
           -> not safe (MKV, HEVC, AC3)?            -> queue an OFFLINE ffmpeg
                                                       conversion, then publish

At watch time the server only reads bytes off disk and hands them to the browser
over **HTTP Range requests**, so playback starts instantly, seeking is free, and a
6 GB film costs the server one file descriptor and a socket — never memory.

**Multiple viewers work because the CPU is barely involved.**

### Resumable uploads

Files are sent in 8 MB chunks. If the connection drops mid-upload, the client asks
the server how far it got and continues from there. The browser never holds the
whole file in memory.

### Stack

| Layer | Choice |
|---|---|
| Frontend | React 19 + TypeScript + Vite + Tailwind v4 |
| Animation / 3D | CSS keyframes + transitions, CSS-3D card tilt — no animation library |
| Backend | Fastify (Node 24) |
| Database | SQLite (better-sqlite3) |
| Media | ffmpeg / ffprobe |
| Metadata | TMDB (optional) |
| Packaging | Docker, one image, multi-stage |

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
| `NICE_LEVEL` | `10` | Priority for background ffmpeg jobs |

The server logs a warning on startup if it detects an unsafe default.

### Optional: TMDB metadata

Without a key everything still works — you type the details yourself. With a free
[key](https://www.themoviedb.org/settings/api), entering a film's TMDB id while
uploading fills in the title, year, runtime, rating, age rating, synopsis, genres
and the **full cast with photos**, and downloads the poster and backdrop.

Find the id in a TMDB URL: `themoviedb.org/movie/`**`27205`**.

**Both credential types work.** TMDB issues two, and they are not
interchangeable — a v3 *API Key* (32 hex characters) and a v4 *Read Access Token*
(a long JWT starting `eyJ`). Either one pasted into `TMDB_API_KEY` is detected and
authenticated the right way.

**If posters look like video frames**, your network is blocking
`image.tmdb.org` while allowing `api.themoviedb.org`. Metadata still arrives
correctly; only the artwork is substituted with a frame grabbed from the film.
The server logs this once per run and then stops retrying, rather than stalling
every import on a connection timeout. Allow-list `image.tmdb.org` if you want the
real artwork.

---

## API

**Public** (no auth): `GET /api/movies`, `/api/movies/:slug`,
`/api/movies/:slug/similar`, `/api/movies/:id/stream` (Range-aware),
`/api/genres`, `/api/progress/:deviceKey`, `POST /api/progress`,
`/api/watchlist/:deviceKey`, `POST /api/watchlist`, `POST /api/presence`,
`/api/health`.

**Admin** (cookie): `POST /api/admin/login|logout`, `/api/admin/stats`,
`/api/admin/movies` (CRUD, `/restore`, `/purge`, `/feature`, `/convert`),
`/api/admin/uploads` (chunked), `/api/admin/tmdb/:id`, `/api/admin/inbox`,
`/api/admin/settings`, `/api/admin/activity/stream` (SSE).

---

## Project structure

    server/            Fastify API
      routes/          public, stream (the hot path), admin
      lib/             ffprobe, tmdb, ingest, auth, paths, activity
      db.ts            schema + query helpers
    src/               React frontend
      components/      Glass, TiltCard, MovieCard, MovieRow, Carousel
      pages/           Home, Browse, Detail, Watch, Watchlist, admin/*
      lib/             api client, device identity, resumable uploader
    docs/              design and planning documents
    scripts/           dev.sh, deploy-pi.sh

---

## Security

- The admin area is protected by a signed, HttpOnly, SameSite=Strict cookie;
  sign-in is rate-limited to 10 attempts per minute.
- **Every media request is resolved against the media root and rejected if it
  escapes it** — the classic vulnerability in hand-rolled streaming servers.
- Uploads are restricted to a known extension list, and storage keeps a 5 GB
  free-space reserve so the machine can never be filled to failure.
- No internet exposure by default. Add a tunnel or VPN deliberately if you want
  remote access.

---

## Troubleshooting

**The build fails at `apt-get` with "Could not connect to deb.debian.org".**
Some networks — corporate proxies, filtered DNS — block Debian's mirrors from
inside a container. The build already detects this and retries against a fallback
mirror automatically. If that fallback is blocked too, point it at one you can
reach:

    docker compose build --build-arg APT_MIRROR=http://your.mirror.example

**A film plays as a black screen or refuses to start.**
It is probably not browser-safe (MKV, HEVC, or AC3 audio). The library shows a
**CONVERT** badge on those; open the film in **Admin → Library** and choose
*Convert*. It runs in the background at low priority.

**Storage looks full.** The admin dashboard shows free space; the server refuses
uploads that would leave less than 5 GB free.

---

## Status

Built and verified end-to-end **both** natively and inside the Docker image:
chunked upload, ingest, ffprobe, poster generation, Range streaming (206/416),
resume positions, watchlist, admin CRUD, soft delete and restore, SPA routing, and
the rendered UI (glass blur, amber accent, film grain, 3D tilt).

Two bugs were found and fixed by testing in Docker rather than on the host, since
neither reproduces locally:

- `fs.rename` fails with **EXDEV** when moving a finished upload into the media
  volume, because `media`, `inbox`, `cache` and `db` are separate volumes. Uploads
  are now moved with an EXDEV-safe copy-and-delete fallback.
- The CSS pipeline was emitting only `-webkit-backdrop-filter`, silently
  disabling the glass blur in Chromium. Declaring the property unprefixed lets the
  build add the prefix itself and keep the standard property.

Not yet done: the WebGL hero (Phase 7 in [docs/00-plan.md](docs/00-plan.md)) and
deployment to real Pi hardware.
