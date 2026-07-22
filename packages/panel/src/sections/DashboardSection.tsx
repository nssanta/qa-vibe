import { useMemo, useState, type FormEvent } from "react";
import { motion } from "framer-motion";
import { ApiError, createRun, getCatalog, getRuns, parseAccountKeyForRun } from "../api";
import { listScenarioGroups } from "../api/scenarioGroups";
import { AccountPicker } from "../components/AccountPicker";
import { ApiErrorBanner } from "../components/Banner";
import { StackedBar } from "../components/Bars";
import { BrowserStateControls, type BrowserState } from "../components/BrowserStateControls";
import { InfoTip } from "../components/InfoTip";
import { LiveDot } from "../components/LiveDot";
import { PlatformChips } from "../components/PlatformChips";
import { Select } from "../components/Select";
import { SkeletonRows, SkeletonStatCards } from "../components/Skeleton";
import { StatCard } from "../components/StatCard";
import { StatusBadge } from "../components/StatusBadge";
import { Switch } from "../components/Switch";
import { pushErrorToast, pushSuccessToast } from "../components/Toast";
import { confirmDialog } from "../components/ConfirmModal";
import { ENV_LABELS, ENV_WARNINGS, KNOWN_ENVS, KNOWN_SUITES, SUITE_PRESETS, targetHost } from "../constants";
import { isPhosphorTheme, useFetch, useSelectedAccount, useSelectedEnv, type Route, type Theme } from "../hooks";
import { describeRunWhat, formatDateTime, formatDuration, runDurationMs, suiteScenarioCount } from "../format";
import type { RunDoc, ScenarioMeta } from "../types";
import "../styles/scenario-groups.css";

/** Посчитать pass-rate по последним прогонам, где есть stats (завершённые). */
function passRateOverLast(runs: RunDoc[], n: number): { passed: number; total: number } {
  const withStats = runs.filter((r) => r.stats !== undefined).slice(0, n);
  let passed = 0;
  let total = 0;
  for (const r of withStats) {
    const s = r.stats;
    if (s === undefined) continue;
    passed += s.passed;
    total += s.passed + s.failed + s.skipped + s.flaky;
  }
  return { passed, total };
}

/** Заголовки сценариев по их id (для тултипа колонки «Что» — прогон набором сценариев). */
function scenarioTitlesTooltip(ids: string[] | undefined, scenarios: ScenarioMeta[]): string | undefined {
  if (ids === undefined || ids.length === 0) return undefined;
  const byId = new Map(scenarios.map((s) => [s.id, s.title]));
  return ids.map((id) => byId.get(id) ?? id).join("\n");
}

