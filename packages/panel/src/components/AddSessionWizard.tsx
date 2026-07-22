import { useState } from "react";
import {
  AUTH_METHOD_OPTIONS,
  OAUTH_PROVIDER_OPTIONS,
  createSession,
  type VaultAccount,
  type VaultAuthMethod,
} from "../api/accounts";
import { targetHost } from "../constants";
import { pushErrorToast, pushSuccessToast } from "./Toast";

/**
 * Мастер «Добавить сессию» — модалка по образцу `ScenarioGroupModal`
 * (оверлей + панель augmented-ui), но в два шага:
 *  - Шаг 1 — выбор одного из 7 способов (`AUTH_METHOD_OPTIONS`);
 *  - Шаг 2 — по способу: `paste-token`/`admin-token` реально сохраняют
 *    сессию отсюда (`createSession`); `guest` — информационная карточка,
 *    ничего не сохраняем; `password`/`otp`/`oauth`/`tier-seed` — точная
 *    копируемая команда локального e2e (захват идёт ТАМ, не из браузера
 *    панели — см. `packages/e2e/src/auth/captureSession.ts` и
 *    `src/global-setup.ts`, откуда взяты точные имена env-переменных).
 */

/**
 * Домен cookie сессии по умолчанию для окружения аккаунта — из `TARGET_HOST`
 * (`chat.<host>`, см. `constants.ts`), без префикса `chat.` и порта: реальный
 * cookie-домен (см. `packages/e2e/src/env/profiles.ts`, `sessionCookieDomain`)
 * ставится на родительский домен (`.maracuya.dev`/`.maracuya.ru`/`.localhost`) —
 * общий для web- и api-поддоменов. Оставлено редактируемым полем: это только
 * подсказка-дефолт, не гарантия совпадения со стендом.
 */
function defaultCookieDomain(env: string): string {
  const host = targetHost(env).replace(/:\d+$/, "");
  const stripped = host.startsWith("chat.") ? host.slice("chat.".length) : host;
  return `.${stripped}`;
}

/**
 * Команда `auth:capture` с подставленными env/email/ролью аккаунта — см.
 * `packages/e2e/src/auth/captureSession.ts` (единственный CLI, реально
 * читающий эти переменные: `resolveEmail`/`resolvePassword`/`isHeaded`/
 * `E2E_CAPTURE_ROLE`).
 */
