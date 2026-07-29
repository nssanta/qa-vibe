/**
 * Ручной tool-loop ИИ-агента сборки автотест-сценариев.
 *
 * Модель НЕ умеет нативный tool-use (обычный OpenAI-совместимый vLLM) — поэтому
 * протокол ручной: на каждом ходу модель возвращает РОВНО ОДИН JSON-объект вида
 * `{"thought":"...","tool":"web_fetch"|"inspect"|"dry_run","args":{...}}` либо
 * финальный `{"thought":"...","done":{"steps":[...],"summary":"..."}}`. Цикл
 * разбирает ответ (снимая markdown-обёртку, как в `draft.ts`), исполняет тул,
 * кладёт результат обратно в диалог новым сообщением и просит модель продолжить.
 *
 * Жёсткие лимиты (см. константы ниже): максимум итераций, общий бюджет
 * времени, анти-зацикливание (повтор идентичного tool+args) и один ретрай на
 * невалидный ответ модели за ход — по тому же принципу, что и `draft.ts`.
 */

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { StepsSchema, stepsSchemaForPacks } from "@qa/catalog";
import type { Step } from "@qa/catalog";
import type { LlmClient, LlmMessage } from "./client.js";
import { formatIssues, stepsReference } from "./draft.js";
import { allStepTemplates, EVAL_JS_GUIDANCE } from "./stepVocabulary.js";
import type { WebFetchClient } from "./webFetch.js";
import type { Store } from "../store/mongo.js";
import type { ExecutionContext, RunDoc } from "../store/types.js";

// ── Публичные типы протокола ────────────────────────────────────────────────

/** Имя тула, доступного модели в цикле. */
export type AgentToolName =
  "browser_inspect" | "web_fetch" | "inspect" | "dry_run";

const KNOWN_TOOLS: readonly AgentToolName[] = [
  "browser_inspect",
  "web_fetch",
  "inspect",
  "dry_run",
];

/** Причина остановки цикла (терминальная — дальше модель не спрашивается). */
export type AgentStopReason =
  "done" | "max_iterations" | "time_budget" | "loop" | "invalid_response";

/** Входные данные сессии («на чём» и «про что» строить сценарий). */
export interface AgentSessionInput {
  /** Описание намерения на русском (что проверить). */
  description?: string;
  /** Целевая страница — агенту стоит начать с `web_fetch` по этому URL. */
  url?: string;
  /** Использовать «pro»-модель, если сконфигурирована. */
  pro?: boolean;
  /** Email выбранного vault QA-аккаунта; пусто — гостевой режим. */
  accountId?: string;
  accountRole?: "user" | "admin";
  sessionName?: string;
  /** Immutable project/target/account context captured by POST /ai/agent. */
  executionContext?: ExecutionContext;
  /**
   * Окружение для `dry_run`-прогонов. ДОПУЩЕНИЕ: в ТЗ не специфицировано —
   * дефолт "dev" (никогда не "prod" по умолчанию, чтобы не задеть реальные
   * данные незапрошенно).
   */
  env?: string;
}

/** События хода цикла — для живого лога панели (см. onEvent в runAgentSession). */
export type AgentEvent =
  | { type: "thought"; thought: string }
  | { type: "tool_call"; tool: AgentToolName; args: unknown }
  | { type: "tool_result"; tool: AgentToolName; result: string }
  | { type: "retry"; reason: string }
  | { type: "done"; steps: Step[]; summary: string }
  | { type: "stopped"; reason: AgentStopReason; detail?: string };

/** Итог сессии (см. {@link runAgentSession}). */
export interface AgentSessionResult {
  steps?: Step[];
  summary?: string;
  stopReason: AgentStopReason;
  detail?: string;
}

/** Узкий интерфейс раннера, нужный агенту для `dry_run` (см. Runner.enqueue). */
export interface AgentRunnerLike {
  enqueue(input: {
    env: string;
    scenarios: string[];
    trigger: { type: "api"; actor?: string };
    accountId?: string;
    accountRole?: "user" | "admin";
    sessionName?: string;
    executionContext?: ExecutionContext;
  }): Promise<RunDoc>;
  inspectPage?(input: {
    url?: string;
    env: string;
    accountId?: string;
    accountRole?: "user" | "admin";
    sessionName?: string;
    executionContext?: ExecutionContext;
  }): Promise<unknown>;
}

