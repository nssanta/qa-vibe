import { ApiErrorBanner, Banner } from "./Banner";
import { confirmDialog } from "./ConfirmModal";
import { deleteScenarioGroup, type ScenarioGroup } from "../api/scenarioGroups";
import { pushErrorToast, pushSuccessToast } from "./Toast";
import { useState } from "react";

/**
 * «Мои наборы» — список именованных запускаемых наборов сценариев поверх
 * каталога: CRUD-обвязка над плоским списком id (см. api/scenarioGroups.ts).
 * Создание/правка состава — через ScenarioGroupModal (открывается родителем,
 * т.к. состав набора приходит из чекбоксов каталога, которыми владеет
 * CatalogSection); здесь — только список + «Открыть» (загрузить состав в
 * чекбоксы для правки) и «Удалить».
 *
 * В отличие от «Моих папок» (CatalogFolderBoard, DnD-раскладка своих тестов),
 * набор — это плоский список id БЕЗ привязки к владению сценарием (могут
 * входить и встроенные, и кастомные сценарии), запускается кнопкой на
 * дашборде, а не «лежит» постоянно как папка.
 */
export function ScenarioGroupsBoard({
  groups,
  groupsLoading,
  groupsNotReady,
  groupsOtherError,
  refreshGroups,
  selectedCount,
  editingGroup,
  onSaveSelectedAsGroup,
  onEditGroup,
  onCancelEdit,
}: {
  groups: ScenarioGroup[];
  groupsLoading: boolean;
  /** Бэк ещё не примонтировал /groups (404/501) — прячем CRUD, показываем заметку. */
  groupsNotReady: boolean;
  groupsOtherError: unknown;
  refreshGroups: () => void;
  /** Сколько сценариев сейчас отмечено чекбоксами (для подписи кнопки/disabled). */
  selectedCount: number;
  /** Набор, чей состав сейчас правится через чекбоксы (см. onEditGroup) — меняет
   *  подпись кнопки на «Обновить набор «X»» вместо «Сохранить как набор». */
  editingGroup: ScenarioGroup | null;
  /** Открыть модалку создания/правки набора из текущих отмеченных чекбоксов. */
  onSaveSelectedAsGroup: () => void;
  /** Загрузить состав набора в чекбоксы и включить режим правки. */
  onEditGroup: (group: ScenarioGroup) => void;
  /** Выйти из режима правки без сохранения (чекбоксы не сбрасываются). */
  onCancelEdit: () => void;
}): JSX.Element | null {
  const [deletingName, setDeletingName] = useState<string | null>(null);

  if (groupsNotReady) {
    return (
      <section className="panel-block scenario-groups" data-augmented-ui="tl-clip br-clip border">
        <div className="panel-block__header">
          <h2>Мои наборы</h2>
        </div>
        <Banner kind="info">
          Именованные наборы сценариев скоро появятся — модуль ещё не подключён на бэкенде.
        </Banner>
      </section>
    );
  }

  const removeGroup = async (group: ScenarioGroup): Promise<void> => {
    const ok = await confirmDialog({
      title: `Удалить набор «${group.title}»?`,
      message: "Сами сценарии не пострадают — удалится только именованный набор для быстрого запуска.",
      confirmLabel: "Удалить набор",
      cancelLabel: "Отмена",
      danger: true,
    });
    if (!ok) return;
    setDeletingName(group.name);
    try {
      await deleteScenarioGroup(group.name);
      refreshGroups();
      pushSuccessToast(`Набор «${group.title}» удалён`);
    } catch (err) {
      pushErrorToast(`Не удалось удалить набор: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setDeletingName(null);
    }
  };

  return (
    <section className="panel-block scenario-groups" data-augmented-ui="tl-clip br-clip border">
      <div className="panel-block__header">
        <h2>Мои наборы</h2>
        <div className="panel-block__header-actions">
          <span className="hint">{groups.length} набор(ов)</span>
          {editingGroup !== null && (
            <button type="button" className="link-button" onClick={onCancelEdit}>
              отменить правку «{editingGroup.title}»
            </button>
          )}
          <button
            type="button"
            className="btn-sm"
            disabled={selectedCount === 0}
            title={
              selectedCount === 0
                ? "Отметь чекбоксами сценарии выше, чтобы сохранить их как набор"
                : editingGroup !== null
                  ? `Обновить набор «${editingGroup.title}» текущими отметками (${selectedCount})`
                  : `Сохранить ${selectedCount} отмеченных как набор`
            }
            onClick={onSaveSelectedAsGroup}
          >
            {editingGroup !== null
              ? `💾 Обновить набор «${editingGroup.title}»${selectedCount > 0 ? ` (${selectedCount})` : ""}`
              : `💾 Сохранить как набор${selectedCount > 0 ? ` (${selectedCount})` : ""}`}
          </button>
        </div>
      </div>

      {groupsOtherError !== null && groupsOtherError !== undefined && <ApiErrorBanner error={groupsOtherError} />}

      {groupsLoading && groups.length === 0 && <p className="hint">Загружаю наборы…</p>}

      {!groupsLoading && groups.length === 0 && (
        <div className="empty-state">
          <div className="empty-state__title">▸ Наборов пока нет</div>
          <div className="empty-state__hint">
            Отметь чекбоксами нужные сценарии в каталоге выше и жми «Сохранить как набор» — потом он запускается
            одной кнопкой из «Моих наборов» на дашборде.
          </div>
        </div>
      )}

      {groups.length > 0 && (
        <div className="scenario-groups__list">
          {groups.map((g) => (
            <div
              className={"scenario-group-card" + (editingGroup?.name === g.name ? " scenario-group-card--editing" : "")}
              key={g.name}
            >
              <div className="scenario-group-card__head">
                <strong>{g.title}</strong>
                <span className="scenario-group-card__badge">{g.name}</span>
              </div>
              <span className="hint">{g.scenarioIds.length} сценари(ев)</span>
              <div className="scenario-group-card__actions">
                <button type="button" className="link-button" onClick={() => onEditGroup(g)}>
                  ✎ Открыть
                </button>
                <button
                  type="button"
                  className="link-button"
                  disabled={deletingName === g.name}
                  onClick={() => void removeGroup(g)}
                >
                  {deletingName === g.name ? "удаляю…" : "удалить"}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
