import { mkdir, writeFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Cookie } from "@playwright/test";
import {
  auth,
  authDir,
  env,
  seedTargets,
  storageState,
  tierSessionEnv,
  urls,
} from "./config";
import {
  bootstrapGuest,
  requestLoginCode,
  verifyCode,
  sessionFromToken,
} from "./auth/gateway";
import { retrieveVerificationCode } from "./auth/codeRetriever";
import { passwordLoginCapture } from "./auth/captureSession";
import { hasEnvCapability } from "./capabilities";
import { bcryptHasher, seedVerifiedUser, setSubscription } from "./seed";
import { PAID_TIERS, type PaidTier } from "./tiers";

interface Capabilities {
  guestOk: boolean;
  userAuth: boolean;
  adminAuth: boolean;
  tiers: Record<PaidTier, boolean>;
  notes: string[];
}

const EMPTY_STATE = { cookies: [] as Cookie[], origins: [] as unknown[] };

/** Email тарифного qa-аккаунта: один предсеянный аккаунт на тариф, стабильный между прогонами. */
function tierEmail(tier: PaidTier): string {
  return `qa-tier-${tier}@${env("E2E_TIER_EMAIL_DOMAIN", "maracuya.dev")}`;
}

async function writeState(path: string, cookies: Cookie[]): Promise<void> {
  await writeFile(
    path,
    JSON.stringify({ cookies, origins: [] }, null, 2),
    "utf8",
  );
}

/**
 * Проверяет, есть ли уже захваченный ПОЛНЫЙ storageState пользователя
 * (куки + localStorage с zustand-стором). Такой файл создаёт `auth:capture`
 * реальным UI-логином. Инъекции одной session-куки веб-приложению
 * недостаточно: на старте оно определяет пользователя запросом bootstrap,
 * который идёт кросс-доменно и БЕЗ куки → всегда возвращает гостя. Поэтому
 * авторизованный тир опирается на полный storageState, а не на токен.
 *
 * @returns true, если `.auth/user.json` содержит непустой origins (localStorage).
 */
async function hasCapturedUserState(): Promise<boolean> {
  try {
    const raw = await readFile(storageState.user, "utf8");
    const parsed = JSON.parse(raw) as { origins?: unknown[] };
    return Array.isArray(parsed.origins) && parsed.origins.length > 0;
  } catch {
    return false;
  }
}

/** Establish an authenticated user session, or return null if unavailable. */
async function tryUserSession(notes: string[]): Promise<Cookie[] | null> {
  if (auth.accessToken) {
    notes.push("user: using E2E_ACCESS_TOKEN");
    return sessionFromToken(auth.accessToken).cookies;
  }
  if (auth.codeStrategy === "none") {
    notes.push(
      "user: E2E_CODE_STRATEGY=none — authenticated web tier will skip",
    );
    return null;
  }
  try {
    // With the env strategy the user triggered login/code out-of-band and pasted the
    // resulting code; re-requesting here would regenerate (invalidate) it.
    if (auth.codeStrategy !== "env") {
      await requestLoginCode(auth.userEmail);
    }
    const code = await retrieveVerificationCode(auth.userEmail);
    if (!code) {
      notes.push(
        `user: no verification code obtained (strategy=${auth.codeStrategy}) — skipping`,
      );
      return null;
    }
    const session = await verifyCode(auth.userEmail, code);
    notes.push(`user: logged in as ${auth.userEmail}`);
    return session.cookies;
  } catch (err) {
    notes.push(`user: login failed — ${(err as Error).message}`);
    return null;
  }
}

/**
 * Устанавливает сессию для одного платного тарифа — приоритет отдаётся
 * сидингу (аккаунт полностью под нашим контролем, тариф гарантированно
 * правильный); фолбэк — инъекция заранее выданной cookie для стендов без
 * `internal-seeding` (см. `E2E_SESSION_<TIER>` в `.env.example`).
 *
 * Путь A (`internal-seeding`): upsert предверифицированного qa-tier-<plan>@
 * maracuya.dev в Mongo шлюза (идемпотентно — повторный запуск просто логинит
 * существующего пользователя), `setSubscription` на нужный план (кроме free —
 * свежий аккаунт и так Free), затем ПОЛНЫЙ storageState через нативный
 * парольный вход (`passwordLoginCapture`) — простая инъекция cookie
 * недостаточна для этого фронта (см. докстринг `auth/captureSession.ts`).
 *
 * Путь B (фолбэк, без internal-seeding — напр. прод): инъекция значения
 * cookie `maracuya_session` из `E2E_SESSION_<TIER>`. ВНИМАНИЕ (находка): по
 * той же причине, что и путь A — этого достаточно для API-проверок
 * (`page.request`, тариф/роль через гейтвей), но НЕ гарантированно
 * достаточно, чтобы сам SPA-фронт увидел авторизованного пользователя
 * (bootstrap идёт кросс-доменным browser-fetch, который httpOnly-куку из
 * storageState не наследует) — UI-гейтинг (`tests/tiers/gating.spec.ts`)
 * может не отработать на этом пути. Предпочитайте internal-seeding, где он
 * доступен.
 *
 * Ошибка любого шага НЕ валит весь global-setup — тир помечается
 * недоступным (caps.tiers[tier] = false) и соответствующие тесты
 * самоскипаются (см. `requireTier()` в `fixtures/web.ts`).
 *
 * @param tier - тариф, для которого устанавливаем сессию.
 * @param notes - общий массив заметок setup (мутируется, как и в остальных helper'ах файла).
 * @returns true, если сессия установлена (реальная или через фолбэк).
 */
