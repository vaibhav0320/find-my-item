#!/usr/bin/env bash
# Start / stop both servers (API + web app) in the background with one command.
#
#   scripts/servers.sh start            http://localhost:8000 (API) and :8080 (web app)
#   scripts/servers.sh start --https    same ports over HTTPS (+ phone setup page on :8081)
#   scripts/servers.sh stop             stop both (also anything else listening on those ports)
#   scripts/servers.sh restart [--https]
#   scripts/servers.sh status
#   scripts/servers.sh logs             follow both logs (Ctrl-C leaves the servers running)
#
# It just wraps scripts/run_backend.sh and scripts/run_frontend.sh, so certificates and FMI_* settings
# behave exactly as documented there. PIDs, the current mode and the logs live in .run/ (git-ignored).
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RUN="$ROOT/.run"
PORTS=(8000 8080 8081)

usage() { sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }

listeners() { lsof -ti "tcp:$1" -sTCP:LISTEN 2>/dev/null || true; }   # PIDs listening on a port
port_busy() { [ -n "$(listeners "$1")" ]; }
any_busy() { local p; for p in "${PORTS[@]}"; do port_busy "$p" && return 0; done; return 1; }

lan_ip() { ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true; }

current_mode() { [ -f "$RUN/mode" ] && cat "$RUN/mode" || echo "http"; }

stop_servers() {
  local pids="" p f
  for f in "$RUN"/backend.pid "$RUN"/frontend.pid; do
    [ -f "$f" ] && pids="$pids $(cat "$f")"
  done
  for p in "${PORTS[@]}"; do pids="$pids $(listeners "$p")"; done
  pids="$(echo "$pids" | tr ' ' '\n' | grep -E '^[0-9]+$' | sort -u | tr '\n' ' ')"

  if [ -z "${pids// /}" ]; then
    echo "Nothing was running."
    rm -f "$RUN"/*.pid "$RUN/mode"
    return 0
  fi

  kill $pids 2>/dev/null || true
  local i
  for i in $(seq 1 50); do                       # wait up to 5 s for a clean exit
    any_busy || break
    sleep 0.1
  done
  if any_busy; then                              # still stuck: force it
    for p in "${PORTS[@]}"; do
      local left; left="$(listeners "$p")"
      [ -n "$left" ] && kill -9 $left 2>/dev/null || true
    done
    sleep 0.3
  fi

  rm -f "$RUN"/*.pid "$RUN/mode"
  if any_busy; then
    echo "Could not free ports ${PORTS[*]}." >&2
    return 1
  fi
  echo "Servers stopped."
}

wait_for() {   # wait_for <url> <seconds> -> 0 once the URL answers
  local url="$1" i
  for i in $(seq 1 $(($2 * 5))); do
    curl -fsk -o /dev/null --max-time 2 "$url" && return 0
    sleep 0.2
  done
  return 1
}

start_servers() {
  local flag="${1:-}" scheme="http" mode="http"
  case "$flag" in
    "") ;;
    --https) scheme="https"; mode="https" ;;
    *) echo "Unknown option: $flag" >&2; usage 1 ;;
  esac

  if any_busy; then
    echo "Something is already listening on one of ports ${PORTS[*]}." >&2
    echo "Run 'scripts/servers.sh stop' first (or use 'restart')." >&2
    return 1
  fi

  mkdir -p "$RUN"
  echo "$mode" > "$RUN/mode"
  : > "$RUN/backend.log"
  : > "$RUN/frontend.log"

  # Same start scripts as always; stdin closed and output to the logs so they survive this shell.
  nohup "$ROOT/scripts/run_backend.sh" ${flag:+"$flag"} > "$RUN/backend.log" 2>&1 < /dev/null &
  echo $! > "$RUN/backend.pid"
  nohup "$ROOT/scripts/run_frontend.sh" ${flag:+"$flag"} > "$RUN/frontend.log" 2>&1 < /dev/null &
  echo $! > "$RUN/frontend.pid"
  disown 2>/dev/null || true

  echo "Starting servers ($mode mode)..."
  local ok=1
  wait_for "$scheme://localhost:8000/api/health" 40 || { ok=0; echo "API did not start:" >&2; tail -n 15 "$RUN/backend.log" >&2; }
  wait_for "$scheme://localhost:8080/" 40 || { ok=0; echo "Web app did not start:" >&2; tail -n 15 "$RUN/frontend.log" >&2; }

  if [ "$ok" -eq 0 ]; then
    stop_servers >/dev/null 2>&1
    return 1
  fi

  local ip; ip="$(lan_ip)"
  echo "Running."
  echo "  This laptop : $scheme://localhost:8080   (API docs: $scheme://localhost:8000/docs)"
  [ -n "$ip" ] && echo "  Phone (Wi-Fi): $scheme://$ip:8080"
  [ "$mode" = "https" ] && [ -n "$ip" ] && echo "  Phone setup  : http://$ip:8081   (first time only)"
  echo "  Stop with    : scripts/servers.sh stop      Logs: scripts/servers.sh logs"
}

status_servers() {
  local mode scheme; mode="$(current_mode)"; scheme="$mode"
  local up=0
  if port_busy 8000; then echo "API      : running  ($scheme://localhost:8000)"; up=1; else echo "API      : stopped"; fi
  if port_busy 8080; then echo "Web app  : running  ($scheme://localhost:8080)"; up=1; else echo "Web app  : stopped"; fi
  [ "$up" -eq 1 ] && echo "Mode     : $mode"
  [ "$up" -eq 1 ]
}

case "${1:-}" in
  start)   shift; start_servers "$@" ;;
  stop)    stop_servers ;;
  restart) shift; stop_servers && start_servers "$@" ;;
  status)  status_servers ;;
  logs)    mkdir -p "$RUN"; touch "$RUN/backend.log" "$RUN/frontend.log"; exec tail -n 20 -f "$RUN/backend.log" "$RUN/frontend.log" ;;
  -h|--help|help) usage 0 ;;
  *) usage 1 ;;
esac
