import { useEffect, useRef, useState } from "react";
import { getRunEvents } from "../api";
import { formatDuration, formatTimeShort } from "../format";
import type {
  BrowserConsolePayload,
  BrowserNetworkPayload,
  BrowserSsePayload,
  RunEventEntry,
  RunStatus,
} from "../types";

/**
 * Вкладки браузерной наблюдаемости деталки прогона (задача #19): «Консоль» /
 * «Сеть» / «SSE» — три канала одного и того же журнала run_events
 * (`GET /runs/:seq/events?channel=...`), отличаются только типом payload и
 * колонками таблицы. Общая логика (пагинация «Показать ещё» + фоновый
 * поллинг хвоста для живого прогона) вынесена в один компонент ниже — тот же
 * паттерн, что и у RunLiveLog (журнал шагов), только без группировки по
 * тестам: плоская таблица событий.
 */

/** Терминальные статусы прогона — после них новых событий канала уже не будет. */
const TERMINAL_STATUSES: ReadonlySet<RunStatus> = new Set([
  "passed",
  "failed",
  "stopped",
  "error",
]);

/** Размер страницы запроса событий канала (первая страница и «Показать ещё»). */
const PAGE_SIZE = 200;

/** Интервал поллинга хвоста канала для живого прогона, мс (как у RunLiveLog). */
const POLL_MS = 2000;

/** Русская подпись пустого состояния — своя на каждый канал. */
const CHANNEL_EMPTY_HINT: Record<"console" | "network" | "sse", string> = {
  console:
    "Сообщений консоли браузера нет — это нормально для прогонов до появления захвата или если браузер их правда не писал.",
  network:
    "Сетевых запросов браузера нет — это нормально для прогонов до появления захвата или если их правда не было.",
  sse: "SSE-потоков браузера нет — сценарий их не открывал, либо прогон старше появления захвата.",
};

/** Класс подсветки строки консоли по уровню (error=красный, warn=янтарный, иначе приглушённый). */
function consoleLevelClass(level: string): string {
  if (level === "error") return "num--err";
  if (level === "warn") return "num--warn";
  return "hint";
}

/** Класс подсветки статуса сетевого запроса (2xx=ок, 4xx/5xx=ошибка, прочее=нейтрально). */
function networkStatusClass(status: number | undefined, failed: boolean | undefined): string {
  if (failed === true) return "num--err";
  if (status === undefined) return "hint";
  if (status >= 200 && status < 300) return "num--ok";
  if (status >= 400) return "num--err";
  return "num--warn";
}

/** Класс подсветки фазы SSE-потока. */
function ssePhaseClass(phase: string): string {
  if (phase === "error") return "num--err";
  if (phase === "open") return "num--ok";
  if (phase === "close") return "hint";
  return "num--muted";
}