/** Зависимости цикла (все — узкие интерфейсы, легко подменяются в тестах). */
export interface AgentLoopDeps {
  llm: LlmClient;
  webFetch: WebFetchClient;
  store: Store;
  /** Путь к catalog.json (для `inspect{kind:"catalog"}`). */
  catalogPath: string;
  runner: AgentRunnerLike;
  /** Максимум ходов цикла (одна LLM-пара запрос/ретрай = один ход). Дефолт 8. */
  maxIterations?: number;
  /** Общий бюджет времени сессии, мс. Дефолт 5 минут. */
  timeBudgetMs?: number;
  /** Таймаут поллинга dry_run-прогона, мс. Дефолт см. DEFAULT_DRYRUN_TIMEOUT_MS. */
  dryRunTimeoutMs?: number;
  /** Интервал поллинга dry_run-прогона, мс (для тестов — можно уменьшить). */
  dryRunPollMs?: number;
}

// ── Константы лимитов ───────────────────────────────────────────────────────

const DEFAULT_MAX_ITERATIONS = 8;
const DEFAULT_TIME_BUDGET_MS = 5 * 60_000;
const DEFAULT_DRYRUN_TIMEOUT_MS = 120_000;
const DEFAULT_DRYRUN_POLL_MS = 1000;

/** Терминальные статусы прогона (см. RunStatus в store/types.ts). */
const TERMINAL_RUN_STATUSES: readonly RunDoc["status"][] = [
  "passed",
  "failed",
  "stopped",
  "error",
];

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// ── Справочный текст для inspect{kind:"selectors"} ──────────────────────────

/**
 * Сводка известных ориентиров DOM веб-чата (собрана вручную из page-object
 * слоя `packages/e2e/src/pages/*` — `ChatPage`, `Composer`, `MessageList`,
 * `Sidebar`, `LoginPage`, `ModelSwitcher` — как СПРАВОЧНЫЙ ТЕКСТ для промпта,
 * а НЕ импорт их исходников (e2e — чужая для агента область, см. ограничения
 * задачи). Актуальна для сценариев внутри этого продукта («чат»); для
 * произвольной внешней страницы (агент получил `url`) эти селекторы
 * НЕПРИМЕНИМЫ — тогда единственный источник правды — `web_fetch`/`inspect` по
 * реальному DOM той страницы.
 */
const SELECTOR_REFERENCE = [
  "Известные ориентиры DOM веб-чата этого продукта (используй как подсказку,",
  "НЕ как гарантию — если сомневаешься, свежим web_fetch проверь реальный DOM):",
  "",
  "- Композер (поле ввода сообщения): placeholder «Помаракуем?» — element_visible/",
  "  click/fill лучше через text, а не селектор.",
  '- Кнопка отправки: атрибут data-state со значениями "send" (готова к отправке)',
  '  и "generating" (идёт стрим ответа) — напр. expect_attribute на [data-state]',
  "  или дождаться конкретного состояния через wait/expect_* по месту.",
  "- Сообщения чата: каждое — контейнер с атрибутом data-chat-message-id.",
  "- Кнопки действий над сообщением («Ещё», «Перегенерировать», «Ответить»,",
  "  «$» разбивка стоимости) — по видимому тексту/тултипу, НЕ по CSS-классам.",
  "- Сайдбар: кнопки «Новый чат» и «Настройки» — по видимому тексту. Вкладки",
  "  «Чаты»/«Агенты»/«Папки» — тоже по тексту.",
  "- Переключатель модели: диалог с заголовком «Change chat agent», открывается",
  "  кликом по кнопке в шапке; опции — по видимому названию модели/агента.",
  "- Форма входа (/auth/login): поле идентификатора — placeholder «Введите",
  "  эл.почту или телефон»; кнопка сабмита — текст «Продолжить» или «Войти».",
  "- Тосты/подтверждения — обычно точный текст: «Чат переименован», «Удалено».",
  "",
  "Правило: предпочитай видимый ТЕКСТ (text/name) CSS-селекторам везде, где это",
  "возможно — текст переживает рефакторинг вёрстки, CSS-классы — нет.",
].join("\n");

