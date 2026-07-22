import { useState, type ReactNode } from "react";
import { ApiError } from "../api";
import {
  accountKey,
  createAccountGroup,
  deleteAccountGroup,
  updateAccountGroup,
  type AccountGroup,
  type VaultAccount,
} from "../api/accounts";
import { ApiErrorBanner, Banner } from "./Banner";
import { confirmDialog } from "./ConfirmModal";
import { Select, type SelectOption } from "./Select";
import { pushErrorToast, pushSuccessToast } from "./Toast";

/**
 * «Папки аккаунтов» — доска CRUD-папок поверх vault-аккаунтов, по образцу
 * `CatalogFolderBoard`/`ScenarioGroupsBoard` (та же визуальная логика: сетка
 * карточек-папок, инлайн-создание/переименование, удаление с подтверждением
 * и переносом содержимого в «Без папки»).
 *
 * В отличие от `CatalogFolderBoard` (drag&drop сценариев), перемещение
 * аккаунта между папками сделано БЕЗ DnD — компактным select'ом на каждой
 * карточке (см. ТЗ: drag-n-drop не обязателен). Рендер тела карточки
 * делегирован родителю (`renderCard`), сама доска добавляет вокруг нужную
 * раскладку по папкам и контрол переноса.
 */

/** Идентификатор виртуальной папки «без папки» (аккаунт без groupId). */
export const ACC_NO_GROUP_ID = "__none__";

/** Рендер тела одной карточки аккаунта — вся бизнес-логика (правка/сессия/удаление) у родителя. */
export type AccountCardRenderer = (account: VaultAccount) => ReactNode;

