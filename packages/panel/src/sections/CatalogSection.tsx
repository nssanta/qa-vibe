import { useMemo, useState } from "react";
import {
  ApiError,
  copyTestToProject,
  createRun,
  deleteCustomScenario,
  getCatalog,
  parseAccountKeyForRun,
  putCatalogOverride,
} from "../api";
import {
  copyCustomScenario,
  listCatalogGroups,
  moveScenario,
} from "../api/catalogGroups";
import { getActiveProject, listProjects } from "../api/projects";
import { suiteAccentStyle } from "../catalogAccent";
import { listScenarioGroups, type ScenarioGroup } from "../api/scenarioGroups";
import { AccountPicker } from "../components/AccountPicker";
import { ApiErrorBanner } from "../components/Banner";
import {
  CATALOG_NO_GROUP_ID,
  CatalogFolderBoard,
  catalogFolderIdOf,
} from "../components/CatalogFolderBoard";
import {
  CatalogScenarioCard,
  effectiveOverride,
  type CatalogDragHandle,
  type OverridesPatch,
} from "../components/CatalogScenarioCard";
import { confirmDialog } from "../components/ConfirmModal";
import { LiveDot } from "../components/LiveDot";
import { ScenarioGroupModal } from "../components/ScenarioGroupModal";
import { ScenarioGroupsBoard } from "../components/ScenarioGroupsBoard";
import { Select, type SelectOption } from "../components/Select";
import { SelectionBar } from "../components/SelectionBar";
import { SkeletonRows } from "../components/Skeleton";
import { ConnectedTestPackExplorer } from "../components/TestPackExplorer";
import { IconChevron } from "../components/icons";
import { pushErrorToast, pushSuccessToast } from "../components/Toast";
import {
  takeCatalogSearchIntent,
  useFetch,
  useSelectedAccount,
  useSelectedEnv,
  useSelectedSession,
  type Route,
} from "../hooks";
import {
  findSimilarScenarios,
  searchScenarios,
  type ScenarioSearchMatch,
} from "../search";
import type { CatalogOverride, ScenarioMeta } from "../types";
import "../styles/catalog-extra.css";
import "../styles/catalog-search.css";
import "../styles/scenario-groups.css";

/**
 * Единая библиотека текущего проекта. Свои редактируемые тесты и подключённые
 * immutable e2e packs намеренно разделены: legacy-каталог не маскируется под
 * актуальный acceptance inventory.
 */
