import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { motion } from "framer-motion";
import {
  ApiError,
  createRun,
  getCatalog,
  getRuns,
  parseAccountKeyForRun,
} from "../api";
import { getBrowserProfiles } from "../api/browserProfiles";
import { listScenarioGroups } from "../api/scenarioGroups";
import { getActiveProject } from "../api/projects";
import {
  getActiveProjectTestPackInventory,
  runActiveProjectTestPack,
} from "../api/testPacks";
import { AccountPicker } from "../components/AccountPicker";
import { ApiErrorBanner } from "../components/Banner";
import { StackedBar } from "../components/Bars";
import {
  BrowserStateControls,
  type BrowserState,
} from "../components/BrowserStateControls";
import { DashboardNow } from "../components/DashboardNow";
import {
  IconCatalog,
  IconPlay,
  IconPlus,
  IconProjects,
} from "../components/icons";
import { InfoTip } from "../components/InfoTip";
import { LiveDot } from "../components/LiveDot";
import { PassRateDonut } from "../components/PassRateDonut";
import { PassRateTrend } from "../components/PassRateTrend";
import { PlatformChips } from "../components/PlatformChips";
import { Select, type SelectOption } from "../components/Select";
import { SkeletonRows, SkeletonStatCards } from "../components/Skeleton";
import { StatCard } from "../components/StatCard";
import { StatusBadge } from "../components/StatusBadge";
import { SuiteBreakdownBars } from "../components/SuiteBreakdownBars";
import { Switch } from "../components/Switch";
import { pushErrorToast, pushSuccessToast } from "../components/Toast";
import { confirmDialog } from "../components/ConfirmModal";
import {
  KNOWN_ENVS,
  KNOWN_SUITES,
  SUITE_PRESETS,
  type SuitePreset,
} from "../constants";
import {
  isPhosphorTheme,
  useFetch,
  useSelectedAccount,
  useSelectedEnv,
  useSelectedSession,
  type Route,
  type Theme,
} from "../hooks";
import {
  describeRunWhat,
  formatDateTime,
  formatDuration,
  formatRelativeTime,
  runDurationMs,
  suiteScenarioCount,
} from "../format";
import {
  healthFromPassRate,
  passRateTrendSeries,
  suiteBreakdown,
  sumRunStats,
} from "../runStats";
import { resolveTargetHost } from "../target";
import type { ScenarioMeta } from "../types";
import "../styles/scenario-groups.css";
import "../styles/dashboard-charts.css";

/** Сколько последних завершённых прогонов берём в композицию pass-rate (кольцо + верхняя плитка). */
const PASS_RATE_WINDOW = 10;
/** Сколько последних завершённых прогонов берём в спарклайн-тренд pass-rate. */
const TREND_WINDOW = 12;

/** Заголовки сценариев по их id (для тултипа колонки «Что» — прогон набором сценариев). */
function scenarioTitlesTooltip(
  ids: string[] | undefined,
  scenarios: ScenarioMeta[],
): string | undefined {
  if (ids === undefined || ids.length === 0) return undefined;
  const byId = new Map(scenarios.map((s) => [s.id, s.title]));
  return ids.map((id) => byId.get(id) ?? id).join("\n");
}

/**
 * Дашборд-главная: стат-карточки → сводка (кольцо pass-rate + тренд + разбивка
 * по наборам) → форма запуска → «Сейчас» (живые running/queued) → «Журнал»
 * (лента последних прогонов). Все данные — один опрос `GET /runs` (5с), кроме
 * каталога (для счётчиков сценариев/карантина).
 */
