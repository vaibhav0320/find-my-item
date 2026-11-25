#!/usr/bin/env bash
# Starts the API (reachable from phones on the same Wi-Fi).
#
#   scripts/run_backend.sh            http://0.0.0.0:8000
#   scripts/run_backend.sh --https    https://0.0.0.0:8000   (phone camera scanning needs this)
#
# HTTPS settings come from backend/.env or FMI_* variables (FMI_HTTPS, FMI_TLS_CERT, FMI_TLS_KEY).
# Prototype: certificates are made automatically in certs/ the first time (scripts/make_cert.sh).
# Real domain: set FMI_TLS_CERT / FMI_TLS_KEY to your Let's Encrypt files.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PY="$ROOT/.venv/bin/python"
cd "$ROOT/backend"

[ "${1:-}" = "--https" ] && export FMI_HTTPS=1
setting() { "$PY" -c "from app.config import settings; print(settings.$1)"; }  # same source of truth as the app

args=(app.main:app --host 0.0.0.0 --port 8000 --reload)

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
  args+=(--ssl-certfile "$CERT" --ssl-keyfile "$KEY")
fi

exec "$PY" -m uvicorn "${args[@]}"
