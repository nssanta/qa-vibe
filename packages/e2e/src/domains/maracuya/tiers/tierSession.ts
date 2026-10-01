// maracuya-доменное — не ядро; для другого продукта — свой domain-пакет.
//
// Извлечено из `global-setup.ts` без изменения логики (задача #46, орг.
// изоляция maracuya-специфики от ядра e2e-пакета): установка сессии для
// платного тарифа maracuya (free/air/plus/pro) через сидинг api-gateway/
// payment-service либо фолбэк-cookie — доменная, не общая (core) логика.
// `global-setup.ts` остаётся ядром и просто вызывает `setupTierSession` для
// каждого тарифа.

import { writeFile } from "node:fs/promises";
import type { Cookie } from "@playwright/test";
import {
  auth,
  env,
  profile,
  seedTargets,
  storageState,
  tierSessionEnv,
  urls,
} from "../../../config";
import { sessionFromToken } from "../../../auth/gateway";
import { passwordLoginCapture } from "../../../auth/captureSession";
import { isSeedingAllowed } from "../../../env/safety";
import { bcryptHasher, seedVerifiedUser, setSubscription } from "./seed";
import type { PaidTier } from "./tiers";

// Локальная копия писалки storageState-файла (JSON {cookies, origins:[]}) —
// продублирована из `global-setup.ts`, где живёт такая же приватная функция
// (используется там для guest/user/admin). Дублирование — намеренное, по
// тому же принципу, что и `seed/login.ts` (см. его докстринг): избегаем
// обратной зависимости домена от ядрового `global-setup.ts`.
async function writeState(path: string, cookies: Cookie[]): Promise<void> {
  await writeFile(
    path,
    JSON.stringify({ cookies, origins: [] }, null, 2),
    "utf8",
  );
}

// Локальная копия пустого storageState-снимка — продублирована из
// `global-setup.ts` (см. комментарий у `writeState` выше про причину).
const EMPTY_STATE = { cookies: [] as Cookie[], origins: [] as unknown[] };

/** Email тарифного qa-аккаунта: один предсеянный аккаунт на тариф, стабильный между прогонами. */
function tierEmail(tier: PaidTier): string {
  return `qa-tier-${tier}@${env("E2E_TIER_EMAIL_DOMAIN", "maracuya.dev")}`;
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
export async function setupTierSession(
  tier: PaidTier,
  notes: string[],
): Promise<boolean> {
  const outPath = storageState.tiers[tier];

  if (isSeedingAllowed(profile)) {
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
  } else if (profile.capabilities.includes("internal-seeding")) {
    notes.push(
      `tier ${tier}: сидинг запрещён — требуется QA_ALLOW_DESTRUCTIVE=1`,
    );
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
    `tier ${tier}: недоступен — сидинг не выполнен и не задан E2E_SESSION_${tier.toUpperCase()}`,
  );
  return false;
}
