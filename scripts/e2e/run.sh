#!/usr/bin/env bash
# Browser end-to-end test: real Chrome drives the real frontend against a THROWAWAY backend
# (temporary database + photo folder), so your own data is never touched.
#
#   scripts/e2e/run.sh            plain HTTP: every screen and flow (browser_test.cjs)
#   scripts/e2e/run.sh --https    HTTPS: makes temporary certificates, runs both servers with TLS and checks the
#                                 phone-camera path with a fake camera that shows a place's QR label (browser_https.cjs)
#
# Needs: Google Chrome (or set CHROME_PATH), node/npm, and ports 8000, 8080 (+ 8081 for --https) free.
# Screenshots are saved to scripts/e2e/screenshots/.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
E2E="$ROOT/scripts/e2e"
PY="$ROOT/.venv/bin/python"
TMP="$(mktemp -d)"
MODE=http
[ "${1:-}" = "--https" ] && MODE=https

API_PORT=8000
WEB_PORT=8080
SETUP_PORT=8081
for base in 8000 18000 28000 38000; do
  ap=$base
  wp=$((base + 80))
  sp=$((base + 81))
  if ! lsof -iTCP:"$ap" -sTCP:LISTEN >/dev/null 2>&1 && ! lsof -iTCP:"$wp" -sTCP:LISTEN >/dev/null 2>&1 && ! lsof -iTCP:"$sp" -sTCP:LISTEN >/dev/null 2>&1; then
    API_PORT=$ap
    WEB_PORT=$wp
    SETUP_PORT=$sp
    break
  fi
done

BACK_PID=""
FRONT_PID=""
cleanup() {
  [ -n "$BACK_PID" ] && kill "$BACK_PID" 2>/dev/null || true
  [ -n "$FRONT_PID" ] && kill "$FRONT_PID" 2>/dev/null || true
  rm -rf "$TMP"
}
trap cleanup EXIT

[ -d "$E2E/node_modules" ] || (cd "$E2E" && npm install --no-audit --no-fund --loglevel=error)

"$PY" - "$TMP/photo.jpg" <<'PY'
import sys
from PIL import Image, ImageDraw
im = Image.new("RGB", (1800, 1200), (230, 210, 120))
d = ImageDraw.Draw(im)
d.rectangle([150, 150, 1000, 900], fill=(110, 60, 40))
d.ellipse([1100, 250, 1650, 800], fill=(30, 100, 170))
im.save(sys.argv[1], quality=90)
PY

# The address a phone would use. The pages are tested through it as well as through localhost.
HOST="$("$PY" -c "import sys; sys.path.insert(0, '$ROOT/backend'); from app.config import detect_lan_ip; print(detect_lan_ip())")"

if [ "$MODE" = https ]; then
  "$PY" "$ROOT/backend/scripts/make_cert.py" --dir "$TMP/certs" >/dev/null
  SCHEME=https
  BACK_TLS=(--ssl-certfile "$TMP/certs/server.pem" --ssl-keyfile "$TMP/certs/server-key.pem")
  FRONT_ARGS=(--https --cert "$TMP/certs/server.pem" --key "$TMP/certs/server-key.pem" --ca "$TMP/certs/rootCA.pem")
  CURL=(curl -fsk)
  SEED_ENV=(SSL_CERT_FILE="$TMP/certs/rootCA.pem") # the seed script trusts our temporary CA, like a phone would.
  # (Only for that one command: leaking it would make the "untrusted certificate is refused" check meaningless.)
else
  SCHEME=http
  BACK_TLS=()
  FRONT_ARGS=()
  CURL=(curl -fs)
  SEED_ENV=()
fi

