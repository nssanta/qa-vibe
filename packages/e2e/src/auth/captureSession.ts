/** Capture a user-authorized browser session without knowing the site's auth API. */
import { chromium, type BrowserContext, type Page } from "@playwright/test";
import { chmod, mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { captureStatePath, urls } from "../config";
import { browserLaunchOptions } from "../browserLaunch";

export interface CaptureOptions {
  url: string;
  outPath: string;
  readySelector?: string;
  timeoutMs?: number;
  /** Only useful with an explicit authorized UI completion callback. */
  headless?: boolean;
}

export function validateCaptureOptions(options: CaptureOptions): void {
  let url: URL;
  try {
    url = new URL(options.url);
  } catch {
    throw new Error("Capture requires an absolute HTTP(S) target URL");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    throw new Error(
      "Capture target must use HTTP(S) without embedded credentials",
    );
  }
  if (!options.outPath.trim())
    throw new Error("Capture output path is required");
  if (
    options.timeoutMs !== undefined &&
    (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)
  ) {
    throw new Error("Capture timeout must be positive");
  }
}

/** Cookies, localStorage and IndexedDB are sensitive; write atomically with owner-only access. */
export async function saveBrowserSession(
  context: BrowserContext,
  outPath: string,
): Promise<void> {
  const destination = resolve(outPath);
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  const temporary = `${destination}.${randomUUID()}.tmp`;
  try {
    const state = await context.storageState({ indexedDB: true });
    await writeFile(temporary, JSON.stringify(state), {
      mode: 0o600,
      flag: "wx",
    });
    await rename(temporary, destination);
    await chmod(destination, 0o600);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

/**
 * Completion always requires the caller's explicit UI confirmation. A configured
 * success selector is only a readiness check, never consent to save. Capturing state is not proof that the site's session is valid.
 * No credentials are entered, no endpoints are guessed and no Vault is updated.
 */
export async function captureBrowserSession(
  options: CaptureOptions,
  confirm?: (page: Page) => Promise<void>,
): Promise<void> {
  validateCaptureOptions(options);
  if (!confirm)
    throw new Error("Capture needs an explicit completion confirmation");
  const browser = await chromium.launch({
    ...browserLaunchOptions(),
    headless: options.headless ?? false,
  });
  try {
    const context = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const page = await context.newPage();
    const timeoutMs = options.timeoutMs ?? 300_000;
    await page.goto(options.url, {
      waitUntil: "domcontentloaded",
      timeout: Math.min(timeoutMs, 30_000),
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        (async () => {
          if (options.readySelector)
            await page
              .locator(options.readySelector)
              .first()
              .waitFor({ state: "visible", timeout: timeoutMs });
          await confirm(page);
        })(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Session capture timed out")),
            timeoutMs,
          );
        }),
      ]);
      if (page.isClosed())
        throw new Error("Capture page closed before confirmation");
      await saveBrowserSession(context, options.outPath);
    } finally {
      if (timer) clearTimeout(timer);
    }
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  const readySelector =
    process.env.QA_CAPTURE_READY_SELECTOR?.trim() || undefined;
  if (!process.stdin.isTTY) {
    throw new Error(
      "Interactive capture needs a terminal for explicit SAVE confirmation",
    );
  }
  let prompt: ReturnType<typeof createInterface> | undefined;
  try {
    await captureBrowserSession(
      {
        url: process.env.QA_CAPTURE_URL?.trim() || urls.web,
        outPath: process.env.QA_CAPTURE_OUT?.trim() || captureStatePath,
        readySelector,
        timeoutMs: Number(process.env.QA_CAPTURE_TIMEOUT_MS || "300000"),
      },
      async () => {
        prompt = createInterface({
          input: process.stdin,
          output: process.stdout,
        });
        const answer = await prompt.question(
          "Sign in through the browser, then type SAVE and press Enter to capture this session (anything else cancels): ",
        );
        if (answer.trim() !== "SAVE")
          throw new Error("Session capture cancelled");
      },
    );
    console.log(
      "[auth:capture] Browser state saved. Select this snapshot explicitly for an authenticated run; treat it as a credential.",
    );
  } finally {
    prompt?.close();
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
