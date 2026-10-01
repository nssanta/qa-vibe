import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../api";
import {
  ROLE_OPTIONS,
  accountKey,
  cancelBrowserSessionCapture,
  createSession,
  listAccounts,
  type VaultAccount,
  type VaultRole,
} from "../api/accounts";
import { getActiveProject } from "../api/projects";
import { ENV_LABELS, KNOWN_ENVS } from "../constants";
import { useEscapeToClose, useFetch } from "../hooks";
import { defaultSessionCookie } from "../target";
import { Select } from "./Select";
import { BrowserSessionCaptureWorkspace } from "./BrowserSessionCaptureWorkspace";
import { pushErrorToast, pushSuccessToast } from "./Toast";
import { LocalSessionCaptureGuide } from "./LocalSessionCaptureGuide";

/** Generic session capture: managed browser, explicit import, or local manual CLI. */
/**
 * Аккаунт-цель мастера: либо реальный `VaultAccount` из vault (с карточки),
 * либо вручную введённые `env`/`role`/`email` (standalone-запуск, когда
 * подходящего аккаунта в vault может ещё не быть). Остальные метаданные
 * (service/plan/label/oauthProvider/...) в ручном случае просто отсутствуют —
 * весь код мастера ниже уже трактует их как опциональные (`??`/проверки на
 * `undefined`), так что более узкий `VaultAccount` подставляется сюда без
 * проблем.
 */
type WizardAccount = Pick<VaultAccount, "env" | "role" | "email"> &
  Partial<Omit<VaultAccount, "env" | "role" | "email">>;

/** Домены из storageState (уникальные, без ведущей точки) — для поля `domains` createSession. */
function domainsFromStorageState(parsed: unknown): string[] {
  if (typeof parsed !== "object" || parsed === null) return [];
  const cookies = (parsed as { cookies?: unknown }).cookies;
  if (!Array.isArray(cookies)) return [];
  const set = new Set<string>();
  for (const c of cookies) {
    if (typeof c === "object" && c !== null) {
      const d = (c as { domain?: unknown }).domain;
      if (typeof d === "string" && d !== "") set.add(d.replace(/^\./, ""));
    }
  }
  return Array.from(set);
}

type WizardPath = "browser" | "import" | "local";

const MAIN_PATHS: Array<{
  value: WizardPath;
  glyph: string;
  title: string;
  description: string;
  recommended?: boolean;
}> = [
  {
    value: "browser",
    glyph: "▣",
    title: "Войти в браузере",
    description:
      "Откроется отдельный чистый браузер; после входа ты явно подтвердишь сохранение сессии.",
    recommended: true,
  },
  {
    value: "import",
    glyph: "⊕",
    title: "Импорт cookie / storageState",
    description:
      "Если токен или JSON Playwright уже есть — сохранить его прямо сейчас.",
  },
  {
    value: "local",
    glyph: "⚙",
    title: "Локальный ручной захват",
    description:
      "Войти вручную в видимом браузере на своей машине, затем импортировать файл.",
  },
];

// ── Импорт готового состояния браузера ────────────────────────────────────

