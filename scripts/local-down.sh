#!/usr/bin/env bash
# Остановка локального QA-стола (control-plane; Mongo-контейнер оставляем — в нём история).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PIDFILE="$ROOT/.local-control.pid"

if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
  kill "$(cat "$PIDFILE")"
  rm -f "$PIDFILE"
  echo "✓ Control-plane остановлен"
else
  echo "Control-plane не запущен (pid-файла нет или процесс мёртв)"
fi
echo "Mongo-контейнер qa-mongo-local оставлен (история прогонов). Остановить: docker stop qa-mongo-local"
