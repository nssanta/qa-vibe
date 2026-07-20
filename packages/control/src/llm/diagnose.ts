/**
 * LLM-диагноз упавшего теста: собирает контекст (ошибка + мета сценария) и просит
 * модель кратко объяснить по-русски, что упало и что проверить.
 *
 * Кэширование по (runSeq, testId) выполняется в API-роуте (там есть store) —
 * здесь только формирование промпта и вызов LLM.
 */

import type { LlmClient } from "./client.js";
import type { RunTestResult } from "../store/types.js";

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
}

/** Системный промпт диагноста. */
const SYSTEM_PROMPT = [
  "Ты — старший QA-инженер. По данным об упавшем автотесте дай краткий диагноз",
  "на русском: 3–5 предложений. Структура: (1) что именно упало,",
  "(2) вероятная причина, (3) что проверить в первую очередь.",
  "Пиши по делу, без воды и без markdown-заголовков.",
].join("\n");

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
  lines.push(
    "",
    "Текст ошибки:",
    ctx.test.error && ctx.test.error.trim() !== ""
      ? ctx.test.error
      : "(текст ошибки отсутствует)",
  );
  return lines.join("\n");
}

/**
 * Запрашивает у LLM диагноз падения.
 *
 * @param llm  LLM-клиент.
 * @param ctx  Контекст (тест + мета сценария + окружение).
 * @param opts Опции (pro-модель, таймаут).
 * @returns Текст диагноза на русском.
 * @throws LlmError при недоступности LLM.
 */
export async function diagnoseTest(
  llm: LlmClient,
  ctx: DiagnoseContext,
  opts: { pro?: boolean; timeoutMs?: number } = {},
): Promise<string> {
  const reply = await llm.complete({
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: buildUserPrompt(ctx) },
    ],
    temperature: 0,
    pro: opts.pro,
    timeoutMs: opts.timeoutMs,
  });
  return reply.trim();
}
