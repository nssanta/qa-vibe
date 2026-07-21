import type { DraggableAttributes, DraggableSyntheticListeners } from "@dnd-kit/core";
import { useState } from "react";
import { Chip, KindBadge } from "./Chip";
import { IconChevron } from "./icons";
import { Select, type SelectOption } from "./Select";
import { Switch } from "./Switch";
import { describeDraftStep, stepGlyph } from "../steps";
import type { CatalogOverride, ScenarioMeta } from "../types";

/**
 * Карточка сценария каталога (вынесена из CatalogSection, раньше называлась
 * ScenarioRow) — переиспользуется и в аккордеонах по suite, и в «Моих папках»
 * (CatalogFolderBoard), поэтому вынесена в отдельный файл.
 */

/** Локальные оптимистичные правки override поверх последних данных с сервера. */
export type OverridesPatch = Record<string, Partial<CatalogOverride>>;

/** Собрать актуальный override сценария (сервер + локальный патч поверх). */
export function effectiveOverride(scenario: ScenarioMeta, patch: OverridesPatch): CatalogOverride {
  const base: CatalogOverride = {
    enabled: scenario.override?.enabled ?? true,
    quarantined: scenario.override?.quarantined ?? false,
    note: scenario.override?.note ?? "",
  };
  return { ...base, ...patch[scenario.id] };
}

