#!/usr/bin/env bash
# Makes the local HTTPS certificates in certs/ (see backend/app/services/tls.py). Extra options are passed on:
#   scripts/make_cert.sh [--host NAME_OR_IP] [--ip IP] [--new-ca]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
exec "$ROOT/.venv/bin/python" "$ROOT/backend/scripts/make_cert.py" "$@"
