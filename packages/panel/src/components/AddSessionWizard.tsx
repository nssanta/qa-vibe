import { useEffect, useState } from "react";
import {
  AUTH_METHOD_OPTIONS,
  BROWSER_SESSION_CAPTURE_TODO,
  OAUTH_PROVIDER_OPTIONS,
  ROLE_OPTIONS,
  accountKey,
  createSession,
  listAccounts,
  type VaultAccount,
  type VaultAuthMethod,
  type VaultRole,
} from "../api/accounts";
import { getActiveProject } from "../api/projects";
import { ENV_LABELS, KNOWN_ENVS } from "../constants";
import { useEscapeToClose, useFetch } from "../hooks";
import { defaultSessionCookie } from "../target";
import { Select } from "./Select";
import { pushErrorToast, pushSuccessToast } from "./Toast";

/**
 * Мастер «Добавить сессию» — модалка по образцу `ScenarioGroupModal`
 * (оверлей + панель augmented-ui), но вместо списка внутренних auth-методов
 * показывает три понятных пользовательских пути:
 *  - войти в управляемом браузере (пока disabled: backend capture API отсутствует);
 *  - импортировать cookie или полный Playwright storageState;
 *  - advanced auto-login через локальный capture CLI.
 *
 * Pack-specific методы (OTP/OAuth/tier/admin/guest) не конкурируют с основным
 * выбором и убраны под «Для конкретного набора тестов».
 *
 * Плюс необязательный ШАГ 0 (см. `AccountPickStage` ниже) — когда мастер
 * запущен НЕ с карточки конкретного аккаунта (`account` не передан), а
 * standalone из шапки блока «Сессии» (в т.ч. когда аккаунтов ещё нет вовсе).
 */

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

/**
 * Команда `auth:capture` с подставленными env/email/ролью аккаунта — см.
 * `packages/e2e/src/auth/captureSession.ts` (единственный CLI, реально
 * читающий эти переменные: `resolveEmail`/`resolvePassword`/`isHeaded`/
 * `E2E_CAPTURE_ROLE`).
 */
function captureCmd(
  account: WizardAccount,
  opts: { headed: boolean; withPasswordPlaceholder?: boolean },
): string {
  const parts = [
    `QA_ENV=${account.env}`,
    ...(opts.headed ? ["E2E_CAPTURE_HEADED=1"] : []),
    `E2E_CAPTURE_EMAIL=${account.email}`,
    ...(opts.withPasswordPlaceholder === true
      ? ["E2E_CAPTURE_PASSWORD=<пароль>"]
      : []),
    `E2E_CAPTURE_ROLE=${account.role}`,
    "npm run auth:capture --workspace @qa/e2e",
  ];
  return parts.join(" ");
}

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

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    pushSuccessToast("Команда скопирована в буфер");
  } catch {
    pushErrorToast("Не удалось скопировать — выдели текст вручную");
  }
}

/** Копируемый блок команды (моноширинный, кнопка «Копировать» рядом). */
function CopyableCmd({ cmd }: { cmd: string }): JSX.Element {
  return (
    <div className="acc-wizard-cmd-row">
      <pre className="acc-guide__cmd acc-wizard-cmd">{cmd}</pre>
      <button
        type="button"
        className="btn-sm"
        onClick={() => void copyText(cmd)}
      >
        ⧉ Копировать
      </button>
    </div>
  );
}

/** Глифы карточек способа (шаг 1) — монохромные символы в тон остальной панели. */
const METHOD_GLYPH: Record<VaultAuthMethod, string> = {
  password: "⚿",
  otp: "✉",
  "paste-token": "⊕",
  oauth: "⇄",
  "tier-seed": "◆",
  "admin-token": "⚑",
  guest: "○",
};

type WizardPath = "browser" | "import" | "auto" | VaultAuthMethod;

const MAIN_PATHS: Array<{
  value: Extract<WizardPath, "browser" | "import" | "auto">;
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
      "Откроется настоящее окно сайта; после входа сессия сохранится автоматически.",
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
    value: "auto",
    glyph: "⚙",
    title: "Advanced: автовход",
    description:
      "Технический вход по паролю через локальный capture CLI без ручного окна.",
  },
];