export function CatalogSection({
  navigate,
}: {
  navigate: (route: Route) => void;
}): JSX.Element {
  const { data, error, loading, refresh, updatedAt } = useFetch(
    (signal) => getCatalog(signal),
    {
      intervalMs: 30000,
    },
  );
  // Начальный поиск может прийти из деталки прогона («Открыть в Каталоге →»).
  const [search, setSearch] = useState(() => takeCatalogSearchIntent());
  const [libraryTab, setLibraryTab] = useState<"own" | "packs">("own");
  const [openSuites, setOpenSuites] = useState<Set<string>>(new Set());
  const [patch, setPatch] = useState<OverridesPatch>({});
  const [archivingIds, setArchivingIds] = useState<Set<string>>(new Set());

  // ── Запуск: точечный (▶ на карточке) и массовый (плавающая панель) ─────────
  const [globalEnv] = useSelectedEnv();
  // Глобальный выбор аккаунта — один AccountPicker в шапке страницы (см. ниже),
  // без дублирования пикера на каждой строке/в плавающей панели.
  const [account] = useSelectedAccount();
  const [sessionName] = useSelectedSession();
  const parsedAccount = parseAccountKeyForRun(account);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [singleRunning, setSingleRunning] = useState<Set<string>>(new Set());
  const [bulkEnv, setBulkEnv] = useState(globalEnv);
  const [bulkPlatforms, setBulkPlatforms] = useState<Set<string>>(new Set());
  const [bulkSubmitting, setBulkSubmitting] = useState(false);

  // ── Мои папки: CRUD/DnD поверх кастомных сценариев (см. CatalogFolderBoard) ─
  //
  // /catalog-groups может ещё не быть примонтирован бэкенд-агентом — 404/501
  // трактуем как «модуль скоро появится» (groupsNotReady), НЕ как поломку.
  const groupsFetch = useFetch((signal) => listCatalogGroups(signal), {
    intervalMs: 30000,
  });
  const groupsNotReady =
    groupsFetch.error instanceof ApiError &&
    (groupsFetch.error.status === 404 || groupsFetch.error.status === 501);
  const groups = groupsFetch.data?.groups ?? [];
  const groupsOtherError = groupsNotReady ? null : groupsFetch.error;
  const [copyingIds, setCopyingIds] = useState<Set<string>>(new Set());
  const [movingIds, setMovingIds] = useState<Set<string>>(new Set());
  const [bulkMoveTarget, setBulkMoveTarget] = useState("");
  const [bulkMoving, setBulkMoving] = useState(false);
  const [bulkCopying, setBulkCopying] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);

  // ── Копирование СВОЕГО теста в другой проект (задача #33 copy-to-project) —
  // список целей: все проекты, кроме активного (тот же источник, что у
  // ProjectSwitcher: GET /projects).
  const projectsFetch = useFetch((signal) => listProjects(signal), {
    intervalMs: 30000,
  });
  const activeProjectFetch = useFetch((signal) => getActiveProject(signal), {
    intervalMs: 30000,
  });
  const activeProjectId = activeProjectFetch.data?.project?._id ?? "";
  const activeProject = activeProjectFetch.data?.project;
  const activePackRefs = (activeProject?.packRefs ?? []).filter(
    (ref) => ref.id.trim() !== "" && ref.version.trim() !== "",
  );
  const targetForEnv = (env: string) =>
    activeProjectFetch.data?.project.targets.find(
      (target) => target.env === env,
    );

  const confirmTarget = async (
    title: string,
    env: string,
  ): Promise<{ targetId?: string; safetyMode?: "confirmed" } | undefined> => {
    const target = targetForEnv(env);
    const live = target?.riskClass === "live";
    if (live) {
      const ok = await confirmDialog({
        title: "Запуск на живом сайте",
        message: `${title} будет запущен на ${target?.webUrl ?? env}. Продолжить?`,
        confirmLabel: "Подтвердить запуск",
        cancelLabel: "Отмена",
        danger: true,
      });
      if (!ok) return undefined;
    }
    return {
      ...(target ? { targetId: target.id } : {}),
      ...(live ? { safetyMode: "confirmed" as const } : {}),
    };
  };
  const copyProjectOptions: SelectOption[] = (
    projectsFetch.data?.projects ?? []
  )
    .filter((p) => p._id !== activeProjectId)
    .map((p) => ({ value: p._id, label: p.name }));
  const [copyingProjectIds, setCopyingProjectIds] = useState<Set<string>>(
    new Set(),
  );

  // ── Мои наборы: именованные запускаемые списки сценариев поверх выбранных
  // чекбоксами id (см. ScenarioGroupsBoard/ScenarioGroupModal). /groups может
  // ещё не быть примонтирован — 404/501 трактуем так же, как groupsNotReady выше.
  const scenarioGroupsFetch = useFetch((signal) => listScenarioGroups(signal), {
    intervalMs: 30000,
  });
  const scenarioGroupsNotReady =
    scenarioGroupsFetch.error instanceof ApiError &&
    (scenarioGroupsFetch.error.status === 404 ||
      scenarioGroupsFetch.error.status === 501);
  const scenarioGroups = scenarioGroupsFetch.data?.groups ?? [];
  const scenarioGroupsOtherError = scenarioGroupsNotReady
    ? null
    : scenarioGroupsFetch.error;
  const [scenarioGroupModal, setScenarioGroupModal] = useState<{
    scenarioIds: string[];
    editing?: ScenarioGroup;
  } | null>(null);
  // Имя набора, чей состав сейчас правится через чекбоксы (см. onEditGroup) — по
  // имени, не снапшотом объекта, чтобы подхватывать актуальный title/scenarioIds
  // после обновления списка наборов. «Сохранить как набор» в этом режиме
  // превращается в «Обновить набор «X»» и шлёт ТЕКУЩИЕ отметки чекбоксов, а не
  // исходный состав набора.
  const [editingGroupName, setEditingGroupName] = useState<string | null>(null);
  const editingGroup =
    scenarioGroups.find((g) => g.name === editingGroupName) ?? null;

  const scenarios = data?.scenarios ?? [];
  /** Только редактируемые тесты QA. Встроенные legacy-сценарии остаются в
   * исторических прогонах, но не смешиваются с immutable pack inventory. */
  const ownScenarios = useMemo(
    () => scenarios.filter((scenario) => scenario.kind === "custom"),
    [scenarios],
  );

  const customCount = ownScenarios.length;

  const groupOptions: SelectOption[] = useMemo(
    () => [
      { value: "", label: "Без папки" },
      ...groups
        .filter((g) => g._id !== undefined)
        .map((g) => ({ value: g._id as string, label: g.name })),
    ],
    [groups],
  );

  /** Значение фолбэк-селекта «переместить в папку» для сценария (см. CatalogScenarioCard). */
  const currentGroupValueFor = (s: ScenarioMeta): string => {
    const cid = catalogFolderIdOf(s, groups);
    return cid === CATALOG_NO_GROUP_ID ? "" : cid;
  };

  const searchQuery = search.trim();

  const baseScenarios = ownScenarios;

  // Умный поиск: непустой запрос — ранжированные fuzzy-совпадения по нескольким
  // полям с подсветкой (см. ../search). Пустой запрос — ведём себя как раньше,
  // просто список без ранжирования (папки/наборы ниже не зависят от поиска).
  const searchMatches = useMemo(
    () =>
      searchQuery === "" ? null : searchScenarios(baseScenarios, searchQuery),
    [baseScenarios, searchQuery],
  );

  const filtered =
    searchMatches !== null
      ? searchMatches.map((m) => m.scenario)
      : baseScenarios;

  /** Карта id → совпадение умного поиска (для подсветки/«совпало по» в карточке). */
  const matchById = useMemo(() => {
    const map = new Map<string, ScenarioSearchMatch>();
    if (searchMatches !== null)
      for (const m of searchMatches) map.set(m.scenario.id, m);
    return map;
  }, [searchMatches]);

  const bySuite = useMemo(() => {
    const map = new Map<string, ScenarioMeta[]>();
    for (const s of filtered) {
      for (const suite of s.suites) {
        const list = map.get(suite) ?? [];
        list.push(s);
        map.set(suite, list);
      }
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [filtered]);

  /**
   * Похожие тесты (лексически) сравниваем только между своими сценариями —
   * pack и legacy-наследие не должны подмешиваться в редактор QA.
   */
  const getSimilarFor = (s: ScenarioMeta) =>
    findSimilarScenarios(s, ownScenarios, 5);

  /** Клик по похожему тесту переводит поиск на его id. */
  const selectSimilar = (id: string): void => {
    const target = ownScenarios.find((s) => s.id === id);
    if (target === undefined) return;
    setSearch(target.id);
  };

  const quarantinedCount = ownScenarios.filter(
    (s) => effectiveOverride(s, patch).quarantined === true,
  ).length;

  const applyOverride = async (
    scenario: ScenarioMeta,
    next: Partial<CatalogOverride>,
  ): Promise<boolean> => {
    const prevPatchValue = patch[scenario.id];
    setPatch((p) => ({
      ...p,
      [scenario.id]: { ...effectiveOverride(scenario, p), ...next },
    }));
    try {
      const eff = { ...effectiveOverride(scenario, patch), ...next };
      await putCatalogOverride(scenario.id, {
        enabled: eff.enabled,
        quarantined: eff.quarantined,
        note: eff.note,
        updatedBy: "panel",
      });
      return true;
    } catch (err) {
      // откат оптимистичного изменения
      setPatch((p) => ({ ...p, [scenario.id]: prevPatchValue ?? {} }));
      pushErrorToast(
        `Не сохранено (${scenario.id}): ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  };

  const toggleSuite = (suite: string): void => {
    setOpenSuites((prev) => {
      const next = new Set(prev);
      if (next.has(suite)) next.delete(suite);
      else next.add(suite);
      return next;
    });
  };

  const toggleSelected = (id: string): void => {
    if (scenarios.find((scenario) => scenario.id === id)?.kind === "manual") {
      pushErrorToast("Ручные проверки нельзя добавить в автоматический прогон");
      return;
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleBulkPlatform = (p: string): void => {
    setBulkPlatforms((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });
  };

  /** Запустить один сценарий (кнопка ▶ на карточке) — env берётся из глобального селектора. */
  const runSingle = async (scenario: ScenarioMeta): Promise<void> => {
    if (scenario.kind === "manual") {
      pushErrorToast(
        "Это ручная проверка: раскрой карточку и выполни пункты самостоятельно",
      );
      return;
    }
    const target = await confirmTarget(`Тест «${scenario.title}»`, globalEnv);
    if (!target) return;
    setSingleRunning((prev) => new Set(prev).add(scenario.id));
    try {
      const res = await createRun({
        env: globalEnv,
        ...target,
        scenarios: [scenario.id],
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
        `Прогон #${res.seq} (${scenario.title}) поставлен в очередь — открыть →`,
        () => navigate({ name: "run-detail", seq: res.seq }),
      );
    } catch (err) {
      pushErrorToast(
        `Не удалось запустить ${scenario.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setSingleRunning((prev) => {
        const next = new Set(prev);
        next.delete(scenario.id);
        return next;
      });
    }
  };

  /** Архивировать кастомный сценарий (мягкое удаление, с подтверждением). */
  const archiveCustom = async (scenario: ScenarioMeta): Promise<void> => {
    const ok = await confirmDialog({
      title: `Убрать тест «${scenario.title}» из каталога?`,
      message:
        "Он уйдёт в архив: история прогонов сохранится, но запускать его будет нельзя. Позже можно создать заново.",
      confirmLabel: "В архив",
      cancelLabel: "Отмена",
      danger: true,
    });
    if (!ok) return;
    setArchivingIds((prev) => new Set(prev).add(scenario.id));
    try {
      await deleteCustomScenario(scenario.id);
      pushSuccessToast(`Тест «${scenario.title}» отправлен в архив`);
      refresh();
    } catch (err) {
      pushErrorToast(
        `Не удалось архивировать: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setArchivingIds((prev) => {
        const next = new Set(prev);
        next.delete(scenario.id);
        return next;
      });
    }
  };

  /** Копировать свой сценарий в новую редактируемую копию рядом. */
  const copyScenario = async (scenario: ScenarioMeta): Promise<void> => {
    setCopyingIds((prev) => new Set(prev).add(scenario.id));
    try {
      const res = await copyCustomScenario(scenario.id);
      pushSuccessToast(`Копия «${res.scenario.title}» создана`, () =>
        setSearch(res.scenario.title),
      );
      refresh();
    } catch (err) {
      pushErrorToast(
        `Не удалось скопировать «${scenario.title}»: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setCopyingIds((prev) => {
        const next = new Set(prev);
        next.delete(scenario.id);
        return next;
      });
    }
  };

  /**
   * Скопировать СВОЙ тест в ДРУГОЙ проект (задача #33 copy-to-project) — в
   * отличие от copyScenario выше, это ДОПОЛНИТЕЛЬНОЕ действие: копия появляется
   * в целевом проекте, исходный тест остаётся на месте (не убираем и не
   * перемещаем). Работает только для custom.* сценариев (см. CatalogFolderBoard
   * — туда попадают только они).
   */
  const copyTestToOtherProject = async (
    scenario: ScenarioMeta,
    toProjectId: string,
  ): Promise<void> => {
    setCopyingProjectIds((prev) => new Set(prev).add(scenario.id));
    try {
      const res = await copyTestToProject(scenario.id, toProjectId);
      pushSuccessToast(
        `«${scenario.title}» скопирован в проект как «${res.scenario.title}»`,
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        pushErrorToast("Тест или целевой проект не найден");
      } else {
        pushErrorToast(
          `Не удалось скопировать «${scenario.title}»: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } finally {
      setCopyingProjectIds((prev) => {
        const next = new Set(prev);
        next.delete(scenario.id);
        return next;
      });
    }
  };

  /** Переместить кастомный сценарий в папку (null — «Без папки») — DnD и фолбэк-селект ведут сюда. */
  const moveScenarioToGroup = async (
    scenario: ScenarioMeta,
    groupId: string | null,
  ): Promise<void> => {
    setMovingIds((prev) => new Set(prev).add(scenario.id));
    try {
      await moveScenario({ scenarioId: scenario.id, groupId });
      pushSuccessToast(
        groupId === null
          ? `«${scenario.title}» — без папки`
          : `«${scenario.title}» перемещён`,
      );
      refresh();
    } catch (err) {
      pushErrorToast(
        `Не удалось переместить «${scenario.title}»: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setMovingIds((prev) => {
        const next = new Set(prev);
        next.delete(scenario.id);
        return next;
      });
    }
  };

  /** Массово переместить выбранные (чекбоксами) свои тесты в папку bulkMoveTarget. */
  const runBulkMove = async (): Promise<void> => {
    const ids = Array.from(selectedIds).filter(
      (id) => ownScenarios.some((s) => s.id === id),
    );
    if (ids.length === 0) return;
    setBulkMoving(true);
    const targetGroupId = bulkMoveTarget === "" ? null : bulkMoveTarget;
    try {
      await Promise.all(
        ids.map((id) =>
          moveScenario({ scenarioId: id, groupId: targetGroupId }),
        ),
      );
      pushSuccessToast(`Перемещено тестов: ${ids.length}`);
      setSelectedIds(new Set());
      refresh();
    } catch (err) {
      pushErrorToast(
        `Не удалось переместить часть тестов: ${err instanceof Error ? err.message : String(err)}`,
      );
      refresh();
    } finally {
      setBulkMoving(false);
    }
  };

  /** Массово скопировать выбранные (чекбоксами) свои тесты — по одному через copyCustomScenario. */
  const runBulkCopy = async (): Promise<void> => {
    const ids = Array.from(selectedIds).filter(
      (id) => ownScenarios.some((s) => s.id === id),
    );
    if (ids.length === 0) return;
    setBulkCopying(true);
    try {
      await Promise.all(ids.map((id) => copyCustomScenario(id)));
      pushSuccessToast(`Скопировано тестов: ${ids.length}`);
      setSelectedIds(new Set());
      refresh();
    } catch (err) {
      pushErrorToast(
        `Не удалось скопировать часть тестов: ${err instanceof Error ? err.message : String(err)}`,
      );
      refresh();
    } finally {
      setBulkCopying(false);
    }
  };

  /** Массово архивировать (мягко удалить) выбранные свои тесты — с одним подтверждением на всю пачку. */
  const runBulkDelete = async (): Promise<void> => {
    const ids = Array.from(selectedIds).filter(
      (id) => ownScenarios.some((s) => s.id === id),
    );
    if (ids.length === 0) return;
    const ok = await confirmDialog({
      title: `Убрать ${ids.length} тест(ов) из каталога?`,
      message:
        "Они уйдут в архив: история прогонов сохранится, но запускать их будет нельзя. Позже можно создать заново.",
      confirmLabel: "В архив",
      cancelLabel: "Отмена",
      danger: true,
    });
    if (!ok) return;
    setBulkDeleting(true);
    try {
      await Promise.all(ids.map((id) => deleteCustomScenario(id)));
      pushSuccessToast(`Отправлено в архив: ${ids.length}`);
      setSelectedIds(new Set());
      refresh();
    } catch (err) {
      pushErrorToast(
        `Не удалось архивировать часть тестов: ${err instanceof Error ? err.message : String(err)}`,
      );
      refresh();
    } finally {
      setBulkDeleting(false);
    }
  };

  /** Запустить набор выбранных чекбоксами сценариев (плавающая панель). */
  const runBulk = async (): Promise<void> => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    const target = await confirmTarget(
      `Набор из ${ids.length} тестов`,
      bulkEnv,
    );
    if (!target) return;
    setBulkSubmitting(true);
    try {
      const res = await createRun({
        env: bulkEnv,
        ...target,
        scenarios: ids,
        platforms:
          bulkPlatforms.size > 0
            ? Array.from(bulkPlatforms).join(",")
            : undefined,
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
        `Прогон #${res.seq} (${ids.length} сценариев) поставлен в очередь — открыть →`,
        () => navigate({ name: "run-detail", seq: res.seq }),
      );
      setSelectedIds(new Set());
    } catch (err) {
      pushErrorToast(
        `Не удалось запустить набор: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setBulkSubmitting(false);
    }
  };

  /** Единая точка рендера карточки сценария — используется и в аккордеонах suite, и в «Моих папках». */
  const renderScenarioCard = (
    s: ScenarioMeta,
    dragHandle?: CatalogDragHandle,
  ): JSX.Element => (
    <CatalogScenarioCard
      key={s.id}
      scenario={s}
      patch={patch}
      selected={selectedIds.has(s.id)}
      running={singleRunning.has(s.id)}
      archiving={archivingIds.has(s.id)}
      copying={copyingIds.has(s.id)}
      moving={movingIds.has(s.id)}
      groupsReady={!groupsNotReady}
      groupOptions={groupOptions}
      currentGroupValue={currentGroupValueFor(s)}
      onToggle={(field, value) => void applyOverride(s, { [field]: value })}
      onNoteSave={(note) => {
        void applyOverride(s, { note }).then((ok) => {
          if (ok) pushSuccessToast(`Заметка для ${s.id} сохранена`);
        });
      }}
      onToggleSelected={() => toggleSelected(s.id)}
      onRunSingle={() => void runSingle(s)}
      onEdit={() => navigate({ name: "create", editId: s.id })}
      onArchive={() => void archiveCustom(s)}
      onCopy={() => void copyScenario(s)}
      onMoveToGroup={(groupId) => void moveScenarioToGroup(s, groupId)}
      dragHandle={dragHandle}
      searchMatch={matchById.get(s.id)}
      getSimilar={getSimilarFor}
      onSelectSimilar={selectSimilar}
    />
  );

  const selectedCustomCount = useMemo(
    () =>
      Array.from(selectedIds).filter((id) => ownScenarios.some((s) => s.id === id))
        .length,
    [selectedIds, ownScenarios],
  );

  return (
    <div className="page">
      <section
        className="panel-block"
        data-augmented-ui="tl-clip br-clip border"
      >
        <div className="panel-block__header">
          <h2>Библиотека тестов</h2>
          <div className="panel-block__header-actions">
            {activeProjectFetch.data?.project.name !== undefined && (
              <span className="hint">
                проект «{activeProjectFetch.data.project.name}»
              </span>
            )}
            <span className="hint">
              {libraryTab === "own" && data !== null
                ? `${filtered.length} из ${customCount} своих`
                : libraryTab === "packs"
                  ? `${activePackRefs.length} подключённых pack`
                  : ""}
              {libraryTab === "own" && quarantinedCount > 0
                ? ` · ${quarantinedCount} в карантине`
                : ""}
            </span>
            <LiveDot
              updatedAt={updatedAt}
              intervalMs={30000}
              stalled={error !== null}
            />
            <button
              type="button"
              className="new-test-btn"
              onClick={() => navigate({ name: "create" })}
              title="Создать новый тест по описанию словами (с помощью ИИ) или вручную"
            >
              ➕ Новый тест
            </button>
          </div>
        </div>

        <p className="catalog__intro hint">
          Сначала выбери, с чем работаешь: свои редактируемые тесты QA или
          подключённый неизменяемый e2e-набор. Это разные источники, поэтому
          они не смешиваются в одном списке.
        </p>

        <div className="section-tabs" role="tablist" aria-label="Источник тестов">
          <button
            type="button"
            role="tab"
            aria-selected={libraryTab === "own"}
            className={libraryTab === "own" ? "section-tabs__tab section-tabs__tab--active" : "section-tabs__tab"}
            onClick={() => setLibraryTab("own")}
          >
            Мои тесты ({customCount})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={libraryTab === "packs"}
            className={libraryTab === "packs" ? "section-tabs__tab section-tabs__tab--active" : "section-tabs__tab"}
            onClick={() => setLibraryTab("packs")}
          >
            Подключённые packs ({activePackRefs.length})
          </button>
        </div>

        {libraryTab === "own" && (
          <>
        <div className="filters">
          <label>
            Поиск
            <input
              type="text"
              placeholder="id, заголовок, описание, тег, проверка…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <label>
            Запускать под
            <AccountPicker ariaLabel="Аккаунт запуска (точечный и массовый)" />
          </label>
          <span className="catalog-filter-chip catalog-filter-chip--active" title="В этой вкладке видны только тесты, которые QA может править">
            Мои редактируемые тесты ({customCount})
          </span>
          <button className="link-button" onClick={refresh}>
            обновить
          </button>
        </div>

        {error !== null && <ApiErrorBanner error={error} />}
        {loading && data === null && <SkeletonRows rows={8} cols={1} />}
        {data !== null &&
          (searchMatches !== null
            ? searchMatches.length === 0
            : bySuite.length === 0) && (
            <div className="empty-state">
              <div className="empty-state__title">
                {customCount === 0
                  ? "▸ Своих тестов пока нет"
                  : "▸ Ничего не найдено"}
              </div>
              <div className="empty-state__hint">
                {customCount === 0 ? (
                  <>
                    Это нормально для нового проекта без подключённого test
                    pack-а.{" "}
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => navigate({ name: "create" })}
                    >
                      Создать тест
                    </button>
                    {" или "}
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => navigate({ name: "gallery" })}
                    >
                      выбрать шаблон
                    </button>
                    .
                  </>
                ) : (
                  `По запросу «${searchQuery}» совпадений нет (даже с учётом опечаток) — попробуй короче или по-другому. Очисти поиск, чтобы увидеть все наборы.`
                )}
              </div>
            </div>
          )}

        {/* Умный поиск активен — плоский список по релевантности (вместо папок по suite),
            см. searchScenarios в ../search. Пустой запрос — обычные аккордеоны, как раньше. */}
        {searchMatches !== null ? (
          <div className="search-results">
            <div className="search-results__hint hint">
              Умный поиск: опечатко-устойчиво, по
              id/заголовку/описанию/suite/тегам/шагам/проверкам — от самого
              релевантного.
            </div>
            {searchMatches.map((m) => renderScenarioCard(m.scenario))}
          </div>
        ) : (
          <div className="suite-accordions">
            {bySuite.map(([suite, list]) => {
              const isOpen = openSuites.has(suite);
              const quarantinedInSuite = list.filter(
                (s) => effectiveOverride(s, patch).quarantined === true,
              ).length;
              return (
                <div
                  className="suite-accordion"
                  key={suite}
                  style={suiteAccentStyle(suite)}
                >
                  <button
                    className="suite-accordion__header"
                    onClick={() => toggleSuite(suite)}
                  >
                    <IconChevron open={isOpen} />
                    <span className="cat-accent-dot" aria-hidden="true" />
                    <strong>{suite}</strong>
                    <span className="hint">
                      {list.length} сценариев
                      {quarantinedInSuite > 0
                        ? `, ${quarantinedInSuite} в карантине`
                        : ""}
                    </span>
                  </button>
                  {isOpen && (
                    <div className="scenario-list">
                      {list.map((s) => renderScenarioCard(s))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
          </>
        )}

        {libraryTab === "packs" &&
          (activePackRefs.length === 0 ? (
            <div className="empty-state">
              <div className="empty-state__title">▸ Подключённых test pack пока нет</div>
              <div className="empty-state__hint">
                Новый проект начинает с пустого списка: добавь собственные тесты
                или подключи versioned e2e-pack в настройках проекта.
              </div>
            </div>
          ) : (
            <div className="test-pack-explorer-list">
              {activePackRefs.map((packRef) => (
                <ConnectedTestPackExplorer
                  key={`${packRef.id}@${packRef.version}`}
                  packRef={packRef}
                  env={globalEnv}
                  target={targetForEnv(globalEnv) ?? null}
                  accountKey={account}
                  sessionName={sessionName}
                  navigate={navigate}
                />
              ))}
            </div>
          ))}
      </section>

      {libraryTab === "own" && (
        <>
      <CatalogFolderBoard
        scenarios={ownScenarios}
        groups={groups}
        groupsLoading={groupsFetch.loading}
        groupsNotReady={groupsNotReady}
        groupsOtherError={groupsOtherError}
        refreshGroups={groupsFetch.refresh}
        patch={patch}
        groupOptions={groupOptions}
        selectedIds={selectedIds}
        onToggleSelected={toggleSelected}
        runningIds={singleRunning}
        onRunSingle={(s) => void runSingle(s)}
        onEdit={(s) => navigate({ name: "create", editId: s.id })}
        archivingIds={archivingIds}
        onArchive={(s) => void archiveCustom(s)}
        copyingIds={copyingIds}
        onCopy={(s) => void copyScenario(s)}
        copyProjectOptions={copyProjectOptions}
        copyingProjectIds={copyingProjectIds}
        onCopyToProject={(s, toProjectId) =>
          void copyTestToOtherProject(s, toProjectId)
        }
        movingIds={movingIds}
        onMoveToGroup={(s, groupId) => void moveScenarioToGroup(s, groupId)}
        navigate={navigate}
      />

      <ScenarioGroupsBoard
        groups={scenarioGroups}
        groupsLoading={scenarioGroupsFetch.loading}
        groupsNotReady={scenarioGroupsNotReady}
        groupsOtherError={scenarioGroupsOtherError}
        refreshGroups={scenarioGroupsFetch.refresh}
        selectedCount={selectedIds.size}
        editingGroup={editingGroup}
        onSaveSelectedAsGroup={() =>
          setScenarioGroupModal({
            scenarioIds: Array.from(selectedIds),
            editing: editingGroup ?? undefined,
          })
        }
        onEditGroup={(group) => {
          setSelectedIds(new Set(group.scenarioIds));
          setEditingGroupName(group.name);
          pushSuccessToast(
            `Чекбоксы предзаполнены составом набора «${group.title}» — поправь и «Обновить набор»`,
          );
        }}
        onCancelEdit={() => setEditingGroupName(null)}
        scenarios={ownScenarios}
        env={globalEnv}
        accountId={parsedAccount?.accountId}
        role={parsedAccount?.role}
        sessionName={sessionName !== "" ? sessionName : undefined}
        navigate={navigate}
      />

      {scenarioGroupModal !== null && (
        <ScenarioGroupModal
          scenarioIds={scenarioGroupModal.scenarioIds}
          editing={scenarioGroupModal.editing}
          onClose={() => setScenarioGroupModal(null)}
          onSaved={() => {
            scenarioGroupsFetch.refresh();
            setEditingGroupName(null);
            setSelectedIds(new Set());
          }}
        />
      )}

      {/* Массовые действия над своими тестами (переместить/скопировать/архивировать) —
          «Запустить выбранные» уже даёт плавающая SelectionBar ниже (работает для
          ЛЮБЫХ отмеченных, не только своих), дублировать её здесь незачем. */}
      {selectedIds.size > 0 && !groupsNotReady && selectedCustomCount > 0 && (
        <div className="catalog-bulk-actions-bar">
          <span className="hint">
            Выбрано {selectedCustomCount} свои
            {selectedCustomCount === 1 ? "й" : "х"} тест(ов):
          </span>
          <span className="catalog-bulk-actions-bar__group">
            <Select
              value={bulkMoveTarget}
              onChange={setBulkMoveTarget}
              options={groupOptions}
              ariaLabel="Папка для массового перемещения"
              placement="up"
            />
            <button
              type="button"
              className="btn-sm"
              disabled={bulkMoving}
              onClick={() => void runBulkMove()}
            >
              {bulkMoving ? "Перемещаю…" : "Переместить"}
            </button>
          </span>
          <button
            type="button"
            className="btn-sm"
            disabled={bulkCopying}
            onClick={() => void runBulkCopy()}
          >
            {bulkCopying ? "Копирую…" : "⧉ Копировать"}
          </button>
          <button
            type="button"
            className="btn-sm btn-sm--danger"
            disabled={bulkDeleting}
            onClick={() => void runBulkDelete()}
          >
            {bulkDeleting ? "Архивирую…" : "🗑 Удалить"}
          </button>
        </div>
      )}

      {selectedIds.size > 0 && (
        <SelectionBar
          count={selectedIds.size}
          env={bulkEnv}
          onEnvChange={setBulkEnv}
          platforms={bulkPlatforms}
          onTogglePlatform={toggleBulkPlatform}
          submitting={bulkSubmitting}
          onRun={() => void runBulk()}
          onClear={() => setSelectedIds(new Set())}
        />
      )}
        </>
      )}
    </div>
  );
}
