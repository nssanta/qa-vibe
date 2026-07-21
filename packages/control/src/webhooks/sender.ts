import { createHmac } from "node:crypto";
import type { Store } from "../store/mongo.js";
import type { RunDoc } from "../store/types.js";
import { log } from "../log.js";

/** Тип функции fetch (для подмены в тестах). */
type FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal?: AbortSignal;
  },
) => Promise<{ ok: boolean; status: number }>;

/** Событие завершения прогона (единственное поддерживаемое событие). */
export const RUN_FINISHED = "run.finished";

/** Полезная нагрузка вебхука на событие run.finished. */
interface RunFinishedPayload {
  event: typeof RUN_FINISHED;
  run: {
    seq: number;
    suite: string;
    env: string;
    status: RunDoc["status"];
    stats: RunDoc["stats"] | null;
  };
}

/**
 * Доставщик вебхуков.
 *
 * На завершение прогона (`deliverForRun`) постит полезную нагрузку:
 *   1) всем включённым подпискам (`webhooks`), подписанным на `run.finished`;
 *   2) на `webhookUrl` расписаний, чей `lastRunSeq` равен seq прогона
 *      (per-schedule доставка результата, см. ScheduleDoc.webhookUrl).
 *
 * Каждая доставка — с ретраями и опциональной HMAC-подписью тела
 * (заголовок `X-QA-Signature: sha256=<hex>`), если у подписки задан secret.
 */
export class WebhookSender {
  private readonly store: Store;
  private readonly fetchImpl: FetchLike;
  private readonly retries: number;
  private readonly timeoutMs: number;

  constructor(
    store: Store,
    opts?: {
      /** Подмена fetch (тесты); по умолчанию глобальный fetch. */
      fetchImpl?: FetchLike;
      /** Число попыток доставки (>=1). По умолчанию 3. */
      retries?: number;
      /** Таймаут одной попытки, мс. По умолчанию 5000. */
      timeoutMs?: number;
    },
  ) {
    this.store = store;
    this.fetchImpl = opts?.fetchImpl ?? (globalThis.fetch as FetchLike);
    this.retries = Math.max(1, opts?.retries ?? 3);
    this.timeoutMs = opts?.timeoutMs ?? 5000;
  }

  /**
   * Доставляет уведомление о завершении прогона всем адресатам.
   *
   * @param run Завершившийся прогон.
   */
  async deliverForRun(run: RunDoc): Promise<void> {
    const payload: RunFinishedPayload = {
      event: RUN_FINISHED,
      run: {
        seq: run.seq,
        suite: run.suite,
        env: run.env,
        status: run.status,
        stats: run.stats ?? null,
      },
    };
    const body = JSON.stringify(payload);

    // Адресаты: подписки + per-schedule webhookUrl (дедуплицируем по url).
    const targets = new Map<string, { url: string; secret?: string }>();

    const subs = await this.store.webhooks.find({ enabled: true }).toArray();
    for (const w of subs) {
      if (!w.events?.includes(RUN_FINISHED)) continue;
      targets.set(w.url, {
        url: w.url,
        ...(w.secret ? { secret: w.secret } : {}),
      });
    }

    const schedules = await this.store.schedules
      .find({ lastRunSeq: run.seq })
      .toArray();
    for (const s of schedules) {
      if (s.webhookUrl && !targets.has(s.webhookUrl)) {
        targets.set(s.webhookUrl, { url: s.webhookUrl });
      }
    }

    await Promise.all(
      [...targets.values()].map((t) =>
        this.deliverOne(t.url, body, t.secret).catch((err) =>
          log.warn("webhook delivery failed", {
            url: t.url,
            seq: run.seq,
            err: String(err),
          }),
        ),
      ),
    );
  }

  /**
   * Доставляет одно тело на один url с ретраями.
   *
   * @param url    Адрес назначения.
   * @param body   Тело (JSON-строка).
   * @param secret Секрет для HMAC-подписи (опционально).
   */
  private async deliverOne(
    url: string,
    body: string,
    secret?: string,
  ): Promise<void> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (secret) {
      const sig = createHmac("sha256", secret).update(body).digest("hex");
      headers["x-qa-signature"] = `sha256=${sig}`;
    }
    let lastErr: unknown = null;
    for (let attempt = 1; attempt <= this.retries; attempt++) {
      try {
        const res = await this.fetchImpl(url, {
          method: "POST",
          headers,
          body,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (res.ok) return;
        lastErr = new Error(`HTTP ${res.status}`);
      } catch (err) {
        lastErr = err;
      }
      // Экспоненциальный бэкофф между попытками (кроме последней).
      if (attempt < this.retries) {
        await sleep(200 * attempt);
      }
    }
    throw lastErr ?? new Error("webhook delivery failed");
  }
}

/** Пауза. */
function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