/** Форма сохранения готовой сессии (cookie ИЛИ полный storageState JSON). */
function TokenCaptureForm({
  account,
  onClose,
  onCreated,
}: {
  account: WizardAccount;
  onClose: () => void;
  onCreated: () => void;
}): JSX.Element {
  const [mode, setMode] = useState<"cookie" | "json">("cookie");

  // Активный проект — дефолты имени/домена куки сессии берём из sessionCookie*
  // цели проекта, подходящей под env этого аккаунта (задача #47), а не из
  // значения, захардкоженного под один конкретный продукт. Недоступность
  // проектов (404/501/ещё не подгрузились) не страшна — defaultSessionCookie
  // оставит домен пустым, если точная цель не определена.
  const activeProjectFetch = useFetch((signal) => getActiveProject(signal), {
    intervalMs: 30000,
  });
  const activeProject = activeProjectFetch.data?.project ?? null;
  const activeTarget = activeProjectFetch.data?.target ?? null;
  const cookieDefaults = defaultSessionCookie(
    activeProject,
    activeTarget,
    account.env,
  );

  // Имя/домен куки — предзаполняются дефолтом активной цели (см. выше), но
  // остаются редактируемым полем: держим их синхронизированными с дефолтом,
  // ПОКА пользователь не тронул поле вручную (данные о цели могут подгрузиться
  // уже после первого рендера — форма должна их подхватить).
  const [cookieName, setCookieName] = useState(cookieDefaults.name);
  const [cookieNameTouched, setCookieNameTouched] = useState(false);
  const [cookieValue, setCookieValue] = useState("");
  const [domain, setDomain] = useState(cookieDefaults.domain);
  const [domainTouched, setDomainTouched] = useState(false);
  useEffect(() => {
    if (!cookieNameTouched) setCookieName(cookieDefaults.name);
  }, [cookieDefaults.name, cookieNameTouched]);
  useEffect(() => {
    if (!domainTouched) setDomain(cookieDefaults.domain);
  }, [cookieDefaults.domain, domainTouched]);
  const [jsonText, setJsonText] = useState("");
  const [name, setName] = useState("");
  const [label, setLabel] = useState("");
  const [service, setService] = useState(account.service ?? "");
  const [expiresAt, setExpiresAt] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSave =
    !saving &&
    (mode === "cookie"
      ? cookieName.trim() !== "" &&
        cookieValue.trim() !== "" &&
        domain.trim() !== ""
      : jsonText.trim() !== "");

  const submit = async (): Promise<void> => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    try {
      let storageState: unknown;
      let domains: string[] | undefined;

      if (mode === "cookie") {
        const dom = domain.trim();
        storageState = {
          cookies: [
            {
              name: cookieName.trim(),
              value: cookieValue.trim(),
              domain: dom,
              path: "/",
              httpOnly: false,
              secure: true,
              sameSite: "Lax",
            },
          ],
          origins: [],
        };
        domains = [dom.replace(/^\./, "")];
      } else {
        try {
          storageState = JSON.parse(jsonText);
        } catch (err) {
          throw new Error(
            `Невалидный JSON storageState: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        const found = domainsFromStorageState(storageState);
        domains = found.length > 0 ? found : undefined;
      }

      await createSession({
        env: account.env,
        role: account.role,
        email: account.email,
        storageState,
        authMethod: "paste-token",
        ...(name.trim() !== "" ? { name: name.trim() } : {}),
        ...(label.trim() !== "" ? { label: label.trim() } : {}),
        ...(service.trim() !== "" ? { service: service.trim() } : {}),
        ...(expiresAt.trim() !== ""
          ? { expiresAt: new Date(expiresAt).toISOString() }
          : {}),
        ...(domains !== undefined ? { domains } : {}),
      });
      pushSuccessToast(`Сессия для «${account.email}» сохранена`);
      onCreated();
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      pushErrorToast(`Не удалось сохранить сессию: ${msg}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="acc-wizard-stage">
      <div
        className="acc-wizard-mode-toggle"
        role="group"
        aria-label="Формат ввода сессии"
      >
        <button
          type="button"
          className="btn-sm"
          aria-pressed={mode === "cookie"}
          onClick={() => setMode("cookie")}
        >
          Cookie
        </button>
        <button
          type="button"
          className="btn-sm"
          aria-pressed={mode === "json"}
          onClick={() => setMode("json")}
        >
          Полный storageState (JSON)
        </button>
      </div>

      {mode === "cookie" ? (
        <>
          <label>
            Имя куки сессии
            <input
              type="text"
              value={cookieName}
              onChange={(e) => {
                setCookieName(e.target.value);
                setCookieNameTouched(true);
              }}
              placeholder="session"
            />
          </label>
          <label>
            Значение куки «{cookieName.trim() !== "" ? cookieName.trim() : "…"}»
            <input
              type="text"
              value={cookieValue}
              onChange={(e) => setCookieValue(e.target.value)}
              placeholder="значение куки сессии"
              autoFocus
            />
          </label>
          <label>
            Домен
            <input
              type="text"
              value={domain}
              onChange={(e) => {
                setDomain(e.target.value);
                setDomainTouched(true);
              }}
              placeholder=".example.com"
            />
          </label>
        </>
      ) : (
        <label>
          storageState JSON
          <textarea
            value={jsonText}
            onChange={(e) => setJsonText(e.target.value)}
            placeholder='{"cookies":[...],"origins":[...]}'
            rows={6}
            autoFocus
          />
        </label>
      )}

      <div className="acc-wizard-fields-row">
        <label>
          Имя сессии
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="основная — оставь пустым"
          />
        </label>
        <label>
          Метка
          <input
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="например: резервная"
          />
        </label>
        <label>
          Сервис
          <input
            type="text"
            value={service}
            onChange={(e) => setService(e.target.value)}
            placeholder="web"
          />
        </label>
        <label>
          Истекает (опц.)
          <input
            type="datetime-local"
            value={expiresAt}
            onChange={(e) => setExpiresAt(e.target.value)}
          />
        </label>
      </div>

      {error !== null && <div className="banner banner--error">{error}</div>}

      <div className="modal__actions">
        <button type="button" className="modal__btn-ghost" onClick={onClose}>
          Отмена
        </button>
        <button type="button" disabled={!canSave} onClick={() => void submit()}>
          {saving ? "Сохраняю…" : "Сохранить сессию"}
        </button>
      </div>
    </div>
  );
}

// ── Шаг 2: управляемый браузер / локальные инструкции ───────────────────────

// ── Шаг 0 (опционально): выбор/ввод аккаунта для standalone-запуска ────────

/** Опции окружения для select шага 0 (тот же список, что и в форме аккаунта — см. AccountsSection). */
const WIZARD_ENV_OPTIONS = KNOWN_ENVS.map((env) => ({
  value: env,
  label: ENV_LABELS[env] ?? env,
}));

/**
 * Шаг 0 мастера при standalone-запуске (кнопка «+ Добавить сессию» в шапке
 * блока «Сессии», без готового аккаунта): выбрать существующий аккаунт из
 * vault ИЛИ ввести env/роль/email вручную — на случай, когда аккаунтов в
 * vault ещё нет вовсе (владелец иначе не может создать первую сессию).
 */
function AccountPickStage({
  onPick,
  onClose,
}: {
  onPick: (a: WizardAccount) => void;
  onClose: () => void;
}): JSX.Element {
  const accountsQuery = useFetch((signal) => listAccounts(signal));
  const projectQuery = useFetch((signal) => getActiveProject(signal));
  const envOptions = [
    ...new Set([
      ...(projectQuery.data?.project.targets.map((target) => target.env) ?? []),
      ...KNOWN_ENVS,
    ]),
  ];
  const accounts = accountsQuery.data?.accounts ?? [];

  const [mode, setMode] = useState<"existing" | "manual">(
    accounts.length > 0 ? "existing" : "manual",
  );
  const [selectedKey, setSelectedKey] = useState("");
  const [env, setEnv] = useState<string>(WIZARD_ENV_OPTIONS[0]?.value ?? "dev");
  const [role, setRole] = useState<VaultRole>("user");
  const [email, setEmail] = useState("");

  const canContinue =
    mode === "existing"
      ? selectedKey !== ""
      : env.trim() !== "" && email.trim() !== "";

  const submit = (): void => {
    if (mode === "existing") {
      const found = accounts.find((a) => accountKey(a) === selectedKey);
      if (found !== undefined) onPick(found);
      return;
    }
    onPick({ env: env.trim(), role, email: email.trim() });
  };

  return (
    <div className="acc-wizard-stage">
      <p className="modal__body">
        Сессии нужен аккаунт (env + роль + email) — выбери уже существующий из
        vault или введи данные прямо здесь, если подходящего аккаунта пока нет.
      </p>

      <div
        className="acc-wizard-mode-toggle"
        role="group"
        aria-label="Способ выбора аккаунта"
      >
        <button
          type="button"
          className="btn-sm"
          aria-pressed={mode === "existing"}
          disabled={accounts.length === 0}
          onClick={() => setMode("existing")}
        >
          Существующий аккаунт
        </button>
        <button
          type="button"
          className="btn-sm"
          aria-pressed={mode === "manual"}
          onClick={() => setMode("manual")}
        >
          Новый — ввести вручную
        </button>
      </div>

      {mode === "existing" ? (
        accounts.length === 0 ? (
          <p className="hint">
            Аккаунтов в vault пока нет — переключись на «Новый — ввести вручную»
            и укажи env/роль/email сам.
          </p>
        ) : (
          <label>
            Аккаунт
            <Select
              value={selectedKey}
              onChange={setSelectedKey}
              options={accounts.map((a) => ({
                value: accountKey(a),
                label: `${a.env} · ${a.role} · ${a.label !== undefined && a.label !== "" ? a.label : a.email}`,
              }))}
              ariaLabel="Аккаунт"
            />
          </label>
        )
      ) : (
        <div className="acc-wizard-fields-row">
          <label>
            Окружение
            <input
              value={env}
              onChange={(event) => setEnv(event.target.value)}
              list="session-environments"
              maxLength={120}
              required
            />
            <datalist id="session-environments">
              {envOptions.map((value) => (
                <option key={value} value={value} />
              ))}
            </datalist>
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
              autoFocus
            />
          </label>
        </div>
      )}

      <div className="modal__actions">
        <button type="button" className="modal__btn-ghost" onClick={onClose}>
          Отмена
        </button>
        <button type="button" disabled={!canContinue} onClick={submit}>
          Продолжить →
        </button>
      </div>
    </div>
  );
}

// ── Мастер целиком ──────────────────────────────────────────────────────────

/**
 * Мастер «Добавить сессию». Запускается двояко:
 *  - с карточки аккаунта (`account` передан) — env/role/email уже известны,
 *    сразу показываем шаг выбора способа входа (как раньше);
 *  - standalone из шапки блока «Сессии» (`account` НЕ передан — в т.ч. когда
 *    аккаунтов ещё нет вовсе) — первым шагом мастер сам просит выбрать
 *    аккаунт из vault либо ввести env/роль/email вручную (`AccountPickStage`
 *    выше), дальше — как обычно.
 */
export function AddSessionWizard({
  account,
  onClose,
  onCreated,
}: {
  /** Не задан ⇒ standalone-запуск: мастер первым шагом сам спросит аккаунт. */
  account?: WizardAccount;
  onClose: () => void;
  /** Сессия сохранена — обновить список сессий. */
  onCreated: () => void;
}): JSX.Element {
  const [target, setTarget] = useState<WizardAccount | null>(account ?? null);
  const [method, setMethod] = useState<WizardPath | null>(null);
  // Нужен именно ref: Escape/клик по фону должны освободить удалённый
  // headless Chromium до размонтирования модалки.
  const activeCaptureId = useRef<string | null>(null);
  const captureSavingRef = useRef(false);
  const [captureSaving, setCaptureSaving] = useState(false);
  const dismissInFlight = useRef(false);
  const [cancelling, setCancelling] = useState(false);
  const [dismissError, setDismissError] = useState<string | null>(null);
  const onCaptureSavingChange = useCallback((saving: boolean): void => {
    captureSavingRef.current = saving;
    setCaptureSaving(saving);
  }, []);
  const standalone = account === undefined;

  const dismiss = (afterCancel: () => void): void => {
    if (captureSavingRef.current || dismissInFlight.current) return;
    const captureId = activeCaptureId.current;
    if (captureId === null) {
      // Startup may still be pending. Its existing unmount handler will cancel
      // a late response, so this path remains immediately dismissible.
      afterCancel();
      return;
    }
    dismissInFlight.current = true;
    setCancelling(true);
    setDismissError(null);
    void cancelBrowserSessionCapture(captureId)
      .then(() => {
        activeCaptureId.current = null;
        afterCancel();
      })
      .catch((cause: unknown) => {
        if (cause instanceof ApiError && cause.status === 404) {
          // Expired, deleted or outside the current project: no accessible
          // capture remains here. Dismiss without claiming server cancellation.
          activeCaptureId.current = null;
          afterCancel();
          return;
        }
        setDismissError(
          `Не удалось отменить вход: ${cause instanceof Error ? cause.message : String(cause)}`,
        );
      })
      .finally(() => {
        dismissInFlight.current = false;
        setCancelling(false);
      });
  };

  const closeWizard = (): void => {
    dismiss(onClose);
  };

  const backToMethodChoice = (): void => {
    dismiss(() => setMethod(null));
  };

  // Escape закрывает мастер целиком (в дополнение к клику по подложке) — на
  // любом шаге. Открытая выпадашка Select внутри гасит свой Escape в фазе
  // capture, поэтому её закрытие не долетает сюда и мастер не схлопывается.
  useEscapeToClose(true, closeWizard);

  const methodLabel =
    method === null
      ? null
      : (MAIN_PATHS.find((path) => path.value === method)?.title ?? method);
  const showBareClose = method === "local" || method === "browser";

  // Шаг 0 (только standalone, пока аккаунт-цель ещё не выбран/не введён).
  if (target === null) {
    return (
      <div
        className="modal-scrim"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) closeWizard();
        }}
      >
        <div
          className="modal acc-wizard-modal"
          role="dialog"
          aria-modal="true"
          data-augmented-ui="tl-clip br-clip border"
        >
          <div className="modal__title">Добавить сессию — выбор аккаунта</div>
          <AccountPickStage onPick={setTarget} onClose={closeWizard} />
        </div>
      </div>
    );
  }

  return (
    <div
      className="modal-scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeWizard();
      }}
    >
      <div
        className="modal acc-wizard-modal"
        role="dialog"
        aria-modal="true"
        data-augmented-ui="tl-clip br-clip border"
      >
        <div className="modal__title">
          {method === null
            ? "Добавить сессию — способ входа"
            : `Добавить сессию — ${methodLabel}`}
        </div>
        <p className="modal__body hint">
          {target.env} · {target.role} · {target.email}
        </p>
        {captureSaving && (
          <p className="hint" role="status">
            Сохраняем сессию. Дождитесь результата перед закрытием.
          </p>
        )}
        {cancelling && (
          <p className="hint" role="status">
            Закрываем временный браузер…
          </p>
        )}
        {dismissError && (
          <div className="banner banner--error" role="alert">
            {dismissError}
          </div>
        )}

        {method === null ? (
          <>
            <p className="modal__body">
              Выберите, как получить состояние уже авторизованного браузера. Для
              обычной работы рекомендуем первый путь.
            </p>
            <div className="acc-wizard-methods">
              {MAIN_PATHS.map((path) => (
                <button
                  type="button"
                  key={path.value}
                  className={`acc-wizard-method${
                    path.recommended === true
                      ? " acc-wizard-method--recommended"
                      : ""
                  }`}
                  onClick={() => setMethod(path.value)}
                >
                  <span className="acc-wizard-method__glyph" aria-hidden="true">
                    {path.glyph}
                  </span>
                  <span className="acc-wizard-method__label">
                    <span>{path.title}</span>
                    <small>{path.description}</small>
                  </span>
                </button>
              ))}
            </div>
            {standalone && (
              <button
                type="button"
                className="link-button acc-wizard-back"
                onClick={() => setTarget(null)}
              >
                ← сменить аккаунт
              </button>
            )}
          </>
        ) : (
          <>
            <button
              type="button"
              className="link-button acc-wizard-back"
              disabled={captureSaving || cancelling}
              onClick={backToMethodChoice}
            >
              ← назад к выбору способа
            </button>

            {method === "browser" && (
              <BrowserSessionCaptureWorkspace
                account={target}
                onCreated={onCreated}
                onClose={closeWizard}
                onCaptureActiveChange={(id) => {
                  activeCaptureId.current = id;
                }}
                onSavingChange={onCaptureSavingChange}
              />
            )}
            {method === "import" && (
              <TokenCaptureForm
                account={target}
                onClose={closeWizard}
                onCreated={onCreated}
              />
            )}
            {method === "local" && <LocalSessionCaptureGuide />}
          </>
        )}

        {method === null && (
          <div className="modal__actions">
            <button
              type="button"
              className="modal__btn-ghost"
              onClick={closeWizard}
            >
              Отмена
            </button>
          </div>
        )}
        {showBareClose && (
          <div className="modal__actions">
            <button
              type="button"
              className="modal__btn-ghost"
              disabled={captureSaving || cancelling}
              onClick={closeWizard}
            >
              Закрыть
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
