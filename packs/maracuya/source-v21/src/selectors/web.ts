import { type Page, type Locator, expect } from '@playwright/test';

/**
 * Page object for the maracuya_web chat app. Selectors are anchored on
 * accessible names / placeholders / stable data-attributes because the app
 * ships almost no data-testid hooks. Default UI language is Russian.
 */
export class WebApp {
  constructor(private readonly page: Page) {}

  // ── Navigation ────────────────────────────────────────────────────────────
  /**
   * Navigate resiliently against a flaky live prod. `waitUntil: 'commit'` resolves
   * as soon as the response starts (not the full DOM parse, which can stall on the
   * SPA), and several attempts with growing backoff ride out a transient edge
   * throttle / network blip instead of failing the whole test on one 30s timeout.
   * Public so specs without a dedicated `gotoX()` (plain routes, settings) can use
   * this instead of a bare `page.goto(..., { waitUntil: 'domcontentloaded' })`,
   * which parses only the raw HTML and says nothing about the SPA bundle having
   * run — the actual source of the cold-load flake this method rides out.
   */
  async robustGoto(path: string): Promise<void> {
    const backoffMs = [0, 3000, 6000];
    let lastErr: unknown = null;
    for (const wait of backoffMs) {
      if (wait) await this.page.waitForTimeout(wait);
      try {
        await this.page.goto(path, { waitUntil: 'commit', timeout: 25_000 });
        return;
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr;
  }

  /**
   * Reload resiliently against the same flaky live prod. `waitUntil: 'commit'`
   * avoids stalling on the SPA's slow hydration the way a bare
   * `page.reload({ waitUntil: 'domcontentloaded' })` can, and re-reloading (rather
   * than only waiting longer on the same load) when `ready` has not appeared rides
   * out a blank-shell reload the same way gotoLogin/waitForChatReady ride out a
   * blank-shell navigation — a stuck bundle fetch does not resolve by waiting
   * longer on it, only by trying again.
   */
  async robustReload(ready: Locator): Promise<void> {
    // TWO speculative attempts, not three: each costs up to 25s of reload plus
    // 20s of waiting, and the final un-caught wait adds 20s more. At three the
    // worst case (155s) crowds the 180s per-test budget, so a genuinely stuck
    // page would surface as an opaque "test timeout exceeded" instead of the
    // real "element never appeared" error. Two keeps the ceiling at 110s.
    for (let attempt = 0; attempt < 2; attempt++) {
      await this.page.reload({ waitUntil: 'commit', timeout: 25_000 });
      try {
        await ready.waitFor({ state: 'visible', timeout: 20_000 });
        return;
      } catch {
        /* blank shell — reload again */
      }
    }
    await ready.waitFor({ state: 'visible', timeout: 20_000 });
  }

  async gotoChat(): Promise<void> {
    // Every test gets a deterministic chat surface even though the authenticated
    // fixtures intentionally reuse one logged-in page. A real navigation clears
    // React-only modals and `?tab=chats` resets sidebar state left by agent/folder
    // tests. Merely returning when already on /chat leaked both between tests.
    await this.robustGoto('/chat?tab=chats');
    await this.acceptCookies();
    await this.waitForChatReady();
    await this.dismissTransientOverlays();
    await this.ensureChatsTab();
  }

  /**
   * Open the login page and WAIT until the email field actually renders. Live
   * prod intermittently serves a blank SPA shell (JS not booted); re-navigate up
   * to a few times until the form appears, rather than proceeding into a blank
   * page and timing out on `.fill()`.
   */
  async gotoLogin(): Promise<void> {
    // Wait LONG per attempt (the SPA JS bundle can be slow on prod) and reload
    // only a couple of times — each reload restarts the bundle load from scratch.
    for (let attempt = 0; attempt < 3; attempt++) {
      await this.robustGoto('/auth/login');
      await this.acceptCookies();
      try {
        await this.identifierInput().waitFor({ state: 'visible', timeout: 30_000 });
        return;
      } catch {
        /* blank shell — re-navigate */
      }
    }
    await this.identifierInput().waitFor({ state: 'visible', timeout: 30_000 });
  }

  /**
   * Fallback dismissal of the cookie-consent banner. Normally the banner never
   * appears because global-setup pre-seeds the consent flag, so this is a fast
   * safety net (short timeout) in case seeding ever fails on a fresh origin.
   *
   * Two labels, because the banner is being replaced: the version live on prod
   * has a single «Принять», the per-category one (frontend commit de640255,
   * 2026-07-31) has «Отклонить все» / «Принять все» / «Настроить». Refusal comes
   * first — it also dismisses the banner and loads no trackers.
   */
  async acceptCookies(): Promise<void> {
    for (const label of ['Отклонить все', 'Принять']) {
      try {
        await this.page.getByRole('button', { name: label }).first().click({ timeout: 1500 });
        return;
      } catch {
        /* этой кнопки нет — пробуем следующую подпись */
      }
    }
    /* banner not shown (expected — consent is pre-seeded) */
  }

  // ── Chat surface ────────────────────────────────────────────────────────────
  composer(): Locator {
    return this.page.getByPlaceholder('Помаракуем?');
  }

  sendButton(): Locator {
    return this.page.locator('[data-state="send"], [data-state="generating"]');
  }

  newChatButton(): Locator {
    return this.page.getByRole('button', { name: 'Новый чат' }).first();
  }

  /**
   * Composer's web-search toggle ("поиск"), ON by default in a fresh chat.
   * State is carried by aria-pressed on the button itself.
   *
   * Matched by aria-pressed + visible label, NOT by role name alone: the
   * sidebar's search icon button carries aria-label="Поиск" and getByRole
   * resolved to it first (it has no aria-pressed, being an action, not a
   * toggle).
   */
  webSearchToggle(): Locator {
    return this.page.locator('button[aria-pressed]').filter({ hasText: /^поиск$/i }).first();
  }

  /**
   * Turn the composer's web search on/off, verifying the new state.
   *
   * Tests that assert on the CONTENT of a reply need this off: with search on,
   * the orchestrator inlines the (Russian) search results into the user message
   * — 15–30 KB of them, verified in llm-orchestrator's
   * `context_direct.final_messages` on 2026-07-31 — and that bulk overrides
   * whatever the reply was supposed to demonstrate.
   * @param enabled desired state of the toggle
   */
  async setWebSearch(enabled: boolean): Promise<void> {
    const toggle = this.webSearchToggle();
    await expect(toggle).toBeVisible({ timeout: 15_000 });
    const pressed = (await toggle.getAttribute('aria-pressed')) === 'true';
    if (pressed !== enabled) await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', String(enabled), { timeout: 10_000 });
  }

  settingsButton(): Locator {
    return this.page.getByRole('button', { name: 'Настройки' }).first();
  }

  loginCta(): Locator {
    return this.page.getByRole('button', { name: 'Войти', exact: true }).first();
  }

  sidebarTab(name: 'Чаты' | 'Агенты' | 'Папки'): Locator {
    return this.page.getByRole('button', { name, exact: true }).first();
  }

  /** The header model/agent selector toggle (shows the active model name). */
  modelToggle(): Locator {
    return this.page.locator('button:has(> span.truncate)').first();
  }

  switcherDialog(): Locator {
    return this.page.getByRole('dialog', { name: 'Change chat agent' });
  }

  /**
   * Wait until the chat composer is interactive (guest auto-lands here). The
   * timeout is generous because the SPA on live prod can hydrate slowly on a
   * cold load — a shorter wait was the main source of first-attempt flakiness.
   */
  async waitForChatReady(): Promise<void> {
    // Same blank-shell tolerance as gotoLogin: re-navigate to /chat if the
    // composer hasn't rendered, then give a final generous wait.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await expect(this.composer()).toBeVisible({ timeout: 20_000 });
        return;
      } catch {
        await this.robustGoto('/chat');
        await this.acceptCookies();
      }
    }
    await expect(this.composer()).toBeVisible({ timeout: 20_000 });
  }

