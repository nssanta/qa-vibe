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

import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { StepsSchema, stepsSchemaForPacks } from "@qa/catalog";
import type { Step } from "@qa/catalog";
import type { LlmClient, LlmMessage } from "./client.js";
import { formatIssues, stepsReference } from "./draft.js";
import { allStepTemplates, EVAL_JS_GUIDANCE } from "./stepVocabulary.js";
import type { WebFetchClient } from "./webFetch.js";
import type { Store } from "../store/mongo.js";
import type { ExecutionContext, RunDoc, TestAssetDoc } from "../store/types.js";
import type { TestAssetGenerator } from "../testAssets/generator.js";
import type { AgentSessionRuntime } from "./agentRuntime.js";
import type {
  AgentApprovalRequest,
  AgentBrowserAsset,
  AgentBrowserActionName,
  AgentBrowserEvidence,
  AgentBrowserSession,
} from "./agentBrowserSession.js";

// ── Публичные типы протокола ────────────────────────────────────────────────

/** Имя тула, доступного модели в цикле. */
export type AgentToolName =
  | "browser_inspect"
  | AgentBrowserActionName
  | "web_fetch"
  | "inspect"
  | "generate_fixture"
  | "dry_run";

const KNOWN_TOOLS: readonly AgentToolName[] = [
  "browser_inspect",
  "navigate",
  "snapshot",
  "screenshot",
  "click",
  "fill",
  "select",
  "check",
  "press",
  "upload",
  "wait",
  "web_fetch",
  "inspect",
  "generate_fixture",
  "dry_run",
];

/** Причина остановки цикла (терминальная — дальше модель не спрашивается). */
export type AgentStopReason =
  | "done"
  | "max_iterations"
  | "time_budget"
  | "loop"
  | "invalid_response"
  | "needs_input"
  | "approval_rejected"
  | "cancelled";

