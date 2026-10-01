import { chromiumLaunchOptions } from "../runner/browserLaunch.js";
/// <reference lib="dom" />

import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type {
  Browser,
  BrowserContext,
  BrowserContextOptions,
  Locator,
  Page,
} from "playwright";
import type { ExecutionTargetSnapshot } from "../store/types.js";
import type { LiveInputCmd } from "../live/hub.js";

export type AgentBrowserActionName =
  | "navigate"
  | "snapshot"
  | "screenshot"
  | "click"
  | "fill"
  | "select"
  | "check"
  | "press"
  | "upload"
  | "wait"
  /** Evidence label for an explicit QA command after the agent is paused/manual. */
  | "manual_input";

export interface AgentBrowserElement {
  ref: string;
  tag: string;
  role?: string;
  name?: string;
  type?: string;
  placeholder?: string;
  testId?: string;
}

export interface AgentBrowserEvidence {
  id: string;
  ts: string;
  action: AgentBrowserActionName;
  url: string;
  title: string;
  text: string;
  elements: AgentBrowserElement[];
  consoleErrors: string[];
  networkFailures: string[];
  screenshotId?: string;
  screenshotSha256?: string;
  error?: string;
}

export type AgentApprovalAction = AgentBrowserActionName | "generate_fixture";

export interface AgentApprovalRequest {
  requestId: string;
  action: AgentApprovalAction;
  risk: "live_target" | "destructive" | "financial" | "sensitive" | "upload";
  summary: string;
  args: Record<string, unknown>;
}

export type AgentBrowserActionResult =
  | { status: "ok"; evidence: AgentBrowserEvidence }
  | { status: "approval_required"; request: AgentApprovalRequest };

export interface AgentBrowserSession {
  execute(
    action: AgentBrowserActionName,
    args: Record<string, unknown>,
    opts?: { approvalId?: string },
  ): Promise<AgentBrowserActionResult>;
  evidence(): AgentBrowserEvidence[];
  /** Adds a newly generated, server-resolved asset to this same session only. */
  addAsset?(asset: AgentBrowserAsset): void;
  /** Human-only command bridge; never exposed as a model tool. */
  manualInput?(cmd: LiveInputCmd): Promise<AgentBrowserEvidence>;
  close(): Promise<void>;
}

export interface AgentBrowserSessionOpenInput {
  sessionId: string;
  target: ExecutionTargetSnapshot;
  /** Server-resolved project assets. Their filesystem paths never leave control-plane. */
  assets?: AgentBrowserAsset[];
  /** A human confirmed this exact run plan for a live target before the session opened. */
  livePlanApproved?: boolean;
  /** Decrypted Playwright storageState JSON. It is never persisted by this module. */
  storageStateJson?: string;
  initialUrl?: string;
}

export interface AgentBrowserAsset {
  id: string;
  fileName: string;
  mimeType: string;
  bytes: number;
  /** Absolute path inside QA_TEST_ASSETS_DIR; never persisted or returned to UI/model. */
  path: string;
}

export interface AgentBrowserSessionRegistryLike {
  open(input: AgentBrowserSessionOpenInput): Promise<AgentBrowserSession>;
  get(sessionId: string): AgentBrowserSession | undefined;
  close(sessionId: string): Promise<void>;
  getScreenshot(
    sessionId: string,
    screenshotId: string,
  ): { body: Buffer; contentType: string } | undefined;
}

interface SnapshotResult {
  title: string;
  text: string;
  elements: Array<
    AgentBrowserElement & {
      selector: string;
    }
  >;
}

interface ScreenshotRecord {
  body: Buffer;
  contentType: string;
}

const ACTION_TIMEOUT_MS = 15_000;
const MAX_WAIT_MS = 30_000;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const MAX_EVIDENCE = 100;
const RETAIN_EVIDENCE_MS = 30 * 60_000;

const STATE_CHANGING_ACTIONS = new Set<AgentBrowserActionName>([
  "click",
  "fill",
  "select",
  "check",
  "press",
  "upload",
]);

const DESTRUCTIVE_RE =
  /\b(delete|remove|destroy|erase|drop|terminate|revoke|reset|archive|logout|sign\s*out)\b|удал|стер|сброс|отозв|архив|выйти/iu;
const FINANCIAL_RE =
  /\b(pay|purchase|buy|checkout|subscribe|order|confirm\s+payment|transfer|withdraw)\b|оплат|купить|заказ|подпис|перевод|вывод/iu;
