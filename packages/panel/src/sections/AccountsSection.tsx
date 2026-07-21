import { useState, type FormEvent } from "react";
import "../styles/accounts.css";
import { ApiError } from "../api";
import {
  ROLE_OPTIONS,
  accountKey,
  deleteAccount,
  deleteSession,
  invalidateSession,
  listAccounts,
  listSessions,
  upsertAccount,
  type VaultAccount,
  type VaultRole,
  type VaultSession,
} from "../api/accounts";
import { ApiErrorBanner } from "../components/Banner";
import { confirmDialog } from "../components/ConfirmModal";
import { LiveDot } from "../components/LiveDot";
import { Select } from "../components/Select";
import { SkeletonRows } from "../components/Skeleton";
import { pushErrorToast, pushSuccessToast } from "../components/Toast";
import { ENV_LABELS, KNOWN_ENVS } from "../constants";
import { formatDateTime } from "../format";
import { useFetch } from "../hooks";

/** Команда e2e-захвата ручного входа — показывается в инструкции ниже. */
const CAPTURE_CMD =
  "QA_ENV=dev E2E_CAPTURE_HEADED=1 E2E_CAPTURE_EMAIL=you@example.com npm run auth:capture --workspace @qa/e2e";

/** Опции окружения для select формы аккаунта (переиспользуем подписи из constants.ts). */
const ENV_OPTIONS = KNOWN_ENVS.map((env) => ({ value: env, label: ENV_LABELS[env] ?? env }));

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

/**
 * Форма добавления/правки аккаунта vault. `initial === null` — создание нового;
 * иначе — правка существующего (идентифицирующие поля env/role/email в этом
 * случае показываются как есть, менять можно только пароль и заметку — они
 * составляют уникальный ключ на бэке, менять его через upsert нельзя, это
 * создало бы дублирующую запись, а не обновило текущую).
 */
function AccountForm({
  initial,
  onCancel,
  onSaved,
}: {
  initial: VaultAccount | null;
  onCancel: () => void;
  onSaved: () => void;
}): JSX.Element {
  const isEdit = initial !== null;
  const [env, setEnv] = useState(initial?.env ?? ENV_OPTIONS[0]?.value ?? "dev");
  const [role, setRole] = useState<VaultRole>(initial?.role ?? "user");
  const [email, setEmail] = useState(initial?.email ?? "");
  const [secret, setSecret] = useState("");
  const [note, setNote] = useState(initial?.note ?? "");
  const [saving, setSaving] = useState(false);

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

/** Блок «Аккаунты»: список vault-аккаунтов + форма добавления/правки + удаление. */
function AccountsBlock(): JSX.Element {
  const accountsQuery = useFetch((signal) => listAccounts(signal), { intervalMs: 20000 });
  const [formTarget, setFormTarget] = useState<"new" | VaultAccount | null>(null);
  const [deletingKeys, setDeletingKeys] = useState<Set<string>>(new Set());

  const accounts = accountsQuery.data?.accounts ?? [];
  const showSkeleton = accountsQuery.loading && accountsQuery.data === null;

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
    </section>
  );
}

/** Блок «Сессии»: сохранённые Playwright-сессии + инвалидация/удаление. */
function SessionsBlock(): JSX.Element {
  const sessionsQuery = useFetch((signal) => listSessions(signal), { intervalMs: 15000 });
  const [invalidatingIds, setInvalidatingIds] = useState<Set<string>>(new Set());
  const [deletingIds, setDeletingIds] = useState<Set<string>>(new Set());

  const sessions = sessionsQuery.data?.sessions ?? [];
  const showSkeleton = sessionsQuery.loading && sessionsQuery.data === null;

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
      </p>

      {sessionsQuery.error !== null && <ApiErrorBanner error={sessionsQuery.error} />}

      {showSkeleton && <SkeletonRows rows={3} cols={5} />}

      {!showSkeleton && sessions.length === 0 && (
        <div className="empty-state">
          <div className="empty-state__title">▸ Сессий пока нет</div>
          <div className="empty-state__hint">
            Появятся после ручного захвата входа (см. инструкцию ниже) — тогда прогоны смогут переиспользовать вход
            вместо повторной авторизации.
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
                <th>Email</th>
                <th>Создана</th>
                <th>Последний ОК</th>
                <th>Статус</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {sessions.map((s) => {
                const invalidating = invalidatingIds.has(s.id);
                const deleting = deletingIds.has(s.id);
                const isInvalid = s.invalid === true;
                return (
                  <tr key={s.id} className={isInvalid ? "table__row--danger" : undefined}>
                    <td>{s.env}</td>
                    <td>{s.role}</td>
                    <td>{s.email}</td>
                    <td>{formatDateTime(s.createdAt)}</td>
                    <td>{s.lastOkAt !== undefined ? formatDateTime(s.lastOkAt) : <span className="hint">—</span>}</td>
                    <td>
                      <SessionStatusPill invalid={isInvalid} />
                    </td>
                    <td>
                      <div className="acc-row-actions">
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
 * Раздел «Аккаунты»: vault-аккаунты для запуска под входом, сохранённые
 * Playwright-сессии и инструкция по разовому ручному входу (соцпровайдеры).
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
