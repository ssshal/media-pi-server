# Amber Cinema — Media Server

A self-hosted **movie streaming website** for a Raspberry Pi: a public cinema-style
site anyone on the network can watch, plus a password-protected admin panel for
uploading films and their details.

Runs in **Docker**. Glassmorphism, 3D card tilt, motion throughout — and **six themes**,
from amber to a light one, chosen in the admin panel.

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

## Deploying to the Pi

The live site runs on the Raspberry Pi at **http://entertainment.local/**
(user `sss`, project in `/home/sss/media-server`, `HOST_PORT=80`).

    ./scripts/deploy-pi.sh        # rsync the source, rebuild on the Pi, restart
    SKIP_BUILD=1 ./scripts/deploy-pi.sh     # restart only, no rebuild

The script builds **natively on the Pi** (arm64, 5–15 minutes) and keeps the
previous image as `amber-cinema:rollback-<timestamp>` so a bad build is one
`docker tag` from being undone.

### Where the files actually live

Everything the server stores is a **bind mount onto the Pi's own disk**, not
anything inside the container — the same file, not a copy:

| On the Pi | In the container | Holds |
|---|---|---|
| `/mnt/media/library/` | `/data/media` | films, plus `music/` and `books/` |
| `/mnt/media/db/media.db` | `/data/db/media.db` | the whole catalogue |
| `/mnt/media/cache/` | `/data/cache` | posters, backdrops, sprites |
| `/mnt/media/inbox/` | `/data/inbox` | watch folder for bulk imports |

So a film can be dropped straight into `/mnt/media/library` with `scp`, and a
song or a book into the `music/` and `books/` folders beside it. Rebuilding or
replacing the container never touches any of it.

> **Two files on the Pi are deliberately never overwritten by a deploy:**
> `.env` (the real site name, port, TMDB key and admin password) and
> `docker-compose.yml` (its copy carries the bind mounts above; the one in this
> repo still declares named volumes). `deploy-pi.sh` excludes both and refuses
> to run if the Pi's compose file has lost its library mount.

> `/mnt/media` sits on the Pi's SD card today — there is no external SSD
> attached. Fine for a small library; worth moving before it grows, since SD
> cards wear out. See [docs/01-pi-recon.md](docs/01-pi-recon.md).

## Local development (hot reload)

    ./scripts/dev.sh

API on `:8080`, UI with HMR on `:5173` (Vite proxies `/api` and `/media`).

---

## What it does

### Public site — no login, ever

- **Home**: an image carousel at the top, an optional **ads banner** uploaded from
  the admin panel directly beneath it, and then three shelves — the **20 newest
  films** as a poster grid, the **20 newest songs** as a tracklist, and the **20
  newest books** as a list. Each shelf ends in a "see more" link through to the
  page that holds the whole collection with search and filters, so the front page
  is three small requests rather than whole libraries. The banner is the admin's
  own artwork, shown at its own aspect ratio, inset from the edges of the screen
  and with nothing drawn over it; with no image uploaded the section is skipped
  entirely.
- **Browse**: genre, year and sort filters, plus instant search — the whole film
  collection.
- **Music**: every song as a text list — name and singer, nothing else — with
  one search box that matches **either** the song or the singer, a filter by
  singer, and sorting by date, song, singer or length. Nothing in the list is
  graphical: no cover, no placeholder tile, no icon. Clicking a song opens a
  deliberately minimal player: the two lines of text and the browser's own audio
  controls.
- **Books**: PDFs read in the browser's own viewer, in a full-window reader with
  the title and author in a slim bar above it. Search by title or author, filter
  by author, sort by date, title, author or size. No covers to generate.
- **Film detail**: backdrop, synopsis, genre chips, and one glass panel holding the
  technical details as a grid and the cast as a name-and-role list.