const SENSITIVE_RE =
  /\b(password|passcode|otp|2fa|verification\s*code|card|cvv|secret|token|publish|send|submit)\b|парол|код\s*подтверж|карта|секрет|токен|опубликов|отправ|подтверд/iu;

function redactActionArgs(
  action: AgentBrowserActionName,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const safe = { ...args };
  if (action === "fill" && "value" in safe) safe.value = "[redacted]";
  if (action === "upload") {
    delete safe.files;
    if (typeof safe.assetId !== "string") safe.assetId = "[missing]";
  }
  return safe;
}

function parseStorageState(
  json?: string,
): BrowserContextOptions["storageState"] | undefined {
  if (!json || json.trim() === "") return undefined;
  const parsed = JSON.parse(json) as unknown;
  if (parsed === null || typeof parsed !== "object") {
    throw new Error("agent browser: vault storageState is not an object");
  }
  return parsed as BrowserContextOptions["storageState"];
}

function normalizedOrigins(target: ExecutionTargetSnapshot): Set<string> {
  const origins = new Set<string>();
  origins.add(new URL(target.webUrl).origin);
  for (const raw of target.allowedOrigins ?? []) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        origins.add(parsed.origin);
      }
    } catch {
      // Invalid configured origins are ignored; the target web origin remains.
    }
  }
  return origins;
}

function requestedUrl(raw: unknown, baseUrl: string): string {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value === "") throw new Error("navigate: url/path is required");
  const url = new URL(value, baseUrl);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("agent browser: only HTTP(S) navigation is allowed");
  }
  return url.toString();
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== ""
    ? value.trim()
    : undefined;
}

function asIndex(value: unknown): number {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 1000
    ? value
    : 0;
}

class PlaywrightAgentBrowserSession implements AgentBrowserSession {
  private page: Page;
  private readonly refs = new Map<string, string>();
  private readonly evidenceItems: AgentBrowserEvidence[] = [];
  private readonly screenshots = new Map<string, ScreenshotRecord>();
  private readonly consoleErrors: string[] = [];
  private readonly networkFailures: string[] = [];
  private pendingApproval:
    | {
        request: AgentApprovalRequest;
        fingerprint: string;
      }
    | undefined;
  private closed = false;

  constructor(
    private readonly browser: Browser,
    private readonly context: BrowserContext,
    private readonly target: ExecutionTargetSnapshot,
    private readonly allowedOrigins: Set<string>,
    private readonly assets: Map<string, AgentBrowserAsset>,
    private readonly livePlanApproved: boolean,
    initialPage: Page,
    private readonly initialUrl?: string,
  ) {
    this.page = initialPage;
    this.attachPage(initialPage);
    this.context.on("page", (page) => this.attachPage(page));
  }

  screenshot(id: string): ScreenshotRecord | undefined {
    return this.screenshots.get(id);
  }

  addAsset(asset: AgentBrowserAsset): void {
    this.assets.set(asset.id, asset);
  }

  evidence(): AgentBrowserEvidence[] {
    return this.evidenceItems.map((item) => ({
      ...item,
      elements: item.elements.map((element) => ({ ...element })),
      consoleErrors: [...item.consoleErrors],
      networkFailures: [...item.networkFailures],
    }));
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.context.close().catch(() => {});
    await this.browser.close().catch(() => {});
  }

  async manualInput(cmd: LiveInputCmd): Promise<AgentBrowserEvidence> {
    if (this.closed) throw new Error("agent browser session is closed");
    const viewport = this.page.viewportSize() ?? { width: 1280, height: 800 };
    if (cmd.type === "mouse") {
      const x = Math.round(cmd.x * viewport.width);
      const y = Math.round(cmd.y * viewport.height);
      if (cmd.action === "move") await this.page.mouse.move(x, y);
      else if (cmd.action === "down")
        await this.page.mouse.down({ button: cmd.button ?? "left" });
      else if (cmd.action === "up")
        await this.page.mouse.up({ button: cmd.button ?? "left" });
      else await this.page.mouse.click(x, y, { button: cmd.button ?? "left" });
    } else if (cmd.type === "key") {
      if (cmd.text) await this.page.keyboard.insertText(cmd.text);
      if (cmd.key) await this.page.keyboard.press(cmd.key);
    } else {
      await this.page.mouse.move(
        Math.round(cmd.x * viewport.width),
        Math.round(cmd.y * viewport.height),
      );
      await this.page.mouse.wheel(cmd.deltaX ?? 0, cmd.deltaY);
    }
    return this.captureEvidence("manual_input", false);
  }

