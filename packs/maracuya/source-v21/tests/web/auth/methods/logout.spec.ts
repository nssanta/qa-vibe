import { test, expect } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';
import { urls, auth, grafana } from '../../../../src/config';
import { loginViaGrafana } from '../../../../src/auth/uiLogin';
import { apiGet, apiPost } from '../../../../src/inPageApi';
import { blockAnalytics } from '../../../../src/net';
import { ChatList, createChatViaApi, deleteChatViaApi, uniqueChatName } from '../../../../src/selectors/chats';

/**
 * Logout as a self-contained scenario: raise OUR OWN one-off session (a real
 * email-OTP UI login in an isolated context) → confirm it is logged in →
 * POST /users/logout invalidates THAT session → clearing the cookie and
 * reloading /chat shows the guest login CTA again.
 *
 * A dedicated session, not the shared worker-scoped page from
 * `fixtures/authedWeb`: logging THAT one out would invalidate it server-side
 * for every other authed-chat test sharing the same worker (see that
 * fixture's docstring). An isolated context makes this scenario safe for its
 * neighbours, at the cost of needing a working code source (self-skips
 * otherwise).
 */
test.describe('web · способы входа · выход из аккаунта', () => {
  test('выход снова показывает на /chat призыв ко входу для гостя', async ({ browser }) => {
    test.setTimeout(90_000);
    if (!auth.userEmail || (auth.codeStrategy === 'grafana' ? !grafana.password : auth.codeStrategy === 'none')) {
      throw new Error('[PRECHECK_LOGOUT_AUTH] no working code source for the logout account');
    }

    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await blockAnalytics(page);
      const app = new WebApp(page);

      // 1) Raise our OWN session via a real email-OTP login (throws if no code
      // can be retrieved — the skip above already covers the expected case).
      await loginViaGrafana(page, auth.userEmail);
      await expect(app.loginCta()).toHaveCount(0); // logged in

      // 2) Log out THIS session. The httpOnly session cookie this real UI login
      // set only authenticates this same page (see fixtures/authedWeb docstring)
      // — call through the page's own fetch (apiPost), not page.request.
      await apiPost(page, `${urls.api}/users/logout`, {});
      await page.context().clearCookies();
      await page.reload({ waitUntil: 'domcontentloaded' });

      // 3) Guest again: the login CTA is back.
      await expect(app.loginCta()).toBeVisible({ timeout: 15_000 });
    } finally {
      await context.close();
    }
  });

  /**
   * После выхода история пользователя недоступна — конкретно чат, заведённый
   * в ЭТОЙ же сессии, не должен быть виден ни в сайдбаре, ни через `/conversations`.
   *
   * ВАЖНЫЙ НЮАНС продукта (useUserStore.logOut, прочитано в maracuya_web
   * 2026-08-04): logOut ставит `authTimestamp: 0` — намеренно, чтобы RequireAuth
   * на СЛЕДУЮЩЕМ визите не бросал на /auth/login как при "сессия отозвана", а
   * поднимал обычную гостевую сессию. Поэтому проверка ниже не требует
   * обязательного нахождения на /auth/login: сразу после подтверждения выхода
   * (handleLogout сам зовёт navigate("/auth/login")) страница окажется там, но
   * следующая навигация на /chat может поднять НОВУЮ гостевую сессию и увести
   * на /chat — это и есть ожидаемое "истории нет" состояние, а не поломка теста.
   */
  test('после выхода история пользователя (чат) недоступна', async ({ browser }) => {
    test.setTimeout(120_000);
    if (!auth.userEmail || (auth.codeStrategy === 'grafana' ? !grafana.password : auth.codeStrategy === 'none')) {
      throw new Error('[PRECHECK_LOGOUT_AUTH] no working code source for the logout account');
    }

    const context = await browser.newContext();
    let chatId: string | null = null;
    const chatName = uniqueChatName('logout-history');
    try {
      const page = await context.newPage();
      await blockAnalytics(page);
      const app = new WebApp(page);
      const chats = new ChatList(page);

      // 1) Своя изолированная сессия — та же причина, что у соседнего теста:
      // выход из общей worker-сессии сломал бы её для остальных authed-тестов.
      await loginViaGrafana(page, auth.userEmail);
      await expect(app.loginCta()).toHaveCount(0);

      // 2) Заводим чат БЕЗ единой генерации (createChatViaApi — тот же payload,
      // что и продукт, но без реального ответа модели) и убеждаемся, что он
      // виден в сайдбаре как обычная история пользователя.
      chatId = await createChatViaApi(page, chatName);
      await app.gotoChat();
      await expect(
        chats.row(chatName),
        `чат "${chatName}" должен быть виден в сайдбаре сразу после создания`,
      ).toBeVisible({ timeout: 20_000 });

      // 3) Выход через UI: настройки (раздел "Тариф/аккаунт" открывается по
      // умолчанию, SettingsPage.tsx) → кнопка «Выйти» у аккаунта → подтверждение
      // в модалке (ConfirmModal: заголовок/кнопка подтверждения — тоже «Выйти»,
      // поэтому кнопка подтверждения берётся СКОУПНУТОЙ на `.modal-overlay-safe`,
      // иначе `getByRole` находит сразу два элемента с именем «Выйти»).
      await app.settingsButton().click();
      const logoutTrigger = page.getByRole('button', { name: 'Выйти', exact: true });
      await expect(logoutTrigger, 'кнопка «Выйти» должна быть видна в настройках аккаунта').toBeVisible({
        timeout: 20_000,
      });
      await logoutTrigger.click();

      await expect(
        page.getByText('Вы уверены, что хотите выйти?', { exact: true }),
        'должна появиться модалка подтверждения выхода',
      ).toBeVisible({ timeout: 10_000 });
      const confirmButton = page.locator('.modal-overlay-safe').getByRole('button', { name: 'Выйти', exact: true });
      await confirmButton.click();

      // handleLogout сам делает navigate("/auth/login") сразу после logOut() —
      // это первый детерминированный сигнал, что выход прошёл (а не просто
      // модалка закрылась).
      await expect(page).toHaveURL(/\/auth\/login/, { timeout: 20_000 });

      // 4) chatStore — легаси-ключ, но clearAllStores() всегда пытается его
      // удалить (src/store/clearAllStores.ts) — после выхода его не должно быть.
      const chatStoreKey = await page.evaluate(() => localStorage.getItem('chatStore'));
      expect(chatStoreKey, 'localStorage не должен содержать ключ "chatStore" после выхода').toBeNull();

      // 5) Повторный визит на /chat: сессии уже нет, RequireAuth поднимает
      // (или не поднимает) гостя — в обоих случаях это НЕ сессия, в которой
      // жил наш чат, поэтому строки чата в сайдбаре быть не должно.
      await app.gotoChat();
      await expect(
        chats.row(chatName),
        `чат "${chatName}" не должен быть виден в сайдбаре после выхода из аккаунта`,
      ).toHaveCount(0, { timeout: 15_000 });

      // 6) /conversations — либо 401 (сессии нет вовсе), либо 200 со списком
      // БЕЗ нашего чата (свежая гостевая сессия завела чат заново с нуля).
      const conversations = await apiGet<{ conversations?: { conversation_id: string }[] } | { conversation_id: string }[]>(
        page,
        `${urls.api}/conversations?page=1&page_size=100`,
      );
      if (conversations.status !== 401) {
        const list = Array.isArray(conversations.json)
          ? conversations.json
          : (conversations.json as { conversations?: { conversation_id: string }[] })?.conversations ?? [];
        expect(
          list.some((c) => c.conversation_id === chatId),
          `GET /conversations не должен содержать чат "${chatName}" (id ${chatId}) после выхода из аккаунта; ` +
            `получен статус ${conversations.status}`,
        ).toBe(false);
      }
    } finally {
      // Сессия изолированного контекста уже недействительна после выхода —
      // удалить чат нечем, поэтому логинимся заново специально для уборки.
      // Best-effort: провал уборки не должен валить сам тест.
      if (chatId) {
        try {
          const page = context.pages()[0] ?? (await context.newPage());
          await loginViaGrafana(page, auth.userEmail);
          await deleteChatViaApi(page, chatId);
        } catch {
          /* уборка best-effort */
        }
      }
      await context.close();
    }
  });
});
