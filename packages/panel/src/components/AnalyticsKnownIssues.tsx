import { useState, type FormEvent } from "react";
import { ApiError } from "../api";
import { createKnownIssue, deleteKnownIssue, isModuleNotReady, listKnownIssues, type KnownIssue } from "../api/analytics";
import { ApiErrorBanner, Banner } from "./Banner";
import { confirmDialog } from "./ConfirmModal";
import { SkeletonRows } from "./Skeleton";
import { Switch } from "./Switch";
import { pushErrorToast, pushSuccessToast } from "./Toast";
import { useFetch } from "../hooks";
import { formatDateTime } from "../format";

/** Булавка-маркер известной проблемы (инлайн-SVG, локально для аналитики). */
function IconPin(): JSX.Element {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 21s-6.5-5.6-6.5-10.5A6.5 6.5 0 0 1 12 4a6.5 6.5 0 0 1 6.5 6.5C18.5 15.4 12 21 12 21z" />
      <circle cx="12" cy="10.3" r="2.2" />
    </svg>
  );
}

/**
 * Раздел «Известные проблемы»: список + форма добавления (testId/reason/link)
 * + мягкое удаление (снятие, active:false).
 */
export function AnalyticsKnownIssues(): JSX.Element {
  const [showAll, setShowAll] = useState(false);
  const query = useFetch(
    (signal) => listKnownIssues(!showAll, signal),
    { deps: [showAll], intervalMs: 20000 },
  );

  const [testId, setTestId] = useState("");
  const [reason, setReason] = useState("");
  const [link, setLink] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const notReady = isModuleNotReady(query.error);
  const issues = query.data?.issues ?? [];

  const onSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const tId = testId.trim();
    const rs = reason.trim();
    if (tId === "" || rs === "") {
      setFormError("Заполни хотя бы testId и причину");
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      await createKnownIssue({ testId: tId, reason: rs, link: link.trim() !== "" ? link.trim() : undefined });
      pushSuccessToast(`Известная проблема добавлена: ${tId}`);
      setTestId("");
      setReason("");
      setLink("");
      query.refresh();
    } catch (err) {
      if (err instanceof ApiError) {
        setFormError(err.message);
      } else {
        pushErrorToast(`Не удалось добавить: ${err instanceof Error ? err.message : String(err)}`);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const onDelete = async (issue: KnownIssue): Promise<void> => {
    const ok = await confirmDialog({
      title: "Снять известную проблему?",
      message: `«${issue.reason}» для теста ${issue.testId} будет помечена неактивной (мягкое удаление, история сохранится).`,
      confirmLabel: "Снять",
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteKnownIssue(issue._id);
      pushSuccessToast(`Проблема по ${issue.testId} снята`);
      query.refresh();
    } catch (err) {
      pushErrorToast(`Не удалось снять: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <section className="panel-block" data-augmented-ui="tl-clip br-clip border">
      <div className="panel-block__header">
        <h2>
          <IconPin /> Известные проблемы
        </h2>
        <Switch checked={showAll} onChange={setShowAll} label="показать все (включая снятые)" />
      </div>

      <p className="help-lead">
        Проблемы, про которые мы уже знаем и сознательно не считаем новым регрессом (например, баг на стороне
        другого сервиса — ждём фикса не от нас). Отметь тест здесь — и «Что изменилось» выше будет честнее отличать
        «старую, давно известную» проблему от новой.
      </p>

      <form className="an-issue-form" onSubmit={(e) => void onSubmit(e)}>
        <label>
          <span>testId</span>
          <input
            type="text"
            value={testId}
            onChange={(e) => setTestId(e.target.value)}
            placeholder="id сценария или title::project"
            disabled={submitting}
          />
        </label>
        <label className="an-issue-form__reason">
          <span>Причина</span>
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="почему тест известно нестабилен/падает"
            disabled={submitting}
          />
        </label>
        <label>
          <span>Ссылка (необязательно)</span>
          <input
            type="text"
            value={link}
            onChange={(e) => setLink(e.target.value)}
            placeholder="тикет/issue"
            disabled={submitting}
          />
        </label>
        <button type="submit" className="btn-sm" disabled={submitting}>
          {submitting ? "Добавляю…" : "+ Добавить"}
        </button>
      </form>
      {formError !== null && <Banner kind="error">{formError}</Banner>}

      {query.loading && query.data === null && <SkeletonRows rows={3} cols={3} />}
      {notReady && <Banner kind="info">Известные проблемы ещё не подключены на бэкенде — появится, когда бэк-агент доделает эндпоинт.</Banner>}
      {query.error !== null && !notReady && <ApiErrorBanner error={query.error} />}

      {!query.loading && query.error === null && issues.length === 0 && (
        <div className="empty-state">
          <div className="empty-state__title">▸ Известных проблем пока нет</div>
          <div className="empty-state__hint">Заведи проблему выше — она поможет отличать «давно известный баг» от нового регресса в диффе.</div>
        </div>
      )}

      {issues.length > 0 && (
        <ul className="an-issue-list">
          {issues.map((issue) => (
            <li key={issue._id} className={`an-issue-item ${!issue.active ? "an-issue-item--inactive" : ""}`}>
              <div className="an-issue-item__head">
                <span className="an-issue-item__testid">{issue.testId}</span>
                <span className={`an-issue-item__status ${issue.active ? "an-issue-item__status--active" : ""}`}>
                  {issue.active ? "активна" : "снята"}
                </span>
                <button type="button" className="btn-sm btn-sm--danger" onClick={() => void onDelete(issue)} disabled={!issue.active}>
                  Снять
                </button>
              </div>
              <p className="an-issue-item__reason">{issue.reason}</p>
              <div className="an-issue-item__foot hint">
                {issue.link !== undefined && issue.link !== "" && (
                  <>
                    <a href={issue.link} target="_blank" rel="noreferrer" className="link-button">
                      Ссылка ↗
                    </a>
                    {" · "}
                  </>
                )}
                добавлено {formatDateTime(issue.createdAt)}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