  async execute(
    action: AgentBrowserActionName,
    args: Record<string, unknown>,
    opts: { approvalId?: string } = {},
  ): Promise<AgentBrowserActionResult> {
    if (this.closed) throw new Error("agent browser session is closed");
    await this.ensurePage(action, args);
    const risk = await this.assessRisk(action, args);
    if (risk) {
      const fingerprint = JSON.stringify({
        action,
        args: redactActionArgs(action, args),
      });
      if (
        opts.approvalId === undefined ||
        this.pendingApproval?.request.requestId !== opts.approvalId ||
        this.pendingApproval.fingerprint !== fingerprint
      ) {
        if (
          !this.pendingApproval ||
          this.pendingApproval.fingerprint !== fingerprint
        ) {
          this.pendingApproval = {
            fingerprint,
            request: {
              requestId: randomUUID(),
              action,
              risk: risk.risk,
              summary: risk.summary,
              args: redactActionArgs(action, args),
            },
          };
        }
        return {
          status: "approval_required",
          request: this.pendingApproval.request,
        };
      }
      this.pendingApproval = undefined;
    }

    try {
      await this.perform(action, args);
      await this.adoptNewestPage();
      this.assertCurrentOrigin();
      return {
        status: "ok",
        evidence: await this.captureEvidence(
          action,
          action === "screenshot" && args.fullPage === true,
        ),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const evidence = await this.captureEvidence(action, false, message).catch(
        () => ({
          id: randomUUID(),
          ts: new Date().toISOString(),
          action,
          url: this.page.url(),
          title: "",
          text: "",
          elements: [],
          consoleErrors: this.takeConsoleErrors(),
          networkFailures: this.takeNetworkFailures(),
          error: message,
        }),
      );
      const wrapped = new Error(`${action}: ${message}`) as Error & {
        evidence?: AgentBrowserEvidence;
      };
      wrapped.evidence = evidence;
      throw wrapped;
    }
  }

  private attachPage(page: Page): void {
    page.on("console", (message) => {
      if (message.type() === "error") {
        this.consoleErrors.push(message.text().slice(0, 700));
      }
    });
    page.on("requestfailed", (request) => {
      this.networkFailures.push(
        `${request.method()} ${request.url()} ${request.failure()?.errorText ?? "failed"}`.slice(
          0,
          900,
        ),
      );
    });
  }

  private async ensurePage(
    action: AgentBrowserActionName,
    args: Record<string, unknown>,
  ): Promise<void> {
    if (action === "navigate") return;
    if (this.page.url() !== "about:blank") return;
    const initial =
      asNonEmptyString(args.url) ??
      asNonEmptyString(args.path) ??
      this.initialUrl ??
      this.target.webUrl;
    await this.navigate(initial);
  }

  private assertAllowedUrl(url: string): void {
    const parsed = new URL(url);
    if (!this.allowedOrigins.has(parsed.origin)) {
      throw new Error(
        `agent browser: origin ${parsed.origin} is outside selected target ${this.target.id}`,
      );
    }
  }

  private assertCurrentOrigin(): void {
    const url = this.page.url();
    if (url === "about:blank") return;
    this.assertAllowedUrl(url);
  }

  private async navigate(raw: unknown): Promise<void> {
    const url = requestedUrl(raw, this.target.webUrl);
    this.assertAllowedUrl(url);
    await this.page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    });
    await this.page.waitForTimeout(250);
    this.assertCurrentOrigin();
  }

  private locator(args: Record<string, unknown>): Locator {
    const ref = asNonEmptyString(args.ref);
    let locator: Locator;
    if (ref) {
      const selector = this.refs.get(ref);
      if (!selector) {
        throw new Error(
          `unknown element ref ${ref}; call snapshot again and use a current ref`,
        );
      }
      locator = this.page.locator(selector);
    } else if (asNonEmptyString(args.selector)) {
      locator = this.page.locator(asNonEmptyString(args.selector)!);
    } else if (asNonEmptyString(args.testId)) {
      locator = this.page.getByTestId(asNonEmptyString(args.testId)!);
    } else if (asNonEmptyString(args.role)) {
      const name = asNonEmptyString(args.name) ?? asNonEmptyString(args.text);
      locator = this.page.getByRole(
        asNonEmptyString(args.role)! as Parameters<Page["getByRole"]>[0],
        name ? { name, exact: args.exact === true } : undefined,
      );
    } else if (asNonEmptyString(args.label)) {
      locator = this.page.getByLabel(asNonEmptyString(args.label)!, {
        exact: args.exact === true,
      });
    } else if (asNonEmptyString(args.placeholder)) {
      locator = this.page.getByPlaceholder(
        asNonEmptyString(args.placeholder)!,
        { exact: args.exact === true },
      );
    } else {
      const text = asNonEmptyString(args.text) ?? asNonEmptyString(args.name);
      if (!text) {
        throw new Error(
          "element target required: ref | selector | testId | role/name | label | placeholder | text",
        );
      }
      locator = this.page.getByText(text, { exact: args.exact === true });
    }
    return locator.nth(asIndex(args.index));
  }

  private async locatorDescription(
    args: Record<string, unknown>,
  ): Promise<string> {
    try {
      const locator = this.locator(args);
      return await locator
        .evaluate((element) => {
          const input = element as HTMLInputElement;
          const form = (element as HTMLElement).closest("form");
          return [
            element.textContent,
            element.getAttribute("aria-label"),
            element.getAttribute("title"),
            element.getAttribute("name"),
            element.getAttribute("id"),
            element.getAttribute("data-testid"),
            element.getAttribute("type"),
            input.placeholder,
            form?.getAttribute("action"),
          ]
            .filter(Boolean)
            .join(" ");
        })
        .catch(() => "");
    } catch {
      return "";
    }
  }

  private async assessRisk(
    action: AgentBrowserActionName,
    args: Record<string, unknown>,
  ): Promise<
    | {
        risk: AgentApprovalRequest["risk"];
        summary: string;
      }
    | undefined
  > {
    if (!STATE_CHANGING_ACTIONS.has(action)) return undefined;
    const descriptor = [
      JSON.stringify(redactActionArgs(action, args)),
      await this.locatorDescription(args),
    ].join(" ");
    if (FINANCIAL_RE.test(descriptor)) {
      return {
        risk: "financial",
        summary: `Действие ${action} похоже на оплату или финансовую операцию`,
      };
    }
    if (DESTRUCTIVE_RE.test(descriptor)) {
      return {
        risk: "destructive",
        summary: `Действие ${action} похоже на удаление или необратимое изменение`,
      };
    }
    if (
      SENSITIVE_RE.test(descriptor) ||
      (action === "press" &&
        asNonEmptyString(args.key)?.toLowerCase() === "enter")
    ) {
      return {
        risk: "sensitive",
        summary: `Действие ${action} может отправить форму или чувствительные данные`,
      };
    }
    if (this.target.riskClass === "live" && !this.livePlanApproved) {
      return {
        risk: "live_target",
        summary: `${action} изменяет состояние live-цели «${this.target.name}»`,
      };
    }
    return undefined;
  }

  private async perform(
    action: AgentBrowserActionName,
    args: Record<string, unknown>,
  ): Promise<void> {
    switch (action) {
      case "navigate":
        await this.navigate(args.url ?? args.path);
        return;
      case "snapshot":
      case "screenshot":
        return;
      case "click":
        await this.locator(args).click({ timeout: ACTION_TIMEOUT_MS });
        return;
      case "fill": {
        const value = typeof args.value === "string" ? args.value : undefined;
        if (value === undefined)
          throw new Error("fill: value must be a string");
        await this.locator(args).fill(value, { timeout: ACTION_TIMEOUT_MS });
        return;
      }
      case "select": {
        const value = args.value;
        if (
          typeof value !== "string" &&
          !(
            Array.isArray(value) &&
            value.every((item) => typeof item === "string")
          )
        ) {
          throw new Error("select: value must be a string or string[]");
        }
        await this.locator(args).selectOption(value, {
          timeout: ACTION_TIMEOUT_MS,
        });
        return;
      }
      case "check":
        if (args.checked === false) {
          await this.locator(args).uncheck({ timeout: ACTION_TIMEOUT_MS });
        } else {
          await this.locator(args).check({ timeout: ACTION_TIMEOUT_MS });
        }
        return;
      case "press": {
        const key = asNonEmptyString(args.key);
        if (!key) throw new Error("press: key is required");
        const hasTarget = [
          "ref",
          "selector",
          "testId",
          "role",
          "label",
          "placeholder",
          "text",
          "name",
        ].some((field) => asNonEmptyString(args[field]) !== undefined);
        if (hasTarget) {
          await this.locator(args).press(key, { timeout: ACTION_TIMEOUT_MS });
        } else {
          await this.page.keyboard.press(key);
        }
        return;
      }
      case "upload": {
        const assetId = asNonEmptyString(args.assetId);
        if (!assetId) {
          throw new Error("upload: нужен assetId выбранного тестового файла");
        }
        const asset = this.assets.get(assetId);
        if (!asset) {
          throw new Error("upload: assetId не был выбран для этой сессии");
        }
        if (asset.bytes > MAX_UPLOAD_BYTES) {
          throw new Error(
            `upload: ${asset.fileName} превышает лимит ${MAX_UPLOAD_BYTES} байт`,
          );
        }
        const buffer = await readFile(asset.path);
        await this.locator(args).setInputFiles(
          {
            name: asset.fileName,
            mimeType: asset.mimeType,
            buffer,
          },
          {
            timeout: ACTION_TIMEOUT_MS,
          },
        );
        return;
      }
      case "wait": {
        const ms =
          typeof args.ms === "number" && Number.isFinite(args.ms)
            ? Math.max(0, Math.min(args.ms, MAX_WAIT_MS))
            : undefined;
        const hasTarget = [
          "ref",
          "selector",
          "testId",
          "role",
          "label",
          "placeholder",
          "text",
          "name",
        ].some((field) => asNonEmptyString(args[field]) !== undefined);
        if (hasTarget) {
          await this.locator(args).waitFor({
            state: args.state === "hidden" ? "hidden" : "visible",
            timeout: ms ?? ACTION_TIMEOUT_MS,
          });
        } else {
          await this.page.waitForTimeout(ms ?? 500);
        }
        return;
      }
    }
  }

  private async adoptNewestPage(): Promise<void> {
    const pages = this.context.pages();
    const candidate = pages.at(-1);
    if (!candidate || candidate === this.page) return;
    await candidate
      .waitForLoadState("domcontentloaded", { timeout: 5000 })
      .catch(() => {});
    const url = candidate.url();
    try {
      if (url !== "about:blank") this.assertAllowedUrl(url);
      this.page = candidate;
    } catch (error) {
      await candidate.close().catch(() => {});
      throw error;
    }
  }

  private async snapshot(): Promise<SnapshotResult> {
    const raw = (await this.page.evaluate(`(() => {
      const clean = (value, max) =>
        (value || "").replace(/\\s+/g, " ").trim().slice(0, max);
      const visible = (element) => {
        const style = window.getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return style.visibility !== "hidden" &&
          style.display !== "none" &&
          rect.width > 0 &&
          rect.height > 0;
      };
      const cssPath = (element) => {
        if (element.id) return "#" + CSS.escape(element.id);
        const testId = element.getAttribute("data-testid");
        if (testId) return "[data-testid='" + CSS.escape(testId) + "']";
        const parts = [];
        let current = element;
        while (current && current.nodeType === 1 && current !== document.body) {
          let part = current.tagName.toLowerCase();
          const parent = current.parentElement;
          if (parent) {
            const peers = Array.from(parent.children).filter(
              (item) => item.tagName === current.tagName
            );
            if (peers.length > 1) part += ":nth-of-type(" + (peers.indexOf(current) + 1) + ")";
          }
          parts.unshift(part);
          current = parent;
        }
        return "body > " + parts.join(" > ");
      };
      const elements = Array.from(document.querySelectorAll(
        "button,a,input,textarea,select,[role='button'],[role='link'],[role='textbox'],[role='checkbox'],[role='radio'],[role='tab'],[contenteditable='true']"
      )).filter(visible).slice(0, 140).map((element, index) => ({
        ref: "e" + (index + 1),
        selector: cssPath(element),
        tag: element.tagName.toLowerCase(),
        role: clean(element.getAttribute("role"), 40) || undefined,
        name: clean(
          element.getAttribute("aria-label") ||
          element.getAttribute("title") ||
          element.textContent,
          180
        ) || undefined,
        type: element.tagName === "INPUT" ? element.type : undefined,
        placeholder: clean(element.getAttribute("placeholder"), 120) || undefined,
        testId: clean(element.getAttribute("data-testid"), 120) || undefined
      }));
      return {
        title: clean(document.title, 300),
        text: clean(document.body && document.body.innerText, 7000),
        elements
      };
    })()`)) as SnapshotResult;
    this.refs.clear();
    for (const element of raw.elements) {
      this.refs.set(element.ref, element.selector);
    }
    return raw;
  }

  private async captureEvidence(
    action: AgentBrowserActionName,
    fullPage: boolean,
    error?: string,
  ): Promise<AgentBrowserEvidence> {
    const snapshot = await this.snapshot();
    const screenshotId = randomUUID();
    let screenshot: Buffer;
    try {
      screenshot = Buffer.from(
        await this.page.screenshot({
          type: "jpeg",
          quality: 55,
          fullPage,
          animations: "disabled",
        }),
      );
    } catch {
      // CDP occasionally rejects one capture while the compositor settles
      // immediately after navigation. One bounded retry keeps evidence strict
      // without turning a transient screenshot race into an action failure.
      await this.page.waitForTimeout(100);
      screenshot = Buffer.from(
        await this.page.screenshot({
          type: "jpeg",
          quality: 55,
          fullPage,
          animations: "disabled",
        }),
      );
    }
    const body = screenshot;
    this.screenshots.set(screenshotId, {
      body,
      contentType: "image/jpeg",
    });
    const evidence: AgentBrowserEvidence = {
      id: randomUUID(),
      ts: new Date().toISOString(),
      action,
      url: this.page.url(),
      title: snapshot.title,
      text: snapshot.text,
      elements: snapshot.elements.map(
        ({ selector: _selector, ...element }) => element,
      ),
      consoleErrors: this.takeConsoleErrors(),
      networkFailures: this.takeNetworkFailures(),
      screenshotId,
      screenshotSha256: createHash("sha256").update(body).digest("hex"),
      ...(error ? { error } : {}),
    };
    this.evidenceItems.push(evidence);
    if (this.evidenceItems.length > MAX_EVIDENCE) {
      const removed = this.evidenceItems.splice(
        0,
        this.evidenceItems.length - MAX_EVIDENCE,
      );
      for (const item of removed) {
        if (item.screenshotId) this.screenshots.delete(item.screenshotId);
      }
    }
    return evidence;
  }

  private takeConsoleErrors(): string[] {
    return this.consoleErrors.splice(0).slice(-20);
  }

  private takeNetworkFailures(): string[] {
    return this.networkFailures.splice(0).slice(-20);
  }
}

