# qa-service

**Мультиплатформенная** QA-платформа: автотесты (дневной чек-лист, регрессия,
тарифы, нагрузка) под ЛЮБОЙ сайт/продукт, control-plane с очередью прогонов и
HITL, веб-панель для QA + LLM-хуки на локальных моделях. Первая цель — maracuya
(её тесты/специфика изолированы в доменных пакетах `src/domains/maracuya`), а
ядро — generic: сменные «цель проекта» (URL/куки/эндпоинты авторизации), DSL,
профили браузера, источники логов.

Возможности: **проекты** (независимые окружения — свой сайт/креды/цели),
запуск прогонов и **живой экран браузера**, **создание тестов словами через ИИ**
(смотрит реальный DOM цели), шаг **`eval_js`** (JS-консоль как шаг),
**наблюдаемость прогона** — вкладки Консоль / Сеть (раскрываемая, как F12) / SSE /
логи сервера, **ИИ-диагноз падений** (читает эти артефакты), гибкий per-test
конфиг, профили браузера (движок/устройство/сеть), гибкие источники логов (не
привязка к стеку), нагрузочный HTTP-харнесс, видеозапись, тренды/карантин/флаки,
7 тем, тур и справка. Ядро (`packages/e2e`) самодостаточно — тесты как код на
Playwright работают и без панели.

---

## Требования

- **Node.js ≥ 24** и npm
- **Docker** (для локальной MongoDB)
- Linux/macOS (проверено на Linux)

## Запуск за 3 команды

```bash
npm install                                  # 1. зависимости (версии из package-lock.json)
npm run install:browsers --workspace @qa/e2e # 2. браузеры Playwright
make local                                   # 3. поднять стол: Mongo + control-plane + панель
```

Готово → открой **http://127.0.0.1:8091**. Остановить: `make local-down`.

### По операционным системам

**macOS / Linux** — как выше (нужны Node 24 + Docker Desktop запущен). Если нет
Node: `nvm install 24` (или с nodejs.org). `make` есть из коробки.

**Windows** — проще всего через **WSL2 (Ubuntu)**: внутри WSL те же три команды,
что и для Linux. Нативно (без WSL) `make` и bash-скрипты не работают — тогда
запускай без `make`:

```bash
docker run -d --name qa-mongo-local -p 27077:27017 mongo:7
npm run build --workspace @qa/panel
cd packages/control
# PowerShell:
$env:PORT=8091; $env:QA_MONGO_URI="mongodb://127.0.0.1:27077"; $env:QA_E2E_DIR="../e2e"; $env:QA_PANEL_DIR="../panel/dist"; npx tsx src/server.ts
```

Порт панели тот же — http://127.0.0.1:8091.

Дальше в панели: **➕ Новый тест** → опиши проверку по-русски → «🤖 Собрать шаги с
ИИ» → сохрани → включи «👁 Смотреть вживую» → запусти → смотри живой экран и лог.

> `make local` тратит кредиты dev-аккаунта (прогоны идут против `chat.maracuya.dev`).

## Для Claude Code / Opus (поднять с агентом)

Открой папку в Claude Code и скажи: «подними QA-стол по README». Агент выполнит
три команды выше. Полезные цели: `make install`, `make local`, `make local-down`,
`make test` (юнит-тесты), `make typecheck`.

## Ключевые версии

Node ≥24 · Playwright 1.49 · TypeScript 5.9 · Express 5 · React 18 · Vite 6 ·
MongoDB-драйвер 7 · zod 3 · node-cron 4 · framer-motion 11. Точные версии
зафиксированы в `package-lock.json` — `npm install` ставит воспроизводимо.

## ⚠️ Секреты (файл `packages/e2e/.env`)

В архиве `.env` идёт **с рабочими значениями** (QA-аккаунт + LLM-ключи vLLM) —
чтобы ИИ-фичи и авторизованные тесты работали **из коробки**. Это **секреты**:
архив и репозиторий **не публиковать наружу**, только внутренняя передача. Свой
аккаунт/ключи (и при необходимости Grafana/Loki) меняются в `packages/e2e/.env`.
Сессии (`.auth/`) в архив НЕ входят — при первом авторизованном прогоне
выполните `QA_ENV=dev npm run auth:capture --workspace @qa/e2e` (логин по паролю
из `.env`), либо добавьте аккаунт в панели (**Аккаунты → Добавить сессию**:
вставить куку / видимый браузер).

## Состав (npm workspaces)

| Пакет | Роль |
|---|---|
| `packages/e2e` | Playwright-workspace: тесты web/admin/telegram, ООП page-object слой (`src/pages`), env-профили, сидинг, захват сессий. |
| `packages/catalog` | «Головы» тестов: zod-схема сценария, `defineScenario()`, ручной чек-лист, сборка `catalog.json` (83 сценария). Ядро DSL — generic; chat/agent-шаги maracuya — в `src/domains/maracuya`. |
| `packages/control` | Control-plane: очередь прогонов → спавн Playwright → результаты в Mongo (`qa_db`), REST `/api/v1/qa/*`, HITL-брокер, vault (AES-256-GCM), Loki-логи, cron, раздача панели. |
| `packages/panel` | Веб-панель QA (React+Vite, русская, тёмная/светлая): дашборд, прогоны, каталог с тумблерами, тренды, HITL. |

## Быстрый старт (локально)

```bash
npm install
npm run install:browsers --workspace @qa/e2e

# 1. Только тесты (без control-plane):
cd packages/e2e && cp .env.example .env   # QA_ENV=dev, креды QA-аккаунта
QA_ENV=dev npx playwright test --project=web-guest

# 2. Авторизованный тир: одноразовый захват сессии (нужны E2E_USER_EMAIL/PASSWORD в .env)
QA_ENV=dev npm run auth:capture --workspace @qa/e2e

# 3. Весь стол (API + панель): Mongo + control-plane + панель
docker run -d --name qa-mongo-local -p 27077:27017 mongo:7
cd packages/control && PORT=8091 QA_MONGO_URI=mongodb://127.0.0.1:27077 \
  QA_E2E_DIR=$(realpath ../e2e) npx tsx src/server.ts
# Панель: собранная раздаётся самим control-plane на http://127.0.0.1:8091
# (нужен `npm run build --workspace @qa/panel`), либо dev-режим:
npm run dev --workspace @qa/panel        # http://localhost:5173, проксирует /api на 8091
```

Прогон через API: `POST /api/v1/qa/runs {"suite":"daily","env":"dev"}` — суиты
резолвятся по каталогу («головам»), HTML-отчёт каждого прогона доступен из панели.

## Окружения и безопасность

- `QA_ENV=dev` — полный режим (трата кредитов/деструктив разрешены), `prod` — read-only smoke.
- Секреты (пароли аккаунтов, storageState сессий) — в vault (AES-256-GCM, `QA_VAULT_KEY`).
- Флаки — тег `@quarantine` (исключён из прогонов, возвращается `QA_INCLUDE_QUARANTINE=1`).
- Найденные баги фронта фиксируются `test.fixme` с цитатами кода — видны в отчётах.

## Проверки качества

```bash
npm run typecheck   # все пакеты (0 ошибок)
npm test            # юниты catalog/control + конфиг e2e
npm run catalog     # сборка catalog.json (валидация «голов», дубли id = ошибка)
npm run fmt:check
```

## Документация

- `docs/ARCHITECTURE.md` — архитектура, слои, потоки данных.
- `packages/e2e/README.md` — как устроены тесты и тиры авторизации.
- `env.example` — все переменные окружения control-plane.
