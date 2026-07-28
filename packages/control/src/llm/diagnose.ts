/**
 * LLM-диагноз упавшего теста (v2): собирает богатый контекст (ошибка + мета
 * сценария + хвост журнала шагов + сравнение с прошлым прогоном + известная
 * проблема) и просит модель вернуть СТРУКТУРНЫЙ диагноз (JSON), а не голый
 * текст. При невалидном JSON — один ретрай (как draft.ts/agentLoop.ts), при
 * повторной неудаче — фолбэк на текстовое summary (не падаем).
 *
 * Сборка контекста (запросы в Mongo) вынесена в `diagnoseContext.ts` — здесь
 * только промпт/парсинг/вызов LLM, как и раньше в v1.
 */

import type { LlmClient } from "./client.js";
import type { RunEventLogType, RunTestResult } from "../store/types.js";

/** Уверенность модели в диагнозе. */
export type DiagnoseConfidence = "low" | "medium" | "high";

/** Одна запись хвоста журнала шагов (см. diagnoseContext.ts). */
export interface DiagnoseStepEntry {
  type: RunEventLogType;
  title: string;
  category?: string;
  error?: string;
}

/** Классификация падения относительно прошлого прогона той же suite+env. */
export interface DiagnoseRegression {
  /**
   * "regression" — в прошлом прогоне этот тест не падал (стало хуже);
   * "longstanding" — падал и в прошлом прогоне тоже (давний баг, держится);
   * "unknown" — сравнивать не с чем (первый прогон suite+env либо тест
   * в прошлом прогоне не встречался).
   */
  kind: "regression" | "longstanding" | "unknown";
  /** seq прошлого прогона, с которым сравнивали (если он был найден). */
  prevRunSeq?: number;
}

/** Одна ошибка консоли браузера в дайджесте наблюдаемости (см. DiagnoseBrowserDigest). */
export interface DiagnoseConsoleErrorEntry {
  text: string;
  location?: string;
}

/** Один неуспешный сетевой запрос браузера в дайджесте наблюдаемости. */
export interface DiagnoseNetworkFailureEntry {
  method: string;
  url: string;
  status?: number;
  errorText?: string;
}

/**
 * Капированный дайджест того, что видел браузер за этот прогон (задача #19,
 * см. `diagnoseContext.ts`): ошибки консоли (level==="error") и неуспешные
 * сетевые запросы (failed или статус вне 2xx). Даёт модели то же, что видел
 * браузер, а не только текст ошибки Playwright.
 */
export interface DiagnoseBrowserDigest {
  consoleErrors: DiagnoseConsoleErrorEntry[];
  networkFailures: DiagnoseNetworkFailureEntry[];
}

/** Контекст для диагноза одного теста. */
export interface DiagnoseContext {
  /** Результат теста из прогона (статус, ошибка, заголовок). */
  test: Pick<
    RunTestResult,
    "title" | "project" | "scenarioId" | "status" | "error"
  >;
  /** Заголовок сценария из каталога (если найден). */
  scenarioTitle?: string;
  /** Описание сценария из каталога (если есть). */
  scenarioDescription?: string;
  /** Окружение прогона (dev/prod/local). */
  env: string;
  /** Хвост журнала шагов (run_events) именно этого теста, последние N. */
  stepsTail?: DiagnoseStepEntry[];
  /** Регресс/давний баг относительно прошлого прогона той же suite+env. */
  regression?: DiagnoseRegression;
  /** Известная проблема теста (qa_db.known_issues), если активна. */
  knownIssue?: { reason: string; link?: string };
  /** Дайджест браузерной наблюдаемости за этот прогон (задача #19). */
  browserDigest?: DiagnoseBrowserDigest;
}

/** Структурный диагноз, который должна вернуть модель. */
export interface StructuredDiagnosis {
  /** Вероятная причина падения (1-2 предложения на русском). */
  cause: string;
  /** Какой именно шаг/действие упало (может быть пустой строкой). */
  failedStep: string;
  /** Что проверить в первую очередь. */
  suggestion: string;
  /** Уверенность модели в диагнозе. */
  confidence: DiagnoseConfidence;
  /** Похоже ли на уже известную проблему (учитывая контекст и повторяемость). */
  likelyKnownIssue: boolean;
}

/**
 * Итог `diagnoseTest`: структурные поля + текстовое summary для обратной
 * совместимости со старым полем `AiDiagnosisDoc.diagnosis`.
 */
export interface DiagnosisResult extends StructuredDiagnosis {
  /**
   * Текстовое summary. При успешном структурном разборе — собрано из
   * cause+failedStep+suggestion; при фолбэке (модель не вернула валидный
   * JSON даже после ретрая) — сырой текст ответа модели целиком.
   */
  summary: string;
  /**
   * false, если структурный JSON не удалось получить даже после ретрая —
   * тогда достоверен только `summary`, остальные поля — нейтральные заглушки
   * (cause/failedStep/suggestion пустые, confidence "low", likelyKnownIssue false).
   */
  structured: boolean;
}