- **Player**: [Vidstack](https://vidstack.io) re-skinned onto the amber theme —
  **starts automatically**, with a loading overlay covering the wait, then
  scrubbing, playback speed, volume, picture-in-picture, AirPlay and Chromecast,
  captions, double-tap-to-seek gestures, fullscreen, keyboard shortcuts,
  auto-hiding controls, and **"Resume from 42:17"**. Everything ships in the
  bundle, so playback needs no outbound network.

  A browser that refuses to autoplay with sound gets the film started muted
  instead, with a "tap for sound" pill — that forced mute is never written to the
  viewer's saved settings.

  Note for anyone touching `package.json`: `@vidstack/react`'s npm `latest` tag
  still points at a stale 0.6.x, so the version is pinned explicitly. Installing
  it as an unpinned dependency silently downgrades the player by years.
- **Watchlist**, saved per device.
- Responsive from 360 px up, with a **Lite mode** toggle that disables blur and
  animation for low-powered devices.
- **Six themes** — Amber (default), Midnight, Nord, Forest, Daylight and Blush — plus
  an accent preset layered on top. See *Themes* below.

### Music and books — why they look so plain

Everything in the film library is built around artwork: posters, backdrops, a
hero carousel, generated thumbnails. Music and books have deliberately none of
it. There is no artwork column in either table, no image is generated on upload,
and the public pages render text and nothing else — a song is a title and a
singer, a book is a title and an author.

That is what was asked for, and it also happens to be what a Raspberry Pi is good
at: adding a hundred songs is a hundred file writes with an ffprobe each, with no
image pipeline to run and no thumbnails to ever invalidate.

Books are read by the browser's own PDF viewer — the file is served with
`application/pdf`, honest `Content-Range` responses and an `inline` disposition,
and the reader page puts it in an iframe. Nothing needs converting, and page
layout, zoom, text search, selection and printing are the viewer's, not ours.


### Themes

The site's look is a **theme**: a complete set of design tokens — ground, ink, glass,
hairlines, shadows, status colours and an accent trio — declared once in
`src/index.css`. A component never knows which theme is active, so switching themes
re-skins everything, public site and admin panel alike, with no reload and no
conditional CSS.

| Theme | Ground | Notes |
|---|---|---|
| **Amber** *(default)* | warm near-black | The original design |
| **Midnight** | neutral charcoal | The dark theme: no warm cast |
| **Nord** | blue slate | Cold and quiet |
| **Forest** | deep green-black | Warm without orange |
| **Daylight** | warm paper | **The light theme** |
| **Blush** | rose paper | **Light**, softer |

Three things are deliberately **not** themed, and the reasoning is in the code:

- **The film player.** It is a dark theatre in every theme. Its controls read fixed
  `--player-ground`/`--player-ink` rather than the theme's ink and ground — in a light
  theme those invert, which would put near-black controls on a black player.
- **Anything drawn over artwork or over video** — carousel dots, the progress bar, a
  poster's badge, the loading overlay, the "tap for sound" pill. They use the fixed
  `--color-scrim` and `--color-art-*` tokens. A paper-coloured wash over a film is a
  defect, not a theme.
- **The PDF reader**, which is the browser's own viewer in an iframe with its own
  colour scheme.

Each theme also carries a `color-scheme`, so the parts of the interface the browser
draws — scrollbars, `<select>` popups, and the native `<audio controls>` on the music
page — match the site instead of fighting it.

`npm run check:themes` audits all six themes: it reads the tokens out of
`src/index.css` and asserts the contrast ratios the app actually renders (body text
≥ 4.5:1, secondary ≥ 3:1, text on an accent button ≥ 4.5:1), plus that the
over-artwork and player tokens are identical in every theme.

### Continue watching without accounts

There is no login and no user table. Each browser generates one opaque random id
stored in `localStorage`, and progress is saved against it every few seconds and
on tab close (`sendBeacon`). That is the entire identity system.

The honest limitation: history belongs to a browser, not a person. Clearing site
data resets it, and it does not follow you to another device.

The home page used to show this as a "Continue watching" shelf. It no longer does
— resume still works, from the film page's **Resume** button and the player's
"Resume from 42:17", but the front page no longer reads a viewer's history at all.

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
- **Ads banner**: add, replace or remove the single image shown under the carousel.
  Unlike every other image in the panel it is not cropped — it keeps the shape it
  was drawn in — and removing it takes the section off the home page.
- **Music**: add songs by drag-and-drop (several at once, each with an editable
  title and singer guessed from the filename), rename them and correct the singer
  inline, and delete them. The server probes every upload with ffprobe and refuses
  anything that is not audio.
- **Books**: the same, for PDFs — upload several, edit title and author inline,
  open one to check it renders, delete. The file's own header is checked, not its
  name, so a document that is not really a PDF is refused.
- **Settings**: site name, six themes with live preview, five accent choices,
  downloads toggle.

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
| Animation / 3D | Framer Motion, CSS-3D card tilt |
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
`/api/movies/:id/download` (the same file, served as an attachment),
`/api/genres`, `/api/progress/:deviceKey`, `POST /api/progress`,
`/api/watchlist/:deviceKey`, `POST /api/watchlist`, `POST /api/presence`,
`/api/health`.

**Public, music and books**: `GET /api/tracks` (`q`, `artist`, `sort`, `limit`,
`page`), `/api/tracks/artists`, `/api/tracks/:id`, `/api/tracks/:id/stream`
(Range-aware), `/api/tracks/:id/download`; `GET /api/books` (`q`, `author`,
`sort`, `limit`, `page`), `/api/books/authors`, `/api/books/:id`,
`/api/books/:id/file` (Range-aware, `application/pdf`),
`/api/books/:id/download`. `q` searches both the title and the person, because
that is the only search anyone wants from either library.

Every media type has a `/download` twin of its streaming route: identical bytes
and identical range handling, with `Content-Disposition: attachment` and the
item's real filename — `Amélie (2001).mp4`, `Test Song.mp3`, `Dune.pdf`. The
name is sent as both an ASCII fallback and the RFC 5987 `filename*` form, so a
title outside latin-1 is saved correctly instead of turning the response into a
500. Nothing is buffered on the server, so a download costs the Pi the same file
descriptor and socket as a stream.

**Admin** (cookie): `POST /api/admin/login|logout`, `/api/admin/stats`,
`/api/admin/movies` (CRUD, `/restore`, `/purge`, `/feature`, `/convert`),
`/api/admin/uploads` (chunked), `/api/admin/tmdb/:id`, `/api/admin/inbox`,
`/api/admin/tracks` and `/api/admin/books` (upload with `filename`, `title`,
`artist`/`author` in the query string; `PATCH` to rename; `DELETE` removes the
row *and* the file), `/api/admin/settings`, `/api/admin/activity/stream` (SSE).

---

## Project structure

    server/            Fastify API
      routes/          public, stream (the hot path), music, books, admin, admin-library
      lib/             ffprobe, tmdb, ingest, library (music/book ingest), auth,
                       paths, serve-file (Range helper), activity
      db.ts            schema + query helpers
    src/               React frontend
      components/      Glass, TiltCard, MovieCard, MovieRow, Aurora, TrackList, BookList
      pages/           Home, Browse, Detail, Watch, Watchlist, Music, Track, Books,
                       BookReader, admin/*
      lib/             api client, device identity, resumable uploader
    docs/              design and planning documents
    scripts/           dev.sh, deploy-pi.sh

`routes/stream.ts` and `lib/serve-file.ts` are two different Range
implementations on purpose: the first serves `<video>` and always answers `206`
with a bounded chunk (an Android Chrome workaround), the second serves audio and
PDFs with ordinary `200`/`206` semantics, which is what a PDF viewer needs in
order to lay out a document and jump around inside it.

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
the rendered UI (glass blur, amber accent, aurora, 3D tilt).

Music and books were verified the same way, against the running server: uploading
a song and a PDF (and having a fake audio file and a fake PDF refused), renaming
and re-crediting both, searching by song, by singer and by author, filtering by
singer, playing a song to the end of its duration in the browser, and reading a
PDF through the browser's viewer inside the reader page. Deleting from the admin
panel was confirmed to take the file off the disk with the row.

Three bugs were found and fixed by testing rather than by reading:

- `fs.rename` fails with **EXDEV** when moving a finished upload into the media
  volume, because `media`, `inbox`, `cache` and `db` are separate volumes. Uploads
  are now moved with an EXDEV-safe copy-and-delete fallback.
- The CSS pipeline was emitting only `-webkit-backdrop-filter`, silently
  disabling the glass blur in Chromium. Declaring the property unprefixed lets the
  build add the prefix itself and keep the standard property.
- Fastify treats a value returned from an async handler as a payload to serialise,
  so a route that streamed a file and then returned its helper's boolean result
  sent the headers and **an empty body**. The Range helper returns the reply
  instead — the same shape `routes/stream.ts` already used, which is why only the
  new routes were affected.

Not yet done: the WebGL hero (Phase 7 in [docs/00-plan.md](docs/00-plan.md)) and
deployment to real Pi hardware.
