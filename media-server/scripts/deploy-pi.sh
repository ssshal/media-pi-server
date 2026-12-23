#!/usr/bin/env bash
#
# Deploy to the Raspberry Pi that runs this site.
#
#   ./scripts/deploy-pi.sh
#   PI_HOST=other.local PI_USER=someone ./scripts/deploy-pi.sh
#   SKIP_BUILD=1 ./scripts/deploy-pi.sh      # restart only, no rebuild
#
# Builds the image ON the Pi (native arm64, no emulation) and restarts the
# container. Nothing else on the machine is touched: the media server listens on
# its own port and never shares a volume or a service with anything else.
#
# Auth: an SSH key. ~/.ssh/pi_ed25519 is what is installed on the Pi; override
# with SSH_KEY=/path/to/key. Password login is available as a fallback
# (ssh sss@entertainment.local), but this script cannot type a password -- it
# needs a key, or the sync below would hang on a prompt.
#
# ---------------------------------------------------------------------------
# THE EXCLUDE LIST IS LOAD-BEARING. Two files on the Pi are deliberately kept
# out of the sync:
#
#   .env                  the Pi's own site name, HOST_PORT, TMDB key and admin
#                         password. The repo's copy is a development one.
#   docker-compose.yml    the Pi's copy carries the BIND MOUNTS that put films,
#                         music, books, uploads and the cache on the NVMe, and
#                         the catalogue database on the SD card. The copy in this
#                         repo still declares named volumes, so syncing it over
#                         would mount empty volumes instead of the real library
#                         and every film would appear to be gone.
#
# The guard below fails the deploy rather than let that happen quietly.
# ---------------------------------------------------------------------------

set -euo pipefail
cd "$(dirname "$0")/.."

PI_HOST="${PI_HOST:-entertainment.local}"
PI_USER="${PI_USER:-sss}"
PI_DIR="${PI_DIR:-/home/$PI_USER/media-server}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/pi_ed25519}"

SSH_OPTS=(-o IdentitiesOnly=yes -o ServerAliveInterval=30 -o ConnectTimeout=15)
# Not written as "[ -n ... ] &&": under set -e a false test would end the script.
if [ -n "$SSH_KEY" ]; then
  SSH_OPTS+=(-i "$SSH_KEY")
fi

# One place that knows the destination. Every remote command goes through this,
# so it is impossible to forget the host on an individual call.
remote() {
  ssh "${SSH_OPTS[@]}" "$PI_USER@$PI_HOST" "$@"
}

echo "==> Target: $PI_USER@$PI_HOST:$PI_DIR"
echo "    key:    $SSH_KEY"

if ! remote true 2>/dev/null; then
  echo "Cannot reach $PI_HOST over SSH with $SSH_KEY." >&2
  echo "Check the host, and that the key is authorised on the Pi:" >&2
  echo "  ssh-copy-id -i $SSH_KEY.pub $PI_USER@$PI_HOST" >&2
  exit 1
fi

echo "==> Checking Docker on the Pi"
if ! remote 'command -v docker >/dev/null'; then
  echo "Docker is not installed on the Pi. Install it first:" >&2
  echo "  curl -fsSL https://get.docker.com | sh" >&2
  echo "  sudo usermod -aG docker $PI_USER   # then log out and back in" >&2
  exit 1
fi

for f in package.json Dockerfile docker-compose.yml; do
  [ -f "$f" ] || { echo "Run this from the project: $f is missing." >&2; exit 1; }
done

echo "==> Syncing source"
remote "mkdir -p $PI_DIR"
# --delete keeps the Pi's tree an exact mirror, but the excludes above are also
# protected from deletion: rsync never removes something it was told to ignore.
rsync -az --delete \
  --exclude '/node_modules' \
  --exclude '/dist' \
  --exclude '/dist-server' \
  --exclude '/data' \
  --exclude '/media' \
  --exclude '/cache' \
  --exclude '/inbox' \
  --exclude '/.npm-cache' \
  --exclude '/.git' \
  --exclude '/.env' \
  --exclude '/docker-compose.yml' \
  --exclude '/docker-compose.yml.orig' \
  --exclude '.DS_Store' \
  -e "ssh ${SSH_OPTS[*]}" \
  ./ "$PI_USER@$PI_HOST:$PI_DIR/"

# The whole point of excluding the compose file is lost if the Pi's copy is not
# the one with the bind mounts. Check rather than assume.
#
# ⚠️ The paths are no longer hard-coded. The layout has moved once already (the
# media went from the SD card to the NVMe), and a guard that greps for one
# literal path silently refuses **every** deploy the day the layout changes
# again — which is how this check failed the first time round.
echo "==> Checking the Pi's storage mounts"
COMPOSE="$PI_DIR/docker-compose.yml"

