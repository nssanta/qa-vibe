import { useState } from "react";
import { createProject, updateProject, type ProjectDoc } from "../api/projects";
import { useEscapeToClose } from "../hooks";
import { pushErrorToast, pushSuccessToast } from "./Toast";

/**
 * Модалка создания/правки проекта: название + заметка.
 *
 * `editing` задан → правка существующего проекта (PUT /projects/:id);
 * не задан → создание нового пустого проекта (POST /projects). Универсальные
 * шаблоны доступны в библиотеке, но не подмешиваются в данные проекта.
 *
 * После успеха вызывает `onSaved(project)` (созданный/обновлённый проект) —
 * вызывающий код решает, что делать дальше (напр. переключатель сразу делает
 * новый проект активным, а раздел управления просто обновляет список).
 */
export function ProjectModal({
  editing,
  onClose,
  onSaved,
}: {
  /** Проект для правки (предзаполняется) — undefined для создания нового. */
  editing?: ProjectDoc;
  onClose: () => void;
  onSaved: (project: ProjectDoc) => void;
}): JSX.Element {
  const [name, setName] = useState(editing?.name ?? "");
  const [note, setNote] = useState(editing?.note ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Escape закрывает модалку (в дополнение к клику по подложке).
  useEscapeToClose(true, onClose);

  const trimmedName = name.trim();
  const canSave = trimmedName !== "" && !saving;
  const isEdit = editing !== undefined;

  const onSubmit = async (): Promise<void> => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    try {
      if (isEdit) {
        const { project } = await updateProject(editing._id, {
          name: trimmedName,
          note: note.trim(),
        });
        pushSuccessToast(`Проект «${project.name}» обновлён`);
        onSaved(project);
      } else {
        const { project } = await createProject({
          name: trimmedName,
          ...(note.trim() !== "" ? { note: note.trim() } : {}),
        });
        pushSuccessToast(`Проект «${project.name}» создан`);
        onSaved(project);
      }
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      pushErrorToast(`Не удалось сохранить проект: ${msg}`);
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
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        data-augmented-ui="tl-clip br-clip border"
      >
        <div className="modal__title">
          {isEdit ? "Изменить проект" : "Новый проект"}
        </div>
        <p className="modal__body hint">
          {isEdit
            ? "Название и заметка проекта. Цели сайта настраиваются в карточке проекта."
            : "Новый проект начнётся пустым: добавь цель сайта, затем создай тест с ИИ, вручную или из библиотеки шаблонов."}
        </p>
        <div className="project-modal__fields">
          <label>
            Название
            <input
              type="text"
              placeholder="например, my-shop"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
          </label>
          <label>
            Заметка
            <input
              type="text"
              placeholder="опционально: для чего этот проект"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
        </div>
        {error !== null && <div className="banner banner--error">{error}</div>}
        <div className="modal__actions">
          <button type="button" className="modal__btn-ghost" onClick={onClose}>
            Отмена
          </button>
          <button
            type="button"
            disabled={!canSave}
            onClick={() => void onSubmit()}
          >
            {saving ? "Сохраняю…" : isEdit ? "Сохранить" : "Создать проект"}
          </button>
        </div>
      </div>
    </div>
  );
}
