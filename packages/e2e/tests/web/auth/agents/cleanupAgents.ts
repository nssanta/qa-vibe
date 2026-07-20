/**
 * Страховочная уборка тестовых агентов (гигиена стенда).
 *
 * Каждый спек этой папки удаляет созданных агентов сам по ходу теста, но если
 * тест упал до своего шага удаления — агент останется висеть на dev-стенде.
 * Эта функция вызывается из `afterAll` каждого спека как сеть безопасности:
 * находит агентов с именем на заданный префикс (`qa-e2e-...-`) и удаляет их
 * через обычный UI-путь (то же меню/подтверждение, что и в тестах).
 *
 * Намеренно НЕ использует фикстуру `page` (недоступна в `afterAll`) — поднимает
 * свой собственный контекст с тем же `storageState`, что и проект `web-auth`.
 * Полностью терпима к отсутствию сессии/данных: любая ошибка проглатывается,
 * чтобы уборка никогда не роняла прогон тестов.
 */
import type { Browser } from "@playwright/test";
import { ChatPage, AgentsPanel } from "../../../../src/pages";
import { storageState } from "../../../../src/config";

export async function cleanupStrayAgents(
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
      const agents = new AgentsPanel(page);
      await agents.open();
      // ВАЖНО: сразу после переключения вкладки список ещё не подгружен
      // (первый фетч в полёте) — count() в этот момент честно равен 0, и без
      // этого ожидания цикл ниже решил бы «чистить нечего» и вышел бы,
      // реально ничего не удалив (поймано живым прогоном: agentов оставались
      // висеть на стенде, хотя cleanup отчитывался об успехе). Ждём ЛИБО
      // первую строку, ЛИБО пустое состояние — что наступит раньше.
      await Promise.race([
        agents.rows().first().waitFor({ state: "visible", timeout: 15_000 }),
        agents.emptyState().waitFor({ state: "visible", timeout: 15_000 }),
      ]).catch(() => {});

      // Не более 20 итераций — страховка от бесконечного цикла, если
      // удаление молча не срабатывает (тогда лучше упасть на count() > 0
      // после цикла, чем зависнуть).
      for (let i = 0; i < 20; i += 1) {
        const row = agents
          .row(new RegExp(`^${escapeRegExp(namePrefix)}`))
          .first();
        if ((await row.count().catch(() => 0)) === 0) break;
        const name = (await row.innerText()).trim();
        await agents.deleteAgent(name);
        // Ждём именно ЭТУ строку (по точному имени), а не широкий префикс:
        // если под тем же префиксом остаются другие агенты, широкий локатор
        // всегда находит "видимый" элемент (уже другую строку) и никогда не
        // сообщает detached — проверено живым прогоном.
        await agents
          .row(name)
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
