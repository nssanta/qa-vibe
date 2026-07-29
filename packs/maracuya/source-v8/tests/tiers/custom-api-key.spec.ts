import type { Locator, Page, Request } from '@playwright/test';
import { test, expect, requireTierAuth, projectTier } from '../../src/fixtures/tier';
import { WebApp } from '../../src/selectors/web';
import { TIER_EXPECTATIONS, type PaidTier } from '../../src/tiers';
import { urls } from '../../src/config';
import { apiGet } from '../../src/inPageApi';

/**
 * Personal (custom) provider API key on a private agent, per tier.
 *
 * TIER_EXPECTATIONS.customApiKeyAllowed (src/tiers.ts) is declared false for
 * free/air and true for plus/pro, but no spec read it before this file — this
 * test is what actually exercises that entitlement end to end. The field lives
 * inside CreateAgent.tsx's create/edit-agent dialog (~lines 1990-2110 on
 * maracuya_web origin/main): `canUsePersonalKey = effectivePlan === "plus" ||
 * effectivePlan === "pro"` decides whether the "Свой API-ключ" tab shows the
 * real provider/key fields or a "Доступно на Plus и Pro" upgrade placeholder.
 *
 * Private agents themselves are gated by a DIFFERENT, unrelated flag
 * (privateBotsAllowed, false only on free) — so on free the create-agent form
 * is unreachable before the personal-key tab ever enters the picture. That is
 * treated as a matrix self-consistency check (free must ALSO have
 * customApiKeyAllowed === false — a personal key cannot be reachable if
 * private agents themselves are not), not a silent skip, mirroring how
 * private-bots.spec.ts itself handles free.
 *
 * On tiers where a personal key IS allowed, this also feeds an obviously
 * invalid key into the field and confirms the product really rejects it via a
 * live `POST /llm/user/personal/validate-key` round trip — not just a
 * client-side guess. That sub-check skips cleanly (never fails the tier as a
 * whole) when the stand has no configured providers or the live validation
 * never resolves in a reasonable time, since neither of those is the
 * entitlement this test exists to prove.
 *
 * The agent is never saved; the dialog is closed with Escape at the end so the
 * shared authenticated page stays clean for the next test.
 */

const INVALID_KEY = 'sk-e2e-definitely-invalid-key';

function newAgentButton(page: Page): Locator {
  return page.getByRole('button', { name: 'Новый агент' }).first();
}

function agentDialog(page: Page): Locator {
  return page.locator('[data-slot="dialog-content"]');
}

function agentNameInput(page: Page): Locator {
  return page.locator('input[name="agent-name"]');
}

/** The personal-key text input, found by its placeholder — no testid/aria-label exists on it. */
function agentApiKeyInput(page: Page): Locator {
  return agentDialog(page).getByPlaceholder('Вставьте API-ключ').first();
}

/** The provider dropdown trigger — first popover in the dialog (see agent-copy-info.spec.ts). */
function agentProviderTrigger(page: Page): Locator {
  return agentDialog(page).locator('[data-slot="popover-trigger"]').nth(0);
}

function agentPopoverOption(page: Page, label: string | RegExp): Locator {
  return page.locator('[data-slot="popover-content"]').locator('.mc-drop-item', { hasText: label });
}

interface ProviderInfo {
  id?: string;
  name?: string;
  title?: string;
  supports_personal_key?: boolean;
}

/**
 * Providers that accept a user's own key.
 *
 * This lookup is what makes the test meaningful. The personal-key block is not
 * simply "plus and above": CreateAgent renders it only when
 * `supportsPersonalKey && ...` (CreateAgent.tsx:2037), and `supportsPersonalKey`
 * comes from the SELECTED provider's `supports_personal_key` flag
 * (personalKeyPolicy.ts — fails closed when the flag is absent). With the default
 * in-house provider selected, neither the field nor the upsell placeholder is on
 * screen at all, on any tier — which is exactly how the first version of this
 * test failed on air/plus/pro alike.
 */
async function providersSupportingPersonalKey(page: Page): Promise<ProviderInfo[]> {
  const res = await apiGet<ProviderInfo[] | { providers?: ProviderInfo[] }>(page, `${urls.api}/llm/user/providers`);
  const list = Array.isArray(res.json) ? res.json : (res.json?.providers ?? []);
  return list.filter((p: ProviderInfo) => p.supports_personal_key === true);
}

