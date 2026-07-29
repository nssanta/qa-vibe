import { useEffect, useMemo } from "react";
import {
  accountKey,
  listAccounts,
  listSessions,
  type VaultAccount,
  type VaultSession,
} from "../api/accounts";
import { useFetch, useSelectedAccount, useSelectedSession } from "../hooks";
import { Select, type SelectOption } from "./Select";

/**
 * Переиспользуемый выбор аккаунта запуска (гость/сохранённый vault-аккаунт).
 *
 * Два режима использования:
 *  - самодостаточный: без props — читает/пишет глобальный выбор аккаунта
 *    (useSelectedAccount, тот же паттерн, что и env в сайдбаре);
 *  - управляемый: передать `value`/`onChange` — тогда компонент не трогает
 *    глобальный стейт, значением рулит вызывающий код (напр. форма
 *    расписания, где выбор аккаунта не должен быть "глобальным").
 *
 * Значение аккаунта — accountKey (см. api/accounts.ts, `env::role::email`) или
 * "" для «Гость (без входа)». Именованная сессия хранится отдельно: "" означает
 * серверный автовыбор основной/последней живой сессии.
 */
export function AccountPicker({
  value,
  onChange,
  sessionName,
  onSessionChange,
  ariaLabel = "Аккаунт запуска",
  className,
}: {
  value?: string;
  onChange?: (accountKey: string) => void;
  sessionName?: string;
  onSessionChange?: (sessionName: string) => void;
  ariaLabel?: string;
  className?: string;
}): JSX.Element {
  const [globalAccount, setGlobalAccount] = useSelectedAccount();
  const [globalSession, setGlobalSession] = useSelectedSession();
  const current = value ?? globalAccount;
  const currentSession = sessionName ?? globalSession;
  const setCurrentAccount = onChange ?? setGlobalAccount;
  const setCurrentSession = onSessionChange ?? setGlobalSession;

  // Список аккаунтов — лёгкий справочник, редко меняется, но держим в
  // курсе изменений с раздела «Аккаунты» без ручного refresh.
  const accountsQuery = useFetch((signal) => listAccounts(signal), {
    intervalMs: 20000,
  });
  const accounts: VaultAccount[] = accountsQuery.data?.accounts ?? [];
  const sessionsQuery = useFetch((signal) => listSessions(signal), {
    intervalMs: 20000,
  });
  const sessions: VaultSession[] = sessionsQuery.data?.sessions ?? [];
  const selectedAccount = accounts.find(
    (account) => accountKey(account) === current,
  );
  const accountSessions = useMemo(
    () =>
      selectedAccount === undefined
        ? []
        : sessions
            .filter(
              (session) =>
                session.env === selectedAccount.env &&
                session.role === selectedAccount.role &&
                session.email === selectedAccount.email,
            )
            .sort((a, b) => {
              const aTime = a.lastOkAt ?? a.capturedAt ?? a.createdAt;
              const bTime = b.lastOkAt ?? b.capturedAt ?? b.createdAt;
              return bTime.localeCompare(aTime);
            }),
    [selectedAccount, sessions],
  );
  const validNamedSessions = accountSessions.filter(
    (session) => session.invalid !== true && (session.name ?? "") !== "",
  );
  const invalidCount = accountSessions.filter(
    (session) => session.invalid === true,
  ).length;

  const options: SelectOption[] = [
    { value: "", label: "Гость (без входа)" },
    ...accounts.map((a) => ({
      value: accountKey(a),
      label: `${a.env} · ${a.role} · ${a.email}`,
    })),
  ];
  const sessionOptions: SelectOption[] = [
    {
      value: "",
      label: accountSessions.some(
        (session) => session.invalid !== true && (session.name ?? "") === "",
      )
        ? "Основная сессия"
        : "Автовыбор последней живой",
    },
    ...validNamedSessions.map((session) => ({
      value: session.name ?? "",
      label: `${session.label?.trim() || session.name} · ${
        session.lastOkAt !== undefined ? "проверена" : "не проверена"
      }`,
    })),
  ];

  useEffect(() => {
    if (sessionsQuery.data === null) return;
    if (
      currentSession !== "" &&
      !validNamedSessions.some((session) => session.name === currentSession)
    ) {
      setCurrentSession("");
    }
  }, [
    currentSession,
    sessionsQuery.data,
    setCurrentSession,
    validNamedSessions,
  ]);

  const changeAccount = (next: string): void => {
    setCurrentAccount(next);
    setCurrentSession("");
  };

  return (
    <div className={`account-picker ${className ?? ""}`.trim()}>
      <Select
        value={current}
        onChange={changeAccount}
        options={options}
        ariaLabel={ariaLabel}
        triggerClassName="account-picker__account"
      />
      {selectedAccount !== undefined && (
        <div className="account-picker__session">
          <span className="account-picker__arrow" aria-hidden="true">
            →
          </span>
          <Select
            value={currentSession}
            onChange={setCurrentSession}
            options={sessionOptions}
            ariaLabel="Сессия аккаунта"
            triggerClassName="account-picker__session-select"
          />
          <span className="account-picker__state">
            {accountSessions.length === 0
              ? "Сессий нет — добавьте вход или выберите гостя"
              : invalidCount > 0
                ? `Невалидных: ${invalidCount}`
                : `${accountSessions.length} сесс.`}
          </span>
        </div>
      )}
    </div>
  );
}
