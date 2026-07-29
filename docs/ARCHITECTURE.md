# Архитектура qa-service

> Статус: Фаза 1 (ядро фреймворка). Документ дополняется по мере реализации фаз.

## Назначение

Единая QA-платформа maracuya/mmemo: автоматические Playwright-тесты дневного чек-листа
и регрессии, полуавтоматические проверки (human-in-the-loop через Telegram-бота),
ручные пункты матрицы платформ в том же каталоге, веб-панель для QA и LLM-хуки
на локальных моделях (`local/maracuya-*`).

## Слои (эталонная 4-слойная модель тест-платформ)

| Слой | Реализация |
|---|---|
| Test suite | `packages/e2e` (Playwright, TS) + `packages/catalog` («головы» сценариев) |
| Execution backbone | `packages/control`: очередь прогонов в Mongo, спавн `npx playwright test`, контейнер `qa-runner` |
| Environments | Профили `local` / `dev` / `prod` (`packages/e2e/src/env`), capabilities + safety-политики |
| Observability | Артефакты Playwright (trace/скриншоты/видео), Loki-выборки по `relatedServices`, LLM-диагноз |

## Пакеты

### `packages/catalog`
«Источник истины» о сценариях. У каждого спека — сайдкар `<name>.meta.ts` c
`export const meta = defineScenario({...})`: id, название, описание, список проверок
(`checks[]` — мапятся на `test.step()`), суиты, платформы, требуемые capabilities,
политика по окружениям, `relatedServices` (для выборки логов), HITL-спецификация,
LLM-рубрики. Сборщик (`build.ts`) сканирует меты + ручной чек-лист (`manual/checklist.ts`)
и генерирует `catalog.json` — его читают Telegram-бот, веб-панель и LLM-ассистент.

Правка без кода: git — источник истины структуры; поверх — overrides в Mongo
(enable/quarantine/params/расписания) и инстансы параметризованных шаблонов проверок
(белый список: `page-opens`, `element-visible`, `chat-answer-contains`, `network-flag`,
`toggle-persists`, `screenshot-matches`). Произвольный код из БД не исполняется.

### `packages/e2e`
Playwright-workspace:
- `src/env` — профили окружений: URL-ы, capabilities (`mongo-direct`, `internal-seeding`,
  `credit-topup`, `llm`, `chat-spend`), стратегия получения OTP (`mongo`/`env`/`hitl`),
  safety-политики (`allowCreditSpend`, `allowDestructive`). Тест декларирует требования
  через meta → self-skip, если окружение не даёт нужного.
- `src/auth` — гостевой bootstrap, passwordless-логин, стратегии получения кода.
- `src/seed` — сидинг: предверифицированные пользователи в `users_db.users`,
  пополнение кредитов через payment-service internal API (эталон —
  `api-gateway/test/integration/e2e_helpers_test.go`).
- `src/selectors` — page-object слой (фронт почти без `data-testid`, якоримся на
  accessible names; словари ru/en).
- `src/visual` — пиксельные снапшоты (`toHaveScreenshot`, маски динамики) и
  layout-ассерты (взаимное расположение, вписанность во вьюпорт).
- `src/fixtures` — web/admin/telegram (+ hitl, llm — в следующих фазах).

### `packages/control` *(Фаза 3)*
Express 5 control-plane: run store (Mongo `qa_db`), очередь прогонов
(claim через `findOneAndUpdate`), спавн раннера, ретенция артефактов,
Telegram-бот (grammY, long-polling, whitelist по TG user id), HITL-брокер,
vault кредов/сессий (AES-256-GCM; storageState переживает прогоны),
cron-планировщик, Loki-клиент, REST `/api/v1/qa/*` (общий для бота и панели),
статик-хостинг HTML-отчётов.

### `packages/panel` *(Фаза 4)*
React + Vite SPA: каталог (тумблеры/параметры), запуск, история прогонов,
тренды (pass-rate, длительности), ассистент. Ходит в REST control-plane.

## Матрица платформ (ярусы)

- **A — авто (ежедневно):** chromium (Chrome + Яндекс≈Chromium), firefox,
  webkit (≈Safari), mobile-эмуляция Pixel 7 / iPhone 14, Telegram Mini App через
  стаб `Telegram.WebApp` (chromium + webkit).
- **B — полуручной:** реальные iOS Safari / TG-приложения / desktop app /
  OAuth / платежи — `kind: manual` в каталоге, бот собирает подтверждения
  оператора; результат в той же сводке прогона.
- **C — фермы девайсов:** не закладываем (каталог расширяем).

## HITL