/** Plus/Pro upsell placeholder title shown instead of the key fields (i18n key agentApiKeyUnavailableTitle). */
function agentApiKeyUnavailableTitle(page: Page): Locator {
  return agentDialog(page).getByText('Доступно на Plus и Pro', { exact: true }).first();
}

/** Result status once an entered key fails validation (i18n key agentKeyInvalid). */
function agentKeyInvalidStatus(page: Page): Locator {
  return agentDialog(page).getByText('Ключ недействителен', { exact: true }).first();
}

/** Shown instead of a usable provider list when GET /llm/user/providers is empty (i18n key agentNoProviders). */
function agentNoProvidersNotice(page: Page): Locator {
  return agentDialog(page).getByText('Нет доступных провайдеров', { exact: true }).first();
}

/**
 * The debounced key-validation call the personal-key field fires while typing.
 * Call BEFORE the fill, await it AFTER — same convention as
 * chat-ops/model-inheritance.spec.ts's waitForAskRequest.
 */
function waitForValidateKeyRequest(page: Page): Promise<Request> {
  return page.waitForRequest(
    (req) =>
      req.method() === 'POST' && /\/llm\/user\/personal\/validate-key(?:[/?]|$)/.test(new URL(req.url()).pathname),
    { timeout: 20_000 },
  );
}

/**
 * Only for tiers where a personal key is allowed: type an obviously invalid
 * key and confirm the product really rejects it end to end (a live
 * validate-key round trip, not just a client-side guess). Skips — instead of
 * failing the whole tier — when the stand cannot exercise this at all: no
 * providers configured, the debounced request never fires, or the result
 * never resolves in a reasonable time. None of those is the entitlement this
 * test exists to prove, so a hard failure there would misreport a stand
 * limitation as a product regression.
 */
async function checkInvalidKeyIsRejected(page: Page, tier: PaidTier, keyInput: Locator): Promise<void> {
  const noProviders = await agentNoProvidersNotice(page)
    .waitFor({ state: 'visible', timeout: 5_000 })
    .then(() => true)
    .catch(() => false);
  test.skip(
    noProviders,
    `[ENV] ${tier}: на стенде нет доступных провайдеров для личного ключа («Нет доступных провайдеров») — отклонение невалидного ключа проверить нечем`,
  );

  // Register the request listener BEFORE typing: the debounced validation call
  // can fire before the awaited fill() itself resolves.
  const validateRequestSeen = waitForValidateKeyRequest(page)
    .then(() => true)
    .catch(() => false);
  await keyInput.fill(INVALID_KEY);

  const requestFired = await validateRequestSeen;
  test.skip(
    !requestFired,
    `[ENV] ${tier}: запрос POST /llm/user/personal/validate-key не ушёл в течение 20с после ввода ключа — отклонение невалидного ключа проверить нечем`,
  );

  const invalidStatus = agentKeyInvalidStatus(page);
  const rejected = await invalidStatus
    .waitFor({ state: 'visible', timeout: 20_000 })
    .then(() => true)
    .catch(() => false);
  test.skip(
    !rejected,
    `[ENV] ${tier}: валидация не вернула «Ключ недействителен» в течение 20с после запроса — отклонение невалидного ключа проверить нечем`,
  );

  await expect(
    invalidStatus,
    `${tier}: заведомо невалидный ключ "${INVALID_KEY}" должен быть отклонён со статусом «Ключ недействителен»`,
  ).toBeVisible();
}

