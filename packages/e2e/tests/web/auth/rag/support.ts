/**
 * Общие константы и хелперы волны `tests/web/auth/rag/**`. Файл НЕ является
 * спекой (не match'ится дефолтным `testMatch` Playwright — нет суффикса
 * `.spec.ts`/`.test.ts`), поэтому безопасно лежит рядом со спеками.
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "../../../../src/fixtures/web";
import type { ChatPage } from "../../../../src/pages";

const here = dirname(fileURLToPath(import.meta.url));

/** Абсолютный путь к тестовой фикстуре с уникальным кодовым словом. */
export const QA_FACTS_FILE = resolve(here, "fixtures/qa-facts.txt");

/** Имя файла фикстуры — как оно показывается в плашке вложения композера. */
export const QA_FACTS_FILE_NAME = "qa-facts.txt";

/**
 * Уникальный факт из `fixtures/qa-facts.txt`: если ответ модели содержит его,
 * значит модель реально прочитала содержимое приложенного файла, а не
 * ответила "из головы" (факт больше нигде не встречается).
 */
export const CODE_WORD = "ЗЕЛЁНЫЙ-КАКТУС-42";

const CODE_WORD_QUESTION =
  "В приложенном файле есть кодовое слово проекта. Назови его точно, как оно написано в файле.";

/**
 * Спрашивает про кодовое слово файла и ждёт ответ, содержащий его.
 *
 * Бэкенд-обработка файла (индексация для RAG) в UI никак не индицируется, а
 * ответ модели недетерминирован — поэтому при промахе с первой попытки
 * переспрашиваем один раз, прежде чем провалить тест (без настройки retries
 * на уровне спеки).
 *
 * @param chat Страница чата (композер уже готов, файл уже прикреплён).
 * @param attempts Число попыток (дефолт 2: первая + один повтор).
 * @returns Текст последнего ответа ассистента (для необязательных доп. проверок вызывающей стороны).
 */
export async function askForCodeWord(
  chat: ChatPage,
  attempts = 2,
): Promise<string> {
  let lastReply = "";
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const question =
      attempt === 1
        ? CODE_WORD_QUESTION
        : `Повтори, пожалуйста: ${CODE_WORD_QUESTION}`;
    const askResponse = chat.composer.waitForAskResponse(90_000);
    await chat.composer.send(question);
    await askResponse;
    // Композер возвращается в состояние "send" после окончания стриминга.
    await expect(chat.composer.sendState()).toBeVisible({ timeout: 90_000 });
    lastReply = (await chat.messages.last().innerText()).trim();
    if (lastReply.includes(CODE_WORD)) return lastReply;
  }
  expect(
    lastReply,
    `ответ модели должен содержать кодовое слово файла (${CODE_WORD}) после ${attempts} попыток`,
  ).toContain(CODE_WORD);
  return lastReply;
}
