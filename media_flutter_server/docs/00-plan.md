# The port plan — React/TypeScript/Fastify → Flutter/Dart

This document records what the port changed, what it deliberately kept, and why.
It is the answer to "what is different about this project", which is the only
question worth answering in a port.

## Ground rules

Three rules were set before any code was written, and every decision in this
document follows from them:

1. **Parity over improvement.** Same HTTP API, same SQLite schema, same URLs, same
   on-disk layout, same `localStorage` keys. An existing library and an existing
   browser must both keep working across the swap.
2. **Faithful, not literal.** The original carries hard-won comments explaining
   why things are the way they are. Those reasons are preserved; the code is
   idiomatic Dart.
3. **Bugs stay fixed.** Where the original had found and fixed a real bug, the port
   must not reintroduce it — and preserving the bug requires understanding it, so
   each is carried over with its explanation.

## Stack mapping

| Concern | Original | Port | Why |
|---|---|---|---|
| Frontend | React 19 + Vite + TS | **Flutter Web (Dart 3)** | The requested change |
| Styling | Tailwind v4 + CSS vars | **`ThemeExtension` + widget composables** | Flutter has no cascade |
| Routing | react-router-dom 7 | **`go_router` 17** | Deep links must survive refresh |
| State | React context | **`provider` / `ChangeNotifier`** | One app-wide store, as before |
| Animation | Framer Motion + CSS 3D | **`AnimationController` + `Matrix4`** | No CSS to lean on |
| 3D tilt | CSS `perspective` + rotate | **`Matrix4.setEntry(3, 2, 1/p)`** | Same maths, same feel |
| Glass | `backdrop-filter: blur(22px)` | **`BackdropFilter` + `ImageFilter.blur`** | Same effect |
| Player | Plyr (re-skinned) | **Purpose-built, `video_player`** | Plyr is a DOM library |
| Backend | Fastify 5 / Node 24 | **Dart 3 + `shelf`** | Requested; also removes the runtime |
| Build | `tsc` → CommonJS | **`dart build cli` → native** | No interpreter in the image |
| Database | better-sqlite3 (WAL) | **`package:sqlite3`** (WAL) | Synchronous, as before |
| Server rendering | Vite `dist/` + static | **Flutter `build/web` + SPA fallback** | Same shape |

### Why `go_router` 17 and not 18

`go_router >= 18` requires Dart `>=3.12.0`. This toolchain is Dart
`3.11.0-25.0.dev`, so the constraint is `^17.5.0`. Worth recording because the
failure is a resolution error that reads like a pub problem rather than a version
mismatch.

## What the backend keeps, deliberately

- **No ORM, no query builder.** SQL is written out and the schema lives in one
  file, so `grep` finds every use of a column.
- **Synchronous SQLite.** `package:sqlite3` is synchronous like better-sqlite3;
  the request path does not await the database, which keeps the streaming path
  simple.
- **The database is opened at startup, with its parent directory created first.**
  SQLite will create the file but not the directory, and a fresh volume has none.
- **Path traversal is centralised in one helper.** Every media path is resolved
  against the media root and rejected if it escapes. There is exactly one place to
  audit, and no route can bypass it.
- **The stream is destroyed when the client disconnects.**
- **One conversion job at a time, at low `nice`.** ffmpeg on four cores competes
  with the playback it exists to support.
- **The admin gate runs before routing**, so a new admin route fails closed (401)
  rather than open.
- **The request body limit, the 10/min sign-in limit and the 5 GB free-space
  reserve** are all unchanged.

## What changed, and had to

### 1. A hand-written router

The original used Fastify's plugin encapsulation: registering a plugin under a
prefix gives you a mounted sub-router, and a `preHandler` hook on the plugin gates
the whole tree. Shelf has no equivalent, and the admin tree genuinely needs the
gate applied *around* it. Four approaches failed, each on a different `Request`
invariant — including one that silently consumed the request body and surfaced
much later as *"The 'read' method can only be called once"* inside the login
handler. Full reasoning in `docs/02-architecture.md`.

The consequence worth noticing: **the gate is consulted at dispatch, not stamped
onto routes.** Applying it at registration time left every route registered
afterwards ungated, which is precisely the hole the gate exists to close.

### 2. Native assets changed how compilation works

`dart compile exe` refuses to run once a package declares build hooks, and
`package:sqlite3` does. The build uses `dart build cli`, which produces a *bundle*
rather than a single file:

    bundle/
      bin/server       <- the executable
      lib/libsqlite3.* <- what it dlopen()s