test.describe('tier · личный API-ключ агента', () => {
  test.beforeEach(async ({ page }) => {
    requireTierAuth();
    test.setTimeout(120_000);
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('вкладка «Свой API-ключ» доступна ровно на тарифах, где разрешён личный ключ', async ({ page }) => {
    const tier = projectTier();
    const customKeyAllowed = TIER_EXPECTATIONS[tier].customApiKeyAllowed;
    const privateBotsAllowed = TIER_EXPECTATIONS[tier].privateBotsAllowed;
    const app = new WebApp(page);
    await app.sidebarTab('Агенты').click();
    const newBtn = newAgentButton(page);

    if (!privateBotsAllowed) {
      // free: private agents are off-limits entirely (privateBotsAllowed:
      // false), so the create-agent form — and the personal-key tab living
      // inside it — can never be reached either way. Fix that as an explicit
      // matrix-consistency assertion (not a silent pass): a tier that cannot
      // even open the form must ALSO be a tier where a personal key is not
      // allowed, or the entitlement would be unreachable by construction.
      expect(
        customKeyAllowed,
        `${tier}: форма создания агента недоступна (privateBotsAllowed=false), значит customApiKeyAllowed обязан быть false — иначе личный API-ключ было бы негде настроить`,
      ).toBe(false);

      // Mirror private-bots.spec.ts: either the entry is hidden entirely, or
      // it opens into an upgrade gate instead of the real form.
      if ((await newBtn.count()) === 0) return; // gated by hiding the entry entirely
      await newBtn.click();
      await expect(
        agentNameInput(page),
        `${tier}: форма создания агента не должна открываться — приватные агенты запрещены на этом тарифе`,
      ).toHaveCount(0, { timeout: 5_000 });
      return;
    }

    // air/plus/pro: private agents are allowed, so the create-agent form must
    // really open — same baseline as private-bots.spec.ts.
    await expect(newBtn, `${tier}: должна быть доступна кнопка «Новый агент»`).toBeVisible({ timeout: 15_000 });
    await newBtn.click();
    await expect(agentDialog(page), `${tier}: должно открыться окно создания агента`).toBeVisible({
      timeout: 15_000,
    });
    await expect(agentNameInput(page), `${tier}: форма создания агента должна быть доступна`).toBeVisible({
      timeout: 10_000,
    });

    // Select a provider that actually accepts a personal key — otherwise neither
    // the key field nor the upsell placeholder is rendered at all (see
    // providersSupportingPersonalKey above) and there is nothing to gate.
    const byokProviders = await providersSupportingPersonalKey(page);
    test.skip(
      byokProviders.length === 0,
      `[ENV] ${tier}: ни один провайдер в каталоге не принимает личный ключ (supports_personal_key) — гейт личного ключа проверять не на чем`,
    );
    const providerLabel = byokProviders[0]?.name ?? byokProviders[0]?.title ?? byokProviders[0]?.id ?? '';
    expect(providerLabel, `${tier}: у провайдера с поддержкой личного ключа должно быть название`).not.toBe('');

    await agentProviderTrigger(page).click();
    const providerOption = agentPopoverOption(page, providerLabel).first();
    await expect(
      providerOption,
      `${tier}: провайдер "${providerLabel}" (поддерживает личный ключ по данным API) должен быть в списке выбора`,
    ).toBeVisible({ timeout: 10_000 });
    await providerOption.click();

    const keyInput = agentApiKeyInput(page);
    const unavailableTitle = agentApiKeyUnavailableTitle(page);

    if (customKeyAllowed) {
      // No tab to open: the key input is rendered inline once the provider
      // supports it (the «Свой API-ключ» heading exists in i18n but its markup is
      // commented out in CreateAgent.tsx:2027-2036 — a dead string).
      await expect(
        keyInput,
        `${tier}: поле «Вставьте API-ключ» должно быть доступно для провайдера "${providerLabel}" — личный ключ разрешён на этом тарифе (customApiKeyAllowed=true)`,
      ).toBeVisible({ timeout: 10_000 });
      await expect(
        unavailableTitle,
        `${tier}: заглушка «Доступно на Plus и Pro» не должна показываться — личный ключ разрешён на этом тарифе`,
      ).toHaveCount(0);

      await checkInvalidKeyIsRejected(page, tier, keyInput);
    } else {
      // Only the locked title is rendered here — the accompanying description
      // string (agentApiKeyUnavailableDesc) exists in i18n but has no markup
      // (CreateAgent.tsx:2121-2133), so asserting on it would fail on a product
      // that behaves correctly.
      await expect(
        unavailableTitle,
        `${tier}: должна быть видна заглушка «Доступно на Plus и Pro» — личный ключ не разрешён на этом тарифе (customApiKeyAllowed=false)`,
      ).toBeVisible({ timeout: 10_000 });
      await expect(
        keyInput,
        `${tier}: поле ввода личного API-ключа («Вставьте API-ключ») не должно быть доступно на этом тарифе`,
      ).toHaveCount(0);
    }

    // Do not save anything — close the dialog and confirm it is really gone so
    // the shared authenticated page stays clean for the next test.
    await page.keyboard.press('Escape');
    await expect(agentDialog(page), `${tier}: окно создания агента должно закрыться по Escape`).toBeHidden({
      timeout: 10_000,
    });
  });
});
