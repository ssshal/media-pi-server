# 02 — Architecture & Technology Decisions

Every choice below is justified against the constraints in
[01-pi-recon.md](01-pi-recon.md): 4 GB RAM, 4 slow cores, no hardware encoder,
and a production system already running on the same board.

---

## 1. The decision that defines the product: no live transcoding

A normal media server transcodes. **Ours must not.** The Pi cannot do it.

Instead we follow the **"store it ready, stream it raw"** model:

    Admin drops in a movie file
            │
            ▼
    ffprobe reads codec/size/duration  (cheap, one-off, seconds)
            │
            ├─ File is browser-safe (MP4/MOV, H.264 + AAC)?  ──► Publish as-is
            │
            └─ File is NOT browser-safe (MKV, HEVC, AC3, AV1)? ──► Queue an
               OFFLINE conversion job (runs once, in the background, nice'd,
               one job at a time) → produces a web-safe MP4 → then publish

    At watch time: the server does nothing but read bytes off disk and hand
    them to the browser. CPU cost ≈ 0. This is what makes 4-8 concurrent
    viewers possible on a 4-core Pi.

**Web-safe target format:** MP4 container, H.264 (High profile, level 4.0),
AAC-LC audio, **+faststart** (moov atom moved to the front) so the browser can
start playing before the whole file arrives.

**Why this matters:** it also gives us instant seeking, instant playback start,
and near-zero CPU per viewer. It is the difference between "works" and "melts".

### The offline conversion queue

- One job at a time, CPU-niced so the rest of the machine stays responsive.
- Progress visible in the admin dashboard (with ETA).
- Converts at `-preset veryfast -crf 21` — quality-first, but non-realtime.
  A 2-hour 1080p film takes roughly 1.5–3 hours on a Pi 5. It runs once.
- **Optional:** also emit a 720p "low-bandwidth" derivative. Doubles storage but
  lets the player offer a quality switch. Off by default; toggle in settings.

---

## 2. The stack

### Recommendation: **Vite + React 19 SPA, Fastify (Node) API, SQLite — one container**

| Layer | Choice | Why |
|---|---|---|
| Frontend | **React 19 + Vite + TypeScript** | The richest ecosystem for exactly what you asked for: 3D, glassmorphism, animation (see [03](03-design-system.md)). |
| Styling | **Tailwind CSS v4** + custom design tokens | Fast to build a bespoke design system; v4 is a single-pass compiler. |
| Animation | **Framer Motion (motion)** | Declarative, spring physics, layout/shared-element transitions. |
| 3D | **React Three Fiber + drei** | Real WebGL 3D in the hero, plus cheap CSS-3D card tilt elsewhere. |
| Backend | **Fastify (Node 24)** | Very low memory (~80–120 MB), fast, excellent for byte-range streaming. |
| Database | **SQLite** (better-sqlite3) + **Drizzle ORM** | One file, zero admin, typed queries. Perfect for this scale. |
| Media probing | **ffprobe / ffmpeg** | Metadata extraction, posters, thumbnails, offline conversion. |
| Metadata | **TMDB API** (optional) | Auto-fill cast, posters, synopsis, runtime. |
| Packaging | **Docker + Compose**, single multi-stage image | As requested. |

### Why an SPA rather than Next.js

I considered Next.js 15 (standalone). I recommend **against** it here:

- **SEO is irrelevant.** This is a private LAN media site; nobody is Googling it.
  SSR's main advantage buys us nothing.
- **Build cost matters.** The Pi is the build machine. A Next.js production build
  is memory-hungry (2–3 GB) and slow on 4 cores; a Vite build is far lighter and
  finishes in a fraction of the time. Fewer ways for deployment to fail.
- **Runtime footprint.** A static bundle + Fastify is lighter than a Next server,
  leaving more RAM free for serving video.
- **Full control of the streaming route**, which is the one performance-critical
  piece of the whole product.

If you specifically want server-side rendering later, it is a contained change —
the API and design system carry over unchanged. I have listed it as an open
question rather than deciding silently.

---

## 3. The streaming engine (the performance-critical part)

A dedicated range-aware route:

    GET /api/movies/:id/stream

Responsibilities:
1. Read the `Range: bytes=start-end` header.
2. Reply **206 Partial Content** with `Content-Range`, `Accept-Ranges: bytes`,
   `Content-Length`, and the correct MIME type.
3. Stream the slice with a **file read stream** — never load the file into memory.
4. Support HEAD (players probe with it), multi-range fallback, and `If-Range`.
5. Log playback starts for the "watched" statistics.

