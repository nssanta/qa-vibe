import { apiFetch, apiUrl } from "../api";

/**
 * API-модуль раздела «Аккаунты» (vault) — менеджер сессий: аккаунты с
 * метаданными (сервис/тариф/метод входа/папка/статус), папки-группы аккаунтов,
 * сохранённые Playwright-сессии (в т.ч. МНОЖЕСТВЕННЫЕ именованные на аккаунт) и
 * пробинг их живости.
 *
 * Контракт бэка — packages/control/src/http/api.ts и routes/accountGroups.ts
 * (сверено с реализацией, не угадано): GET/PUT/DELETE /vault/accounts,
 * GET/POST/DELETE /vault/sessions, PATCH /vault/sessions/:id/invalidate,
 * POST /vault/sessions/:id/probe, GET/POST/PUT/DELETE /account-groups,
 * POST /account-groups/move.
 */

/** Роль аккаунта в тестах. */
export type VaultRole = "user" | "admin";

/** Тариф/подписка аккаунта (см. VaultPlan на бэке). */
export type VaultPlan = "free" | "air" | "plus" | "pro";

/**
 * Способ получения сессии аккаунта (аудит/UX; на хранение не влияет —
 * все методы дают один артефакт storageState). См. VaultAuthMethod на бэке.
 */
export type VaultAuthMethod =
  | "password"
  | "otp"
  | "paste-token"
  | "oauth"
  | "tier-seed"
  | "admin-token"
  | "guest";

/** OAuth-провайдер (только при authMethod="oauth"). */
export type VaultOAuthProvider =
  "yandex" | "google" | "vk" | "ok" | "mail" | "telegram";

/** Статус аккаунта: логическое отключение без удаления. */
export type VaultAccountStatus = "active" | "disabled";

/** Опции роли для select в форме добавления/правки аккаунта. */
export const ROLE_OPTIONS: { value: VaultRole; label: string }[] = [
  { value: "user", label: "user — обычный пользователь" },
  { value: "admin", label: "admin — администратор" },
];

/** Опции тарифа для select. */
export const PLAN_OPTIONS: { value: VaultPlan; label: string }[] = [
  { value: "free", label: "free — бесплатный" },
  { value: "air", label: "air" },
  { value: "plus", label: "plus" },
  { value: "pro", label: "pro" },
];

/** Опции метода входа для select (человекочитаемые подписи). */
export const AUTH_METHOD_OPTIONS: { value: VaultAuthMethod; label: string }[] =
  [
    { value: "password", label: "Пароль (API/invite)" },
    { value: "otp", label: "Email-код (OTP)" },
    { value: "paste-token", label: "Готовый токен/cookie" },
    { value: "oauth", label: "OAuth (соцпровайдер)" },
    { value: "tier-seed", label: "Тарифный сидинг" },
    { value: "admin-token", label: "Admin-токен" },
    { value: "guest", label: "Гость (без входа)" },
  ];

/** Опции OAuth-провайдера (для authMethod="oauth"). */
export const OAUTH_PROVIDER_OPTIONS: {
  value: VaultOAuthProvider;
  label: string;
}[] = [
  { value: "yandex", label: "Яндекс" },
  { value: "google", label: "Google" },
  { value: "vk", label: "VK" },
  { value: "ok", label: "OK" },
  { value: "mail", label: "Mail.ru" },
  { value: "telegram", label: "Telegram" },
];