/** Всплывающая заметка: маленькая карточка редактирования текста поверх кнопки. */
function NotePopover({
  scenarioId,
  initialNote,
  onSave,
}: {
  scenarioId: string;
  initialNote: string;
  onSave: (note: string) => void;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(initialNote);

  return (
    <div className="note-popover-wrap">
      <button
        className="link-button"
        onClick={(e) => {
          e.stopPropagation();
          setText(initialNote);
          setOpen(!open);
        }}
      >
        {initialNote.trim() !== "" ? `заметка: ${initialNote.slice(0, 24)}${initialNote.length > 24 ? "…" : ""}` : "+ заметка"}
      </button>
      {open && (
        <div className="note-popover" onClick={(e) => e.stopPropagation()}>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={`почему сценарий ${scenarioId} выключен/в карантине…`}
            rows={3}
          />
          <div className="note-popover__actions">
            <button
              className="link-button"
              onClick={() => {
                setOpen(false);
                setText(initialNote);
              }}
            >
              отмена
            </button>
            <button
              onClick={() => {
                onSave(text);
                setOpen(false);
              }}
            >
              сохранить
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Ручка перетаскивания карточки (передаётся только внутри «Моих папок», см. CatalogFolderBoard). */
export interface CatalogDragHandle {
  attributes: DraggableAttributes;
  listeners: DraggableSyntheticListeners;
  /** dnd-kit: ref именно на элемент-активатор (для фокуса/измерений при drag'е с клавиатуры). */
  activatorRef?: (element: HTMLElement | null) => void;
  /** Идёт ли сейчас перетаскивание именно этой карточки — приглушаем содержимое. */
  dragging?: boolean;
}

/** Одна карточка сценария (в аккордеоне suite или в «Моих папках»). */
export function CatalogScenarioCard({
  scenario,
  patch,
  selected,
  running,
  archiving,
  copying,
  moving,
  groupsReady,
  groupOptions,
  currentGroupValue,
  onToggle,
  onNoteSave,
  onToggleSelected,
  onRunSingle,
  onEdit,
  onArchive,
  onCopy,
  onMoveToGroup,
  dragHandle,
}: {
  scenario: ScenarioMeta;
  patch: OverridesPatch;
  selected: boolean;
  running: boolean;
  archiving: boolean;
  /** Идёт копирование этого сценария (copyCustomScenario/copyBuiltinScenario). */
  copying: boolean;
  /** Идёт перемещение этого сценария в другую папку (moveScenario). */
  moving: boolean;
  /** Модуль «Мои папки» подключён на бэке — иначе прячем перенос/копирование в папку. */
  groupsReady: boolean;
  /** Опции для селекта «переместить в папку» (первая — «Без папки»). */
  groupOptions: SelectOption[];
  /** Текущее значение папки для селекта (см. groupOptions). */
  currentGroupValue: string;
  onToggle: (field: "enabled" | "quarantined", next: boolean) => void;
  onNoteSave: (note: string) => void;
  onToggleSelected: () => void;
  onRunSingle: () => void;
  onEdit: () => void;
  onArchive: () => void;
  /** Копировать сценарий: свой → новая копия; встроенный → копия «как свой». */
  onCopy: () => void;
  /** Выбор новой папки во фолбэк-селекте (null — «Без папки»). */
  onMoveToGroup: (groupId: string | null) => void;
  /** Задано только при рендере внутри CatalogFolderBoard — рисуем ручку drag'а. */
  dragHandle?: CatalogDragHandle;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const eff = effectiveOverride(scenario, patch);
  const isCustom = scenario.kind === "custom";
  const steps = scenario.steps ?? [];
  const hasPlatforms = scenario.platforms.length > 0;
  const hasRequires = scenario.requires.length > 0;

  return (
    <div
      className={
        "scenario-card" +
        (isCustom ? " scenario-card--custom" : "") +
        (dragHandle?.dragging === true ? " scenario-card--dragging" : "")
      }
    >
      <div
        className="scenario-card__header"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setOpen(!open);
          }
        }}
      >
        <div className="scenario-card__title-row">
          {dragHandle !== undefined && (
            <button
              type="button"
              ref={dragHandle.activatorRef}
              className="catalog-drag-handle"
              title="Перетащить в другую папку (Tab → Enter, затем стрелками — с клавиатуры)"
              aria-label={`Перетащить «${scenario.title}» в другую папку`}
              onClick={(e) => e.stopPropagation()}
              {...dragHandle.attributes}
              {...dragHandle.listeners}
            >
              ⠿
            </button>
          )}
          <input
            type="checkbox"
            className="scenario-card__checkbox"
            checked={selected}
            onClick={(e) => e.stopPropagation()}
            onChange={onToggleSelected}
            title="Выбрать для массового запуска"
          />
          <span className="scenario-card__chev">
            <IconChevron open={open} />
          </span>
          <span className="scenario-card__title-text">
            <strong>{scenario.title}</strong>
            <span className="hint scenario-card__id">{scenario.id}</span>
          </span>
        </div>
        <div className="scenario-card__tags">
          <KindBadge kind={scenario.kind} />
          {eff.quarantined === true && <span className="tag tag--warn">карантин</span>}
          {eff.enabled === false && <span className="tag tag--err">выключен</span>}
          <button
            type="button"
            className="btn-sm scenario-card__run"
            disabled={running}
            title="Запустить только этот сценарий (env — из глобального селектора в сайдбаре)"
            onClick={(e) => {
              e.stopPropagation();
              onRunSingle();
            }}
          >
            {running ? "Запускаю…" : "▶ Запустить"}
          </button>
        </div>
      </div>

      {open && (
        <div className="scenario-card__body">
          {scenario.description !== undefined && scenario.description !== "" && (
            <p className="scenario-card__desc">{scenario.description}</p>
          )}

          {/* Досье: для custom — его шаги человекочитаемо (как в мастере),
              для встроенных — проверки из меты сценария. */}
          {isCustom && steps.length > 0 ? (
            <>
              <div className="test-detail__label">Шаги теста</div>
              <ol className="step-recap">
                {steps.map((st, i) => (
                  <li key={i} className="step-recap__item">
                    <span className="step-recap__glyph" aria-hidden="true">
                      {stepGlyph(st.type)}
                    </span>
                    <span className="step-recap__text">{describeDraftStep(st)}</span>
                  </li>
                ))}
              </ol>
            </>
          ) : (
            scenario.checks.length > 0 && (
              <>
                <div className="test-detail__label">Что проверяет</div>
                <ul className="checks-list">
                  {scenario.checks.map((c, i) => (
                    <li key={c.id ?? i}>{c.text}</li>
                  ))}
                </ul>
              </>
            )
          )}

          {(hasPlatforms || hasRequires) && (
            <div className="chip-row">
              {scenario.platforms.map((p) => (
                <Chip key={`p-${p}`}>{p}</Chip>
              ))}
              {scenario.requires.map((r) => (
                <Chip key={`r-${r}`} tone="muted">
                  {r}
                </Chip>
              ))}
            </div>
          )}

          {(scenario.relatedServices ?? []).length > 0 && (
            <p className="hint">Связанные сервисы: {(scenario.relatedServices ?? []).join(", ")}</p>
          )}

          {/* Редактирование: custom правится в мастере (заметные кнопки), встроенные —
              код-сценарии (честно объясняем, что кнопки правки нет). */}
          <div className="scenario-card__manage" onClick={(e) => e.stopPropagation()}>
            {isCustom ? (
              <div className="scenario-card__edit">
                <button
                  type="button"
                  className="scenario-card__edit-btn"
                  title="Изменить этот тест в мастере (с предзаполнением)"
                  onClick={onEdit}
                >
                  ✎ Изменить тест
                </button>
                <button
                  type="button"
                  className="btn-sm"
                  disabled={copying || !groupsReady}
                  title={
                    groupsReady
                      ? "Создать копию этого теста (новый id, тот же текст/папка)"
                      : "Копирование скоро появится — модуль ещё не подключён на бэкенде"
                  }
                  onClick={onCopy}
                >
                  {copying ? "Копирую…" : "⧉ Копировать"}
                </button>
                <button
                  type="button"
                  className="btn-sm btn-sm--danger"
                  disabled={archiving}
                  title="Убрать тест из каталога (в архив, без удаления истории)"
                  onClick={onArchive}
                >
                  {archiving ? "Архивирую…" : "В архив"}
                </button>
              </div>
            ) : (
              <div className="scenario-card__edit">
                <p className="scenario-card__code-note">
                  🔒 Код-сценарий — шаги правятся в коде или пересоздаются как свой тест (➕ Новый тест, с ИИ).
                  Управление ниже доступно для всех.
                </p>
                <button
                  type="button"
                  className="btn-sm"
                  disabled={copying || !groupsReady}
                  title={
                    groupsReady
                      ? "Скопировать этот сценарий как свой тест (можно будет менять и раскладывать по папкам)"
                      : "Копирование скоро появится — модуль ещё не подключён на бэкенде"
                  }
                  onClick={onCopy}
                >
                  {copying ? "Копирую…" : "⧉ Копировать как свой"}
                </button>
              </div>
            )}

            {isCustom && groupsReady && (
              <div className="catalog-move-fallback">
                <span className="hint">папка</span>
                <Select
                  value={currentGroupValue}
                  onChange={(v) => onMoveToGroup(v === "" ? null : v)}
                  options={groupOptions}
                  ariaLabel="Переместить тест в папку"
                  triggerClassName="catalog-move-fallback__trigger"
                />
                {moving && <span className="hint">перемещаю…</span>}
              </div>
            )}

            <div className="override-form">
              <Switch checked={eff.enabled ?? true} onChange={(v) => onToggle("enabled", v)} label="Включён" />
              <Switch
                checked={eff.quarantined ?? false}
                onChange={(v) => onToggle("quarantined", v)}
                label="Карантин"
              />
              <NotePopover scenarioId={scenario.id} initialNote={eff.note ?? ""} onSave={onNoteSave} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
