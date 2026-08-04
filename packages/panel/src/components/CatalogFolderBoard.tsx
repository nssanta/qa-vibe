import { useMemo, useRef, useState } from "react";
import {
  createCatalogGroup,
  deleteCatalogGroup,
  renameCatalogGroup,
  type CatalogGroup,
} from "../api/catalogGroups";
import {
  isKnownCatalogCategory,
  MY_FOLDERS_ACCENT_STYLE,
  suiteAccentStyle,
} from "../catalogAccent";
import {
  setCatalogCreateFolderIntent,
  useCatalogDensity,
  type Route,
} from "../hooks";
import type { ScenarioMeta } from "../types";
import { ApiErrorBanner, Banner } from "./Banner";
import { CatalogScenarioRow } from "./CatalogScenarioRow";
import type { OverridesPatch } from "./CatalogScenarioCard";
import { confirmDialog } from "./ConfirmModal";
import { IconChevron, IconPlus } from "./icons";
import type { SelectOption } from "./Select";
import { pushErrorToast, pushSuccessToast } from "./Toast";
import "../styles/catalog-extra.css";

/**
 * «Мои папки» — плотный список своих (custom) тестов по папкам: CRUD папок +
 * сворачиваемые секции + переключатель плотности + перемещение drag&drop
 * (нативный HTML5, без библиотек) ИЛИ через меню «Переместить». Встроенные
 * (kind != "custom") сюда не попадают — их можно только «скопировать как
 * свой» (кнопка на карточке в аккордеонах suite, см. CatalogSection).
 *
 * Раньше здесь были громоздкие карточки (CatalogScenarioCard) в сетке —
 * при 30-50 тестах и 5-15 папках это становилось нечитаемым. Теперь тело
 * рендерит СВОЙ компактный ряд (CatalogScenarioRow), а вся бизнес-логика
 * (запуск/правка/архив/копирование/перемещение) по-прежнему у родителя
 * (CatalogSection) — сюда приходят только колбэки и id-множества busy-стейта.
 */

/** Идентификатор виртуальной папки «без своей папки» (дефолт «custom» на бэке). */
const NONE_ID = "__none__";

/** К какой папке (containerId) относится кастомный сценарий — по первому совпавшему suite. */
function folderIdOf(scenario: ScenarioMeta, groups: CatalogGroup[]): string {
  for (const suite of scenario.suites) {
    const match = groups.find((g) => g.name === suite);
    if (match?._id !== undefined) return match._id;
  }
  return NONE_ID;
}

/** Найти id папки по value фолбэк-селекта (см. CatalogSection) — используется снаружи тоже. */
export { NONE_ID as CATALOG_NO_GROUP_ID, folderIdOf as catalogFolderIdOf };

