# 00 — Master Plan

**Status: PROPOSAL — awaiting your approval. Nothing has been installed, built, or
changed on the Raspberry Pi.**

---

## Your requirements, mapped

| # | Requirement | How it is met | Doc |
|---|---|---|---|
| 1 | Movie-website-style media server | Custom Vite/React SPA + Fastify API + SQLite, one Docker image | [02](02-architecture.md) |
| 2 | Admin panel **and** public home page | Two routes: `/` public, `/admin` password-protected | [03](03-design-system.md) |
| 3 | Admin uploads files + details (name, actors, actress…) | Resumable tus upload + watch-folder ingest + ffprobe auto-detect + TMDB auto-fill + chip cast editor | [02 §4](02-architecture.md) |
| 4 | Users browse admin-uploaded movies, responsive | Poster grid, filters, search palette, 360px→4K breakpoints | [03 §5](03-design-system.md) |
| 5 | Multiple public users watch simultaneously | **No live transcoding** — direct play via HTTP Range; ~1% CPU per stream | [02 §1, §3](02-architecture.md) |
| 6 | Per-user resume, **no authentication** | Device-scoped localStorage + beacon saves; optional shareable sync code | [02 §5](02-architecture.md) |
| 7 | Admin create / update / delete | Full CRUD, soft-delete trash, bulk actions, jobs queue | [02 §8](02-architecture.md) |
| 8 | Futuristic, classic, clean, animated, glassmorphism, 3D | "Obsidian Cinema" design system with tiered 3D and device degradation | [03](03-design-system.md) |
| 9 | Docker, language my choice | Dockerised; I recommend TypeScript end-to-end (one language, one image) | [02 §2, §9](02-architecture.md) |
| 10 | Use browsing tools to research | Done — recon + research informed the stack and the UI direction | — |
| 11 | Record everything in the workspace | This docs/ tree is the project memory | — |

---

## The four decisions that shape the build

**1. Direct play, never transcode.**
A Pi 5 has no hardware video encoder. Live transcoding is impossible at this
scale. We store web-ready files and stream bytes. Consequence: excellent
performance and concurrency — but a film whose file is not browser-compatible
gets a one-off background conversion before it plays.

**2. This runs on its own dedicated Pi.**
A separate board, a fresh SD card and a clean Raspberry Pi OS install — entirely
independent of any other project. Port 8080 is the default, background ffmpeg
jobs run CPU-niced, and nothing is shared with anything else.

**3. Resume works per-device, and I will not pretend otherwise.**
No login means no cross-device identity. localStorage is honest, instant, and
private. I offer an optional sync code for people who want more.

**4. Storage is the real limit — probably a hardware purchase.**
51 GB of SD card holds roughly 8–15 films, and repeated multi-GB writes wear the
card out. A USB 3.0 SSD is the right answer. The software works either way, so
this does not block us. **Ethernet instead of Wi-Fi is likewise free and would
roughly quadruple comfortable concurrency.**

---

## Phased roadmap

Each phase ends at a **checkpoint you can see and react to**. Nothing advances
without your go-ahead.

### Phase 0 — Planning *(this document set)* — **COMPLETE, awaiting approval**

### Phase 1 — Foundations *(the only phase needing the Pi)*
- Install Docker Engine + Compose on the Pi (apt, arm64 native).
- Create the directory tree; decide SD-card vs SSD mount point.
- Confirm port 8080 is free.
- Set up the media tree on the SSD (`/mnt/media/{library,inbox,cache,db}`).
- **Deliverable:** `docker run hello-world` succeeds and the compose stack starts.
- **Rollback:** `apt remove docker`; nothing else changed.

### Phase 2 — Skeleton & deploy pipeline
- Repo scaffold: Vite/React/TS app, Fastify API, Drizzle + SQLite schema, Dockerfile.
- docker-compose.yml, healthcheck, env template, deploy + logs scripts.
- A reachable page at `http://raspberrypi.local:8080` reading live from SQLite.
- **Deliverable:** one command deploys; the URL responds; DB migrates cleanly.
- **This proves the whole toolchain before any features are written.**

### Phase 3 — Ingestion
- Watch-folder scanner + ffprobe metadata extraction.
- Resumable tus upload endpoint and admin upload UI.
- Poster/filmstrip generation; TMDB lookup and artwork download.
- Offline conversion queue for incompatible files.
- **Deliverable:** drop an MKV in the inbox → it becomes a playable, illustrated entry.

### Phase 4 — Design system & public library
- Tokens, glass primitives, typography, aurora background, motion presets.
- Header, hero, rows, browse grid, detail page, responsive + a11y pass.
- **Deliverable:** the site looks finished, populated with sample films.

### Phase 5 — Player & resume
- Range streaming route hardened (seek, HEAD, abort-on-disconnect, path safety).
- Custom glass player with shortcuts, previews, subtitles.
- Progress saving, Continue Watching row, resume toast.
- **Deliverable:** close the tab mid-film, come back, resume exactly where you left.

### Phase 6 — Admin dashboard
- Overview with live-viewer SSE, library table, upload wizard, edit, trash, jobs, settings.
- **Deliverable:** you can run the whole library from the UI, no shell.

### Phase 7 — 3D, animation & polish
- WebGL hero, card tilt, shader background, boot sequence, micro-interactions.
- Device tiering + Lite mode, performance budget pass, load test with concurrent
  streams on the real Pi.
- **Deliverable:** the design-vision build, measured on real hardware.

### Phase 8 — Hardening & handover
- Automated backups of the SQLite DB, retention rules, log rotation, failure recovery.
- Operator documentation and a runbook written specifically for this Pi.
- **Deliverable:** documented system you can maintain without me.

---

## Risks and how I handle them

| Risk | Severity | Mitigation |
|---|---|---|
| SD card fills or wears out | High | Free-space reserve, storage warnings, SSD recommendation, capacity ring in admin. |
| SD card fills or wears out | High | Free-space reserve (5 GB floor), storage warnings, SSD recommendation, capacity ring in admin. |
| Wi-Fi can't carry several streams | High | Measure early with a real concurrency test; recommend Ethernet; optional pre-generated 720p derivatives. |
| Pi build runs out of memory | Medium | Vite (light build), `--max-old-space-size`, 2 GB swap, offline build fallback from the Mac. |
| Unsupported file format discovered late | Medium | Detect at ingest via ffprobe, explain clearly, queue conversion — never a silent failure. |
| User expects cross-device resume | Medium | Stated openly; optional sync code offered as the fix. |
| 4K files | Medium | Direct play may stutter over Wi-Fi and browsers vary. Recommend 1080p masters; flag it explicitly per file. |
| Pi disappears off the network on reboot | Low | Static DHCP reservation recommended; mDNS as the stable address. |

## What I will **not** do without explicit approval

- Reboot the Pi without telling you first.
- Expose the media server to the public internet.
- Delete or overwrite anything outside the media server's own directories.

---

## How I would like to work with you

1. You react to these documents — change, add, remove anything. It is cheap now.
2. I answer questions and revise until you are satisfied.
3. You approve a phase; I build it; I show you the result at the checkpoint.
4. You approve the next phase. You can stop or redirect at any point.