/** Таблица канала «Консоль»: время, уровень, текст, место в коде — моноширинный текст. */
function ConsoleTable({ events }: { events: RunEventEntry[] }): JSX.Element {
  return (
    <table className="table events-table">
      <thead>
        <tr>
          <th>Время</th>
          <th>Уровень</th>
          <th>Сообщение</th>
          <th>Место</th>
        </tr>
      </thead>
      <tbody>
        {events.map((e) => {
          const p = e.payload as BrowserConsolePayload;
          return (
            <tr key={e.id}>
              <td className="hint">{formatTimeShort(e.ts)}</td>
              <td className={consoleLevelClass(p.level)}>{p.level}</td>
              <td className="events-table__mono">{p.text}</td>
              <td className="hint events-table__url" title={p.location}>
                {p.location ?? "—"}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Таблица канала «Сеть»: метод, url (усечён), статус, тип ресурса, длительность; упавшие строки подсвечены. */
function NetworkTable({ events }: { events: RunEventEntry[] }): JSX.Element {
  return (
    <table className="table events-table">
      <thead>
        <tr>
          <th>Время</th>
          <th>Метод</th>
          <th>URL</th>
          <th>Статус</th>
          <th>Тип</th>
          <th>Длительность</th>
        </tr>
      </thead>
      <tbody>
        {events.map((e) => {
          const p = e.payload as BrowserNetworkPayload;
          const failed = p.failed === true;
          return (
            <tr key={e.id} className={failed ? "table__row--danger" : undefined}>
              <td className="hint">{formatTimeShort(e.ts)}</td>
              <td>{p.method}</td>
              <td className="events-table__url" title={p.errorText ? `${p.url}\n${p.errorText}` : p.url}>
                {p.url}
              </td>
              <td className={networkStatusClass(p.status, p.failed)}>
                {p.status ?? (failed ? "FAIL" : "—")}
              </td>
              <td className="hint">{p.resourceType ?? "—"}</td>
              <td>{p.durationMs !== undefined ? formatDuration(p.durationMs) : "—"}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Таблица канала «SSE»: url, фаза потока, имя события, превью данных (усечено), байты. */
function SseTable({ events }: { events: RunEventEntry[] }): JSX.Element {
  return (
    <table className="table events-table">
      <thead>
        <tr>
          <th>Время</th>
          <th>URL</th>
          <th>Фаза</th>
          <th>Событие</th>
          <th>Данные</th>
          <th>Байт</th>
        </tr>
      </thead>
      <tbody>
        {events.map((e) => {
          const p = e.payload as BrowserSsePayload;
          return (
            <tr key={e.id} className={p.phase === "error" ? "table__row--danger" : undefined}>
              <td className="hint">{formatTimeShort(e.ts)}</td>
              <td className="events-table__url" title={p.url}>
                {p.url}
              </td>
              <td className={ssePhaseClass(p.phase)}>{p.phase}</td>
              <td className="hint">{p.eventName ?? "—"}</td>
              <td className="events-table__url events-table__mono" title={p.dataPreview}>
                {p.dataPreview ?? "—"}
              </td>
              <td className="hint">{p.bytes ?? "—"}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/**
 * Вкладка одного канала браузерной наблюдаемости прогона. Монтируется лениво —
 * только когда открыта соответствующая вкладка деталки (см. RunDetailSection),
 * поэтому данные не тянутся впрок: заход на вкладку — сам по себе первый запрос.
 *
 * @param seq Номер прогона.
 * @param status Текущий статус прогона (решает, нужен ли фоновый поллинг хвоста).
 * @param channel Канал наблюдаемости.
 */
export function BrowserEventsTab({
  seq,
  status,
  channel,
}: {
  seq: number;
  status: RunStatus;
  channel: "console" | "network" | "sse";
}): JSX.Element {
  const [events, setEvents] = useState<RunEventEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const nextAfterRef = useRef<string | null>(null);

  const isTerminal = TERMINAL_STATUSES.has(status);
  const isQueued = status === "queued";

  // ── Первая страница — сброс при смене прогона/канала ──────────────────────
  useEffect(() => {
    let cancelled = false;
    setEvents([]);
    nextAfterRef.current = null;
    setError(null);
    setHasMore(false);
    setLoading(true);

    const run = async (): Promise<void> => {
      try {
        if (isQueued) return;
        const res = await getRunEvents(seq, channel, { limit: PAGE_SIZE });
        if (cancelled) return;
        setEvents(res.events);
        nextAfterRef.current = res.nextAfter;
        setHasMore(res.hasMore);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();

    return () => {
      cancelled = true;
    };
  }, [seq, channel, isQueued]);

  // ── Поллинг хвоста (только пока прогон реально идёт, тот же интервал, что у RunLiveLog) ──
  useEffect(() => {
    if (isTerminal || isQueued || loading) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = async (): Promise<void> => {
      try {
        const res = await getRunEvents(seq, channel, {
          after: nextAfterRef.current ?? undefined,
          limit: PAGE_SIZE,
        });
        if (!cancelled && res.events.length > 0) {
          setEvents((prev) => [...prev, ...res.events]);
          nextAfterRef.current = res.nextAfter;
          setHasMore(res.hasMore);
        }
      } catch {
        // Транзиентная ошибка поллинга — не мешаем уже показанным событиям.
      }
      if (!cancelled) timer = setTimeout(() => void tick(), POLL_MS);
    };
    timer = setTimeout(() => void tick(), POLL_MS);

    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [seq, channel, isTerminal, isQueued, loading]);

  const loadMore = async (): Promise<void> => {
    if (nextAfterRef.current === null || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await getRunEvents(seq, channel, {
        after: nextAfterRef.current,
        limit: PAGE_SIZE,
      });
      setEvents((prev) => [...prev, ...res.events]);
      nextAfterRef.current = res.nextAfter;
      setHasMore(res.hasMore);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <div className="events-tab">
      {error !== null && (
        <div className="banner banner--error">Не удалось загрузить события: {error}</div>
      )}

      {isQueued && (
        <div className="empty-state">
          <div className="empty-state__title">▸ Прогон в очереди</div>
          <div className="empty-state__hint">События появятся, как только раннер начнёт исполнение.</div>
        </div>
      )}

      {!isQueued && loading && <p className="hint">Загружаю события…</p>}

      {!isQueued && !loading && events.length === 0 && error === null && (
        <div className="empty-state">
          <div className="empty-state__title">▸ Нет событий этого типа для прогона</div>
          <div className="empty-state__hint">{CHANNEL_EMPTY_HINT[channel]}</div>
        </div>
      )}

      {events.length > 0 && (
        <>
          <div className="table-wrap">
            {channel === "console" && <ConsoleTable events={events} />}
            {channel === "network" && <NetworkTable events={events} />}
            {channel === "sse" && <SseTable events={events} />}
          </div>
          {hasMore && (
            <button
              type="button"
              className="btn-sm events-tab__more"
              onClick={() => void loadMore()}
              disabled={loadingMore}
            >
              {loadingMore ? "Загружаю…" : "Показать ещё"}
            </button>
          )}
        </>
      )}
    </div>
  );
}