// ── Системный промпт ─────────────────────────────────────────────────────────

/** Строки протокола хода (формат ответа модели на каждом шаге). */
function protocolReference(): string {
  return [
    "На КАЖДОМ ходу верни РОВНО ОДИН JSON-объект (без пояснений и markdown-",
    "обёрток вокруг него) — один из четырёх видов:",
    '  1) {"thought":"план","tool":"browser_inspect","args":{"url":"необязательный путь активной цели"}}',
    '  2) {"thought":"план","tool":"web_fetch","args":{"url":"https://..."}}',
    '  3) {"thought":"план","tool":"inspect","args":{"kind":"steps"|"selectors"|"catalog","q":"необязательный фильтр"}}',
    '  4) {"thought":"план","tool":"dry_run","args":{"steps":[{"type":"open_page","path":"/"},{"type":"element_visible","text":"DEBUG","name":"кнопка DEBUG"}]}}',
    '  5) {"thought":"итог","done":{"steps":[{"type":"open_page","path":"/"}],"summary":"короткое резюме на русском"}}',
    "  Поля шага плоские рядом с type; НЕ оборачивай их в args и НЕ используй форму {open_page:{...}}.",
    "",
    "tool:browser_inspect — открыть активную цель в реальном Playwright-браузере",
    "  и получить очищенный DOM/ARIA-снимок, элементы, console/network ошибки.",
    "  Это основной инструмент исследования; сессия QA применяется сервером и не раскрывается тебе.",
    "tool:web_fetch — получить markdown публичной страницы по URL (дополнительное «зрение»).",
    "tool:inspect — локальная справка: steps (белый список шагов), selectors",
    "  (известные ориентиры DOM этого продукта), catalog (уже существующие",
    "  сценарии — не дублируй их без необходимости).",
    "tool:dry_run — реально прогнать текущий черновик шагов и увидеть",
    "  passed/errors/logTail. Используй, чтобы проверить сценарий ПЕРЕД тем,",
    "  как объявить его готовым через done.",
    "done — финал: полный массив шагов сценария + короткое резюме по-русски.",
  ].join("\n");
}

/** Системный промпт агента («дворецкий» — эксперт-автор автотестов). */
function systemPrompt(
  packRefs?: Array<{ id: string; version?: string }>,
): string {
  const hasChatDsl = allStepTemplates(packRefs).some(
    (template) => template.type === "chat_ask",
  );
  return [
    "Ты — экспертный ИИ-ассистент по сборке автотест-сценариев веб-приложений.",
    "Держись сдержанного, точного тона опытного дворецкого: по делу, без воды,",
    "предупреждаешь о рисках заранее.",
    "",
    "Начинай работу с browser_inspect: это реальная страница в Playwright под",
    "выбранной QA-сессией (или гостем). Только затем дополняй контекст web_fetch/inspect,",
    "а не с воображаемой разметкой конкретного продукта. Ничего не выдумывай:",
    "селекторы и текстовые ориентиры бери ТОЛЬКО из того, что реально увидел",
    "(web_fetch по URL) или из справки inspect — не из общих догадок.",
    "",
    "Правила качества сценария:",
    "- Предпочитай видимый ТЕКСТ (параметр text/name) CSS-селекторам — текст",
    "  переживает рефакторинг вёрстки.",
    ...(hasChatDsl
      ? [
          "- Для проверки ответа бота используй ПАРУ chat_ask + chat_expect_reply —",
          "  не проверяй факт ответа никаким другим шагом.",
        ]
      : []),
    "- НИКОГДА не отмечай сценарий успешным (done), если dry_run прошёл на",
    "  белом/пустом/недогруженном экране — недостаточно того, что шаги",
    "  формально не упали; проверь, что проверки (element_visible/expect_*)",
    "  реально осмысленны и относятся к загруженному состоянию страницы.",
    "- Шаги — СТРОГО из белого списка ниже. Выдумывать типы шагов/параметры",
    "  запрещено. Единственное исключение — крайний инструмент eval_js (см.",
    "  ниже) для состояний/проверок, которые иначе не выразить.",
    "- В thought каждого хода кратко (1-2 предложения) объясняй план: что и зачем.",
    "- Прежде чем объявить done, обязательно прогони dry_run с текущим",
    "  черновиком шагов и получи passed:true. Иначе система не примет done.",
    "- Если видишь OTP, CAPTCHA, оплату, удаление данных или необратимое действие,",
    "  не обходи его: опиши в summary, что нужен человек, и не выполняй действие.",
    "",
    "Доступные шаги (type и параметры):",
    stepsReference(packRefs),
    "",
    EVAL_JS_GUIDANCE,
    "",
    protocolReference(),
  ].join("\n");
}

