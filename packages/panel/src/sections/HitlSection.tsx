import { useState, type FormEvent } from "react";
import { ApiError, getHitlPending, postHitlAnswer } from "../api";
import { ApiErrorBanner, Banner } from "../components/Banner";
import { LiveDot } from "../components/LiveDot";
import { IconHitl } from "../components/icons";
import { SkeletonRows } from "../components/Skeleton";
import { pushErrorToast, pushSuccessToast } from "../components/Toast";
import { useFetch } from "../hooks";
import { formatDateTime } from "../format";
import type { HitlPrompt } from "../types";

/** Форма ответа на один HITL-запрос. */
function HitlRow({ item, onAnswered }: { item: HitlPrompt; onAnswered: () => void }): JSX.Element {
  const [answer, setAnswer] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await postHitlAnswer(item._id, { answer, answeredBy: "panel" });
      pushSuccessToast("Ответ отправлен");
      onAnswered();
    } catch (err) {
      pushErrorToast(`Не отправлено: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="scenario-card">
      <div className="scenario-card__header">
        <div>
          <strong>{item.kind}</strong>
          {item.runSeq !== undefined && <span className="hint"> · прогон #{item.runSeq}</span>}
        </div>
        <span className="hint">
          создан {formatDateTime(item.createdAt)}, истекает {formatDateTime(item.expiresAt)}
        </span>
      </div>
      <div className="scenario-card__body">
        <p>{item.prompt}</p>
        <form className="run-form" onSubmit={(e) => void onSubmit(e)}>
          <label>
            Ответ
            <input
              type="text"
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              placeholder="код/подтверждение/значение…"
              required
            />
          </label>
          <button type="submit" disabled={submitting || answer.trim() === ""}>
            {submitting ? "Отправляю…" : "Отправить"}
          </button>
        </form>
      </div>
    </div>
  );
}

/**
 * Раздел HITL. Контракт мог появиться позже панели (параллельная разработка) —
 * 404 трактуется как «модуль ещё не подключён», а не как ошибка.
 */
export function HitlSection(): JSX.Element {
  const { data, error, loading, refresh, updatedAt } = useFetch((signal) => getHitlPending(signal), {
    intervalMs: 5000,
  });

  const notConnected = error instanceof ApiError && error.status === 404;

  return (
    <div className="page">
      <section className="panel-block" data-augmented-ui="tl-clip br-clip border">
        <div className="panel-block__header">
          <h2>HITL — ожидающие запросы</h2>
          {!notConnected && <LiveDot updatedAt={updatedAt} intervalMs={5000} stalled={error !== null} />}
        </div>

        {notConnected && <Banner kind="info">Модуль HITL ещё не подключён на control-plane.</Banner>}
        {error !== null && !notConnected && <ApiErrorBanner error={error} />}

        {loading && data === null && !notConnected && <SkeletonRows rows={2} cols={1} />}

        {data !== null && data.prompts.length === 0 && (
          <div className="empty-state hitl-empty">
            <div className="hitl-empty__icon" aria-hidden="true">
              <IconHitl size={40} />
            </div>
            <div className="empty-state__title">Пока никому не нужна помощь человека</div>
            <div className="empty-state__hint">
              HITL — это когда тесту нужен живой человек: ввести код из СМС или почты, подтвердить действие. Запросы
              появятся здесь сами, как только возникнут. Пустой экран — это норма.
            </div>
          </div>
        )}

        {data !== null && data.prompts.length > 0 && (
          <div className="scenario-list">
            {data.prompts.map((item) => (
              <HitlRow key={item._id} item={item} onAnswered={refresh} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