They must stay siblings. This is also good news for the image: SQLite no longer
needs `libsqlite3-dev`, so the runtime stage is smaller than the original's.

### 3. `dotenv` became the process environment

The original's `src/lib/env.ts` loaded `.env` into the process. The port reads the
process environment directly and lets Docker Compose supply it, which is how both
were deployed anyway. This removes a dependency and removes a class of confusion
where a `.env` in a container is read by something other than Compose.

### 4. The theme is an object, not a cascade

The original swapped accent presets by setting `data-accent` on the document
element; a CSS attribute selector then swapped three custom properties and
everything downstream followed for free. Flutter has no cascade.

So `DesignTokens` is a `ThemeExtension` holding the resolved values, and
`AmberCinemaApp` rebuilds the whole `MaterialApp` when the accent changes. Same
three colours, same four presets, one place that decides them — but the swap is a
rebuild rather than a repaint, which is why the accent is stored in a provider and
not read ad hoc.

### 5. The player is built rather than skinned

The original used Plyr and re-skinned it. A DOM media library has no Flutter
equivalent, so the player is purpose-built on `video_player`.

This preserves the behaviour that actually mattered, and the reasoning behind it:

- `video_player` on web wraps a real HTML `<video>`, which issues the **Range
  requests the streaming route needs**. That is the whole reason it works.
- **Resume is applied after `initialize()` and before `play()`.** Ordering, not
  timing, is what makes it safe. The original had a bug here: it autoplayed from
  0:00 while showing a "Resume?" pill, and saved every 5 seconds, so it *overwrote*
  a stored 42:17 with 0:05 within five seconds of opening the page. Measured: a
  seeded 2700 s position became 5.14 s. The port never lets a player session write
  a position before it has read the existing one.
- **The save throttle uses the absolute delta.** The original's throttle assumed
  playback only moves forward, so after a backwards seek the delta went negative
  and *nothing* saved until playback passed the old mark again — silently losing up
  to a full film of progress. The port uses `(current - lastSaved).abs() >= 5`.
- **The volume *slider* hides on narrow screens — never the mute button.** On a
  phone the control row does not fit; flexbox squeezed the scrubber to a flat 0 px,
  and a film with no seek bar is worse than one with no volume slider, because
  volume is a hardware button on both iOS and Android.
- **Controls auto-hide after ~3 s while playing**, and always show while paused.
- Keyboard shortcuts are suppressed while a text field has focus, so typing a search
  query does not seek the film.

### 6. The skeleton strip derives its height

Purely a port-time bug, but it belongs here because it is the class of bug that
layout rewrites introduce. A loading strip had a hard-coded height of 250 px while
the poster inside it was `width × 1.5` plus a 44 px footer — 269 px at that width.
Flutter painted overflow stripes over the home page's loading state. The height is
now derived from the same expression the real shelf uses, so the placeholder and
the card agree by construction.

### 7. The Flutter service worker is off

`frontend/web/flutter_bootstrap.js` pins `serviceWorkerSettings: null`. The service
worker caches `main.dart.js` aggressively, and because this app lives at a fixed LAN
address a stale copy is served indefinitely — an update appears not to have
happened. That is not hypothetical: it presented during development as an app that
booted to an empty pane with **no error anywhere**. A LAN app gains almost nothing
from an offline cache, so correct updates beat stale correctness.

## Deliberate deviations

| Deviation | Reason |
|---|---|
| No `users` table, no `/api/progress` | The original had neither; resume is browser-local. Recorded here because the README's API list is the obvious place to think one is missing. |
| `WEB_ROOT` is configurable | The runtime image keeps the bundle at `/app/web` while the process runs from the bundle directory, so the working directory is the wrong place to look. |
| Admin UID is 1000 | Matches the first user on Raspberry Pi OS, so bind-mounted media needs no `chown`. |
| `dart build cli` with output to `/out` | `.dockerignore` excludes `**/build/`; writing there produces a bundle `COPY` cannot see. |
| Lite mode is a flag, not a zeroed token | `DesignTokens.blur` keeps its value; `Glass` and `BackdropGlass` check `liteMode` before applying a blur. Zeroing the token would change what the token means rather than what a widget does. |

## What is not done

- **The WebGL hero** (Phase 7 in `docs/00-plan.md`). Not attempted in the original
  either.
- **Deployment to real Pi hardware.** Nothing has been deployed.
- **The Docker image has not been built.** The Docker daemon was unavailable on the
  development machine. The binary and the web bundle the image packages were both
  built and run directly, and the compose file and Dockerfile were written against
  the verified interfaces — but "the image builds" is an untested claim, and is
  recorded as such rather than implied.
