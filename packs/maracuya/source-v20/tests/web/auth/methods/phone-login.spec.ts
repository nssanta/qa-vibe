import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';
import { urls, auth, grafana, phoneAuth } from '../../../../src/config';
import { retrieveVerificationCode } from '../../../../src/auth/codeRetriever';
import { apiGet, apiDelete } from '../../../../src/inPageApi';
import { blockAnalytics } from '../../../../src/net';

/**
 * Phone-number (SMS) passwordless login, driven through the real UI end to
 * end: identifier -> slider-puzzle captcha (solved by analysing the actual
 * challenge's pixels — no guessing, no bruteforce) -> SMS code request -> the
 * code read back from Grafana (api-gateway logs it BEFORE dispatch, the exact
 * same `login code issued` mechanism tests/web/auth/methods/email-otp.spec.ts
 * relies on — see src/auth/grafana.ts) -> OTP entry -> authenticated chat.
 *
 * *** REAL MONEY WARNING ***
 * Every run that gets past the captcha sends ONE REAL SMS through prod's
 * prostor-sms provider — this is a billed action, not a mock. `SMS_DAILY_LIMIT`
 * caps the destination number at 3 texts per calendar day (api-gateway
 * env.prod). Solving/re-solving the CAPTCHA itself is free: api-gateway checks
 * the captcha BEFORE it ever touches the account/SMS path (see
 * RequestLoginCode in auth_handler.go), so a wrong drop never sends anything —
 * the frontend just swaps in a fresh single-use challenge. This file leans on
 * that and retries the captcha a few times internally (see
 * solveCaptchaWithRetries), but it NEVER retries the SMS step itself, and
 * `describe.configure({ retries: 0 })` below stops Playwright from re-running
 * the whole test — and quietly sending a second paid SMS — after a failure
 * that a retry cannot fix anyway (wrong number, Grafana down, captcha layout
 * changed).
 *
 * Self-skips, before anything can cost money, when:
 *  - E2E_PHONE_NUMBER is unset (src/config.ts `phoneAuth`) — most environments
 *    have no real number to test with, and a run against a real one is
 *    billed, so it is opt-in only.
 *  - the code could not be read back at all (E2E_CODE_STRATEGY isn't
 *    `grafana`, or GRAFANA_PASSWORD is empty) — sending an SMS we could never
 *    verify would just burn the daily allowance for nothing.
 *  - the captcha's gap cannot be located with reasonable confidence after
 *    several fresh (free) challenges — see CaptchaUnsolvedError below; this is
 *    treated as an environment/backend problem, not something to force.
 */

/**
 * A fresh, consent-seeded storage state: no cookie-consent banner, no session
 * cookie. Mirrors `consentState` in registration.spec.ts (not exported from
 * there, so reproduced locally — same trick, same reason): a brand-new origin
 * would otherwise show the consent banner and block the login form, and this
 * scenario specifically needs a COOKIE-LESS start so the phone number is never
 * accidentally attached to some other test's session.
 */
const consentState = {
  cookies: [],
  origins: [{ origin: new URL(urls.web).origin, localStorage: [{ name: 'cookieConsentAccepted', value: 'true' }] }],
};

/**
 * Cap on FREE captcha retries (a wrong drop never reaches the SMS step — see
 * file docstring). Bounds worst-case runtime; exhausting every attempt is
 * treated as "cannot solve reliably" (CaptchaUnsolvedError), not a reason to
 * keep guessing forever.
 */
const MAX_CAPTCHA_ATTEMPTS = 5;

/**
 * How recently a user record's `created_at` must fall (relative to when THIS
 * test started) to be treated as "created by this run" and therefore safe to
 * delete in cleanup. Generous enough to absorb the whole flow's runtime
 * (captcha retries + up to ~45s Grafana polling) plus clock skew, while being
 * far shorter than any realistic age of a deliberately provisioned permanent
 * test account. See the long comment at the call site for why this — rather
 * than `is_new_user`/`is_first_time` — is the reliable signal here.
 */
