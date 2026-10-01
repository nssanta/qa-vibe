import { chromiumLaunchOptions } from "../runner/browserLaunch.js";
import { randomUUID } from "node:crypto";
import type { Browser, BrowserContext, Page } from "playwright";
import type { LiveInputCmd } from "../live/hub.js";

/**
 * Ephemeral browser used only while a QA engineer is manually signing in.
 *
 * This is deliberately independent from both the OS browser and agent
 * sessions: Chromium is started with a fresh in-memory context (no
 * userDataDir / no imported storageState). A frame is held only in RAM and is
 * never written to Mongo or to the run artifact directory.
 */

export type BrowserSessionCaptureStatus =
  "waiting_for_login" | "saving" | "saved" | "cancelled" | "expired" | "error";

export interface BrowserSessionCaptureSnapshot {
  id: string;
  status: BrowserSessionCaptureStatus;
  /** The selected target, not an arbitrary URL supplied by the client. */
  target: { id: string; name: string; env: string; webUrl: string };
  /** Deliberately query/hash-free: OAuth callback values never reach UI/logs. */
  location?: { origin: string; path: string };
  createdAt: string;
  expiresAt: string;
  sessionId?: string;
  error?: string;
}

export interface BrowserSessionCaptureStartInput {
  /** Immutable server-selected owner; never inferred again at save time. */
  projectId: string;
  target: { id: string; name: string; env: string; webUrl: string };
  /** Server-only identity captured at start; never appears in the public snapshot. */
  account: { env: string; role: "user" | "admin"; email: string };
}

/** Minimal boundary for a synthetic adapter in unit tests. */
export interface BrowserSessionCaptureRuntime {
  input(cmd: LiveInputCmd): Promise<void>;
  frame(): Promise<{ body: Buffer; contentType: string }>;
  storageState(): Promise<unknown>;
  location(): { origin: string; path: string } | undefined;
  close(): Promise<void>;
}

export interface BrowserSessionCaptureAdapter {
  open(url: string): Promise<BrowserSessionCaptureRuntime>;
}

export interface BrowserSessionCaptureRegistryLike {
  start(
    input: BrowserSessionCaptureStartInput,
  ): Promise<BrowserSessionCaptureSnapshot>;
  get(id: string): BrowserSessionCaptureSnapshot | undefined;
  input(id: string, cmd: LiveInputCmd): Promise<BrowserSessionCaptureSnapshot>;
  frame(id: string): Promise<{ body: Buffer; contentType: string } | undefined>;
  /** Server-only capture identity; never send this result to the browser. */
  identity(
    id: string,
  ):
    | { projectId: string; env: string; role: "user" | "admin"; email: string }
    | undefined;
  /** Synchronous claim before any asynchronous read/write. */
  beginSave(id: string): boolean;
  releaseSave(id: string): void;
  /** Returns the opaque storage state only to the route that immediately seals it in Vault. */
  takeStorageState(id: string): Promise<unknown>;
  markSaved(
    id: string,
    sessionId: string,
  ): Promise<BrowserSessionCaptureSnapshot | undefined>;
  cancel(id: string): Promise<boolean>;
}

const DEFAULT_TTL_MS = 15 * 60_000;

function safeLocation(
  raw: string,
): { origin: string; path: string } | undefined {
  try {
    const url = new URL(raw);
    return { origin: url.origin, path: url.pathname };
  } catch {
    return undefined;
  }
}

export class PlaywrightCaptureRuntime implements BrowserSessionCaptureRuntime {
  private page: Page;

  constructor(
    private readonly browser: Browser,
    private readonly context: BrowserContext,
    page: Page,
  ) {
    this.page = page;
  }

  async input(cmd: LiveInputCmd): Promise<void> {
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
    const newest = this.context.pages().at(-1);
    if (newest) this.page = newest;
    await this.page.waitForTimeout(120);
  }

  async frame(): Promise<{ body: Buffer; contentType: string }> {
    const body = Buffer.from(
      await this.page.screenshot({
        type: "jpeg",
        quality: 55,
        animations: "disabled",
      }),
    );
    return { body, contentType: "image/jpeg" };
  }

  async storageState(): Promise<unknown> {
    return this.context.storageState({ indexedDB: true });
  }

  location(): { origin: string; path: string } | undefined {
    return safeLocation(this.page.url());
  }

  async close(): Promise<void> {
    await this.context.close().catch(() => {});
    await this.browser.close().catch(() => {});
  }
}

/** Starts an isolated ephemeral Chromium context; it never uses local browser profiles. */
export class PlaywrightBrowserSessionCaptureAdapter implements BrowserSessionCaptureAdapter {
  async open(url: string): Promise<BrowserSessionCaptureRuntime> {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch(chromiumLaunchOptions());
    try {
      // Do not add `storageState`, userDataDir or a persistent context here.
      // This is the security boundary that keeps Chrome/Yandex data out.
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
      });
      const page = await context.newPage();
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.waitForTimeout(200);
      return new PlaywrightCaptureRuntime(browser, context, page);
    } catch (error) {
      await browser.close().catch(() => {});
      throw error;
    }
  }
}

interface CaptureRecord {
  projectId: string;
  inputBusy?: boolean;
  snapshot: BrowserSessionCaptureSnapshot;
  account: BrowserSessionCaptureStartInput["account"];
  runtime: BrowserSessionCaptureRuntime;
  timer: NodeJS.Timeout;
  frame?: { body: Buffer; contentType: string };
}

/**
 * Process-local capture lifecycle. No record, frame, location or storageState
 * is persisted; only `markSaved` follows an explicit user action in the HTTP
 * route and writes an encrypted Vault record.
 */
export class BrowserSessionCaptureRegistry implements BrowserSessionCaptureRegistryLike {
  private readonly captures = new Map<string, CaptureRecord>();

