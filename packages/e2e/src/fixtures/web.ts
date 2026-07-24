import { blockAnalytics } from "../net";
import { capabilities } from "../capabilities";
import { profile } from "../config";
import { isPaidTier, type PaidTier } from "../domains/maracuya/tiers";
import { test as base, expect, withScreencast } from "./screencast";
import { applyBrowserStateEnv } from "./browserState";
import { withObserver } from "./observe";

/**
 * Фикстура веб-тестов. Блокирует аналитику на каждой странице. Проект
 * `web-auth` использует authenticated storage state; вызывай
 * `requireUserAuth()` в начале теста, чтобы самоскипнуться, если global-setup
 * не создал настоящую пользовательскую сессию.
 *
 * Оверрайд `page` ниже, помимо подготовки страницы (cookie-consent,
 * blockAnalytics), применяет состояние браузера из env (`QA_BROWSER_*`, см.
 * `./browserState`), цепляет live CDP screencast (`./screencast`) и захват
 * консоли/сети/SSE для наблюдаемости (`./observe`) ПЕРЕД тем, как отдать
 * страницу тесту (`withScreencast`/`withObserver`) — все три no-op вне своих
 * env-флагов. Тесты, которые берут страницу не отсюда (например,
 * `browser.newPage()` в `beforeAll`, см. `file-in-chat.spec.ts`), ничего из
 * этого не получают — осознанное ограничение, см. контракт вверху `./screencast`.
 */
export const test = base.extend({
  page: async ({ page, browserName }, use, testInfo) => {
    await applyBrowserStateEnv(page, browserName);
    // Pre-accept the cookie-consent banner: it mounts with variable delay and its
    // overlay intercepts clicks, so dismissing it by click is inherently racy.
    await page.addInitScript(() =>
      localStorage.setItem("cookieConsentAccepted", "true"),
    );
    await blockAnalytics(page);
    await withScreencast(page, browserName, (p) =>
      withObserver(p, testInfo, use),
    );
  },
});

export { expect };

/** Skip the current test unless global-setup established an authenticated user session. */
export function requireUserAuth(): void {
  test.skip(
    !capabilities().userAuth,
    "no authenticated user session — set E2E_ACCESS_TOKEN or E2E_CODE_STRATEGY to run the authed web tier",
  );
}

/**
 * Платный тариф текущего проекта, читается из `metadata.tier` (см.
 * playwright.config.ts, проекты web-free/air/plus/pro). Это единственные
 * проекты, где метадата проставлена — вызов из любого другого места является
 * багом на стыке конфига и спека, поэтому кидаем, а не возвращаем undefined.
 *
 * @returns Тариф текущего проекта.
 * @throws Error, если `metadata.tier` отсутствует или невалиден.
 */
export function projectTier(): PaidTier {
  const tier = test.info().project.metadata?.tier;
  if (typeof tier !== "string" || !isPaidTier(tier)) {
    throw new Error(
      `у проекта "${test.info().project.name}" нет валидного metadata.tier`,
    );
  }
  return tier;
}

/** Пропускает тест, если для тарифа текущего проекта нет предсеянной сессии. */
export function requireTier(): void {
  const tier = projectTier();
  test.skip(
    !capabilities().tiers[tier],
    `нет предсеянной сессии тарифа ${tier} — см. QA_GUIDE.md / capabilities.json global-setup`,
  );
}

/**
 * Пропускает ресурсозатратные (реально тратящие баланс/квоту) сценарии, если
 * активный профиль это запрещает. Источник — `profile.safety.allowCreditSpend`
 * (учитывает и дефолт профиля, и оверрайд `QA_ALLOW_CREDIT_SPEND`, см. `env/index.ts`).
 */
export function requireSpendAllowed(): void {
  test.skip(
    !profile.safety.allowCreditSpend,
    "ресурсозатратный сценарий — профиль запрещает трату (QA_ALLOW_CREDIT_SPEND=0)",
  );
}
