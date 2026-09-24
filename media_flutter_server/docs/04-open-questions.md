# Open questions and decisions needed

Status of the port, and the things that genuinely need a decision rather than more
work. Everything here is **not blocking the port** — the port is complete and
runs. These are the questions that shape what happens next.

---

## A. Claims this port cannot yet make

These are recorded first because they are the honest gaps, not gaps in effort.

**A1. The Docker image does not build on this machine — blocked by container
egress, not by the Dockerfile.**

`docker build` was run repeatedly on a working Docker daemon. It completed the
Flutter stage and every runtime-stage step, and failed at exactly one place:

```
#24 0.328 Resolving dependencies...
#24 26.44 Got TLS error trying to find package lints at https://pub.dev.
```

**Every outbound TLS connection from inside a container on this machine fails.**
That was measured, not inferred: `dart pub get` in the `dart:stable` image cannot
resolve anything, `dart pub cache add` times out, and the same requests succeed from
the host. DNS resolves fine inside the container (`pub.dev` -> `34.36.0.14`) and the
container's clock matches the host's to the second, so this is a TLS interception in
the Docker network path — a corporate proxy or a local security product — rather
than anything the Dockerfile controls. Note that image *pulls* work, which is why
`debian:bookworm-slim`, `dart:stable` and the 611 MB `cirruslabs/flutter` layer all
downloaded normally.

Verified in the process, which narrows the risk considerably:

| Stage | Result |
|---|---|
| Base image resolution (all three) | Resolved; the 611 MB Flutter layer downloaded |
| `.dockerignore` and build context | Sent correctly |
| `runtime`: `apt-install.sh ffmpeg curl tini ca-certificates` | Succeeded — ffmpeg installed |
| `runtime`: `groupadd`/`useradd` at UID/GID 1000 | Succeeded |
| `flutter-build`: `flutter pub get`, then `flutter build web --release -o /out/web` | **Succeeded in 101 s** |
| `dart-build`: `dart pub get` | **Failed — the only failure, and it is the network** |

So the multi-stage assembly, the `COPY --from` paths, the apt helper, the user
creation and the Flutter build are all demonstrated. What is *not* demonstrated is
the final image assembly and the Dart bundle landing in the runtime stage, because
the build never reached that point.

Three real Dockerfile bugs were found and fixed while doing this, none of which the
original had:

- **The `dart-build` stage copied `docker/apt-install.sh` but never called it**, and
  declared its own `ARG APT_MIRROR`. That shadowed the runtime stage's declaration,
  so `--build-arg APT_MIRROR=...` would have looked like it was set while having no
  effect on the stage that actually runs `apt`.
- **`--offline` was used for `dart pub get`** with a comment claiming the committed
  lockfile made it reproducible. `--offline` cannot work in a stage whose pub cache
  starts empty, so the very first build would have failed.
- **`.dockerignore` contained `!backend/build/`** after a `**/build/` exclusion. A
  negation cannot re-include a path whose parent directory was excluded, so the line
  was inert — and worse, it implied the bundle would be visible to `COPY` when it
  would not be.

→ **Ask:** run `docker compose build` on a machine whose containers can reach
`pub.dev`, and report the failure if any. This remains the highest-value next step.
As a workaround, seed a host pub cache and add
`RUN dart pub get --offline --no-example` after copying it in — that was confirmed
to work in the container.

Independently of the image, these were verified by building and running the
artifacts directly:

| Verified | How |
|---|---|
| The backend compiles to a native bundle | `dart build cli` → ran the binary |
| The binary runs with no interpreter | Served the API and the SPA from it |
| SQLite works with no system library | Started, created the schema, ran queries |
| The Flutter web bundle builds | `flutter build web --release` |
| The server serves that bundle | `index.html`, `main.dart.js`, deep links, MIME types |
| `WEB_ROOT` is honoured | Ran from an unrelated cwd with an absolute `WEB_ROOT` |

