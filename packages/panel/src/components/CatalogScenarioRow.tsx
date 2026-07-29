import { useEffect, useRef, useState } from "react";
import { KindBadge } from "./Chip";
import { effectiveOverride, type OverridesPatch } from "./CatalogScenarioCard";
import { CopyToProjectMenu } from "./CopyToProjectMenu";
import {
  IconCopy,
  IconCopyToProject,
  IconEdit,
  IconMoveFolder,
  IconPlay,
  IconTestDoc,
  IconTrash,
} from "./icons";
import type { SelectOption } from "./Select";
import type { CatalogDensity } from "../hooks";
import type { ScenarioMeta } from "../types";

/**
 * Плотная ОДНОСТРОЧНАЯ строка теста внутри «Моих папок» (см. CatalogFolderBoard).
 *
 * Сознательно НЕ переиспользует громоздкую CatalogScenarioCard (та осталась в
 * аккордеонах suite и умном поиске каталога — там досье/шаги/похожие тесты
 * уместны). Здесь цель — плотность: чекбокс, иконка, заголовок, id, бейджи и
 * действия, которые проявляются по ховеру/фокусу строки (но остаются в
 * таб-порядке всегда — доступность с клавиатуры не завязана на ховер).
 *
 * Drag&drop — нативный HTML5 (draggable на ручке ⠿), без внешних библиотек:
 * сама оркестровка (dragover/drop на шапке папки) живёт в CatalogFolderBoard,
 * этот компонент лишь простреливает dragstart/dragend наружу.
 */

