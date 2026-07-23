import { useState, type MouseEvent } from "react";
import { ApiError, aiDiagnose } from "../api";
import { testKey } from "../format";
import type { AiDiagnoseResponse, AiDiagnosisEntry, RunTestResult } from "../types";
import { Chip } from "./Chip";

/**
 * Отображаемая форма диагноза — общие поля bulk-записи (AiDiagnosisEntry из
 * GET /runs/:seq/diagnoses) и ручного ответа (AiDiagnoseResponse из
 * POST /ai/diagnose). `cached` есть только у ручного ответа.
 */
type DiagnosisView = Pick<
  AiDiagnoseResponse,
  "diagnosis" | "cause" | "failedStep" | "suggestion" | "confidence" | "likelyKnownIssue"
> & { cached?: boolean };

function entryToView(entry: AiDiagnosisEntry): DiagnosisView {
  return {
    diagnosis: entry.diagnosis,
    cause: entry.cause,
    failedStep: entry.failedStep,
    suggestion: entry.suggestion,
    confidence: entry.confidence,
    likelyKnownIssue: entry.likelyKnownIssue,
  };
}

/** Русская подпись уровня уверенности ИИ в диагнозе. */
const CONFIDENCE_LABEL: Record<string, string> = {
  low: "низкая",
  medium: "средняя",
  high: "высокая",
};

/** Раскраска бейджа уверенности в духе StatusBadge: выше уверенность — «здоровее» цвет. */
const CONFIDENCE_COLOR: Record<string, string> = {
  low: "var(--c-err)",
  medium: "var(--c-warn)",
  high: "var(--c-ok)",
};

/** Бейдж уверенности ИИ в диагнозе (точка + текст, раскраска как у StatusBadge). */
function ConfidenceBadge({ level }: { level: "low" | "medium" | "high" }): JSX.Element {
  const color = CONFIDENCE_COLOR[level] ?? "var(--c-muted)";
  return (
    <span className="badge" style={{ color }} title="Насколько ИИ уверен в этом диагнозе">
      <span className="badge__dot" aria-hidden="true" />
      уверенность: {CONFIDENCE_LABEL[level] ?? level}
    </span>
  );
}

/** Мини бегущий индикатор «ИИ думает» (те же ячейки, что у block-meter). */
function ThinkingMeter(): JSX.Element {
  return (
    <span className="block-meter" aria-hidden="true">
      {Array.from({ length: 12 }).map((_, i) => (
        <span key={i} className="block-meter__cell" style={{ animationDelay: `${(i / 12) * 1.1}s` }} />
      ))}
    </span>
  );
}

/**
 * Карточка ИИ-диагноза падения теста — структурная замена сырой Playwright-
 * ошибки «на глаз». Показывается автоматически (без клика «Диагноз ИИ») для
 * каждого упавшего теста: control-plane сам генерит диагноз на падении
 * прогона и кладёт в кэш (`GET /runs/:seq/diagnoses`), эта карточка его читает
 * через `entry`, переданный родителем (см. RunDetailSection).
 *
 * Состояния:
 *  - `entry` есть → показываем структурные поля (Причина/Где/Что делать) +
 *    бейдж уверенности + пометку «известный баг»; если структурных полей нет
 *    (старый v1-фолбэк документа) — просто текст `diagnosis`.
 *  - `entry` нет, bulk-запрос ещё не отвечал (`bulkReady=false`) — короткая
 *    пометка «проверяю», без кнопки (не мигаем «не готов» раньше времени).
 *  - `entry` нет, bulk-запрос уже отвечал — «ИИ ещё не проанализировал» +
 *    кнопка ручного запуска (POST /ai/diagnose без force — считать заново).
 *  - Ручной клик «Пере-диагностировать» (когда диагноз уже есть) — тот же
 *    POST, но с `force`, чтобы не отдавало старый кэш.
 *  - 503 → «ИИ-диагноз выключен на этом стенде».
 *
 * @param runSeq Номер прогона (для ручного POST /ai/diagnose).
 * @param test Результат теста (источник testId через testKey).
 * @param entry Уже посчитанный диагноз этого теста из bulk-ответа, если нашёлся.
 * @param bulkReady Bulk-запрос диагнозов прогона хотя бы раз завершился (успехом
 *   или ошибкой) — используется, чтобы не показывать «не готов» во время
 *   самой первой загрузки страницы.
 */
