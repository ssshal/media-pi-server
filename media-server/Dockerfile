# syntax=docker/dockerfile:1
#
# Amber Cinema — media server
#
# Builds natively on BOTH:
#   - x86_64 Linux / Docker Desktop on an Intel Mac   (local testing)
#   - aarch64 Raspberry Pi OS                         (deployment)
#
# Multi-stage so the runtime image carries no compilers, and the native SQLite
# module is compiled once in the builder and reused.
#
# Build args:
#   APT_MIRROR  fallback Debian mirror, used only if the official one is
#               unreachable from inside the build container.

# ---------------------------------------------------------------- build stage
FROM node:24-bookworm-slim AS build

ARG APT_MIRROR=http://mirror.leaseweb.com
COPY docker/apt-install.sh /usr/local/bin/apt-install.sh
RUN chmod +x /usr/local/bin/apt-install.sh

# Toolchain for better-sqlite3, used only if a prebuilt binary is unavailable
# for this platform/ABI.
RUN apt-install.sh python3 make g++ ca-certificates

WORKDIR /app

# Manifests first, so dependency layers stay cached across source edits.
COPY package.json package-lock.json* ./
RUN npm install --no-audit --no-fund

# Build the frontend (Vite) and compile the API (tsc -> dist-server).
COPY . .
RUN npm run build

# A production-only node_modules that already contains the compiled
# better-sqlite3 binary, so the runtime stage never needs a toolchain.
FROM build AS prod-deps
RUN npm prune --omit=dev

# -------------------------------------------------------------- runtime stage
FROM node:24-bookworm-slim AS runtime

ARG APT_MIRROR=http://mirror.leaseweb.com
COPY docker/apt-install.sh /usr/local/bin/apt-install.sh
RUN chmod +x /usr/local/bin/apt-install.sh

# ffmpeg/ffprobe: metadata probing, poster generation, and the offline format
# conversion queue. curl is used by the container healthcheck; tini reaps the
# ffmpeg processes and forwards signals properly.
RUN apt-install.sh ffmpeg curl tini ca-certificates

WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080 \
    MEDIA_ROOT=/data/media \
    INBOX_ROOT=/data/inbox \
    CACHE_ROOT=/data/cache \
    DB_PATH=/data/db/media.db

COPY --from=prod-deps /app/node_modules ./node_modules
COPY package.json ./
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server ./dist-server

# Media lives on a mounted volume; create the mount points up front.
RUN mkdir -p /data/media /data/inbox /data/cache /data/db

EXPOSE 8080
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8080/api/health || exit 1

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist-server/index.js"]