/** Допустимые значения confidence (валидация ответа модели). */
const CONFIDENCE_VALUES: readonly DiagnoseConfidence[] = [
  "low",
  "medium",
  "high",
];

/** Системный промпт диагноста v2 — требует строго JSON-объект. */
const SYSTEM_PROMPT = [
  "Ты — старший QA-инженер. По данным об упавшем автотесте (ошибка, шаги",
  "вокруг падения, сравнение с прошлым прогоном, известные проблемы) поставь",
  "диагноз на русском языке.",
  "",
  "Верни ТОЛЬКО JSON-объект (без markdown-обёрток и пояснений вне JSON) со",
  "следующими полями:",
  '- "cause": строка на русском — вероятная причина падения (1-2 предложения);',
  '- "failedStep": строка на русском — какой именно шаг/действие упало;',
  '- "suggestion": строка на русском — что проверить в первую очередь;',
  '- "confidence": одно из "low" | "medium" | "high" — уверенность в диагнозе;',
  '- "likelyKnownIssue": true или false — похоже ли падение на уже известную',
  "  проблему (учитывай пометку известной проблемы ниже и то, давний это баг",
  "  или регрессия).",
].join("\n");

/** Строкой описывает regression-классификацию для промпта. */
function formatRegression(r: DiagnoseRegression): string {
  const suffix = r.prevRunSeq ? ` (сравнение с прогоном #${r.prevRunSeq})` : "";
  switch (r.kind) {
    case "regression":
      return `РЕГРЕССИЯ — в прошлом прогоне этот тест не падал${suffix}.`;
    case "longstanding":
      return `давний баг — падал и в прошлом прогоне тоже${suffix}.`;
    case "unknown":
      return "нет данных для сравнения (первый прогон suite+env или тест в прошлом прогоне не встречался).";
  }
}

/** Строкой описывает одну запись хвоста журнала шагов для промпта. */
function formatStepLine(s: DiagnoseStepEntry): string {
  const label =
    s.type === "test-begin"
      ? "начало теста"
      : s.type === "test-end"
        ? "конец теста"
        : `шаг${s.category ? ` (${s.category})` : ""}`;
  const err = s.error && s.error.trim() !== "" ? ` — ОШИБКА: ${s.error}` : "";
  return `- ${label}: ${s.title}${err}`;
}

/** Собирает пользовательскую часть промпта из контекста. */
function buildUserPrompt(ctx: DiagnoseContext): string {
  const lines = [
    `Окружение: ${ctx.env}`,
    `Тест: ${ctx.test.title}`,
    `Проект (браузер/тир): ${ctx.test.project}`,
    `Статус: ${ctx.test.status}`,
  ];
  if (ctx.test.scenarioId) lines.push(`ID сценария: ${ctx.test.scenarioId}`);
  if (ctx.scenarioTitle) lines.push(`Название сценария: ${ctx.scenarioTitle}`);
  if (ctx.scenarioDescription)
    lines.push(`Описание сценария: ${ctx.scenarioDescription}`);

  if (ctx.regression) {
    lines.push(
      "",
      `Сравнение с прошлым прогоном: ${formatRegression(ctx.regression)}`,
    );
  }

  if (ctx.knownIssue) {
    lines.push(
      "",
      `Известная проблема этого теста: ${ctx.knownIssue.reason}` +
        (ctx.knownIssue.link ? ` (${ctx.knownIssue.link})` : ""),
    );
  }

  lines.push(
    "",
    "Текст ошибки:",
    ctx.test.error && ctx.test.error.trim() !== ""
      ? ctx.test.error
      : "(текст ошибки отсутствует)",
  );

  if (ctx.stepsTail && ctx.stepsTail.length > 0) {
    lines.push(
      "",
      "Хвост журнала шагов вокруг падения (хронологически, последние из этого теста):",
      ...ctx.stepsTail.map(formatStepLine),
    );
  }

  if (ctx.browserDigest?.consoleErrors.length) {
    lines.push(
      "",
      "Ошибки консоли браузера за этот прогон:",
      ...ctx.browserDigest.consoleErrors.map(
        (e) => `- ${e.text}${e.location ? ` (${e.location})` : ""}`,
      ),
    );
  }

  if (ctx.browserDigest?.networkFailures.length) {
    lines.push(
      "",
      "Неуспешные сетевые запросы браузера за этот прогон:",
      ...ctx.browserDigest.networkFailures.map(
        (n) =>
          `- ${n.method} ${n.url}` +
          (n.status !== undefined ? ` → ${n.status}` : "") +
          (n.errorText ? ` (${n.errorText})` : ""),
      ),
    );
  }

  return lines.join("\n");
}

