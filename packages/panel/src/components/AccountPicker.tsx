import { accountKey, listAccounts, type VaultAccount } from "../api/accounts";
import { useFetch, useSelectedAccount } from "../hooks";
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
 * Значение — accountKey (см. api/accounts.ts, `env::role::email`) или ""
 * для «Гость (без входа)».
 */
export function AccountPicker({
  value,
  onChange,
  ariaLabel = "Аккаунт запуска",
  className,
}: {
  value?: string;
  onChange?: (accountKey: string) => void;
  ariaLabel?: string;
  className?: string;
}): JSX.Element {
  const [globalAccount, setGlobalAccount] = useSelectedAccount();
  const current = value ?? globalAccount;
  const setCurrent = onChange ?? setGlobalAccount;

  // Список аккаунтов — лёгкий справочник, редко меняется, но держим в
  // курсе изменений с раздела «Аккаунты» без ручного refresh.
  const accountsQuery = useFetch((signal) => listAccounts(signal), {
    intervalMs: 20000,
  });
  const accounts: VaultAccount[] = accountsQuery.data?.accounts ?? [];

  const options: SelectOption[] = [
    { value: "", label: "Гость (без входа)" },
    ...accounts.map((a) => ({
      value: accountKey(a),
      label: `${a.env} · ${a.role} · ${a.email}`,
    })),
  ];

  return (
    <Select
      value={current}
      onChange={setCurrent}
      options={options}
      ariaLabel={ariaLabel}
      triggerClassName={className}
    />
  );
}
