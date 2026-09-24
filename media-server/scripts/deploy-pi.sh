#!/usr/bin/env bash
#
# Deploy to the Raspberry Pi.
#
#   ./scripts/deploy-pi.sh
#   PI_HOST=raspberrypi.local PI_USER=pi ./scripts/deploy-pi.sh
#
# Builds the image ON the Pi (native arm64, no emulation) and restarts the
# container. Nothing else on the machine is touched: the media server listens on
# its own port and never shares a volume or a service with anything else.
#
# Override the SSH key with SSH_KEY=/path/to/key.

set -euo pipefail
cd "$(dirname "$0")/.."

PI_HOST="${PI_HOST:-raspberrypi.local}"
PI_USER="${PI_USER:-pi}"
PI_DIR="${PI_DIR:-/home/$PI_USER/amber-cinema}"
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

echo "==> Syncing source"
$SSH "mkdir -p $PI_DIR"
# Exclude build output and any local media so we never ship gigabytes.
rsync -az --delete \
  --exclude node_modules --exclude dist --exclude dist-server \
  --exclude data --exclude media --exclude .git --exclude '.env' \
  -e "ssh ${SSH_KEY:+-i $SSH_KEY}" \
  ./ "$PI_USER@$PI_HOST:$PI_DIR/"

echo "==> Building on the Pi (native arm64)"
$SSH "cd $PI_DIR && docker compose build"

echo "==> Restarting the container"
$SSH "cd $PI_DIR && docker compose up -d"

echo "==> Waiting for the health check"
for _ in $(seq 1 30); do
  if $SSH "curl -fsS http://127.0.0.1:8080/api/health >/dev/null 2>&1"; then
    echo "==> Healthy"
    break
  fi
  sleep 2
done

echo
echo "Media server is running:"
echo "  http://$PI_HOST:8080"
echo "  http://$PI_HOST:8080/admin"
echo
echo "Logs:  $SSH 'cd $PI_DIR && docker compose logs -f'"
