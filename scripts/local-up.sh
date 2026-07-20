#!/usr/bin/env bash
# Локальный запуск QA-стола одной командой: Mongo + control-plane + панель.
# Использование:  ./scripts/local-up.sh        (или `make local`)
# Остановка:      ./scripts/local-down.sh      (или `make local-down`)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${QA_PORT:-8091}"
MONGO_PORT="${QA_MONGO_PORT:-27077}"
ARTIFACTS="${QA_ARTIFACTS_DIR:-$ROOT/artifacts}"
PIDFILE="$ROOT/.local-control.pid"

echo "── QA-стол: локальный запуск ──────────────────────────────"

# 1. Mongo в docker (создаём или будим существующий контейнер).
if ! docker ps --format '{{.Names}}' | grep -q '^qa-mongo-local$'; then
  if docker ps -a --format '{{.Names}}' | grep -q '^qa-mongo-local$'; then
    docker start qa-mongo-local >/dev/null
  else
    docker run -d --name qa-mongo-local -p "$MONGO_PORT:27017" mongo:7 >/dev/null
  fi
  echo "✓ Mongo поднята (docker: qa-mongo-local, порт $MONGO_PORT)"
else
  echo "✓ Mongo уже работает (qa-mongo-local)"
fi

# 2. Панель: собираем, если нет свежей сборки.
if [ ! -f "$ROOT/packages/panel/dist/index.html" ]; then
  echo "… Собираю панель (@qa/panel)"
  (cd "$ROOT" && npm run build --workspace @qa/panel >/dev/null)
fi
echo "✓ Панель собрана"

# 3. Останавливаем прежний control-plane: по pid-файлу, по слушателю порта
#    И вымести ВСЕ экземпляры server.ts этого репозитория (зомби без порта
#    продолжают клеймить прогоны из Mongo-очереди старым кодом!).
if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
  kill "$(cat "$PIDFILE")" 2>/dev/null || true
fi
LISTENER=$(ss -ltnp 2>/dev/null | grep ":$PORT " | grep -oE 'pid=[0-9]+' | cut -d= -f2 | head -1 || true)
if [ -n "${LISTENER:-}" ]; then
  kill "$LISTENER" 2>/dev/null || true
fi
# Зомби-свип: любой процесс с "src/server.ts" в cmdline, чей cwd — наш control.
for PID in $(pgrep -f "src/server\.ts" 2>/dev/null || true); do
  CWD=$(readlink "/proc/$PID/cwd" 2>/dev/null || true)
  if [ "$CWD" = "$ROOT/packages/control" ]; then
    kill -9 "$PID" 2>/dev/null || true
  fi
done
sleep 1

# 3a. Пробрасываем LLM-переменные из e2e/.env в control-plane (черновик
#     сценария, диагноз падений). Значения простые (без пробелов/кавычек).
E2E_ENV="$ROOT/packages/e2e/.env"
if [ -f "$E2E_ENV" ]; then
  set -a
  # shellcheck disable=SC1090
  . <(grep -E '^QA_LLM_(BASE_URL|API_KEY|MODEL|PRO_BASE_URL|PRO_API_KEY|PRO_MODEL)=' "$E2E_ENV" || true)
  set +a
  if [ -n "${QA_LLM_BASE_URL:-}" ]; then
    echo "✓ LLM для QA-фич подхвачен из e2e/.env (model=${QA_LLM_MODEL:-?})"
  fi
fi

# 4. Запускаем control-plane в фоне (лог: .local-control.log).
#    QA_LLM_* экспортированы выше (set -a) и наследуются субшеллом.
mkdir -p "$ARTIFACTS"
(
  cd "$ROOT/packages/control"
  PORT="$PORT" \
  QA_MONGO_URI="mongodb://127.0.0.1:$MONGO_PORT" \
  QA_E2E_DIR="$ROOT/packages/e2e" \
  QA_PANEL_DIR="$ROOT/packages/panel/dist" \
  QA_ARTIFACTS_DIR="$ARTIFACTS" \
  nohup npx tsx src/server.ts >"$ROOT/.local-control.log" 2>&1 &
)

# 5. Ждём health; pid пишем ПО ФАКТУ — у процесса, слушающего порт
#    (npx — обёртка, её pid бесполезен для остановки).
for _ in $(seq 1 30); do
  if curl -s -m 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
    ss -ltnp 2>/dev/null | grep ":$PORT " | grep -oE 'pid=[0-9]+' | cut -d= -f2 | head -1 >"$PIDFILE"
    echo "✓ Control-plane жив (pid $(cat "$PIDFILE"))"
    echo ""
    echo "──────────────────────────────────────────────────────────"
    echo "  Панель:   http://127.0.0.1:$PORT"
    echo "  Лог:      $ROOT/.local-control.log"
    echo "  Прогоны тратят кредиты dev-аккаунта (QA_ENV=dev)."
    echo "──────────────────────────────────────────────────────────"
    exit 0
  fi
  sleep 1
done

echo "✗ Control-plane не поднялся за 30с — смотри $ROOT/.local-control.log" >&2
exit 1
