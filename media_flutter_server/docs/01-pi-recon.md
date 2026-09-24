# Raspberry Pi reconnaissance and deployment

Direct from the original's reconnaissance. The port changes none of this — the
hardware facts are what they are, and the design follows from them.

## The hardware

**Raspberry Pi 5, 4 GB RAM.** Raspberry Pi OS 64-bit (Bookworm). Docker.

### The fact the whole design follows from

    $ vcgencmd codec_enabled H264
    H264=disabled

**The Pi 5 has no hardware H.264 encoder.** It has a decoder, which is what makes
playback of an already-encoded file cheap, but nothing that can encode.

The consequence is that live transcoding is not merely undesirable here — it is
impossible to do in real time. Software H.264 encoding on four ARM cores cannot keep
up with a feature film. So the server **never transcodes on demand**: it serves the
original bytes and lets the browser decode. Anything the browser cannot play is
converted offline, in a queue, at low priority.

This is why concurrent viewing works: the CPU is barely involved in serving a film.
A 6 GB file costs one file descriptor and one socket, whatever its bitrate.

## Storage layout

The SD card holds the OS. **The library belongs on a USB 3.0 SSD**, and so does the
database.

    /mnt/media/library   finished films
    /mnt/media/inbox     drop files here for bulk import
    /mnt/media/cache     posters, backdrops, filmstrip sprites
    /mnt/media/db        media.db

    sudo mkdir -p /mnt/media/{library,inbox,cache,db}
    sudo chown -R 1000:1000 /mnt/media

The database's placement matters more than it looks. SQLite's WAL mode does a great
deal of small writing — that is the worst possible access pattern for flash, and an
SD card will wear out under it. Both the media and the database belong on the SSD.

UID 1000 is the first user on Raspberry Pi OS, and the container runs as 1000
(`PUID`/`PGID` build args), so bind mounts need no further permission work.

Then in `docker-compose.yml`, replace the named volumes with the bind mounts in the
commented block at the bottom of that file.

## Network

**Use wired Ethernet.** The Pi 5 has gigabit Ethernet; Wi-Fi was the limiting factor
in the original's measurements. Wired roughly quadruples how many people can watch
at once and removes stutter.

Give the Pi a DHCP reservation. `raspberrypi.local` works via mDNS, but a stable
address is what makes a bookmark dependable.

## Sizing

| Resource | Note |
|---|---|
| RAM | 4 GB is ample. The server holds no film in memory; the streaming path uses a 64 KiB chunk buffer. |
| CPU | Playback is nearly free. Conversions are the only heavy work, and they run one at a time at `nice` 10. |
| Disk | A 500 GB–1 TB SSD gives room for a real library. The server keeps a 5 GB free-space reserve and refuses uploads that would cross it. |
| Network | Gigabit wired for 1080p direct play to several viewers. |

The image is built **on the Pi** (`docker compose build` there, or
`./scripts/deploy-pi.sh`), natively for arm64. Cross-building is not used: it needs
an arm64 toolchain and qemu on the development machine, produces a slower image, and
can succeed while producing a binary that cannot run — which is only discovered on
deployment.

## Deploying

    ./scripts/deploy-pi.sh

which rsyncs the source, builds on the Pi, restarts the container and waits for the
health check. It refuses to run if Docker or the Compose plugin is missing, and
prints the logs if the container never becomes healthy.

## First-run checklist

1. `cp .env.example .env` and set `ADMIN_PASSWORD` and `SESSION_SECRET`
   (`openssl rand -hex 32`). The server warns at startup while they are defaults.
2. `docker compose up --build` (or `./scripts/deploy-pi.sh`).
3. Open `http://<pi>:8080` — the public site should render.
4. Open `http://<pi>:8080/admin`, sign in, and confirm the dashboard shows disk free.
5. Upload one film and play it. Confirm resume works: play, seek, reload, and check
   that the position survived.
6. `docker compose down` should stop cleanly rather than waiting for the timeout —
   that is what confirms `tini` is forwarding signals and the WAL is closing.

## If something is wrong

**A film plays as a black screen.** It is probably not browser-safe (MKV, HEVC, or
AC3 audio). The library shows a CONVERT badge; convert it from the admin library.

**Posters look like film frames.** The network is blocking `image.tmdb.org` while
allowing `api.themoviedb.org`. Metadata is still correct; only the artwork is
substituted. Allow-list `image.tmdb.org` for the real thing.

**Storage looks full.** The admin dashboard shows free space and says plainly that
the total is a lower bound — it is computed as free space plus the library, so other
files on the volume are invisible to it.

**A page reload shows an old build.** The Flutter service worker should be off (see
`frontend/web/flutter_bootstrap.js`). A browser tab from before that change may still
have one registered; clear it once via DevTools → Application → Service Workers →
Unregister.