/** Собрать текстовое сообщение из произвольной ошибки (единообразно с остальной панелью). */
function describeErr(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** К какой папке относится аккаунт (пусто/отсутствие groupId ⇒ виртуальный корень). */
function folderIdOf(a: VaultAccount): string {
  return a.groupId !== undefined && a.groupId !== "" ? a.groupId : ACC_NO_GROUP_ID;
}

export function AccountFolderBoard({
  accounts,
  groups,
  groupsLoading,
  groupsNotReady,
  groupsOtherError,
  refreshGroups,
  movingKeys,
  onMoveAccount,
  renderCard,
}: {
  accounts: VaultAccount[];
  groups: AccountGroup[];
  groupsLoading: boolean;
  /** Бэк ещё не примонтировал /account-groups (404/501) — прячем CRUD, показываем заметку. */
  groupsNotReady: boolean;
  /** Прочая (не 404/501) ошибка загрузки папок — показываем баннером. */
  groupsOtherError: unknown;
  refreshGroups: () => void;
  /** Ключи аккаунтов (accountKey), для которых сейчас летит moveAccountToGroup. */
  movingKeys: ReadonlySet<string>;
  onMoveAccount: (account: VaultAccount, groupId: string | null) => void;
  renderCard: AccountCardRenderer;
}): JSX.Element {
  // ── CRUD папок ────────────────────────────────────────────────────────────
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newNote, setNewNote] = useState("");
  const [groupBusy, setGroupBusy] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameName, setRenameName] = useState("");
  const [renameNote, setRenameNote] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const startRename = (group: AccountGroup): void => {
    setRenamingId(group._id);
    setRenameName(group.name);
    setRenameNote(group.note ?? "");
  };

  const submitCreate = async (): Promise<void> => {
    const name = newName.trim();
    if (name === "") return;
    setGroupBusy(true);
    try {
      await createAccountGroup({ name, note: newNote.trim() !== "" ? newNote.trim() : undefined });
      setNewName("");
      setNewNote("");
      setCreating(false);
      refreshGroups();
      pushSuccessToast(`Папка «${name}» создана`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        pushErrorToast(`Папка с именем «${name}» уже существует — выбери другое название`);
      } else {
        pushErrorToast(`Не удалось создать папку: ${describeErr(err)}`);
      }
    } finally {
      setGroupBusy(false);
    }
  };

  const submitRename = async (group: AccountGroup): Promise<void> => {
    const name = renameName.trim();
    if (name === "") return;
    setGroupBusy(true);
    try {
      await updateAccountGroup(group._id, { name, note: renameNote.trim() !== "" ? renameNote.trim() : undefined });
      setRenamingId(null);
      refreshGroups();
      pushSuccessToast(`Папка переименована в «${name}»`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        pushErrorToast(`Папка с именем «${name}» уже существует — выбери другое название`);
      } else {
        pushErrorToast(`Не удалось переименовать папку: ${describeErr(err)}`);
      }
    } finally {
      setGroupBusy(false);
    }
  };

  const removeGroup = async (group: AccountGroup): Promise<void> => {
    const inside = accounts.filter((a) => folderIdOf(a) === group._id).length;
    const ok = await confirmDialog({
      title: `Удалить папку «${group.name}»?`,
      message:
        inside > 0
          ? `В ней ${inside} аккаунт(ов) — они не удалятся, а перейдут в «Без папки».`
          : "Папка пуста — аккаунты не пострадают.",
      confirmLabel: "Удалить папку",
      cancelLabel: "Отмена",
      danger: true,
    });
    if (!ok) return;
    setDeletingId(group._id);
    try {
      await deleteAccountGroup(group._id);
      refreshGroups();
      pushSuccessToast(`Папка «${group.name}» удалена`);
    } catch (err) {
      pushErrorToast(`Не удалось удалить папку: ${describeErr(err)}`);
    } finally {
      setDeletingId(null);
    }
  };

  // ── Раскладка по папкам ──────────────────────────────────────────────────
  const byContainer = new Map<string, VaultAccount[]>();
  byContainer.set(ACC_NO_GROUP_ID, []);
  for (const g of groups) byContainer.set(g._id, []);
  for (const a of accounts) {
    const cid = folderIdOf(a);
    const list = byContainer.get(cid);
    if (list !== undefined) list.push(a);
    else byContainer.get(ACC_NO_GROUP_ID)?.push(a);
  }

  const containers: { id: string; group: AccountGroup | undefined }[] = [
    { id: ACC_NO_GROUP_ID, group: undefined },
    ...groups.map((g) => ({ id: g._id, group: g })),
  ];

  const moveOptions: SelectOption[] = [
    { value: ACC_NO_GROUP_ID, label: "Без папки" },
    ...groups.map((g) => ({ value: g._id, label: g.name })),
  ];

  if (groupsNotReady) {
    return (
      <section className="panel-block acc-folders" data-augmented-ui="tl-clip br-clip border">
        <div className="panel-block__header">
          <h2>Папки аккаунтов</h2>
        </div>
        <Banner kind="info">
          Папки аккаунтов скоро появятся — модуль ещё не подключён на бэкенде. Список аккаунтов ниже работает как
          обычно.
        </Banner>
      </section>
    );
  }

  return (
    <section className="panel-block acc-folders" data-augmented-ui="tl-clip br-clip border">
      <div className="panel-block__header">
        <h2>Папки аккаунтов</h2>
        <div className="panel-block__header-actions">
          <span className="hint">{accounts.length} аккаунт(ов)</span>
          <button
            type="button"
            className="btn-sm"
            onClick={() => setCreating((v) => !v)}
            title="Завести новую папку для группировки аккаунтов"
          >
            {creating ? "отмена" : "+ Новая папка"}
          </button>
        </div>
      </div>

      {groupsOtherError !== null && groupsOtherError !== undefined && <ApiErrorBanner error={groupsOtherError} />}

      {creating && (
        <div className="acc-folder-create">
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

      {groupsLoading && groups.length === 0 && <p className="hint">Загружаю папки…</p>}

      {!groupsLoading && groups.length === 0 && accounts.length === 0 && (
        <div className="empty-state">
          <div className="empty-state__title">▸ Пока нечего раскладывать</div>
          <div className="empty-state__hint">Добавь первый аккаунт выше — потом заведёшь под него папки.</div>
        </div>
      )}

      {(groups.length > 0 || accounts.length > 0) && (
        <div className="acc-folders__grid">
          {containers.map(({ id, group }) => {
            const list = byContainer.get(id) ?? [];
            const isNone = group === undefined;
            const isRenaming = !isNone && renamingId === group._id;
            return (
              <div className={"acc-folder" + (isNone ? " acc-folder--none" : "")} key={id}>
                <div className="acc-folder__header">
                  {isRenaming ? (
                    <div className="acc-folder-create acc-folder-create--inline">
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
                      <div className="acc-folder__title">
                        <strong>{isNone ? "Без папки" : group.name}</strong>
                        <span className="hint">{list.length}</span>
                      </div>
                      {!isNone && group.note !== undefined && group.note !== "" && (
                        <p className="hint acc-folder__note">{group.note}</p>
                      )}
                      {!isNone && (
                        <div className="acc-folder__actions">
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

                <div className="acc-folder__body">
                  {list.length === 0 ? (
                    <div className="acc-folder__empty">
                      {isNone
                        ? "Здесь появятся аккаунты без папки."
                        : "Перемести сюда аккаунт селектом на карточке."}
                    </div>
                  ) : (
                    list.map((a) => {
                      const key = accountKey(a);
                      const busy = movingKeys.has(key);
                      return (
                        <div className="acc-folder-card" key={key}>
                          {renderCard(a)}
                          <div className="acc-folder-card__move">
                            <span className="hint">Папка</span>
                            <Select
                              value={id}
                              onChange={(v) => onMoveAccount(a, v === ACC_NO_GROUP_ID ? null : v)}
                              options={moveOptions}
                              ariaLabel={`Папка аккаунта ${a.email}`}
                              triggerClassName="acc-folder-card__move-trigger"
                            />
                            {busy && <span className="hint">перемещаю…</span>}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
