/**
 * Страховочная уборка тестовых чатов (гигиена стенда).
 *
 * Каждый спек этой папки удаляет созданные им чаты сам по ходу теста, но если
 * тест упал до своего шага удаления — чат останется висеть на dev-стенде,
 * вперемешку со СТАРЫМИ чатами реального пользователя (трогать их нельзя).
 * Эта функция вызывается из `afterAll` каждого спека как сеть безопасности:
 * находит чаты с названием на заданный префикс (`qa-e2e-<suite>-`) и удаляет
 * их через обычный UI-путь (то же меню/подтверждение, что и в тестах) —
 * никогда не трогает чаты без этого префикса.
 *
 * Намеренно НЕ использует фикстуру `page` (недоступна в `afterAll`) — поднимает
 * свой собственный контекст с тем же `storageState`, что и проект `web-auth`.
 * Полностью терпима к отсутствию сессии/данных: любая ошибка проглатывается,
 * чтобы уборка никогда не роняла прогон тестов.
 */
import type { Browser } from "@playwright/test";
import { ChatPage } from "../../../../src/pages";
import { storageState } from "../../../../src/config";

export async function cleanupStrayChats(
  browser: Browser,
  namePrefix: string,
): Promise<void> {
  try {
    const context = await browser.newContext({
      storageState: storageState.user,
    });
    try {
      const page = await context.newPage();
      // Дев-стенд изредка «холодно» отвечает на самую первую навигацию
      // свежего контекста дольше дефолтных 30с.
      page.setDefaultNavigationTimeout(60_000);
      const chat = new ChatPage(page);
      await chat.open();
      await chat.waitReady();

      // Не более 20 итераций — страховка от бесконечного цикла, если
      // удаление молча не срабатывает (тогда лучше упасть на count() > 0
      // после цикла, чем зависнуть).
      for (let i = 0; i < 20; i += 1) {
        const row = chat.sidebar
          .chatRow(new RegExp(`^${escapeRegExp(namePrefix)}`))
          .first();
        if ((await row.count().catch(() => 0)) === 0) break;
        const name = (await row.innerText()).trim();
        await chat.sidebar.deleteChat(name);
        // Ждём именно ЭТУ строку (по точному имени), а не широкий префикс:
        // если под тем же префиксом остаются другие чаты, широкий локатор
        // всегда находит "видимый" элемент (уже другую строку) и никогда не
        // сообщает detached (см. аналогичный комментарий в cleanupAgents.ts).
        await chat.sidebar
          .chatRow(name)
          .first()
          .waitFor({ state: "detached", timeout: 15_000 })
          .catch(() => {});
      }
    } finally {
      await context.close();
    }
  } catch {
    // best-effort: нет сессии/сети — не роняем прогон из-за уборки.
  }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
