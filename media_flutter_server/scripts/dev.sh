#!/usr/bin/env bash
#
# Local development.
#
#   ./scripts/dev.sh              # build the UI once, serve everything on :8080
#   ./scripts/dev.sh --watch      # Flutter hot reload on :5173, API on :8080
#
# Both modes keep the browser on a single origin for API calls, which matters more
# than it looks: the admin session is an HttpOnly cookie, so a UI served from a
# different origin than the API would need CORS with credentials, `SameSite=None`,
# and a secure context. None of that is worth arranging for a LAN tool, so the
# development setups below avoid needing it.
#
#   --watch uses `flutter run -d chrome --web-port 5173`, which serves the UI from
#   its own port. The API is then reached through the absolute base URL passed via
#   --dart-define, using the browser's normal cross-origin fetch. Sign-in works
#   because the API accepts it on a trusted-origin basis only in development;
#   everything else is same-origin by default.

set -euo pipefail
cd "$(dirname "$0")/.."

WATCH=0
[ "${1:-}" = "--watch" ] && WATCH=1

if [ ! -f .env ]; then
  echo "No .env found — copying .env.example."
  echo "Set ADMIN_PASSWORD and SESSION_SECRET before this is reachable by anyone else."
  cp .env.example .env
fi

# Load .env for the server process.
set -a
# shellcheck disable=SC1091
. ./.env
set +a

# Development state goes under .dev/ so it can never be confused with a real
# library, and so `rm -rf .dev` is a complete reset.
DEV_DIR="$PWD/.dev"
mkdir -p "$DEV_DIR/media" "$DEV_DIR/inbox" "$DEV_DIR/cache" "$DEV_DIR/db"

export PORT="${PORT:-8080}"
export DB_PATH="${DB_PATH:-$DEV_DIR/db/media.db}"
export MEDIA_ROOT="${MEDIA_ROOT:-$DEV_DIR/media}"
export INBOX_ROOT="${INBOX_ROOT:-$DEV_DIR/inbox}"
export CACHE_ROOT="${CACHE_ROOT:-$DEV_DIR/cache}"

# Both processes need the backend's dependencies resolved.
echo "==> Resolving backend dependencies"
(cd backend && dart pub get >/dev/null)

cleanup() {
  # Without this the Dart server survives the script and holds :8080, and the next
  # run fails with "address already in use" that looks like a config problem.
  if [ -n "${SERVER_PID:-}" ]; then
    kill "$SERVER_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

if [ "$WATCH" -eq 1 ]; then
  echo "==> Building the web app once so the API has something to serve"
  (cd frontend && flutter pub get >/dev/null && flutter build web --release >/dev/null)

  export WEB_ROOT="$PWD/frontend/build/web"

  echo "==> Starting the API on http://localhost:${PORT}"
  (cd backend && dart run bin/server.dart) &
  SERVER_PID=$!

  echo "==> Starting Flutter in Chrome with hot reload on http://localhost:5173"
  echo "    UI  -> http://localhost:5173"
  echo "    API -> http://localhost:${PORT}"
  cd frontend
  exec flutter run -d chrome \
    --web-port 5173 \
    --dart-define=API_BASE_URL="http://localhost:${PORT}" \
    --dart-define=WEB_ROOT="$WEB_ROOT"
fi

echo "==> Building the web app"
(cd frontend && flutter pub get >/dev/null && flutter build web --release >/dev/null)

# The server serves whatever WEB_ROOT points at. Pointing it straight at the
# Flutter build directory means there is no copy step to forget.
export WEB_ROOT="$PWD/frontend/build/web"

echo
echo "Amber Cinema (development)"
echo "  site  -> http://localhost:${PORT}"
echo "  admin -> http://localhost:${PORT}/admin"
echo "  media -> ${MEDIA_ROOT}"
echo "  db    -> ${DB_PATH}"
echo
echo "Re-run after a UI change, or use ./scripts/dev.sh --watch for hot reload."
echo "Press Ctrl-C to stop."
echo

cd backend
exec dart run bin/server.dart
