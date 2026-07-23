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

import { existsSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Download, type Page } from "@playwright/test";
import type { Step } from "@qa/catalog";
import { ChatPage } from "../pages/ChatPage";
import { LoginPage } from "../pages/LoginPage";
import { AgentsPanel } from "../pages/components/AgentsPanel";
import { AttachmentPicker } from "../pages/components/AttachmentPicker";
import { retrieveVerificationCode } from "../auth/codeRetriever";
import { auth, env, timeouts, urls } from "../config";
import { postVisualCheck, resolveVisualCheckEnv } from "./visualCheck";
import { assertEvalResult, describeEvalResult, withTimeout } from "./evalJs";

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

/** Порог diff-ratio визуальной проверки по умолчанию (см. шаг `visual_check`). */
const DEFAULT_VISUAL_MAX_DIFF_RATIO = 0.05;

/**
 * Каталог встроенных файлов-примеров для шага `upload_file` — общий с
 * RAG-волной тестов (`tests/web/auth/rag/fixtures`, см. `support.ts` /
 * `file-in-chat.spec.ts`). Ассеты не дублируются: шаг ссылается на тот же
 * файл, что уже используется живым тестом вложений.
 */
const UPLOAD_ASSETS_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../tests/web/auth/rag/fixtures",
);

/** Ассет по умолчанию для `upload_file`, если `fileName` не задан. */
const DEFAULT_UPLOAD_ASSET = "qa-facts.txt";

/**
 * Провайдер моделей по умолчанию для шага `create_agent`. Схема шага не
 * содержит отдельного поля «провайдер» (только `model`) — на дев-стенде
 * единственный реально используемый провайдер моделей агента «Maracuya» (см.
 * `agent-crud.spec.ts`/`agent-chat.spec.ts`), поэтому он остаётся дефолтом,
 * но настраивается через `E2E_AGENT_PROVIDER` — на другой целевой площадке
 * имя провайдера может быть другим.
 */
const DEFAULT_AGENT_PROVIDER = env("E2E_AGENT_PROVIDER", "Maracuya");