/** Аккаунт vault с замаскированным секретом (ответ GET /vault/accounts). */
export interface VaultAccount {
  /**
   * Mongo _id аккаунта (строкой) — см. MaskedAccount.id на бэке. Нужен ТОЛЬКО
   * для copy-в-проект (POST /vault/accounts/:id/copy, задача #18) — обычный
   * CRUD (PUT/DELETE /vault/accounts) по-прежнему адресуется составным ключом
   * env+role+email, id не трогает.
   */
  id: string;
  env: string;
  role: VaultRole;
  email: string;
  /** Маска пароля или null, если пароль не задан. */
  secretMask: string | null;
  note?: string;
  updatedAt: string;
  // ── Метаданные менеджера сессий (опциональны) ──
  /** Сервис/поверхность аккаунта (напр. "web"). */
  service?: string;
  plan?: VaultPlan;
  /** Id папки-группы (AccountGroup._id) или пусто/отсутствие = корень. */
  groupId?: string;
  /** Человекочитаемая метка ("Яндекс-аккаунт QA #3"). */
  label?: string;
  authMethod?: VaultAuthMethod;
  /** Только при authMethod="oauth". */
  oauthProvider?: VaultOAuthProvider;
  status?: VaultAccountStatus;
}

/**
 * Составной ключ аккаунта (env+role+email — так он уникален на бэке).
 * У VaultAccount нет собственного `id`, поэтому этим ключом идентифицируем
 * запись в UI (React key, значение AccountPicker/useSelectedAccount и т.п.).
 */
export function accountKey(a: {
  env: string;
  role: VaultRole;
  email: string;
}): string {
  return `${a.env}::${a.role}::${a.email}`;
}

/** Метаданные сохранённой сессии (ответ GET /vault/sessions). */
export interface VaultSession {
  id: string;
  env: string;
  role: VaultRole;
  email: string;
  createdAt: string;
  lastOkAt?: string;
  invalid?: boolean;
  // ── Метаданные менеджера сессий (опциональны) ──
  /** Имя сессии в рамках аккаунта; "" (или отсутствие) = основная. */
  name?: string;
  label?: string;
  authMethod?: VaultAuthMethod;
  service?: string;
  /** Момент захвата (ISO). */
  capturedAt?: string;
  /** Предполагаемое протухание (ISO), если известно. */
  expiresAt?: string;
  /** Последняя проверка живости пробингом (ISO). */
  lastProbeAt?: string;
  /** Домены, присутствующие в storageState (для UI «кросс-сервис»). */
  domains?: string[];
}

/** Отдельный временный браузер для ручного входа QA; в Vault он ничего сам не пишет. */
export interface BrowserSessionCaptureRequest {
  env: string;
  role: VaultRole;
  email: string;
  /** Exact target belonging to the active project and the same env as account. */
  targetId: string;
  name?: string;
  label?: string;
  service?: string;
}

export interface BrowserSessionCapture {
  id: string;
  status:
    | "waiting_for_login"
    | "saving"
    | "saved"
    | "cancelled"
    | "expired"
    | "error";
  target: { id: string; name: string; env: string; webUrl: string };
  /** Safe location only; OAuth query/hash values are never returned. */
  location?: { origin: string; path: string };
  createdAt: string;
  expiresAt: string;
  sessionId?: string;
  error?: string;
}