# `exec` makes the background PID the server itself, so cleanup really stops it.
# Accounts: the browser tests sign in as this demo account and also sign up new ones. Codes go to a file, not email.
export E2E_EMAIL="demo@example.com" E2E_PASSWORD="tulsi-garden-1" E2E_MAIL_FILE="$TMP/outbox.jsonl"
export FMI_DATABASE_URL="sqlite:///$TMP/e2e.db" FMI_MEDIA_DIR="$TMP/media"
export FMI_MAIL_BACKEND=file FMI_MAIL_FILE="$E2E_MAIL_FILE" FMI_MIN_FREE_DISK_MB=0
(cd "$ROOT/backend" && "$PY" scripts/manage_users.py create "$E2E_EMAIL" "$E2E_PASSWORD" >/dev/null \
  && "$PY" scripts/manage_users.py make-superadmin "$E2E_EMAIL" >/dev/null) # the demo account is the administrator

(cd "$ROOT/backend" && FMI_HTTPS=$([ "$MODE" = https ] && echo 1 || echo 0) \
  FMI_PUBLIC_API_URL="$SCHEME://$HOST:$API_PORT" FMI_PUBLIC_FRONTEND_URL="$SCHEME://$HOST:$WEB_PORT" \
  FMI_DATABASE_URL="sqlite:///$TMP/e2e.db" FMI_MEDIA_DIR="$TMP/media" \
  exec "$PY" -m uvicorn app.main:app --host 0.0.0.0 --port "$API_PORT" ${BACK_TLS[@]+"${BACK_TLS[@]}"} >"$TMP/backend.log" 2>&1) &
BACK_PID=$!
(FMI_HTTPS=$([ "$MODE" = https ] && echo 1 || echo 0) exec "$PY" "$ROOT/scripts/serve_frontend.py" --port "$WEB_PORT" --setup-port "$SETUP_PORT" --api-port "$API_PORT" ${FRONT_ARGS[@]+"${FRONT_ARGS[@]}"} >"$TMP/frontend.log" 2>&1) &
FRONT_PID=$!

for _ in $(seq 1 40); do
  "${CURL[@]}" "$SCHEME://localhost:$API_PORT/api/health" >/dev/null 2>&1 && break
  sleep 0.5
done
"${CURL[@]}" "$SCHEME://localhost:$API_PORT/api/health" >/dev/null || { echo "Backend did not start:"; cat "$TMP/backend.log"; exit 1; }

env ${SEED_ENV[@]+"${SEED_ENV[@]}"} SEED_EMAIL="$E2E_EMAIL" SEED_PASSWORD="$E2E_PASSWORD" "$PY" "$ROOT/backend/scripts/seed_demo.py" "$SCHEME://localhost:$API_PORT" >/dev/null

mkdir -p "$E2E/screenshots"
export E2E_PHOTO="$TMP/photo.jpg" E2E_SHOTS="$E2E/screenshots" E2E_HOST="$HOST"
export E2E_API_PORT="$API_PORT" E2E_WEB_PORT="$WEB_PORT" E2E_SETUP_PORT="$SETUP_PORT"

# Hard cap so a stuck Puppeteer/Chrome run cannot hang the machine (override with E2E_TIMEOUT_SEC).
E2E_TIMEOUT_SEC="${E2E_TIMEOUT_SEC:-900}"
run_node() {
  if command -v gtimeout >/dev/null 2>&1; then gtimeout --signal=TERM "$E2E_TIMEOUT_SEC" node "$@"
  elif command -v timeout >/dev/null 2>&1; then timeout --signal=TERM "$E2E_TIMEOUT_SEC" node "$@"
  else
    echo "E2E: no timeout command (install coreutils); using in-script E2E_TIMEOUT_MS only." >&2
    node "$@"
  fi
}

if [ "$MODE" = https ]; then
  # Place 7 (Loft cabinet 1): a video of its QR label for Chrome's fake camera to play.
  "$PY" "$E2E/make_qr_video.py" "https://localhost:$API_PORT" 7 "$TMP/label.mjpeg"
  E2E_CA="$TMP/certs/rootCA.pem" E2E_VIDEO="$TMP/label.mjpeg" run_node "$E2E/browser_https.cjs"
else
  echo "E2E: browser steps log on stderr (▶ step name). Timeout ${E2E_TIMEOUT_SEC}s." >&2
  run_node "$E2E/browser_test.cjs"
fi
