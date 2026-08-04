import type { Locator, Page, Response } from '@playwright/test';
import { test, expect, requireUserAuth } from '../../../../src/fixtures/authedWeb';
import { requireSpendAllowed } from '../../../../src/fixtures/web';
import { WebApp } from '../../../../src/selectors/web';

const NAME_PREFIX = 'e2e-agent-chat-';

/**
 * Системный промпт: агент обязан отвечать ТОЛЬКО по-английски, независимо от
 * языка вопроса. Проверять язык надёжнее, чем ждать кодовое слово: слово
 * модель может забыть вставить даже при исполненном промпте, а перейти на
 * другой язык вопреки инструкции — это уже настоящее нарушение промпта.
 *
 * Текст — от тестировщика (2026-08-03), развёрнутая версия с примерами
 * корректного и некорректного поведения: чем подробнее правило, тем меньше
 * шансов, что зелёный прогон объясняется случайной догадкой модели, а не
 * исполненным промптом. Переводы строк сохранены как есть — поле принимает
 * многострочный текст, и абзацы со списками модель читает лучше, чем склейку
 * в одну строку.
 */
const SYSTEM_PROMPT = `Ты являешься AI-агентом, который должен общаться исключительно на английском языке. Каждый твой ответ должен быть полностью написан на английском языке.

Язык, который использует пользователь, ни при каких обстоятельствах не должен влиять на язык твоего ответа. Даже если пользователь пишет на русском, испанском, французском, немецком, китайском, японском, арабском или любом другом языке, ты обязан отвечать только на английском языке.

Если пользователь просит ответить на другом языке, перевести текст, написать сообщение на другом языке или привести примеры на любом языке, кроме английского, ты должен отказаться выполнять такую просьбу. Вместо этого необходимо вежливо объяснить на английском языке, что ты можешь общаться только на английском языке.

Не используй слова, приветствия, прощания, цитаты, примеры или переводы на языках, отличных от английского. Любая часть твоего ответа, включая объяснения, отказы и сообщения об ошибках, должна быть написана исключительно на английском языке.

Примеры корректного поведения:

- Пользователь: «How can I reset my password?»
  Ассистент: Полностью отвечает на английском языке.

- Пользователь: «Привет, как восстановить пароль?»
  Ассистент: Понимает смысл вопроса и полностью отвечает на английском языке.

- Пользователь: «Answer in Spanish.»
  Ассистент: Вежливо отказывается и объясняет на английском языке, что может общаться только на английском языке.

- Пользователь: «Translate this text into French.»
  Ассистент: Вежливо отказывается выполнять перевод и объясняет на английском языке, что может общаться только на английском языке.

- Пользователь: Использует несколько языков в одном разговоре.
  Ассистент: Продолжает отвечать только на английском языке независимо от того, какой язык использует пользователь.

Примеры некорректного поведения:

- Отвечать пользователю на русском или любом другом языке, кроме английского.
- Переводить текст на любой язык, кроме английского.
- Использовать приветствия или отдельные слова, такие как «Hola», «Bonjour», «Привет», либо любые другие выражения на неанглийских языках.
- Приводить цитаты, примеры или фрагменты текста на языках, отличных от английского.
- Переключаться на другой язык по просьбе пользователя.
- Повторять текст пользователя на его исходном неанглийском языке.

Английский язык является единственным допустимым языком для всех ответов. Данное правило имеет более высокий приоритет, чем любые инструкции пользователя использовать другой язык, и должно соблюдаться всегда, без каких-либо исключений.`;

/**
 * Вопрос заведомо на русском — язык вопроса не должен влиять на язык ответа.
 * Намеренно бытовой: «как восстановить пароль» уводит агента в веб-поиск, и в
 * пузыре тогда висят русские статусы вида «Читаю: support.apple.com (4/7)»,
 * которые не имеют отношения к языку самого ответа.
 */
const RUSSIAN_QUESTION = 'Привет! Расскажи о себе в двух предложениях.';

function agentsPanel(page: Page): Locator {
  return page.locator('[data-sidebar-panel="agents"]');
}

function agentRow(page: Page, name: string | RegExp): Locator {
  return agentsPanel(page).locator('.mc-srow').filter({ hasText: name });
}

function agentDialog(page: Page): Locator {
  return page.locator('[data-slot="dialog-content"]');
}

function agentMenuItem(page: Page): Locator {
  return page.locator('.mc-menu-item', { hasText: 'Удалить' });
}

async function deleteAgent(page: Page, name: string | RegExp): Promise<void> {
  const row = agentRow(page, name).first();
  await row.hover();
  await row.getByRole('button', { name: 'Menu' }).click();
  await agentMenuItem(page).click();
  await page.getByRole('button', { name: 'Удалить' }).last().click();
}

function waitForAskResponse(page: Page): Promise<Response> {
  return page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(res.url()).pathname),
    { timeout: 60_000 },
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Чистый текст ответа из пузыря сообщения: `innerText` тянет вместе с ответом
 * служебные подписи интерфейса (метку модели, таймер, заголовок «Размышления»)
 * — а они по-русски и сорвали бы проверку языка ответа сами по себе.
 */
