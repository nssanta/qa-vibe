import { ApiErrorBanner, Banner } from "./Banner";
import { MY_SETS_ACCENT_STYLE } from "../catalogAccent";
import { confirmDialog } from "./ConfirmModal";
import { deleteScenarioGroup, type ScenarioGroup } from "../api/scenarioGroups";
import { pushErrorToast, pushSuccessToast } from "./Toast";
import { useState } from "react";
import { IconChevron } from "./icons";
import { ScenarioGroupConfigPanel } from "./ScenarioGroupConfigPanel";
import type { Route } from "../hooks";
import type { ScenarioMeta } from "../types";

/**
 * «Мои наборы» — список именованных запускаемых наборов сценариев поверх
 * каталога: CRUD-обвязка над плоским списком id (см. api/scenarioGroups.ts).
 * Создание/правка состава — через ScenarioGroupModal (открывается родителем,
 * т.к. состав набора приходит из чекбоксов каталога, которыми владеет
 * CatalogSection); здесь — список + «Открыть» (загрузить состав в чекбоксы
 * для правки), «Удалить» и свёрнутая по умолчанию панель «Конфиг по тестам»
 * (per-сценарий оверрайды + «Запустить набор (по конфигу)», см.
 * ScenarioGroupConfigPanel) — простой одноклик-запуск ВСЕГО набора остаётся
 * на дашборде без изменений, это ДОПОЛНИТЕЛЬНЫЙ гибкий режим.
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
  scenarios,
  env,
  accountId,
  role,
  sessionName,
  navigate,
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
  /** Полный каталог (для заголовков сценариев в развёрнутом «Конфиге по тестам»). */
  scenarios: ScenarioMeta[];
  /** Глобально выбранный env/аккаунт — дефолты для «Запустить набор (по конфигу)». */
  env: string;
  accountId?: string;
  role?: string;
  sessionName?: string;
  navigate: (route: Route) => void;
}): JSX.Element | null {
  const [deletingName, setDeletingName] = useState<string | null>(null);
  // «Конфиг по тестам» — развёрнутые карточки (по имени набора); несколько
  // карточек можно держать открытыми одновременно, каждая со своим черновиком.
  const [expandedNames, setExpandedNames] = useState<Set<string>>(new Set());
  const toggleExpanded = (name: string): void => {
    setExpandedNames((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  if (groupsNotReady) {
    return (
      <section
        className="panel-block scenario-groups"
        data-augmented-ui="tl-clip br-clip border"
        style={MY_SETS_ACCENT_STYLE}
      >
        <div className="panel-block__header">
          <h2>Наборы запуска</h2>
        </div>
        <Banner kind="info">
          Именованные наборы сценариев скоро появятся — модуль ещё не подключён
          на бэкенде.
        </Banner>
      </section>
    );
  }

  const removeGroup = async (group: ScenarioGroup): Promise<void> => {
    const ok = await confirmDialog({
      title: `Удалить набор «${group.title}»?`,
      message:
        "Сами сценарии не пострадают — удалится только именованный набор для быстрого запуска.",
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
      pushErrorToast(
        `Не удалось удалить набор: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setDeletingName(null);
    }
  };

  return (
    <section
      className="panel-block scenario-groups"
      data-augmented-ui="tl-clip br-clip border"
      style={MY_SETS_ACCENT_STYLE}
    >
      <div className="panel-block__header">
        <h2>Наборы запуска</h2>
        <div className="panel-block__header-actions">
          <span className="hint">{groups.length} набор(ов)</span>
          {editingGroup !== null && (
            <button
              type="button"
              className="link-button"
              onClick={onCancelEdit}
            >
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

      {groupsOtherError !== null && groupsOtherError !== undefined && (
        <ApiErrorBanner error={groupsOtherError} />
      )}

      {groupsLoading && groups.length === 0 && (
        <p className="hint">Загружаю наборы…</p>
      )}

      {!groupsLoading && groups.length === 0 && (
        <div className="empty-state">
          <div className="empty-state__title">▸ Наборов пока нет</div>
          <div className="empty-state__hint">
            Отметь чекбоксами нужные тесты проекта выше и нажми «Сохранить как
            набор». Это только список для быстрого запуска: сами тесты не
            копируются и не меняются.
          </div>
        </div>
      )}

      {groups.length > 0 && (
        <div className="scenario-groups__list">
          {groups.map((g) => {
            const expanded = expandedNames.has(g.name);
            return (
              <div
                className={
                  "scenario-group-card" +
                  (editingGroup?.name === g.name
                    ? " scenario-group-card--editing"
                    : "") +
                  (expanded ? " scenario-group-card--expanded" : "")
                }
                key={g.name}
              >
                <div className="scenario-group-card__head">
                  <strong>{g.title}</strong>
                  <span className="scenario-group-card__badge">{g.name}</span>
                </div>
                <span className="hint">{g.scenarioIds.length} сценари(ев)</span>
                <div className="scenario-group-card__actions">
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => onEditGroup(g)}
                  >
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

                <button
                  type="button"
                  className="link-button group-config-toggle"
                  aria-expanded={expanded}
                  onClick={() => toggleExpanded(g.name)}
                >
                  <IconChevron open={expanded} /> Конфиг по тестам
                  {g.overrides !== undefined &&
                    Object.keys(g.overrides).length > 0 && (
                      <span className="hint">
                        ({Object.keys(g.overrides).length})
                      </span>
                    )}
                </button>
                {expanded && (
                  <ScenarioGroupConfigPanel
                    group={g}
                    scenarios={scenarios}
                    env={env}
                    accountId={accountId}
                    role={role}
                    sessionName={sessionName}
                    navigate={navigate}
                    onSaved={refreshGroups}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