**Hard rule:** a 6 GB movie must never be buffered in Node's memory. We stream
with `fs.createReadStream(path, { start, end })`, and we honour client disconnect
to abort the stream immediately.

This is what gives: instant seek, instant start, resumable playback, and stable
behaviour when several people scrub the same film at once.

---

## 4. Getting big files onto the Pi (the upload problem)

Uploading a 5 GB file from a browser over Wi-Fi is fragile — a single dropped
connection and you start over. So we support **three ingestion paths**:

| Path | How it works | Best for |
|---|---|---|
| **A. Resumable browser upload** | **tus** protocol (tus-js-client + @tus/server): chunked, resumable, survives disconnects. Writes straight to disk; never buffers the whole file in RAM. | Adding one film from the admin UI anywhere on the network. |
| **B. Watch folder (recommended for bulk)** | Admin copies files into the media inbox via SMB/scp/USB. The server watches the directory, auto-detects new files, probes them, and queues them for review. | Loading 20 films at once. Far faster and rock-solid. |
| **C. Import from URL** | Server downloads a direct link in the background. | Grab-and-go. |

**My recommendation:** ship A and B together. A is the polished experience you
described; B is what you will actually use when loading a real library.

All three feed the **same ingestion pipeline**: probe → convert-if-needed → fetch
metadata → save → publish.

---

## 5. Continue watching, with no login

You asked for resumption with public access. Here is the honest design:

**Primary mechanism — per-device, in localStorage.** No accounts, no cookies
required, works instantly:

    device_key  = random UUID generated once per browser, kept in localStorage
    progress    = { movieId, positionSec, durationSec, completed, updatedAt }

- Saved every ~5 s while playing, plus on pause, seek, and page-hide
  (`navigator.sendBeacon` so it survives tab close).
- The player shows **"Resume from 42:17"** with a "Start over" option, and the
  film page's own button reads **Resume** instead of **Play**.
- Mostly-watched films (>92%) are treated as finished and are not offered to
  resume.

**The home page row is gone.** A "Continue watching" shelf used to sit on the
front page, resolved through `/api/movies/lookup`. It was removed on request, so
the home page no longer reads a viewer's history at all — it now makes five
requests, none of which mention this browser: the library count, the carousel, the
ads banner, and the twenty newest songs and books. Resume still works everywhere
it did, from the film page and in the player.

**Its limitation, stated plainly:** localStorage belongs to one browser on one
device. Clearing site data loses history, and progress does not follow you to
your phone or the TV.

**Optional upgrade — a "sync code".** The server can also store progress against
the device_key, and expose a short human code (e.g. `BLUE-7K4Q`) that a user can
type on another device to inherit their history. Still no accounts, still no
passwords — just a code. I recommend building this as a **toggleable extra**, off
by default, since you were explicit about wanting public access.

**Not doing:** IP-based profiling. It breaks on shared networks and NAT, is
privacy-hostile, and would make strangers share a watch history.

---

## 6. Admin access

Public users need no auth — but the admin dashboard **must** be protected, or
anyone on the network could delete your library.

**Design:** a single admin password (set via environment variable at deploy time)
that issues a signed, HTTP-only, SameSite=Strict cookie. No user table, no
registration, no password reset flow. Rate-limited login with a small lockout.
The password can be changed from Settings.

If you would rather have **no admin password at all** (pure LAN trust), say so and
I will add an explicit "trusted network mode" toggle — but I will not make it the
default.

---

## 7. Data model (SQLite)

    movies
      id, slug, title, original_title, year, release_date, runtime_sec,
      overview, tagline, director, country, language, content_rating,
      rating, poster_path, backdrop_path, trailer_url,
      file_path, file_bytes, width, height, video_codec, audio_codec, bitrate,
      status (draft | processing | published | failed),
      is_featured, view_count, created_at, updated_at

    genres
      id, name, slug

    movie_genres
      movie_id, genre_id

    people
      id, name, tmdb_id, photo_path

    movie_credits
      id, movie_id, person_id, character_name, role (actor | actress | director | writer),
      billing_order

    media_assets            -- derived files
      id, movie_id, kind (poster | backdrop | thumbnail_sprite | subtitle | derivative),
      path, bytes, width, height, label, lang, created_at

    playback_progress
      id, device_key, movie_id, position_sec, duration_sec,
      completed, updated_at

    watch_history
      id, device_key, movie_id, started_at, seconds_watched, finished

    watchlist
      device_key, movie_id, created_at

    upload_sessions         -- tus resumable uploads
      id, filename, bytes_total, bytes_received, status, created_at

    settings
      key, value            -- site name, theme, accent, featured film, toggles

    tracks                  -- music; text only, on purpose
      id, title, artist, file_path, file_bytes, duration_sec,
      audio_codec, bitrate, created_at, updated_at

    books                   -- PDFs, read by the browser's own viewer
      id, title, author, file_path, file_bytes, created_at, updated_at