/**
 * Экранирует спецсимволы регулярного выражения — превращает произвольную
 * строку в буквальный паттерн (используется для регистронезависимого поиска
 * названия модели по подстроке в `create_agent`).
 *
 * @param value Произвольная строка (например `step.model`).
 * @returns Строка, безопасная для использования внутри `new RegExp(...)`.
 */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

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
      await expect(locator.first()).toBeVisible({
        timeout: step.timeoutMs ?? timeouts.element,
      });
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
      await expect(scope).toContainText(step.contains, {
        timeout: step.timeoutMs ?? timeouts.element,
      });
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
      const askResponse = chat.composer.waitForAskResponse(timeouts.chatReply);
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
        timeout: step.timeoutMs ?? timeouts.chatReply,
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
            timeout: step.timeoutMs ?? timeouts.download,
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
    case "reload_page": {
      // Проверка персистентности после F5 — без ожидания "networkidle" (SSE-
      // соединения чата держат сеть активной бесконечно).
      await page.reload({ waitUntil: "domcontentloaded" });
      return;
    }
    case "press_key": {
      await page.keyboard.press(step.key);
      return;
    }
    case "expect_url": {
      if (step.contains !== undefined) {
        // SPA-редиректы не всегда сопровождаются навигационным событием
        // (client-side роутинг) — поллинг url() надёжнее, чем toHaveURL.
        await expect
          .poll(() => page.url(), {
            timeout: step.timeoutMs ?? timeouts.element,
            message: `URL должен содержать «${step.contains}»`,
          })
          .toContain(step.contains);
      } else {
        await expect(page).toHaveURL(new RegExp(step.pattern!), {
          timeout: step.timeoutMs ?? timeouts.element,
        });
      }
      return;
    }
    case "expect_hidden": {
      // Тот же локатор, что в element_visible (фильтр по видимым совпадениям):
      // если совпадений нет — Playwright трактует это как «hidden», а если
      // ранее видимый элемент пропадает из фильтра на повторной попытке —
      // toBeHidden() дожидается именно этого перехода.
      const locator = step.selector
        ? page.locator(step.selector).filter({ visible: true })
        : page
            .getByText(step.text!, { exact: false })
            .filter({ visible: true });
      await expect(locator.first()).toBeHidden({
        timeout: step.timeoutMs ?? timeouts.element,
      });
      return;
    }
    case "expect_count": {
      const count = await page.locator(step.selector).count();
      const comparison = step.comparison ?? "eq";
      const label = `количество элементов «${step.selector}» (${count})`;
      if (comparison === "eq") {
        expect(count, `${label} должно быть равно ${step.count}`).toBe(
          step.count,
        );
      } else if (comparison === "gte") {
        expect(
          count,
          `${label} должно быть не меньше ${step.count}`,
        ).toBeGreaterThanOrEqual(step.count);
      } else {
        expect(
          count,
          `${label} должно быть не больше ${step.count}`,
        ).toBeLessThanOrEqual(step.count);
      }
      return;
    }
    case "expect_attribute": {
      const value = await page
        .locator(step.selector)
        .first()
        .getAttribute(step.attribute);
      if (step.equals !== undefined) {
        expect(
          value,
          `${step.name}: атрибут «${step.attribute}» должен равняться «${step.equals}» (сейчас «${value}»)`,
        ).toBe(step.equals);
      } else if (step.contains !== undefined) {
        expect(
          value ?? "",
          `${step.name}: атрибут «${step.attribute}» должен содержать «${step.contains}» (сейчас «${value}»)`,
        ).toContain(step.contains);
      } else {
        expect(
          value,
          `${step.name}: атрибут «${step.attribute}» должен присутствовать на элементе`,
        ).not.toBeNull();
      }
      return;
    }
    case "rename_chat": {
      const chat = new ChatPage(page);
      await chat.sidebar.renameActiveChat(step.title);
      await expect(
        page.getByText("Чат переименован", { exact: true }),
      ).toBeVisible({ timeout: timeouts.expect });
      await expect(chat.sidebar.chatRow(step.title)).toBeVisible({
        timeout: timeouts.expect,
      });
      return;
    }
    case "delete_chat": {
      const chat = new ChatPage(page);
      await chat.sidebar.deleteActiveChat();
      await expect(page.getByText("Удалено", { exact: true })).toBeVisible({
        timeout: timeouts.expect,
      });
      return;
    }
    case "regenerate": {
      const chat = new ChatPage(page);
      // Кнопка «Перегенерировать» рендерится только у СВОЕГО (user) сообщения
      // (MessageActions.isUser-ветка фронта) — берём последнюю такую кнопку
      // на всей странице (scope = body), а не последний контейнер ленты
      // (последний контейнер — обычно ответ ассистента, где этой кнопки нет).
      const regenerateButton = chat.messages.actionButton(
        "Перегенерировать",
        page.locator("body"),
      );
      await expect(regenerateButton).toBeVisible({ timeout: timeouts.element });
      const messageCountBefore = await chat.messages.containers().count();
      const regenerateAsk = chat.composer.waitForAskResponse(timeouts.chatReply);
      await regenerateButton.click();
      const response = await regenerateAsk;
      expect(
        response.ok(),
        `POST …/llm/user/chat/ask (regenerate) → ${response.status()}`,
      ).toBeTruthy();
      // Композер возвращается в состояние send после окончания стриминга.
      await expect(page.locator('[data-state="send"]')).toBeVisible({
        timeout: timeouts.chatReply,
      });
      // Регенерация заменяет ответ на месте — число сообщений не растёт.
      await expect(chat.messages.containers()).toHaveCount(messageCountBefore);
      return;
    }
    case "reply_message": {
      const chat = new ChatPage(page);
      const assistantMessage = chat.messages.last();
      await chat.messages.actionButton("Ещё", assistantMessage).click();
      await chat.messages.moreMenuItem("Ответить").click();
      // Цитата подставляется в композер асинхронно — дожидаемся её появления
      // перед отправкой, иначе можно отправить сообщение без цитаты (гонка).
      await expect(chat.composer.shell()).toBeVisible({
        timeout: timeouts.expect,
      });
      const replyAsk = chat.composer.waitForAskResponse(timeouts.chatReply);
      await chat.composer.send(step.message);
      const response = await replyAsk;
      expect(
        response.ok(),
        `POST …/llm/user/chat/ask (reply) → ${response.status()}`,
      ).toBeTruthy();
      return;
    }
    case "delete_message": {
      const chat = new ChatPage(page);
      const messageCountBefore = await chat.messages.containers().count();
      const assistantMessage = chat.messages.last();
      await chat.messages.actionButton("Ещё", assistantMessage).click();
      await chat.messages.moreMenuItem("Удалить").click();
      // DeleteModal: подтверждение необратимого удаления.
      await chat.messages.deleteConfirmButton().click();
      await expect(chat.messages.containers()).toHaveCount(
        messageCountBefore - 1,
        { timeout: timeouts.element },
      );
      return;
    }
    case "create_agent": {
      const agents = new AgentsPanel(page);
      await agents.open();
      await agents.openCreateDialog();
      await agents.fillBasics(step.name, step.prompt);
      if (step.model !== undefined) {
        await agents.selectProviderAndModel(
          DEFAULT_AGENT_PROVIDER,
          new RegExp(escapeRegExp(step.model), "i"),
        );
      }
      await agents.save();
      await expect(
        agents.saveSuccessToast(),
        "после «Сохранить» должен появиться тост об успехе",
      ).toBeVisible({ timeout: timeouts.element });
      // «Сохранить» не закрывает диалог сам (см. докстринг AgentsPanel) —
      // закрываем явно.
      await agents.closeDialog();
      await expect(agents.dialog()).toBeHidden({ timeout: timeouts.expect });
      await expect(agents.row(step.name)).toBeVisible({
        timeout: timeouts.element,
      });
      return;
    }
    case "delete_agent": {
      const agents = new AgentsPanel(page);
      await agents.open();
      await agents.search(step.name);
      await agents.deleteAgent(step.name);
      await expect(agents.row(step.name)).toHaveCount(0, {
        timeout: timeouts.element,
      });
      return;
    }
    case "upload_file": {
      const fileName = step.fileName ?? DEFAULT_UPLOAD_ASSET;
      const filePath = resolve(UPLOAD_ASSETS_DIR, fileName);
      // Белый список: fileName приходит из БД/LLM-черновика — не даём ему
      // выйти за пределы каталога встроенных ассетов (../../etc/passwd и т.п.).
      const rel = relative(UPLOAD_ASSETS_DIR, filePath);
      const withinAssetsDir =
        rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
      expect(
        withinAssetsDir,
        `fileName «${fileName}» должен указывать на встроенный ассет внутри каталога примеров, без выхода за его пределы`,
      ).toBeTruthy();
      expect(
        existsSync(filePath),
        `встроенный ассет «${fileName}» не найден в ${UPLOAD_ASSETS_DIR}`,
      ).toBeTruthy();
      const attachments = new AttachmentPicker(page);
      await attachments.attach(filePath);
      await attachments.waitUploaded(fileName);
      return;
    }
    case "login_email_code": {
      const email = step.email ?? auth.userEmail;
      const login = new LoginPage(page);
      await login.open();
      await login.identifierInput().fill(email);
      // Сабмит формы отправляет реальный код на почту и переводит на OTP-шаг.
      await login.submitButton().click();
      // 20с-бюджет входа переиспользует QA_TIMEOUT_DOWNLOAD (тот же дефолт 20000,
      // см. config.timeouts.download) — отдельного QA_TIMEOUT_LOGIN пока нет.
      await expect(login.otpStep()).toBeVisible({ timeout: timeouts.download });
      const code = await retrieveVerificationCode(email);
      expect(
        code,
        `не удалось получить код входа (codeRetrieval=${auth.codeStrategy}); на проде включи HITL или задай E2E_VERIFICATION_CODE`,
      ).toBeTruthy();
      const inputs = login.otpInputs();
      const count = await inputs.count();
      const digits = code!.replace(/\D/g, "");
      if (count <= 1) {
        await inputs.first().fill(digits);
      } else {
        // Пофрагментно: по одной цифре в каждое из 6 полей кода.
        for (let i = 0; i < Math.min(count, digits.length); i++) {
          await inputs.nth(i).fill(digits[i]!);
        }
      }
      // Успешный вход уводит с /auth/login на /chat (тот же 20с-бюджет входа).
      await expect(page).toHaveURL(/\/chat/, { timeout: timeouts.download });
      return;
    }
    case "logout": {
      // Сбрасываем сессию на бэке (cookie контекста уходит с запросом) и локально,
      // затем убеждаемся, что снова виден гостевой CTA «Войти».
      await page.request.post(`${urls.api}/users/logout`).catch(() => undefined);
      await page.context().clearCookies();
      await page.goto("/chat", { waitUntil: "domcontentloaded" });
      await expect(
        page.getByRole("button", { name: "Войти" }).first(),
      ).toBeVisible({ timeout: timeouts.element });
      return;
    }
    case "eval_js": {
      // page.evaluate() принимает выражение СТРОКОЙ и исполняет его в контексте
      // страницы — тот же принцип, что консоль браузера (F12): доступны window,
      // document и весь runtime приложения. Playwright сам оборачивает строку
      // так, что она может быть как единственным выражением («document.title»),
      // так и последовательностью операторов (возвращается значение последнего),
      // ровно как в консоли. НЕ используем new Function/eval вручную — строковый
      // evaluate уже штатный API Playwright для этого случая.
      // Контракт шага (см. @qa/catalog/steps) намеренно НЕ содержит своего
      // timeoutMs — бюджет фиксирован конфигурацией окружения (QA_TIMEOUT_EVAL).
      const budgetMs = timeouts.eval;
      const labelPrefix = step.label ? `«${step.label}»: ` : "";
      let result: unknown;
      try {
        result = await withTimeout(
          page.evaluate<unknown>(step.expression),
          budgetMs,
          `не уложился в таймаут ${budgetMs}мс`,
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        // Бросок/реджект внутри expression (синтаксис, исключение) или таймаут —
        // шаг падает с понятным сообщением, включающим текст ошибки JS.
        expect(
          false,
          `eval_js: ${labelPrefix}ошибка выполнения JS на странице — ${message}`,
        ).toBeTruthy();
        return;
      }
      // Захватываем результат в лог шага — усечённый JSON (см. describeEvalResult):
      // безопасность — не дампим объект целиком, страница может вернуть что угодно.
      console.log(
        `[eval_js] ${labelPrefix}результат: ${describeEvalResult(result)}`,
      );
      const assertion = assertEvalResult(step, result);
      expect(assertion.ok, assertion.message).toBeTruthy();
      return;
    }
  }
}