const FRESH_ACCOUNT_WINDOW_MS = 10 * 60 * 1000;

/** Result of locating the captcha's cut-out gap in an already-rendered background image. */
interface CaptchaGap {
  /** Left edge of the gap, in the image's OWN natural pixels (0..naturalWidth) — this is the answer api-gateway expects. */
  gapX: number;
  /** CSS-pixel-per-natural-pixel scale of the currently rendered <img>, to convert gapX into an on-screen drag distance. */
  ratio: number;
  /** How many times stronger the winning window's anomaly score is than the next-best, non-overlapping one. Logged for diagnostics only — a low value does not by itself abort an attempt; the retry loop (fresh, free challenges) does that. */
  confidence: number;
}

/** Thrown when the captcha's gap could not be solved within MAX_CAPTCHA_ATTEMPTS tries. Caught in the test body and turned into an honest test.skip() rather than a hard failure or a forced guess (see file docstring). */
class CaptchaUnsolvedError extends Error {}

/**
 * Normalize a Russian phone number to +7XXXXXXXXXX, mirroring api-gateway's
 * own classifier exactly (internal/service/identifier.go normalizeIdentifier /
 * maracuya_web src/lib/validation.ts normalizePhone): accepts +7XXXXXXXXXX,
 * 7XXXXXXXXXX, 8XXXXXXXXXX, or a bare 9XXXXXXXXX. This exact normalized form
 * is what ends up as `auth_code_dest` in the gateway's logs (see
 * src/auth/grafana.ts) and as the `phone` field on the user record, so both
 * the Grafana lookup and the /users/me assertion need it verbatim — not
 * whatever raw formatting a human happened to put in .env.
 */
function normalizeRuPhone(raw: string): string | null {
  const v = raw.trim();
  if (!v || !/^[0-9+\s().-]+$/.test(v)) return null;
  const digits = v.replace(/\D/g, '');
  if (digits.length === 11 && (digits[0] === '7' || digits[0] === '8')) return `+7${digits.slice(1)}`;
  if (digits.length === 10 && digits[0] === '9' && !v.includes('+')) return `+7${digits}`;
  return null;
}

/** Mask the middle of a phone number for logs/messages — keep only a short, non-identifying prefix/suffix. */
function maskPhone(phone: string): string {
  if (phone.length <= 6) return '***';
  return `${phone.slice(0, 4)}***${phone.slice(-3)}`;
}

/**
 * Locate the captcha's cut-out gap by reading the pixels of the ALREADY
 * RENDERED background <img> — no separate network fetch, so this always
 * matches the exact single-use challenge currently on screen (a fresh GET
 * would mint a different, mismatched one). Ported from the gap's known
 * rendering recipe (api-gateway/internal/captcha/captcha.go, Generate /
 * paintBackground): every in-mask pixel is darkened 55% toward a near-black
 * `holeColor`, with a thin near-white `edgeColor` outline traced around the
 * piece silhouette — both a sharp brightness anomaly against the smooth
 * diagonal-gradient background. The SAME background also carries up to 7
 * random translucent decorative circles (a deliberately weaker 35%-blend
 * anomaly, smaller and more localized) so a naive "find any anomaly on one
 * row" scan can be fooled by one of those. Instead: sum the per-pixel
 * deviation from EACH row's own median luminance into one running total per
 * column (across all rows of the image), then slide a piece-width window
 * across that column total and keep the best-scoring position. The true gap
 * is anomalous at the SAME x across dozens of rows (its whole vertical
 * extent); a decorative circle is anomalous over a much narrower band of rows
 * and — being round — at a steadily shifting x, so it cannot accumulate
 * nearly as much weight in one fixed-width column window. Width/height/piece
 * size are read from the actual rendered elements (naturalWidth/Height), not
 * hard-coded, so this keeps working if the backend's canvas constants ever
 * change.
 */