/** Дашборд-главная: стат-карточки + форма запуска + таблица прогонов. */
export function DashboardSection({ navigate, theme }: { navigate: (route: Route) => void; theme: Theme }): JSX.Element {
  const phosphor = isPhosphorTheme(theme);
  const runsQuery = useFetch((signal) => getRuns(50, signal), { intervalMs: 5000 });
  const catalogQuery = useFetch((signal) => getCatalog(signal), { intervalMs: 30000 });

  const [suiteSelect, setSuiteSelect] = useState(KNOWN_SUITES[0] ?? "daily");
  const [suiteCustom, setSuiteCustom] = useState("");
  const [env, setEnv] = useSelectedEnv();
  const [platforms, setPlatforms] = useState<Set<string>>(new Set());
  const [live, setLive] = useState(false);
  const [account] = useSelectedAccount();
  const [browserState, setBrowserState] = useState<BrowserState>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // ── Мои наборы: именованные списки сценариев для быстрого запуска — см.
  // packages/panel/src/api/scenarioGroups.ts. /groups может ещё не быть
  // примонтирован бэкенд-агентом — 404/501 трактуем как «модуль скоро появится».
  const scenarioGroupsFetch = useFetch((signal) => listScenarioGroups(signal), { intervalMs: 30000 });
  const scenarioGroupsNotReady =
    scenarioGroupsFetch.error instanceof ApiError &&
    (scenarioGroupsFetch.error.status === 404 || scenarioGroupsFetch.error.status === 501);
  const scenarioGroups = scenarioGroupsFetch.data?.groups ?? [];
  const [runningGroupName, setRunningGroupName] = useState<string | null>(null);

  const effectiveSuite = suiteCustom.trim() !== "" ? suiteCustom.trim() : suiteSelect;
  const envWarning = ENV_WARNINGS[env as keyof typeof ENV_WARNINGS];
  const parsedAccount = parseAccountKeyForRun(account);
  // Аккаунт сохранён в vault для другого env, чем выбран для прогона — сессия
  // резолвится раннером по env+role самого прогона (см. api.ts,
  // parseAccountKeyForRun), поэтому в этом случае реально применится сессия
  // другого аккаунта той же роли на env прогона (если она вообще есть), а не
  // выбранная здесь. Предупреждаем, чтобы не удивлялись молча.
  const accountEnvMismatch = parsedAccount !== null && parsedAccount.env !== env;

  const togglePlatform = (p: string): void => {
    setPlatforms((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });
  };

  /** Запустить набор сценариев («Мои наборы») одним кликом — env берётся из формы выше. */
  const runGroup = async (group: { name: string; title: string; scenarioIds: string[] }): Promise<void> => {
    if (env === "prod") {
      const ok = await confirmDialog({
        title: "Запуск по БОЕВОМУ проду",
        message: `Набор «${group.title}» пойдёт на боевом ${targetHost(
          "prod",
        )} в ПОЛНОМ режиме — деструктивные действия и трата кредитов разрешены. Продолжить?`,
        confirmLabel: "Запустить на проде",
        cancelLabel: "Отмена",
        danger: true,
      });
      if (!ok) return;
    }
    setRunningGroupName(group.name);
    try {
      const res = await createRun({
        env,
        scenarios: group.scenarioIds,
        actor: "panel",
        ...(parsedAccount !== null ? { accountId: parsedAccount.accountId, role: parsedAccount.role } : {}),
      });
      pushSuccessToast(`Прогон #${res.seq} (набор «${group.title}») поставлен в очередь — открыть →`, () =>
        navigate({ name: "run-detail", seq: res.seq }),
      );
      runsQuery.refresh();
    } catch (err) {
      pushErrorToast(`Не удалось запустить набор «${group.title}»: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRunningGroupName(null);
    }
  };

  const onSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    // Боевой прод работает в полном режиме (деструктив/трата разрешены) — один
    // явный клик подтверждения, чтобы не запустить по проду случайно.
    if (env === "prod") {
      const ok = await confirmDialog({
        title: "Запуск по БОЕВОМУ проду",
        message: `Прогон «${effectiveSuite}» пойдёт на боевом ${targetHost(
          "prod",
        )} в ПОЛНОМ режиме — деструктивные действия и трата кредитов разрешены. Продолжить?`,
        confirmLabel: "Запустить на проде",
        cancelLabel: "Отмена",
        danger: true,
      });
      if (!ok) return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      const hasBrowserState = Object.values(browserState).some(
        (v) => v !== undefined && v !== "" && v !== false,
      );
      const res = await createRun({
        suite: effectiveSuite,
        env,
        platforms: platforms.size > 0 ? Array.from(platforms).join(",") : undefined,
        actor: "panel",
        live: live ? true : undefined,
        ...(parsedAccount !== null
          ? { accountId: parsedAccount.accountId, role: parsedAccount.role }
          : {}),
        ...(hasBrowserState ? { browserState } : {}),
      });
      pushSuccessToast(`Прогон #${res.seq} поставлен в очередь — открыть →`, () =>
        navigate({ name: "run-detail", seq: res.seq }),
      );
      runsQuery.refresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setSubmitError(msg);
      pushErrorToast(`Не удалось запустить прогон: ${msg}`);
    } finally {
      setSubmitting(false);
    }
  };

  const runs = runsQuery.data?.runs ?? [];
  const lastRun = runs[0];
  const last10 = useMemo(() => passRateOverLast(runs, 10), [runs]);
  const scenarios = catalogQuery.data?.scenarios ?? [];
  const quarantinedCount = scenarios.filter((s) => s.override?.quarantined === true).length;

  const showSkeleton = runsQuery.loading && runsQuery.data === null;

  return (
    <div className="page">
      {showSkeleton ? (
        <SkeletonStatCards />
      ) : (
        <div className="stat-cards">
          <StatCard
            label="Последний прогон"
            value={lastRun !== undefined ? <StatusBadge status={lastRun.status} /> : "—"}
            hint={lastRun !== undefined ? `#${lastRun.seq} · ${formatDateTime(lastRun.createdAt)}` : "прогонов ещё не было"}
          />
          <StatCard
            label="Pass-rate (10 прогонов)"
            value={last10.total > 0 ? `${Math.round((last10.passed / last10.total) * 100)}%` : "—"}
            hint={last10.total > 0 ? `${last10.passed}/${last10.total} тестов` : "недостаточно данных"}
            tone={last10.total > 0 && last10.passed / last10.total < 0.8 ? "err" : "ok"}
          />
          <StatCard
            label="Сценариев в каталоге"
            value={catalogQuery.data !== null ? scenarios.length : "—"}
            hint={catalogQuery.error !== null ? "каталог недоступен" : undefined}
          />
          <StatCard
            label="В карантине"
            value={catalogQuery.data !== null ? quarantinedCount : "—"}
            tone={quarantinedCount > 0 ? "warn" : "default"}
          />
        </div>
      )}

      <section className="panel-block mission-console" data-augmented-ui="tl-clip br-clip border">
        <div className="panel-block__header">
          <h2>Запуск прогона</h2>
          <div className="panel-block__header-actions">
            <span className="hint">выбери набор и запусти</span>
            <button
              type="button"
              className="new-test-btn"
              data-tour="create"
              onClick={() => navigate({ name: "create" })}
              title="Создать новый тест по описанию словами (с помощью ИИ) или вручную"
            >
              ➕ Новый тест
            </button>
          </div>
        </div>
        <details className="howto">
          <summary>Как это работает?</summary>
          <ol>
            <li>
              Выбери <strong>набор</strong> — какую группу проверок гонять (для ежедневной приёмки — «Ежедневный
              чек-лист»).
            </li>
            <li>
              Проверь <strong>окружение</strong>: dev — тестовый стенд, там можно всё; prod — боевой стенд, работает в
              полном режиме (как dev), запуск подтверждается вручную.
            </li>
            <li>
              Жми <strong>Запустить</strong> — прогон появится в «Прогонах» ниже, ход виден вживую, по клику — деталка с
              каждым тестом и отчётом.
            </li>
          </ol>
        </details>
        <form className="mission-form" onSubmit={(e) => void onSubmit(e)}>
          <div className="mission-form__presets">
            <span className="field-label-row mission-form__legend">
              Набор (suite)
              <InfoTip text="Набор — это группа сценариев из каталога. Один клик выбирает, что именно проверяем." />
            </span>
            <div className="mission-cards" data-tour="suites">
              {SUITE_PRESETS.map((s) => {
                const active = suiteCustom.trim() === "" && suiteSelect === s.id;
                // Честный подсчёт: как этот набор резолвит раннер (проект по префиксу
                // sourceFile / suite по членству / union для all). null → счётчик прячем.
                const count = catalogQuery.data !== null ? suiteScenarioCount(s.id, scenarios) : null;
                return (
                  <motion.button
                    type="button"
                    key={s.id}
                    className={`mission-card ${active ? "mission-card--active" : ""}`}
                    title={s.desc}
                    onClick={() => {
                      setSuiteSelect(s.id);
                      setSuiteCustom("");
                    }}
                    whileHover={{ y: -2 }}
                    whileTap={{ scale: 0.98 }}
                  >
                    <span className="mission-card__name">{s.id}</span>
                    <span className="mission-card__title">{s.title}</span>
                    <span className="mission-card__count">
                      {count === null ? "" : count > 0 ? `${count} сцен.` : "0 сцен."}
                    </span>
                  </motion.button>
                );
              })}
            </div>
          </div>

          {!scenarioGroupsNotReady && scenarioGroups.length > 0 && (
            <div className="mission-form__presets">
              <span className="field-label-row mission-form__legend">
                Мои наборы
                <InfoTip text="Свои именованные списки сценариев (собираются в Каталоге чекбоксами → «Сохранить как набор»). Запуск — сразу этим списком, набор (suite) выше при этом игнорируется." />
              </span>
              <div className="mission-cards">
                {scenarioGroups.map((g) => (
                  <button
                    type="button"
                    key={g.name}
                    className="mission-card mission-card--group"
                    title={`Запустить набор «${g.title}» (${g.scenarioIds.length} сцен.)`}
                    disabled={runningGroupName !== null}
                    onClick={() => void runGroup(g)}
                  >
                    <span className="mission-card__group-tag">🧩 набор</span>
                    <span className="mission-card__title">{g.title}</span>
                    <span className="mission-card__count">
                      {runningGroupName === g.name ? "запускаю…" : `${g.scenarioIds.length} сцен.`}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="mission-form__controls">
            <label>
              <span className="field-label-row">
                Свой suite
                <InfoTip text="Переопределяет выбор выше — можно указать точечный suite, которого нет в списке (например web.chat-guest.smoke)." />
              </span>
              <input
                type="text"
                placeholder="например, web.chat-guest.smoke"
                value={suiteCustom}
                onChange={(e) => setSuiteCustom(e.target.value)}
              />
            </label>
            <label data-tour="env">
              <span className="field-label-row">
                Env
                <InfoTip text="Окружение, в котором выполняются тесты. dev/local — без ограничений. prod — боевой стенд, полный режим (как dev): деструктив/трата разрешены, запуск подтверждается вручную. Общий выбор для всей панели (см. также сайдбар)." />
              </span>
              <Select
                value={env}
                onChange={setEnv}
                options={KNOWN_ENVS.map((s) => ({ value: s, label: ENV_LABELS[s] ?? s }))}
                ariaLabel="Окружение"
              />
              {envWarning !== undefined && <span className="env-selector__warning">{envWarning}</span>}
            </label>
            <label>
              <span className="field-label-row">
                Платформы
                <InfoTip text="Доп. браузеры/устройства в дополнение к базовому chromium. Пусто — только chromium. Каждая добавленная платформа кратно увеличивает время прогона (и расход, если сценарии платные — LLM-проверки и т.п.)." />
              </span>
              <PlatformChips selected={platforms} onToggle={togglePlatform} />
            </label>
            <label>
              <span className="field-label-row">
                Под каким аккаунтом
                <InfoTip text="Запустить тест от имени сохранённого в разделе «Аккаунты» пользователя — иначе бот увидит гостя и может упереться в гостевой лимит сообщений. Общий выбор для всей панели." />
              </span>
              <AccountPicker ariaLabel="Аккаунт запуска" />
              {accountEnvMismatch && (
                <span className="env-selector__warning">
                  аккаунт сохранён для env «{parsedAccount!.env}», а прогон — на «{env}»: применится сессия для
                  роли {parsedAccount!.role} на env «{env}» (если она есть в vault), не обязательно этого аккаунта
                </span>
              )}
            </label>
            <div className="mission-form__live-field">
              <span className="field-label-row">
                Режим
                <InfoTip text="Покажет экран браузера в реальном времени во время теста. Работает для Chromium." />
              </span>
              <Switch checked={live} onChange={setLive} label="👁 Смотреть вживую" />
            </div>
          </div>

          <BrowserStateControls value={browserState} onChange={setBrowserState} />

          <div className="mission-form__launch" data-tour="launch">
            <button type="submit" className="launch-btn" data-augmented-ui="br-clip border" disabled={submitting}>
              <span className="launch-btn__text">
                {submitting
                  ? "> Запускаю…"
                  : phosphor
                    ? `> Запустить ${effectiveSuite} @ ${env}`
                    : "Запустить прогон"}
              </span>
              {phosphor && <span className="launch-btn__cursor" aria-hidden="true" />}
            </button>
            <span className="mission-form__target hint">
              набор: <strong>{effectiveSuite}</strong> · env <strong>{env}</strong> · цель{" "}
              <strong>{targetHost(env)}</strong>
            </span>
          </div>
        </form>
        {submitError !== null && <div className="banner banner--error">Не удалось запустить: {submitError}</div>}
      </section>

      <section className="panel-block" data-augmented-ui="tl-clip br-clip border" data-tour="runs">
        <div className="panel-block__header">
          <h2>Прогоны</h2>
          <LiveDot updatedAt={runsQuery.updatedAt} intervalMs={5000} stalled={runsQuery.error !== null} />
        </div>

        {runsQuery.error !== null && <ApiErrorBanner error={runsQuery.error} />}

        {showSkeleton && <SkeletonRows rows={6} cols={7} />}

        {!showSkeleton && runs.length === 0 && (
          <div className="empty-state">
            <div className="empty-state__title">▸ Прогонов пока нет</div>
            <div className="empty-state__hint">
              Запусти первый прогон формой выше ↑: выбери набор (для приёмки — daily) и жми «Запустить».
            </div>
          </div>
        )}

        {!showSkeleton && runs.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Что</th>
                  <th>Env</th>
                  <th>Статус</th>
                  <th>Результат</th>
                  <th>Длительность</th>
                  <th>Когда</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => {
                  // seq у прогона — всегда число из control-plane; но защищаемся от
                  // «дырявых» данных (осиротевший/частично записанный прогон): без
                  // валидного seq строка не кликабельна и не ведёт в /runs/undefined.
                  const hasSeq = Number.isFinite(run.seq);
                  const openRun = (): void => {
                    if (hasSeq) navigate({ name: "run-detail", seq: run.seq });
                  };
                  const activeLive =
                    run.live === true && (run.status === "running" || run.status === "queued");
                  return (
                    <tr
                      key={run.seq}
                      className={hasSeq ? "table__row--clickable" : undefined}
                      onClick={openRun}
                      title={hasSeq ? undefined : "У прогона нет номера — деталка недоступна"}
                    >
                      <td>{hasSeq ? run.seq : "—"}</td>
                      <td title={scenarioTitlesTooltip(run.scenarios, scenarios)}>{describeRunWhat(run)}</td>
                      <td>{run.env}</td>
                      <td>
                        <StatusBadge status={run.status} />
                        {activeLive && hasSeq && (
                          <button
                            type="button"
                            className="live-chip"
                            title="Открыть живой экран этого прогона"
                            onClick={(e) => {
                              e.stopPropagation();
                              navigate({ name: "run-detail", seq: run.seq });
                            }}
                          >
                            👁 LIVE
                          </button>
                        )}
                      </td>
                      <td>
                        {run.stats !== undefined ? (
                          <StackedBar passed={run.stats.passed} failed={run.stats.failed} skipped={run.stats.skipped} />
                        ) : (
                          <span className="hint">—</span>
                        )}
                      </td>
                      <td>{formatDuration(runDurationMs(run))}</td>
                      <td>{formatDateTime(run.createdAt)}</td>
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
