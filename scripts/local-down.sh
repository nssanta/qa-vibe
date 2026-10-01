#!/usr/bin/env bash
# Stop only this checkout's identified server; keep MongoDB and artifacts intact.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PIDFILE="$ROOT/.local-control.pid"
if [ ! -f "$PIDFILE" ]; then echo "No local control-plane PID recorded."; exit 0; fi
PID="$(cat "$PIDFILE")"
if ! [[ "$PID" =~ ^[0-9]+$ ]]; then echo "Invalid PID file; refusing to signal a process." >&2; exit 1; fi
if ! kill -0 "$PID" 2>/dev/null; then rm -f "$PIDFILE"; echo "Control plane is already stopped."; exit 0; fi
ARGS="$(ps -p "$PID" -o args= 2>/dev/null || true)"
if [[ "$ARGS" != *"$ROOT/packages/control/src/server.ts"* ]]; then
  echo "PID $PID is not this checkout's server. No process was killed; inspect .local-control.pid." >&2
  exit 1
fi
kill "$PID"
rm -f "$PIDFILE"
echo "Control plane stopped. MongoDB, sessions and run history are retained."