/**
 * Извлекает JSON-объект из ответа модели (снимает markdown-обёртки/прозу).
 * По образцу draft.ts (extractJsonArray) / agentLoop.ts (extractJsonObject) —
 * та же техника, локальная копия под свой тип содержимого.
 *
 * @param text Сырой ответ LLM.
 * @returns Разобранный JSON (unknown) или бросает при отсутствии объекта.
 */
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

/**
 * Валидирует разобранный JSON против ожидаемой структуры диагноза.
 *
 * @param raw Разобранный JSON (unknown).
 * @returns Структурный диагноз или null, если обязательные поля отсутствуют
 *          / имеют неверный тип/значение.
 */
function parseStructured(raw: unknown): StructuredDiagnosis | null {
  if (raw === null || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const cause = typeof o.cause === "string" ? o.cause.trim() : "";
  const failedStep =
    typeof o.failedStep === "string" ? o.failedStep.trim() : "";
  const suggestion =
    typeof o.suggestion === "string" ? o.suggestion.trim() : "";
  const confidence = CONFIDENCE_VALUES.includes(
    o.confidence as DiagnoseConfidence,
  )
    ? (o.confidence as DiagnoseConfidence)
    : null;
  const likelyKnownIssue =
    typeof o.likelyKnownIssue === "boolean" ? o.likelyKnownIssue : null;

  if (
    cause === "" ||
    suggestion === "" ||
    confidence === null ||
    likelyKnownIssue === null
  ) {
    return null;
  }
  return { cause, failedStep, suggestion, confidence, likelyKnownIssue };
}

/** Собирает читаемое текстовое summary из структурного диагноза (для старого поля). */
function formatSummary(d: StructuredDiagnosis): string {
  const parts = [d.cause];
  if (d.failedStep !== "") parts.push(`Упавший шаг: ${d.failedStep}.`);
  parts.push(d.suggestion);
  return parts.filter((p) => p.trim() !== "").join(" ");
}

/**
 * Запрашивает у LLM структурный диагноз падения.
 *
 * Строгий режим: temperature 0, промпт требует JSON-объект. При невалидном
 * ответе — один ретрай с явным указанием ошибки (как draft.ts/agentLoop.ts).
 * Если и после ретрая структура невалидна — НЕ бросаем: возвращаем фолбэк
 * (`structured:false`), где `summary` — сырой текст последнего ответа модели.
 *
 * @param llm  LLM-клиент.
 * @param ctx  Контекст (тест + мета сценария + хвост шагов + диф + known issue).
 * @param opts Опции (pro-модель, таймаут).
 * @returns Структурный диагноз (или текстовый фолбэк, если структура не удалась).
 * @throws LlmError при недоступности LLM (сеть/HTTP/таймаут) — не перехватывается,
 *         вызывающий код решает, как реагировать (как в draftScenario).
 */
export async function diagnoseTest(
  llm: LlmClient,
  ctx: DiagnoseContext,
  opts: { pro?: boolean; timeoutMs?: number } = {},
): Promise<DiagnosisResult> {
  const messages = [{ role: "user" as const, content: buildUserPrompt(ctx) }];

  let lastRaw = "";
  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await llm.complete({
      instructions: SYSTEM_PROMPT,
      messages:
        attempt === 0
          ? messages
          : [
              ...messages,
              {
                role: "user" as const,
                content:
                  `Предыдущий ответ невалиден: ${lastError}. Верни ТОЛЬКО ` +
                  "корректный JSON-объект с полями cause/failedStep/suggestion/" +
                  "confidence/likelyKnownIssue.",
              },
            ],
      temperature: 0,
      pro: opts.pro,
      timeoutMs: opts.timeoutMs,
    });
    lastRaw = reply.trim();

    let raw: unknown;
    try {
      raw = extractJsonObject(reply);
    } catch (err) {
      lastError = `не удалось разобрать JSON (${(err as Error).message})`;
      continue;
    }

    const parsed = parseStructured(raw);
    if (parsed) {
      return { ...parsed, summary: formatSummary(parsed), structured: true };
    }
    lastError = "не хватает обязательных полей или неверный формат значений";
  }

  // Фолбэк: модель не вернула валидный структурный JSON даже после ретрая —
  // не падаем, отдаём её сырой текст как summary с нейтральными заглушками.
  return {
    cause: "",
    failedStep: "",
    suggestion: "",
    confidence: "low",
    likelyKnownIssue: false,
    summary: lastRaw !== "" ? lastRaw : "LLM не вернул диагноз",
    structured: false,
  };
}