for target in /data/media /data/uploads /data/inbox /data/cache /data/db; do
  if ! remote "grep -q -- ':$target\$' $COMPOSE"; then
    echo "REFUSING to continue: $COMPOSE has no bind mount for $target, so the" >&2
    echo "container would come up pointing somewhere unintended." >&2
    exit 1
  fi
done

MEDIA_SRC=$(remote "sed -n 's|^ *- *\([^:]*\):/data/media *\$|\1|p' $COMPOSE" | tr -d '\r')
UPLOADS_SRC=$(remote "sed -n 's|^ *- *\([^:]*\):/data/uploads *\$|\1|p' $COMPOSE" | tr -d '\r')

# ⚠️ A bind-mount source that does NOT exist is the dangerous case, not the
# harmless one: Docker creates the missing directory on the root filesystem, the
# container starts perfectly happily, and the library looks EMPTY rather than
# broken. That is exactly what an unmounted NVMe would do.
for src in "$MEDIA_SRC" "$UPLOADS_SRC"; do
  if [ -z "$src" ] || ! remote "test -d $src"; then
    echo "REFUSING to continue: the bind-mount source '${src:-<unreadable>}' is not a" >&2
    echo "directory on the Pi. If it should be on the NVMe, the drive is probably" >&2
    echo "not mounted. Check with:  lsblk && findmnt /mnt/nvme" >&2
    exit 1
  fi
done

# ⚠️ media and uploads must share a filesystem. The upload free-space check in
# routes/admin.ts measures MEDIA_ROOT, so across two disks it would report
# plenty of room while the bytes filled the other one — and every finished
# upload would be copied in full instead of renamed into place.
MEDIA_DEV=$(remote "stat -c %d $MEDIA_SRC" | tr -d '\r')
UPLOADS_DEV=$(remote "stat -c %d $UPLOADS_SRC" | tr -d '\r')
if [ "$MEDIA_DEV" != "$UPLOADS_DEV" ]; then
  echo "REFUSING to continue: $MEDIA_SRC and $UPLOADS_SRC are on different" >&2
  echo "filesystems (device $MEDIA_DEV vs $UPLOADS_DEV). An upload would fill one" >&2
  echo "disk while the free-space check measured the other." >&2
  exit 1
fi
echo "    media + uploads both on device $MEDIA_DEV"

# Keep the image that is running now, so a bad build is a rename away from being
# undone rather than a rebuild on a Pi.
STAMP=$(date +%Y%m%d-%H%M%S)
echo "==> Tagging the running image as amber-cinema:rollback-$STAMP"
if remote 'docker image inspect amber-cinema:latest >/dev/null 2>&1'; then
  remote "docker tag amber-cinema:latest amber-cinema:rollback-$STAMP"
else
  echo "    (no existing image to keep)"
fi

if [ "${SKIP_BUILD:-0}" = "1" ]; then
  echo "==> Skipping the build (SKIP_BUILD=1)"
else
  echo "==> Building on the Pi (native arm64) — this takes 5-15 minutes"
  remote "cd $PI_DIR && docker compose build"
fi

echo "==> Restarting the container"
remote "cd $PI_DIR && docker compose up -d"

echo "==> Waiting for the health check"
HEALTH=""
for _ in $(seq 1 30); do
  HEALTH=$(remote "docker inspect -f '{{.State.Health.Status}}' amber-cinema 2>/dev/null" || true)
  if [ "$HEALTH" = "healthy" ]; then break; fi
  sleep 3
done

if [ "$HEALTH" != "healthy" ]; then
  echo "Container is not healthy (status: ${HEALTH:-unknown}). Last logs:" >&2
  remote "docker logs --tail 30 amber-cinema" >&2 || true
  echo >&2
  echo "Roll back with:" >&2
  echo "  ssh $PI_USER@$PI_HOST 'cd $PI_DIR && docker tag amber-cinema:rollback-$STAMP amber-cinema:latest && docker compose up -d'" >&2
  exit 1
fi

echo "==> Healthy"
remote "docker inspect amber-cinema --format '{{range .Mounts}}    {{.Type}} {{.Source}} -> {{.Destination}}{{println}}{{end}}'"

HOST_PORT=$(remote "sed -n 's/^HOST_PORT=//p' $PI_DIR/.env" | tr -d '\r')
# 80 is the default port for a URL, so it is left off rather than spelled out.
SUFFIX=""
if [ -n "$HOST_PORT" ] && [ "$HOST_PORT" != "80" ]; then
  SUFFIX=":$HOST_PORT"
fi
echo
echo "Media server is running:"
echo "  http://$PI_HOST$SUFFIX/"
echo "  http://$PI_HOST$SUFFIX/admin"
echo
echo "Logs:   ssh $PI_USER@$PI_HOST 'cd $PI_DIR && docker compose logs -f'"
echo "Undo:   ssh $PI_USER@$PI_HOST 'cd $PI_DIR && docker tag amber-cinema:rollback-$STAMP amber-cinema:latest && docker compose up -d'"
