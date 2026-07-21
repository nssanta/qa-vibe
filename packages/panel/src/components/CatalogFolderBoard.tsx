import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { CSS } from "@dnd-kit/utilities";
import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import {
  createCatalogGroup,
  deleteCatalogGroup,
  renameCatalogGroup,
  type CatalogGroup,
} from "../api/catalogGroups";
import { ApiErrorBanner, Banner } from "./Banner";
import type { CatalogDragHandle } from "./CatalogScenarioCard";
import { confirmDialog } from "./ConfirmModal";
import { pushErrorToast, pushSuccessToast } from "./Toast";
import type { Route } from "../hooks";
import type { ScenarioMeta } from "../types";

/**
 * «Мои папки» — файлообменник поверх кастомных сценариев: свои папки
 * (CRUD) + drag&drop карточек между ними (перетаскивание меняет suites[]
 * сценария через moveScenario). Встроенные (kind != "custom") сюда не
 * попадают — их можно только «скопировать как свой» (кнопка на карточке
 * в аккордеонах suite, см. CatalogSection/CatalogScenarioCard).
 *
 * Рендер карточек делегирован родителю (renderCard) — вся бизнес-логика
 * оверрайдов/запуска/архива/копирования уже там, здесь только раскладка
 * по папкам и DnD-оркестрация.
 */

/** Идентификатор виртуальной папки «без своей папки» (дефолт «custom» на бэке). */
const NONE_ID = "__none__";
const FOLDER_PREFIX = "folder:";

/** Функция рендера карточки сценария (см. CatalogSection.renderScenarioCard). */
export type CatalogCardRenderer = (scenario: ScenarioMeta, dragHandle?: CatalogDragHandle) => JSX.Element;

/** Собрать текстовое сообщение из произвольной ошибки (единообразно с остальной панелью). */
function describeErr(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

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

/** Зона сброса одной папки — подсвечивается, пока над ней тащат карточку. */
function FolderDropZone({
  containerId,
  disabled,
  children,
}: {
  containerId: string;
  disabled: boolean;
  children: ReactNode;
}): JSX.Element {
  const { isOver, setNodeRef } = useDroppable({
    id: `${FOLDER_PREFIX}${containerId}`,
    disabled,
  });
  return (
    <div
      ref={setNodeRef}
      className={"catalog-folder__drop" + (isOver && !disabled ? " catalog-folder__drop--over" : "")}
    >
      {children}
    </div>
  );
}

/** Перетаскиваемая обёртка одной карточки внутри папки. */
function DraggableScenarioItem({
  scenario,
  disabled,
  renderCard,
}: {
  scenario: ScenarioMeta;
  disabled: boolean;
  renderCard: CatalogCardRenderer;
}): JSX.Element {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, isDragging } = useDraggable({
    id: scenario.id,
    disabled,
  });
  const style: CSSProperties = {
    transform: CSS.Translate.toString(transform),
  };
  return (
    <div ref={setNodeRef} style={style} className="catalog-draggable-item">
      {renderCard(scenario, {
        attributes,
        listeners,
        activatorRef: setActivatorNodeRef,
        dragging: isDragging,
      })}
    </div>
  );
}

