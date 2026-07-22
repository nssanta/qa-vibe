import { useEffect, useMemo, useRef, useState } from "react";
import { getRunLog } from "../api";
import { formatDuration, stripAnsi } from "../format";
import { Select } from "./Select";
import type { RunLogEvent, RunStatus } from "../types";

/**
 * «Живой лог» деталки прогона: хронологическая лента журнала run_events
 * (`GET /runs/:seq/log`), сгруппированная по тестам (test-begin открывает
 * группу, test-end закрывает и показывает итог), с шагами внутри (step-end).
 *
 * Для ЗАВЕРШЁННОГО прогона лог грузится целиком (постранично до hasMore=false)
 * и просто отображается. Для ЖИВОГО (running) — сначала первая страница, затем
 * инкрементальный поллинг `?after=<последний id>` каждые 2с (без дублей —
 * курсор строго монотонный, следующая страница просит только события ПОСЛЕ
 * уже полученного последнего id).
 */

/** Терминальные статусы прогона — лог для них грузится целиком, без поллинга. */
const TERMINAL_STATUSES: ReadonlySet<RunStatus> = new Set([
  "passed",
  "failed",
  "stopped",
  "error",
]);

/** Порог длительности шага, после которого подсвечиваем warning-токеном (мс). */
const SLOW_STEP_MS = 3000;

/** Один шаг внутри группы теста (событие step-end). */
interface LogStep {
  id: string;
  title: string;
  category: string;
  durationMs: number;
  depth: number;
  error?: string;
}

/** Группа одного выполнения теста (между test-begin и test-end). */
interface LogBlock {
  /** Стабильный ключ рендера/сворачивания — НЕ testTitle (ретраи дают новый блок). */
  key: string;
  testTitle: string;
  project: string;
  steps: LogStep[];
  /** true — test-end этого выполнения ещё не пришёл (тест выполняется сейчас). */
  open: boolean;
  status?: string;
  durationMs?: number;
  retry?: number;
  error?: string;
}

/** Собрать блоки тестов из плоского хронологического списка событий журнала. */
function buildBlocks(events: RunLogEvent[]): LogBlock[] {
  const blocks: LogBlock[] = [];
  const openByKey = new Map<string, LogBlock>();
  let counter = 0;
  const keyOf = (project: string, title: string): string => `${project}::${title}`;

  const getOrCreate = (project: string, title: string): LogBlock => {
    const k = keyOf(project, title);
    const existing = openByKey.get(k);
    if (existing !== undefined) return existing;
    const block: LogBlock = { key: `blk-${counter++}`, testTitle: title, project, steps: [], open: true };
    blocks.push(block);
    openByKey.set(k, block);
    return block;
  };

  for (const ev of events) {
    const p = ev.payload as Record<string, unknown>;
    if (ev.type === "test-begin") {
      const title = String(p.title ?? "");
      const project = String(p.project ?? "");
      // Новый запуск (в т.ч. ретрай) — всегда НОВЫЙ блок, даже если ключ совпадает
      // с уже закрытым: openByKey к этому моменту для завершённого выполнения
      // уже очищен на test-end, так что getOrCreate тут создаст свежий блок.
      getOrCreate(project, title);
    } else if (ev.type === "step-end") {
      const title = String(p.testTitle ?? "");
      const project = String(p.project ?? "");
      const block = getOrCreate(project, title);
      block.steps.push({
        id: ev.id,
        title: String(p.title ?? ""),
        category: String(p.category ?? ""),
        durationMs: Number(p.durationMs ?? 0),
        depth: Number(p.depth ?? 0),
        ...(typeof p.error === "string" ? { error: p.error } : {}),
      });
    } else if (ev.type === "test-end") {
      const title = String(p.title ?? "");
      const project = String(p.project ?? "");
      const block = getOrCreate(project, title);
      block.open = false;
      block.status = String(p.status ?? "");
      block.durationMs = Number(p.durationMs ?? 0);
      if (typeof p.retry === "number") block.retry = p.retry;
      if (typeof p.error === "string") block.error = p.error;
      openByKey.delete(keyOf(project, title));
    }
  }
  return blocks;
}

/** CSS-класс токена статуса теста (переиспользует term-log-палитру). */
function statusClass(status: string | undefined): string {
  if (status === undefined) return "";
  if (status === "failed" || status === "timedOut" || status === "interrupted") return "term-log__fail";
  if (status === "skipped") return "term-log__skip";
  if (status === "flaky") return "term-log__warn";
  return "term-log__ok";
}