Indexes on `movies.slug`, `movies.status`, full-text search over title/overview,
and `playback_progress(device_key, movie_id)`.

The two library tables are the smallest in the schema, and that is the design.
There is no artwork, no album, no series, no reading position and no page count:
a song is a title and a singer, a book is a title and an author, and the public
pages render exactly those. Nothing is derived on upload beyond one ffprobe (for
a song's duration and codec), so adding a hundred songs costs a hundred file
writes and no image work at all.

---

## 8. API surface

**Public**

    GET    /api/movies                 ?q &genre &year &sort &page &limit
    GET    /api/movies/:slug           full detail + credits
    GET    /api/movies/:slug/similar
    GET    /api/movies/:id/stream      Range-aware video  ← the hot path
    GET    /api/movies/:id/download    the same bytes, Content-Disposition: attachment
    GET    /api/movies/:id/subtitles   list of .vtt tracks
    GET    /api/genres
    GET    /api/progress/:deviceKey    resume positions for this device
    POST   /api/progress               save resume position
    POST   /api/watchlist              add / remove
    GET    /api/stats/public           library counters for the home page

    GET    /api/tracks                 ?q &artist &sort &page &limit
    GET    /api/tracks/artists         distinct singers + song counts
    GET    /api/tracks/:id
    GET    /api/tracks/:id/stream      Range-aware audio
    GET    /api/tracks/:id/download    the same bytes, Content-Disposition: attachment
    GET    /api/books                  ?q &author &sort &page &limit
    GET    /api/books/authors          distinct authors + book counts
    GET    /api/books/:id
    GET    /api/books/:id/file         Range-aware PDF, inline, for the viewer
    GET    /api/books/:id/download     the same PDF, Content-Disposition: attachment

`q` on both libraries searches the title **and** the person in one pass. There is
no separate "search by singer" endpoint because nobody thinks of those as two
different questions — you type a name and you want the song either way.

**Admin** (cookie-protected)

    POST   /api/admin/login | logout
    GET    /api/admin/stats            counts, storage, live viewers, queue
    CRUD   /api/admin/movies
    POST   /api/admin/movies/:id/publish | unpublish
    POST   /api/admin/uploads          tus endpoint (resumable)
    GET    /api/admin/uploads/:id      upload progress
    POST   /api/admin/metadata/lookup  TMDB search by title
    POST   /api/admin/movies/:id/convert   queue offline conversion
    GET    /api/admin/trash | restore | purge
    GET    /api/admin/settings | PUT
    GET    /api/activity/stream        SSE — live viewer count & playback events

    GET    /api/admin/tracks           ?q
    POST   /api/admin/tracks           raw body; ?filename &title &artist
    PATCH  /api/admin/tracks/:id       rename / re-credit
    DELETE /api/admin/tracks/:id       row and file
    GET    /api/admin/books            ?q
    POST   /api/admin/books            raw body; ?filename &title &author
    PATCH  /api/admin/books/:id
    DELETE /api/admin/books/:id        row and file

Uploads follow the same convention as artwork, carousel and ads: the body *is*
the file, streamed to disk, with the metadata in the query string. No multipart
parser anywhere in the project. Delete is a hard delete here, unlike films — a
song or a book has no bin, because there is nothing to recover but a file the
admin still has.

---

## 9. Docker topology

One service, one container. Every path the app writes is a **bind mount onto the
Pi's own filesystem** — the container holds none of the library, so a rebuild is
never a data-loss event:

    # docker-compose.yml, as deployed on the Pi
    services:
      amber-cinema:
        build: .
        image: amber-cinema:latest
        container_name: amber-cinema
        restart: unless-stopped
        ports:
          - "${HOST_PORT:-8080}:8080"          # 80 on this Pi
        volumes:
          - /mnt/media/library:/data/media     # films, music/, books/
          - /mnt/media/inbox:/data/inbox       # watch folder
          - /mnt/media/cache:/data/cache       # posters, sprites, derivatives
          - /mnt/media/db:/data/db             # media.db
        environment:
          - PORT=8080
          - MEDIA_ROOT=/data/media
          - INBOX_ROOT=/data/inbox
          - ADMIN_PASSWORD=${ADMIN_PASSWORD}
          - SESSION_SECRET=${SESSION_SECRET}
          - TMDB_API_KEY=${TMDB_API_KEY}
          - NICE_LEVEL=10                 # keep background jobs polite
        healthcheck: curl -f http://localhost:8080/api/health

They are bind mounts and not copies — the host and the container see the same
inode. Verified on the running Pi:

    host:      267628  /mnt/media/library/top-gun-maverick-2022.mp4
    container: 267628  /data/media/top-gun-maverick-2022.mp4

The image still declares `VOLUME ["/data"]`, so Docker creates one anonymous
volume mounted at `/data`. The four bind mounts above shadow its subdirectories,
so it stays empty (0 B) and is inert — it is not where anything is stored.

Songs and books are not separate volumes: the server creates `media/music` and
`media/books` inside `MEDIA_ROOT` on first start (`ensureDirectories()` in
`server/config.ts`), so they land on the same disk as the films.

Reachable at **http://entertainment.local/** — this Pi publishes the container on
host port 80 (`HOST_PORT` in its `.env`).

Why one container: fewer moving parts on a 4 GB board. No separate reverse proxy,
no separate database container. Docker's own healthcheck + `restart: unless-stopped`
handles recovery.

---

## 10. Build & deployment strategy

A genuine complication worth stating: **the dev Mac is Intel x86_64, the Pi is
arm64.** Options, in order of preference:

| | Approach | Trade-off |
|---|---|---|
| **1 (recommended)** | **Build natively on the Pi** via `scripts/deploy-pi.sh` over SSH. Multi-stage Dockerfile; the Node build gets `--max-old-space-size=2048` and the 2 GB swap absorbs peaks. | Native speed, no emulation. Slower than a laptop build (~5–15 min) and memory-tight — mitigated by Vite's light build. |
| 2 | **buildx with the Pi as a remote builder** (`--driver docker-container`, ssh endpoint). Driven from the Mac, executed on the Pi. | Same cost as #1 but fully scripted from the Mac. Slightly more setup. |
| 3 | **Cross-build on the Intel Mac via QEMU** (buildx + binfmt), ship `docker save` → scp → `docker load`. | Keeps the Pi pristine, but QEMU-emulated arm64 builds are **very** slow. Fallback only. |

Daily development happens **on the Mac** against a local container with hot
reload — fast iteration, no Pi involvement. Only production images get built for
arm64.

Deployment is one script:

    ./scripts/deploy-pi.sh       # rsync source, build on the Pi, restart, health-check

It targets `entertainment.local` as `sss` at `/home/sss/media-server`, using the
`~/.ssh/pi_ed25519` key. Everything is overridable: `PI_HOST`, `PI_USER`,
`PI_DIR`, `SSH_KEY`, and `SKIP_BUILD=1` to restart without rebuilding. Two files
on the Pi are excluded from the sync and must stay that
way: `.env` and `docker-compose.yml` — the latter because the Pi's copy holds
the bind mounts in §9 while this repo's copy still declares named volumes, so
syncing it over would start the container on empty volumes with an apparently
empty library. The script checks for that mount and aborts if it is missing.

---

## 11. Security posture (LAN-first)

- Admin cookie: HttpOnly, SameSite=Strict, signed, `Secure` when served over TLS.
- Login rate-limited with exponential backoff after repeated failures.
- **Path traversal defence on every media route** — requests resolve to a real
  path that must sit inside MEDIA_ROOT. This is the classic vulnerability in
  hand-rolled streaming servers and it gets explicit, tested handling.
- Strict allowed file type list (.mp4, .m4v, .webm, .mkv, .mov + subtitle formats).
- Uploads quota-capped; the ingest worker refuses files that would exceed the
  free-space reserve (keep 5 GB free so the Pi itself never fills).
- No internet exposure by default. If you later want remote access, we add a
  Cloudflare Tunnel or WireGuard rather than opening a port — and only on request.

---

## 12. What runs where — a sanity table

| Concern | Where | Cost on the Pi |
|---|---|---|
| UI rendering, 3D, animation | **Viewer's browser** | **Zero** |
| Serving video bytes | Pi (disk → socket) | Very low (~1% CPU/stream) |
| API + database | Pi | Low (~80–120 MB RAM) |
| Poster/thumbnail generation | Pi, once per film | Brief, background |
| Offline format conversion | Pi, once per film | Heavy but rare, nice'd, queued |
| Live transcoding | **Nowhere — not supported** | — |

That last row is the honest limitation of this hardware, and the whole design is
shaped around avoiding it.