/** Start an empty isolated Playwright context at the selected project target. */
export function startBrowserSessionCapture(
  body: BrowserSessionCaptureRequest,
): Promise<{ capture: BrowserSessionCapture }> {
  return apiFetch<{ capture: BrowserSessionCapture }>(
    "/vault/session-captures",
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function getBrowserSessionCapture(
  id: string,
): Promise<{ capture: BrowserSessionCapture }> {
  return apiFetch<{ capture: BrowserSessionCapture }>(
    `/vault/session-captures/${encodeURIComponent(id)}`,
  );
}

export function sendBrowserSessionCaptureInput(
  id: string,
  input:
    | {
        type: "mouse";
        action: "click" | "move" | "down" | "up";
        x: number;
        y: number;
        button?: "left" | "right" | "middle";
      }
    | { type: "key"; key?: string; text?: string }
    | { type: "scroll"; x: number; y: number; deltaX?: number; deltaY: number },
): Promise<{ capture: BrowserSessionCapture }> {
  return apiFetch<{ capture: BrowserSessionCapture }>(
    `/vault/session-captures/${encodeURIComponent(id)}/input`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

/** Explicitly saves this temporary context as encrypted Vault storageState. */
export function saveBrowserSessionCapture(
  id: string,
  body: {
    confirmed: true;
    name?: string;
    label?: string;
    service?: string;
    authMethod?: VaultAuthMethod;
  },
): Promise<{ capture: BrowserSessionCapture; sessionId: string }> {
  return apiFetch<{ capture: BrowserSessionCapture; sessionId: string }>(
    `/vault/session-captures/${encodeURIComponent(id)}/save`,
    { method: "POST", body: JSON.stringify(body) },
  );
}

export function cancelBrowserSessionCapture(
  id: string,
): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(
    `/vault/session-captures/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
}

/** Frame is memory-only, no-store and never becomes a run artifact. */
export function browserSessionCaptureFrameUrl(
  id: string,
  revision: number,
): string {
  return `${apiUrl(`/vault/session-captures/${encodeURIComponent(id)}/frame`)}?v=${revision}`;
}

/** Папка/группа аккаунтов (ответ /account-groups). */
export interface AccountGroup {
  /** ObjectId группы (сериализуется бэком как hex-строка). */
  _id: string;
  name: string;
  note?: string;
  createdAt: string;
}

// ── Аккаунты ─────────────────────────────────────────────────────────────────

/** GET /vault/accounts — список аккаунтов с масками секретов. */
export function listAccounts(
  signal?: AbortSignal,
): Promise<{ accounts: VaultAccount[] }> {
  return apiFetch<{ accounts: VaultAccount[] }>("/vault/accounts", { signal });
}

/**
 * PUT /vault/accounts — создать/обновить аккаунт (upsert по env+role+email).
 * Пароль (secret) обновляется, только если передан. Метаданные менеджера
 * сессий (service/plan/groupId/label/authMethod/oauthProvider/status) —
 * опциональны, передаются как есть.
 */
export function upsertAccount(body: {
  env: string;
  role: VaultRole;
  email: string;
  secret?: string;
  note?: string;
  service?: string;
  plan?: VaultPlan;
  groupId?: string;
  label?: string;
  authMethod?: VaultAuthMethod;
  oauthProvider?: VaultOAuthProvider;
  status?: VaultAccountStatus;
}): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>("/vault/accounts", {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

/** DELETE /vault/accounts — удалить аккаунт по составному ключу (env+role+email). */
export function deleteAccount(body: {
  env: string;
  role: VaultRole;
  email: string;
}): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>("/vault/accounts", {
    method: "DELETE",
    body: JSON.stringify(body),
  });
}

/** Результат POST /vault/accounts/:id/copy (задача #18 copy-to-project). */
export interface CopyAccountResult {
  /** Mongo _id новой копии аккаунта в целевом проекте. */
  accountId: string;
  /** Сколько сохранённых сессий аккаунта скопировано вместе с ним. */
  copiedSessions: number;
}

/**
 * POST /vault/accounts/:id/copy — скопировать аккаунт (+ ВСЕ его сессии) в
 * ДРУГОЙ проект («поделиться без общего пула», задача #18). `id` — Mongo _id
 * аккаунта (см. VaultAccount.id выше), НЕ составной accountKey.
 *
 * @throws ApiError(404) — аккаунт-источник или целевой проект не найдены;
 *   ApiError(409) — аккаунт с тем же env+role+email уже существует в целевом
 *   проекте (не перезаписываем молча).
 */
export function copyAccountToProject(
  id: string,
  toProjectId: string,
): Promise<CopyAccountResult> {
  return apiFetch<CopyAccountResult>(
    `/vault/accounts/${encodeURIComponent(id)}/copy`,
    { method: "POST", body: JSON.stringify({ toProjectId }) },
  );
}

// ── Папки-группы аккаунтов ─────────────────────────────────────────────────────

/** GET /account-groups — список папок (сорт по createdAt убыв.). */
export function listAccountGroups(
  signal?: AbortSignal,
): Promise<{ groups: AccountGroup[] }> {
  return apiFetch<{ groups: AccountGroup[] }>("/account-groups", { signal });
}

/** POST /account-groups — создать папку (409 при дубле имени). */
export function createAccountGroup(body: {
  name: string;
  note?: string;
}): Promise<{ group: AccountGroup }> {
  return apiFetch<{ group: AccountGroup }>("/account-groups", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** PUT /account-groups/:id — переименовать/обновить заметку папки. */
export function updateAccountGroup(
  id: string,
  body: { name: string; note?: string },
): Promise<{ group: AccountGroup }> {
  return apiFetch<{ group: AccountGroup }>(
    `/account-groups/${encodeURIComponent(id)}`,
    { method: "PUT", body: JSON.stringify(body) },
  );
}

/** DELETE /account-groups/:id — удалить папку (аккаунты внутри уходят в корень при последующем move). */
export function deleteAccountGroup(id: string): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(
    `/account-groups/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
}

/**
 * POST /account-groups/move — переместить аккаунт в папку (groupId=null/пусто ⇒
 * вернуть в корень). Возвращает ack с разрешённым groupId (не полный аккаунт).
 */
export function moveAccountToGroup(body: {
  env: string;
  role: VaultRole;
  email: string;
  /** Id целевой папки; null/пусто ⇒ корень. */
  groupId: string | null;
}): Promise<{
  ok: boolean;
  env: string;
  role: VaultRole;
  email: string;
  groupId: string | null;
}> {
  return apiFetch("/account-groups/move", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

// ── Сессии ─────────────────────────────────────────────────────────────────────

/** GET /vault/sessions — метаданные всех сессий (без содержимого storageState). */
export function listSessions(
  signal?: AbortSignal,
): Promise<{ sessions: VaultSession[] }> {
  return apiFetch<{ sessions: VaultSession[] }>("/vault/sessions", { signal });
}

/**
 * POST /vault/sessions — сохранить сессию (storageState Playwright). Применяется
 * для метода «вставить готовый токен/cookie» прямо из панели: собираем
 * минимальный storageState и отправляем. Прочие методы (headed-capture, otp,
 * tier-seed, admin, guest) захватываются локальным e2e и попадают в vault оттуда.
 *
 * `name` не задан ⇒ "" (основная сессия аккаунта). Возвращает id созданной сессии.
 */
export function createSession(body: {
  env: string;
  role: VaultRole;
  email: string;
  /** Объект storageState Playwright ({cookies, origins}) или готовая JSON-строка. */
  storageState: unknown;
  name?: string;
  label?: string;
  authMethod?: VaultAuthMethod;
  service?: string;
  /** ISO-строка предполагаемого протухания. */
  expiresAt?: string;
  domains?: string[];
}): Promise<{ id: string }> {
  return apiFetch<{ id: string }>("/vault/sessions", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** DELETE /vault/sessions/:id — удалить сессию. */
export function deleteSession(id: string): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(
    `/vault/sessions/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
}

/** PATCH /vault/sessions/:id/invalidate — пометить сессию невалидной (протухла). */
export function invalidateSession(id: string): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(
    `/vault/sessions/${encodeURIComponent(id)}/invalidate`,
    { method: "PATCH" },
  );
}

/** Результат серверного пробинга живости сессии (POST /vault/sessions/:id/probe). */
export interface ProbeResult {
  /** Жива ли сессия (роль определена и не гость). */
  alive: boolean;
  /** Роль пользователя из ответа шлюза (если распознана). */
  role?: string;
}

/**
 * POST /vault/sessions/:id/probe — серверная проверка живости сессии (control
 * дёргает private-API шлюза с cookie сессии). Обновляет статус сессии на бэке.
 *
 * Может ответить 503 (стенд окружения не сконфигурирован) или 502 (ошибка
 * запроса к шлюзу) — вызывающий код трактует их как «проверить не удалось».
 */
export function probeSession(id: string): Promise<ProbeResult> {
  return apiFetch<ProbeResult>(
    `/vault/sessions/${encodeURIComponent(id)}/probe`,
    { method: "POST" },
  );
}