export class AgentBrowserSessionRegistry implements AgentBrowserSessionRegistryLike {
  private readonly sessions = new Map<string, PlaywrightAgentBrowserSession>();
  private readonly purgeTimers = new Map<string, NodeJS.Timeout>();

  async open(
    input: AgentBrowserSessionOpenInput,
  ): Promise<AgentBrowserSession> {
    const existing = this.sessions.get(input.sessionId);
    if (existing) return existing;
    const { chromium } = await import("playwright");
    const browser = await chromium.launch(chromiumLaunchOptions());
    try {
      const storageState = parseStorageState(input.storageStateJson);
      const context = await browser.newContext({
        ...(storageState ? { storageState } : {}),
        viewport: { width: 1280, height: 800 },
      });
      const page = await context.newPage();
      const session = new PlaywrightAgentBrowserSession(
        browser,
        context,
        input.target,
        normalizedOrigins(input.target),
        new Map((input.assets ?? []).map((asset) => [asset.id, asset])),
        input.livePlanApproved === true,
        page,
        input.initialUrl,
      );
      this.sessions.set(input.sessionId, session);
      return session;
    } catch (error) {
      await browser.close().catch(() => {});
      throw error;
    }
  }

  get(sessionId: string): AgentBrowserSession | undefined {
    return this.sessions.get(sessionId);
  }

  getScreenshot(
    sessionId: string,
    screenshotId: string,
  ): { body: Buffer; contentType: string } | undefined {
    return this.sessions.get(sessionId)?.screenshot(screenshotId);
  }

  async close(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    await session.close();
    const previous = this.purgeTimers.get(sessionId);
    if (previous) clearTimeout(previous);
    const timer = setTimeout(() => {
      this.sessions.delete(sessionId);
      this.purgeTimers.delete(sessionId);
    }, RETAIN_EVIDENCE_MS);
    timer.unref?.();
    this.purgeTimers.set(sessionId, timer);
  }
}