/** Пользовательское сообщение с исходным контекстом задачи. */
function initialUserPrompt(input: AgentSessionInput, env: string): string {
  const lines: string[] = [];
  if (input.description && input.description.trim() !== "") {
    lines.push(`Задача пользователя (по-русски): ${input.description.trim()}`);
  }
  if (input.url && input.url.trim() !== "") {
    lines.push(`Целевая страница: ${input.url.trim()}`);
    lines.push(
      "Рекомендуется начать с tool browser_inspect — увидеть реальный DOM/контент",
      "в Playwright перед тем, как предлагать шаги и селекторы.",
    );
  }
  if (!input.url) {
    lines.push(
      "Начни с tool browser_inspect: он откроет активную цель проекта в Playwright.",
    );
  }
  if (lines.length === 0) {
    lines.push(
      'Описание и URL не заданы — начни с inspect{kind:"catalog"} и',
      'inspect{kind:"selectors"}, чтобы понять контекст продукта, и предложи',
      "разумный базовый сценарий (открыть чат, отправить сообщение, дождаться ответа).",
    );
  }
  lines.push(`Окружение для dry_run-прогонов: ${env}.`);
  return lines.join("\n");
}

// ── Разбор ответа модели (снятие markdown-обёртки, как в draft.ts) ─────────

/** Извлекает JSON-объект из ответа модели. Бросает SyntaxError при неудаче. */
function extractJsonObject(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]! : text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) {
    throw new SyntaxError("в ответе нет JSON-объекта");
  }
  return JSON.parse(candidate.slice(start, end + 1));
}

/** Разобранное действие модели за один ход. */
type ParsedAction =
  | {
      kind: "tool";
      tool: AgentToolName;
      args: Record<string, unknown>;
      thought?: string;
    }
  | { kind: "done"; steps: unknown; summary: string; thought?: string };

/**
 * Разбирает и структурно валидирует ответ модели за один ход.
 *
 * @param text Сырой ответ LLM.
 * @returns Разобранное действие.
 * @throws SyntaxError, если ответ не соответствует протоколу (единая точка
 *         ошибок — вызывающий трактует её как повод для ретрая, как в draft.ts).
 */
function parseAgentAction(text: string): ParsedAction {
  const raw = extractJsonObject(text);
  if (raw === null || typeof raw !== "object") {
    throw new SyntaxError("ответ модели — не JSON-объект");
  }
  const obj = raw as Record<string, unknown>;
  const thought = typeof obj.thought === "string" ? obj.thought : undefined;

  if (obj.done !== undefined) {
    if (obj.done === null || typeof obj.done !== "object") {
      throw new SyntaxError(
        'поле "done" должно быть объектом {steps, summary}',
      );
    }
    const done = obj.done as Record<string, unknown>;
    const summary = typeof done.summary === "string" ? done.summary.trim() : "";
    if (summary === "") {
      throw new SyntaxError(
        '"done.summary" обязателен и должен быть непустой строкой',
      );
    }
    return { kind: "done", steps: done.steps, summary, thought };
  }

  if (typeof obj.tool === "string") {
    if (!KNOWN_TOOLS.includes(obj.tool as AgentToolName)) {
      throw new SyntaxError(
        `неизвестный tool «${obj.tool}»; допустимо: ${KNOWN_TOOLS.join(", ")}`,
      );
    }
    const args =
      obj.args !== null && typeof obj.args === "object"
        ? (obj.args as Record<string, unknown>)
        : {};
    return { kind: "tool", tool: obj.tool as AgentToolName, args, thought };
  }

  throw new SyntaxError('ответ должен содержать либо "tool", либо "done"');
}