`hitl.request('otp-email', {...})` в тесте → POST в control-plane → бот шлёт
force-reply оператору → ответ резолвит промис → тест продолжается.
Таймаут → аккуратный skip с аннотацией. HITL-тесты — отдельный serial-project.

## Деплой

Два контейнера: `qa-control` (node:24-alpine) и `qa-runner`
(`mcr.microsoft.com/playwright:v1.61.1-noble`, `shm_size: 8g`), compose на
dev-сервере, внутренние docker-сети (порты не публикуются). Прод тестируется
снаружи по HTTPS в safe-профиле. TG-бот — long-polling (только исходящий трафик).

## Аналитика прогонов (волна B)

Quick-wins поверх run store, целиком в `packages/control` (чистая логика —
`src/analytics/{key,diff,flaky}.ts`, роуты — `src/http/api.ts`).

- **Дифф прогонов** — `GET /runs/:seq/diff?against=<seq|golden|prev>` (дефолт
  `prev` — ближайший предыдущий прогон той же suite+env со статусом
  passed/failed). Сравнение по стабильному testId (`scenarioId`, иначе
  `title::project`) даёт `newlyFailed`/`fixed`/`stillFailing`/`flakyCandidates`
  (`flakyCandidates` — тесты с upstream-статусом `flaky` в текущем прогоне).
  Первый прогон suite+env (нет prev) и пропавшие из каталога тесты обрабатываются
  без ошибок — см. юнит-тесты `diff.test.ts`.
- **Golden run** — `POST /runs/:seq/golden {golden}` помечает/снимает эталон;
  на suite+env — не более одного (снимается со старого при установке нового,
  плюс частичный уникальный индекс `{suite,env}` при `golden:true` в Mongo).
  `diff?against=golden` сравнивает с ним; если не назначен — 404.
- **Флаки-радар** — `GET /flaky?window=20&env=` считает по последним N
  completed-прогонам «перевороты» passed↔failed между соседними появлениями
  теста (`flips`) и `score = flips/(appearances-1)`; топ по убыванию score.
- **Known issues** — коллекция `known_issues` (`testId`, `reason`, `link?`,
  `active`), CRUD `GET/POST /known-issues`, `DELETE /known-issues/:id`
  (логическое — `active:false`, без физического удаления). В `GET /runs/:seq`
  каждый `failed`-результат с активным known issue получает аннотацию
  `knownIssue: {reason, link?}`; статус прогона/сводка не меняются.

## Журнал шагов (run_events)

Полный живой лог шагов прогона (в отличие от `progress.currentStep` — это
только «текущий указатель», сбрасывается на каждом тесте). Хронология:
`test-begin` / `test-end` / `step-end` каждого теста пишется в отдельную
Mongo-коллекцию `run_events` ({`seq`, `ts`, `type`, `payload`}, индекс
`{seq:1,_id:1}`); порядок `_id` == порядок вставки == хронология.

- **Reporter** (`packages/e2e/src/reporters/controlReporter.ts`) шлёт новое
  событие `step-end` из `onStepEnd`: именованные `test.step` — всегда, из
  `pw:api` — только навигация/действия (goto/click/fill/press/check/
  selectOption/upload и т.п. по префиксу человекочитаемого title; геттеры и
  `expect` не попадают), глубина вложенности `depth` ≤ 2. `step-end` копится и
  шлётся пачкой (не чаще раза в ~700мс + финальный flush в `onEnd`) одним
  POST-массивом на `.../events` — эндпоинт принимает и одиночный объект
  (обратная совместимость), и массив. Событие `step` (текущий шаг для
  `progress.currentStep`) осталось без изменений.
- **Control** (`src/runner/events.ts`): `parseRunEvents` разбирает тело
  запроса (объект или массив); `applyRunEvents` за один `findOne` применяет
  прогрессные обновления по каждому событию и одним `insertMany` пишет
  `test-begin`/`test-end`/`step-end` в `run_events` (событие `step` в журнал
  не попадает — оно эфемерно).
- **Чтение** — `GET /runs/:seq/log?after=<id>&limit=<N≤500,деф.300>&onlyErrors=1`:
  события по возрастанию `_id` после `after`, ответ
  `{events:[{id,ts,type,payload}], nextAfter, hasMore}`.
- **Ретенция**: `Runner.applyRetention` вместе со снятием `artifactsPath`
  сверх лимита (`QA_RETENTION_RUNS`) чистит `run_events` этих прогонов
  (`deleteMany({seq})`) — иначе журнал рос бы бесконечно даже после того, как
  сами артефакты уже подчищены.

## Кастомные сценарии и LLM (Фаза 5)

