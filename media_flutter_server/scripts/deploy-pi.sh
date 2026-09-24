#!/usr/bin/env bash
#
# Deploy to the Raspberry Pi.
#
#   ./scripts/deploy-pi.sh
#   PI_HOST=raspberrypi.local PI_USER=pi ./scripts/deploy-pi.sh
#
# The image is built **on the Pi**, natively for arm64. Nothing else on the
# machine is touched: the server listens on its own port and never shares a volume
# or a service with anything else.
#
# Building on the Pi rather than cross-building is a deliberate choice. Cross
# building needs an arm64 toolchain and qemu on the development machine, produces
# a slower image, and can succeed while producing a binary that cannot run — which
# is only discovered on deployment. A Pi 5 builds this image in a few minutes, and
# the result is guaranteed to be native.
#
# Override the SSH key with SSH_KEY=/path/to/key.

set -euo pipefail
cd "$(dirname "$0")/.."

PI_HOST="${PI_HOST:-raspberrypi.local}"
PI_USER="${PI_USER:-pi}"
PI_DIR="${PI_DIR:-/home/$PI_USER/amber-cinema}"
PI_PORT="${PI_PORT:-8080}"
SSH="ssh $PI_USER@$PI_HOST"
[ -n "${SSH_KEY:-}" ] && SSH="ssh -i $SSH_KEY $PI_USER@$PI_HOST"

echo "==> Target: $PI_USER@$PI_HOST:$PI_DIR"

if ! $SSH true 2>/dev/null; then
  echo "Cannot reach $PI_HOST over SSH." >&2
  echo "Check the host, the user, and that your key is authorised." >&2
  exit 1
fi

echo "==> Checking Docker on the Pi"
if ! $SSH 'command -v docker >/dev/null'; then
  echo "Docker is not installed on the Pi. Install it first:" >&2
  echo "  curl -fsSL https://get.docker.com | sh" >&2
  echo "  sudo usermod -aG docker $PI_USER   # then log out and back in" >&2
  exit 1
fi

# `docker compose` and the legacy `docker-compose` are different programs and the
# newer Pi images ship only the plugin. Detecting it here gives a clear message
# instead of a "command not found" halfway through a build.
if ! $SSH 'docker compose version >/dev/null 2>&1'; then
  echo "The Docker Compose plugin is missing on the Pi. Install it with:" >&2
  echo "  sudo apt-get install -y docker-compose-plugin" >&2
  exit 1
fi

echo "==> Syncing source"
$SSH "mkdir -p $PI_DIR"

# Exclusions matter more than usual here: the development machine's Flutter build
# is x86_64 host output that the Pi rebuilds anyway, and copying a local media
# directory could push tens of gigabytes over Wi-Fi. `.dart_tool` in particular
# contains absolute host paths that would confuse the Pi's build.
rsync -az --delete \
  --exclude '.git' \
  --exclude '.env' \
  --exclude '.dart_tool' --exclude 'build' --exclude 'backend/web' \
  --exclude 'frontend/.dart_tool' --exclude 'frontend/build' \
  --exclude 'data' --exclude 'media' --exclude 'inbox' --exclude 'cache' \
  --exclude 'backend/data' --exclude 'backend/media' \
  --exclude 'backend/inbox' --exclude 'backend/cache' \
  --exclude '*.db' --exclude '*.db-wal' --exclude '*.db-shm' \
  -e "ssh ${SSH_KEY:+-i $SSH_KEY}" \
  ./ "$PI_USER@$PI_HOST:$PI_DIR/"

echo "==> Building on the Pi (native arm64)"
$SSH "cd $PI_DIR && docker compose build"

echo "==> Restarting the container"
$SSH "cd $PI_DIR && docker compose up -d"

echo "==> Waiting for the health check"
healthy=0
for _ in $(seq 1 45); do
  if $SSH "curl -fsS http://127.0.0.1:$PI_PORT/api/health >/dev/null 2>&1"; then
    healthy=1
    break
  fi
  sleep 2
done

if [ "$healthy" -ne 1 ]; then
  echo "The container did not become healthy. Recent logs:" >&2
  $SSH "cd $PI_DIR && docker compose logs --tail=60" >&2
  exit 1
fi

echo "==> Healthy"
echo
echo "Amber Cinema is running:"
echo "  http://$PI_HOST:$PI_PORT"
echo "  http://$PI_HOST:$PI_PORT/admin"
echo
echo "If those are not reachable, the first thing to check is the SSH tunnel or"
echo "your local firewall — the service binds 0.0.0.0 inside the container and the"
echo "port is published on the host."
echo
echo "Logs:  $SSH 'cd $PI_DIR && docker compose logs -f'"