async function findCaptchaGap(background: Locator, pieceWidthNatural: number): Promise<CaptchaGap> {
  return background.evaluate(async (el, pieceWidth): Promise<CaptchaGap> => {
    const img = el as HTMLImageElement;
    await img.decode().catch(() => {});
    const naturalWidth = img.naturalWidth;
    const naturalHeight = img.naturalHeight;
    const canvas = document.createElement('canvas');
    canvas.width = naturalWidth;
    canvas.height = naturalHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('captcha analysis: 2d canvas context unavailable');
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, naturalWidth, naturalHeight);

    // Per-column accumulated squared deviation-from-row-median — see the
    // function docstring for why this beats a single-row scan.
    const colScore = new Float64Array(naturalWidth);
    const rowLum = new Float64Array(naturalWidth);
    for (let y = 0; y < naturalHeight; y++) {
      for (let x = 0; x < naturalWidth; x++) {
        const i = (y * naturalWidth + x) * 4;
        rowLum[x] = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
      }
      const sortedRow = Array.from(rowLum).sort((a, b) => a - b);
      const median = sortedRow[Math.floor(sortedRow.length / 2)]!;
      for (let x = 0; x < naturalWidth; x++) {
        const deviation = rowLum[x]! - median;
        colScore[x]! += deviation * deviation;
      }
    }

    const windowCount = naturalWidth - pieceWidth + 1;
    if (windowCount <= 0) throw new Error('captcha analysis: piece is wider than the background image');
    const windowScore = new Float64Array(windowCount);
    let running = 0;
    for (let x = 0; x < naturalWidth; x++) {
      running += colScore[x]!;
      if (x >= pieceWidth) running -= colScore[x - pieceWidth]!;
      if (x >= pieceWidth - 1) windowScore[x - pieceWidth + 1] = running;
    }

    let bestStart = 0;
    let bestScore = -Infinity;
    for (let s = 0; s < windowCount; s++) {
      if (windowScore[s]! > bestScore) {
        bestScore = windowScore[s]!;
        bestStart = s;
      }
    }
    let runnerUpScore = 0;
    for (let s = 0; s < windowCount; s++) {
      if (Math.abs(s - bestStart) > pieceWidth && windowScore[s]! > runnerUpScore) {
        runnerUpScore = windowScore[s]!;
      }
    }

    return {
      gapX: bestStart,
      ratio: img.getBoundingClientRect().width / naturalWidth,
      confidence: runnerUpScore > 0 ? bestScore / runnerUpScore : Number.POSITIVE_INFINITY,
    };
  }, pieceWidthNatural);
}

/**
 * Drag the slider thumb — a plain Pointer-Events-driven `<div role="slider">`
 * (maracuya_web CaptchaStep.tsx), NOT HTML5 drag-and-drop — so the piece lands
 * at `gap.gapX` natural-image pixels. Uses real `page.mouse` input rather than
 * an in-page `element.dispatchEvent(new PointerEvent(...))` because the
 * component calls `setPointerCapture()` on pointerdown, which only behaves
 * correctly for a genuine OS-level pointer session; Chromium grants that for
 * actual mouse input routed through CDP, not for a synthetic dispatched event.
 */
async function dragCaptchaSlider(page: Page, slider: Locator, gap: CaptchaGap): Promise<void> {
  const box = await slider.boundingBox();
  if (!box) throw new Error('captcha slider thumb has no bounding box (not rendered?)');
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  const targetX = startX + gap.gapX * gap.ratio;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(targetX, startY, { steps: 15 });
  await page.mouse.up();
}

/**
 * Solve the slider-puzzle captcha, retrying with fresh (free) challenges on a
 * wrong drop, and return the moment (ms) the SUCCESSFUL attempt released the
 * drag — the timestamp the Grafana lookup needs to window its query. A wrong
 * drop never reaches the SMS step (api-gateway checks the captcha before
 * RequestLoginCode runs — see auth_handler.go), so retrying here costs
 * nothing but time. Exhausting every attempt throws CaptchaUnsolvedError,
 * which the caller turns into a self-skip rather than a hard failure or a
 * forced guess.
 *
 * Detecting "did THIS attempt succeed" cannot use the OTP step's own back
 * button (`WebApp.otpStep()`, matched by its "Назад" label): the captcha step
 * in maracuya_web's LoginPage.tsx renders an IDENTICAL "Назад" button (same
 * `forgotPassword.back` i18n key), so that locator is visible during BOTH
 * steps and cannot tell them apart. `WebApp.otpInputs()` (the six digit boxes,
 * unique to the code step) is used instead throughout this file.
 */