  constructor(
    private readonly adapter: BrowserSessionCaptureAdapter = new PlaywrightBrowserSessionCaptureAdapter(),
    private readonly ttlMs = DEFAULT_TTL_MS,
  ) {}

  async start(
    input: BrowserSessionCaptureStartInput,
  ): Promise<BrowserSessionCaptureSnapshot> {
    const id = randomUUID();
    const now = Date.now();
    const runtime = await this.adapter.open(input.target.webUrl);
    const snapshot: BrowserSessionCaptureSnapshot = {
      id,
      status: "waiting_for_login",
      target: { ...input.target },
      ...(runtime.location() ? { location: runtime.location() } : {}),
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + this.ttlMs).toISOString(),
    };
    const timer = setTimeout(() => {
      void this.expire(id);
    }, this.ttlMs);
    timer.unref?.();
    this.captures.set(id, {
      projectId: input.projectId,
      snapshot,
      account: { ...input.account },
      runtime,
      timer,
    });
    await this.refreshFrame(id);
    return this.copy(snapshot);
  }

  get(id: string): BrowserSessionCaptureSnapshot | undefined {
    const record = this.captures.get(id);
    return record ? this.copy(record.snapshot) : undefined;
  }

  async input(
    id: string,
    cmd: LiveInputCmd,
  ): Promise<BrowserSessionCaptureSnapshot> {
    const record = this.requireActive(id);
    if (record.inputBusy) throw new Error("capture input already in progress");
    record.inputBusy = true;
    try {
      await record.runtime.input(cmd);
      if (record.snapshot.status === "waiting_for_login") {
        this.updateLocation(record);
        await this.refreshFrame(id);
      }
      return this.copy(record.snapshot);
    } finally {
      record.inputBusy = false;
    }
  }

  async frame(
    id: string,
  ): Promise<{ body: Buffer; contentType: string } | undefined> {
    const record = this.captures.get(id);
    if (!record?.frame) return undefined;
    return { body: record.frame.body, contentType: record.frame.contentType };
  }

  identity(
    id: string,
  ):
    | { projectId: string; env: string; role: "user" | "admin"; email: string }
    | undefined {
    const record = this.captures.get(id);
    return record
      ? { projectId: record.projectId, ...record.account }
      : undefined;
  }

  beginSave(id: string): boolean {
    const record = this.captures.get(id);
    if (
      !record ||
      record.snapshot.status !== "waiting_for_login" ||
      record.inputBusy
    )
      return false;
    record.snapshot.status = "saving";
    clearTimeout(record.timer);
    return true;
  }

  releaseSave(id: string): void {
    const record = this.captures.get(id);
    if (!record || record.snapshot.status !== "saving") return;
    record.snapshot.status = "waiting_for_login";
    const remaining = Math.max(
      0,
      Date.parse(record.snapshot.expiresAt) - Date.now(),
    );
    record.timer = setTimeout(() => {
      void this.expire(id);
    }, remaining);
    record.timer.unref?.();
  }

  async takeStorageState(id: string): Promise<unknown> {
    const record = this.captures.get(id);
    if (!record || record.snapshot.status !== "saving")
      throw new Error("capture is not claimed for saving");
    return record.runtime.storageState();
  }

  async markSaved(
    id: string,
    sessionId: string,
  ): Promise<BrowserSessionCaptureSnapshot | undefined> {
    const record = this.captures.get(id);
    if (!record || record.snapshot.status !== "saving") return undefined;
    record.snapshot.status = "saved";
    record.snapshot.sessionId = sessionId;
    await this.closeRuntime(record);
    const snapshot = this.copy(record.snapshot);
    // The response above is the only need for a terminal capture snapshot.
    // Keeping it in this process-local map would retain opaque session metadata
    // indefinitely despite the browser and encrypted Vault write being done.
    this.captures.delete(id);
    return snapshot;
  }

  async cancel(id: string): Promise<boolean> {
    const record = this.captures.get(id);
    if (!record) return false;
    if (
      record.snapshot.status === "saving" ||
      record.snapshot.status === "saved" ||
      record.snapshot.status === "cancelled" ||
      record.snapshot.status === "expired"
    ) {
      return false;
    }
    record.snapshot.status = "cancelled";
    await this.closeRuntime(record);
    this.captures.delete(id);
    return true;
  }

  private async expire(id: string): Promise<void> {
    const record = this.captures.get(id);
    if (!record || record.snapshot.status !== "waiting_for_login") return;
    record.snapshot.status = "expired";
    await this.closeRuntime(record);
    this.captures.delete(id);
  }

  private requireActive(id: string): CaptureRecord {
    const record = this.captures.get(id);
    if (!record) throw new Error("capture not found");
    if (record.snapshot.status !== "waiting_for_login") {
      throw new Error(`capture is ${record.snapshot.status}`);
    }
    return record;
  }

  private async refreshFrame(id: string): Promise<void> {
    const record = this.captures.get(id);
    if (!record) return;
    // One latest frame in RAM. It is intentionally not emitted into any log,
    // event collection or artifact directory.
    record.frame = await record.runtime.frame();
  }

  private updateLocation(record: CaptureRecord): void {
    const location = record.runtime.location();
    if (location) record.snapshot.location = location;
  }

  private async closeRuntime(record: CaptureRecord): Promise<void> {
    clearTimeout(record.timer);
    record.frame = undefined;
    await record.runtime.close().catch(() => {});
  }

  private copy(
    snapshot: BrowserSessionCaptureSnapshot,
  ): BrowserSessionCaptureSnapshot {
    return {
      ...snapshot,
      target: { ...snapshot.target },
      ...(snapshot.location ? { location: { ...snapshot.location } } : {}),
    };
  }
}
