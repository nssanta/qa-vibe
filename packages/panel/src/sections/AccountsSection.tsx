import { useState, type FormEvent } from "react";
import "../styles/accounts.css";
import { ApiError } from "../api";
import {
  AUTH_METHOD_OPTIONS,
  OAUTH_PROVIDER_OPTIONS,
  PLAN_OPTIONS,
  ROLE_OPTIONS,
  accountKey,
  deleteAccount,
  deleteSession,
  invalidateSession,
  listAccountGroups,
  listAccounts,
  listSessions,
  moveAccountToGroup,
  probeSession,
  upsertAccount,
  type AccountGroup,
  type VaultAccount,
  type VaultAccountStatus,
  type VaultAuthMethod,
  type VaultOAuthProvider,
  type VaultPlan,
  type VaultRole,
  type VaultSession,
} from "../api/accounts";
import { AccountFolderBoard } from "../components/AccountFolderBoard";
import { AddSessionWizard } from "../components/AddSessionWizard";
import { ApiErrorBanner } from "../components/Banner";
import { confirmDialog } from "../components/ConfirmModal";
import { LiveDot } from "../components/LiveDot";
import { Select, type SelectOption } from "../components/Select";
import { SkeletonRows } from "../components/Skeleton";
import { Switch } from "../components/Switch";
import { pushErrorToast, pushSuccessToast } from "../components/Toast";
import { ENV_LABELS, KNOWN_ENVS } from "../constants";
import { formatDateTime } from "../format";
import { emitGlobalRefresh, useFetch } from "../hooks";

/** Команда e2e-захвата ручного входа — показывается в общей инструкции ниже (см. также AddSessionWizard). */
const CAPTURE_CMD =
  "QA_ENV=dev E2E_CAPTURE_HEADED=1 E2E_CAPTURE_EMAIL=you@example.com npm run auth:capture --workspace @qa/e2e";

/** Опции окружения для select формы аккаунта (переиспользуем подписи из constants.ts). */
const ENV_OPTIONS = KNOWN_ENVS.map((env) => ({ value: env, label: ENV_LABELS[env] ?? env }));

/** Опции с ведущим «не указан» — для опциональных Select-полей формы аккаунта. */
const PLAN_SELECT_OPTIONS: SelectOption[] = [{ value: "", label: "— не указан —" }, ...PLAN_OPTIONS];
const AUTH_METHOD_SELECT_OPTIONS: SelectOption[] = [{ value: "", label: "— не указан —" }, ...AUTH_METHOD_OPTIONS];
const OAUTH_PROVIDER_SELECT_OPTIONS: SelectOption[] = [
  { value: "", label: "— не указан —" },
  ...OAUTH_PROVIDER_OPTIONS,
];

/** Человекочитаемая подпись метода входа по значению (для таблицы сессий). */
const AUTH_METHOD_LABELS: Record<string, string> = Object.fromEntries(
  AUTH_METHOD_OPTIONS.map((o) => [o.value, o.label]),
);

/** Цветной пилл-статус сохранённой сессии (жива/протухла) — в тон StatusBadge, но с русскими подписями. */
function SessionStatusPill({ invalid }: { invalid: boolean }): JSX.Element {
  const color = invalid ? "var(--c-err)" : "var(--c-ok)";
  return (
    <span
      className="badge"
      style={{ color }}
      title={
        invalid
          ? "Сессия помечена протухшей — прогоны запросят новый вход"
          : "Сессия рабочая — переиспользуется прогонами вместо повторного входа"
      }
    >
      <span className="badge__dot" aria-hidden="true" />
      {invalid ? "протухла" : "жива"}
    </span>
  );
}

/** Цветной пилл-статус аккаунта (активен/отключён). */
function AccountStatusPill({ status }: { status: VaultAccountStatus | undefined }): JSX.Element {
  const disabled = status === "disabled";
  const color = disabled ? "var(--text-muted)" : "var(--c-ok)";
  return (
    <span
      className="badge"
      style={{ color }}
      title={disabled ? "Аккаунт отключён логически (не удалён)" : "Аккаунт активен"}
    >
      <span className="badge__dot" aria-hidden="true" />
      {disabled ? "отключён" : "активен"}
    </span>
  );
}