async function setupTierSession(
  tier: PaidTier,
  notes: string[],
): Promise<boolean> {
  const outPath = storageState.tiers[tier];

  if (hasEnvCapability("internal-seeding")) {
    try {
      const email = tierEmail(tier);
      const seeded = await seedVerifiedUser(seedTargets, {
        email,
        password: auth.tierSeedPassword,
        hasher: bcryptHasher,
      });
      if (tier !== "free") {
        await setSubscription(seedTargets, seeded.userId, tier);
      }
      await passwordLoginCapture({
        webUrl: urls.web,
        apiUrl: urls.api,
        email,
        password: auth.tierSeedPassword,
        outPath,
      });
      notes.push(`tier ${tier}: засеян и залогинен (userId=${seeded.userId})`);
      return true;
    } catch (err) {
      notes.push(`tier ${tier}: сидинг не удался — ${(err as Error).message}`);
      // падаем в фолбэк ниже, если он настроен для этого стенда
    }
  }

  const cookieToken = tierSessionEnv[tier];
  if (cookieToken) {
    await writeState(outPath, sessionFromToken(cookieToken).cookies);
    notes.push(
      `tier ${tier}: сессия внедрена из E2E_SESSION_${tier.toUpperCase()} (фолбэк — см. предупреждение в докстринге setupTierSession)`,
    );
    return true;
  }

  await writeFile(outPath, JSON.stringify(EMPTY_STATE, null, 2), "utf8");
  notes.push(
    `tier ${tier}: недоступен — нет internal-seeding и не задан E2E_SESSION_${tier.toUpperCase()}`,
  );
  return false;
}

async function globalSetup(): Promise<void> {
  await mkdir(authDir, { recursive: true });
  const caps: Capabilities = {
    guestOk: false,
    userAuth: false,
    adminAuth: false,
    tiers: { free: false, air: false, plus: false, pro: false },
    notes: [],
  };

  // Guest session — the backbone of the public web tier.
  try {
    const guest = await bootstrapGuest();
    await writeState(storageState.guest, guest.cookies);
    caps.guestOk = guest.cookies.length > 0;
    caps.notes.push(`guest: bootstrapped (${guest.cookies.length} cookie(s))`);
  } catch (err) {
    await writeState(storageState.guest, []);
    caps.notes.push(`guest: bootstrap failed — ${(err as Error).message}`);
  }

  // Authenticated user session (optional).
  // Приоритет — захваченный полный storageState (auth:capture): его НЕ
  // перезатираем токен-кукой, иначе UI откатится в гостя (см. коммент выше).
  if (await hasCapturedUserState()) {
    caps.userAuth = true;
    caps.notes.push(
      "user: используется захваченный storageState (.auth/user.json)",
    );
  } else {
    const userCookies = await tryUserSession(caps.notes);
    if (userCookies) {
      await writeState(storageState.user, userCookies);
      caps.userAuth = true;
    } else {
      await writeFile(
        storageState.user,
        JSON.stringify(EMPTY_STATE, null, 2),
        "utf8",
      );
    }
  }

  // Per-tier sessions (free/air/plus/pro) — see setupTierSession docstring.
  for (const tier of PAID_TIERS) {
    caps.tiers[tier] = await setupTierSession(tier, caps.notes);
  }

  // Admin session is seeded per-context from E2E_ADMIN_TOKEN (sessionStorage), so the
  // storage-state file stays empty; we only record whether a token is present.
  await writeFile(
    storageState.admin,
    JSON.stringify(EMPTY_STATE, null, 2),
    "utf8",
  );
  caps.adminAuth = !!auth.adminToken;
  caps.notes.push(
    auth.adminToken
      ? "admin: token present"
      : "admin: no E2E_ADMIN_TOKEN — authed admin tier will skip",
  );

  await writeFile(
    resolve(authDir, "capabilities.json"),
    JSON.stringify(caps, null, 2),
    "utf8",
  );

  // eslint-disable-next-line no-console
  console.log("\n[e2e global-setup]\n  " + caps.notes.join("\n  ") + "\n");
}

export default globalSetup;
