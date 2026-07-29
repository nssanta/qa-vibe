import { test, expect } from '../../src/fixtures/web';
import { WebApp } from '../../src/selectors/web';

/**
 * Полный гостевой сценарий В ОДНОМ окне (один test() = один браузерный контекст).
 * Показывает и то, что гость МОЖЕТ (написать сообщение, сменить тему и язык), и
 * то, что запрещено (сменить модель / создать папку / создать второй чат → окно
 * «Войдите»). Устойчив к исчерпанному дневному лимиту гостя: если бесплатные
 * сообщения кончились, вместо ответа показывается модалка «Дневной лимит
 * сообщений достигнут» — тест распознаёт обе ветки.
 *
 * Под флагом E2E_DEMO=1 (его ставит `./qa.sh --demo`), чтобы обычный прогон не
 * тратил гостевое сообщение.
 */
const DEMO = process.env.E2E_DEMO === '1';

/** Дождаться, пока исчезнет оверлей модалки (иначе он перехватывает клики). */
async function waitNoOverlay(page: import('@playwright/test').Page): Promise<void> {
  await page.locator('.modal-overlay-safe').first().waitFor({ state: 'hidden', timeout: 6000 }).catch(() => {});
}

/** Закрыть любую всплывшую модалку: кнопкой отмены/закрытия, иначе Escape. */
async function dismissAnyModal(page: import('@playwright/test').Page): Promise<void> {
  for (const name of [/Не сейчас/i, /Отмена/i, /Закрыть/i]) {
    const btn = page.getByRole('button', { name }).first();
    if (await btn.isVisible().catch(() => false)) {
      await btn.click().catch(() => {});
      break;
    }
  }
  await waitNoOverlay(page);
  if (await page.locator('.modal-overlay-safe').first().isVisible().catch(() => false)) {
    await page.keyboard.press('Escape').catch(() => {});
    await waitNoOverlay(page);
  }
}

