import { useState } from "react";
import { saveTarget, type TargetProfile } from "../api/projects";
import { useEscapeToClose } from "../hooks";
import { pushErrorToast, pushSuccessToast } from "./Toast";

/**
 * Модалка добавления/правки ЦЕЛИ проекта — профиля «сайт + креды». Именно эти
 * поля (адреса стенда и параметры cookie сессии) делают платформу generic: под
 * каждый продукт/окружение — свой набор адресов, не захардкоженный под maracuya.
 *
 * `editing` задан → правка (в payload уходит его `id`, бэк обновляет цель);
 * не задан → добавление новой цели.
 *
 * Заметку (note) форма не редактирует: эндпоинт сохранения цели её не принимает
 * (см. контракт в api/projects.ts) — не угадываем.
 */
export function TargetModal({
  projectId,
  editing,
  onClose,
  onSaved,
}: {
  projectId: string;
  editing?: TargetProfile;
  onClose: () => void;
  onSaved: () => void;
}): JSX.Element {
  const [name, setName] = useState(editing?.name ?? "");
  const [env, setEnv] = useState(editing?.env ?? "");
  const [webUrl, setWebUrl] = useState(editing?.webUrl ?? "");
  const [apiUrl, setApiUrl] = useState(editing?.apiUrl ?? "");
  const [adminUrl, setAdminUrl] = useState(editing?.adminUrl ?? "");
  const [cookieName, setCookieName] = useState(editing?.sessionCookieName ?? "");
  const [cookieDomain, setCookieDomain] = useState(editing?.sessionCookieDomain ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Escape закрывает модалку (в дополнение к клику по подложке).
  useEscapeToClose(true, onClose);

  const isEdit = editing !== undefined;
  const canSave =
    name.trim() !== "" &&
    env.trim() !== "" &&
    webUrl.trim() !== "" &&
    apiUrl.trim() !== "" &&
    !saving;

  const onSubmit = async (): Promise<void> => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    try {
      await saveTarget(projectId, {
        ...(isEdit ? { id: editing.id } : {}),
        name: name.trim(),
        env: env.trim(),
        webUrl: webUrl.trim(),
        apiUrl: apiUrl.trim(),
        ...(adminUrl.trim() !== "" ? { adminUrl: adminUrl.trim() } : {}),
        ...(cookieName.trim() !== "" ? { sessionCookieName: cookieName.trim() } : {}),
        ...(cookieDomain.trim() !== "" ? { sessionCookieDomain: cookieDomain.trim() } : {}),
      });
      pushSuccessToast(isEdit ? `Цель «${name.trim()}» обновлена` : `Цель «${name.trim()}» добавлена`);
      onSaved();
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      pushErrorToast(`Не удалось сохранить цель: ${msg}`);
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
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        data-augmented-ui="tl-clip br-clip border"
      >
        <div className="modal__title">{isEdit ? "Изменить цель" : "Новая цель"}</div>
        <p className="modal__body hint">
          Куда и под чем гоняем: адреса стенда (веб / API / админка) и параметры cookie сессии.
        </p>
        <div className="target-modal__fields">
          <label className="target-modal__field">
            Название цели
            <input
              type="text"
              placeholder="например, Прод"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
          </label>
          <label className="target-modal__field">
            Окружение (метка)
            <input
              type="text"
              placeholder="prod / staging / dev"
              value={env}
              onChange={(e) => setEnv(e.target.value)}
            />
          </label>
          <label className="target-modal__field target-modal__field--wide">
            URL веб-приложения
            <input
              type="text"
              placeholder="https://app.example.com"
              value={webUrl}
              onChange={(e) => setWebUrl(e.target.value)}
            />
          </label>
          <label className="target-modal__field target-modal__field--wide">
            URL API
            <input
              type="text"
              placeholder="https://api.example.com"
              value={apiUrl}
              onChange={(e) => setApiUrl(e.target.value)}
            />
          </label>
          <label className="target-modal__field target-modal__field--wide">
            URL админки <span className="hint">— опционально</span>
            <input
              type="text"
              placeholder="https://admin.example.com"
              value={adminUrl}
              onChange={(e) => setAdminUrl(e.target.value)}
            />
          </label>
          <label className="target-modal__field">
            Имя cookie сессии <span className="hint">— опционально</span>
            <input
              type="text"
              placeholder="session"
              value={cookieName}
              onChange={(e) => setCookieName(e.target.value)}
            />
          </label>
          <label className="target-modal__field">
            Домен cookie сессии <span className="hint">— опционально</span>
            <input
              type="text"
              placeholder=".example.com"
              value={cookieDomain}
              onChange={(e) => setCookieDomain(e.target.value)}
            />
          </label>
        </div>
        {error !== null && <div className="banner banner--error">{error}</div>}
        <div className="modal__actions">
          <button type="button" className="modal__btn-ghost" onClick={onClose}>
            Отмена
          </button>
          <button type="button" disabled={!canSave} onClick={() => void onSubmit()}>
            {saving ? "Сохраняю…" : isEdit ? "Сохранить" : "Добавить цель"}
          </button>
        </div>
      </div>
    </div>
  );
}