/**
 * Форма добавления/правки аккаунта vault. `initial === null` — создание нового;
 * иначе — правка существующего (идентифицирующие поля env/role/email в этом
 * случае показываются как есть, менять можно только пароль и заметку — они
 * составляют уникальный ключ на бэке, менять его через upsert нельзя, это
 * создало бы дублирующую запись, а не обновило текущую).
 *
 * Метаданные менеджера сессий (label/service/plan/authMethod/oauthProvider) —
 * опциональны: пустые в payload не шлём (см. upsertAccount, «пустые не слать»).
 * `groupId`/`status` шлём ВСЕГДА (это управляемые Select/Switch с осмысленным
 * значением по умолчанию «без папки»/«активен», а не «не трогали» — в отличие
 * от свободных текстовых полей, где пусто значит «не указывать»).
 */
function AccountForm({
  initial,
  groups,
  onCancel,
  onSaved,
}: {
  initial: VaultAccount | null;
  groups: AccountGroup[];
  onCancel: () => void;
  onSaved: () => void;
}): JSX.Element {
  const isEdit = initial !== null;
  const [env, setEnv] = useState(initial?.env ?? ENV_OPTIONS[0]?.value ?? "dev");
  const [role, setRole] = useState<VaultRole>(initial?.role ?? "user");
  const [email, setEmail] = useState(initial?.email ?? "");
  const [secret, setSecret] = useState("");
  const [note, setNote] = useState(initial?.note ?? "");
  const [label, setLabel] = useState(initial?.label ?? "");
  const [service, setService] = useState(initial?.service ?? "");
  const [plan, setPlan] = useState<VaultPlan | "">(initial?.plan ?? "");
  const [authMethod, setAuthMethod] = useState<VaultAuthMethod | "">(initial?.authMethod ?? "");
  const [oauthProvider, setOauthProvider] = useState<VaultOAuthProvider | "">(initial?.oauthProvider ?? "");
  const [status, setStatus] = useState<VaultAccountStatus>(initial?.status ?? "active");
  const [groupId, setGroupId] = useState(initial?.groupId ?? "");
  const [saving, setSaving] = useState(false);

  const groupOptions: SelectOption[] = [
    { value: "", label: "— без папки —" },
    ...groups.map((g) => ({ value: g._id, label: g.name })),
  ];

  const canSave = env.trim() !== "" && email.trim() !== "";

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!canSave || saving) return;
    setSaving(true);
    try {
      await upsertAccount({
        env: env.trim(),
        role,
        email: email.trim(),
        ...(secret.trim() !== "" ? { secret: secret.trim() } : {}),
        ...(note.trim() !== "" ? { note: note.trim() } : {}),
        ...(label.trim() !== "" ? { label: label.trim() } : {}),
        ...(service.trim() !== "" ? { service: service.trim() } : {}),
        ...(plan !== "" ? { plan } : {}),
        ...(authMethod !== "" ? { authMethod } : {}),
        ...(authMethod === "oauth" && oauthProvider !== "" ? { oauthProvider } : {}),
        groupId,
        status,
      });
      pushSuccessToast(isEdit ? `Аккаунт «${email}» обновлён` : `Аккаунт «${email}» добавлен`);
      onSaved();
    } catch (err) {
      pushErrorToast(`Не удалось сохранить аккаунт: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="run-form acc-form" data-augmented-ui="tl-clip br-clip border" onSubmit={(e) => void submit(e)}>
      {isEdit ? (
        <div className="acc-form__identity">
          <span className="chip chip--muted">{initial.env}</span>
          <span className="chip chip--muted">{initial.role}</span>
          <strong>{initial.email}</strong>
        </div>
      ) : (
        <>
          <label>
            Окружение
            <Select value={env} onChange={setEnv} options={ENV_OPTIONS} ariaLabel="Окружение" />
          </label>
          <label>
            Роль
            <Select
              value={role}
              onChange={(v) => setRole(v as VaultRole)}
              options={ROLE_OPTIONS}
              ariaLabel="Роль"
            />
          </label>
          <label>
            Email
            <input
              type="text"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="qa@example.com"
              required
            />
          </label>
        </>
      )}
      <label>
        Пароль
        <input
          type="password"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          placeholder={isEdit ? "оставь пустым — не менять" : "опционально"}
        />
      </label>
      <label className="acc-form__note">
        Заметка
        <input
          type="text"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="например: для регресса"
        />
      </label>

      <label>
        Метка
        <input
          type="text"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="например: Яндекс-аккаунт QA #3"
        />
      </label>
      <label>
        Сервис
        <input
          type="text"
          value={service}
          onChange={(e) => setService(e.target.value)}
          placeholder="maracuya-web"
        />
      </label>
      <label>
        Тариф
        <Select
          value={plan}
          onChange={(v) => setPlan(v as VaultPlan | "")}
          options={PLAN_SELECT_OPTIONS}
          ariaLabel="Тариф"
        />
      </label>
      <label>
        Метод входа
        <Select
          value={authMethod}
          onChange={(v) => setAuthMethod(v as VaultAuthMethod | "")}
          options={AUTH_METHOD_SELECT_OPTIONS}
          ariaLabel="Метод входа"
        />
      </label>
      {authMethod === "oauth" && (
        <label>
          OAuth-провайдер
          <Select
            value={oauthProvider}
            onChange={(v) => setOauthProvider(v as VaultOAuthProvider | "")}
            options={OAUTH_PROVIDER_SELECT_OPTIONS}
            ariaLabel="OAuth-провайдер"
          />
        </label>
      )}
      <label>
        Папка
        <Select value={groupId} onChange={setGroupId} options={groupOptions} ariaLabel="Папка" />
      </label>
      <div className="acc-form__switch">
        <Switch
          checked={status === "active"}
          onChange={(next) => setStatus(next ? "active" : "disabled")}
          label="Аккаунт активен"
        />
      </div>

      <div className="actions">
        <button type="submit" disabled={!canSave || saving}>
          {saving ? "Сохраняю…" : isEdit ? "Сохранить" : "Добавить"}
        </button>
        <button type="button" className="wizard-btn-ghost" onClick={onCancel}>
          Отмена
        </button>
      </div>
    </form>
  );
}

/** Компактная карточка аккаунта — тело для доски папок (см. AccountFolderBoard). */
function AccountMiniCard({
  account,
  busy,
  onEdit,
  onAddSession,
  onDelete,
}: {
  account: VaultAccount;
  busy: boolean;
  onEdit: () => void;
  onAddSession: () => void;
  onDelete: () => void;
}): JSX.Element {
  const hasLabel = account.label !== undefined && account.label !== "";
  return (
    <div className="acc-mini-card">
      <div className="acc-mini-card__head">
        <strong>{hasLabel ? account.label : account.email}</strong>
        <AccountStatusPill status={account.status} />
      </div>
      {hasLabel && <span className="hint">{account.email}</span>}
      <div className="chip-row">
        <span className="chip chip--muted">{account.env}</span>
        <span className="chip chip--muted">{account.role}</span>
        {account.plan !== undefined && <span className="chip">{account.plan}</span>}
        {account.service !== undefined && account.service !== "" && (
          <span className="chip chip--muted">{account.service}</span>
        )}
      </div>
      {account.authMethod !== undefined && (
        <span className="hint">{AUTH_METHOD_LABELS[account.authMethod] ?? account.authMethod}</span>
      )}
      <div className="acc-row-actions">
        <button type="button" className="btn-sm" disabled={busy} onClick={onEdit}>
          Изменить
        </button>
        <button type="button" className="btn-sm" disabled={busy} onClick={onAddSession}>
          + Сессия
        </button>
        <button type="button" className="btn-sm btn-sm--danger" disabled={busy} onClick={onDelete}>
          {busy ? "…" : "Удалить"}
        </button>
      </div>
    </div>
  );
}

/**
 * Блок «Аккаунты»: список vault-аккаунтов + форма добавления/правки, доска
 * папок (AccountFolderBoard) и мастер «Добавить сессию» (AddSessionWizard),
 * запускаемый с конкретного аккаунта (env/role/email уже известны).
 */
function AccountsBlock(): JSX.Element {
  const accountsQuery = useFetch((signal) => listAccounts(signal), { intervalMs: 20000 });
  const groupsQuery = useFetch((signal) => listAccountGroups(signal), { intervalMs: 30000 });
  const [formTarget, setFormTarget] = useState<"new" | VaultAccount | null>(null);
  const [deletingKeys, setDeletingKeys] = useState<Set<string>>(new Set());
  const [movingKeys, setMovingKeys] = useState<Set<string>>(new Set());
  const [wizardTarget, setWizardTarget] = useState<VaultAccount | null>(null);

  const accounts = accountsQuery.data?.accounts ?? [];
  const showSkeleton = accountsQuery.loading && accountsQuery.data === null;

  // /account-groups может ещё не быть примонтирован бэкенд-агентом — 404/501
  // трактуем как «модуль скоро появится» (groupsNotReady), не как поломку.
  const groupsNotReady =
    groupsQuery.error instanceof ApiError && (groupsQuery.error.status === 404 || groupsQuery.error.status === 501);
  const groups = groupsQuery.data?.groups ?? [];
  const groupsOtherError = groupsNotReady ? null : groupsQuery.error;
  const groupNameById = new Map(groups.map((g) => [g._id, g.name]));

  const onSaved = (): void => {
    setFormTarget(null);
    accountsQuery.refresh();
  };

  const onDelete = async (a: VaultAccount): Promise<void> => {
    const ok = await confirmDialog({
      title: `Удалить аккаунт «${a.email}»?`,
      message: `${a.env} · ${a.role}. Пароль и заметка будут удалены из vault без возможности восстановления.`,
      confirmLabel: "Удалить",
      cancelLabel: "Отмена",
      danger: true,
    });
    if (!ok) return;

    const key = accountKey(a);
    setDeletingKeys((prev) => new Set(prev).add(key));
    try {
      await deleteAccount({ env: a.env, role: a.role, email: a.email });
      pushSuccessToast(`Аккаунт «${a.email}» удалён`);
      accountsQuery.refresh();
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || err.status === 501)) {
        pushErrorToast("Удаление аккаунтов пока не реализовано на бэке — функция скоро появится");
      } else {
        pushErrorToast(`Не удалось удалить: ${err instanceof Error ? err.message : String(err)}`);
      }
    } finally {
      setDeletingKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  /** Переместить аккаунт в папку (null — «Без папки») — доска папок и фолбэк-селект ведут сюда. */
  const onMoveAccount = async (a: VaultAccount, groupId: string | null): Promise<void> => {
    const key = accountKey(a);
    setMovingKeys((prev) => new Set(prev).add(key));
    try {
      await moveAccountToGroup({ env: a.env, role: a.role, email: a.email, groupId });
      pushSuccessToast(groupId === null ? `«${a.email}» — без папки` : `«${a.email}» перемещён`);
      accountsQuery.refresh();
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || err.status === 501)) {
        pushErrorToast("Перемещение по папкам пока не реализовано на бэке");
      } else {
        pushErrorToast(`Не удалось переместить «${a.email}»: ${err instanceof Error ? err.message : String(err)}`);
      }
    } finally {
      setMovingKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  return (
    <section className="panel-block" data-augmented-ui="tl-clip br-clip border">
      <div className="panel-block__header">
        <h2>Аккаунты</h2>
        <div className="acc-header-actions">
          <LiveDot updatedAt={accountsQuery.updatedAt} intervalMs={20000} stalled={accountsQuery.error !== null} />
          {formTarget === null && (
            <button type="button" className="btn-sm" onClick={() => setFormTarget("new")}>
              ＋ Добавить аккаунт
            </button>
          )}
        </div>
      </div>

      <p className="help-lead">
        QA-аккаунты для запуска сценариев под входом (env + роль + email). Пароль хранится в vault зашифрованным —
        наружу отдаётся только маска.
      </p>

      {accountsQuery.error !== null && <ApiErrorBanner error={accountsQuery.error} />}

      {formTarget !== null && (
        <AccountForm
          key={formTarget === "new" ? "new" : accountKey(formTarget)}
          initial={formTarget === "new" ? null : formTarget}
          groups={groups}
          onCancel={() => setFormTarget(null)}
          onSaved={onSaved}
        />
      )}

      {showSkeleton && <SkeletonRows rows={3} cols={5} />}

      {!showSkeleton && accounts.length === 0 && (
        <div className="empty-state">
          <div className="empty-state__title">▸ Аккаунтов пока нет</div>
          <div className="empty-state__hint">
            Добавь первый аккаунт кнопкой выше — он появится в выборе аккаунта запуска на Дашборде и в Каталоге.
          </div>
        </div>
      )}

      {accounts.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Env</th>
                <th>Роль</th>
                <th>Email</th>
                <th>Пароль</th>
                <th>Папка</th>
                <th>Заметка</th>
                <th>Обновлён</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {accounts.map((a) => {
                const key = accountKey(a);
                const busy = deletingKeys.has(key);
                return (
                  <tr key={key}>
                    <td>{a.env}</td>
                    <td>{a.role}</td>
                    <td>{a.email}</td>
                    <td>
                      {a.secretMask !== null ? (
                        <span className="acc-mask">{a.secretMask}</span>
                      ) : (
                        <span className="hint">не задан</span>
                      )}
                    </td>
                    <td>
                      {a.groupId !== undefined && a.groupId !== "" ? (
                        groupNameById.get(a.groupId) ?? <span className="hint">—</span>
                      ) : (
                        <span className="hint">без папки</span>
                      )}
                    </td>
                    <td>{a.note !== undefined && a.note !== "" ? a.note : <span className="hint">—</span>}</td>
                    <td>{formatDateTime(a.updatedAt)}</td>
                    <td>
                      <div className="acc-row-actions">
                        <button
                          type="button"
                          className="btn-sm"
                          disabled={busy}
                          onClick={() => setFormTarget(a)}
                        >
                          Изменить
                        </button>
                        <button
                          type="button"
                          className="btn-sm"
                          disabled={busy}
                          onClick={() => setWizardTarget(a)}
                        >
                          + Сессия
                        </button>
                        <button
                          type="button"
                          className="btn-sm btn-sm--danger"
                          disabled={busy}
                          onClick={() => void onDelete(a)}
                        >
                          {busy ? "…" : "Удалить"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {!showSkeleton && accounts.length > 0 && (
        <AccountFolderBoard
          accounts={accounts}
          groups={groups}
          groupsLoading={groupsQuery.loading}
          groupsNotReady={groupsNotReady}
          groupsOtherError={groupsOtherError}
          refreshGroups={groupsQuery.refresh}
          movingKeys={movingKeys}
          onMoveAccount={(a, groupId) => void onMoveAccount(a, groupId)}
          renderCard={(a) => (
            <AccountMiniCard
              account={a}
              busy={deletingKeys.has(accountKey(a)) || movingKeys.has(accountKey(a))}
              onEdit={() => setFormTarget(a)}
              onAddSession={() => setWizardTarget(a)}
              onDelete={() => void onDelete(a)}
            />
          )}
        />
      )}

      {wizardTarget !== null && (
        <AddSessionWizard
          account={wizardTarget}
          onClose={() => setWizardTarget(null)}
          onCreated={() => emitGlobalRefresh()}
        />
      )}
    </section>
  );
}

/** Блок «Сессии»: сохранённые Playwright-сессии + проверка живости/инвалидация/удаление. */
function SessionsBlock(): JSX.Element {
  const sessionsQuery = useFetch((signal) => listSessions(signal), { intervalMs: 15000 });
  const [invalidatingIds, setInvalidatingIds] = useState<Set<string>>(new Set());
  const [deletingIds, setDeletingIds] = useState<Set<string>>(new Set());
  const [probingIds, setProbingIds] = useState<Set<string>>(new Set());

  const sessions = sessionsQuery.data?.sessions ?? [];
  const showSkeleton = sessionsQuery.loading && sessionsQuery.data === null;

  const onProbe = async (s: VaultSession): Promise<void> => {
    setProbingIds((prev) => new Set(prev).add(s.id));
    try {
      const result = await probeSession(s.id);
      pushSuccessToast(
        result.alive
          ? `Сессия «${s.email}» жива${result.role !== undefined ? ` (роль: ${result.role})` : ""}`
          : `Сессия «${s.email}» протухла`,
      );
      sessionsQuery.refresh();
    } catch (err) {
      if (err instanceof ApiError && (err.status === 503 || err.status === 502)) {
        pushErrorToast("Проверить не удалось (стенд/сеть недоступны)");
      } else {
        pushErrorToast(`Не удалось проверить: ${err instanceof Error ? err.message : String(err)}`);
      }
    } finally {
      setProbingIds((prev) => {
        const next = new Set(prev);
        next.delete(s.id);
        return next;
      });
    }
  };

  const onInvalidate = async (s: VaultSession): Promise<void> => {
    setInvalidatingIds((prev) => new Set(prev).add(s.id));
    try {
      await invalidateSession(s.id);
      pushSuccessToast(`Сессия «${s.email}» помечена протухшей`);
      sessionsQuery.refresh();
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || err.status === 501)) {
        pushErrorToast("Пометка «протухла» скоро появится на бэке — пока недоступна");
      } else {
        pushErrorToast(`Не удалось пометить: ${err instanceof Error ? err.message : String(err)}`);
      }
    } finally {
      setInvalidatingIds((prev) => {
        const next = new Set(prev);
        next.delete(s.id);
        return next;
      });
    }
  };

  const onDelete = async (s: VaultSession): Promise<void> => {
    const ok = await confirmDialog({
      title: `Удалить сессию «${s.email}»?`,
      message: `${s.env} · ${s.role}, создана ${formatDateTime(s.createdAt)}. Прогонам под этим аккаунтом придётся войти заново.`,
      confirmLabel: "Удалить",
      cancelLabel: "Отмена",
      danger: true,
    });
    if (!ok) return;

    setDeletingIds((prev) => new Set(prev).add(s.id));
    try {
      await deleteSession(s.id);
      pushSuccessToast(`Сессия «${s.email}» удалена`);
      sessionsQuery.refresh();
    } catch (err) {
      pushErrorToast(`Не удалось удалить: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setDeletingIds((prev) => {
        const next = new Set(prev);
        next.delete(s.id);
        return next;
      });
    }
  };

  return (
    <section className="panel-block" data-augmented-ui="tl-clip br-clip border">
      <div className="panel-block__header">
        <h2>Сессии</h2>
        <LiveDot updatedAt={sessionsQuery.updatedAt} intervalMs={15000} stalled={sessionsQuery.error !== null} />
      </div>

      <p className="help-lead">
        Сохранённые Playwright-сессии (storageState) — переиспользуются прогонами вместо входа на каждый запуск.
        Кнопка «Проверить» дёргает серверный пробинг живости прямо сейчас, не дожидаясь следующего прогона.
      </p>

      {sessionsQuery.error !== null && <ApiErrorBanner error={sessionsQuery.error} />}

      {showSkeleton && <SkeletonRows rows={3} cols={5} />}

      {!showSkeleton && sessions.length === 0 && (
        <div className="empty-state">
          <div className="empty-state__title">▸ Сессий пока нет</div>
          <div className="empty-state__hint">
            Появятся после захвата входа — жми «+ Сессия» на строке аккаунта выше (мастер подскажет способ) или см.
            общую инструкцию ниже.
          </div>
        </div>
      )}

      {sessions.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Env</th>
                <th>Роль</th>
                <th>Сессия</th>
                <th>Метод</th>
                <th>Сервис</th>
                <th>Домены</th>
                <th>Создана</th>
                <th>Истекает</th>
                <th>Посл. ОК</th>
                <th>Проверено</th>
                <th>Статус</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {sessions.map((s) => {
                const invalidating = invalidatingIds.has(s.id);
                const deleting = deletingIds.has(s.id);
                const probing = probingIds.has(s.id);
                const isInvalid = s.invalid === true;
                const hasNameOrLabel =
                  (s.name !== undefined && s.name !== "") || (s.label !== undefined && s.label !== "");
                return (
                  <tr key={s.id} className={isInvalid ? "table__row--danger" : undefined}>
                    <td>{s.env}</td>
                    <td>{s.role}</td>
                    <td>
                      <div>{s.email}</div>
                      {hasNameOrLabel && (
                        <div className="hint">
                          {s.name !== undefined && s.name !== "" ? s.name : "основная"}
                          {s.label !== undefined && s.label !== "" ? ` · ${s.label}` : ""}
                        </div>
                      )}
                    </td>
                    <td>
                      {s.authMethod !== undefined ? (
                        AUTH_METHOD_LABELS[s.authMethod] ?? s.authMethod
                      ) : (
                        <span className="hint">—</span>
                      )}
                    </td>
                    <td>
                      {s.service !== undefined && s.service !== "" ? s.service : <span className="hint">—</span>}
                    </td>
                    <td>
                      {s.domains !== undefined && s.domains.length > 0 ? (
                        <div className="chip-row">
                          {s.domains.map((d) => (
                            <span className="chip chip--muted" key={d}>
                              {d}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="hint">—</span>
                      )}
                    </td>
                    <td>{formatDateTime(s.createdAt)}</td>
                    <td>{s.expiresAt !== undefined ? formatDateTime(s.expiresAt) : <span className="hint">—</span>}</td>
                    <td>{s.lastOkAt !== undefined ? formatDateTime(s.lastOkAt) : <span className="hint">—</span>}</td>
                    <td>
                      {s.lastProbeAt !== undefined ? formatDateTime(s.lastProbeAt) : <span className="hint">—</span>}
                    </td>
                    <td>
                      <SessionStatusPill invalid={isInvalid} />
                    </td>
                    <td>
                      <div className="acc-row-actions">
                        <button
                          type="button"
                          className="btn-sm"
                          disabled={probing}
                          onClick={() => void onProbe(s)}
                          title="Проверить живость сессии прямо сейчас"
                        >
                          {probing ? "проверяю…" : "Проверить"}
                        </button>
                        <button
                          type="button"
                          className="btn-sm"
                          disabled={invalidating || isInvalid}
                          onClick={() => void onInvalidate(s)}
                          title={isInvalid ? "Сессия уже помечена протухшей" : "Пометить протухшей"}
                        >
                          {invalidating ? "…" : "Пометить протухшей"}
                        </button>
                        <button
                          type="button"
                          className="btn-sm btn-sm--danger"
                          disabled={deleting}
                          onClick={() => void onDelete(s)}
                        >
                          {deleting ? "…" : "Удалить"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Инструкция по разовому ручному входу (напр. через Яндекс) — сворачиваемый блок. */
function ManualLoginGuide(): JSX.Element {
  const [open, setOpen] = useState(false);

  return (
    <section className="panel-block" data-augmented-ui="tl-clip br-clip border">
      <div className="suite-accordion acc-guide">
        <button
          type="button"
          className="suite-accordion__header acc-guide__header"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span aria-hidden="true">{open ? "▾" : "▸"}</span>
          <strong>Ручной вход через Яндекс (и другие соцпровайдеры) — как сохранить сессию</strong>
        </button>
        {open && (
          <div className="acc-guide__body">
            <p className="hint">
              Актуальный способ — кнопка «+ Сессия» на строке аккаунта выше (мастер «Добавить сессию») даёт точную
              команду под конкретный env/email. Ниже — общая инструкция для быстрого ознакомления.
            </p>
            <p>
              Некоторые сценарии требуют входа через соцпровайдера (например, Яндекс), который нельзя пройти
              программно паролем. Для них — разовый ручной вход прямо на машине разработчика:
            </p>
            <ol className="acc-guide__steps">
              <li>
                Запусти локально в <code>packages/e2e</code>:
                <pre className="acc-guide__cmd">{CAPTURE_CMD}</pre>
              </li>
              <li>
                Откроется окно браузера — войди в нём вручную (в т.ч. через Яндекс). Как только приложение
                перестанет считать тебя гостем, окно закроется само.
              </li>
              <li>
                Сессия захватывается локально и сохраняется в vault — появится в списке «Сессии» выше и будет
                переиспользоваться прогонами под этим аккаунтом вместо повторного входа.
              </li>
            </ol>
            <p className="hint">
              Сессия не вечная: если её пометят протухшей выше (или сайт разлогинит) — вход нужно будет повторить.
            </p>
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * Раздел «Аккаунты»: vault-аккаунты для запуска под входом (с папками и
 * расширенными метаданными), сохранённые Playwright-сессии (с пробингом
 * живости и мастером добавления) и инструкция по разовому ручному входу.
 */
export function AccountsSection(): JSX.Element {
  return (
    <div className="page">
      <AccountsBlock />
      <SessionsBlock />
      <ManualLoginGuide />
    </div>
  );
}