export function DashboardSection({
  navigate,
  theme,
  showWelcome = false,
  onStartTour,
  onDismissWelcome,
}: {
  navigate: (route: Route) => void;
  theme: Theme;
  showWelcome?: boolean;
  onStartTour?: () => void;
  onDismissWelcome?: () => void;
}): JSX.Element {
  const phosphor = isPhosphorTheme(theme);
  const launchRef = useRef<HTMLElement>(null);
  const [runSearch, setRunSearch] = useState("");
  const [runFilter, setRunFilter] = useState("all");
  const focusLauncher = (): void => {
    launchRef.current?.scrollIntoView({ block: "start", behavior: "auto" });
    launchRef.current?.focus({ preventScroll: true });
  };
  const runsQuery = useFetch((signal) => getRuns(50, signal), {
    intervalMs: 5000,
  });
  const catalogQuery = useFetch((signal) => getCatalog(signal), {
    intervalMs: 30000,
  });
  // Активный проект скоупит «цель» прогона: адрес берём из его целей (webUrl),
  // а не из статичной карты — так «цель» в лончбаре меняется при переключении
  // проекта. Лёгкий интервал; глобальный рефреш при смене проекта уже эмитит
  // ProjectSwitcher (useFetch подписан на шину). Недоступность (404/501) не
  // страшна — resolveTargetHost сам откатится на targetHost(env).
  const activeProjectQuery = useFetch((signal) => getActiveProject(signal), {
    intervalMs: 30000,
  });
  const activeProject = activeProjectQuery.data?.project ?? null;
  const activeTarget = activeProjectQuery.data?.target ?? null;
  // В проекте может быть несколько immutable pack-ов. Дашборд сам находит
  // первый ref с исполняемым inventory — без знания имени продукта. Остальные
  // refs всегда видны в «Библиотеке тестов», в том числе template-only packs.
  const activePackRefs = (activeProject?.packRefs ?? []).filter(
    (ref) => ref.id.trim() !== "" && ref.version.trim() !== "",
  );
  const activePackSignature = activePackRefs
    .map((ref) => `${ref.id}@${ref.version}`)
    .join("|");
  const [unavailablePackKeys, setUnavailablePackKeys] = useState<Set<string>>(
    new Set(),
  );
  const [selectedPackKey, setSelectedPackKey] = useState("");
  useEffect(() => {
    setUnavailablePackKeys(new Set());
    setSelectedPackKey("");
  }, [activePackSignature]);
  const runnableCandidates = activePackRefs.filter(
    (ref) => !unavailablePackKeys.has(`${ref.id}@${ref.version}`),
  );
  const activePackRef =
    runnableCandidates.find(
      (ref) => `${ref.id}@${ref.version}` === selectedPackKey,
    ) ??
    runnableCandidates[0] ??
    null;
  const activePackVersion = activePackRef?.version ?? "";
  // Inventory берём только для версии, подключённой к АКТИВНОМУ проекту.
  // Если ref не имеет runnable inventory, автоматически пробуем следующий.
  const activePackInventoryQuery = useFetch(
    (signal) => {
      if (!activePackRef) return Promise.resolve(null);
      const packKey = `${activePackRef.id}@${activePackRef.version}`;
      return getActiveProjectTestPackInventory(
        activePackRef.id,
        activePackRef.version,
        signal,
      ).catch((error: unknown) => {
        // useFetch intentionally retains its previous error during a new
        // request. Tag it so a 404 from the prior ref cannot hide the next
        // candidate while discovery advances through connected packs.
        if (error !== null && typeof error === "object") {
          Object.assign(error, { packKey });
        }
        throw error;
      });
    },
    {
      intervalMs: 30000,
      deps: [activePackRef?.id ?? "", activePackVersion],
    },
  );
  useEffect(() => {
    if (
      activePackRef !== null &&
      ((activePackInventoryQuery.data?.kind === "templates" &&
        activePackInventoryQuery.data.ref.id === activePackRef.id &&
        activePackInventoryQuery.data.ref.version === activePackRef.version) ||
        (activePackInventoryQuery.data === null &&
          activePackInventoryQuery.error instanceof ApiError &&
          activePackInventoryQuery.error.status === 404 &&
          (activePackInventoryQuery.error as ApiError & { packKey?: unknown })
            .packKey === `${activePackRef.id}@${activePackRef.version}`))
    ) {
      const key = `${activePackRef.id}@${activePackRef.version}`;
      setUnavailablePackKeys((current) =>
        current.has(key) ? current : new Set([...current, key]),
      );
    }
  }, [
    activePackInventoryQuery.data,
    activePackInventoryQuery.error,
    activePackRef,
  ]);
  // `useFetch` intentionally keeps the last successful response while a new
  // request is in flight. Do not mistake the preceding template-only pack for
  // the next candidate: it would hide that candidate before its inventory
  // request gets a chance to resolve.
  const activePackResponse =
    activePackRef !== null &&
    activePackInventoryQuery.data?.ref.id === activePackRef.id &&
    activePackInventoryQuery.data.ref.version === activePackRef.version
      ? activePackInventoryQuery.data
      : null;
  const activePackInventory =
    activePackResponse?.kind === "runnable"
      ? activePackResponse.inventory
      : null;
  const activePackMetadata =
    activePackResponse?.kind === "runnable" ? activePackResponse.pack : null;

  const [suiteSelect, setSuiteSelect] = useState(KNOWN_SUITES[0] ?? "daily");
  const [suiteCustom, setSuiteCustom] = useState("");
  const suiteManuallySelected = useRef(false);
  const [env, setEnv] = useSelectedEnv();
  const [selectedTargetId, setSelectedTargetId] = useState("");
  const [platforms, setPlatforms] = useState<Set<string>>(new Set());
  const [live, setLive] = useState(false);
  const [account] = useSelectedAccount();
  const [sessionName] = useSelectedSession();
  const [browserState, setBrowserState] = useState<BrowserState>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // ── Профиль браузера (задача #31): именованный пресет «Состояния браузера» —
  // необязательный, рядом со «Состоянием браузера» вручную. Не выбран (значение
  // "") ⇒ прогон идёт БЕЗ профиля, поведение как раньше. Модуль может быть ещё
  // не примонтирован бэкенд-агентом (404/501) — тогда просто прячем селект.
  const browserProfilesFetch = useFetch(
    (signal) => getBrowserProfiles(signal),
    { intervalMs: 30000 },
  );
  const browserProfilesNotReady =
    browserProfilesFetch.error instanceof ApiError &&
    (browserProfilesFetch.error.status === 404 ||
      browserProfilesFetch.error.status === 501);
  const browserProfiles = browserProfilesFetch.data?.profiles ?? [];
  const [browserProfileName, setBrowserProfileName] = useState("");
  const browserProfileOptions: SelectOption[] = [
    { value: "", label: "— (по умолчанию)" },
    ...browserProfiles.map((p) => ({ value: p.name, label: p.title })),
  ];

  // ── Мои наборы: именованные списки сценариев для быстрого запуска — см.
  // packages/panel/src/api/scenarioGroups.ts. /groups может ещё не быть
  // примонтирован бэкенд-агентом — 404/501 трактуем как «модуль скоро появится».
  const scenarioGroupsFetch = useFetch((signal) => listScenarioGroups(signal), {
    intervalMs: 30000,
  });
  const scenarioGroupsNotReady =
    scenarioGroupsFetch.error instanceof ApiError &&
    (scenarioGroupsFetch.error.status === 404 ||
      scenarioGroupsFetch.error.status === 501);
  const scenarioGroups = scenarioGroupsFetch.data?.groups ?? [];
  const [runningGroupName, setRunningGroupName] = useState<string | null>(null);

  const effectiveSuite =
    suiteCustom.trim() !== "" ? suiteCustom.trim() : suiteSelect;
  const projectTargets = activeProject?.targets ?? [];
  const selectedTarget =
    projectTargets.find((target) => target.id === selectedTargetId) ??
    projectTargets.find((target) => target.env === env) ??
    projectTargets.find((target) => target.id === activeTarget?.id) ??
    projectTargets[0] ??
    null;
  useEffect(() => {
    if (selectedTarget !== null && selectedTarget.env !== env)
      setEnv(selectedTarget.env);
  }, [selectedTarget, env, setEnv]);
  const needsTarget = activeProject !== null && selectedTarget === null;
  const isLiveTarget = selectedTarget?.riskClass === "live";
  const targetOptions =
    activeProject === null
      ? KNOWN_ENVS.map((value) => ({ value, label: value }))
      : projectTargets.map((target) => ({
          value: target.id,
          label: `${target.name} · ${target.webUrl}`,
        }));
  const envWarning = isLiveTarget
    ? "⚠️ Live-цель: перед запуском будет показан точный адрес и запрошено подтверждение."
    : undefined;
  const parsedAccount = parseAccountKeyForRun(account);
  // Аккаунт сохранён в vault для другого env, чем выбран для прогона — сессия
  // резолвится раннером по env+role самого прогона (см. api.ts,
  // parseAccountKeyForRun), поэтому в этом случае реально применится сессия
  // другого аккаунта той же роли на env прогона (если она вообще есть), а не
  // выбранная здесь. Предупреждаем, чтобы не удивлялись молча.
  const accountEnvMismatch =
    parsedAccount !== null && parsedAccount.env !== env;

  const togglePlatform = (p: string): void => {
    setPlatforms((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });
  };

  /** Запустить набор сценариев («Мои наборы») одним кликом — env берётся из формы выше. */
  const runGroup = async (group: {
    name: string;
    title: string;
    scenarioIds: string[];
  }): Promise<void> => {
    if (needsTarget) {
      pushErrorToast("Сначала добавь цель сайта в разделе «Проекты».");
      navigate({ name: "projects" });
      return;
    }
    if (isLiveTarget) {
      const ok = await confirmDialog({
        title: "Запуск на живом сайте",
        message: `Набор «${group.title}» пойдёт на ${resolveTargetHost(
          activeProject,
          selectedTarget,
          env,
        )}. Продолжить?`,
        confirmLabel: "Подтвердить запуск",
        cancelLabel: "Отмена",
        danger: true,
      });
      if (!ok) return;
    }
    setRunningGroupName(group.name);
    try {
      const res = await createRun({
        env,
        ...(selectedTarget ? { targetId: selectedTarget.id } : {}),
        ...(isLiveTarget ? { safetyMode: "confirmed" as const } : {}),
        scenarios: group.scenarioIds,
        actor: "panel",
        ...(parsedAccount !== null
          ? {
              accountId: parsedAccount.accountId,
              role: parsedAccount.role,
              ...(sessionName !== "" ? { sessionName } : {}),
            }
          : {}),
      });
      pushSuccessToast(
        `Прогон #${res.seq} (набор «${group.title}») поставлен в очередь — открыть →`,
        () => navigate({ name: "run-detail", seq: res.seq }),
      );
      runsQuery.refresh();
    } catch (err) {
      pushErrorToast(
        `Не удалось запустить набор «${group.title}»: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setRunningGroupName(null);
    }
  };

  const onSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (selectedPresetEmpty) {
      setSubmitError(
        "В выбранном наборе нет сценариев. Выберите другой набор или создайте тест.",
      );
      return;
    }
    if (needsTarget) {
      const message =
        "Сначала добавь цель сайта в разделе «Проекты» — без адреса запуск невозможен.";
      setSubmitError(message);
      pushErrorToast(message);
      navigate({ name: "projects" });
      return;
    }
    // Исходные автотесты запускаем только через строгий project-scoped маршрут.
    // Карточки ниже всегда соответствуют проверенному составу источника.
    if (activePackRef && suiteCustom.trim() !== "") {
      const message =
        "Отдельный файл или тест из исходных автотестов выбери в «Библиотеке тестов» — там виден точный состав и запуск не потеряет контекст проекта.";
      setSubmitError(message);
      pushErrorToast(message);
      return;
    }
    if (activePackRef && activePackInventory === null) {
      const message =
        "Состав автотестов проекта ещё загружается. Подожди секунду и повтори запуск.";
      setSubmitError(message);
      pushErrorToast(message);
      return;
    }
    if (
      activePackRef &&
      activePackInventory !== null &&
      suiteSelect !== "all" &&
      suiteSelect !== "recommended" &&
      !activePackInventory.projects.some(
        (project) => project.id === suiteSelect,
      )
    ) {
      const message =
        "Выбранный набор уже не входит в источник автотестов проекта. Выбери «Обычный запуск», «Все автотесты» или Playwright-проект.";
      setSubmitError(message);
      pushErrorToast(message);
      return;
    }
    // Боевой прод работает в полном режиме (деструктив/трата разрешены) — один
    // явный клик подтверждения, чтобы не запустить по проду случайно.
    if (isLiveTarget) {
      const ok = await confirmDialog({
        title: "Запуск на живом сайте",
        message: `Прогон «${effectiveSuite}» пойдёт на ${resolveTargetHost(
          activeProject,
          selectedTarget,
          env,
        )}. Продолжить?`,
        confirmLabel: "Подтвердить запуск",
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
      const commonRunInput = {
        env,
        ...(selectedTarget ? { targetId: selectedTarget.id } : {}),
        ...(isLiveTarget ? { safetyMode: "confirmed" as const } : {}),
        platforms:
          platforms.size > 0 ? Array.from(platforms).join(",") : undefined,
        actor: "panel",
        live: live ? true : undefined,
        ...(parsedAccount !== null
          ? {
              accountId: parsedAccount.accountId,
              role: parsedAccount.role,
              ...(sessionName !== "" ? { sessionName } : {}),
            }
          : {}),
        ...(hasBrowserState ? { browserState } : {}),
        ...(browserProfileName !== ""
          ? { browserProfile: browserProfileName }
          : {}),
      };
      const res = activePackRef
        ? await runActiveProjectTestPack(activePackRef.id, {
            ...commonRunInput,
            version: activePackRef.version,
            selection:
              suiteSelect === "recommended"
                ? { kind: "recommended" as const }
                : suiteSelect === "all"
                  ? { kind: "all" as const }
                  : { kind: "project" as const, project: suiteSelect },
          })
        : await createRun({ ...commonRunInput, suite: effectiveSuite });
      pushSuccessToast(
        `Прогон #${res.seq} поставлен в очередь — открыть →`,
        () => navigate({ name: "run-detail", seq: res.seq }),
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
  const visibleRuns = runs.filter((run) => {
    const matchesStatus =
      runFilter === "all" ||
      (runFilter === "active" && ["running", "queued"].includes(run.status)) ||
      (runFilter === "issues" && ["failed", "error"].includes(run.status)) ||
      run.status === runFilter;
    const query = runSearch.trim().toLocaleLowerCase();
    return (
      matchesStatus &&
      (!query ||
        `#${run.seq} ${describeRunWhat(run)} ${run.env} ${run.status}`
          .toLocaleLowerCase()
          .includes(query))
    );
  });
  // Завершённые прогоны (со stats) — единая база для всех графиков сводки:
  // кольца pass-rate, тренда и разбивки по наборам (см. runStats.ts — считаем
  // ОДИНАКОВО везде в панели, чтобы цифры на Дашборде не расходились с Аналитикой).
  const finishedRuns = useMemo(
    () => runs.filter((r) => r.stats !== undefined),
    [runs],
  );
  const last10Runs = useMemo(
    () => finishedRuns.slice(0, PASS_RATE_WINDOW),
    [finishedRuns],
  );
  const last10 = useMemo(() => sumRunStats(last10Runs), [last10Runs]);
  const trendPoints = useMemo(
    () => passRateTrendSeries(runs, TREND_WINDOW),
    [runs],
  );
  const suiteRows = useMemo(() => suiteBreakdown(runs), [runs]);
  const scenarios = catalogQuery.data?.scenarios ?? [];
  const quarantinedCount = scenarios.filter(
    (s) => s.override?.quarantined === true,
  ).length;
  const acceptanceTests = activePackInventory?.totals.tests ?? null;
  const suitePresets: SuitePreset[] = activePackRef
    ? [
        {
          id: "recommended",
          title: "Обычный запуск",
          desc: "без известных product-gap и тяжёлых временных файлов",
        },
        {
          id: "all",
          title: "Все автотесты",
          desc: "полный проверенный состав автотестов проекта",
        },
        ...(activePackInventory?.projects ?? []).map((project) => ({
          id: project.id,
          title: `Playwright: ${project.id}`,
          desc: `точный Playwright-проект из источника ${activePackRef.id}`,
        })),
      ]
    : SUITE_PRESETS;
  const inventorySuiteCount = (suiteId: string): number | null => {
    if (!activePackInventory) return null;
    if (suiteId === "recommended") {
      return Math.max(
        0,
        activePackInventory.totals.tests -
          (activePackMetadata?.knownProductGaps?.length ?? 0) -
          (activePackMetadata?.heavyFixtures?.length ?? 0),
      );
    }
    if (suiteId === "all") return activePackInventory.totals.tests;
    return (
      activePackInventory.projects.find((project) => project.id === suiteId)
        ?.tests ?? null
    );
  };

  // Переключение проекта может убрать источник автотестов вместе с его projects. Не
  // оставляем в состоянии скрытый `web-pro`, который generic runner прочёл бы
  // как бессмысленный grep: возвращаемся к безопасному обычному запуску.
  useEffect(() => {
    if (
      suiteCustom.trim() === "" &&
      !suitePresets.some((preset) => preset.id === suiteSelect)
    ) {
      setSuiteSelect(activePackRef ? "recommended" : "daily");
    }
  }, [activePackRef, suiteCustom, suiteSelect, suitePresets]);

  // Choose a runnable starting preset without changing an explicit user choice.
  useEffect(() => {
    if (
      activePackRef ||
      catalogQuery.data === null ||
      suiteManuallySelected.current
    )
      return;
    if (suiteCustom.trim() !== "") return;
    const currentCount = suiteScenarioCount(suiteSelect, scenarios);
    // A pack can briefly leave its "recommended" selection while discovery
    // falls back to the generic catalog. Wait for a known preset first.
    if (currentCount === null) return;
    if (currentCount > 0) return;
    const available = SUITE_PRESETS.find(
      (preset) => (suiteScenarioCount(preset.id, scenarios) ?? 0) > 0,
    );
    if (available) setSuiteSelect(available.id);
  }, [activePackRef, catalogQuery.data, scenarios, suiteCustom, suiteSelect]);

  const selectedPresetCount =
    suiteCustom.trim() !== ""
      ? null
      : (inventorySuiteCount(suiteSelect) ??
        (catalogQuery.data !== null
          ? suiteScenarioCount(suiteSelect, scenarios)
          : null));
  const selectedPresetEmpty = selectedPresetCount === 0;

  const showSkeleton = runsQuery.loading && runsQuery.data === null;

  return (
    <div className="page dashboard-page">
      <header className="workspace-heading">
        <div>
          <div className="workspace-heading__eyebrow">
            {activeProject?.name ?? "Рабочее пространство"}
          </div>
          <h1>Обзор качества</h1>
          <p>
            Запускайте проверки, разбирайте ошибки и следите за результатами.
          </p>
        </div>
        <div className="workspace-heading__actions">
          <button
            type="button"
            className="button-secondary"
            onClick={() => {
              runsQuery.refresh();
              catalogQuery.refresh();
            }}
            disabled={runsQuery.loading}
          >
            {runsQuery.loading ? "Обновляем…" : "Обновить"}
          </button>
          <button
            type="button"
            className="button-primary"
            onClick={focusLauncher}
          >
            <IconPlay size={15} /> Новый прогон
          </button>
        </div>
      </header>

      {showWelcome && (
        <section className="welcome-card" aria-label="Начало работы">
          <div className="welcome-card__copy">
            <span className="workspace-heading__eyebrow">
              Начните с главного
            </span>
            <h2>От первого теста до полной картины качества</h2>
            <p>
              Добавьте цель, выберите готовый сценарий или создайте свой.
              Результаты, логи и артефакты останутся в журнале прогонов.
            </p>
            <button type="button" className="link-button" onClick={onStartTour}>
              Короткий обзор платформы →
            </button>
          </div>
          <div className="welcome-card__steps">
            <button
              type="button"
              onClick={() => navigate({ name: "projects" })}
            >
              <IconProjects />
              <span>
                <strong>1. Настройте проект</strong>
                <small>Сайт и окружение для проверки</small>
              </span>
              <span aria-hidden="true">↗</span>
            </button>
            <button type="button" onClick={() => navigate({ name: "gallery" })}>
              <IconCatalog />
              <span>
                <strong>2. Выберите тесты</strong>
                <small>Начните с готового шаблона</small>
              </span>
              <span aria-hidden="true">↗</span>
            </button>
            <button type="button" onClick={focusLauncher}>
              <IconPlay />
              <span>
                <strong>3. Запустите проверку</strong>
                <small>Следите за результатом вживую</small>
              </span>
              <span aria-hidden="true">↓</span>
            </button>
          </div>
          <button
            type="button"
            className="welcome-card__dismiss"
            onClick={onDismissWelcome}
            aria-label="Скрыть подсказки начала работы"
          >
            ×
          </button>
        </section>
      )}

      {runsQuery.error !== null && (
        <div className="dashboard-error">
          <ApiErrorBanner error={runsQuery.error} />
          <div className="dashboard-error__actions">
            <span className="hint">
              {runsQuery.data !== null
                ? "Показаны последние полученные данные. Автообновление повторит запрос."
                : "Данные пока не загружены. Проверьте соединение и повторите запрос."}
            </span>
            <button type="button" onClick={runsQuery.refresh}>
              Повторить запрос
            </button>
          </div>
        </div>
      )}

      {showSkeleton ? (
        <SkeletonStatCards />
      ) : (
        <div className="stat-cards">
          <StatCard
            label="Последний прогон"
            value={
              lastRun !== undefined ? (
                <StatusBadge status={lastRun.status} />
              ) : (
                "—"
              )
            }
            hint={
              lastRun !== undefined
                ? `#${lastRun.seq} · ${formatDateTime(lastRun.createdAt)}`
                : "прогонов ещё не было"
            }
          />
          <StatCard
            label="Pass-rate (10 прогонов)"
            value={
              last10.total > 0
                ? `${Math.round((last10.passed / last10.total) * 100)}%`
                : "—"
            }
            hint={
              last10.total > 0
                ? `${last10.passed}/${last10.total} тестов`
                : "недостаточно данных"
            }
            tone={
              healthFromPassRate(
                last10.total > 0
                  ? Math.round((last10.passed / last10.total) * 100)
                  : 0,
                last10.total,
              ).tone
            }
          />
          <StatCard
            label="Сценариев в каталоге"
            value={catalogQuery.data !== null ? scenarios.length : "—"}
            hint={
              catalogQuery.error !== null
                ? "каталог недоступен"
                : "ручные, кастомные и быстрые наборы"
            }
          />
          {activePackRef && (
            <StatCard
              label="Автотесты проекта"
              value={acceptanceTests ?? "—"}
              hint={
                activePackInventoryQuery.error !== null
                  ? "состав автотестов недоступен"
                  : acceptanceTests !== null
                    ? `${activePackMetadata?.title ?? activePackRef.id} · ${activePackInventory!.totals.projects} проектов · ${activePackRef.version}`
                    : "проверяю состав автотестов…"
              }
            />
          )}
          <StatCard
            label="В карантине"
            value={catalogQuery.data !== null ? quarantinedCount : "—"}
            tone={quarantinedCount > 0 ? "warn" : "default"}
          />
        </div>
      )}

      {!showSkeleton && finishedRuns.length > 0 && (
        <section
          className="panel-block dash-charts"
          data-augmented-ui="tl-clip br-clip border"
        >
          <div className="panel-block__header">
            <h2>Сводка</h2>
            <LiveDot
              updatedAt={runsQuery.updatedAt}
              intervalMs={5000}
              stalled={runsQuery.error !== null}
            />
          </div>
          <div className="dash-summary-grid">
            <div className="dash-summary-cell">
              <div className="dash-summary-cell__title">
                Pass-rate · последние {last10Runs.length} завершённых
              </div>
              <PassRateDonut counts={last10} />
            </div>
            <div className="dash-summary-cell">
              <div className="dash-summary-cell__title">
                Тренд pass-rate · {trendPoints.length} прогонов
              </div>
              <PassRateTrend points={trendPoints} />
            </div>
            <div className="dash-summary-cell dash-summary-cell--suites">
              <div className="dash-summary-cell__title">По наборам (suite)</div>
              <SuiteBreakdownBars rows={suiteRows} />
            </div>
          </div>
        </section>
      )}

      <section
        className="panel-block mission-console"
        ref={launchRef}
        tabIndex={-1}
        aria-label="Настройка нового прогона"
        data-augmented-ui="tl-clip br-clip border"
      >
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
              <IconPlus size={15} /> Новый тест
            </button>
          </div>
        </div>
        <details className="howto">
          <summary>Как это работает?</summary>
          <ol>
            <li>
              Выбери <strong>набор</strong> — что именно проверять. Число на
              карточке — реальное число acceptance-тестов, которое запустится;
              «Все автотесты» — полный состав источника автотестов.
            </li>
            <li>
              Проверь <strong>сайт для проверки</strong>: это конкретный адрес
              из активного проекта. Для live-сайта перед запуском будет
              отдельное подтверждение.
            </li>
            <li>
              Жми <strong>Запустить</strong> — прогон появится в блоке «Сейчас»,
              ход виден вживую, а по завершении — в «Журнале»; по клику —
              деталка с каждым тестом и отчётом.
            </li>
          </ol>
        </details>
        <form className="mission-form" onSubmit={(e) => void onSubmit(e)}>
          <div className="mission-form__presets">
            <span className="field-label-row mission-form__legend">
              Что запустить
              <InfoTip text="Набор выбирает реальные Playwright-проекты или сохранённую группу сценариев. Для исходных автотестов число на карточке взято из проверенного состава источника." />
            </span>
            {runnableCandidates.length > 1 && activePackRef !== null && (
              <label className="mission-form__pack-picker">
                <span className="hint">Источник автотестов</span>
                <Select
                  value={`${activePackRef.id}@${activePackRef.version}`}
                  onChange={(key) => {
                    setSelectedPackKey(key);
                    setSuiteCustom("");
                    setSuiteSelect("recommended");
                  }}
                  options={runnableCandidates.map((ref) => ({
                    value: `${ref.id}@${ref.version}`,
                    label: `${ref.id} · ${ref.version}`,
                  }))}
                  ariaLabel="Источник автотестов для запуска"
                />
              </label>
            )}
            <div className="mission-cards" data-tour="suites">
              {suitePresets.map((s) => {
                const active =
                  suiteCustom.trim() === "" && suiteSelect === s.id;
                // Immutable inventory имеет приоритет над legacy-каталогом:
                // он отражает только реально запускаемые Playwright-проекты.
                // Без исполняемого pack сохраняем честный расчёт по каталогу.
                const count =
                  inventorySuiteCount(s.id) ??
                  (catalogQuery.data !== null
                    ? suiteScenarioCount(s.id, scenarios)
                    : null);
                return (
                  <motion.button
                    type="button"
                    key={s.id}
                    className={`mission-card ${active ? "mission-card--active" : ""}`}
                    title={s.desc}
                    aria-pressed={active}
                    disabled={count === 0}
                    onClick={() => {
                      suiteManuallySelected.current = true;
                      setSuiteSelect(s.id);
                      setSuiteCustom("");
                    }}
                    whileHover={{ y: -2 }}
                    whileTap={{ scale: 0.98 }}
                  >
                    <span className="mission-card__name">{s.id}</span>
                    <span className="mission-card__title">{s.title}</span>
                    <span className="mission-card__count">
                      {count === null
                        ? ""
                        : count > 0
                          ? `${count} сцен.`
                          : "0 сцен."}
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
                      {runningGroupName === g.name
                        ? "запускаю…"
                        : `${g.scenarioIds.length} сцен.`}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="mission-form__controls">
            {activePackRef ? (
              <div>
                <span className="field-label-row">
                  Нужен один файл или тест?
                  <InfoTip text="Карточки выше запускают все автотесты или один Playwright-проект. Для одного файла или теста открой библиотеку: там виден точный состав и запуск рядом с элементом." />
                </span>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => navigate({ name: "catalog" })}
                >
                  Открыть тесты проекта →
                </button>
              </div>
            ) : (
              <label>
                <span className="field-label-row">
                  Точный набор или путь
                  <InfoTip text="Переопределяет выбор выше. Используй, если точно знаешь suite или путь к spec-файлу; обычно достаточно карточек выше." />
                </span>
                <input
                  type="text"
                  placeholder="например, web.chat-guest.smoke"
                  value={suiteCustom}
                  onChange={(e) => {
                    suiteManuallySelected.current = true;
                    setSuiteCustom(e.target.value);
                  }}
                />
              </label>
            )}
            {needsTarget ? (
              <div className="env-selector__warning" data-tour="env">
                В этом проекте пока нет сайта для проверки.{" "}
                <button
                  type="button"
                  className="link-button"
                  onClick={() => navigate({ name: "projects" })}
                >
                  Добавить цель →
                </button>
              </div>
            ) : (
              <label data-tour="env">
                <span className="field-label-row">
                  Цель
                  <InfoTip text="Конкретный сайт проекта, на котором выполняются тесты. Для живой цели платформа отдельно попросит подтверждение." />
                </span>
                <Select
                  value={
                    activeProject === null ? env : (selectedTarget?.id ?? "")
                  }
                  onChange={(value) => {
                    if (activeProject === null) {
                      setEnv(value);
                      return;
                    }
                    const target = projectTargets.find(
                      (item) => item.id === value,
                    );
                    if (target) {
                      setSelectedTargetId(target.id);
                      setEnv(target.env);
                    }
                  }}
                  options={targetOptions}
                  ariaLabel="Цель запуска"
                />
                {envWarning !== undefined && (
                  <span className="env-selector__warning">{envWarning}</span>
                )}
              </label>
            )}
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
                  аккаунт сохранён для env «{parsedAccount!.env}», а прогон — на
                  «{env}»: применится сессия для роли {parsedAccount!.role} на
                  env «{env}» (если она есть в vault), не обязательно этого
                  аккаунта
                </span>
              )}
              {activePackRef &&
                parsedAccount?.role === "user" &&
                !accountEnvMismatch && (
                  <span className="hint">
                    Выбранные аккаунт и сессия передаются в запуск. Если
                    источник выполняет свой отдельный вход, это зафиксировано в
                    его исходных автотестах.
                  </span>
                )}
            </label>
            <div className="mission-form__live-field">
              <span className="field-label-row">
                Режим
                <InfoTip text="Покажет экран браузера в реальном времени во время теста. Работает для Chromium." />
              </span>
              <Switch
                checked={live}
                onChange={setLive}
                label="👁 Смотреть вживую"
              />
            </div>
            {!browserProfilesNotReady && (
              <label>
                <span className="field-label-row">
                  Профиль браузера
                  <InfoTip text="Готовый именованный пресет «Состояния браузера» (движок/viewport/сеть/очистка) — управляется в разделе «Проекты». Не выбран — прогон идёт как обычно, без профиля." />
                </span>
                <Select
                  value={browserProfileName}
                  onChange={setBrowserProfileName}
                  options={browserProfileOptions}
                  ariaLabel="Профиль браузера"
                />
              </label>
            )}
          </div>

          <BrowserStateControls
            value={browserState}
            onChange={setBrowserState}
          />

          <div className="mission-form__launch" data-tour="launch">
            <button
              type="submit"
              className="launch-btn"
              data-augmented-ui="br-clip border"
              disabled={submitting || needsTarget || selectedPresetEmpty}
            >
              <span className="launch-btn__text">
                {submitting
                  ? "> Запускаю…"
                  : phosphor
                    ? `> Запустить ${effectiveSuite} @ ${env}`
                    : "Запустить прогон"}
              </span>
              {phosphor && (
                <span className="launch-btn__cursor" aria-hidden="true" />
              )}
            </button>
            <span className="mission-form__target hint">
              {selectedPresetEmpty ? (
                <>
                  В наборе нет сценариев. Выберите другой набор или создайте
                  тест.
                </>
              ) : needsTarget ? (
                <>сначала добавь цель сайта в проект</>
              ) : (
                <>
                  набор: <strong>{effectiveSuite}</strong> · env{" "}
                  <strong>{env}</strong> · цель{" "}
                  <strong>
                    {resolveTargetHost(activeProject, selectedTarget, env)}
                  </strong>
                </>
              )}
            </span>
          </div>
        </form>
        {submitError !== null && (
          <div className="banner banner--error" role="alert">
            Не удалось запустить: {submitError}
          </div>
        )}
      </section>

      <section
        className="panel-block"
        data-augmented-ui="tl-clip br-clip border"
      >
        <div className="panel-block__header">
          <h2>Сейчас</h2>
          <LiveDot
            updatedAt={runsQuery.updatedAt}
            intervalMs={5000}
            stalled={runsQuery.error !== null}
          />
        </div>
        <p className="help-lead">
          Что выполняется прямо сейчас и что ждёт очереди — обновляется само.
        </p>

        {showSkeleton ? (
          <SkeletonRows rows={2} cols={4} />
        ) : runsQuery.data !== null ? (
          <DashboardNow
            runs={runs}
            navigate={navigate}
            onLaunch={focusLauncher}
          />
        ) : null}
      </section>

      <section
        className="panel-block"
        data-augmented-ui="tl-clip br-clip border"
        data-tour="runs"
      >
        <div className="panel-block__header">
          <h2>Журнал</h2>
          <LiveDot
            updatedAt={runsQuery.updatedAt}
            intervalMs={5000}
            stalled={runsQuery.error !== null}
          />
        </div>
        <p className="help-lead">
          Последние 50 прогонов. Откройте прогон, чтобы посмотреть тесты, логи и
          артефакты.
        </p>

        {runs.length > 0 && (
          <div className="run-history-toolbar">
            <label className="run-history-search">
              <span className="sr-only">Поиск по журналу прогонов</span>
              <svg
                width="17"
                height="17"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                aria-hidden="true"
              >
                <circle cx="8.5" cy="8.5" r="5.5" />
                <path d="m13 13 4 4" />
              </svg>
              <input
                type="search"
                value={runSearch}
                onChange={(event) => setRunSearch(event.target.value)}
                placeholder="Номер, набор или окружение…"
              />
            </label>
            <Select
              value={runFilter}
              onChange={setRunFilter}
              ariaLabel="Статус прогонов"
              options={[
                { value: "all", label: "Все статусы" },
                { value: "active", label: "В работе и в очереди" },
                { value: "issues", label: "С ошибками" },
                { value: "passed", label: "Успешные" },
                { value: "stopped", label: "Остановленные" },
              ]}
            />
            <span className="hint run-history-count" role="status">
              {visibleRuns.length} из {runs.length}
            </span>
          </div>
        )}

        {showSkeleton && <SkeletonRows rows={6} cols={7} />}

        {!showSkeleton && runsQuery.data !== null && runs.length === 0 && (
          <div className="empty-state">
            <div className="empty-state__title">
              Здесь будет история проверок
            </div>
            <div className="empty-state__hint">
              После первого запуска здесь появятся статусы, длительность и
              подробные отчёты.
            </div>
            <button
              type="button"
              className="button-secondary"
              onClick={focusLauncher}
            >
              Настроить первый прогон
            </button>
          </div>
        )}

        {!showSkeleton && runs.length > 0 && visibleRuns.length === 0 && (
          <div className="empty-state">
            <div className="empty-state__title">Подходящих прогонов нет</div>
            <div className="empty-state__hint">
              Измените поиск или выберите другой статус.
            </div>
            <button
              type="button"
              onClick={() => {
                setRunSearch("");
                setRunFilter("all");
              }}
            >
              Сбросить фильтры
            </button>
          </div>
        )}

        {!showSkeleton && visibleRuns.length > 0 && (
          <div className="dash-feed">
            {visibleRuns.map((run) => {
              // seq у прогона — всегда число из control-plane; но защищаемся от
              // «дырявых» данных (осиротевший/частично записанный прогон): без
              // валидного seq строка не кликабельна и не ведёт в /runs/undefined.
              const hasSeq = Number.isFinite(run.seq);
              const activeLive =
                run.live === true &&
                (run.status === "running" || run.status === "queued");
              return (
                <button
                  type="button"
                  key={run.seq}
                  className="dash-feed__item"
                  disabled={!hasSeq}
                  onClick={() => {
                    if (hasSeq) navigate({ name: "run-detail", seq: run.seq });
                  }}
                  title={
                    hasSeq
                      ? scenarioTitlesTooltip(run.scenarios, scenarios)
                      : "У прогона нет номера — деталка недоступна"
                  }
                >
                  <span className="dash-feed__seq">
                    {hasSeq ? `#${run.seq}` : "—"}
                  </span>
                  <span className="dash-feed__main">
                    <StatusBadge status={run.status} />
                    <span className="dash-feed__what">
                      {describeRunWhat(run)}
                    </span>
                    <span className="dash-feed__env">{run.env}</span>
                    {activeLive && hasSeq && (
                      <span className="live-chip" aria-hidden="true">
                        👁 LIVE
                      </span>
                    )}
                  </span>
                  {run.stats !== undefined && (
                    <span className="dash-feed__bar">
                      <StackedBar
                        passed={run.stats.passed}
                        failed={run.stats.failed}
                        skipped={run.stats.skipped}
                      />
                    </span>
                  )}
                  <span className="dash-feed__meta">
                    <span>{formatDuration(runDurationMs(run))}</span>
                    <span title={formatDateTime(run.createdAt)}>
                      {formatRelativeTime(run.createdAt)}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
