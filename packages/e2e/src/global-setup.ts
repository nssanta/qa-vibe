import { mkdir, writeFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Cookie } from "@playwright/test";
import { auth, authDir, storageState } from "./config";
import {
  bootstrapGuest,
  requestLoginCode,
  verifyCode,
  sessionFromToken,
} from "./auth/gateway";
import { retrieveVerificationCode } from "./auth/codeRetriever";
import { PAID_TIERS, type PaidTier } from "./domains/maracuya/tiers";
// Установка тарифной сессии (free/air/plus/pro) — maracuya-доменная логика,
// см. заголовок `domains/maracuya/tiers/tierSession.ts`. Импортируется
// напрямую (в обход барреля `./domains/maracuya/tiers` — см. его докстринг
// про причину). Ядро (этот файл) лишь вызывает её в цикле по PAID_TIERS ниже.
import { setupTierSession } from "./domains/maracuya/tiers/tierSession";

interface Capabilities {
  guestOk: boolean;
  userAuth: boolean;
  adminAuth: boolean;
  tiers: Record<PaidTier, boolean>;
  notes: string[];
}

const EMPTY_STATE = { cookies: [] as Cookie[], origins: [] as unknown[] };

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