/** Собрать текстовое сообщение из произвольной ошибки (единообразно с остальной панелью). */
function describeErr(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ── Persist «какие папки развёрнуты» — localStorage, полный набор открытых id ─
//
// Дефолт (пока пользователь ни разу не трогал сворачивание): «Без папки»
// открыта всегда; остальные — открыты, если папок немного (иначе с 5-15
// папками страница снова превращается в простыню). Как только пользователь
// свернул/развернул хоть одну секцию — материализуем ПОЛНЫЙ набор открытых
// id (по тому же дефолтному правилу) и с этого момента храним точное
// состояние каждой папки, а не разницу с дефолтом.

const FOLDER_OPEN_KEY = "qa-catalog-folder-open";
/** Порог «немного папок» — включая «Без папки» (т.е. до 3 своих папок). */
const FEW_FOLDERS_THRESHOLD = 4;

function readStoredOpenFolders(): Set<string> | null {
  try {
    const raw = window.localStorage.getItem(FOLDER_OPEN_KEY);
    if (raw === null) return null;
    const arr: unknown = JSON.parse(raw);
    if (!Array.isArray(arr)) return null;
    return new Set(arr.filter((x): x is string => typeof x === "string"));
  } catch {
    return null;
  }
}

function writeStoredOpenFolders(ids: Set<string>): void {
  try {
    window.localStorage.setItem(
      FOLDER_OPEN_KEY,
      JSON.stringify(Array.from(ids)),
    );
  } catch {
    /* localStorage может быть недоступен — просто не переживёт перезагрузку страницы */
  }
}

export function CatalogFolderBoard({
  scenarios,
  groups,
  groupsLoading,
  groupsNotReady,
  groupsOtherError,
  refreshGroups,
  patch,
  groupOptions,
  selectedIds,
  onToggleSelected,
  runningIds,
  onRunSingle,
  onEdit,
  archivingIds,
  onArchive,
  copyingIds,
  onCopy,
  copyProjectOptions,
  copyingProjectIds,
  onCopyToProject,
  movingIds,
  onMoveToGroup,
  navigate,
}: {
  scenarios: ScenarioMeta[];
  groups: CatalogGroup[];
  groupsLoading: boolean;
  /** Бэк ещё не примонтировал /catalog-groups (404/501) — прячем CRUD/DnD, показываем заметку. */
  groupsNotReady: boolean;
  /** Прочая (не 404/501) ошибка загрузки папок — показываем баннером, не ломая остальной каталог. */
  groupsOtherError: unknown;
  refreshGroups: () => void;
  /** Локальные оптимистичные правки override (enabled/quarantined) — для бейджей строки. */
  patch: OverridesPatch;
  /** Опции меню «Переместить» (первая — «Без папки», см. CatalogSection). */
  groupOptions: SelectOption[];
  selectedIds: ReadonlySet<string>;
  onToggleSelected: (id: string) => void;
  /** Id сценариев, для которых сейчас летит точечный запуск. */
  runningIds: ReadonlySet<string>;
  onRunSingle: (scenario: ScenarioMeta) => void;
  onEdit: (scenario: ScenarioMeta) => void;
  /** Id сценариев, для которых сейчас летит архивирование. */
  archivingIds: ReadonlySet<string>;
  onArchive: (scenario: ScenarioMeta) => void;
  /** Id сценариев, для которых сейчас летит copyCustomScenario. */
  copyingIds: ReadonlySet<string>;
  onCopy: (scenario: ScenarioMeta) => void;
  /** Опции целевых проектов (кроме активного) — задача #33 copy-to-project. */
  copyProjectOptions: SelectOption[];
  /** Id сценариев, для которых сейчас летит copyTestToProject. */
  copyingProjectIds: ReadonlySet<string>;
  onCopyToProject: (scenario: ScenarioMeta, toProjectId: string) => void;
  /** Id сценариев, для которых сейчас летит moveScenario (блокируем повторное перемещение). */
  movingIds: ReadonlySet<string>;
  onMoveToGroup: (scenario: ScenarioMeta, groupId: string | null) => void;
  navigate: (route: Route) => void;
}): JSX.Element | null {
  const customScenarios = useMemo(
    () => scenarios.filter((s) => s.kind === "custom"),
    [scenarios],
  );

  // ── Плотность строк (комфортный/компактный) — persist в localStorage ────────
  const [density, setDensity] = useCatalogDensity();

  // ── CRUD папок ────────────────────────────────────────────────────────────
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newNote, setNewNote] = useState("");
  const [groupBusy, setGroupBusy] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameName, setRenameName] = useState("");
  const [renameNote, setRenameNote] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const startRename = (group: CatalogGroup): void => {
    if (group._id === undefined) return;
    setRenamingId(group._id);
    setRenameName(group.name);
    setRenameNote(group.note ?? "");
  };

  const submitCreate = async (): Promise<void> => {
    const name = newName.trim();
    if (name === "") return;
    setGroupBusy(true);
    try {
      await createCatalogGroup({
        name,
        note: newNote.trim() !== "" ? newNote.trim() : undefined,
      });
      setNewName("");
      setNewNote("");
      setCreating(false);
      refreshGroups();
      pushSuccessToast(`Папка «${name}» создана`);
    } catch (err) {
      pushErrorToast(`Не удалось создать папку: ${describeErr(err)}`);
    } finally {
      setGroupBusy(false);
    }
  };

  const submitRename = async (group: CatalogGroup): Promise<void> => {
    const name = renameName.trim();
    if (name === "" || group._id === undefined) return;
    setGroupBusy(true);
    try {
      await renameCatalogGroup(group._id, {
        name,
        note: renameNote.trim() !== "" ? renameNote.trim() : undefined,
      });
      setRenamingId(null);
      refreshGroups();
      pushSuccessToast(`Папка переименована в «${name}»`);
    } catch (err) {
      pushErrorToast(`Не удалось переименовать папку: ${describeErr(err)}`);
    } finally {
      setGroupBusy(false);
    }
  };

  const removeGroup = async (group: CatalogGroup): Promise<void> => {
    if (group._id === undefined) return;
    const inside = customScenarios.filter(
      (s) => folderIdOf(s, groups) === group._id,
    ).length;
    const ok = await confirmDialog({
      title: `Удалить папку «${group.name}»?`,
      message:
        inside > 0
          ? `В ней ${inside} тест(ов) — они не удалятся, а перейдут в «Без папки».`
          : "Папка пуста — тесты не пострадают.",
      confirmLabel: "Удалить папку",
      cancelLabel: "Отмена",
      danger: true,
    });
    if (!ok) return;
    setDeletingId(group._id);
    try {
      await deleteCatalogGroup(group._id);
      refreshGroups();
      pushSuccessToast(`Папка «${group.name}» удалена`);
    } catch (err) {
      pushErrorToast(`Не удалось удалить папку: ${describeErr(err)}`);
    } finally {
      setDeletingId(null);
    }
  };

  // ── Раскладка по папкам ──────────────────────────────────────────────────
  const byContainer = useMemo(() => {
    const map = new Map<string, ScenarioMeta[]>();
    map.set(NONE_ID, []);
    for (const g of groups) if (g._id !== undefined) map.set(g._id, []);
    for (const s of customScenarios) {
      const cid = folderIdOf(s, groups);
      const list = map.get(cid);
      if (list !== undefined) list.push(s);
      else map.get(NONE_ID)?.push(s);
    }
    return map;
  }, [customScenarios, groups]);

  const containers = useMemo(
    () => [
      { id: NONE_ID, group: undefined as CatalogGroup | undefined },
      ...groups
        .filter((g) => g._id !== undefined)
        .map((g) => ({ id: g._id as string, group: g })),
    ],
    [groups],
  );

  // ── Сворачивание секций — persist в localStorage (см. блок над компонентом) ─
  const [openOverride, setOpenOverride] = useState<Set<string> | null>(() =>
    readStoredOpenFolders(),
  );

  const defaultOpen = (id: string): boolean =>
    id === NONE_ID || containers.length < FEW_FOLDERS_THRESHOLD;

  const isOpen = (id: string): boolean =>
    openOverride !== null ? openOverride.has(id) : defaultOpen(id);

  const toggleOpen = (id: string): void => {
    setOpenOverride((prev) => {
      // Первый тоггл — материализуем ПОЛНЫЙ дефолтный набор (не теряем визуальное
      // состояние остальных секций), дальше уже храним точный набор открытых.
      const base =
        prev ?? new Set(containers.map((c) => c.id).filter(defaultOpen));
      const next = new Set(base);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      writeStoredOpenFolders(next);
      return next;
    });
  };

  // ── Нативный HTML5 DnD (без библиотек) — перетаскивание строки на шапку папки ─
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const dragCounters = useRef<Map<string, number>>(new Map());

  const handleRowDragStart = (scenario: ScenarioMeta) => (): void => {
    setDraggingId(scenario.id);
  };

  const handleRowDragEnd = (): void => {
    setDraggingId(null);
    setDragOverId(null);
    dragCounters.current.clear();
  };

  const handleHeaderDragOver = (e: React.DragEvent<HTMLElement>): void => {
    // dragover обязан вызывать preventDefault, иначе браузер не разрешит drop
    // (нативный HTML5 DnD) — поведение не зависит от конкретной папки.
    if (draggingId === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  };

  const handleHeaderDragEnter =
    (containerId: string) =>
    (e: React.DragEvent<HTMLElement>): void => {
      if (draggingId === null) return;
      e.preventDefault();
      const n = (dragCounters.current.get(containerId) ?? 0) + 1;
      dragCounters.current.set(containerId, n);
      setDragOverId(containerId);
    };

  const handleHeaderDragLeave = (containerId: string) => (): void => {
    const n = Math.max(0, (dragCounters.current.get(containerId) ?? 0) - 1);
    dragCounters.current.set(containerId, n);
    if (n === 0) setDragOverId((cur) => (cur === containerId ? null : cur));
  };

  const handleHeaderDrop =
    (containerId: string) =>
    (e: React.DragEvent<HTMLElement>): void => {
      e.preventDefault();
      dragCounters.current.set(containerId, 0);
      setDragOverId(null);
      const scenarioId = e.dataTransfer.getData("text/plain");
      setDraggingId(null);
      if (scenarioId === "") return;
      const scenario = customScenarios.find((s) => s.id === scenarioId);
      if (scenario === undefined) return;
      const currentContainer = folderIdOf(scenario, groups);
      if (currentContainer === containerId) return;
      onMoveToGroup(scenario, containerId === NONE_ID ? null : containerId);
    };

  return (
    <section
      className="panel-block catalog-folders"
      data-augmented-ui="tl-clip br-clip border"
      style={MY_FOLDERS_ACCENT_STYLE}
    >
      <div className="panel-block__header">
        <h2>Папки моих тестов</h2>
        <div className="panel-block__header-actions">
          <span className="hint">{customScenarios.length} своих тестов</span>
          {!groupsNotReady && (
            <div
              className="catalog-density-toggle"
              role="group"
              aria-label="Плотность списка"
            >
              <button
                type="button"
                className={
                  "catalog-density-toggle__btn" +
                  (density === "comfortable" ? " is-active" : "")
                }
                onClick={() => setDensity("comfortable")}
                title="Комфортный — строки повыше, удобнее целиться мышью"
              >
                комфортный
              </button>
              <button
                type="button"
                className={
                  "catalog-density-toggle__btn" +
                  (density === "compact" ? " is-active" : "")
                }
                onClick={() => setDensity("compact")}
                title="Компактный — строки поуже, больше тестов на экране"
              >
                компактный
              </button>
            </div>
          )}
          {!groupsNotReady && (
            <button
              type="button"
              className="btn-sm"
              onClick={() => setCreating((v) => !v)}
              title="Завести новую папку для своих тестов"
            >
              {creating ? "отмена" : "+ Новая папка"}
            </button>
          )}
        </div>
      </div>

      <p className="catalog-folders__intro hint">
        Только свои редактируемые тесты этого проекта. Шаблоны и тесты
        из исходного репозитория сначала скопируй как свои.
      </p>

      {groupsNotReady && (
        <Banner kind="info">
          Папки каталога скоро появятся — модуль ещё не подключён на бэкенде.
          Остальной каталог (аккордеоны, запуск, оверрайды) работает как обычно.
        </Banner>
      )}
      {!groupsNotReady &&
        groupsOtherError !== null &&
        groupsOtherError !== undefined && (
          <ApiErrorBanner error={groupsOtherError} />
        )}

      {!groupsNotReady && creating && (
        <div className="catalog-folder-create">
          <input
            type="text"
            placeholder="Название папки"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            autoFocus
          />
          <input
            type="text"
            placeholder="Заметка (необязательно)"
            value={newNote}
            onChange={(e) => setNewNote(e.target.value)}
          />
          <button
            type="button"
            disabled={groupBusy || newName.trim() === ""}
            onClick={() => void submitCreate()}
          >
            {groupBusy ? "Создаю…" : "Создать"}
          </button>
        </div>
      )}

      {!groupsNotReady && groupsLoading && groups.length === 0 && (
        <p className="hint">Загружаю папки…</p>
      )}

      {!groupsNotReady &&
        !groupsLoading &&
        groups.length === 0 &&
        customScenarios.length === 0 && (
          <div className="empty-state">
            <div className="empty-state__title">▸ Пока нечего раскладывать</div>
            <div className="empty-state__hint">
              Создай свой первый тест этого проекта — потом заведёшь под него
              папки и будешь перетаскивать между ними.{" "}
              <button
                className="link-button"
                onClick={() => navigate({ name: "create" })}
              >
                ➕ Создать тест
              </button>
            </div>
          </div>
        )}

      {!groupsNotReady && (groups.length > 0 || customScenarios.length > 0) && (
        <div className="catalog-folder-list">
          {containers.map(({ id, group }) => {
            const list = byContainer.get(id) ?? [];
            const isNone = group === undefined;
            const isRenaming = !isNone && renamingId === group._id;
            const open = isOpen(id);
            // Акцент категории (issue #29) — только если имя папки СОВПАЛО с
            // известной suite-категорией (см. catalogAccent.ts): рисовать
            // нейтральный дот на КАЖДОЙ произвольно названной своей папке было
            // бы шумом, а не акцентом, поэтому здесь — строго opt-in.
            const knownCat = !isNone && isKnownCatalogCategory(group.name);
            return (
              <div
                className={
                  "catalog-folder-section" +
                  (isNone ? " catalog-folder-section--none" : "") +
                  (open ? " catalog-folder-section--open" : "") +
                  (dragOverId === id
                    ? " catalog-folder-section--drop-over"
                    : "") +
                  (knownCat ? " catalog-folder-section--accent" : "")
                }
                key={id}
                style={knownCat ? suiteAccentStyle(group.name) : undefined}
              >
                <div
                  className="catalog-folder-section__header"
                  onDragOver={handleHeaderDragOver}
                  onDragEnter={handleHeaderDragEnter(id)}
                  onDragLeave={handleHeaderDragLeave(id)}
                  onDrop={handleHeaderDrop(id)}
                >
                  {isRenaming ? (
                    <div className="catalog-folder-create catalog-folder-create--inline">
                      <input
                        type="text"
                        value={renameName}
                        onChange={(e) => setRenameName(e.target.value)}
                        autoFocus
                      />
                      <input
                        type="text"
                        placeholder="Заметка"
                        value={renameNote}
                        onChange={(e) => setRenameNote(e.target.value)}
                      />
                      <button
                        type="button"
                        disabled={groupBusy || renameName.trim() === ""}
                        onClick={() => void submitRename(group)}
                      >
                        {groupBusy ? "Сохраняю…" : "Сохранить"}
                      </button>
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => setRenamingId(null)}
                      >
                        отмена
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="catalog-folder-section__toggle"
                        onClick={() => toggleOpen(id)}
                        aria-expanded={open}
                        aria-controls={`catalog-folder-body-${id}`}
                        title={open ? "Свернуть папку" : "Развернуть папку"}
                      >
                        <IconChevron open={open} />
                        {knownCat && (
                          <span className="cat-accent-dot" aria-hidden="true" />
                        )}
                        <strong>{isNone ? "Без папки" : group.name}</strong>
                        <span className="hint">{list.length}</span>
                      </button>
                      {!isNone &&
                        group.note !== undefined &&
                        group.note !== "" && (
                          <p className="hint catalog-folder-section__note">
                            {group.note}
                          </p>
                        )}
                      <div className="catalog-folder-section__actions">
                        <button
                          type="button"
                          className="link-button"
                          title="Создать новый тест сразу в этой папке"
                          onClick={() => {
                            if (!isNone && group._id !== undefined)
                              setCatalogCreateFolderIntent(
                                group._id,
                                group.name,
                              );
                            navigate({ name: "create" });
                          }}
                        >
                          <IconPlus size={12} /> тест
                        </button>
                        {!isNone && (
                          <>
                            <button
                              className="link-button"
                              onClick={() => startRename(group)}
                            >
                              ✎ переименовать
                            </button>
                            <button
                              className="link-button"
                              disabled={deletingId === group._id}
                              onClick={() => void removeGroup(group)}
                            >
                              {deletingId === group._id ? "удаляю…" : "удалить"}
                            </button>
                          </>
                        )}
                      </div>
                    </>
                  )}
                </div>

                <div
                  className="catalog-folder-section__body-wrap"
                  id={`catalog-folder-body-${id}`}
                >
                  <div className="catalog-folder-section__body-inner">
                    {list.length === 0 ? (
                      <div className="catalog-folder-section__empty">
                        {isNone
                          ? "Здесь появятся тесты без своей папки."
                          : "Перетащи сюда тест за ⠿ или выбери эту папку в меню «переместить» на строке теста."}
                      </div>
                    ) : (
                      <div
                        className={
                          "catalog-row-list" +
                          (density === "compact"
                            ? " catalog-row-list--compact"
                            : "")
                        }
                      >
                        {list.map((s) => (
                          <CatalogScenarioRow
                            key={s.id}
                            scenario={s}
                            patch={patch}
                            density={density}
                            selected={selectedIds.has(s.id)}
                            onToggleSelected={() => onToggleSelected(s.id)}
                            running={runningIds.has(s.id)}
                            onRunSingle={() => onRunSingle(s)}
                            onEdit={() => onEdit(s)}
                            archiving={archivingIds.has(s.id)}
                            onArchive={() => onArchive(s)}
                            copying={copyingIds.has(s.id)}
                            onCopy={() => onCopy(s)}
                            copyProjectOptions={copyProjectOptions}
                            copyingToProject={copyingProjectIds.has(s.id)}
                            onCopyToProject={(toProjectId) =>
                              onCopyToProject(s, toProjectId)
                            }
                            moving={movingIds.has(s.id)}
                            groupOptions={groupOptions}
                            currentGroupValue={id === NONE_ID ? "" : id}
                            onMoveToGroup={(groupId) =>
                              onMoveToGroup(s, groupId)
                            }
                            dragging={draggingId === s.id}
                            onDragStart={handleRowDragStart(s)}
                            onDragEnd={handleRowDragEnd}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