/** Входные данные сессии («на чём» и «про что» строить сценарий). */
export interface AgentSessionInput {
  /** HTTP session id; also scopes the persistent browser and dry-run draft. */
  sessionId?: string;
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
  /** Only these project assets may be used by browser `upload` or DSL `upload_asset`. */
  assetIds?: string[];
  /** Safe metadata for the LLM; never contains paths or bytes. */
  assets?: Array<{ id: string; fileName: string; mimeType: string }>;
  /** `ask` pauses before sandbox generation; default auto creates safely. */
  fixtureMode?: "auto" | "ask";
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
  | { type: "evidence"; evidence: AgentBrowserEvidence }
  | {
      type: "approval_required";
      request: AgentApprovalRequest;
    }
  | {
      type: "fixture_requested";
      requestId?: string;
      fixture: AgentFixtureIntent;
    }
  | {
      type: "fixture_generated";
      asset: AgentGeneratedFixture;
    }
  | {
      type: "needs_input";
      requestId: string;
      question: string;
    }
  | {
      type: "resumed";
      requestId: string;
      response: "approved" | "rejected" | "message";
    }
  | { type: "replay_started"; steps: Step[] }
  | {
      type: "replay_result";
      passed: boolean;
      runSeq?: number;
      errors: string[];
    }
  | { type: "retry"; reason: string }
  | {
      type: "session_lifecycle";
      action: "paused" | "resumed" | "takeover" | "stopped";
      mode: "running" | "paused" | "manual" | "stopped";
    }
  | { type: "done"; steps: Step[]; summary: string }
  | { type: "stopped"; reason: AgentStopReason; detail?: string };

/** Safe request metadata rendered to a QA; implementation code never leaves the loop. */
export interface AgentFixtureIntent {
  fileName: string;
  mimeType: string;
  purpose: string;
  lifecycle: "temporary";
  inputAssetIds: string[];
}

/** Safe persisted/display metadata for a fixture the sandbox has produced. */
export interface AgentGeneratedFixture {
  id: string;
  fileName: string;
  mimeType: string;
  bytes: number;
  source: "generated";
  lifecycle: "library" | "temporary";
  expiresAt?: string;
}

/** Итог сессии (см. {@link runAgentSession}). */
export interface AgentSessionResult {
  steps?: Step[];
  /** Best valid draft when the session could not reach done. */
  partialSteps?: Step[];
  /** Sanitized browser evidence accumulated before success/failure. */
  evidence?: AgentBrowserEvidence[];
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
  /** One persistent Playwright context, already bound to the selected target. */
  browserSession?: AgentBrowserSession;
  /** Optional broker-backed generated fixture service. */
  fixtureGenerator?: TestAssetGenerator;
  /** Resolves only a just-generated record for the already-scoped browser session. */
  fixtureBrowserAsset?: (asset: TestAssetDoc) => AgentBrowserAsset;
  /**
   * Server-side human gate. The loop awaits this promise and resumes in the
   * same browser context after POST /ai/agent/:id/respond.
   */
  requestHuman?: (
    request:
      | { kind: "approval"; request: AgentApprovalRequest }
      | { kind: "message"; requestId: string; question: string },
  ) => Promise<{
    approved?: boolean;
    message?: string;
    cancelled?: boolean;
  }>;
  /** Process-local Pause/Stop/Takeover control; checked only at safe boundaries. */
  runtime?: AgentSessionRuntime;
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
    "ВАЖНО: tool верхнего уровня может быть ТОЛЬКО одним из:",
    `  ${KNOWN_TOOLS.join(", ")}.`,
    "Типы шагов сценария (open_page, element_visible, expect_* и другие)",
    "НИКОГДА не передавай как tool верхнего уровня. Они допустимы только внутри",
    "args.steps у tool:dry_run либо внутри done.steps.",
    "",
    "На КАЖДОМ ходу верни РОВНО ОДИН JSON-объект (без пояснений и markdown):",
    '  1) {"thought":"план","tool":"snapshot","args":{}}',
    '  2) {"thought":"план","tool":"navigate","args":{"url":"/path"}}',
    '  3) {"thought":"план","tool":"click","args":{"ref":"e3"}}',
    '  4) {"thought":"план","tool":"fill","args":{"ref":"e4","value":"текст"}}',
    '  5) {"thought":"план","tool":"select","args":{"ref":"e5","value":"option"}}',
    '  6) {"thought":"план","tool":"check","args":{"ref":"e6","checked":true}}',
    '  7) {"thought":"план","tool":"press","args":{"ref":"e4","key":"Enter"}}',
    '  8) {"thought":"план","tool":"upload","args":{"ref":"e7","assetId":"asset.выбранный-id"}}',
    '  9) {"thought":"план","tool":"wait","args":{"ms":500}}',
    ' 10) {"thought":"план","tool":"screenshot","args":{"fullPage":false}}',
    ' 11) {"thought":"план","tool":"web_fetch","args":{"url":"https://..."}}',
    ' 12) {"thought":"план","tool":"inspect","args":{"kind":"steps"|"selectors"|"catalog","q":"фильтр"}}',
    ' 13) {"thought":"нужна заготовка","tool":"generate_fixture","args":{"fileName":"avatar.png","mimeType":"image/png","purpose":"тест загрузки аватара","code":"export default async function(ctx){ await ctx.write({name:\"a.txt\",mimeType:\"text/plain\",data:\"ok\"}) }"}}',
    ' 14) {"thought":"план","tool":"dry_run","args":{"steps":[{"type":"open_page","path":"/"},{"type":"element_visible","text":"<точный видимый текст из свежего snapshot>","name":"<что именно подтверждает загрузку>"}]}}',
    ' 15) {"thought":"нужно уточнение","ask":{"question":"короткий конкретный вопрос пользователю"}}',
    ' 16) {"thought":"итог","done":{"steps":[{"type":"open_page","path":"/"}],"summary":"короткое резюме на русском"}}',
    "  Поля шага плоские рядом с type; НЕ оборачивай их в args и НЕ используй форму {open_page:{...}}.",
    "  Текст в угловых скобках выше — схема формата, а НЕ данные теста. Перед dry_run",
    "  подставляй только точный видимый текст/состояние из свежего snapshot; не копируй",
    "  примеры, не выдумывай UI и не используй ориентиры другого сайта.",
    "",
    "Browser tools работают в ОДНОМ persistent Playwright-контексте выбранной цели.",
    "После каждого действия сервер возвращает evidence: URL, текст, элементы с ref,",
    "console/network ошибки и id скриншота. После изменения страницы вызывай snapshot",
    "и используй только свежие ref. browser_inspect — совместимый alias snapshot.",
    "navigate не может выйти за allowlist выбранной цели. Рискованные действия",
    "сервер сам поставит на approval_required — не пытайся обходить подтверждение.",
    "upload принимает ТОЛЬКО assetId из списка выбранных тестовых данных; base64,",
    "пути файлов и чтение локального диска запрещены.",
    "generate_fixture запускает ограниченный JS в одноразовом контейнере без сети. Укажи fileName,",
    "mimeType и короткое purpose для QA; код должен",
    "export default async function(ctx) и завершиться одним ctx.write({name,mimeType,data}).",
    "tool:web_fetch — получить markdown публичной страницы по URL (дополнительное «зрение»).",
    "tool:inspect — локальная справка: steps (белый список шагов), selectors",
    "  (известные ориентиры DOM этого продукта), catalog (уже существующие",
    "  сценарии — не дублируй их без необходимости).",
    "tool:dry_run — реально прогнать текущий черновик шагов и увидеть",
    "  passed/errors/logTail. Используй, чтобы проверить сценарий ПЕРЕД тем,",
    "  как объявить его готовым через done.",
    "ask — честно попросить недостающий выбор/данные; сессия будет paused и",
    "продолжится после ответа человека в том же браузерном контексте.",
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
    "Начинай работу со snapshot: это реальная страница в Playwright под",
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
    "  не обходи его: сервер запросит approval, либо сам вызови ask.",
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
      "Начни с tool snapshot — увидеть реальный DOM/контент",
      "в Playwright перед тем, как предлагать шаги и селекторы.",
    );
  }
  if (!input.url) {
    lines.push(
      "Начни с tool snapshot: он откроет выбранную цель проекта в Playwright.",
    );
  }
  if (lines.length === 0) {
    lines.push(
      'Описание и URL не заданы — начни с inspect{kind:"catalog"} и',
      'inspect{kind:"selectors"}, чтобы понять контекст продукта, и предложи',
      "разумный базовый сценарий (открыть чат, отправить сообщение, дождаться ответа).",
    );
  }
  if (input.assets && input.assets.length > 0) {
    lines.push(
      "Выбранные тестовые данные (можно использовать только их): " +
        input.assets
          .map((asset) => `${asset.id} — ${asset.fileName} (${asset.mimeType})`)
          .join("; "),
    );
    lines.push(
      "Чтобы приложить файл в браузере, вызови tool upload с его assetId, " +
        "а в готовом сценарии используй шаг upload_asset с тем же assetId.",
    );
  } else {
    lines.push(
      "Тестовые файлы не выбраны: нельзя прикладывать существующий файл. " +
        "Если нужен новый fixture, используй generate_fixture — после этого он появится в этой сессии.",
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
  | { kind: "done"; steps: unknown; summary: string; thought?: string }
  | { kind: "ask"; question: string; thought?: string };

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

  if (obj.ask !== undefined) {
    if (obj.ask === null || typeof obj.ask !== "object") {
      throw new SyntaxError('поле "ask" должно быть объектом {question}');
    }
    const question =
      typeof (obj.ask as Record<string, unknown>).question === "string"
        ? String((obj.ask as Record<string, unknown>).question).trim()
        : "";
    if (question === "") {
      throw new SyntaxError('"ask.question" должен быть непустой строкой');
    }
    return { kind: "ask", question, thought };
  }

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

  throw new SyntaxError('ответ должен содержать "tool", "ask" или "done"');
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
 * A browser-authored assertion must be grounded in the current page evidence.
 * This is deliberately narrow: it verifies only text checks which are expected
 * to be visible before the dry-run starts. Reply text and dynamic assertions
 * remain the responsibility of their own DSL steps.
 */
function browserDryRunGroundingIssue(
  browserSession: AgentBrowserSession | undefined,
  steps: readonly Step[],
): string | null {
  if (!browserSession) return null;
  const textChecks = steps
    .filter(
      (step) => step.type === "element_visible" || step.type === "expect_text",
    )
    .map((step) => (step as { text?: unknown }).text)
    .filter(
      (text): text is string => typeof text === "string" && text.trim() !== "",
    );
  if (textChecks.length === 0) return null;

  const latest = browserSession.evidence().at(-1);
  if (!latest) {
    return "dry_run отклонён: сначала вызови snapshot и выбери проверку из реального DOM. Прогон НЕ запущен.";
  }
  const normalize = (value: string): string =>
    value.replace(/\s+/g, " ").trim().toLocaleLowerCase("ru-RU");
  const visible = normalize(
    [
      latest.title,
      latest.text,
      ...latest.elements.flatMap((element) => [
        element.name ?? "",
        element.placeholder ?? "",
      ]),
    ].join(" "),
  );
  const missing = textChecks.find((text) => !visible.includes(normalize(text)));
  if (!missing) return null;
  return (
    `dry_run отклонён: текст «${missing.slice(0, 160)}» не найден в последнем snapshot. ` +
    "Вызови snapshot и используй точный видимый текст текущей страницы. Прогон НЕ запущен."
  );
}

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
  const groundingIssue = browserDryRunGroundingIssue(
    deps.browserSession,
    parsed.data,
  );
  if (groundingIssue) return groundingIssue;
  const allowedAssetIds = new Set(input.assetIds ?? []);
  const unexpectedAssets = parsed.data
    .filter((step) => step.type === "upload_asset")
    .map((step) => step.assetId)
    .filter((assetId) => !allowedAssetIds.has(assetId));
  if (unexpectedAssets.length > 0) {
    return `dry_run отклонён: сценарий пытается использовать невыбранные test-assets: ${[...new Set(unexpectedAssets)].join(", ")}.`;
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
      freshContext: true,
      runSeq: run.seq,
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
    freshContext: true,
    runSeq: run.seq,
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

function clippedText(value: unknown, fallback: string, max = 240): string {
  if (typeof value !== "string") return fallback;
  const normalized = value.replace(/[\u0000-\u001f]/g, " ").trim();
  return normalized === "" ? fallback : normalized.slice(0, max);
}

function safeFixtureIntent(args: Record<string, unknown>): AgentFixtureIntent {
  const inputAssetIds = Array.isArray(args.inputAssetIds)
    ? [
        ...new Set(
          args.inputAssetIds.filter(
            (id): id is string => typeof id === "string",
          ),
        ),
      ].slice(0, 10)
    : [];
  return {
    fileName: clippedText(args.fileName, "Новый тестовый файл", 160),
    mimeType: clippedText(args.mimeType, "application/octet-stream", 180),
    purpose: clippedText(
      args.purpose,
      "Файл, созданный агентом для текущего тестового сценария",
      500,
    ),
    lifecycle: "temporary",
    inputAssetIds,
  };
}

function safeGeneratedFixture(asset: TestAssetDoc): AgentGeneratedFixture {
  return {
    id: asset.id,
    fileName: asset.fileName,
    mimeType: asset.mimeType,
    bytes: asset.bytes,
    source: "generated",
    lifecycle: asset.lifecycle,
    ...(asset.expiresAt ? { expiresAt: asset.expiresAt.toISOString() } : {}),
  };
}

/** Payload shown to QA in an event log; never leak fixture code or input values. */
export function safeAgentToolArgs(
  tool: AgentToolName,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (tool === "generate_fixture") return { ...safeFixtureIntent(args) };
  if (tool === "fill") {
    const { value: _value, ...safe } = args;
    return { ...safe, value: "[redacted]" };
  }
  if (tool === "upload") {
    return typeof args.assetId === "string" ? { assetId: args.assetId } : {};
  }
  if (tool === "dry_run") {
    const steps = Array.isArray(args.steps)
      ? args.steps.slice(0, 100).map((step) => {
          if (step === null || typeof step !== "object")
            return { type: "invalid" };
          const raw = step as Record<string, unknown>;
          return {
            type: typeof raw.type === "string" ? raw.type : "invalid",
            ...(typeof raw.name === "string"
              ? { name: raw.name.slice(0, 120) }
              : {}),
          };
        })
      : [];
    return { steps };
  }
  return { ...args };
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
  const sessionId =
    input.sessionId?.trim() ||
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  const instructions = systemPrompt(input.executionContext?.packRefs);
  const messages: LlmMessage[] = [
    { role: "user", content: initialUserPrompt(input, env) },
  ];

  let deadline = Date.now() + timeBudgetMs;
  let lastToolKey: string | null = null;
  let repeatedToolCount = 0;
  let lastDryRunSignature: string | null = null;
  let bestPartialSteps: Step[] | undefined;
  const evidence: AgentBrowserEvidence[] = [];
  let iteration = 0;

  const withPartial = (result: AgentSessionResult): AgentSessionResult => ({
    ...result,
    ...(bestPartialSteps ? { partialSteps: bestPartialSteps } : {}),
    ...(evidence.length > 0 ? { evidence: [...evidence] } : {}),
  });

  const stop = async (
    reason: AgentStopReason,
    detail: string,
  ): Promise<AgentSessionResult> => {
    await emit(onEvent, { type: "stopped", reason, detail });
    return withPartial({ stopReason: reason, detail });
  };

  const waitForRuntime = async (): Promise<AgentSessionResult | null> => {
    if (!deps.runtime) return null;
    const pausedAt = Date.now();
    const mode = await deps.runtime.waitForRunnable();
    deadline += Date.now() - pausedAt;
    if (mode === "running") return null;
    return stop(
      "cancelled",
      mode === "manual"
        ? "Агент остановлен: QA взял управление браузером"
        : "Агент остановлен пользователем",
    );
  };

  const askHuman = async (question: string): Promise<string | null> => {
    const requestId = randomUUID();
    await emit(onEvent, { type: "needs_input", requestId, question });
    if (!deps.requestHuman) return null;
    const pausedAt = Date.now();
    const response = await deps.requestHuman({
      kind: "message",
      requestId,
      question,
    });
    deadline += Date.now() - pausedAt;
    const message = response.message?.trim() ?? "";
    if (response.cancelled || message === "") return null;
    await emit(onEvent, {
      type: "resumed",
      requestId,
      response: "message",
    });
    return message;
  };

  for (;;) {
    const runtimeBeforeTool = await waitForRuntime();
    if (runtimeBeforeTool) return runtimeBeforeTool;
    if (Date.now() >= deadline) {
      return stop(
        "time_budget",
        `исчерпан бюджет времени сессии (${timeBudgetMs}мс)`,
      );
    }
    if (iteration >= maxIterations) {
      if (!deps.requestHuman) {
        return stop(
          "max_iterations",
          `достигнут лимит итераций (${maxIterations})`,
        );
      }
      const answer = await askHuman(
        "Агент исчерпал автономный цикл, но сохранил браузер и черновик. " +
          "Уточните, что проверить или как продолжить.",
      );
      if (!answer) {
        return stop(
          "needs_input",
          "сессия поставлена на паузу без ответа пользователя",
        );
      }
      messages.push({
        role: "user",
        content: `Уточнение пользователя после паузы: ${answer}`,
      });
      iteration = 0;
      lastToolKey = null;
      repeatedToolCount = 0;
      continue;
    }
    iteration += 1;

    // Ход: до 2 попыток (исходная + 1 ретрай на невалидный ответ), как draft.ts.
    let action: ParsedAction | null = null;
    let lastError = "";
    let runtimeInterruptedDuringLlm = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      let reply: string;
      const abortSignal = deps.runtime?.beginLlm();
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
                    content:
                      `Предыдущий ответ невалиден: ${lastError}. ` +
                      `tool верхнего уровня выбери ТОЛЬКО из: ${KNOWN_TOOLS.join(", ")}. ` +
                      "Тип шага сценария передавай только внутри dry_run.args.steps или done.steps. " +
                      "Верни РОВНО ОДИН корректный JSON-объект по протоколу.",
                  },
                ],
          temperature: 0,
          pro: input.pro,
          ...(abortSignal ? { abortSignal } : {}),
        });
      } catch (error) {
        deps.runtime?.endLlm(abortSignal);
        if (deps.runtime && deps.runtime.current() !== "running") {
          // Pause/stop deliberately aborts an in-flight model call. The outer
          // safe boundary waits or turns it into a terminal user cancellation.
          runtimeInterruptedDuringLlm = true;
          break;
        }
        lastError = `LLM upstream: ${error instanceof Error ? error.message : String(error)}`;
        if (attempt === 0) {
          await emit(onEvent, { type: "retry", reason: lastError });
        }
        continue;
      }
      deps.runtime?.endLlm(abortSignal);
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
      if (runtimeInterruptedDuringLlm) continue;
      const runtimeInterrupted = await waitForRuntime();
      if (runtimeInterrupted) return runtimeInterrupted;
      return stop(
        "invalid_response",
        `модель не вернула валидный ответ после ретрая: ${lastError}`,
      );
    }

    if (action.thought) {
      await emit(onEvent, { type: "thought", thought: action.thought });
    }

    if (action.kind === "ask") {
      messages.push({
        role: "assistant",
        content: JSON.stringify({
          thought: action.thought,
          ask: { question: action.question },
        }),
      });
      const answer = await askHuman(action.question);
      if (!answer) {
        return stop(
          "needs_input",
          "агент запросил уточнение, но ответ не был получен",
        );
      }
      messages.push({
        role: "user",
        content: `Ответ пользователя: ${answer}`,
      });
      iteration = 0;
      lastToolKey = null;
      repeatedToolCount = 0;
      continue;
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
      return {
        steps,
        summary: action.summary,
        stopReason: "done",
        ...(evidence.length > 0 ? { evidence: [...evidence] } : {}),
      };
    }

    // action.kind === "tool"
    const runtimeInterrupted = await waitForRuntime();
    if (runtimeInterrupted) return runtimeInterrupted;
    const toolKey = `${action.tool}|${JSON.stringify(action.args)}`;
    if (toolKey === lastToolKey) {
      repeatedToolCount += 1;
      if (repeatedToolCount >= 3) {
        if (!deps.requestHuman) {
          return stop(
            "loop",
            `модель повторила идентичный вызов ${action.tool} с теми же args три раза без прогресса`,
          );
        }
        const answer = await askHuman(
          `Агент трижды повторил ${action.tool} без прогресса. ` +
            "Подскажите следующий шаг или уточните ожидаемое состояние.",
        );
        if (!answer) {
          return stop(
            "needs_input",
            `цикл ${action.tool} поставлен на паузу без ответа пользователя`,
          );
        }
        messages.push({
          role: "user",
          content: `Пользователь прервал цикл и уточнил: ${answer}`,
        });
        iteration = 0;
        lastToolKey = null;
        repeatedToolCount = 0;
        continue;
      }
    } else {
      repeatedToolCount = 1;
    }
    lastToolKey = toolKey;

    await emit(onEvent, {
      type: "tool_call",
      tool: action.tool,
      args: safeAgentToolArgs(action.tool, action.args),
    });
    messages.push({
      role: "assistant",
      content: JSON.stringify({
        thought: action.thought,
        tool: action.tool,
        args: action.args,
      }),
    });

    let parsedDryRunSteps: Step[] | undefined;
    if (action.tool === "dry_run") {
      const parsed = (
        input.executionContext?.packRefs
          ? stepsSchemaForPacks(input.executionContext.packRefs)
          : StepsSchema
      ).safeParse(action.args.steps);
      if (parsed.success) {
        parsedDryRunSteps = parsed.data;
        bestPartialSteps = parsed.data;
        if (deps.browserSession) {
          await emit(onEvent, {
            type: "replay_started",
            steps: parsed.data,
          });
        }
      }
    }

    let toolResult: string;
    try {
      const executed = await executeTool(
        deps,
        sessionId,
        env,
        input,
        action.tool,
        action.args,
        onEvent,
      );
      toolResult = executed.result;
      deadline += executed.pausedMs ?? 0;
      if (executed.evidence) evidence.push(executed.evidence);
    } catch (err) {
      toolResult = `${action.tool} упал с ошибкой: ${(err as Error).message}`;
      const failedEvidence = (
        err as Error & {
          evidence?: AgentBrowserEvidence;
        }
      ).evidence;
      if (failedEvidence) {
        evidence.push(failedEvidence);
        await emit(onEvent, {
          type: "evidence",
          evidence: failedEvidence,
        });
      }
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
        const dryRun = JSON.parse(toolResult) as {
          passed?: boolean;
          runSeq?: number;
          errors?: unknown[];
        };
        const passed = dryRun.passed === true;
        lastDryRunSignature =
          passed && parsedDryRunSteps
            ? JSON.stringify(parsedDryRunSteps)
            : null;
        if (deps.browserSession && parsedDryRunSteps) {
          await emit(onEvent, {
            type: "replay_result",
            passed,
            ...(typeof dryRun.runSeq === "number"
              ? { runSeq: dryRun.runSeq }
              : {}),
            errors: Array.isArray(dryRun.errors)
              ? dryRun.errors.map(String)
              : [],
          });
        }
      } catch {
        lastDryRunSignature = null;
        if (deps.browserSession && parsedDryRunSteps) {
          await emit(onEvent, {
            type: "replay_result",
            passed: false,
            errors: [toolResult.slice(0, 1000)],
          });
        }
      }
    } else {
      lastDryRunSignature = null;
    }
  }
}

