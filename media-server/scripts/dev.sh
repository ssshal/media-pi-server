#!/usr/bin/env bash
#
# Local development: API on :8080 with hot reload, Vite UI on :5173 with HMR.
# The Vite dev server proxies /api and /media to the API, so the browser sees a
# single origin and admin cookies work exactly as they do in production.
#
#   ./scripts/dev.sh
#   open http://localhost:5173

set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -f .env ]; then
  echo "No .env found — copying .env.example. Set ADMIN_PASSWORD before deploying."
  cp .env.example .env
fi

# Load .env into the environment for the API process.
set -a
# shellcheck disable=SC1091
. ./.env
set +a

export PORT="${PORT:-8080}"
export DB_PATH="${DB_PATH:-$PWD/data/dev/media.db}"
export MEDIA_ROOT="${MEDIA_ROOT:-$PWD/data/dev/media}"
export INBOX_ROOT="${INBOX_ROOT:-$PWD/data/dev/inbox}"
export CACHE_ROOT="${CACHE_ROOT:-$PWD/data/dev/cache}"

echo "API      -> http://localhost:${PORT}"
echo "UI (HMR) -> http://localhost:5173"
echo

exec npm run dev