test.describe('web · полный гостевой сценарий', () => {
  // Одно окно, один прогон: ретраи открыли бы новые окна и накопили бы гостевые
  // сообщения до дневного лимита. Свежий гость + один проход — квота на месте.
  test.describe.configure({ retries: 0 });

  test('гость: что можно и что под запретом — в одном окне', async ({ page }) => {
    test.skip(!DEMO, 'наглядный сквозной сценарий — запускайте через ./qa.sh --demo');
    test.setTimeout(300_000);

    const app = new WebApp(page);
    const html = page.locator('html');
    // Гостевые запреты действий ведут в модал «Войдите» (оверлей поверх чата).
    const loginModal = page.getByText('Чтобы разблокировать все функции maracuya.', { exact: true });
    const cancelLogin = page.getByRole('button', { name: 'Отмена', exact: true });
    // Исчерпанный дневной лимит сообщений — отдельная модалка (не «Войдите»).
    const limitModal = page.getByText(/лимит сообщений/i);
    const dwellMs = Math.max(0, Number(process.env.E2E_DEMO_DWELL ?? 2500) || 0);

    const expectLoginModalThenClose = async () => {
      await expect(loginModal, 'должно появиться окно «Войдите»').toBeVisible({ timeout: 10_000 });
      await expect(page, 'это модалка, а не переход на /auth/login').not.toHaveURL(/\/auth\/login/);
      await page.waitForTimeout(dwellMs);
      await cancelLogin.click();
      await expect(loginModal).toBeHidden();
      await waitNoOverlay(page);
    };

    await app.gotoChat();
    await app.waitForChatReady();

    await test.step('1) МОЖНО: пишет сообщение (ответ, либо дневной лимит)', async () => {
      await app.sendMessage('Привет! Ответь, пожалуйста, одним словом.');
      const generating = page.locator('[data-state="generating"]');
      await expect(generating.or(limitModal), 'должен пойти ответ ИЛИ всплыть модалка лимита')
        .toBeVisible({ timeout: 45_000 });
      if (await generating.isVisible().catch(() => false)) {
        await expect(page.locator('[data-state="send"]'), 'ответ должен прийти (стрим завершился)')
          .toBeVisible({ timeout: 120_000 });
      } else {
        // Дневной лимит гостя исчерпан — это тоже валидная реакция. Закрываем модалку.
        await page.waitForTimeout(dwellMs);
        await dismissAnyModal(page);
        test.info().annotations.push({
          type: 'note',
          description: 'дневной лимит гостя исчерпан → показана модалка лимита (ожидаемо)',
        });
      }
    });

    await test.step('2) НЕЛЬЗЯ: сменить модель → «Войдите»', async () => {
      await app.openAgentSwitcher();
      await app.switcherDialog().locator('[data-bot-id]:not([aria-disabled="true"])').first().click();
      await expectLoginModalThenClose();
      if (await app.switcherDialog().isVisible().catch(() => false)) {
        await page.keyboard.press('Escape');
      }
    });

    await test.step('3) НЕЛЬЗЯ: создать папку → «Войдите»', async () => {
      await app.sidebarTab('Папки').click();
      await page.getByRole('button', { name: 'Новая папка' }).first().click();
      await expectLoginModalThenClose();
      await app.sidebarTab('Чаты').click();
    });

    await test.step('4) НЕЛЬЗЯ: создать агента → «Войдите»', async () => {
      await app.sidebarTab('Агенты').click();
      await page.getByRole('button', { name: 'Новый агент' }).first().click();
      await expectLoginModalThenClose();
      await app.sidebarTab('Чаты').click();
    });

    await test.step('5) НЕЛЬЗЯ: создать второй чат → «Войдите» (если чат уже есть)', async () => {
      await app.newChatButton().click();
      await page.waitForTimeout(1000);
      if (await loginModal.isVisible().catch(() => false)) {
        await page.waitForTimeout(dwellMs);
        await cancelLogin.click();
        await expect(loginModal).toBeHidden();
        await waitNoOverlay(page);
      } else {
        // У гостя ещё нет ни одного чата (дневной лимит был исчерпан) — тогда
        // второй чат не блокируется. Это ожидаемое поведение, фиксируем.
        await expect(app.composer()).toBeVisible();
        test.info().annotations.push({
          type: 'note',
          description: 'у гостя не было чата (дневной лимит) → гейт второго чата не сработал, это ожидаемо',
        });
      }
    });

    await test.step('6) МОЖНО: настройки — персонализация и тема (без входа)', async () => {
      await app.settingsButton().click();
      // Раздел темы на проде называется «Персонализация».
      await page.getByRole('button', { name: 'Персонализация' }).first().click();
      await expect(loginModal, 'настройки гостю доступны — без «Войдите»').toBeHidden();
      // Смена темы, если кнопки палитр присутствуют. Надёжный признак тёмной темы —
      // класс `dark` на <html> (ThemeContext toggle-ит именно его), а не имя палитры.
      const darkBtn = page.getByRole('button', { name: 'Тёмная' }).first();
      const hasThemeCards = await darkBtn.waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false);
      if (hasThemeCards) {
        await darkBtn.click();
        await expect(html, 'должна включиться тёмная тема').toHaveClass(/\bdark\b/);
        await page.waitForTimeout(dwellMs);
        await page.getByRole('button', { name: 'Светлая' }).first().click();
        await expect(html, 'должна включиться светлая тема').not.toHaveClass(/\bdark\b/);
      }
    });

    await test.step('7) МОЖНО: открыть язык в настройках (без входа)', async () => {
      await page.getByRole('button', { name: 'Язык' }).first().click();
      await expect(page.getByText('English', { exact: true }).first()).toBeVisible();
      await expect(page.getByText('Русский', { exact: true }).first()).toBeVisible();
      await expect(loginModal, 'язык гостю доступен — без «Войдите»').toBeHidden();
    });

    await test.step('8) МОЖНО: поддержка — контакты и ссылки на приложения', async () => {
      await page.getByRole('button', { name: 'Поддержка и контакты' }).first().click();
      // Реквизиты компании отрисованы.
      await expect(page.getByText('ООО «Кениг Евро Ассистанс»')).toBeVisible();
      // Перехватываем window.open, чтобы проверить адреса кнопок, не загружая
      // внешние сайты (Telegram/WhatsApp).
      await page.evaluate(() => {
        const w = window as unknown as { __opened: string[] };
        w.__opened = [];
        window.open = ((url?: string | URL) => {
          w.__opened.push(String(url));
          return null;
        }) as typeof window.open;
      });
      const tg = page.getByRole('button', { name: /Telegram/i }).first();
      const wa = page.getByRole('button', { name: /Whatsapp/i }).first();
      await expect(tg, 'кнопка Telegram нажимаема').toBeEnabled();
      await expect(wa, 'кнопка WhatsApp нажимаема').toBeEnabled();
      await expect(page.getByRole('button', { name: /Email/i }).first(), 'кнопка Email нажимаема').toBeEnabled();
      await tg.click();
      await page.waitForTimeout(dwellMs);
      await wa.click();
      const opened = await page.evaluate(() => (window as unknown as { __opened: string[] }).__opened);
      expect(opened.some((u) => u.includes('t.me/maracuyaRu')), 'Telegram → t.me/maracuyaRu').toBe(true);
      expect(opened.some((u) => u.includes('wa.me/79668732297')), 'WhatsApp → wa.me/79668732297').toBe(true);
      // Ссылка на скачивание Windows-приложения (в сайдбаре настроек) — правильный домен.
      const winLink = page.getByRole('link', { name: /Windows/i }).first();
      if (await winLink.isVisible().catch(() => false)) {
        await expect(winLink, 'ссылка Windows ведёт на desktop-app.maracuya.ru').toHaveAttribute('href', /desktop-app\.maracuya\.ru/);
      }
    });
  });
});