interface ToolExecution {
  result: string;
  evidence?: AgentBrowserEvidence;
  pausedMs?: number;
}

const BROWSER_ACTIONS = new Set<AgentToolName>([
  "browser_inspect",
  "navigate",
  "snapshot",
  "screenshot",
  "click",
  "fill",
  "select",
  "check",
  "press",
  "upload",
  "wait",
]);

function compactEvidence(evidence: AgentBrowserEvidence): string {
  return JSON.stringify({
    ...evidence,
    text: evidence.text.slice(0, 7000),
    elements: evidence.elements.slice(0, 100),
  }).slice(0, 14_000);
}

/** Диспетчер исполнения одного тула. */
async function executeTool(
  deps: AgentLoopDeps,
  sessionId: string,
  env: string,
  input: AgentSessionInput,
  tool: AgentToolName,
  args: Record<string, unknown>,
  onEvent: (event: AgentEvent) => void | Promise<void>,
): Promise<ToolExecution> {
  if (BROWSER_ACTIONS.has(tool) && deps.browserSession) {
    const action: AgentBrowserActionName =
      tool === "browser_inspect"
        ? "snapshot"
        : (tool as AgentBrowserActionName);
    let browserResult = await deps.browserSession.execute(action, args);
    let pausedMs = 0;
    if (browserResult.status === "approval_required") {
      await emit(onEvent, {
        type: "approval_required",
        request: browserResult.request,
      });
      if (!deps.requestHuman) {
        return {
          result: JSON.stringify({
            status: "approval_required",
            request: browserResult.request,
          }),
        };
      }
      const pausedAt = Date.now();
      const response = await deps.requestHuman({
        kind: "approval",
        request: browserResult.request,
      });
      pausedMs = Date.now() - pausedAt;
      const approved = response.approved === true && !response.cancelled;
      await emit(onEvent, {
        type: "resumed",
        requestId: browserResult.request.requestId,
        response: approved ? "approved" : "rejected",
      });
      if (!approved) {
        return {
          result: JSON.stringify({
            status: "rejected",
            message:
              response.message?.trim() ||
              "Пользователь отклонил рискованное действие. Не повторяй его без нового плана.",
          }),
          pausedMs,
        };
      }
      browserResult = await deps.browserSession.execute(action, args, {
        approvalId: browserResult.request.requestId,
      });
      if (browserResult.status === "approval_required") {
        throw new Error(
          "server approval token was not accepted for the exact browser action",
        );
      }
    }
    await emit(onEvent, {
      type: "evidence",
      evidence: browserResult.evidence,
    });
    return {
      result: compactEvidence(browserResult.evidence),
      evidence: browserResult.evidence,
      ...(pausedMs > 0 ? { pausedMs } : {}),
    };
  }

  switch (tool) {
    case "generate_fixture": {
      if (!deps.fixtureGenerator) {
        return { result: "generate_fixture недоступен на этом стенде" };
      }
      const projectId = input.executionContext?.projectId;
      if (!projectId) {
        return { result: "generate_fixture требует проектный контекст" };
      }
      const code = typeof args.code === "string" ? args.code : "";
      if (code.trim() === "") {
        return { result: "generate_fixture: code обязателен" };
      }
      const rawInputIds = args.inputAssetIds;
      if (
        rawInputIds !== undefined &&
        (!Array.isArray(rawInputIds) ||
          rawInputIds.some((id) => typeof id !== "string"))
      ) {
        return {
          result: "generate_fixture: inputAssetIds должен быть массивом строк",
        };
      }
      const inputAssetIds =
        rawInputIds === undefined ? [] : [...new Set(rawInputIds as string[])];
      const allowed = new Set(input.assetIds ?? []);
      const unselected = inputAssetIds.filter((id) => !allowed.has(id));
      if (unselected.length > 0) {
        return {
          result: `generate_fixture: входные assets не выбраны: ${unselected.join(", ")}`,
        };
      }
      const fixture = safeFixtureIntent(args);
      if (input.fixtureMode === "ask") {
        const request: AgentApprovalRequest = {
          requestId: randomUUID(),
          action: "generate_fixture",
          risk: "upload",
          summary: `Создать тестовый файл «${fixture.fileName}»: ${fixture.purpose}`,
          args: { ...fixture },
        };
        await emit(onEvent, {
          type: "fixture_requested",
          requestId: request.requestId,
          fixture,
        });
        await emit(onEvent, { type: "approval_required", request });
        if (!deps.requestHuman) {
          return {
            result: JSON.stringify({ status: "approval_required", request }),
          };
        }
        const pausedAt = Date.now();
        const response = await deps.requestHuman({
          kind: "approval",
          request,
        });
        const pausedMs = Date.now() - pausedAt;
        const approved = response.approved === true && !response.cancelled;
        await emit(onEvent, {
          type: "resumed",
          requestId: request.requestId,
          response: approved ? "approved" : "rejected",
        });
        if (!approved) {
          return {
            result: JSON.stringify({
              status: "rejected",
              message:
                response.message?.trim() || "QA не подтвердил создание файла",
            }),
            pausedMs,
          };
        }
      } else {
        await emit(onEvent, { type: "fixture_requested", fixture });
      }
      const generated = await deps.fixtureGenerator.generate({
        projectId,
        code,
        ...(typeof args.fileName === "string"
          ? { fileName: args.fileName }
          : {}),
        ...(typeof args.mimeType === "string"
          ? { mimeType: args.mimeType }
          : {}),
        inputAssetIds,
        lifecycle: "temporary",
      });
      input.assetIds = [...new Set([...(input.assetIds ?? []), generated.id])];
      input.assets = [
        ...(input.assets ?? []),
        {
          id: generated.id,
          fileName: generated.fileName,
          mimeType: generated.mimeType,
        },
      ];
      if (deps.browserSession?.addAsset && deps.fixtureBrowserAsset) {
        deps.browserSession.addAsset(deps.fixtureBrowserAsset(generated));
      }
      const publicAsset = safeGeneratedFixture(generated);
      await emit(onEvent, { type: "fixture_generated", asset: publicAsset });
      return {
        result: JSON.stringify({
          asset: publicAsset,
          message:
            "Fixture создан. Используй этот asset.id в upload и upload_asset.",
        }),
      };
    }
    case "browser_inspect": {
      if (!deps.runner.inspectPage)
        return { result: "browser_inspect недоступен на этом runner" };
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
      return { result: JSON.stringify(snapshot).slice(0, 14_000) };
    }
    case "navigate":
    case "snapshot":
    case "screenshot":
    case "click":
    case "fill":
    case "select":
    case "check":
    case "press":
    case "upload":
    case "wait":
      return {
        result:
          `${tool} недоступен: persistent browser session не был создан ` +
          "для этой совместимой/тестовой сессии",
      };
    case "web_fetch": {
      const url = typeof args.url === "string" ? args.url.trim() : "";
      if (url === "")
        return {
          result:
            "web_fetch: параметр url обязателен и должен быть непустой строкой",
        };
      if (!deps.webFetch.isConfigured()) {
        return {
          result:
            "web_fetch недоступен на этом стенде — опирайся на inspect/dry_run вместо него.",
        };
      }
      const res = await deps.webFetch.fetchPage(url);
      if (res.error) return { result: `web_fetch: ${res.error}` };
      const content = res.markdown ?? res.text ?? "";
      if (content.trim() === "")
        return { result: "web_fetch: страница вернула пустое содержимое" };
      return { result: content };
    }
    case "inspect":
      return {
        result: await runInspect(
          deps,
          args.kind,
          args.q,
          input.executionContext?.packRefs,
        ),
      };
    case "dry_run":
      return {
        result: await runDryRun(deps, sessionId, env, args.steps, input),
      };
    default:
      return { result: `${tool} не поддерживается` };
  }
}