async function solveCaptchaWithRetries(page: Page, app: WebApp, slider: Locator): Promise<number> {
  // Both captcha images are data: URIs (no CORS/tainting) rendered in DOM
  // order background-then-piece (CaptchaStep.tsx JSX order).
  const captchaImages = page.locator('img[src^="data:image/png;base64,"]');
  const backgroundImg = captchaImages.first();
  const pieceImg = captchaImages.nth(1);

  for (let attempt = 1; attempt <= MAX_CAPTCHA_ATTEMPTS; attempt++) {
    await expect(backgroundImg, 'фон капчи должен отрендериться').toBeVisible({ timeout: 15_000 });
    const oldSrc = await backgroundImg.getAttribute('src');

    const pieceWidthNatural = await pieceImg.evaluate((el) => (el as HTMLImageElement).naturalWidth);
    const gap = await findCaptchaGap(backgroundImg, pieceWidthNatural);
    // eslint-disable-next-line no-console
    console.log(
      `[phone-login] captcha попытка ${attempt}/${MAX_CAPTCHA_ATTEMPTS}: gapX=${gap.gapX}px, ` +
        `ratio=${gap.ratio.toFixed(3)}, confidence=${Number.isFinite(gap.confidence) ? gap.confidence.toFixed(2) : '∞'}`,
    );

    await dragCaptchaSlider(page, slider, gap);
    const requestedAtMs = Date.now();

    const solved = await app
      .otpInputs()
      .first()
      .waitFor({ state: 'visible', timeout: 10_000 })
      .then(() => true)
      .catch(() => false);
    if (solved) return requestedAtMs;

    if (attempt < MAX_CAPTCHA_ATTEMPTS) {
      // Wrong drop: the frontend swaps in a fresh single-use challenge under
      // the same slider (handleCaptchaSolve's CAPTCHA_INVALID branch) — wait
      // for that before the next attempt reads the (now stale) background.
      await expect(
        backgroundImg,
        'после неверной попытки должен подгрузиться новый фон капчи',
      ).not.toHaveAttribute('src', oldSrc ?? '', { timeout: 15_000 });
    }
  }

  throw new CaptchaUnsolvedError(
    `не удалось решить капчу за ${MAX_CAPTCHA_ATTEMPTS} попыток по пиксельному анализу — ` +
      'нужен обход капчи для e2e на стороне бэкенда, либо разбор актуальной вёрстки/генерации капчи',
  );
}

