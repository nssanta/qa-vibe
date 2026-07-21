/**
 * Реестр исполнителей (executor-ов) шаблонных шагов кастомных сценариев.
 *
 * Схемы и метаданные шагов — общий источник истины в `@qa/catalog` (`steps.ts`).
 * Здесь живёт ТОЛЬКО исполнение: маппинг `type` → заранее написанная функция на
 * Playwright. Произвольный код из БД не исполняется — это белый список.
 *
 * Переиспользуем page-object слой (`src/pages/*`): чат-шаги ходят через Composer
 * и MessageList, а не дублируют селекторы.
 */

import { statSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect, type Download, type Page } from "@playwright/test";
import type { Step } from "@qa/catalog";
import { ChatPage } from "../pages/ChatPage";
import { postVisualCheck, resolveVisualCheckEnv } from "./visualCheck";

/**
 * Контекст исполнения одного сценария: собирает ошибки консоли/pageerror для
 * шага `expect_no_errors` и скачивания для шага `expect_download`. Заводится
 * один раз на тест.
 */
export interface StepContext {
  /** Накопленные ошибки консоли и необработанные исключения страницы. */
  readonly errors: string[];
  /**
   * Скачивания, пойманные за время сценария (в т.ч. запущенные ДО шага
   * `expect_download`, например предыдущим `click`) — см. исполнитель
   * `expect_download` ниже.
   */
  readonly downloads: Download[];
}

/**
 * Заводит контекст исполнения и вешает слушатели ошибок/скачиваний на страницу.
 *
 * @param page Playwright-страница теста.
 * @returns Контекст с массивами ошибок и скачиваний, наполняемыми по ходу сценария.
 */
export function createStepContext(page: Page): StepContext {
  const errors: string[] = [];
  const downloads: Download[] = [];
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    // Сетевой шум загрузки ресурсов (аналитика/шрифты на dev-стенде) — не
    // ошибка приложения; настоящие сбои сети ловятся ассертами шагов.
    if (msg.text().includes("Failed to load resource")) return;
    errors.push(`console.error: ${msg.text()}`);
  });
  page.on("download", (download) => downloads.push(download));
  return { errors, downloads };
}

/** Таймаут ожидания НОВОГО скачивания в шаге `expect_download` (см. ниже). */
const DOWNLOAD_WAIT_TIMEOUT_MS = 20_000;

/** Порог diff-ratio визуальной проверки по умолчанию (см. шаг `visual_check`). */
const DEFAULT_VISUAL_MAX_DIFF_RATIO = 0.05;

/**
 * Сравнивает два PNG-скриншота на побайтовую идентичность (размер + хэш).
 * Грубая эвристика для шага `expect_not_frozen`: не различает семантику
 * (осмысленное изменение vs. пиксельный шум), только «идентичны ли кадры
 * целиком» — см. ограничения в докстринге `ExpectNotFrozenStepSchema`
 * (`@qa/catalog/steps`).
 *
 * @param a Первый PNG-скриншот.
 * @param b Второй PNG-скриншот.
 * @returns `true`, если кадры побайтово идентичны.
 */
function framesEqual(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) return false;
  const hash = (buf: Buffer) => createHash("sha1").update(buf).digest("hex");
  return hash(a) === hash(b);
}

/**
 * Исполняет один шаг сценария на странице.
 *
 * @param page Playwright-страница (проект web-guest, baseURL = веб-фронт).
 * @param step Валидный шаг из белого списка.
 * @param ctx  Контекст исполнения сценария (ошибки для expect_no_errors).
 */