// ── Шаг 2: paste-token / admin-token — работают прямо из панели ────────────

/** Форма сохранения готовой сессии (cookie ИЛИ полный storageState JSON). */
function TokenCaptureForm({
  account,
  method,
  onClose,
  onCreated,
}: {
  account: WizardAccount;
  method: "paste-token" | "admin-token";
  onClose: () => void;
  onCreated: () => void;
}): JSX.Element {
  const [mode, setMode] = useState<"cookie" | "json">("cookie");

  // Активный проект — дефолты имени/домена куки сессии берём из sessionCookie*
  // цели проекта, подходящей под env этого аккаунта (задача #47), а не из
  // значения, захардкоженного под один конкретный продукт. Недоступность
  // проектов (404/501/ещё не подгрузились) не страшна — defaultSessionCookie
  // сам откатится на нейтральные плейсхолдеры ("session" / ".example.com").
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
        authMethod: method,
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

function BrowserLoginReadiness({
  account,
}: {
  account: WizardAccount;
}): JSX.Element {
  const fallbackCmd = captureCmd(account, { headed: true });
  return (
    <div className="acc-wizard-stage">
      <p className="modal__body">
        Это будет основной путь: панель откроет отдельный Playwright-браузер, вы
        войдёте на сайте как обычно, а сессия сохранится в vault.
      </p>
      <div className="acc-wizard-readiness" role="status">
        <strong>Пока недоступно: серверный захват ещё не подключён.</strong>
        <p className="hint">
          Кнопка намеренно выключена — панель не имитирует успешный вход и не
          отправляет запрос в отсутствующий endpoint.
        </p>
        <code>{BROWSER_SESSION_CAPTURE_TODO}</code>
      </div>
      <button
        type="button"
        disabled
        title="Нужен backend endpoint управляемого browser capture"
      >
        Открыть окно входа
      </button>
      <details className="acc-wizard-advanced">
        <summary>Временный локальный способ для разработчика</summary>
        <p className="hint">
          Эта команда откроет headed-браузер локального e2e. После входа capture
          загрузит storageState в vault.
        </p>
        <CopyableCmd cmd={fallbackCmd} />
      </details>
    </div>
  );
}

function PasswordInstruction({
  account,
}: {
  account: WizardAccount;
}): JSX.Element {
  const cmd = captureCmd(account, {
    headed: false,
    withPasswordPlaceholder: true,
  });
  return (
    <div className="acc-wizard-stage">
      <p className="modal__body">
        Программный вход по паролю — headless, без участия человека (нативный{" "}
        <code>POST /users/login</code> изнутри страницы). Выполни ЛОКАЛЬНО в{" "}
        <code>packages/e2e</code> (не из браузера панели):
      </p>
      <CopyableCmd cmd={cmd} />
      <p className="hint">
        Если обычный парольный вход для этого аккаунта не проходит (доп.
        проверка) — запусти ручной захват с <code>E2E_CAPTURE_HEADED=1</code>{" "}
        вместо пароля и войди в открывшемся окне сам (см. карточки
        «OAuth»/«Email-код (OTP)» — команда та же, без пароля).
      </p>
      <p className="hint">
        После захвата сессия автоматически попадёт в vault (см.{" "}
        <code>uploadSessionToVault</code> в <code>auth:capture</code>) и
        появится в списке выше.
      </p>
    </div>
  );
}

function OtpInstruction({ account }: { account: WizardAccount }): JSX.Element {
  const cmd = captureCmd(account, { headed: true });
  return (
    <div className="acc-wizard-stage">
      <p className="modal__body">
        Вход с email-кодом (OTP) этот мастер программно не проходит — запусти
        ручной (headed) захват и введи код из настоящего письма в открывшемся
        окне:
      </p>
      <CopyableCmd cmd={cmd} />
      <p className="hint">
        Автоматическое получение кода без ручного ввода (стратегия{" "}
        <code>codeRetriever</code>: env/mongo/hitl/grafana, см.{" "}
        <code>QA_CODE_STRATEGY</code>) используется только в фоновом{" "}
        <code>global-setup</code> обычных прогонов e2e для тира «user» — в этом
        ручном захвате код всё равно вводится руками из реального письма.
      </p>
      <p className="hint">После захвата сессия появится в списке выше.</p>
    </div>
  );
}

function OauthInstruction({
  account,
}: {
  account: WizardAccount;
}): JSX.Element {
  const cmd = captureCmd(account, { headed: true });
  const providerLabel =
    account.oauthProvider !== undefined
      ? OAUTH_PROVIDER_OPTIONS.find((o) => o.value === account.oauthProvider)
          ?.label
      : undefined;
  return (
    <div className="acc-wizard-stage">
      <p className="modal__body">
        OAuth (вход через соцпровайдера) программно не проходится — запусти
        ручной (headed) захват и войди через провайдера в открывшемся окне:
      </p>
      <CopyableCmd cmd={cmd} />
      <p className="hint">
        {providerLabel !== undefined
          ? `Провайдер аккаунта: «${providerLabel}» — выбери именно его в открывшемся окне.`
          : "Провайдер аккаунта не указан в форме — выбери нужного соцпровайдера в открывшемся окне (поле «OAuth-провайдер» в форме аккаунта — только для учёта, на сам вход не влияет)."}
      </p>
      <p className="hint">
        Окно закроется автоматически, как только приложение перестанет считать
        вход гостевым. Сессия появится в списке выше.
      </p>
    </div>
  );
}

function TierSeedInstruction({
  account,
}: {
  account: WizardAccount;
}): JSX.Element {
  const plan = account.plan ?? "free";
  const seedEmail = `qa-tier-${plan}@maracuya.dev`;
  const seedCmd = `QA_ENV=${account.env} npm run test --workspace @qa/e2e -- --project=web-${plan}`;
  const captureCmdStr = `QA_ENV=${account.env} E2E_CAPTURE_EMAIL=${seedEmail} E2E_CAPTURE_PASSWORD=<пароль сидинга> E2E_CAPTURE_ROLE=user npm run auth:capture --workspace @qa/e2e`;
  const isSeedEmail = account.email === seedEmail;
  return (
    <div className="acc-wizard-stage">
      <p className="modal__body">
        Тарифный сидинг работает ТОЛЬКО для 4 фиксированных QA-аккаунтов (
        <code>qa-tier-free/air/plus/pro@maracuya.dev</code>
        ), не для произвольного email. Сидинг (upsert в Mongo + выставление
        тарифа) происходит автоматически в начале ЛЮБОГО прогона e2e на
        окружении с internal-seeding (dev/local) — например, для тарифа «{plan}
        »:
      </p>
      <CopyableCmd cmd={seedCmd} />
      <p className="hint">
        Это не просто сидинг — команда прогонит и сами тесты тарифа «{plan}».
        Побочным эффектом сеются/логинятся сразу все 4 тарифа (см.{" "}
        <code>global-setup.ts</code> → <code>setupTierSession</code>), а
        результат — ЛОКАЛЬНЫЙ storageState (<code>.auth/tier-{plan}.json</code>
        ): в vault (этот список) он автоматически НЕ попадает.
      </p>
      <p className="modal__body">
        Чтобы сессия появилась в этом списке — сохрани её отдельно тем же
        паролем сидинга (см. переменную <code>E2E_TIER_SEED_PASSWORD</code> в{" "}
        <code>packages/e2e/src/config.ts</code>):
      </p>
      <CopyableCmd cmd={captureCmdStr} />
      {!isSeedEmail && (
        <p className="hint">
          Email этого аккаунта («{account.email}») отличается от тарифного
          qa-аккаунта («{seedEmail}») — команды выше намеренно используют
          тарифный email, а не email текущего аккаунта.
        </p>
      )}
      <p className="hint">
        После второй команды сессия появится в списке выше.
      </p>
    </div>
  );
}

function GuestInstruction({ onClose }: { onClose: () => void }): JSX.Element {
  return (
    <div className="acc-wizard-stage">
      <p className="modal__body">
        Гостю сохранённая сессия не нужна — гостевой bootstrap выполняется
        заново на каждый прогон (см. <code>global-setup.ts</code> →{" "}
        <code>bootstrapGuest</code>). Сохранять здесь нечего.
      </p>
      <div className="modal__actions">
        <button type="button" onClick={onClose}>
          Понятно
        </button>
      </div>
    </div>
  );
}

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
            <Select
              value={env}
              onChange={setEnv}
              options={WIZARD_ENV_OPTIONS}
              ariaLabel="Окружение"
            />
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
  /** Сессия сохранена (paste-token/admin-token) — обновить список сессий. */
  onCreated: () => void;
}): JSX.Element {
  const [target, setTarget] = useState<WizardAccount | null>(account ?? null);
  const [method, setMethod] = useState<WizardPath | null>(null);
  const standalone = account === undefined;

  // Escape закрывает мастер целиком (в дополнение к клику по подложке) — на
  // любом шаге. Открытая выпадашка Select внутри гасит свой Escape в фазе
  // capture, поэтому её закрытие не долетает сюда и мастер не схлопывается.
  useEscapeToClose(true, onClose);

  const methodLabel =
    method === null
      ? null
      : (MAIN_PATHS.find((path) => path.value === method)?.title ??
        AUTH_METHOD_OPTIONS.find((option) => option.value === method)?.label ??
        method);
  const showBareClose =
    method !== null &&
    method !== "guest" &&
    method !== "import" &&
    method !== "paste-token" &&
    method !== "admin-token";

  // Шаг 0 (только standalone, пока аккаунт-цель ещё не выбран/не введён).
  if (target === null) {
    return (
      <div
        className="modal-scrim"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          className="modal acc-wizard-modal"
          role="dialog"
          aria-modal="true"
          data-augmented-ui="tl-clip br-clip border"
        >
          <div className="modal__title">Добавить сессию — выбор аккаунта</div>
          <AccountPickStage onPick={setTarget} onClose={onClose} />
        </div>
      </div>
    );
  }

  return (
    <div
      className="modal-scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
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
            <details className="acc-wizard-advanced">
              <summary>
                Для конкретного набора тестов: OTP, OAuth, тарифы и admin
              </summary>
              <p className="hint">
                Эти способы зависят от auth-адаптера и возможностей
                подключённого test pack. Они не являются общим способом для
                любого сайта.
              </p>
              <div className="acc-wizard-methods">
                {AUTH_METHOD_OPTIONS.filter((option) =>
                  [
                    "otp",
                    "oauth",
                    "tier-seed",
                    "admin-token",
                    "guest",
                  ].includes(option.value),
                ).map((option) => (
                  <button
                    type="button"
                    key={option.value}
                    className="acc-wizard-method"
                    onClick={() => setMethod(option.value)}
                  >
                    <span
                      className="acc-wizard-method__glyph"
                      aria-hidden="true"
                    >
                      {METHOD_GLYPH[option.value] ?? "◇"}
                    </span>
                    <span className="acc-wizard-method__label">
                      {option.label}
                    </span>
                  </button>
                ))}
              </div>
            </details>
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
              onClick={() => setMethod(null)}
            >
              ← назад к выбору способа
            </button>

            {method === "browser" && <BrowserLoginReadiness account={target} />}
            {method === "import" && (
              <TokenCaptureForm
                account={target}
                method="paste-token"
                onClose={onClose}
                onCreated={onCreated}
              />
            )}
            {method === "paste-token" && (
              <TokenCaptureForm
                account={target}
                method="paste-token"
                onClose={onClose}
                onCreated={onCreated}
              />
            )}
            {method === "admin-token" && (
              <TokenCaptureForm
                account={target}
                method="admin-token"
                onClose={onClose}
                onCreated={onCreated}
              />
            )}
            {method === "guest" && <GuestInstruction onClose={onClose} />}
            {method === "auto" && <PasswordInstruction account={target} />}
            {method === "password" && <PasswordInstruction account={target} />}
            {method === "otp" && <OtpInstruction account={target} />}
            {method === "oauth" && <OauthInstruction account={target} />}
            {method === "tier-seed" && <TierSeedInstruction account={target} />}
          </>
        )}

        {method === null && (
          <div className="modal__actions">
            <button
              type="button"
              className="modal__btn-ghost"
              onClick={onClose}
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
              onClick={onClose}
            >
              Закрыть
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
