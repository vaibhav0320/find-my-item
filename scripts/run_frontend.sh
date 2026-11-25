#!/usr/bin/env bash
# Serves the static frontend (see scripts/serve_frontend.py).
#
#   scripts/run_frontend.sh            http://0.0.0.0:8080
#   scripts/run_frontend.sh --https    https://0.0.0.0:8080, plus a phone setup page on http://0.0.0.0:8081
#
# Use the same mode for the backend (scripts/run_backend.sh --https): a secure page may only talk to a secure API.
# Settings come from backend/.env or FMI_* variables, exactly like the backend (FMI_HTTPS, FMI_TLS_CERT, FMI_TLS_KEY).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PY="$ROOT/.venv/bin/python"

[ "${1:-}" = "--https" ] && export FMI_HTTPS=1
setting() { (cd "$ROOT/backend" && "$PY" -c "from app.config import settings; print(settings.$1)"); }

if [ "$(setting https)" = "True" ]; then
  CERT="$(setting tls_cert)"
  KEY="$(setting tls_key)"
  if [ ! -f "$CERT" ] || [ ! -f "$KEY" ]; then
    if [ "$CERT" = "$ROOT/certs/server.pem" ]; then
      echo "No HTTPS certificate yet - making one for this laptop..."
      "$ROOT/scripts/make_cert.sh"
    else
      echo "HTTPS is on but the certificate files were not found: $CERT / $KEY" >&2
      exit 1
    fi
  fi
fi

exec "$PY" "$ROOT/scripts/serve_frontend.py" "$@"