export async function executeStep(
  page: Page,
  step: Step,
  ctx: StepContext,
): Promise<void> {
  switch (step.type) {
    case "open_page": {
      await page.goto(step.path, { waitUntil: "domcontentloaded" });
      return;
    }
    case "element_visible": {
      // Смысл шага — «на странице ЕСТЬ видимый такой элемент», поэтому скрытые
      // совпадения отфильтровываем: иначе общий селектор (например `input`)
      // цепляется за первый спрятанный элемент и шаг ложно падает.
      const locator = step.selector
        ? page.locator(step.selector).filter({ visible: true })
        : page
            .getByText(step.text!, { exact: false })
            .filter({ visible: true });
      await expect(locator.first()).toBeVisible({ timeout: 15_000 });
      return;
    }
    case "click": {
      const locator = step.selector
        ? page.locator(step.selector)
        : page.getByText(step.text!, { exact: false });
      await locator.first().click();
      return;
    }
    case "fill": {
      await page.locator(step.selector).first().fill(step.value);
      return;
    }
    case "expect_text": {
      const scope = step.selector
        ? page.locator(step.selector).first()
        : page.locator("body");
      await expect(scope).toContainText(step.contains, { timeout: 15_000 });
      return;
    }
    case "expect_no_errors": {
      expect(
        ctx.errors,
        `на странице возникли ошибки: ${ctx.errors.join(" | ")}`,
      ).toEqual([]);
      return;
    }
    case "chat_ask": {
      const chat = new ChatPage(page);
      await chat.composer.waitReady();
      // Ждём ответ chat-completion: подписываемся ДО отправки (иначе гонка).
      const askResponse = chat.composer.waitForAskResponse(60_000);
      await chat.composer.send(step.message);
      const response = await askResponse;
      expect(
        response.ok(),
        `POST …/llm/user/chat/ask → ${response.status()}`,
      ).toBeTruthy();
      return;
    }
    case "chat_expect_reply": {
      const chat = new ChatPage(page);
      // Композер возвращается в состояние send после окончания стриминга.
      await expect(page.locator('[data-state="send"]')).toBeVisible({
        timeout: 60_000,
      });
      const reply = (await chat.messages.last().innerText()).trim();
      expect(
        reply.length,
        "ответ ассистента не должен быть пустым",
      ).toBeGreaterThan(0);
      if (step.minLength !== undefined) {
        expect(
          reply.length,
          `ответ короче minLength=${step.minLength}`,
        ).toBeGreaterThanOrEqual(step.minLength);
      }
      if (step.containsAny && step.containsAny.length > 0) {
        const lower = reply.toLowerCase();
        const hit = step.containsAny.some((s) =>
          lower.includes(s.toLowerCase()),
        );
        expect(
          hit,
          `ответ не содержит ни одной из подстрок: ${step.containsAny.join(", ")}`,
        ).toBeTruthy();
      }
      return;
    }
    case "wait": {
      await page.waitForTimeout(step.seconds * 1000);
      return;
    }
    case "select_model": {
      const chat = new ChatPage(page);
      await chat.selectModel(step.model);
      return;
    }
    case "expect_download": {
      const ext = step.extension.startsWith(".")
        ? step.extension
        : `.${step.extension}`;
      const minSize = step.minSize ?? 0;
      const matches = (d: Download) =>
        d.suggestedFilename().toLowerCase().endsWith(ext.toLowerCase());

      // Скачивание могло уже случиться (обычно его запускает предыдущий шаг
      // `click`) — сначала смотрим в уже накопленный ctx.downloads, и только
      // если там ничего подходящего нет, ждём НОВОЕ событие с таймаутом.
      let download = ctx.downloads.find(matches);
      if (!download) {
        download = await page
          .waitForEvent("download", {
            timeout: DOWNLOAD_WAIT_TIMEOUT_MS,
            predicate: matches,
          })
          .catch(() => undefined);
      }
      expect(
        download,
        `не дождались скачивания файла с расширением «${ext}»`,
      ).toBeTruthy();

      const path = await download!.path();
      expect(path, "скачанный файл должен сохраниться на диск").not.toBeNull();
      const size = statSync(path!).size;
      expect(
        size,
        `размер скачанного файла (${size} байт) должен быть больше ${minSize}`,
      ).toBeGreaterThan(minSize);
      return;
    }
    case "expect_single_window": {
      const count = page.context().pages().length;
      expect(
        count,
        `открыто страниц в контексте: ${count} (ожидалась ровно 1)`,
      ).toBe(1);
      return;
    }
    case "visual_check": {
      const env = resolveVisualCheckEnv();
      const maxDiffRatio = step.maxDiffRatio ?? DEFAULT_VISUAL_MAX_DIFF_RATIO;
      if (env.controlUrl === "") {
        // control-plane не настроен для визуалок в этом прогоне — no-op.
        console.log(
          `[visual_check] QA_CONTROL_URL не задан — шаг «${step.name}» пропущен`,
        );
        return;
      }
      const shot = await page.screenshot({ type: "png" });
      await postVisualCheck(
        env,
        step.name,
        shot.toString("base64"),
        maxDiffRatio,
      );
      return;
    }
    case "expect_not_frozen": {
      const seconds = step.seconds ?? 2;
      const first = await page.screenshot({ type: "png" });
      await page.waitForTimeout(seconds * 1000);
      const second = await page.screenshot({ type: "png" });
      expect(
        framesEqual(first, second),
        `экран не изменился за ${seconds}s — похоже на зависание`,
      ).toBeFalsy();
      return;
    }
  }
}