test.describe('web · способы входа · вход по номеру телефона', () => {
  // Real money per successful run — see file docstring. A Playwright-level
  // retry would silently fire a second billed SMS against the 3/day cap for a
  // problem a retry cannot possibly fix (wrong number, Grafana misconfigured,
  // captcha markup changed) — so this spec gets exactly one attempt, ever.
  test.describe.configure({ retries: 0 });

  test('вход по коду на телефон: капча решается по пикселям, код считывается из логов Grafana', async ({
    browser,
  }) => {
    test.skip(
      !phoneAuth.number,
      '[SETUP] не задан E2E_PHONE_NUMBER — вход по телефону проверять не на чем; каждый прогон реально отправляет платную SMS, поэтому номер задаётся явно',
    );
    test.skip(
      auth.codeStrategy !== 'grafana' || !grafana.password,
      '[SETUP] нет рабочего способа прочитать код из логов (нужны E2E_CODE_STRATEGY=grafana и GRAFANA_PASSWORD) — без этого SMS была бы отправлена впустую',
    );
    // Captcha retries + up to ~45s of Grafana polling + normal UI/hydration
    // slop on live prod (see login-grafana.spec.ts for the same reasoning).
    test.setTimeout(240_000);

    const normalizedPhone = normalizeRuPhone(phoneAuth.number);
    if (!normalizedPhone) {
      throw new Error(
        `E2E_PHONE_NUMBER "${maskPhone(phoneAuth.number)}" не похож на российский номер ` +
          '(+7XXXXXXXXXX, 8XXXXXXXXXX или 9XXXXXXXXX)',
      );
    }
    const phone = normalizedPhone;

    const context = await browser.newContext({ storageState: consentState });
    let page: Page | null = null;
    let isFreshAccount = false;
    try {
      page = await context.newPage();
      await blockAnalytics(page);
      const app = new WebApp(page);
      const testStartedAtMs = Date.now();

      await app.gotoLogin();
      await app.fillIdentifier(phone);
      let requestedAtMs = Date.now();
      await app.continueButton().click();

      // The captcha gate is scoped to phone identifiers and may in principle
      // be off (GET /users/captcha 404 → maracuya_web falls through to a
      // direct code request) — race both possible next screens rather than
      // assuming the captcha always shows.
      const slider = page.locator('[role="slider"]');
      const captchaSignal = slider.waitFor({ state: 'visible', timeout: 20_000 }).then((): 'captcha' => 'captcha');
      const otpSignal = app
        .otpInputs()
        .first()
        .waitFor({ state: 'visible', timeout: 20_000 })
        .then((): 'otp' => 'otp');
      const outcome = await Promise.race([captchaSignal, otpSignal]);
      // Whichever signal did NOT win the race is still pending and will
      // reject on its own timeout later — swallow that so it never surfaces
      // as an unhandled rejection.
      captchaSignal.catch(() => {});
      otpSignal.catch(() => {});

      if (outcome === 'captcha') {
        try {
          requestedAtMs = await solveCaptchaWithRetries(page, app, slider);
        } catch (err) {
          if (err instanceof CaptchaUnsolvedError) {
            test.skip(true, err.message);
            return;
          }
          throw err;
        }
      } else {
        // eslint-disable-next-line no-console
        console.log('[phone-login] капча не появилась (гейт отключён?) — код запрошен напрямую при клике «Войти»');
      }

      await expect(
        app.otpInputs().first(),
        'после решения капчи (или прямого запроса кода) должен открыться шаг ввода кода',
      ).toBeVisible({ timeout: 15_000 });

      const code = await retrieveVerificationCode(phone, requestedAtMs);
      expect(
        code,
        `[SMS_CODE_NOT_FOUND] код для ${maskPhone(phone)} не найден в логах Grafana — проверь LOG_LOGIN_CODES и GRAFANA_PASSWORD`,
      ).toBeTruthy();

      const verifyResponsePromise = page.waitForResponse(
        (res) => res.url().includes('/users/verify') && res.request().method() === 'POST',
        { timeout: 20_000 },
      );
      await app.enterOtp(code!);
      const verifyResponse = await verifyResponsePromise;
      const verifyBody = (await verifyResponse.json()) as {
        is_new_user?: boolean;
        user?: { is_first_time?: boolean; created_at?: string };
      };
      await app.waitForChatReady();

      // Deciding whether THIS run is what caused a phone-linked account to
      // exist is deliberately hard: RequestLoginCode's response is identical
      // for new and existing identifiers (anti-enumeration — see its
      // docstring in api-gateway/internal/service/user_service.go), and of
      // the two obvious flags:
      //  - `is_new_user` (domain.User.JustRegistered) is only ever set true by
      //    the social/Telegram login paths — VerifyEmailWithCode (the
      //    passwordless email/SMS path THIS test drives) never touches it, so
      //    it reads false here regardless of whether the account is new;
      //  - `user.is_first_time` looked like the next best signal, but
      //    maracuya_web's root layout ALWAYS bootstraps an anonymous guest
      //    session on load (bootstrapSession() in src/app/Layout.tsx) before
      //    this test ever fills in the phone number, so a genuinely new
      //    number is upgraded from THAT guest — and RequestLoginCode
      //    explicitly sets `guest.IsFirstTime = false` on exactly that path.
      //    So is_first_time reads false for a freshly-created account too.
      // The one signal that DOES hold up: `created_at`. This test always
      // starts from a cookie-less browser context, so whatever account ends
      // up holding this phone (brand new, or the auto-bootstrapped guest
      // promoted into it) was created mere seconds before this test ran —
      // while a deliberately provisioned, permanent test number would have
      // been created long before this run. FRESH_ACCOUNT_WINDOW_MS (10min)
      // comfortably separates the two without risking a false positive
      // against a genuinely old account.
      const createdAtMs = Date.parse(verifyBody.user?.created_at ?? '');
      isFreshAccount = Number.isFinite(createdAtMs) && testStartedAtMs - createdAtMs < FRESH_ACCOUNT_WINDOW_MS;
      // eslint-disable-next-line no-console
      console.log(
        `[phone-login] ${maskPhone(phone)}: created_at=${verifyBody.user?.created_at ?? '?'} ` +
          `is_first_time=${String(verifyBody.user?.is_first_time)} is_new_user=${String(verifyBody.is_new_user)} → ` +
          `считаю аккаунт ${isFreshAccount ? 'СОЗДАННЫМ этим прогоном (будет удалён в cleanup)' : 'СУЩЕСТВУЮЩИМ (не трогаю)'}`,
      );

      const meRes = await apiGet<{ phone?: string; role?: string }>(page, `${urls.api}/users/me`);
      expect(meRes.ok, `GET /users/me должен быть успешным (status=${meRes.status})`).toBeTruthy();
      // Compared as a boolean (not `.toBe(phone)`): a failed `.toBe()` would have
      // Playwright print the full, unmasked phone number in its expected/received
      // diff, working against the "never log the number in full" requirement.
      expect(
        meRes.json?.phone === phone,
        'сессия после входа должна принадлежать введённому номеру телефона',
      ).toBe(true);
      expect(meRes.json?.role, 'после входа по коду роль не должна оставаться guest').not.toBe('guest');

      await expect(app.composer(), 'после входа по телефону композер чата должен быть виден').toBeVisible({
        timeout: 15_000,
      });
    } finally {
      // Mandatory cleanup, on ANY outcome above, mirroring
      // registration.spec.ts's rationale: apiDelete() never throws on its own
      // (see src/inPageApi.ts), but page.evaluate() can if the page died
      // mid-test, so this stays wrapped rather than assumed safe.
      if (page && isFreshAccount) {
        try {
          const delRes = await apiDelete(page, `${urls.api}/users/me`);
          // eslint-disable-next-line no-console
          console.log(
            `[phone-login] cleanup DELETE /users/me для ${maskPhone(phone)} → status=${delRes.status} ok=${delRes.ok}`,
          );
          if (!delRes.ok) {
            // eslint-disable-next-line no-console
            console.warn(
              `[phone-login] DELETE /users/me не удался для ${maskPhone(phone)} (status=${delRes.status}) — ` +
                'возможно, номер остался на проде',
            );
          }
        } catch (err) {
          // eslint-disable-next-line no-console
          console.warn(`[phone-login] cleanup threw for ${maskPhone(phone)}: ${(err as Error).message}`);
        }
      } else if (page) {
        // isFreshAccount stays false both when the account genuinely looks
        // pre-existing AND when the flow never reached the verify response at
        // all (e.g. captcha exhausted → skipped before any login code was
        // ever requested) — either way nothing here is known to be created by
        // THIS run, so cleanup deliberately does not delete.
        // eslint-disable-next-line no-console
        console.log(
          `[phone-login] нет признака, что аккаунт для ${maskPhone(phone)} создан этим прогоном (или вход не дошёл ` +
            'до этого шага) — cleanup DELETE пропущен',
        );
      }
      await context.close();
    }
  });
});
