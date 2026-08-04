/**
 * In-memory lifecycle control for one AI authoring session.
 *
 * Mongo remains the audit/status source of truth. This registry deliberately
 * stores only ephemeral cancellation and pause primitives: it is lost on a
 * control restart, at which point routes mark no session as resumable.
 */

export type AgentRuntimeMode = "running" | "paused" | "manual" | "stopped";

export class AgentSessionRuntime {
  private mode: AgentRuntimeMode = "running";
  private activeLlm: AbortController | undefined;
  private waiters: Array<() => void> = [];

  current(): AgentRuntimeMode {
    return this.mode;
  }

  pause(): boolean {
    if (this.mode !== "running") return false;
    this.mode = "paused";
    // An LLM call is the only long-lived operation we can cancel directly.
    // Browser/sandbox work observes the pause at its next safe boundary.
    this.activeLlm?.abort();
    return true;
  }

  resume(): boolean {
    if (this.mode !== "paused") return false;
    this.mode = "running";
    this.releaseWaiters();
    return true;
  }

  takeover(): boolean {
    if (this.mode === "manual" || this.mode === "stopped") return false;
    this.mode = "manual";
    this.activeLlm?.abort();
    this.releaseWaiters();
    return true;
  }

  stop(): boolean {
    if (this.mode === "stopped") return false;
    this.mode = "stopped";
    this.activeLlm?.abort();
    this.releaseWaiters();
    return true;
  }

  /** Waits only at a loop safe point; never interrupts a browser action. */
  async waitForRunnable(): Promise<AgentRuntimeMode> {
    while (this.mode === "paused") {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    return this.mode;
  }

  beginLlm(): AbortSignal | undefined {
    if (this.mode !== "running") return undefined;
    const controller = new AbortController();
    this.activeLlm = controller;
    return controller.signal;
  }

  endLlm(signal: AbortSignal | undefined): void {
    if (signal && this.activeLlm?.signal === signal) {
      this.activeLlm = undefined;
    }
  }

  private releaseWaiters(): void {
    const pending = this.waiters.splice(0);
    for (const resolve of pending) resolve();
  }
}

/** Process-local runtime ownership. Sessions may never be resumed after a restart. */
export class AgentRuntimeRegistry {
  private readonly runtimes = new Map<string, AgentSessionRuntime>();

  create(sessionId: string): AgentSessionRuntime {
    const runtime = new AgentSessionRuntime();
    this.runtimes.set(sessionId, runtime);
    return runtime;
  }

  get(sessionId: string): AgentSessionRuntime | undefined {
    return this.runtimes.get(sessionId);
  }

  delete(sessionId: string): void {
    this.runtimes.delete(sessionId);
  }
}