export function CatalogFolderBoard({
  scenarios,
  groups,
  groupsLoading,
  groupsNotReady,
  groupsOtherError,
  refreshGroups,
  movingIds,
  onMoveToGroup,
  renderCard,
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
  /** Id сценариев, для которых сейчас летит moveScenario (блокируем повторный drag). */
  movingIds: ReadonlySet<string>;
  onMoveToGroup: (scenario: ScenarioMeta, groupId: string | null) => void;
  renderCard: CatalogCardRenderer;
  navigate: (route: Route) => void;
}): JSX.Element | null {
  const customScenarios = useMemo(() => scenarios.filter((s) => s.kind === "custom"), [scenarios]);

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
      await createCatalogGroup({ name, note: newNote.trim() !== "" ? newNote.trim() : undefined });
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
      await renameCatalogGroup(group._id, { name, note: renameNote.trim() !== "" ? renameNote.trim() : undefined });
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
    const inside = customScenarios.filter((s) => folderIdOf(s, groups) === group._id).length;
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
      ...groups.filter((g) => g._id !== undefined).map((g) => ({ id: g._id as string, group: g })),
    ],
    [groups],
  );

  // ── DnD ──────────────────────────────────────────────────────────────────
  const [activeId, setActiveId] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor),
  );

  const handleDragStart = (e: DragStartEvent): void => {
    setActiveId(String(e.active.id));
  };

  const handleDragCancel = (): void => setActiveId(null);

  const handleDragEnd = (e: DragEndEvent): void => {
    setActiveId(null);
    const overId = e.over !== null ? String(e.over.id) : null;
    if (overId === null || !overId.startsWith(FOLDER_PREFIX)) return;
    const targetContainer = overId.slice(FOLDER_PREFIX.length);
    const scenario = customScenarios.find((s) => s.id === String(e.active.id));
    if (scenario === undefined) return;
    const currentContainer = folderIdOf(scenario, groups);
    if (targetContainer === currentContainer) return;
    onMoveToGroup(scenario, targetContainer === NONE_ID ? null : targetContainer);
  };

  const activeScenario = activeId !== null ? customScenarios.find((s) => s.id === activeId) : undefined;

  return (
    <section className="panel-block catalog-folders" data-augmented-ui="tl-clip br-clip border">
      <div className="panel-block__header">
        <h2>Мои папки</h2>
        <div className="panel-block__header-actions">
          <span className="hint">{customScenarios.length} свои тестов</span>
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

      {groupsNotReady && (
        <Banner kind="info">
          Папки каталога скоро появятся — модуль ещё не подключён на бэкенде. Остальной каталог (аккордеоны,
          запуск, оверрайды) работает как обычно.
        </Banner>
      )}
      {!groupsNotReady && groupsOtherError !== null && groupsOtherError !== undefined && (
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
          <button type="button" disabled={groupBusy || newName.trim() === ""} onClick={() => void submitCreate()}>
            {groupBusy ? "Создаю…" : "Создать"}
          </button>
        </div>
      )}

      {!groupsNotReady && groupsLoading && groups.length === 0 && <p className="hint">Загружаю папки…</p>}

      {!groupsNotReady && !groupsLoading && groups.length === 0 && customScenarios.length === 0 && (
        <div className="empty-state">
          <div className="empty-state__title">▸ Пока нечего раскладывать</div>
          <div className="empty-state__hint">
            Создай свой первый тест — потом заведёшь под него папки и будешь перетаскивать между ними.{" "}
            <button className="link-button" onClick={() => navigate({ name: "create" })}>
              ➕ Создать тест
            </button>
          </div>
        </div>
      )}

      {!groupsNotReady && (groups.length > 0 || customScenarios.length > 0) && (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
          onDragCancel={handleDragCancel}
        >
          <div className="catalog-folders__grid">
            {containers.map(({ id, group }) => {
              const list = byContainer.get(id) ?? [];
              const isNone = group === undefined;
              const isRenaming = !isNone && renamingId === group._id;
              return (
                <div className={"catalog-folder" + (isNone ? " catalog-folder--none" : "")} key={id}>
                  <div className="catalog-folder__header">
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
                        <button type="button" className="link-button" onClick={() => setRenamingId(null)}>
                          отмена
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="catalog-folder__title">
                          <strong>{isNone ? "Без папки" : group.name}</strong>
                          <span className="hint">{list.length} тест(ов)</span>
                        </div>
                        {!isNone && group.note !== undefined && group.note !== "" && (
                          <p className="hint catalog-folder__note">{group.note}</p>
                        )}
                        {!isNone && (
                          <div className="catalog-folder__actions">
                            <button className="link-button" onClick={() => startRename(group)}>
                              ✎ переименовать
                            </button>
                            <button
                              className="link-button"
                              disabled={deletingId === group._id}
                              onClick={() => void removeGroup(group)}
                            >
                              {deletingId === group._id ? "удаляю…" : "удалить"}
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  <FolderDropZone containerId={id} disabled={groupsNotReady}>
                    {list.length === 0 ? (
                      <div className="catalog-folder__empty">
                        {isNone
                          ? "Здесь появятся тесты без своей папки."
                          : "Перетащи сюда тест или выбери эту папку в селекте на карточке."}
                      </div>
                    ) : (
                      list.map((s) => (
                        <DraggableScenarioItem
                          key={s.id}
                          scenario={s}
                          disabled={movingIds.has(s.id)}
                          renderCard={renderCard}
                        />
                      ))
                    )}
                  </FolderDropZone>
                </div>
              );
            })}
          </div>
          <DragOverlay>
            {activeScenario !== undefined ? (
              <div className="catalog-drag-ghost">
                <span aria-hidden="true">⠿</span>
                {activeScenario.title}
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
      )}
    </section>
  );
}
