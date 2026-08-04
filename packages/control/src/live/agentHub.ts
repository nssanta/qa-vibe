import type { Response } from "express";
import type { LiveFrame } from "./hub.js";
import { log } from "../log.js";

type AgentLiveState = {
  lastFrame: LiveFrame | null;
  subscribers: Set<Response>;
};

export type AgentLiveSubscribeResult = "ok" | "inactive" | "limit";

/**
 * Agent-only SSE hub. It intentionally shares the exact `frame` payload with
 * normal run live preview, while keeping string session IDs isolated from
 * numeric run sequences and preserving the normal Run LiveHub unchanged.
 */
export class AgentLiveHub {
  private readonly sessions = new Map<string, AgentLiveState>();

  constructor(private readonly maxSubscribersPerSession = 10) {}

  begin(sessionId: string): void {
    if (!this.sessions.has(sessionId)) {
      this.sessions.set(sessionId, { lastFrame: null, subscribers: new Set() });
    }
  }

  publishFrame(sessionId: string, frame: LiveFrame): void {
    const state = this.sessions.get(sessionId);
    if (!state) return;
    state.lastFrame = frame;
    const message = `event: frame\ndata: ${JSON.stringify(frame)}\n\n`;
    for (const res of [...state.subscribers]) {
      if (!this.write(res, message)) state.subscribers.delete(res);
    }
  }

  subscribe(sessionId: string, res: Response): AgentLiveSubscribeResult {
    const state = this.sessions.get(sessionId);
    if (!state) {
      this.write(
        res,
        `event: end\ndata: ${JSON.stringify({ reason: "inactive" })}\n\n`,
      );
      this.endResponse(res);
      return "inactive";
    }
    if (state.subscribers.size >= this.maxSubscribersPerSession) return "limit";
    state.subscribers.add(res);
    res.on("error", (error) => {
      log.warn("agent live response error", { sessionId, err: String(error) });
      this.unsubscribe(sessionId, res);
    });
    if (
      state.lastFrame &&
      !this.write(
        res,
        `event: frame\ndata: ${JSON.stringify(state.lastFrame)}\n\n`,
      )
    ) {
      state.subscribers.delete(res);
    }
    return "ok";
  }

  unsubscribe(sessionId: string, res: Response): void {
    this.sessions.get(sessionId)?.subscribers.delete(res);
  }

  end(sessionId: string, reason = "ended"): void {
    const state = this.sessions.get(sessionId);
    if (!state) return;
    for (const res of [...state.subscribers]) {
      this.write(res, `event: end\ndata: ${JSON.stringify({ reason })}\n\n`);
      this.endResponse(res);
    }
    this.sessions.delete(sessionId);
  }

  private write(res: Response, chunk: string): boolean {
    try {
      res.write(chunk);
      return true;
    } catch (error) {
      log.warn("agent live write failed", { err: String(error) });
      return false;
    }
  }

  private endResponse(res: Response): void {
    try {
      res.end();
    } catch (error) {
      log.warn("agent live end failed", { err: String(error) });
    }
  }
}
