import { useEffect, useRef, useState } from "react";
import type { DraftStep } from "../types";
import {
  agentLiveStreamUrl,
  getAiAgent,
  getAiAgentEvents,
  pauseAiAgent,
  respondAiAgent,
  resumeAiAgent,
  sendAiAgentInput,
  stopAiAgent,
  takeoverAiAgent,
  type AiAgentEvent,
  type AiAgentSessionResponse,
} from "../api";

type AgentSession = AiAgentSessionResponse["session"];

interface LiveFrame {
  frameNo: number;
  ts: number;
  dataBase64: string;
}

function formatBytes(bytes: unknown): string {
  const value = typeof bytes === "number" && Number.isFinite(bytes) ? bytes : 0;
  if (value < 1024) return `${value} Б`;
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} КБ`;
  return `${(value / (1024 * 1024)).toFixed(1)} МБ`;
}

function eventLabel(event: AiAgentEvent): string {
  const payload = event.payload;
  switch (event.type) {
    case "thought":
      return "ИИ планирует следующий безопасный шаг";
    case "tool_call": {
      const tool = typeof payload.tool === "string" ? payload.tool : "действие";
      const labels: Record<string, string> = {
        navigate: "Открывает страницу",
        snapshot: "Изучает страницу",
        screenshot: "Делает снимок страницы",
        click: "Нажимает элемент",
        fill: "Заполняет поле",
        upload: "Прикладывает выбранный файл",
        generate_fixture: "Готовит тестовый файл",
        dry_run: "Проверяет черновик dry-run-ом",
      };
      return labels[tool] ?? `Выполняет: ${tool}`;
    }
    case "evidence": {
      const evidence = payload.evidence as Record<string, unknown> | undefined;
      const action =
        typeof evidence?.action === "string" ? evidence.action : "действие";
      return action === "manual_input"
        ? "QA управляет браузером вручную"
        : `Браузер подтвердил: ${action}`;
    }
    case "fixture_requested": {
      const fixture = payload.fixture as Record<string, unknown> | undefined;
      const name =
        typeof fixture?.fileName === "string"
          ? fixture.fileName
          : "тестовый файл";
      const purpose =
        typeof fixture?.purpose === "string" ? ` — ${fixture.purpose}` : "";
      return `ИИ хочет создать «${name}»${purpose}`;
    }
    case "fixture_generated": {
      const asset = payload.asset as Record<string, unknown> | undefined;
      const name =
        typeof asset?.fileName === "string" ? asset.fileName : "тестовый файл";
      return `ИИ создал файл «${name}»`;
    }
    case "approval_required":
      return "Агент ждёт подтверждение QA";
    case "needs_input":
      return "Агент ждёт уточнение QA";
    case "replay_started":
      return "Запускает проверку собранного черновика";
    case "replay_result":
      return payload.passed === true
        ? "Dry-run прошёл"
        : "Dry-run нашёл проблему";
    case "session_lifecycle":
      return `Сессия: ${String(payload.action ?? "изменена")}`;
    case "done":
      return "Черновик сценария готов";
    case "stopped":
      return "Работа агента остановлена";
    case "retry":
      return "Агент уточняет план и пробует ещё раз";
    default:
      return "Агент обновил состояние";
  }
}

function statusLabel(status: AgentSession["status"] | undefined): string {
  switch (status) {
    case "running":
      return "работает";
    case "approval_required":
      return "ждёт подтверждение";
    case "paused":
      return "на паузе";
    case "manual":
      return "ручное управление";
    case "done":
      return "черновик готов";
    case "stopped":
      return "остановлен";
    case "error":
      return "ошибка";
    default:
      return "подключаюсь";
  }
}

function normalizedPoint(
  clientX: number,
  clientY: number,
  image: HTMLImageElement,
): { x: number; y: number } | null {
  const rect = image.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return {
    x: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
    y: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
  };
}

/**
 * Live QA workspace for one agent session. It renders only safe, persisted
 * progress metadata; LLM reasoning, fixture code and filled secrets stay off
 * the page by design.
 */
export function AiAgentWorkspace({
  sessionId,
  onUseDraft,
  onDismiss,
}: {
  sessionId: string;
  onUseDraft: (steps: DraftStep[], summary?: string) => void;
  onDismiss: () => void;
}): JSX.Element {
  const [session, setSession] = useState<AgentSession | null>(null);
  const [events, setEvents] = useState<AiAgentEvent[]>([]);
  const [frame, setFrame] = useState<LiveFrame | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [reply, setReply] = useState("");
  const cursorRef = useRef(0);
  const imageRef = useRef<HTMLImageElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);

  const refresh = async (): Promise<void> => {
    const [current, history] = await Promise.all([
      getAiAgent(sessionId),
      getAiAgentEvents(sessionId, cursorRef.current),
    ]);
    cursorRef.current = history.nextAfter;
    setSession(current.session);
    if (history.events.length > 0) {
      setEvents((previous) => [...previous, ...history.events].slice(-80));
    }
  };

  useEffect(() => {
    let alive = true;
    const poll = async (): Promise<void> => {
      try {
        await refresh();
        if (alive) setError(null);
      } catch (cause) {
        if (alive)
          setError(cause instanceof Error ? cause.message : String(cause));
      }
    };
    void poll();
    const id = window.setInterval(() => void poll(), 1000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [sessionId]);

  useEffect(() => {
    const stream = new EventSource(agentLiveStreamUrl(sessionId));
    const onFrame = (event: Event): void => {
      try {
        setFrame(JSON.parse((event as MessageEvent<string>).data) as LiveFrame);
      } catch {
        // Skip a malformed frame and wait for the next evidence event.
      }
    };
    stream.addEventListener("frame", onFrame);
    return () => {
      stream.removeEventListener("frame", onFrame);
      stream.close();
    };
  }, [sessionId]);

  const perform = async (
    name: string,
    action: () => Promise<unknown>,
  ): Promise<void> => {
    setActionBusy(name);
    setError(null);
    try {
      await action();
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setActionBusy(null);
    }
  };

  const canManualControl =
    session?.status === "paused" || session?.status === "manual";
  const pending = session?.pendingRequest;
  const generated = session?.generatedAssets ?? [];
  const frameUrl =
    frame === null ? null : `data:image/jpeg;base64,${frame.dataBase64}`;

  const sendMouse = (event: React.MouseEvent<HTMLImageElement>): void => {
    if (!canManualControl || actionBusy !== null) return;
    const image = imageRef.current;
    if (!image) return;
    const point = normalizedPoint(event.clientX, event.clientY, image);
    if (!point) return;
    viewportRef.current?.focus();
    void perform("input", () =>
      sendAiAgentInput(sessionId, {
        type: "mouse",
        action: "click",
        x: point.x,
        y: point.y,
      }),
    );
  };

  const sendKey = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (!canManualControl || actionBusy !== null) return;
    if (event.key === "Tab") event.preventDefault();
    if (
      event.key.length === 1 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      void perform("input", () =>
        sendAiAgentInput(sessionId, { type: "key", text: event.key }),
      );
      return;
    }
    void perform("input", () =>
      sendAiAgentInput(sessionId, { type: "key", key: event.key }),
    );
  };

  const sendWheel = (event: React.WheelEvent<HTMLDivElement>): void => {
    if (!canManualControl || actionBusy !== null) return;
    const image = imageRef.current;
    if (!image) return;
    const point = normalizedPoint(event.clientX, event.clientY, image);
    if (!point) return;
    event.preventDefault();
    void perform("input", () =>
      sendAiAgentInput(sessionId, {
        type: "scroll",
        x: point.x,
        y: point.y,
        deltaY: event.deltaY,
        deltaX: event.deltaX,
      }),
    );
  };

  return (
    <section
      className="agent-workspace"
      data-augmented-ui="tl-clip br-clip border"
    >
      <header className="agent-workspace__head">
        <div>
          <div className="agent-workspace__eyebrow">Браузерный агент</div>
          <h3>Проверка сценария в реальной странице</h3>
          <p className="hint">
            Экран обновляется после действий агента. Лог содержит только
            безопасные описания.
          </p>
        </div>
        <span
          className={`agent-workspace__status agent-workspace__status--${session?.status ?? "loading"}`}
        >
          {statusLabel(session?.status)}
        </span>
      </header>

      <div className="agent-workspace__grid">
        <div className="agent-workspace__screen-wrap">
          <div className="agent-workspace__screen-title">
            Экран агента{" "}
            {canManualControl ? "· можно управлять" : "· наблюдение"}
          </div>
          <div
            className={`agent-workspace__screen ${canManualControl ? "agent-workspace__screen--manual" : ""}`}
            ref={viewportRef}
            tabIndex={canManualControl ? 0 : -1}
            onKeyDown={sendKey}
            onWheel={sendWheel}
          >
            {frameUrl ? (
              <img
                ref={imageRef}
                src={frameUrl}
                alt="Последний безопасный кадр браузера агента"
                onClick={sendMouse}
              />
            ) : (
              <p className="hint">
                Первый кадр появится после открытия или проверки страницы.
              </p>
            )}
          </div>
          {canManualControl && (
            <p className="hint">
              Кликни по экрану, используй колесо или клавиатуру. ИИ в этот
              момент не управляет страницей.
            </p>
          )}
        </div>

        <div className="agent-workspace__activity">
          <div className="agent-workspace__activity-title">Действия агента</div>
          {events.length === 0 ? (
            <p className="hint">Подключаю журнал сессии…</p>
          ) : (
            <ol className="agent-workspace__events">
              {events.map((event) => (
                <li
                  key={event.seq}
                  className={`agent-workspace__event agent-workspace__event--${event.type}`}
                >
                  <time>{new Date(event.ts).toLocaleTimeString("ru-RU")}</time>
                  <span>{eventLabel(event)}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>

      {generated.length > 0 && (
        <section className="agent-workspace__files">
          <div className="agent-workspace__files-title">
            Файлы, созданные ИИ
          </div>
          {generated.map((asset) => (
            <div className="agent-workspace__file" key={asset.id}>
              <strong>{asset.fileName}</strong>
              <span>
                {asset.mimeType} · {formatBytes(asset.bytes)}
              </span>
              <span>
                {asset.lifecycle === "temporary"
                  ? "временный для этого теста"
                  : "сохранён в библиотеке"}
              </span>
            </div>
          ))}
        </section>
      )}

      {pending && (
        <section className="agent-workspace__request">
          <strong>
            {pending.kind === "approval"
              ? "Нужно подтверждение"
              : "Нужно уточнение"}
          </strong>
          <p>
            {pending.summary ??
              pending.question ??
              "Агент остановился и ждёт QA."}
          </p>
          {pending.kind === "message" && (
            <input
              value={reply}
              onChange={(event) => setReply(event.target.value)}
              placeholder="Коротко ответь агенту"
            />
          )}
          <div className="actions">
            {pending.kind === "approval" ? (
              <>
                <button
                  disabled={actionBusy !== null}
                  onClick={() =>
                    void perform("approve", () =>
                      respondAiAgent(sessionId, {
                        requestId: pending.requestId,
                        approved: true,
                      }),
                    )
                  }
                >
                  Разрешить
                </button>
                <button
                  className="wizard-btn-ghost"
                  disabled={actionBusy !== null}
                  onClick={() =>
                    void perform("reject", () =>
                      respondAiAgent(sessionId, {
                        requestId: pending.requestId,
                        approved: false,
                      }),
                    )
                  }
                >
                  Не разрешать
                </button>
              </>
            ) : (
              <button
                disabled={actionBusy !== null || reply.trim() === ""}
                onClick={() =>
                  void perform("reply", () =>
                    respondAiAgent(sessionId, {
                      requestId: pending.requestId,
                      message: reply.trim(),
                    }),
                  )
                }
              >
                Отправить ответ
              </button>
            )}
          </div>
        </section>
      )}

      {error && <div className="banner banner--error">{error}</div>}

      <footer className="agent-workspace__actions actions">
        {session?.status === "running" && (
          <button
            className="wizard-btn-ghost"
            disabled={actionBusy !== null}
            onClick={() => void perform("pause", () => pauseAiAgent(sessionId))}
          >
            Ⅱ Пауза
          </button>
        )}
        {session?.status === "paused" && (
          <button
            disabled={actionBusy !== null}
            onClick={() =>
              void perform("resume", () => resumeAiAgent(sessionId))
            }
          >
            ▶ Продолжить ИИ
          </button>
        )}
        {(session?.status === "running" ||
          session?.status === "paused" ||
          session?.status === "approval_required") && (
          <button
            className="wizard-btn-ghost"
            disabled={actionBusy !== null}
            onClick={() =>
              void perform("takeover", () => takeoverAiAgent(sessionId))
            }
          >
            Остановить ИИ и управлять
          </button>
        )}
        {(session?.status === "running" ||
          session?.status === "paused" ||
          session?.status === "manual" ||
          session?.status === "approval_required") && (
          <button
            className="wizard-btn-danger"
            disabled={actionBusy !== null}
            onClick={() => void perform("stop", () => stopAiAgent(sessionId))}
          >
            Завершить сессию
          </button>
        )}
        {session?.status === "done" && session.steps && (
          <button onClick={() => onUseDraft(session.steps!, session.summary)}>
            Перейти к шагам →
          </button>
        )}
        {(session?.status === "done" ||
          session?.status === "stopped" ||
          session?.status === "error") && (
          <button className="wizard-btn-ghost" onClick={onDismiss}>
            Закрыть панель
          </button>
        )}
      </footer>
    </section>
  );
}