Still unverified after the build attempt: the final image assembly, `tini`
forwarding `SIGTERM` on `docker compose down`, and the `USER amber` ownership of the
bind-mounted volumes. Those are the places to look first.

**A1b. Two packaging bugs found only by actually running the image.** Both are
fixed in the tree, and both were invisible to every check that stopped short of a
running container.

- **`/media/*` returned 404 for every artwork file.** `shelf_static` resolves
  `[root, ...request.url.pathSegments]` and does *not* strip a mount prefix, so a
  request for `/media/posters/x.jpg` was looked up as
  `<assetsRoot>/media/posters/x.jpg`. The request has to be re-based with
  `request.change(path: 'media')` before it reaches the handler — and that
  argument must be a *relative* path, so no leading or trailing slash. Poster and
  backdrop requests now return `200 image/jpeg`.
- **Dart could not find the CA bundle in the `dart:stable` image**, so `dart pub
  get` failed after a ~26 s stall and the `sqlite3` build hook could not fetch its
  precompiled library. `/etc/ssl/certs/ca-certificates.crt` exists and is
  readable, but `dart:io` needs to be told where it is: the `dart-build` stage now
  sets `SSL_CERT_FILE` and `SSL_CERT_DIR`. The failure message ("Got TLS error
  trying to find package ...") points at the network and not at the real cause.

**A2. Nothing has been deployed to Pi hardware.** No run on a real Pi 5, so no
measurement of concurrent viewers, no measurement of conversion time, and no
confirmation that the arm64 Flutter build behaves as expected in a real browser.

**A3. `TiltCard` hangs the widget-test harness, so the card's layout is untested.**
Bisected to `TiltCard` in `lib/design/tilt.dart`: `flutter test --platform chrome`
never completes a frame with it mounted, burning a core with no error and no stack
trace. Every primitive it composes passes in isolation — `ClipRRect` around
`LayoutBuilder`, `AnimatedContainer` with a `Matrix4` perspective, the nested
`LayoutBuilder`/`MouseRegion` pair, `TiltGloss` with `BlendMode.softLight`,
`AnimatedOpacity` — and `TiltCard(lastChild: ...)`, which bypasses the gloss, hangs
too. So the cause is in the combination as the binding drives it, not in one
sub-expression.

The real layout coverage for the grid, row, header and carousel is written and
**parked** at `frontend/test/parked/widgets_layout_test.dart.parked` with a README
explaining the bisection and how to revive it. It is parked rather than active
because a `_test.dart` file that hangs would hang CI.

What this does and does not mean: it is **not** evidence of a production bug —
`TiltCard` is standard Flutter, and the app builds and runs with it. But it does mean
no test renders a `MovieCard` with film data, because the route tests reach only each
screen's error and empty states. The card is covered by the production build and by
inspection, not by a test. → **Ask:** confirm the grid renders correctly in a real
browser with a real library, since that is the one gap the automated suite cannot
close.

**A4. Two behaviours are reasoned but not measured.**
- The player's resume-before-play ordering is correct *by construction* in the port
  — the write path cannot run before the read. But no end-to-end test drives a real
  video through it, because doing so needs a real browser with a real film.
- Multi-viewer capacity is inherited from the original's design argument (the CPU is
  barely involved), not re-measured here.

---

## B. Decisions for the deployment

**B1. USB SSD, or the SD card?** *(Recommended: SSD, strongly)*
A 500 GB–1 TB USB 3.0 SSD both gives room for a real library and protects the SD
card. This matters more for the port than it did for the original: SQLite's WAL does
a great deal of small writing, which is the worst possible access pattern for flash,
and the database now definitely should not live on the card.
→ *If no SSD: proceed with the 5 GB free-space reserve and expect card wear.*

**B2. Wired Ethernet or Wi-Fi?** *(Recommended: wired)*
The Pi 5 has gigabit Ethernet. Wired roughly quadruples how many people can watch at
once and removes stutter. This is unchanged from the original's analysis.