export function AiDiagnosisCard({
  runSeq,
  test,
  entry,
  bulkReady,
}: {
  runSeq: number;
  test: RunTestResult;
  entry: AiDiagnosisEntry | undefined;
  bulkReady: boolean;
}): JSX.Element {
  // Ручной вызов (первичная диагностика или «Пере-диагностировать») важнее
  // bulk-кэша — пока не пришёл новый bulk-опрос, показываем именно его.
  const [override, setOverride] = useState<DiagnosisView | null>(null);
  const [loading, setLoading] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);

  const current: DiagnosisView | null = override ?? (entry !== undefined ? entryToView(entry) : null);

  const runDiagnose = async (e: MouseEvent, force: boolean): Promise<void> => {
    e.stopPropagation();
    if (loading) return;
    setLoading(true);
    setManualError(null);
    setUnavailable(false);
    try {
      const res = await aiDiagnose(runSeq, testKey(test), { force });
      setOverride(res);
    } catch (err) {
      if (err instanceof ApiError && err.status === 503) {
        setUnavailable(true);
      } else {
        setManualError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setLoading(false);
    }
  };

  const hasStructured =
    current !== null &&
    ((current.cause !== undefined && current.cause !== "") ||
      (current.failedStep !== undefined && current.failedStep !== "") ||
      (current.suggestion !== undefined && current.suggestion !== ""));

  return (
    <div
      className="ai-diagnosis-card"
      data-augmented-ui="tl-clip br-clip border"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="ai-diagnosis-card__head">
        <span className="ai-diagnosis-card__title">🤖 Диагноз ИИ</span>
        {current?.confidence !== undefined && <ConfidenceBadge level={current.confidence} />}
        {current?.likelyKnownIssue === true && <Chip tone="muted">🐞 похоже на известный баг</Chip>}
        {current !== null && override?.cached === true && <span className="hint">· из кэша</span>}
      </div>

      {current === null ? (
        <div className="ai-diagnosis-card__pending">
          {!bulkReady ? (
            <span className="hint">▸ проверяю готовый диагноз…</span>
          ) : loading ? (
            <div className="ai-diagnosis__loading" aria-live="polite">
              <ThinkingMeter />
              <span className="hint">ИИ анализирует падение…</span>
            </div>
          ) : (
            <>
              <span className="hint">ИИ ещё не проанализировал это падение (авто-диагноз мог не успеть).</span>
              <button
                type="button"
                className="btn-sm"
                disabled={loading}
                onClick={(e) => void runDiagnose(e, false)}
              >
                🤖 Диагностировать
              </button>
            </>
          )}
        </div>
      ) : (
        <>
          {hasStructured ? (
            <dl className="ai-diagnosis-card__fields">
              {current.cause !== undefined && current.cause !== "" && (
                <div className="ai-diagnosis-card__field">
                  <dt>Причина</dt>
                  <dd>{current.cause}</dd>
                </div>
              )}
              {current.failedStep !== undefined && current.failedStep !== "" && (
                <div className="ai-diagnosis-card__field">
                  <dt>Где / какой шаг</dt>
                  <dd>{current.failedStep}</dd>
                </div>
              )}
              {current.suggestion !== undefined && current.suggestion !== "" && (
                <div className="ai-diagnosis-card__field">
                  <dt>Что делать</dt>
                  <dd>{current.suggestion}</dd>
                </div>
              )}
            </dl>
          ) : (
            <p className="ai-diagnosis-card__text">{current.diagnosis}</p>
          )}
          <div className="ai-diagnosis-card__foot">
            <button
              type="button"
              className="btn-sm"
              disabled={loading}
              title="Считать диагноз заново (перезаписать кэш)"
              onClick={(e) => void runDiagnose(e, true)}
            >
              {loading ? "🤖 Думаю…" : "🤖 Пере-диагностировать"}
            </button>
            <span className="hint">подсказка ИИ, не приговор — сверься с технической ошибкой и артефактами ниже</span>
          </div>
        </>
      )}

      {unavailable && <span className="hint ai-diagnosis__unavail">ИИ-диагноз выключен на этом стенде (LLM не сконфигурирована).</span>}
      {manualError !== null && <span className="hint ai-diagnosis__unavail">Не удалось получить диагноз: {manualError}</span>}
    </div>
  );
}
