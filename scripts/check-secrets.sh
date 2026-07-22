#!/usr/bin/env bash
# Guard: не пускать секреты в исходники. Грепает трекаемые файлы на паттерны
# приватных путей разработчика, mongo-URI с кредами и инлайновых паролей после
# `-p`. Падает (exit 1) при находке — секреты должны жить в .env, не в коде.
# Запуск: `npm run check:secrets` (или из pre-commit hook).
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# Трекаемые исходники (без .env* и самого guard-скрипта — они содержат паттерны).
mapfile -t FILES < <(
  git ls-files '*.ts' '*.tsx' '*.js' '*.mjs' '*.cjs' '*.sh' 2>/dev/null |
    grep -vE '(^|/)\.env|scripts/check-secrets\.sh$' || true
)
if [ "${#FILES[@]}" -eq 0 ]; then
  echo "check:secrets — нет отслеживаемых файлов для проверки"
  exit 0
fi

# Паттерны реальных утечек (консервативно, чтобы не ловить легитимный код).
PATTERNS=(
  '/Users/[A-Za-z]'                                              # Mac-домашний путь разработчика
  '/home/[A-Za-z][A-Za-z0-9_-]*/(Downloads|Desktop|Documents)'  # Linux-домашний путь
  'mongodb://[^"'"'"' ]*:[^"'"'"' /@]+@'                          # mongo-URI с логином:паролем
  '-p[[:space:]]+[A-Za-z0-9]{16,}'                               # `-p <длинный-литерал>` (docker/mongosh)
)

hit=0
for pat in "${PATTERNS[@]}"; do
  if out=$(grep -REnI --color=never "$pat" "${FILES[@]}" 2>/dev/null); then
    echo "✗ подозрительный секрет в коде [$pat]:"
    echo "$out"
    hit=1
  fi
done

if [ "$hit" -ne 0 ]; then
  echo
  echo "Секреты в коде запрещены — вынеси в .env (см. packages/e2e/.env.example)."
  exit 1
fi

echo "✓ check:secrets — секретов в коде не найдено"
exit 0
