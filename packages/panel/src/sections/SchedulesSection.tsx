import { useState } from "react";
import { ApiError } from "../api";
import {
  deleteSchedule,
  describeCron,
  formatNextRunAt,
  listSchedules,
  nextRunAfter,
  updateSchedule,
  type Schedule,
} from "../api/schedules";
import { ApiErrorBanner, Banner } from "../components/Banner";
import { confirmDialog } from "../components/ConfirmModal";
import { IconSchedule } from "../components/icons";
import { LiveDot } from "../components/LiveDot";
import { ScheduleForm } from "../components/ScheduleForm";
import { SkeletonRows } from "../components/Skeleton";
import { Switch } from "../components/Switch";
import { pushErrorToast, pushSuccessToast } from "../components/Toast";
import { useFetch } from "../hooks";
import { formatDateTime } from "../format";
import "../styles/schedules.css";

const POLL_MS = 20000;

/**
 * Раздел «Расписания» — автопрогоны по cron-таймеру.
 *
 * Контракт /schedules бэкенд-агент делает параллельно — 404/501 трактуем как
 * «модуль ещё не готов» (тот же паттерн, что HitlSection для /hitl/pending),
 * не как ошибку.
 */
export function SchedulesSection(): JSX.Element {
  const { data, error, loading, refresh, updatedAt } = useFetch(
    (signal) => listSchedules(signal),
    { intervalMs: POLL_MS },
  );

  const notConnected =
    error instanceof ApiError && (error.status === 404 || error.status === 501);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Schedule | undefined>(undefined);

  const openCreate = (): void => {
    setEditing(undefined);
    setFormOpen(true);
  };
  const openEdit = (s: Schedule): void => {
    setEditing(s);
    setFormOpen(true);
  };
  const closeForm = (): void => setFormOpen(false);
  const onSaved = (): void => {
    setFormOpen(false);
    refresh();
  };

  /** Быстрый тумблер вкл/выкл прямо в таблице — без открытия формы правки. */
  const toggleEnabled = async (s: Schedule, next: boolean): Promise<void> => {
    if (s._id === undefined) return;
    const context = s.executionContext;
    const live =
      context?.target.riskClass === "live" ||
      (context?.target.riskClass === undefined && s.env === "prod");
    if (next && (!context || (live && context.safetyMode !== "confirmed"))) {
      openEdit(s);
      return;
    }
    try {
      await updateSchedule(s._id, { enabled: next });
      pushSuccessToast(next ? `«${s.name}» включено` : `«${s.name}» выключено`);
      refresh();
    } catch (err) {
      pushErrorToast(
        `Не удалось изменить: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const onDelete = async (s: Schedule): Promise<void> => {
    if (s._id === undefined) return;
    const ok = await confirmDialog({
      title: "Удалить расписание?",
      message: `«${s.name}» перестанет запускаться автоматически. Отменить это действие нельзя.`,
      confirmLabel: "Удалить",
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteSchedule(s._id);
      pushSuccessToast("Расписание удалено");
      refresh();
    } catch (err) {
      pushErrorToast(
        `Не удалось удалить: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const schedules = data?.schedules ?? [];
  const showSkeleton = loading && data === null && !notConnected;

  return (
    <div className="page">
      <section
        className="panel-block"
        data-augmented-ui="tl-clip br-clip border"
      >
        <div className="panel-block__header">
          <h2>Расписания</h2>
          <div className="panel-block__header-actions">
            {!notConnected && (
              <LiveDot
                updatedAt={updatedAt}
                intervalMs={POLL_MS}
                stalled={error !== null}
              />
            )}
            {!notConnected && !formOpen && (
              <button
                type="button"
                className="new-test-btn"
                onClick={openCreate}
              >
                ➕ Новое расписание
              </button>
            )}
          </div>
        </div>

        <p className="help-lead">
          <strong>Автопрогон</strong> — это когда тест сам запускается по
          таймеру: настраиваешь cron-выражение один раз, и дальше не нужно
          каждый раз нажимать «Запустить» вручную — прогон стартует сам, а
          результат можно посмотреть в любое удобное время (например, утром —
          лог уже готов).
        </p>

        {notConnected && (
          <Banner kind="info">
            Модуль расписаний скоро появится — control-plane ещё не поддерживает
            /schedules.
          </Banner>
        )}
        {error !== null && !notConnected && <ApiErrorBanner error={error} />}

        {formOpen && !notConnected && (
          <ScheduleForm
            key={editing?._id ?? "new"}
            schedule={editing}
            onSaved={onSaved}
            onCancel={closeForm}
          />
        )}

        {showSkeleton && <SkeletonRows rows={3} cols={5} />}

        {!showSkeleton &&
          !notConnected &&
          schedules.length === 0 &&
          !formOpen && (
            <div className="empty-state schedule-empty">
              <div className="schedule-empty__icon" aria-hidden="true">
                <IconSchedule size={40} />
              </div>
              <div className="empty-state__title">▸ Расписаний пока нет</div>
              <div className="empty-state__hint">
                Автопрогон — тест сам запустится по таймеру, и не нужно будет
                жать «Запустить» вручную каждый раз. Жми «➕ Новое расписание»
                выше, выбери набор, окружение и время срабатывания.
              </div>
            </div>
          )}

        {schedules.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Имя</th>
                  <th>Когда</th>
                  <th>Набор / env</th>
                  <th>Вкл.</th>
                  <th>Последний прогон</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {schedules.map((s) => {
                  const nextRun = s.enabled ? nextRunAfter(s.cron) : null;
                  return (
                    <tr key={s._id ?? `${s.name}-${s.cron}`}>
                      <td>{s.name}</td>
                      <td>
                        <div>{describeCron(s.cron)}</div>
                        <span className="hint">{s.cron}</span>
                        {nextRun !== null && (
                          <div className="hint schedule-next-run">
                            ▸ ближайший: {formatNextRunAt(nextRun)}
                          </div>
                        )}
                      </td>
                      <td>
                        {s.suite ?? "—"} <span className="hint">· {s.env}</span>
                      </td>
                      <td>
                        <Switch
                          checked={s.enabled}
                          onChange={(next) => void toggleEnabled(s, next)}
                          label=""
                        />
                      </td>
                      <td>
                        {s.lastRunAt !== undefined ? (
                          <>
                            {formatDateTime(s.lastRunAt)}
                            {s.lastRunSeq !== undefined && (
                              <>
                                {" "}
                                ·{" "}
                                <a href={`#/runs/${s.lastRunSeq}`}>
                                  #{s.lastRunSeq}
                                </a>
                              </>
                            )}
                          </>
                        ) : (
                          <span className="hint">ещё не запускалось</span>
                        )}
                      </td>
                      <td>
                        <div className="schedule-actions">
                          <button
                            type="button"
                            className="btn-sm"
                            onClick={() => openEdit(s)}
                          >
                            Править
                          </button>
                          <button
                            type="button"
                            className="btn-sm btn-sm--danger"
                            onClick={() => void onDelete(s)}
                          >
                            Удалить
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
