import { useEffect, useRef, useState } from "react";
import {
  listProjects,
  updateProject,
  type ProjectDoc,
  type ProjectPackRef,
} from "../api/projects";
import type { RegisteredTestPack } from "../api/testPacks";
import { useEscapeToClose } from "../hooks";
import {
  availablePackChoices,
  findRegisteredPack,
  packRefKey,
  samePackRefs,
} from "../projectPacks";
import { ApiErrorBanner } from "./Banner";
import { Select } from "./Select";
import { pushSuccessToast } from "./Toast";

/** Registry choices are separate from the project's exact saved references. */
export function ProjectPacksPanel({
  project,
  registry,
  loading,
  registryError,
  onRetry,
  onSaved,
}: {
  project: ProjectDoc;
  registry: RegisteredTestPack[];
  loading: boolean;
  registryError: unknown;
  onRetry: () => void;
  onSaved: () => void;
}): JSX.Element {
  const [draft, setDraft] = useState<ProjectPackRef[] | null>(null);
  const [baseline, setBaseline] = useState<ProjectPackRef[]>([]);
  const [selected, setSelected] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saveInFlight = useRef(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const attached = project.packRefs ?? [];
  const editing = draft !== null;
  const refs = draft ?? attached;
  const choices = availablePackChoices(refs, registry);
  const unavailable = refs.filter((ref) => !findRegisteredPack(ref, registry));
  const changedElsewhere = editing && !samePackRefs(attached, baseline);
  const dirty = editing && !samePackRefs(draft, baseline);

  useEffect(() => {
    if (wasEditing.current && !editing) editButton.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  const close = (): void => {
    if (saveInFlight.current) return;
    setDraft(null);
    setError(null);
    setSelected("");
    editButton.current?.focus();
  };
  useEscapeToClose(editing && !saving, close);

  const save = async (): Promise<void> => {
    if (
      !draft ||
      !dirty ||
      saveInFlight.current ||
      changedElsewhere ||
      unavailable.length > 0
    )
      return;
    saveInFlight.current = true;
    setSaving(true);
    setError(null);
    let sent = false;
    try {
      await updateProject(project._id, { packRefs: draft });
      sent = true;
      const result = await listProjects();
      const saved = result.projects.find((item) => item._id === project._id);
      if (!saved || !samePackRefs(saved.packRefs ?? [], draft)) {
        throw new Error(
          "Сохранённые версии отличаются от выбранных. Обновите проект и проверьте пакеты.",
        );
      }
      setDraft(null);
      setSelected("");
      pushSuccessToast(
        `Пакеты проекта «${project.name}» сохранены и проверены`,
      );
      editButton.current?.focus();
      onSaved();
    } catch (err) {
      setError(
        `${sent ? "Изменение отправлено, но проверить сохранение не удалось. " : ""}${err instanceof Error ? err.message : String(err)}`,
      );
      if (sent) onSaved();
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  };

  return (
    <section
      className="project-packs"
      aria-label={`Пакеты проекта ${project.name}`}
    >
      <div className="project-targets__head">
        <span className="project-targets__title">Test packs</span>
        {!editing && (
          <button
            ref={editButton}
            type="button"
            className="btn-sm"
            onClick={() => {
              setBaseline(attached.map((ref) => ({ ...ref })));
              setDraft(attached.map((ref) => ({ ...ref })));
              setError(null);
            }}
          >
            Изменить пакеты
          </button>
        )}
      </div>
      <p className="hint">
        Подключаются точные версии из реестра. Универсальные шаги generic-web
        доступны всегда; готовые тесты появляются только у подключённых пакетов
        с исходниками.
      </p>
      {loading && (
        <p className="hint" role="status">
          Загрузка реестра пакетов…
        </p>
      )}
      {registryError != null && (
        <>
          <ApiErrorBanner error={registryError} />
          <button className="btn-sm" type="button" onClick={onRetry}>
            Повторить загрузку пакетов
          </button>
        </>
      )}
      {refs.length === 0 ? (
        <p className="hint">Подключённых пакетов нет.</p>
      ) : (
        <ul className="project-packs__list">
          {refs.map((ref, index) => {
            const pack = findRegisteredPack(ref, registry);
            return (
              <li
                key={`${packRefKey(ref)}:${index}`}
                className="project-packs__item"
              >
                <div>
                  <code>{packRefKey(ref)}</code>
                  {pack && (
                    <span className="hint">
                      {" "}
                      · {pack.title} ·{" "}
                      {pack.runtime ? "готовые тесты" : "шаги и шаблоны"}
                    </span>
                  )}
                  {!pack && !loading && registryError == null && (
                    <span className="chip chip--warn">
                      недоступен в реестре
                    </span>
                  )}
                </div>
                {editing && (
                  <button
                    type="button"
                    className="btn-sm btn-sm--danger"
                    disabled={saving}
                    aria-label={`Убрать ${packRefKey(ref)}`}
                    onClick={() => setDraft(refs.filter((_, i) => i !== index))}
                  >
                    Убрать
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {editing && (
        <>
          {!loading && registryError == null && unavailable.length > 0 && (
            <p className="hint" role="status">
              Удалите недоступные ссылки перед сохранением. Затем можно добавить
              поддерживаемую версию из реестра.
            </p>
          )}
          {choices.length > 0 && !loading && registryError == null && (
            <fieldset
              className="project-packs__add"
              disabled={saving || refs.length >= 32}
            >
              <Select
                value={selected}
                onChange={setSelected}
                options={[
                  { value: "", label: "Выберите пакет и версию" },
                  ...choices.map((pack) => ({
                    value: packRefKey(pack),
                    label: `${pack.title} · ${packRefKey(pack)}`,
                  })),
                ]}
                ariaLabel={`Пакет для проекта ${project.name}`}
              />
              <button
                type="button"
                className="btn-sm"
                disabled={
                  !choices.some((pack) => packRefKey(pack) === selected)
                }
                onClick={() => {
                  const pack = choices.find(
                    (item) => packRefKey(item) === selected,
                  );
                  if (pack)
                    setDraft([...refs, { id: pack.id, version: pack.version }]);
                  setSelected("");
                }}
              >
                Добавить пакет
              </button>
            </fieldset>
          )}
          {changedElsewhere && (
            <div className="banner banner--error" role="alert">
              Пакеты проекта изменились. Отмените правки и откройте редактор
              снова.
            </div>
          )}
          {error && (
            <div className="banner banner--error" role="alert">
              {error}
            </div>
          )}
          <div className="project-card__actions">
            <button
              type="button"
              className="btn-sm"
              disabled={
                saving ||
                loading ||
                registryError != null ||
                !dirty ||
                changedElsewhere ||
                unavailable.length > 0
              }
              onClick={() => void save()}
            >
              {saving ? "Сохраняю и проверяю…" : "Сохранить пакеты"}
            </button>
            <button
              type="button"
              className="btn-sm"
              disabled={saving}
              onClick={close}
            >
              Отмена
            </button>
          </div>
        </>
      )}
    </section>
  );
}
