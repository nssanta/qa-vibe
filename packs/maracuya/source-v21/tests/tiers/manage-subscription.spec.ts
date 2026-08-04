import type { Request } from '@playwright/test';
import { test, expect, requireTierAuth, projectTier } from '../../src/fixtures/tier';
import { WebApp } from '../../src/selectors/web';
import { urls } from '../../src/config';
import { apiGet } from '../../src/inPageApi';

/**
 * Управление подпиской в разделе «Аккаунт и подписки». Заказано тестировщиком
 * 2026-08-04: «У Pro/plus/air открывается управление подпиской в разделе
 * "Аккаунт и подписки"».
 *
 * Как это устроено в продукте (проверено по прод-ветке origin/main 2026-08-04):
 *   - раздел открывается по `/settings?section=subscription`, в меню настроек он
 *     подписан «Аккаунт и подписки» (settings.json → sidebar.subscription);
 *   - кнопка «Управление подпиской» (SubscriptionPlans.tsx) рендерится ТОЛЬКО в
 *     карточке текущего оплаченного тарифа (`isCurrent`), и она `disabled`, если
 *     обработчик не передан. У Free активной подписки нет, поэтому кнопки нет
 *     вовсе — это и проверяет ветка free ниже;
 *   - клик открывает ВНУТРЕННЮЮ модалку `ManageSubscriptionModal` (createPortal в
 *     body, класс `.mc-modal-pop`), заголовок — тот же «Управление подпиской»,
 *     внутри карточка текущего тарифа и блок отмены. Внешней платёжной страницы
 *     здесь нет — она открывается только при покупке ДРУГОГО тарифа.
 *
 * ⚠ ОТМЕНУ ПОДПИСКИ НЕ НАЖИМАТЬ. Кнопка отмены в этой модалке ведёт к
 * `POST /payments/user/subscription/cancel`, и это реальная отмена подписки
 * тарифного аккаунта на живом проде — после неё тарифные тесты (entitlements,
 * gating, pro-*) начнут падать, пока подписку не вернут вручную через админку.
 * Поэтому тест только СМОТРИТ на блок отмены и держит слушатель запросов,
 * который падает, если такой запрос всё-таки ушёл (страховка на случай будущих
 * правок теста).
 *
 * Файл собирается всеми четырьмя тарифными проектами (web-free/air/plus/pro),
 * ветвление — по `projectTier()`: так дешевле и надёжнее, чем ещё один
 * `testIgnore` в playwright.config.ts.
 */

const CANCEL_PATH_RE = /\/payments\/user\/subscription\/cancel(?:[/?]|$)/;

/** Пункт меню настроек — раздел с подписками. */
function subscriptionSectionTab(page: import('@playwright/test').Page) {
  return page.getByRole('button', { name: /^(Аккаунт и подписки|Account and subscriptions)$/ }).first();
}

/**
 * Открыть «Аккаунт и подписки», выдержав пустую страницу.
 *
 * Живой прод периодически отдаёт пустой документ на первый переход (из-за этого
 * в playwright.config.ts стоит retries: 2). Первый прогон этого теста
 * 2026-08-04 так и упал на тарифе Pro: скриншот — полностью белая страница.
 * Поэтому переход повторяется до трёх раз, и лишь потом тест считает, что
 * раздела действительно нет.
 */
async function openSubscriptionSection(page: import('@playwright/test').Page, app: WebApp): Promise<void> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await app.robustGoto('/settings?section=subscription');
    await app.acceptCookies();
    const appeared = await subscriptionSectionTab(page)
      .waitFor({ state: 'visible', timeout: 15_000 })
      .then(() => true)
      .catch(() => false);
    if (appeared) {
      await subscriptionSectionTab(page).click();
      return;
    }
  }
  await expect(
    subscriptionSectionTab(page),
    'в настройках должен быть раздел «Аккаунт и подписки» (три попытки перехода: живой прод иногда отдаёт ' +
      'пустую страницу)',
  ).toBeVisible({ timeout: 20_000 });
}