/** Терминальный токен статуса ([ OK ] / [FAIL] / …), как в TerminalLog. */
function statusToken(status: string | undefined): string {
  if (status === undefined) return "";
  if (status === "failed" || status === "timedOut" || status === "interrupted") return "[FAIL]";
  if (status === "skipped") return "[SKIP]";
  if (status === "flaky") return "[FLAK]";
  return "[ OK ]";
}

/** Одна строка шага внутри группы теста — ошибка раскрывается по клику. */
function StepRow({ step }: { step: LogStep }): JSX.Element {
  const [open, setOpen] = useState(false);
  const hasError = step.error !== undefined && step.error !== "";
  const slow = step.durationMs > SLOW_STEP_MS;

  return (
    <div className="live-log-step">
      <div
        className={`live-log-step__row ${hasError ? "live-log-step__row--clickable" : ""}`.trim()}
        style={{ paddingLeft: `${12 + Math.min(step.depth, 2) * 16}px` }}
        onClick={hasError ? () => setOpen((v) => !v) : undefined}
      >
        {hasError && <span className="live-log-step__chevron">{open ? "▾" : "▸"}</span>}
        <span className={hasError ? "term-log__fail" : undefined}>{step.title}</span>
        <span className="live-log-step__category hint">{step.category}</span>
        <span className={`live-log-step__dur ${slow ? "term-log__warn" : "hint"}`.trim()}>
          {formatDuration(step.durationMs)}
        </span>
      </div>
      {hasError && open && <pre className="error-pre live-log-step__error">{stripAnsi(step.error!)}</pre>}
    </div>
  );
}

/** Заголовок + тело группы одного выполнения теста. */
function LogBlockView({
  block,
  collapsed,
  onToggle,
}: {
  block: LogBlock;
  collapsed: boolean;
  onToggle: () => void;
}): JSX.Element {
  return (
    <div className="live-log-block">
      <button type="button" className="live-log-block__header" onClick={onToggle}>
        <span className="live-log-block__chevron">{collapsed ? "▸" : "▾"}</span>
        {block.open ? (
          <span className="live-log-block__dot" aria-hidden="true" />
        ) : (
          <span className={statusClass(block.status)}>{statusToken(block.status)}</span>
        )}
        <span className="live-log-block__title">{block.testTitle}</span>
        <span className="hint">{block.project}</span>
        {block.retry !== undefined && block.retry > 0 && <span className="tag tag--warn">ретрай {block.retry}</span>}
        {!block.open && block.durationMs !== undefined && (
          <span className="hint live-log-block__dur">{formatDuration(block.durationMs)}</span>
        )}
        {block.open && <span className="hint live-log-block__running">выполняется…</span>}
      </button>
      {!collapsed && (
        <div className="live-log-block__body">
          {block.steps.map((s) => (
            <StepRow key={s.id} step={s} />
          ))}
          {block.error !== undefined && block.error !== "" && (
            <pre className="error-pre live-log-step__error">{stripAnsi(block.error)}</pre>
          )}
          {block.steps.length === 0 && block.error === undefined && (
            <div className="hint live-log-block__empty">шагов в журнале нет</div>
          )}
        </div>
      )}
    </div>
  );
}