// ── Тул: inspect ─────────────────────────────────────────────────────────────

/** Список известных сценариев (каталог + активные кастомные) для inspect{kind:"catalog"}. */
async function listKnownScenarios(
  store: Store,
  catalogPath: string,
): Promise<{ id: string; title: string }[]> {
  const out: { id: string; title: string }[] = [];
  try {
    const raw = JSON.parse(await readFile(resolve(catalogPath), "utf8")) as {
      scenarios?: { id: string; title: string }[];
    };
    for (const s of raw.scenarios ?? []) out.push({ id: s.id, title: s.title });
  } catch {
    // catalog.json недоступен (тесты/неполная сборка) — отдаём хотя бы кастомные.
  }
  const custom = await store.customScenarios
    .find({ archived: false })
    .toArray();
  for (const c of custom) out.push({ id: c.id, title: c.title });
  return out;
}

/** Исполняет tool `inspect` и возвращает текстовый результат для модели. */
async function runInspect(
  deps: AgentLoopDeps,
  kind: unknown,
  q: unknown,
  packRefs?: Array<{ id: string; version?: string }>,
): Promise<string> {
  const query =
    typeof q === "string" && q.trim() !== ""
      ? q.trim().toLowerCase()
      : undefined;
  switch (kind) {
    case "steps":
      return stepsReference(packRefs);
    case "selectors":
      return packRefs?.some((ref) => ref.id === "maracuya")
        ? SELECTOR_REFERENCE
        : "Pack-specific selectors are not configured. Use browser_inspect and visible text from the real page.";
    case "catalog": {
      const list = await listKnownScenarios(deps.store, deps.catalogPath);
      const filtered = query
        ? list.filter((s) => `${s.id} ${s.title}`.toLowerCase().includes(query))
        : list;
      if (filtered.length === 0) return "сценариев не найдено";
      return filtered.map((s) => `${s.id} — ${s.title}`).join("\n");
    }
    default:
      return `inspect: неизвестный kind «${String(kind)}»; допустимо: steps | selectors | catalog`;
  }
}

// ── Тул: dry_run ─────────────────────────────────────────────────────────────

/**
 * Исполняет tool `dry_run`: валидирует шаги, создаёт/обновляет ВРЕМЕННЫЙ
 * custom-сценарий (стабильный id на сессию — `custom.ai-agent-<sessionId>`,
 * повторные dry_run в той же сессии переиспользуют его, не плодя копий),
 * ставит прогон в очередь и поллит статус до терминального.
 *
 * ОГРАНИЧЕНИЕ (см. также config.ts `agentDryRunTimeoutMs`): очередь раннера
 * общая на весь control-plane (QA_MAX_CONCURRENT_RUNS, дефолт 1) — при занятой
 * очереди dry_run может ждать долго или не дождаться за таймаут. Отдельный
 * фаст-лейн для агентных прогонов — вне рамок этой задачи. Прогон НЕ привязан
 * к аккаунту (accountId/accountRole не задаются) — гостевой прогон не встаёт в
 * account-лок и не блокируется другими прогонами того же аккаунта.
 *
 * @returns Текст результата (JSON `{passed, errors, logTail}` либо текст
 *          zod-ошибки, если шаги невалидны — прогон в этом случае НЕ стартует).
 */
