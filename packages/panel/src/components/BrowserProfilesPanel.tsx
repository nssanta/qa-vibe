import { useState } from "react";
import { ApiError } from "../api";
import {
  deleteBrowserProfile,
  getBrowserProfiles,
  type BrowserProfile,
} from "../api/browserProfiles";
import { useFetch } from "../hooks";
import { ApiErrorBanner, Banner } from "./Banner";
import { BrowserProfileModal } from "./BrowserProfileModal";
import { confirmDialog } from "./ConfirmModal";
import { IconChevron } from "./icons";
import { pushErrorToast, pushSuccessToast } from "./Toast";
import "../styles/scenario-groups.css";
import "../styles/browser-profiles.css";

/** Человекочитаемая подпись пресета сети (только пресеты — точные kbps профиль не хранит через эту панель). */
function networkLabel(n: BrowserProfile["network"]): string | null {
  if (n === undefined) return null;
  return typeof n === "string" ? n : "особые параметры";
}

/** Одна карточка профиля — по образцу scenario-group-card (см. ScenarioGroupsBoard). */
function ProfileCard({
  profile,
  deleting,
  onEdit,
  onDelete,
}: {
  profile: BrowserProfile;
  deleting: boolean;
  onEdit: () => void;
  onDelete: () => void;
}): JSX.Element {
  const net = networkLabel(profile.network);
  return (
    <div className="scenario-group-card">
      <div className="scenario-group-card__head">
        <strong>{profile.title}</strong>
        <span className="scenario-group-card__badge">{profile.name}</span>
      </div>
      <div className="chip-row">
        {profile.engine !== undefined && <span className="chip chip--muted">{profile.engine}</span>}
        {profile.channel !== undefined && profile.channel !== "" && <span className="chip chip--muted">{profile.channel}</span>}
        {profile.device !== undefined && profile.device !== "" && <span className="chip chip--muted">{profile.device}</span>}
        {net !== null && <span className="chip chip--muted">сеть: {net}</span>}
      </div>
      {profile.viewport !== undefined && (
        <span className="browser-profiles-panel__viewport">
          {profile.viewport.width}×{profile.viewport.height}
        </span>
      )}
      <div className="browser-profiles-panel__flags">
        {profile.clearCache === true && <span className="tag">очистка кэша</span>}
        {profile.clearCookies === true && <span className="tag">очистка кук</span>}
      </div>
      <div className="scenario-group-card__actions">
        <button type="button" className="link-button" onClick={onEdit}>
          ✎ Изменить
        </button>
        <button type="button" className="link-button" disabled={deleting} onClick={onDelete}>
          {deleting ? "удаляю…" : "удалить"}
        </button>
      </div>
    </div>
  );
}

/**
 * «Профили браузера» (задача #31) — свёрнутая по умолчанию карточка на
 * странице «Проекты»: список именованных профилей (встроенные + свои,
 * скоуп активного проекта) + CRUD (создать/изменить/удалить). Встроенные
 * профили (desktop-chrome/iphone-15/pixel-7/slow-3g-desktop) равноправны —
 * их тоже можно править/удалять, бэк их не защищает отдельно.
 *
 * Сам выбор профиля для запуска — в форме прогона на Дашборде и в fan-out
 * запуске набора (см. DashboardSection/ScenarioGroupConfigPanel) — эта
 * панель только управляет каталогом профилей.
 */
export function BrowserProfilesPanel(): JSX.Element {
  const [open, setOpen] = useState(false);
  const profilesQuery = useFetch((signal) => getBrowserProfiles(signal), { intervalMs: 20000 });
  const [modalTarget, setModalTarget] = useState<"new" | BrowserProfile | null>(null);
  const [deletingName, setDeletingName] = useState<string | null>(null);

  // Модуль может быть ещё не примонтирован бэкенд-агентом (404/501) — трактуем
  // как «модуль скоро появится», не как поломку (тот же паттерн, что и у
  // /groups, /catalog-groups и т.п. в остальной панели).
  const notReady =
    profilesQuery.error instanceof ApiError && (profilesQuery.error.status === 404 || profilesQuery.error.status === 501);
  const otherError = notReady ? null : profilesQuery.error;
  const profiles = profilesQuery.data?.profiles ?? [];
  const showSkeleton = profilesQuery.loading && profilesQuery.data === null;

  const onDelete = async (p: BrowserProfile): Promise<void> => {
    const ok = await confirmDialog({
      title: `Удалить профиль «${p.title}»?`,
      message: "Прогоны, уже ссылавшиеся на этот профиль по имени, не пострадают — удаляется только сам пресет.",
      confirmLabel: "Удалить",
      cancelLabel: "Отмена",
      danger: true,
    });
    if (!ok) return;
    setDeletingName(p.name);
    try {
      await deleteBrowserProfile(p.name);
      pushSuccessToast(`Профиль «${p.title}» удалён`);
      profilesQuery.refresh();
    } catch (err) {
      pushErrorToast(`Не удалось удалить профиль: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setDeletingName(null);
    }
  };

  return (
    <section className="panel-block" data-augmented-ui="tl-clip br-clip border">
      <div className="suite-accordion browser-profiles-panel">
        <button
          type="button"
          className="suite-accordion__header"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <IconChevron open={open} />
          <strong>Профили браузера</strong>
          {profiles.length > 0 && <span className="hint">{profiles.length}</span>}
        </button>

        {open && (
          <div className="browser-profiles-panel__body">
            <div className="browser-profiles-panel__toolbar">
              <p className="hint">
                Именованные пресеты «Состояния браузера» (движок/viewport/сеть/очистка) — прогон ссылается на профиль
                по имени вместо ручной настройки каждый раз (см. поле «Профиль браузера» в форме запуска).
              </p>
              {!notReady && (
                <button type="button" className="btn-sm" onClick={() => setModalTarget("new")}>
                  ＋ Новый профиль
                </button>
              )}
            </div>

            {notReady && (
              <Banner kind="info">Профили браузера скоро появятся — модуль ещё не подключён на бэкенде.</Banner>
            )}
            {!notReady && otherError !== null && <ApiErrorBanner error={otherError} />}

            {!notReady && showSkeleton && <p className="hint">Загружаю профили…</p>}

            {!notReady && !showSkeleton && profiles.length === 0 && (
              <div className="empty-state">
                <div className="empty-state__title">▸ Профилей пока нет</div>
                <div className="empty-state__hint">
                  Создай первый профиль кнопкой выше — он появится в выборе на форме запуска.
                </div>
              </div>
            )}

            {!notReady && profiles.length > 0 && (
              <div className="scenario-groups__list">
                {profiles.map((p) => (
                  <ProfileCard
                    key={p.name}
                    profile={p}
                    deleting={deletingName === p.name}
                    onEdit={() => setModalTarget(p)}
                    onDelete={() => void onDelete(p)}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {modalTarget !== null && (
        <BrowserProfileModal
          editing={modalTarget === "new" ? undefined : modalTarget}
          onClose={() => setModalTarget(null)}
          onSaved={() => profilesQuery.refresh()}
        />
      )}
    </section>
  );
}