function captureCmd(account: VaultAccount, opts: { headed: boolean; withPasswordPlaceholder?: boolean }): string {
  const parts = [
    `QA_ENV=${account.env}`,
    ...(opts.headed ? ["E2E_CAPTURE_HEADED=1"] : []),
    `E2E_CAPTURE_EMAIL=${account.email}`,
    ...(opts.withPasswordPlaceholder === true ? ["E2E_CAPTURE_PASSWORD=<пароль>"] : []),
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
      <button type="button" className="btn-sm" onClick={() => void copyText(cmd)}>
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

// ── Шаг 2: paste-token / admin-token — работают прямо из панели ────────────

/** Форма сохранения готовой сессии (cookie ИЛИ полный storageState JSON). */
function TokenCaptureForm({
  account,
  method,
  onClose,
  onCreated,
}: {
  account: VaultAccount;
  method: "paste-token" | "admin-token";
  onClose: () => void;
  onCreated: () => void;
}): JSX.Element {
  const [mode, setMode] = useState<"cookie" | "json">("cookie");
  const [cookieValue, setCookieValue] = useState("");
  const [domain, setDomain] = useState(() => defaultCookieDomain(account.env));
  const [jsonText, setJsonText] = useState("");
  const [name, setName] = useState("");
  const [label, setLabel] = useState("");
  const [service, setService] = useState(account.service ?? "");
  const [expiresAt, setExpiresAt] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSave =
    !saving && (mode === "cookie" ? cookieValue.trim() !== "" && domain.trim() !== "" : jsonText.trim() !== "");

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
              name: "maracuya_session",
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
          throw new Error(`Невалидный JSON storageState: ${err instanceof Error ? err.message : String(err)}`);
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
        ...(expiresAt.trim() !== "" ? { expiresAt: new Date(expiresAt).toISOString() } : {}),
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
      <div className="acc-wizard-mode-toggle" role="group" aria-label="Формат ввода сессии">
        <button type="button" className="btn-sm" aria-pressed={mode === "cookie"} onClick={() => setMode("cookie")}>
          Cookie
        </button>
        <button type="button" className="btn-sm" aria-pressed={mode === "json"} onClick={() => setMode("json")}>
          Полный storageState (JSON)
        </button>
      </div>

      {mode === "cookie" ? (
        <>
          <label>
            Значение cookie «maracuya_session»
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
              onChange={(e) => setDomain(e.target.value)}
              placeholder=".maracuya.dev"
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
            placeholder="maracuya-web"
          />
        </label>
        <label>
          Истекает (опц.)
          <input type="datetime-local" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />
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

// ── Шаг 2: инструкционные карточки (захват — ЛОКАЛЬНЫМ e2e) ────────────────

function PasswordInstruction({ account }: { account: VaultAccount }): JSX.Element {
  const cmd = captureCmd(account, { headed: false, withPasswordPlaceholder: true });
  return (
    <div className="acc-wizard-stage">
      <p className="modal__body">
        Программный вход по паролю — headless, без участия человека (нативный <code>POST /users/login</code> изнутри
        страницы). Выполни ЛОКАЛЬНО в <code>packages/e2e</code> (не из браузера панели):
      </p>
      <CopyableCmd cmd={cmd} />
      <p className="hint">
        Если обычный парольный вход для этого аккаунта не проходит (доп. проверка) — запусти ручной захват с{" "}
        <code>E2E_CAPTURE_HEADED=1</code> вместо пароля и войди в открывшемся окне сам (см. карточки «OAuth»/«Email-код
        (OTP)» — команда та же, без пароля).
      </p>
      <p className="hint">
        После захвата сессия автоматически попадёт в vault (см. <code>uploadSessionToVault</code> в{" "}
        <code>auth:capture</code>) и появится в списке выше.
      </p>
    </div>
  );
}

function OtpInstruction({ account }: { account: VaultAccount }): JSX.Element {
  const cmd = captureCmd(account, { headed: true });
  return (
    <div className="acc-wizard-stage">
      <p className="modal__body">
        Вход с email-кодом (OTP) этот мастер программно не проходит — запусти ручной (headed) захват и введи код из
        настоящего письма в открывшемся окне:
      </p>
      <CopyableCmd cmd={cmd} />
      <p className="hint">
        Автоматическое получение кода без ручного ввода (стратегия <code>codeRetriever</code>: env/mongo/hitl/grafana,
        см. <code>QA_CODE_STRATEGY</code>) используется только в фоновом <code>global-setup</code> обычных прогонов
        e2e для тира «user» — в этом ручном захвате код всё равно вводится руками из реального письма.
      </p>
      <p className="hint">После захвата сессия появится в списке выше.</p>
    </div>
  );
}

function OauthInstruction({ account }: { account: VaultAccount }): JSX.Element {
  const cmd = captureCmd(account, { headed: true });
  const providerLabel =
    account.oauthProvider !== undefined
      ? OAUTH_PROVIDER_OPTIONS.find((o) => o.value === account.oauthProvider)?.label
      : undefined;
  return (
    <div className="acc-wizard-stage">
      <p className="modal__body">
        OAuth (вход через соцпровайдера) программно не проходится — запусти ручной (headed) захват и войди через
        провайдера в открывшемся окне:
      </p>
      <CopyableCmd cmd={cmd} />
      <p className="hint">
        {providerLabel !== undefined
          ? `Провайдер аккаунта: «${providerLabel}» — выбери именно его в открывшемся окне.`
          : "Провайдер аккаунта не указан в форме — выбери нужного соцпровайдера в открывшемся окне (поле «OAuth-провайдер» в форме аккаунта — только для учёта, на сам вход не влияет)."}
      </p>
      <p className="hint">
        Окно закроется автоматически, как только приложение перестанет считать вход гостевым. Сессия появится в
        списке выше.
      </p>
    </div>
  );
}

function TierSeedInstruction({ account }: { account: VaultAccount }): JSX.Element {
  const plan = account.plan ?? "free";
  const seedEmail = `qa-tier-${plan}@maracuya.dev`;
  const seedCmd = `QA_ENV=${account.env} npm run test --workspace @qa/e2e -- --project=web-${plan}`;
  const captureCmdStr = `QA_ENV=${account.env} E2E_CAPTURE_EMAIL=${seedEmail} E2E_CAPTURE_PASSWORD=<пароль сидинга> E2E_CAPTURE_ROLE=user npm run auth:capture --workspace @qa/e2e`;
  const isSeedEmail = account.email === seedEmail;
  return (
    <div className="acc-wizard-stage">
      <p className="modal__body">
        Тарифный сидинг работает ТОЛЬКО для 4 фиксированных QA-аккаунтов (<code>qa-tier-free/air/plus/pro@maracuya.dev</code>
        ), не для произвольного email. Сидинг (upsert в Mongo + выставление тарифа) происходит автоматически в начале
        ЛЮБОГО прогона e2e на окружении с internal-seeding (dev/local) — например, для тарифа «{plan}»:
      </p>
      <CopyableCmd cmd={seedCmd} />
      <p className="hint">
        Это не просто сидинг — команда прогонит и сами тесты тарифа «{plan}». Побочным эффектом сеются/логинятся сразу
        все 4 тарифа (см. <code>global-setup.ts</code> → <code>setupTierSession</code>), а результат — ЛОКАЛЬНЫЙ
        storageState (<code>.auth/tier-{plan}.json</code>): в vault (этот список) он автоматически НЕ попадает.
      </p>
      <p className="modal__body">
        Чтобы сессия появилась в этом списке — сохрани её отдельно тем же паролем сидинга (см. переменную{" "}
        <code>E2E_TIER_SEED_PASSWORD</code> в <code>packages/e2e/src/config.ts</code>):
      </p>
      <CopyableCmd cmd={captureCmdStr} />
      {!isSeedEmail && (
        <p className="hint">
          Email этого аккаунта («{account.email}») отличается от тарифного qa-аккаунта («{seedEmail}») — команды выше
          намеренно используют тарифный email, а не email текущего аккаунта.
        </p>
      )}
      <p className="hint">После второй команды сессия появится в списке выше.</p>
    </div>
  );
}

function GuestInstruction({ onClose }: { onClose: () => void }): JSX.Element {
  return (
    <div className="acc-wizard-stage">
      <p className="modal__body">
        Гостю сохранённая сессия не нужна — гостевой bootstrap выполняется заново на каждый прогон (см.{" "}
        <code>global-setup.ts</code> → <code>bootstrapGuest</code>). Сохранять здесь нечего.
      </p>
      <div className="modal__actions">
        <button type="button" onClick={onClose}>
          Понятно
        </button>
      </div>
    </div>
  );
}

// ── Мастер целиком ──────────────────────────────────────────────────────────

/**
 * Мастер «Добавить сессию» для конкретного (уже выбранного) аккаунта —
 * env/role/email известны заранее, спрашиваем только способ и детали.
 */
export function AddSessionWizard({
  account,
  onClose,
  onCreated,
}: {
  account: VaultAccount;
  onClose: () => void;
  /** Сессия сохранена (paste-token/admin-token) — обновить список сессий. */
  onCreated: () => void;
}): JSX.Element {
  const [method, setMethod] = useState<VaultAuthMethod | null>(null);

  const methodLabel = method !== null ? AUTH_METHOD_OPTIONS.find((o) => o.value === method)?.label ?? method : null;
  const showBareClose = method !== null && method !== "guest" && method !== "paste-token" && method !== "admin-token";

  return (
    <div
      className="modal-scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal acc-wizard-modal" role="dialog" aria-modal="true" data-augmented-ui="tl-clip br-clip border">
        <div className="modal__title">{method === null ? "Добавить сессию — способ входа" : `Добавить сессию — ${methodLabel}`}</div>
        <p className="modal__body hint">
          {account.env} · {account.role} · {account.email}
        </p>

        {method === null ? (
          <div className="acc-wizard-methods">
            {AUTH_METHOD_OPTIONS.map((o) => (
              <button type="button" key={o.value} className="acc-wizard-method" onClick={() => setMethod(o.value)}>
                <span className="acc-wizard-method__glyph" aria-hidden="true">
                  {METHOD_GLYPH[o.value] ?? "◇"}
                </span>
                <span className="acc-wizard-method__label">{o.label}</span>
              </button>
            ))}
          </div>
        ) : (
          <>
            <button type="button" className="link-button acc-wizard-back" onClick={() => setMethod(null)}>
              ← назад к выбору способа
            </button>

            {method === "paste-token" && (
              <TokenCaptureForm account={account} method="paste-token" onClose={onClose} onCreated={onCreated} />
            )}
            {method === "admin-token" && (
              <TokenCaptureForm account={account} method="admin-token" onClose={onClose} onCreated={onCreated} />
            )}
            {method === "guest" && <GuestInstruction onClose={onClose} />}
            {method === "password" && <PasswordInstruction account={account} />}
            {method === "otp" && <OtpInstruction account={account} />}
            {method === "oauth" && <OauthInstruction account={account} />}
            {method === "tier-seed" && <TierSeedInstruction account={account} />}
          </>
        )}

        {method === null && (
          <div className="modal__actions">
            <button type="button" className="modal__btn-ghost" onClick={onClose}>
              Отмена
            </button>
          </div>
        )}
        {showBareClose && (
          <div className="modal__actions">
            <button type="button" className="modal__btn-ghost" onClick={onClose}>
              Закрыть
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