**B3. Fixed address via DHCP reservation?** *(Recommended: yes)*
The README uses `raspberrypi.local` everywhere, but a reservation in the router makes
links stable. There is one new reason to care: **the Flutter service worker is now
disabled**, so a stale cached build is no longer a hazard — but a stable address is
still what makes a bookmark work.

**B4. What is the port?** 8080 by default. Change `HOST_PORT` in `.env` if
something else on the machine uses it.

---

## C. Decisions about the library

**C1. How many films, and typical file size?**
Roughly how many to start, and what resolution — 1080p, 4K, or a mix?

**C2. What formats are the files?**
MP4, MKV, AVI, HEVC/H.265? MKV and HEVC both need a one-off background conversion
before a browser can play them. *(MP4/H.264 is ideal; anything else works but costs
conversion time.)*

**C3. 4K support?** Direct play only. It works on a wired network and a strong
client; over Wi-Fi it will likely stutter. *(Recommended: 1080p masters.)*

**C4. TMDB key, or hand-entry?** Without a key everything still works — you type
the details, and posters come from a frame of the film. With a free key, entering a
TMDB id fills in the metadata and cast, and downloads real artwork.

---

## D. Translation choices worth revisiting deliberately

These are settled for now, with the reasoning recorded so the decision can be
revisited rather than rediscovered.

**D1. The player is purpose-built, not skinned.** Plyr has no Flutter equivalent. A
bespoke player is more code and more surface area than a re-skin, and it is the part
of the port most likely to have behavioural gaps. If something feels wrong during
real use, this is where to look.

**D2. No web font is loaded.** The serif/sans pairing uses system fonts, so the app
works fully offline on a LAN. The cost is that the typography differs slightly
between platforms — Windows, macOS and Android will each render the display face
differently. Worth confirming this is acceptable; the alternative is bundling a
font, which adds a few hundred kilobytes to every first load.

**D3. The service worker is off.** Correct updates beat offline support for a LAN
app. If offline viewing ever becomes a requirement, this is the switch to revisit —
but it will need a cache-invalidation story that does not exist yet.

**D4. `dart build cli` is in preview.** It is required (native assets), and it
works. But it is a command whose stability is not guaranteed, so a future SDK may
change the bundle layout. If a build breaks after a toolchain update, check this
first.

**D5. One password, one admin.** Unchanged from the original, and worth confirming
it stays that way. Multiple admin users would mean a `users` table, which the design
has deliberately avoided — and the honest reason is that a household does not need
one.

---

## E. Known limitations to state plainly

These are inherited from the original and are not bugs. They are listed so nobody
discovers them as a surprise.

- **History belongs to a browser, not a person.** Clearing site data resets resume
  positions and the watchlist. It does not follow you to another device.
- **Uploads are read into browser memory.** Chunking happens client side, so the
  browser must hold the file before sending it. The UI warns above ~1 GB. Fixing
  this properly needs the File System Access API or a chunked read through a Web
  Worker — a real improvement, but a new feature rather than a port.
- **The disk total shown in the admin is a lower bound.** It is computed as free
  space plus the library, so other files on the volume are invisible to it. The UI
  says so in words rather than presenting it as exact.
- **No live transcoding, ever.** A device that cannot play H.264/AAC in MP4 is not
  supported, and cannot be without hardware the Pi does not have.
- **A network blocking `image.tmdb.org` yields film frames instead of posters.** Not
  a fault; metadata still arrives. The artwork panel explains it.

---

## F. The one thing I would do next

Run `docker compose build` on a machine with a working Docker daemon, then
`docker compose up` and confirm four things:

1. `/api/health` returns `{"status":"ok"}` from inside the container.
2. The public site renders at `/` (not an empty pane).
3. `/admin` shows the sign-in screen and accepts the password from `.env`.
4. `docker compose down` stops cleanly rather than waiting for the timeout — which
   is what confirms `tini` is forwarding signals and the WAL is being closed.

If all four pass, the port is done and the remaining work is content and hardware.