/** Меню «Переместить в папку…» — маленький попап поверх иконки-кнопки (альтернатива DnD). */
function MoveMenu({
  scenarioTitle,
  options,
  current,
  disabled,
  onSelect,
}: {
  scenarioTitle: string;
  options: SelectOption[];
  current: string;
  disabled: boolean;
  onSelect: (groupId: string | null) => void;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      if (
        wrapRef.current !== null &&
        !wrapRef.current.contains(e.target as Node)
      )
        setOpen(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="catalog-move-menu" ref={wrapRef}>
      <button
        type="button"
        className="catalog-row__action-btn"
        title="Переместить в папку…"
        aria-label={`Переместить «${scenarioTitle}» в папку`}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        <IconMoveFolder size={14} />
      </button>
      {open && (
        <ul className="catalog-move-menu__list" role="menu" aria-label="Папки">
          {options.map((o) => (
            <li key={o.value === "" ? "__none__" : o.value} role="none">
              <button
                type="button"
                role="menuitem"
                className={
                  "catalog-move-menu__item" +
                  (o.value === current ? " is-current" : "")
                }
                onClick={(e) => {
                  e.stopPropagation();
                  setOpen(false);
                  if (o.value !== current)
                    onSelect(o.value === "" ? null : o.value);
                }}
              >
                <span className="catalog-move-menu__mark" aria-hidden="true">
                  {o.value === current ? "▸" : ""}
                </span>
                {o.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function CatalogScenarioRow({
  scenario,
  patch,
  density,
  selected,
  onToggleSelected,
  running,
  onRunSingle,
  onEdit,
  archiving,
  onArchive,
  copying,
  onCopy,
  copyProjectOptions,
  copyingToProject,
  onCopyToProject,
  moving,
  groupOptions,
  currentGroupValue,
  onMoveToGroup,
  dragging,
  onDragStart,
  onDragEnd,
}: {
  scenario: ScenarioMeta;
  patch: OverridesPatch;
  density: CatalogDensity;
  selected: boolean;
  onToggleSelected: () => void;
  running: boolean;
  onRunSingle: () => void;
  onEdit: () => void;
  archiving: boolean;
  onArchive: () => void;
  copying: boolean;
  onCopy: () => void;
  /** Опции целевых проектов (кроме активного) — задача #33 copy-to-project. */
  copyProjectOptions: SelectOption[];
  copyingToProject: boolean;
  onCopyToProject: (toProjectId: string) => void;
  moving: boolean;
  /** Опции меню «Переместить» (первая — «Без папки», см. CatalogSection.groupOptions). */
  groupOptions: SelectOption[];
  /** Текущая папка строки (совпадает с id контейнера, в котором она уже лежит). */
  currentGroupValue: string;
  onMoveToGroup: (groupId: string | null) => void;
  /** Идёт перетаскивание именно этой строки (см. CatalogFolderBoard) — приглушаем визуально. */
  dragging: boolean;
  onDragStart: (e: React.DragEvent<HTMLElement>) => void;
  onDragEnd: (e: React.DragEvent<HTMLElement>) => void;
}): JSX.Element {
  const eff = effectiveOverride(scenario, patch);

  return (
    <div
      className={
        "catalog-row" +
        (density === "compact" ? " catalog-row--compact" : "") +
        (selected ? " catalog-row--selected" : "") +
        (dragging ? " catalog-row--dragging" : "")
      }
    >
      <span
        className="catalog-row__handle"
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData("text/plain", scenario.id);
          e.dataTransfer.effectAllowed = "move";
          onDragStart(e);
        }}
        onDragEnd={onDragEnd}
        title="Перетащить в другую папку (или используй кнопку «переместить» справа)"
        aria-hidden="true"
      >
        ⠿
      </span>

      <input
        type="checkbox"
        className="catalog-row__checkbox"
        checked={selected}
        disabled={scenario.kind === "manual"}
        onChange={onToggleSelected}
        aria-label={
          scenario.kind === "manual"
            ? `«${scenario.title}» выполняется вручную`
            : `Выбрать «${scenario.title}» для массовых действий`
        }
      />

      <span className="catalog-row__icon" aria-hidden="true">
        <IconTestDoc size={14} />
      </span>

      <span className="catalog-row__title" title={scenario.title}>
        {scenario.title}
      </span>
      <span className="catalog-row__id hint" title={scenario.id}>
        {scenario.id}
      </span>

      <span className="catalog-row__badges">
        <KindBadge kind={scenario.kind} />
        {eff.quarantined === true && (
          <span className="tag tag--warn">карантин</span>
        )}
        {eff.enabled === false && (
          <span className="tag tag--err">выключен</span>
        )}
      </span>

      <span className="catalog-row__actions">
        <button
          type="button"
          className="catalog-row__action-btn"
          title={
            scenario.kind === "manual"
              ? "Эту проверку выполняют вручную по описанию"
              : "Запустить только этот сценарий"
          }
          aria-label={`Запустить «${scenario.title}»`}
          disabled={running || scenario.kind === "manual"}
          onClick={onRunSingle}
        >
          <IconPlay size={13} />
        </button>
        <button
          type="button"
          className="catalog-row__action-btn"
          title="Изменить в мастере"
          aria-label={`Изменить «${scenario.title}»`}
          onClick={onEdit}
        >
          <IconEdit size={14} />
        </button>
        <button
          type="button"
          className="catalog-row__action-btn"
          title="Создать копию рядом"
          aria-label={`Копировать «${scenario.title}»`}
          disabled={copying}
          onClick={onCopy}
        >
          <IconCopy size={14} />
        </button>
        <CopyToProjectMenu
          projects={copyProjectOptions}
          busy={copyingToProject}
          disabled={copyProjectOptions.length === 0}
          triggerClassName="catalog-row__action-btn"
          icon={<IconCopyToProject size={14} />}
          ariaLabel={`Скопировать «${scenario.title}» в другой проект`}
          title="Скопировать в другой проект"
          onCopy={onCopyToProject}
        />
        <MoveMenu
          scenarioTitle={scenario.title}
          options={groupOptions}
          current={currentGroupValue}
          disabled={moving}
          onSelect={onMoveToGroup}
        />
        <button
          type="button"
          className="catalog-row__action-btn catalog-row__action-btn--danger"
          title="Убрать из каталога (в архив)"
          aria-label={`Удалить «${scenario.title}»`}
          disabled={archiving}
          onClick={onArchive}
        >
          <IconTrash size={14} />
        </button>
      </span>
    </div>
  );
}
