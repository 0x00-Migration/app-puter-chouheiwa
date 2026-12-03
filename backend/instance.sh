#!/usr/bin/env bash
# Control the isolated dev/联调 Puter backend instance (official acde preload +
# private unix sockets, no TCP). Data lives in .dev-data (gitignored).
#   backend/instance.sh start|stop|restart|status|health
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA="$ROOT/.dev-data"
SOCKS="$DATA/sockets"
PORT="${PORT:-4100}"
LOG="${PUTER_LOG:-/tmp/puter-run.log}"
PRELOAD="$ROOT/vendor/acdev-1.2.3/acde-listen.js"

start() {
  mkdir -p "$SOCKS"
  if status >/dev/null 2>&1; then echo "already running"; exit 0; fi
  rm -f "$SOCKS"/*.sock
  setsid bash -c "cd '$ROOT'; ACDE_APP_ID=puter ACDE_APP_DATA='$DATA' ACDE_APP_SOCKETS='$SOCKS' PORT=$PORT exec bun --preload '$PRELOAD' '$ROOT/backend/entry.js' > '$LOG' 2>&1" < /dev/null &
  disown || true
  echo "started (log: $LOG)"
}

stop() {
  # Kill only bun processes running this project's entry (not unrelated bun).
  for pid in $(pgrep -x bun 2>/dev/null); do
    if tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null | grep -q "$ROOT/backend/entry.js"; then
      kill "$pid" 2>/dev/null || true
    fi
  done
  sleep 1
  rm -f "$SOCKS"/*.sock
  echo "stopped"
}

status() {
  for pid in $(pgrep -x bun 2>/dev/null); do
    if tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null | grep -q "$ROOT/backend/entry.js"; then
      [ -S "$SOCKS/$PORT.sock" ] && return 0
    fi
  done
  return 1
}

health() {
  curl -s --max-time 6 --unix-socket "$SOCKS/$PORT.sock" http://acde.local/healthcheck
  echo
}

case "${1:-}" in
  start) start ;;
  stop) stop ;;
  restart) stop; start ;;
  status) status && echo running || echo stopped ;;
  health) health ;;
  *) echo "usage: $0 start|stop|restart|status|health"; exit 2 ;;
esac