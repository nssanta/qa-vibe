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

import { existsSync, readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Download, type Page } from "@playwright/test";
import { PNG } from "pngjs";
import type { Step } from "@qa/catalog";
import { LoginPage } from "../pages/LoginPage";
import { AttachmentPicker } from "../pages/components/AttachmentPicker";
import { retrieveVerificationCode } from "../auth/codeRetriever";
import { auth, profile, timeouts, urls } from "../config";
import { assertStepAllowed } from "../env/safety";
import { postVisualCheck, resolveVisualCheckEnv } from "./visualCheck";
import { assertEvalResult, describeEvalResult, withTimeout } from "./evalJs";
// Исполнители шагов чата/агентов maracuya (chat_ask, chat_expect_reply,
// select_model, rename_chat, delete_chat, regenerate, reply_message,
// delete_message, create_agent, delete_agent) — доменные, не ядро, см.
// заголовок `../domains/maracuya/chatSteps.ts`. Ядро (этот файл) исполняет
// core-шаги само, а для этих типов — делегирует туда.
import { executeMaracuyaChatStep } from "../domains/maracuya/chatSteps";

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

interface TestAssetManifestEntry {
  id: string;
  fileName: string;
  mimeType: string;
  relativePath: string;
}

/** Resolve only assets explicitly authorized for this run by control-plane. */
function resolveTestAsset(assetId: string): {
  fileName: string;
  mimeType: string;
  path: string;
} {
  const manifestPath = (process.env.QA_TEST_ASSETS_MANIFEST ?? "").trim();
  const root = (process.env.QA_TEST_ASSETS_ROOT ?? "").trim();
  expect(
    manifestPath,
    "QA_TEST_ASSETS_MANIFEST не задан для upload_asset",
  ).not.toBe("");
  expect(root, "QA_TEST_ASSETS_ROOT не задан для upload_asset").not.toBe("");
  let entries: TestAssetManifestEntry[];
  try {
    entries = JSON.parse(
      readFileSync(manifestPath, "utf8"),
    ) as TestAssetManifestEntry[];
  } catch (error) {
    throw new Error(
      `не удалось прочитать manifest тестовых данных: ${String(error)}`,
    );
  }
  const entry = entries.find((candidate) => candidate.id === assetId);
  expect(
    entry,
    `asset «${assetId}» не разрешён для этого прогона`,
  ).toBeTruthy();
  const base = resolve(root);
  const path = resolve(base, entry!.relativePath);
  const rel = relative(base, path);
  expect(
    rel !== "" && !rel.startsWith("..") && !isAbsolute(rel),
    `asset «${assetId}» указывает за пределы библиотеки тестовых данных`,
  ).toBeTruthy();
  expect(
    existsSync(path),
    `файл asset «${entry!.fileName}» не найден`,
  ).toBeTruthy();
  return { fileName: entry!.fileName, mimeType: entry!.mimeType, path };
}

function colorRatio(
  png: PNG,
  color: "red" | "green" | "blue" | "yellow",
): number {
  let matched = 0;
  let opaque = 0;
  for (let i = 0; i < png.data.length; i += 4) {
    const r = png.data[i]!;
    const g = png.data[i + 1]!;
    const b = png.data[i + 2]!;
    const a = png.data[i + 3]!;
    if (a < 32) continue;
    opaque += 1;
    const hit =
      color === "red"
        ? r >= 110 && r > g * 1.35 && r > b * 1.35
        : color === "green"
          ? g >= 90 && g > r * 1.2 && g > b * 1.2
          : color === "blue"
            ? b >= 110 && b > r * 1.35 && b > g * 1.15
            : r >= 110 && g >= 110 && b < Math.min(r, g) * 0.65;
    if (hit) matched += 1;
  }
  return opaque === 0 ? 0 : matched / opaque;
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
  assertStepAllowed(step.type, profile);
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
    case "chat_ask":
    case "chat_expect_reply":
    case "select_model": {
      // maracuya-доменные шаги чата — см. `../domains/maracuya/chatSteps.ts`.
      return executeMaracuyaChatStep(page, step, ctx);
    }
    case "wait": {
      await page.waitForTimeout(step.seconds * 1000);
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
    case "upload_asset": {
      const asset = resolveTestAsset(step.assetId);
      const input = page.locator(step.selector).first();
      await expect(
        input,
        `${step.name}: input для файла должен быть доступен`,
      ).toBeAttached({
        timeout: step.timeoutMs ?? timeouts.element,
      });
      await input.setInputFiles({
        name: asset.fileName,
        mimeType: asset.mimeType,
        buffer: readFileSync(asset.path),
      });
      if (step.readySelector) {
        await expect(page.locator(step.readySelector).first()).toBeVisible({
          timeout: step.timeoutMs ?? timeouts.element,
        });
      }
      return;
    }
    case "expect_image_output": {
      const image = page.locator(step.selector).last();
      await expect(
        image,
        `${step.name}: результат-изображение не появился`,
      ).toBeVisible({
        timeout: step.timeoutMs ?? timeouts.chatReply,
      });
      if (step.expectedColor) {
        const shot = await image.screenshot({ type: "png" });
        const ratio = colorRatio(PNG.sync.read(shot), step.expectedColor);
        const min = step.minColorRatio ?? 0.25;
        expect(
          ratio,
          `${step.name}: доля цвета ${step.expectedColor} = ${ratio.toFixed(3)}, ожидалось ≥ ${min}`,
        ).toBeGreaterThanOrEqual(min);
      }
      return;
    }
    case "rename_chat":
    case "delete_chat":
    case "regenerate":
    case "reply_message":
    case "delete_message":
    case "create_agent":
    case "delete_agent": {
      // maracuya-доменные шаги чата/агентов — см. `../domains/maracuya/chatSteps.ts`.
      return executeMaracuyaChatStep(page, step, ctx);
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
      await page.request
        .post(`${urls.api}/users/logout`)
        .catch(() => undefined);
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