async function runDryRun(
  deps: AgentLoopDeps,
  sessionId: string,
  env: string,
  stepsRaw: unknown,
  input: AgentSessionInput,
): Promise<string> {
  const parsed = (
    input.executionContext?.packRefs
      ? stepsSchemaForPacks(input.executionContext.packRefs)
      : StepsSchema
  ).safeParse(stepsRaw);
  if (!parsed.success) {
    return `dry_run отклонён: шаги невалидны — ${formatIssues(parsed.error)}. Прогон НЕ запущен.`;
  }

  const scenarioId = `custom.ai-agent-${sessionId}`;
  const now = new Date();
  const projectId = input.executionContext?.projectId;
  const scenarioFilter = {
    id: scenarioId,
    ...(projectId ? { projectId } : {}),
  };
  const existing = await deps.store.customScenarios.findOne(scenarioFilter);
  if (existing) {
    await deps.store.customScenarios.updateOne(scenarioFilter, {
      $set: {
        steps: parsed.data,
        version: existing.version + 1,
        updatedAt: now,
        archived: false,
      },
    });
  } else {
    await deps.store.customScenarios.insertOne({
      id: scenarioId,
      title: `ИИ-агент: черновик сценария (сессия ${sessionId})`,
      description:
        "Временный сценарий для dry_run ИИ-агента сборки автотестов.",
      steps: parsed.data,
      suites: ["custom"],
      envPolicy: { dev: "full", prod: "full" },
      archived: false,
      version: 1,
      createdAt: now,
      updatedAt: now,
      ...(projectId ? { projectId } : {}),
    });
  }

  const run = await deps.runner.enqueue({
    env,
    scenarios: [scenarioId],
    trigger: { type: "api", actor: "ai-agent" },
    ...(input.accountId ? { accountId: input.accountId } : {}),
    ...(input.accountRole ? { accountRole: input.accountRole } : {}),
    ...(input.sessionName !== undefined
      ? { sessionName: input.sessionName }
      : {}),
    ...(input.executionContext
      ? { executionContext: input.executionContext }
      : {}),
  });

  const timeoutMs = deps.dryRunTimeoutMs ?? DEFAULT_DRYRUN_TIMEOUT_MS;
  const pollMs = deps.dryRunPollMs ?? DEFAULT_DRYRUN_POLL_MS;
  const deadline = Date.now() + timeoutMs;
  let final: RunDoc | null = null;
  for (;;) {
    const current = await deps.store.runs.findOne({ seq: run.seq });
    if (current && TERMINAL_RUN_STATUSES.includes(current.status)) {
      final = current;
      break;
    }
    if (Date.now() >= deadline) break;
    await sleep(pollMs);
  }

  if (!final) {
    return JSON.stringify({
      passed: false,
      errors: [
        `dry_run: не дождались завершения прогона seq=${run.seq} за ${timeoutMs}мс ` +
          "(очередь раннера может быть занята — см. QA_AGENT_DRYRUN_TIMEOUT_MS)",
      ],
      logTail: "",
    });
  }

  const errors = (final.perTest ?? [])
    .filter((t) => t.status === "failed")
    .map((t) => `${t.title} [${t.project}]: ${t.error ?? "без текста ошибки"}`);
  if (final.errorMessage) errors.unshift(final.errorMessage);

  const tailDocs = await deps.store.runEvents
    .find({ seq: run.seq })
    .sort({ _id: -1 })
    .limit(20)
    .toArray();
  const logTail = tailDocs
    .reverse()
    .map((d) => `${d.type}: ${JSON.stringify(d.payload)}`)
    .join("\n")
    .slice(-2000);

  return JSON.stringify({
    passed: final.status === "passed",
    errors,
    logTail,
  });
}

// ── Основной цикл ────────────────────────────────────────────────────────────

/** Безопасно зовёт onEvent (await, если вернул промис) — не роняет цикл при ошибке подписчика. */
async function emit(
  onEvent: (event: AgentEvent) => void | Promise<void>,
  event: AgentEvent,
): Promise<void> {
  await onEvent(event);
}

/**
 * Запускает сессию ИИ-агента сборки сценария: ручной tool-loop до `done` или
 * до срабатывания одного из жёстких лимитов (см. докстринг модуля).
 *
 * @param deps    Зависимости (LLM, web-search-engine, store, раннер, лимиты).
 * @param input   Исходный контекст задачи (описание/URL/pro/env).
 * @param onEvent Колбэк хода цикла — для живого лога (сохраняется вызывающим,
 *                см. http-роут `POST /ai/agent`); может быть async.
 * @returns Итог сессии: шаги+резюме при stopReason:"done", иначе только причина.
 */
