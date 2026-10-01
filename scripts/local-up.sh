#!/usr/bin/env bash
# Persistent local workspace. Uses Docker only for MongoDB; never imports a shell .env.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${QA_PORT:-8091}"
MONGO_PORT="${QA_MONGO_PORT:-27077}"
MONGO_CONTAINER="${QA_MONGO_CONTAINER:-qa-mongo-local}"
PIDFILE="$ROOT/.local-control.pid"

for command in node npm docker curl; do
  command -v "$command" >/dev/null || { echo "Missing prerequisite: $command" >&2; exit 1; }
done
if [ ! -d "$ROOT/node_modules" ]; then
  echo "Run npm ci first." >&2; exit 1
fi
# Stop only a server positively identified as belonging to this checkout.
if [ -f "$PIDFILE" ]; then bash "$ROOT/scripts/local-down.sh"; fi
if curl -fsS --max-time 1 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
  echo "Port $PORT already serves an application. Stop it yourself or set QA_PORT; no process was killed." >&2
  exit 1
fi

docker info >/dev/null 2>&1 || { echo "Start Docker before make local." >&2; exit 1; }
if docker container inspect "$MONGO_CONTAINER" >/dev/null 2>&1; then
  docker start "$MONGO_CONTAINER" >/dev/null
else
  docker run -d --name "$MONGO_CONTAINER" -p "127.0.0.1:$MONGO_PORT:27017" mongo:7 >/dev/null
fi

echo "Building the current catalog and panel…"
(cd "$ROOT" && npm run catalog && npm run build --workspace @qa/panel)
mkdir -p "${QA_ARTIFACTS_DIR:-$ROOT/artifacts}"
(
  cd "$ROOT/packages/control"
  PORT="$PORT" QA_PANEL_ACCESS_MODE=local INTERNAL_SECRET= \
  QA_MONGO_URI="${QA_MONGO_URI:-mongodb://127.0.0.1:$MONGO_PORT}" \
  QA_E2E_DIR="$ROOT/packages/e2e" QA_PANEL_DIR="$ROOT/packages/panel/dist" \
  QA_ARTIFACTS_DIR="${QA_ARTIFACTS_DIR:-$ROOT/artifacts}" \
  nohup node --import tsx "$ROOT/packages/control/src/server.ts" >"$ROOT/.local-control.log" 2>&1 &
  echo "$!" >"$PIDFILE"
)
for _ in $(seq 1 45); do
  if ! kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
    echo "Control plane exited. See .local-control.log." >&2; exit 1
  fi
  if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
    echo "QA Vibe: http://127.0.0.1:$PORT"
    echo "Data is persistent. Add your own authorized test target before running scenarios."
    echo "Stop: make local-down (MongoDB and history are kept)."
    exit 0
  fi
  sleep 1
done
echo "Startup timeout. See .local-control.log; stop with make local-down." >&2
exit 1
