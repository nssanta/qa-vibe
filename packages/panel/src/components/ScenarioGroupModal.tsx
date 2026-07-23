import { useState } from "react";
import {
  createScenarioGroup,
  slugifyGroupName,
  updateScenarioGroup,
  type ScenarioGroup,
} from "../api/scenarioGroups";
import { useEscapeToClose } from "../hooks";
import { pushErrorToast, pushSuccessToast } from "./Toast";

/**
 * Модалка создания/правки именованного набора сценариев («Мои наборы»):
 * название + слаг (автогенерация из названия, поле остаётся редактируемым).
 * Состав набора (scenarioIds) приходит извне (чекбоксы каталога) — здесь его
 * только показываем счётчиком, не редактируем построчно.
 *
 * `editing` задан → правка существующего набора (name неизменен, PUT);
 * не задан → создание нового (POST).
 */
export function ScenarioGroupModal({
  scenarioIds,
  editing,
  onClose,
  onSaved,
}: {
  /** Id сценариев, из которых собирается/обновляется набор (чекбоксы каталога). */
  scenarioIds: string[];
  /** Набор для правки (name/title предзаполняются) — undefined для создания нового. */
  editing?: ScenarioGroup;
  onClose: () => void;
  onSaved: () => void;
}): JSX.Element {
  const [title, setTitle] = useState(editing?.title ?? "");
  const [name, setName] = useState(editing?.name ?? "");
  const [nameTouched, setNameTouched] = useState(editing !== undefined);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Escape закрывает модалку (в дополнение к клику по подложке).
  useEscapeToClose(true, onClose);

  const onTitleChange = (v: string): void => {
    setTitle(v);
    if (!nameTouched) setName(slugifyGroupName(v));
  };

  const trimmedTitle = title.trim();
  const trimmedName = name.trim();
  const nameValid = /^[a-z0-9-]+$/.test(trimmedName);
  const canSave = trimmedTitle !== "" && nameValid && scenarioIds.length > 0 && !saving;

  const onSubmit = async (): Promise<void> => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    try {
      if (editing !== undefined) {
        await updateScenarioGroup(editing.name, { title: trimmedTitle, scenarioIds });
        pushSuccessToast(`Набор «${trimmedTitle}» обновлён`);
      } else {
        await createScenarioGroup({ name: trimmedName, title: trimmedTitle, scenarioIds });
        pushSuccessToast(`Набор «${trimmedTitle}» сохранён`);
      }
      onSaved();
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      pushErrorToast(`Не удалось сохранить набор: ${msg}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" data-augmented-ui="tl-clip br-clip border">
        <div className="modal__title">{editing !== undefined ? "Изменить набор" : "Сохранить как набор"}</div>
        <p className="modal__body hint">
          {scenarioIds.length} сценари{scenarioIds.length === 1 ? "й" : scenarioIds.length < 5 ? "я" : "ев"} войдёт в
          набор — потом запускается одной кнопкой из «Моих наборов» на дашборде.
        </p>
        <div className="scenario-group-modal__fields">
          <label>
            Название
            <input
              type="text"
              placeholder="например, Смоук перед релизом"
              value={title}
              onChange={(e) => onTitleChange(e.target.value)}
              autoFocus
            />
          </label>
          <label>
            Идентификатор (slug)
            <input
              type="text"
              placeholder="smoke-release"
              value={name}
              disabled={editing !== undefined}
              onChange={(e) => {
                setNameTouched(true);
                setName(e.target.value);
              }}
            />
            {editing === undefined && !nameValid && trimmedName !== "" && (
              <span className="hint">только латиница, цифры и дефис</span>
            )}
          </label>
        </div>
        {error !== null && <div className="banner banner--error">{error}</div>}
        <div className="modal__actions">
          <button type="button" className="modal__btn-ghost" onClick={onClose}>
            Отмена
          </button>
          <button type="button" disabled={!canSave} onClick={() => void onSubmit()}>
            {saving ? "Сохраняю…" : editing !== undefined ? "Сохранить" : "Создать набор"}
          </button>
        </div>
      </div>
    </div>
  );
}