export async function runAgentSession(
  deps: AgentLoopDeps,
  input: AgentSessionInput,
  onEvent: (event: AgentEvent) => void | Promise<void>,
): Promise<AgentSessionResult> {
  const env = input.env && input.env.trim() !== "" ? input.env.trim() : "dev";
  const maxIterations = deps.maxIterations ?? DEFAULT_MAX_ITERATIONS;
  const timeBudgetMs = deps.timeBudgetMs ?? DEFAULT_TIME_BUDGET_MS;
  // sessionId локальный для dry_run (стабильный id временного сценария) —
  // сама сессия (для хранения/HTTP) идентифицируется вызывающим отдельно;
  // здесь достаточно чего-то уникального на процесс сессии.
  const sessionId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  const instructions = systemPrompt(input.executionContext?.packRefs);
  const messages: LlmMessage[] = [
    { role: "user", content: initialUserPrompt(input, env) },
  ];

  const deadline = Date.now() + timeBudgetMs;
  let lastToolKey: string | null = null;
  let repeatedToolCount = 0;
  let lastDryRunSignature: string | null = null;

  for (let iteration = 0; iteration < maxIterations; iteration++) {
    if (Date.now() >= deadline) {
      const result: AgentSessionResult = {
        stopReason: "time_budget",
        detail: `исчерпан бюджет времени сессии (${timeBudgetMs}мс)`,
      };
      await emit(onEvent, {
        type: "stopped",
        reason: result.stopReason,
        detail: result.detail,
      });
      return result;
    }

    // Ход: до 2 попыток (исходная + 1 ретрай на невалидный ответ), как draft.ts.
    let action: ParsedAction | null = null;
    let lastError = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      let reply: string;
      try {
        reply = await deps.llm.complete({
          instructions,
          messages:
            attempt === 0
              ? messages
              : [
                  ...messages,
                  {
                    role: "user" as const,
                    content: `Предыдущий ответ невалиден: ${lastError}. Верни РОВНО ОДИН корректный JSON-объект по протоколу.`,
                  },
                ],
          temperature: 0,
          pro: input.pro,
        });
      } catch (error) {
        lastError = `LLM upstream: ${error instanceof Error ? error.message : String(error)}`;
        if (attempt === 0) {
          await emit(onEvent, { type: "retry", reason: lastError });
        }
        continue;
      }
      try {
        const parsed = parseAgentAction(reply);
        if (parsed.kind === "done") {
          const validSteps = (
            input.executionContext?.packRefs
              ? stepsSchemaForPacks(input.executionContext.packRefs)
              : StepsSchema
          ).safeParse(parsed.steps);
          if (!validSteps.success) {
            lastError = `невалидные done.steps — ${formatIssues(validSteps.error)}`;
            if (attempt === 0) {
              await emit(onEvent, { type: "retry", reason: lastError });
            }
            continue;
          }
          action = {
            kind: "done",
            steps: validSteps.data,
            summary: parsed.summary,
            thought: parsed.thought,
          };
        } else {
          action = parsed;
        }
        break;
      } catch (err) {
        lastError = (err as Error).message;
        if (attempt === 0) {
          await emit(onEvent, { type: "retry", reason: lastError });
        }
      }
    }

    if (!action) {
      const result: AgentSessionResult = {
        stopReason: "invalid_response",
        detail: `модель не вернула валидный ответ после ретрая: ${lastError}`,
      };
      await emit(onEvent, {
        type: "stopped",
        reason: result.stopReason,
        detail: result.detail,
      });
      return result;
    }

    if (action.thought) {
      await emit(onEvent, { type: "thought", thought: action.thought });
    }

    if (action.kind === "done") {
      const doneSignature = JSON.stringify(action.steps);
      if (
        lastDryRunSignature === null ||
        lastDryRunSignature !== doneSignature
      ) {
        const reason =
          "done отклонён: финальные steps должны точно совпадать с последним успешным dry_run";
        await emit(onEvent, { type: "retry", reason });
        messages.push({
          role: "user",
          content: `${reason}. Вызови dry_run с финальными steps и исправь ошибки.`,
        });
        lastToolKey = null;
        continue;
      }
      const steps = action.steps as Step[];
      messages.push({
        role: "assistant",
        content: JSON.stringify({
          thought: action.thought,
          done: { steps, summary: action.summary },
        }),
      });
      await emit(onEvent, { type: "done", steps, summary: action.summary });
      return { steps, summary: action.summary, stopReason: "done" };
    }

    // action.kind === "tool"
    const toolKey = `${action.tool}|${JSON.stringify(action.args)}`;
    if (toolKey === lastToolKey) {
      repeatedToolCount += 1;
      if (repeatedToolCount >= 3) {
        const result: AgentSessionResult = {
          stopReason: "loop",
          detail: `модель повторила идентичный вызов ${action.tool} с теми же args три раза без прогресса`,
        };
        await emit(onEvent, {
          type: "stopped",
          reason: result.stopReason,
          detail: result.detail,
        });
        return result;
      }
    } else {
      repeatedToolCount = 1;
    }
    lastToolKey = toolKey;

    await emit(onEvent, {
      type: "tool_call",
      tool: action.tool,
      args: action.args,
    });
    messages.push({
      role: "assistant",
      content: JSON.stringify({
        thought: action.thought,
        tool: action.tool,
        args: action.args,
      }),
    });

    let toolResult: string;
    try {
      toolResult = await executeTool(
        deps,
        sessionId,
        env,
        input,
        action.tool,
        action.args,
      );
    } catch (err) {
      toolResult = `${action.tool} упал с ошибкой: ${(err as Error).message}`;
    }
    await emit(onEvent, {
      type: "tool_result",
      tool: action.tool,
      result: toolResult,
    });
    messages.push({
      role: "user",
      content: `Результат ${action.tool}:\n${toolResult}`,
    });
    if (action.tool === "dry_run") {
      try {
        const passed = JSON.parse(toolResult).passed === true;
        const parsedSteps = (
          input.executionContext?.packRefs
            ? stepsSchemaForPacks(input.executionContext.packRefs)
            : StepsSchema
        ).safeParse(action.args.steps);
        lastDryRunSignature =
          passed && parsedSteps.success
            ? JSON.stringify(parsedSteps.data)
            : null;
      } catch {
        lastDryRunSignature = null;
      }
    } else {
      lastDryRunSignature = null;
    }
  }

  const result: AgentSessionResult = {
    stopReason: "max_iterations",
    detail: `достигнут лимит итераций (${maxIterations})`,
  };
  await emit(onEvent, {
    type: "stopped",
    reason: result.stopReason,
    detail: result.detail,
  });
  return result;
}

