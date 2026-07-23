import { useState } from "react";
import { isModuleNotReady, getDiff, setGolden, type DiffResponse, type DiffTestRef } from "../api/analytics";
import { ApiErrorBanner, Banner } from "./Banner";
import { SkeletonRows } from "./Skeleton";
import { StatCard } from "./StatCard";
import { pushErrorToast, pushSuccessToast } from "./Toast";
import { useFetch } from "../hooks";

/** Звезда — маркер эталона (golden), инлайн-SVG, локально для аналитики. */
function IconStar({ filled }: { filled: boolean }): JSX.Element {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    >
      <path d="M12 3.2l2.7 5.9 6.3.6-4.8 4.3 1.4 6.2L12 16.9 6.4 20.2l1.4-6.2-4.8-4.3 6.3-.6z" />
    </svg>
  );
}

/** Человекочитаемое имя теста из гибкой ссылки на тест диффа. */
function refLabel(t: DiffTestRef): string {
  return t.title ?? t.testId ?? t.scenarioId ?? "тест без имени";
}

/** Один столбец диффа: заголовок-тон + счётчик + список тестов (или «пусто»). */
function DiffColumn({
  title,
  tone,
  items,
}: {
  title: string;
  tone: "err" | "ok" | "warn" | "muted";
  items: DiffTestRef[];
}): JSX.Element {
  return (
    <div className="an-diff-col">
      <div className={`an-diff-col__head an-diff-col__head--${tone}`}>
        <span>{title}</span>
        <span className="an-diff-col__count">{items.length}</span>
      </div>
      {items.length === 0 ? (
        <div className="an-list__empty hint">— пусто —</div>
      ) : (
        <ul className="an-list">
          {items.map((t, i) => (
            <li key={`${t.testId ?? t.scenarioId ?? refLabel(t)}-${i}`} className="an-list__item">
              <span className="an-list__title">{refLabel(t)}</span>
              {t.project !== undefined && <span className="hint an-list__meta">{t.project}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Дифф выбранного прогона против базы (prev/golden/номер прогона) + кнопка
 * назначения эталона. seq/against приходят сверху — общий выбор прогона с
 * отчётом (AnalyticsReport), чтобы не переспрашивать дважды.
 *
 * @param seq Номер прогона для сравнения или null, если прогон не выбран.
 * @param against Режим базы: "prev" | "golden" | номер прогона строкой.
 */
export function AnalyticsDiff({ seq, against }: { seq: number | null; against: string }): JSX.Element {
  const query = useFetch<DiffResponse | null>(
    async (signal) => (seq !== null ? getDiff(seq, against, signal) : null),
    { deps: [seq, against], intervalMs: 20000 },
  );

  const [marking, setMarking] = useState(false);
  // Оптимистичная локальная пометка — RunDoc не несёт поля golden в контракте
  // панели, поэтому фактическое состояние на бэке не отражаем, только реакцию
  // на собственное действие в этой сессии.
  const [justGolden, setJustGolden] = useState<number | null>(null);

  const onToggleGolden = async (): Promise<void> => {
    if (seq === null) return;
    const next = justGolden !== seq;
    setMarking(true);
    try {
      await setGolden(seq, next);
      setJustGolden(next ? seq : null);
      pushSuccessToast(next ? `Прогон #${seq} назначен эталоном` : `Прогон #${seq} больше не эталон`);
    } catch (err) {
      pushErrorToast(`Не удалось изменить эталон: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setMarking(false);
    }
  };

  const notReady = isModuleNotReady(query.error);
  const diff = query.data?.diff;
  const newlyFailed = diff?.newlyFailed ?? [];
  const fixed = diff?.fixed ?? [];
  const stillFailing = diff?.stillFailing ?? [];
  const flakyCandidates = diff?.flakyCandidates ?? [];

  return (
    <section className="panel-block" data-augmented-ui="tl-clip br-clip border">
      <div className="panel-block__header">
        <h2>Что изменилось (дифф прогонов)</h2>
        {seq !== null && (
          <div className="panel-block__header-actions">
            <button
              type="button"
              className="btn-sm an-golden-btn"
              disabled={marking}
              onClick={() => void onToggleGolden()}
              title="Назначить этот прогон эталоном (golden) для будущих сравнений"
            >
              <IconStar filled={justGolden === seq} />{" "}
              {justGolden === seq ? "Эталон — снять" : "Назначить эталоном"}
            </button>
          </div>
        )}
      </div>

      <p className="help-lead">
        Сравнивает выбранный прогон с базой (предыдущим прогоном или эталоном) и раскладывает тесты на 4 понятные
        группы: что сломалось только что (регресс), что починили, что не работает уже давно, и что «скачет» —
        то проходит, то падает.
      </p>

      {seq === null && (
        <div className="empty-state">
          <div className="empty-state__title">▸ Выбери прогон выше</div>
          <div className="empty-state__hint">Дифф считается против базы: предыдущего прогона, эталона (golden) или конкретного номера.</div>
        </div>
      )}

      {seq !== null && query.loading && query.data === null && <SkeletonRows rows={4} cols={2} />}

      {seq !== null && notReady && (
        <Banner kind="info">Дифф прогонов ещё не подключён на бэкенде — появится, когда бэк-агент доделает эндпоинт.</Banner>
      )}
      {seq !== null && query.error !== null && !notReady && <ApiErrorBanner error={query.error} />}

      {seq !== null && query.data !== null && query.data !== undefined && (
        <>
          {query.data.baseline === null ? (
            <Banner kind="info">Нет базы для сравнения — это первый прогон (или эталон ещё не назначен).</Banner>
          ) : (
            <p className="hint an-diff-lead">
              Прогон #{query.data.run.seq} против #{query.data.baseline.seq} ({query.data.baseline.env}, {query.data.baseline.status})
            </p>
          )}

          <div className="stat-cards an-diff-stats">
            <StatCard label="Новые падения" value={newlyFailed.length} hint="регресс" tone={newlyFailed.length > 0 ? "err" : "default"} />
            <StatCard label="Починено" value={fixed.length} hint="фикс" tone={fixed.length > 0 ? "ok" : "default"} />
            <StatCard label="Стабильно падают" value={stillFailing.length} hint="давний баг" tone={stillFailing.length > 0 ? "warn" : "default"} />
            <StatCard label="Кандидаты во флаки" value={flakyCandidates.length} hint="нестабильны" tone={flakyCandidates.length > 0 ? "warn" : "default"} />
          </div>

          <div className="an-diff-grid">
            <DiffColumn title="Новые падения" tone="err" items={newlyFailed} />
            <DiffColumn title="Починено" tone="ok" items={fixed} />
            <DiffColumn title="Стабильно падают" tone="muted" items={stillFailing} />
            <DiffColumn title="Кандидаты во флаки" tone="warn" items={flakyCandidates} />
          </div>
        </>
      )}
    </section>
  );
}