export function RunLiveLog({ seq, status }: { seq: number; status: RunStatus }): JSX.Element {
  const [events, setEvents] = useState<RunLogEvent[]>([]);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [testFilter, setTestFilter] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [pinned, setPinned] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);

  const isTerminal = TERMINAL_STATUSES.has(status);
  const isQueued = status === "queued";

  const scrollRef = useRef<HTMLDivElement>(null);
  const nextAfterRef = useRef<string | null>(null);

  // ── Начальная загрузка: сброс при смене прогона/фильтра ошибок ────────────
  useEffect(() => {
    let cancelled = false;
    setEvents([]);
    nextAfterRef.current = null;
    setError(null);
    setInitialLoading(true);

    const run = async (): Promise<void> => {
      try {
        if (isQueued) return;
        if (isTerminal) {
          // Завершённый прогон — грузим журнал целиком, постранично.
          const acc: RunLogEvent[] = [];
          let after: string | undefined;
          for (;;) {
            if (cancelled) return;
            const res = await getRunLog(seq, { after, limit: 500, onlyErrors });
            acc.push(...res.events);
            if (!cancelled) setEvents([...acc]);
            nextAfterRef.current = res.nextAfter;
            if (!res.hasMore || res.nextAfter === null) break;
            after = res.nextAfter;
          }
        } else {
          // Живой прогон — только первая страница, дальше подхватит поллинг.
          const res = await getRunLog(seq, { limit: 300, onlyErrors });
          if (cancelled) return;
          setEvents(res.events);
          nextAfterRef.current = res.nextAfter;
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setInitialLoading(false);
      }
    };
    void run();

    return () => {
      cancelled = true;
    };
    // isTerminal умышленно в deps: переход running→terminal должен дозагрузить
    // журнал целиком (полная перезагрузка — простой и надёжный способ не
    // потерять «хвост», если последний поллинг не успел долетать).
  }, [seq, onlyErrors, isTerminal, isQueued]);

  // ── Инкрементальный поллинг (только пока прогон реально идёт) ──────────────
  useEffect(() => {
    if (isTerminal || isQueued || initialLoading) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = async (): Promise<void> => {
      try {
        const res = await getRunLog(seq, { after: nextAfterRef.current ?? undefined, limit: 300, onlyErrors });
        if (!cancelled && res.events.length > 0) {
          setEvents((prev) => [...prev, ...res.events]);
          nextAfterRef.current = res.nextAfter;
        }
      } catch {
        // Транзиентная ошибка поллинга — не мешаем уже показанному логу.
      }
      if (!cancelled) timer = setTimeout(() => void tick(), 2000);
    };
    timer = setTimeout(() => void tick(), 2000);

    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [seq, isTerminal, isQueued, onlyErrors, initialLoading]);

  const blocks = useMemo(() => buildBlocks(events), [events]);
  const testTitles = useMemo(() => Array.from(new Set(blocks.map((b) => b.testTitle).filter((t) => t !== ""))), [blocks]);
  const filteredBlocks = testFilter === "" ? blocks : blocks.filter((b) => b.testTitle === testFilter);

  // ── Автоскролл вниз + «закрепить» ───────────────────────────────────────────
  useEffect(() => {
    if (!pinned) return;
    const el = scrollRef.current;
    if (el !== null) el.scrollTop = el.scrollHeight;
  }, [filteredBlocks.length, pinned]);

  const onScroll = (): void => {
    const el = scrollRef.current;
    if (el === null) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    if (!atBottom && pinned) setPinned(false);
  };

  const pinToBottom = (): void => {
    setPinned(true);
    const el = scrollRef.current;
    if (el !== null) el.scrollTop = el.scrollHeight;
  };

  const toggleCollapsed = (key: string): void => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <div className="live-log-wrap">
      <div className="live-log-toolbar">
        <label className="live-log-toolbar__field">
          <span className="hint">Тест</span>
          <Select
            value={testFilter}
            onChange={setTestFilter}
            options={[{ value: "", label: "Все тесты" }, ...testTitles.map((t) => ({ value: t, label: t }))]}
            ariaLabel="Фильтр по тесту"
          />
        </label>
        <label className="live-log-toolbar__checkbox">
          <input type="checkbox" checked={onlyErrors} onChange={(e) => setOnlyErrors(e.target.checked)} />
          Только ошибки
        </label>
        {!pinned && (
          <button
            type="button"
            className="btn-sm live-log__pin-btn"
            onClick={pinToBottom}
            title="Прокрутить вниз и закрепить автоскролл"
          >
            🔒 Закрепить
          </button>
        )}
      </div>

      {error !== null && <div className="banner banner--error">Не удалось загрузить лог: {error}</div>}

      {isQueued && (
        <div className="empty-state">
          <div className="empty-state__title">▸ Прогон в очереди</div>
          <div className="empty-state__hint">Живой лог появится, как только раннер начнёт исполнение.</div>
        </div>
      )}

      {!isQueued && initialLoading && <p className="hint">Загружаю лог…</p>}

      {!isQueued && !initialLoading && filteredBlocks.length === 0 && (
        <div className="empty-state">
          <div className="empty-state__title">▸ Событий пока нет</div>
          <div className="empty-state__hint">
            {onlyErrors ? "Ошибок в журнале не найдено." : "Журнал шагов появится по ходу выполнения теста."}
          </div>
        </div>
      )}

      {filteredBlocks.length > 0 && (
        <div className="live-log" ref={scrollRef} onScroll={onScroll} role="log" aria-live="polite">
          {filteredBlocks.map((b) => (
            <LogBlockView key={b.key} block={b} collapsed={collapsed.has(b.key)} onToggle={() => toggleCollapsed(b.key)} />
          ))}
        </div>
      )}
    </div>
  );
}
