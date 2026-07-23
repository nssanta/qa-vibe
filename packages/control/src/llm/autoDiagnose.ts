/**
 * Авто-триггер LLM-диагноза при завершении прогона со статусом failed — без
 * участия человека («не по кнопке»): диагностирует упавшие тесты и кладёт
 * результат в тот же кэш `aiDiagnoses`, которым пользуется ручной
 * `POST /ai/diagnose` — панель впоследствии просто читает готовое.
 *
 * Вызывается из колбэка `onRunFinished` (см. server.ts) в фоне (`void`,
 * ошибки — только warn-лог, сам прогон/раннер этим не затрагивается — тот же
 * контракт безопасности, что и у доставки вебхуков).
 */

import type { Store } from "../store/mongo.js";
import type { LlmClient } from "./client.js";
import { diagnoseTest } from "./diagnose.js";
import { buildDiagnoseContext } from "./diagnoseContext.js";
import { isFailingStatus, testKey } from "../analytics/key.js";
import type { RunDoc, RunTestResult } from "../store/types.js";
import { log } from "../log.js";

/**
 * Диагностирует упавшие тесты завершённого прогона и кладёт результат в
 * кэш `aiDiagnoses` — по одному разу на тест (идемпотентно: наличие записи
 * в кэше по (runSeq, testId) проверяется до вызова LLM).
 *
 * Тихо ничего не делает (no-op), если: LLM не сконфигурирован (`llm` не
 * передан), прогон завершился НЕ со статусом `failed`, либо среди тестов
 * прогона нет падений.
 *
 * @param deps Store + (опционально) LLM-клиент QA-фич.
 * @param run  Завершённый прогон (полный RunDoc, включая perTest).
 */
export async function runAutoDiagnose(
  deps: { store: Store; llm?: LlmClient },
  run: RunDoc,
): Promise<void> {
  if (!deps.llm) return;
  if (run.status !== "failed") return;

  const failing = (run.perTest ?? []).filter((t) => isFailingStatus(t.status));
  if (failing.length === 0) return;

  for (const test of failing) {
    // eslint-disable-next-line no-await-in-loop -- последовательно: не бьём
    // LLM параллельными запросами на один и тот же прогон.
    await diagnoseOneTest(deps.store, deps.llm, run, test).catch((err) => {
      log.warn("auto-diagnose: тест пропущен", {
        seq: run.seq,
        testId: testKey(test),
        err: String(err),
      });
    });
  }
}

/**
 * Диагностирует один упавший тест (идемпотентно) и пишет кэш `aiDiagnoses`.
 *
 * @param store Store.
 * @param llm   LLM-клиент.
 * @param run   Прогон (для runSeq/env/суммарного контекста).
 * @param test  Результат конкретного упавшего теста.
 */
async function diagnoseOneTest(
  store: Store,
  llm: LlmClient,
  run: RunDoc,
  test: RunTestResult,
): Promise<void> {
  const testId = testKey(test);
  // Идемпотентность: уже есть кэш на (runSeq, testId) — не дублируем запрос
  // к LLM (сюда же попадёт случай ручного POST /ai/diagnose, успевшего раньше).
  const existing = await store.aiDiagnoses.findOne({
    runSeq: run.seq,
    testId,
  });
  if (existing) return;

  const ctx = await buildDiagnoseContext(store, run, test);
  const result = await diagnoseTest(llm, ctx);

  try {
    await store.aiDiagnoses.insertOne({
      runSeq: run.seq,
      testId,
      diagnosis: result.summary,
      model: llm.modelName(),
      createdAt: new Date(),
      cause: result.cause,
      failedStep: result.failedStep,
      suggestion: result.suggestion,
      confidence: result.confidence,
      likelyKnownIssue: result.likelyKnownIssue,
    });
  } catch (err) {
    // Уникальный индекс (runSeq, testId) — гонка с параллельным диагнозом
    // (например, ручной POST /ai/diagnose успел раньше) — не считаем ошибкой.
    log.info("auto-diagnose: кэш уже записан параллельно", {
      seq: run.seq,
      testId,
      err: String(err),
    });
  }
}