  /**
   * Close a modal left by a previous test (upgrade/limit/tutorial/switcher).
   * Escape is the product's supported close action and avoids guessing a modal's
   * translated button label. Repeating handles a switcher with a modal above it.
   */
  async dismissTransientOverlays(): Promise<void> {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const overlayVisible = await this.page
        .locator('.modal-overlay-safe:visible')
        .first()
        .isVisible()
        .catch(() => false);
      const switcherVisible = await this.switcherDialog().isVisible().catch(() => false);
      if (!overlayVisible && !switcherVisible) return;
      await this.page.keyboard.press('Escape');
      await this.page.waitForTimeout(150);
    }
    await expect(this.page.locator('.modal-overlay-safe:visible')).toHaveCount(0, { timeout: 3_000 });
  }

  /** Restore the chat sidebar tab when another test left Agents or Folders open. */
  async ensureChatsTab(): Promise<void> {
    if (await this.newChatButton().isVisible().catch(() => false)) return;
    const chats = this.sidebarTab('Чаты');
    await expect(chats).toBeVisible({ timeout: 10_000 });
    await chats.click();
    await expect(this.newChatButton()).toBeVisible({ timeout: 10_000 });
  }

  // ── Agent switching & sending ───────────────────────────────────────────────
  /** Open the header agent/model switcher and wait for its dialog. */
  async openAgentSwitcher(): Promise<void> {
    await this.dismissTransientOverlays();
    await this.modelToggle().click();
    await expect(this.switcherDialog()).toBeVisible({ timeout: 10_000 });
    // Catalog rows animate/re-render immediately after opening; clicking during
    // that transition caused detached/non-stable first attempts.
    await this.page.waitForTimeout(500);
  }

  /** A single agent row in the switcher, keyed by its stable data-bot-id hook. */
  botRow(botId: string): Locator {
    return this.switcherDialog().locator(`[data-bot-id="${botId}"]`);
  }

  /** Open the switcher and select the agent with the given id. */
  async selectBot(botId: string): Promise<void> {
    await this.openAgentSwitcher();
    const row = this.botRow(botId);
    await row.scrollIntoViewIfNeeded();
    await row.click();
    await expect(this.switcherDialog()).toBeHidden({ timeout: 10_000 });
  }

  /** Select a usable catalog model by its exact visible label. */
  async ensureModel(label: string): Promise<void> {
    if ((await this.modelToggle().innerText()).trim() === label) return;
    await this.openAgentSwitcher();
    const options = this.switcherDialog().locator('button[data-bot-id]');
    // The catalog can still be loading when the dialog opens; count() taken
    // immediately can see zero rows and skip the loop below entirely, throwing
    // MODEL_NOT_FOUND before the model ever had a chance to render. Wait for the
    // first row instead of a fixed pause — a genuinely empty catalog still falls
    // through to the same informative error below, just with no rows seen.
    const loaded = await options
      .first()
      .waitFor({ state: 'visible', timeout: 10_000 })
      .then(() => true)
      .catch(() => false);
    const count = loaded ? await options.count() : 0;
    const seen: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const option = options.nth(index);
      const text = (await option.innerText()).trim();
      seen.push(text);
      if (text !== label) continue;
      const selected = await this.trySelectModelOption(option);
      if (!selected) throw new Error(`[MODEL_UNAVAILABLE] model "${label}" cannot be selected by this account`);
      await expect(this.modelToggle()).toHaveText(label, { timeout: 10_000 });
      return;
    }
    await this.page.keyboard.press('Escape');
    throw new Error(`[MODEL_NOT_FOUND] model "${label}" is absent from the switcher; rows seen: ${seen.join(' | ')}`);
  }

  /**
   * Click a model/agent option in the OPEN switcher and report whether it was
   * actually SELECTED. A usable model closes the switcher; a model the account
   * can't pick does not — a plus-class model opens the upgrade modal over the
   * still-open switcher, and a pro "coming soon" model is a disabled row
   * (aria-disabled). Neither is a defect, so we dismiss and return false, letting
   * the caller skip that model instead of failing on `switcherDialog` not hiding.
   */
  async trySelectModelOption(option: Locator): Promise<boolean> {
    if ((await option.getAttribute('aria-disabled')) === 'true') return false;
    // No explicit scrollIntoViewIfNeeded(): it raced a switcher re-render and
    // threw "element is not attached to the DOM". click() already auto-waits for
    // the option to be attached/visible/stable and scrolls it into view.
    await option.click();
    // A real select unmounts the switcher; a plan-blocked one keeps it open under
    // the upgrade modal. 8s (not 5s) so a slow save-before-close on flaky prod is
    // not misread as "gated".
    const selected = await this.switcherDialog()
      .waitFor({ state: 'hidden', timeout: 8_000 })
      .then(() => true)
      .catch(() => false);
    if (!selected) {
      // Gated: the switcher is still open with an upgrade modal over it. Escape is
      // a LIFO capture-stack: the 1st press closes the switcher (stack top), the
      // 2nd closes the upgrade modal. Then wait for the switcher to be gone.
      await this.page.keyboard.press('Escape');
      await this.page.keyboard.press('Escape');
      await this.switcherDialog().waitFor({ state: 'hidden', timeout: 3_000 }).catch(() => {});
    }
    return selected;
  }

  /**
   * Is the "Недостаточно средств" (insufficient funds) modal currently up? A paid
   * test hits it when the test account has no credits left — not a product/test
   * bug, just an unfunded account. Callers skip rather than fail on it.
   */
  async insufficientFundsVisible(): Promise<boolean> {
    return this.page
      .getByText('Недостаточно средств', { exact: false })
      .waitFor({ state: 'visible', timeout: 3_000 })
      .then(() => true)
      .catch(() => false);
  }

  /**
   * Is a "модель недоступна на вашем тарифе" notice shown? The chat's active model
   * is gated for this account (e.g. a plus-class model on a non-plus session), so
   * the send is refused. Not a product/test bug — the selected model just isn't
   * usable here, so model-dependent tests (RAG, vision) skip rather than fail.
   */
  async modelUnavailableVisible(): Promise<boolean> {
    return this.page
      .getByText(/недоступна на ваш[ае]м тарифе/i)
      .first()
      .waitFor({ state: 'visible', timeout: 3_000 })
      .then(() => true)
      .catch(() => false);
  }

  /**
   * Has the account run out of its DAILY message (or image) allowance?
   *
   * When the quota is spent, the backend replies with a plain notice instead of a
   * real answer ("Вы исчерпали дневной лимит сообщений для этой модели. Обновится
   * через N ч" — llm-orchestrator/internal/shared/localization/localize.go:337,
   * and :383 for image generation). The chat looks like it worked: a message
   * arrives, generation ends, nothing errors.
   *
   * That is why this exists. Roughly fifteen specs need a REAL answer to do their
   * job — you cannot delete, download, edit or stop an answer that was never
   * produced — and when the quota runs dry they each fail in their own confusing
   * way ("no toast", "download never started"). A whole run then reads as a dozen
   * unrelated product defects. Checking this turns that into one honest verdict.
   *
   * Deliberately reported as a FAILURE by callers, not a skip (team decision):
   * a skip would quietly leave the feature unverified. The failure text must name
   * the quota outright so nobody hunts for a bug that isn't there.
   */
  async dailyLimitReached(): Promise<boolean> {
    return this.page
      .getByText(/исчерпал[аи]?\s+дневной\s+лимит|дневной лимит (?:сообщений|генерации)/i)
      .first()
      .waitFor({ state: 'visible', timeout: 3_000 })
      .then(() => true)
      .catch(() => false);
  }

  /**
   * Fail with a clear, single-cause message when the daily quota is spent.
   * Call right after a reply was supposed to arrive, BEFORE asserting on the
   * answer's content.
   */
  async assertDailyLimitNotReached(): Promise<void> {
    if (!(await this.dailyLimitReached())) return;
    throw new Error(
      '[DAILY_LIMIT] дневной лимит сообщений на этом аккаунте исчерпан — модель вернула ' +
        'уведомление о лимите вместо ответа. Это НЕ дефект продукта и не поломка теста: ' +
        'проверка требует живого ответа модели. Прогоните позже (лимит обновляется раз в сутки) ' +
        'или на другом тарифном аккаунте.',
    );
  }

  /** Type a message and send it. */
  async sendMessage(text: string): Promise<void> {
    const composer = this.composer();
    await composer.click();
    await composer.fill(text);
    await this.page.locator('[data-state="send"]').click();
  }

  /**
   * The ChoosePlan / limit upgrade modal, matched by its (unique) Russian title.
   * See maracuya_web limitModalContent.ts for the full title set.
   */
  upgradeModalByTitle(title: string): Locator {
    return this.page.getByText(title, { exact: true });
  }

  // ── New-chat / attachments / image mode ─────────────────────────────────────
  /** Start a clean chat so no prior attachments count against the file limit. */
  async startNewChat(): Promise<void> {
    await this.dismissTransientOverlays();
    await this.ensureChatsTab();
    await this.newChatButton().click();
    await this.waitForChatReady();
  }

  /** The composer's hidden file input (first on the page when no modal is open). */
  chatFileInput(): Locator {
    return this.page.locator('input[type="file"]').first();
  }

  /** Turn on image-generation mode via the model switcher, then close it. */
  async enableImageMode(): Promise<void> {
    await this.openAgentSwitcher();
    await this.switcherDialog().getByText('Изображение', { exact: true }).click();
    await this.page.keyboard.press('Escape');
    await expect(this.switcherDialog()).toBeHidden({ timeout: 10_000 }).catch(() => {});
  }

  /** Caption shown under a successfully generated image. */
  imageReadyCaption(): Locator {
    return this.page.getByText('Изображение доступно в течение 7 дней');
  }

  // ── Login surface ─────────────────────────────────────────────────────────
  loginTitle(): Locator {
    return this.page.getByRole('heading', { name: 'Войти или создать аккаунт' });
  }

  identifierInput(): Locator {
    return this.page.getByPlaceholder('Введите эл.почту или телефон');
  }

  /**
   * Enter the login identifier robustly. Filling during the SPA's React
   * hydration can leave the controlled input empty (the typed value is discarded
   * before React attaches its onChange), which then trips the field's native
   * `required` validation on submit. Type it, wait a beat, and re-type if the
   * value did not stick — so the email is really there before «Войти».
   */
  async fillIdentifier(value: string): Promise<void> {
    const input = this.identifierInput();
    await input.waitFor({ state: 'visible', timeout: 30_000 });
    for (let attempt = 0; attempt < 4; attempt++) {
      await input.click();
      await input.fill('');
      await input.pressSequentially(value, { delay: 25 });
      await this.page.waitForTimeout(400); // let any late re-render settle
      if ((await input.inputValue()) === value) return;
    }
    await expect(input).toHaveValue(value, { timeout: 5_000 });
  }

  /**
   * The email/phone submit button on the login page. Labeled "Войти" (exact —
   * so it does not collide with the "Войти через …" social buttons). It advances
   * the identifier step to the code step.
   */
  continueButton(): Locator {
    return this.page.getByRole('button', { name: 'Войти', exact: true });
  }

  socialButton(name: string): Locator {
    return this.page.getByRole('button', { name });
  }

  /** The 6-digit OTP step shown after a successful code request. */
  otpStep(): Locator {
    return this.page.getByRole('button', { name: 'Назад' });
  }

  /** The individual OTP digit boxes (Step2.tsx renders one input per digit). */
  otpInputs(): Locator {
    return this.page.locator('input[autocomplete="one-time-code"]');
  }

  /**
   * Type a verification code into the OTP boxes, one digit per input. Filling the
   * last box triggers the form's auto-submit (Step2.tsx), so callers just wait for
   * the post-login surface afterwards.
   */
  async enterOtp(code: string): Promise<void> {
    const boxes = this.otpInputs();
    await expect(boxes.first()).toBeVisible({ timeout: 15_000 });
    const digits = code.trim().split('');
    const count = await boxes.count();
    for (let i = 0; i < digits.length && i < count; i++) {
      await boxes.nth(i).fill(digits[i]!);
    }
  }
}

export const SOCIAL_BUTTONS = [
  'Войти через Yandex',
  'Войти через VK',
  'Войти через OK',
  'Войти через Mail',
  'Войти через Google',
  'Войти через Telegram',
] as const;
