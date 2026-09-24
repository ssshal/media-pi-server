# syntax=docker/dockerfile:1
#
# Amber Cinema (Dart + Flutter) — media server and web client in one image.
#
# Builds natively on BOTH:
#   - x86_64 Linux / Docker Desktop on an Apple Silicon or Intel Mac (local testing)
#   - aarch64 Raspberry Pi OS                                  (deployment)
#
# The original image carried Node, a Vite bundle and a compiled TypeScript API.
# This one carries a **single native executable** produced by `dart build cli`
# and the Flutter Web output. There is no runtime interpreter and no
# node_modules, which is what makes the runtime stage small enough to be
# comfortable on a Pi's SD card.
#
# One build-time subtlety worth knowing: `dart compile exe` no longer works once a
# package declares native assets, and `package:sqlite3` does. It needs
# `dart build cli`, which emits a *bundle* — `bin/server` plus `lib/libsqlite3.*`
# — rather than one file. The whole bundle is copied to the runtime stage, and the
# executable only finds its `lib/` sibling when run from the bundle directory.
# Missing that is the difference between a working server and a binary that cannot
# load libsqlite3.
#
# Build args:
#   APT_MIRROR   fallback Debian mirror, used only if the official one is
#                unreachable from inside the build container. See
#                docker/apt-install.sh for why this is needed at all.

# ------------------------------------------------------- dart build stage
FROM dart:stable AS dart-build

# Dart cannot find the CA bundle in this image unless it is told where it is.
#
# `dart:io` builds its TLS context from `SSL_CERT_FILE` / `SSL_CERT_DIR`, and in
# this base image that discovery fails with
# `TlsException: Failure trusting builtin roots ... NO_CERTIFICATE_OR_CRL_FOUND`,
# even though `/etc/ssl/certs/ca-certificates.crt` exists and is readable. The
# symptom is misleading: `dart pub get` appears to *hang* and only after ~26 s
# reports "Got TLS error trying to find package ...", and the `sqlite3` build hook
# fails with "By default, this package downloads a pre-compiled SQLite library.
# This failed ... Original cause: TlsException".
#
# Pointing both variables at the bundle that is already present fixes it. Installing
# `ca-certificates` does not, because the package is already installed and the file
# is already there.
ENV SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt \
    SSL_CERT_DIR=/etc/ssl/certs

WORKDIR /app

# Manifests first, so the dependency layer stays cached across source edits.
COPY backend/pubspec.yaml backend/pubspec.lock ./
RUN dart pub get --no-example

COPY backend/ ./

# The second `pub get` exists because the first layer resolved dependencies before
# the source arrived; this one confirms the lockfile still satisfies the tree.
#
# `dart build cli` rather than `dart compile exe`: see the header. Output goes to
# /out, NOT to the project's own build/ directory, because .dockerignore excludes
# `**/build/` — writing there would produce a bundle the later COPY cannot see.
RUN dart pub get --no-example \
 && dart build cli --target bin/server.dart -o /out

# ---------------------------------------------------- flutter build stage
FROM ghcr.io/cirruslabs/flutter:stable AS flutter-build

WORKDIR /app

# Manifests first again.
COPY frontend/pubspec.yaml frontend/pubspec.lock ./
RUN flutter pub get

COPY frontend/ ./

# The release build is deterministic and needs no network beyond pub, which has
# already run. `--wasm` is deliberately not used: the app is served over a LAN to
# whatever browser a household happens to have, and dart2js has the wider
# compatibility story.
# Built to /out for the same reason as the Dart bundle: `**/build/` is
# excluded from the build context.
RUN flutter build web --release -o /out/web

# ------------------------------------------------------------ runtime stage
FROM debian:bookworm-slim AS runtime

ARG APT_MIRROR=http://mirror.leaseweb.com
COPY docker/apt-install.sh /usr/local/bin/apt-install.sh
RUN chmod +x /usr/local/bin/apt-install.sh

# ffmpeg/ffprobe do the metadata probing, poster-frame extraction and the offline
# format conversion queue. `curl` backs the container healthcheck. `tini` reaps the
# ffmpeg children and forwards SIGTERM properly, which is what makes
# `docker compose down` stop the server instead of waiting for the timeout.
RUN apt-install.sh ffmpeg curl tini ca-certificates

# A non-root user. The library lives on a mounted volume, and running the server
# as root means every file it writes — posters, cache entries, the database — is
# root-owned on the host, which is a nuisance to manage from the Pi.
#
# UID/GID 1000 matches the first user on Raspberry Pi OS, so bind-mounted media
# directories need no chown dance.
ARG PUID=1000
ARG PGID=1000
RUN groupadd --gid "${PGID}" amber \
 && useradd --uid "${PUID}" --gid "${PGID}" --create-home --shell /usr/sbin/nologin amber

WORKDIR /app

ENV PORT=8080 \
    HOST=0.0.0.0 \
    MEDIA_ROOT=/data/media \
    INBOX_ROOT=/data/inbox \
    CACHE_ROOT=/data/cache \
    DB_PATH=/data/db/media.db \
    WEB_ROOT=/app/web \
    NICE_LEVEL=10

# The compiled bundle, kept intact: the executable resolves `lib/libsqlite3.so`
# relative to its own directory, so `bin/` and `lib/` must stay siblings.
COPY --from=dart-build /out/bundle ./server
COPY --from=flutter-build /out/web ./web

# Media lives on a mounted volume; create the mount points up front so a
# volume-less `docker run` still starts. The database's *parent* directory has to
# exist before the server opens it — SQLite will create the file but not the
# directory, and the failure looks like a corrupt database rather than a missing
# folder.
RUN mkdir -p /data/media /data/inbox /data/cache /data/db \
 && chown -R amber:amber /data /app

USER amber

EXPOSE 8080
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8080/api/health || exit 1

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["./server/bin/server"]