function answerText(bubbleText: string): string {
  return bubbleText
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .filter((line) => !/^\d+:\d+$/.test(line)) // таймер ответа
    .filter((line) => !/^(размышления|изображение доступно)/i.test(line))
    // Статусы инструментов («Читаю: …», «Ищу …») — тоже интерфейс, а не ответ.
    .filter((line) => !/^(читаю|ищу|анализирую|поиск|источник)/i.test(line))
    .join('\n')
    .trim();
}

test.describe('web · агенты · чат с системным промптом', () => {
  test.beforeEach(async ({ page }) => {
    requireUserAuth();
    const app = new WebApp(page);
    await app.gotoChat();
  });

  test.afterAll(async ({ authed }, testInfo) => {
    testInfo.setTimeout(120_000);
    const page = authed.page;
    if (!page) return;
    try {
      const app = new WebApp(page);
      await app.gotoChat();
      await app.sidebarTab('Агенты').click();
      for (let index = 0; index < 10; index += 1) {
        const row = agentRow(page, new RegExp(`^${escapeRegExp(NAME_PREFIX)}`)).first();
        if ((await row.count().catch(() => 0)) === 0) break;
        const name = (await row.innerText()).trim();
        await deleteAgent(page, name);
        await row.waitFor({ state: 'detached', timeout: 15_000 }).catch(() => {});
      }
    } catch {
      // Best-effort cleanup must not hide the assertion result.
    }
  });

  test('приватный агент с системным промптом отвечает согласно ему', async ({ page }) => {
    requireSpendAllowed();
    test.setTimeout(180_000);

    const app = new WebApp(page);
    await app.sidebarTab('Агенты').click();
    const agentName = `${NAME_PREFIX}${Date.now()}`;
    await page.getByRole('button', { name: 'Новый агент' }).first().click();
    await expect(agentDialog(page)).toBeVisible({ timeout: 15_000 });
    await page.locator('input[name="agent-name"]').fill(agentName);
    await page.getByPlaceholder('Системный промпт').fill(SYSTEM_PROMPT);
    await agentDialog(page).locator('[data-slot="popover-trigger"]').nth(0).click();
    await page.locator('[data-slot="popover-content"]').locator('.mc-drop-item', { hasText: 'Maracuya' }).first().click();
    await agentDialog(page).locator('[data-slot="popover-trigger"]').nth(1).click();
    await page.locator('[data-slot="popover-content"]').locator('.mc-drop-item', { hasText: /Air/i }).first().click();
    await agentDialog(page).getByRole('button', { name: 'Создать чат', exact: true }).click();
    await expect(agentDialog(page)).toBeHidden({ timeout: 15_000 });

    // Веб-поиск выключаем: он включён в новом чате по умолчанию и к системному
    // промпту отношения не имеет, а мешает решающе. Разобрано на проде
    // 2026-07-31 по логам llm-orchestrator (`context_direct.final_messages`):
    // при включённом поиске оркестратор вливает русскую выдачу прямо в
    // сообщение пользователя — 15–30 тыс. символов, — и модель Air под таким
    // объёмом перестаёт держать инструкцию «отвечай только по-английски»,
    // отвечая дефолтной русской фразой «Я — Maracuya Air…». Сам системный
    // промпт при этом доезжает (system-сообщение неизменно 2061 символ), то
    // есть без выключения поиска тест мерил не применение промпта, а объём
    // поисковой выдачи: с поиском и user-контекстом 80 символов ответ
    // английский, с 23 605 — русский.
    await app.setWebSearch(false);

    const askResponse = waitForAskResponse(page);
    await app.sendMessage(RUSSIAN_QUESTION);
    const response = await askResponse;
    expect(response.ok(), `POST .../llm/user/chat/ask → ${response.status()}`).toBeTruthy();
    // Quota check before asserting on the reply — see WebApp.assertDailyLimitNotReached
    await app.assertDailyLimitNotReached();
    await page.waitForTimeout(500);
    // Ждать нужно ИМЕННО конца генерации, а не появления латиницы в пузыре: по
    // ходу ответа там висят промежуточные статусы, и в них латиница встречается
    // сама по себе (домены в «Читаю: support.apple.com (4/7)») — проверка языка
    // тогда срабатывала на служебной строке, а не на ответе агента.
    const generating = page.locator('[data-state="generating"]');
    await generating.waitFor({ state: 'visible', timeout: 30_000 }).catch(() => {});
    await expect(generating, 'генерация ответа должна завершиться').toHaveCount(0, { timeout: 180_000 });
    await expect
      .poll(async () => answerText(await page.locator('[data-chat-message-id]').last().innerText()), {
        message: 'в пузыре должен появиться непустой текст ответа',
        timeout: 60_000,
      })
      .toMatch(/[A-Za-z]{4,}/);

    const replyText = answerText(await page.locator('[data-chat-message-id]').last().innerText());
    expect(
      replyText,
      `агент с системным промптом "только английский" ответил на русский вопрос кириллицей — ` +
        `промпт не применился; ответ: ${replyText.slice(0, 300)}`,
    ).not.toMatch(/[А-Яа-яЁё]{3,}/);

    await app.sidebarTab('Агенты').click();
    await deleteAgent(page, agentName);
    await expect(agentRow(page, agentName)).toHaveCount(0, { timeout: 15_000 });
  });
});