Ядро волн C/D ревизии: «создание тестов без кода» + LLM-ассистент. Безопасно по
построению — из БД исполняется только **белый список** параметризованных шагов,
произвольный код никогда не запускается.

### Шаблоны шагов (общий источник истины)

Схемы шагов и их метаданные живут в `@qa/catalog` (`src/steps.ts`) — пакет уже в
зависимостях и control-plane, и e2e, поэтому схема одна на оба (не дублируется).
Белый список (zod + русское описание для UI/LLM): `open_page`, `element_visible`,
`click`, `fill`, `expect_text`, `expect_no_errors`, `chat_ask`,
`chat_expect_reply`, `wait` (≤10с). Взаимоисключающие `selector`/`text`
проверяются `superRefine` (discriminatedUnion не принимает `.refine`).

Разделение ответственности: **схемы** — в `@qa/catalog`; **исполнители**
(маппинг `type` → функция на Playwright) — в
`packages/e2e/src/templates/registry.ts` (переиспользуют page-object слой:
чат-шаги ходят через `Composer`/`MessageList`).

Форма шага (пример):
```json
{ "type": "chat_expect_reply", "containsAny": ["4"], "minLength": 1 }
```

### Хранилище и CRUD

Коллекция `custom_scenarios` (Mongo control): `{ id: "custom.<slug>", title,
description?, steps[], suites:["custom"], envPolicy, archived, version,
createdAt, updatedAt }`. REST под `/api/v1/qa`:

- `GET /custom-scenarios` (по умолчанию без архивных; `?archived=true` — со всеми);
- `GET /custom-scenarios/:id`;
- `POST /custom-scenarios` — валидация шагов общим zod, генерация `id`, version 1;
- `PUT /custom-scenarios/:id` — обновление, бамп version;
- `DELETE /custom-scenarios/:id` — **архив** (`archived:true`), не физическое удаление.

Каталог: `GET /catalog` подмешивает активные custom-сценарии (`kind:"custom"`),
чтобы панель видела их без отдельного эндпоинта.

### Исполнение custom-раннером

Generic-спека `packages/e2e/tests/web/custom/custom-scenarios.spec.ts` (проект
`web-guest`) читает JSON-файл сценариев из `QA_CUSTOM_SCENARIOS_FILE` и генерит
`test()` c шагами через `test.step()` по реестру. Скип, если файла нет/пуст.

Раннер: `scenarioStages` отделяет id `custom.*` в `customIds`; `claimAndRun`
выгружает их из Mongo во временный файл `<artifacts>/custom-scenarios.json`,
добавляет стадию с generic-спекой (workers=1) и прокидывает путь через env
стадии. Запуск — тем же механизмом `POST /runs {scenarios:["custom.<id>"]}`.

### LLM-ассистент

Конфиг: `QA_LLM_BASE_URL`/`QA_LLM_API_KEY`/`QA_LLM_MODEL` (+ `*_PRO`) —
OpenAI-совместимый vLLM (`/chat/completions`, plus1/pro1.maracuya.ru). Клиент —
узкий интерфейс `LlmClient` (fake в юнит-тестах). Пустой конфиг → ai/* отдают 503.

- `GET /ai/step-templates` — белый список шаблонов (для UI-конструктора; без LLM).
- `POST /ai/draft {description}` — русский текст → строгий JSON steps[] (temperature 0),
  валидация общим zod, 1 ретрай с указанием ошибки, иначе 422. Таймаут 60с.
- `POST /ai/diagnose {runSeq, testId}` — контекст (ошибка теста + мета) → диагноз
  по-русски (3–5 предложений). Кэш в `ai_diagnoses` по (runSeq, testId).

### Медиа в результатах

`parseResults` вытаскивает из JSON-репортера Playwright attachments (video /
screenshot / trace) по каждому тесту в `RunTestResult.attachments[{kind, path}]`.
Каждая стадия пишет output в `<artifacts>/run-N/test-results-<i>` (флаг
`--output`), пути релятивизируются к artifactsDir и раздаются статикой
`/artifacts/<path>?token=`. Медиа при провале — из штатного профиля
(`video: retain-on-failure`, `screenshot: only-on-failure`, `trace:
on-first-retry` при `--retries=1`).

## Безопасность

- `X-Internal-Secret` (constant-time) на внутренних ручках control-plane.
- Секреты vault — AES-256-GCM (`VAULT_KEY` из env), в бот/панель — только маски.
- Prod-профиль: read-only smoke, списания кредитов только явным флагом запуска.
- Whitelist Telegram user id для всех команд бота.