test.describe('tier · управление подпиской', () => {
  test.beforeEach(async ({ page }) => {
    requireTierAuth();
    test.setTimeout(180_000);
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('в разделе "Аккаунт и подписки" открывается управление подпиской', async ({ page }) => {
    const tier = projectTier();
    const app = new WebApp(page);

    // Страховка от случайной отмены подписки: слушатель живёт весь тест.
    const cancelRequests: Request[] = [];
    const capture = (req: Request): void => {
      if (req.method() === 'POST' && CANCEL_PATH_RE.test(new URL(req.url()).pathname)) cancelRequests.push(req);
    };
    page.on('request', capture);

    try {
      // Факт тарифа берём у бэкенда: если аккаунт засеян неверно, понятнее
      // упасть здесь, чем на отсутствующей кнопке.
      const subscription = await apiGet<{ plan?: string }>(page, `${urls.api}/payments/user/subscription`);
      expect(subscription.ok, `GET /payments/user/subscription → ${subscription.status}`).toBeTruthy();

      await openSubscriptionSection(page, app);

      const manageButton = page.getByRole('button', { name: 'Управление подпиской' }).first();

      if (tier === 'free') {
        // У Free оплаченной подписки нет — управлять нечем, и это правильное
        // поведение. Проверяем именно отсутствие кнопки: так тест на Free не
        // «самоскипается», а несёт смысл.
        //
        // Признак «раздел открылся» — карточки тарифов с кнопкой подключения.
        // Блока «Ваш план» на Free нет (проверено на проде 2026-08-04: у этого
        // тарифа страница показывает только карточки Air/Plus/Pro с кнопками
        // «Подключить …»), поэтому цепляться за него нельзя.
        await expect(
          page.getByRole('button', { name: /^Подключить (Air|Plus|Pro)$/ }).first(),
          'раздел подписок должен открыться (видны карточки тарифов с кнопкой подключения)',
        ).toBeVisible({ timeout: 20_000 });
        await expect(
          manageButton,
          'у бесплатного тарифа не должно быть кнопки «Управление подпиской» — управлять нечем',
        ).toHaveCount(0);
        return;
      }

      await expect(
        manageButton,
        `у тарифа ${tier} в разделе «Аккаунт и подписки» должна быть кнопка «Управление подпиской» — она рендерится ` +
          'в карточке текущего оплаченного тарифа',
      ).toBeVisible({ timeout: 20_000 });
      await expect(
        manageButton,
        'кнопка «Управление подпиской» не должна быть заблокирована у активной подписки',
      ).toBeEnabled();

      await manageButton.click();

      // Модалка — портал в body с классом .mc-modal-pop; внутри заголовок и
      // карточка текущего тарифа.
      const modal = page.locator('.mc-modal-pop').first();
      await expect(modal, 'клик должен открыть модалку управления подпиской').toBeVisible({ timeout: 20_000 });
      await expect(
        modal.getByText('Управление подпиской').first(),
        'в модалке должен быть заголовок «Управление подпиской»',
      ).toBeVisible();
      await expect(
        modal.getByText(/Текущий план|Current plan/).first(),
        'модалка должна показывать текущий тариф пользователя',
      ).toBeVisible({ timeout: 15_000 });

      // Закрываем штатным способом продукта — Escape. Кнопку отмены подписки
      // сознательно НЕ трогаем (см. предупреждение в шапке файла).
      await page.keyboard.press('Escape');
      await expect(modal, 'модалка должна закрываться по Escape').toBeHidden({ timeout: 15_000 });

      expect(
        cancelRequests.length,
        'тест не должен отправлять POST /payments/user/subscription/cancel — это реальная отмена подписки ' +
          'тарифного аккаунта на проде',
      ).toBe(0);
    } finally {
      page.off('request', capture);
    }
  });
});