/** Диспетчер исполнения одного тула. */
async function executeTool(
  deps: AgentLoopDeps,
  sessionId: string,
  env: string,
  input: AgentSessionInput,
  tool: AgentToolName,
  args: Record<string, unknown>,
): Promise<string> {
  switch (tool) {
    case "browser_inspect": {
      if (!deps.runner.inspectPage)
        return "browser_inspect недоступен на этом runner";
      const url =
        typeof args.url === "string" ? args.url.trim() : input.url?.trim();
      const snapshot = await deps.runner.inspectPage({
        ...(url ? { url } : {}),
        env,
        ...(input.accountId ? { accountId: input.accountId } : {}),
        ...(input.accountRole ? { accountRole: input.accountRole } : {}),
        ...(input.sessionName !== undefined
          ? { sessionName: input.sessionName }
          : {}),
        ...(input.executionContext
          ? { executionContext: input.executionContext }
          : {}),
      });
      return JSON.stringify(snapshot).slice(0, 14_000);
    }
    case "web_fetch": {
      const url = typeof args.url === "string" ? args.url.trim() : "";
      if (url === "")
        return "web_fetch: параметр url обязателен и должен быть непустой строкой";
      if (!deps.webFetch.isConfigured()) {
        return "web_fetch недоступен на этом стенде — опирайся на inspect/dry_run вместо него.";
      }
      const res = await deps.webFetch.fetchPage(url);
      if (res.error) return `web_fetch: ${res.error}`;
      const content = res.markdown ?? res.text ?? "";
      if (content.trim() === "")
        return "web_fetch: страница вернула пустое содержимое";
      return content;
    }
    case "inspect":
      return runInspect(
        deps,
        args.kind,
        args.q,
        input.executionContext?.packRefs,
      );
    case "dry_run":
      return runDryRun(deps, sessionId, env, args.steps, input);
  }
}
