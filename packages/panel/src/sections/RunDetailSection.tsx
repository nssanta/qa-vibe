import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import {
  artifactUrl,
  createRun,
  getCatalog,
  getRun,
  getRunDiagnoses,
  htmlReportUrl,
  liveStreamUrl,
  sendLiveInput,
  stopRun,
  type LiveInputCommand,
} from "../api";
import { AiDiagnosisCard } from "../components/AiDiagnosisCard";
import { ApiErrorBanner } from "../components/Banner";
import { DurationBar } from "../components/Bars";
import { BrowserEventsTab } from "../components/BrowserEventsTab";
import { confirmDialog } from "../components/ConfirmModal";
import { Chip, KindBadge } from "../components/Chip";
import { LiveDot } from "../components/LiveDot";
import { RunLiveLog } from "../components/RunLiveLog";
import { ServerLogsTab } from "../components/ServerLogsTab";
import { SkeletonRows } from "../components/Skeleton";
import { StatusBadge } from "../components/StatusBadge";
import { IconChevron, IconCopy } from "../components/icons";
import { pushErrorToast, pushSuccessToast } from "../components/Toast";
import { getActiveProject } from "../api/projects";
import { getTestPackInventory, type TestPackInventory } from "../api/testPacks";
import {
  openCatalogWithSearch,
  useFetch,
  useGrowthHighlight,
  type Route,
} from "../hooks";
import {
  describeRunWhat,
  formatDateTime,
  formatDuration,
  runDurationMs,
  stripAnsi,
  testKey,
} from "../format";
import { describeDraftStep, stepGlyph } from "../steps";
import { classifyStatus } from "../statusKinds";
import { resolveTargetHost } from "../target";
import type {
  AiDiagnosisEntry,
  RunStatus,
  RunDoc,
  RunTestAttachment,
  RunTestResult,
  ScenarioMeta,
} from "../types";
import "../styles/live-log.css";
import "../styles/run-events.css";

type StatusFilter = "all" | "failed" | "skipped";

/**
 * Вкладка деталки прогона: «Обзор» (текущий, по perTest) — таблица тестов с
 * фильтром; «Шаги» — существующий журнал шагов (бывший «Живой лог», см.
 * RunLiveLog, содержимое не менялось, только имя вкладки); «Консоль» / «Сеть» /
 * «SSE» — браузерная наблюдаемость прогона (см. BrowserEventsTab, задача #19);
 * «Логи сервера» — серверные логи из Grafana/Loki (см. ServerLogsTab).
 */
type DetailView =
  "overview" | "step" | "console" | "network" | "sse" | "serverLogs";

/** Подписи вкладок деталки прогона — единый источник для заголовка и кнопок-табов. */
const DETAIL_TABS: { id: DetailView; label: string }[] = [
  { id: "overview", label: "Обзор" },
  { id: "step", label: "Шаги" },
  { id: "console", label: "Консоль" },
  { id: "network", label: "Сеть" },
  { id: "sse", label: "SSE" },
  { id: "serverLogs", label: "Логи сервера" },
];

/** Заголовок секции по активной вкладке (см. DETAIL_TABS). */
const DETAIL_VIEW_TITLE: Record<DetailView, string> = {
  overview: "Тесты",
  step: "Шаги",
  console: "Консоль",
  network: "Сеть",
  sse: "SSE",
  serverLogs: "Логи сервера",
};

/** Тест с исходным индексом в полном перечне perTest (для подсветки новых строк). */
interface IndexedTest {
  test: RunTestResult;
  idx: number;
}

/** Точная запись импортированного Playwright acceptance-теста из immutable inventory. */
type AcceptanceTest = TestPackInventory["tests"][number];

/**
 * Находит источник импортированного теста, не глядя на активный сейчас проект.
 *
 * Новый запуск несёт точный `packSelection`, поэтому деталка всегда запрашивает
 * ровно тот id+version, который реально исполнялся. Для старых запусков такого
 * поля ещё нет: безопасно восстанавливаем источник только из однозначных
 * координат snapshot-а. Пользовательские сценарии без pack-координат намеренно
 * возвращают `undefined` и остаются в обычном пути через каталог.
 */
function importedTestSourceForRun(
  run: RunDoc | undefined,
): { id: string; version: string } | undefined {
  if (run === undefined) return undefined;

  if (run.packSelection != null) {
    return {
      id: run.packSelection.packId,
      version: run.packSelection.packVersion,
    };
  }

  const refsById = new Map(
    (run.executionContext?.packRefs ?? []).map((ref) => [ref.id, ref]),
  );
  const candidates = new Map<string, { id: string; version: string }>();
  for (const scenario of run.snapshot?.scenarios ?? []) {
    if (scenario.packId === undefined || scenario.packId === "") continue;
    const ref = scenario.packVersion
      ? { id: scenario.packId, version: scenario.packVersion }
      : refsById.get(scenario.packId);
    if (ref !== undefined) candidates.set(`${ref.id}\u0000${ref.version}`, ref);
  }

  return candidates.size === 1 ? candidates.values().next().value : undefined;
}

/** Русская подпись вида артефакта. */
const ATTACHMENT_LABEL: Record<string, string> = {
  video: "Видео",
  screenshot: "Скриншот",
  trace: "Трейс",
};

/**
 * Медиа теста: скриншот — превью-картинкой (клик — новая вкладка), видео —
 * инлайн-плеер, трейс — ссылка. Показывается в раскрытой строке теста.
 *
 * @param attachments Артефакты теста (video/screenshot/trace).
 */
function TestAttachments({
  attachments,
}: {
  attachments: RunTestAttachment[];
}): JSX.Element {
  const screenshots = attachments.filter((a) => a.kind === "screenshot");
  const videos = attachments.filter((a) => a.kind === "video");
  const traces = attachments.filter((a) => a.kind === "trace");

  return (
    <div className="attachments">
      <div className="test-detail__label">Медиа</div>
      <div className="attachments__grid">
        {screenshots.map((a, i) => (
          <a
            key={`s-${i}`}
            href={artifactUrl(a.path)}
            target="_blank"
            rel="noreferrer"
            className="attachment attachment--shot"
            title="Открыть скриншот в новой вкладке"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={artifactUrl(a.path)}
              alt="скриншот падения"
              loading="lazy"
            />
            <span className="attachment__cap">
              {ATTACHMENT_LABEL.screenshot} ↗
            </span>
          </a>
        ))}
        {videos.map((a, i) => (
          <div
            key={`v-${i}`}
            className="attachment attachment--video"
            onClick={(e) => e.stopPropagation()}
          >
            {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
            <video src={artifactUrl(a.path)} controls preload="metadata" />
            <span className="attachment__cap">{ATTACHMENT_LABEL.video}</span>
          </div>
        ))}
      </div>
      {traces.length > 0 && (
        <div className="attachments__traces">
          {traces.map((a, i) => (
            <a
              key={`t-${i}`}
              href={artifactUrl(a.path)}
              target="_blank"
              rel="noreferrer"
              className="link-button"
              onClick={(e) => e.stopPropagation()}
            >
              {ATTACHMENT_LABEL.trace} ↗
            </a>
          ))}
          <span className="hint">
            трейс открывается в Playwright Trace Viewer (trace.playwright.dev)
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * Строка одного теста — раскрывающийся аккордеон. По клику показывает «голову»
 * сценария из каталога (заголовок, описание, проверки, suites/платформы),
 * ИИ-диагноз падения (структурная карточка сверху), сырую Playwright-ошибку
 * (свёрнута под «Показать техническую ошибку»), медиа-артефакты.
 *
 * @param test Результат теста.
 * @param runSeq Номер прогона (для запроса диагноза).
 * @param maxMs Максимальная длительность в выборке (для нормировки бара).
 * @param isNew Подсветка только что прилетевшей строки.
 * @param scenario Мета сценария из каталога (по scenarioId) или undefined, если вне каталога.
 * @param diagnosisEntry Уже посчитанный диагноз этого теста из bulk-ответа `GET /runs/:seq/diagnoses`.
 * @param diagnosesReady Bulk-запрос диагнозов прогона хотя бы раз завершился (см. AiDiagnosisCard).
 */
function TestRow({
  test,
  runSeq,
  maxMs,
  isNew,
  scenario,
  acceptanceTest,
  diagnosisEntry,
  diagnosesReady,
}: {
  test: RunTestResult;
  runSeq: number;
  maxMs: number;
  isNew: boolean;
  scenario: ScenarioMeta | undefined;
  acceptanceTest: AcceptanceTest | undefined;
  diagnosisEntry: AiDiagnosisEntry | undefined;
  diagnosesReady: boolean;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const hasError =
    test.error !== undefined && test.error !== null && test.error !== "";
  const hasScenarioId =
    test.scenarioId !== undefined &&
    test.scenarioId !== null &&
    test.scenarioId !== "";
  const isFail = classifyStatus(test.status) === "fail";

  // Custom-сценарий (kind:"custom" из каталога) несёт свои steps — показываем их
  // как в мастере. isStaleCustom — id вида custom.* есть у теста, но «голова» в
  // каталоге не нашлась (сценарий изменён/архивирован): не пугаем «вне каталога».
  const isCustomScenario = scenario?.kind === "custom";
  const customSteps = scenario?.steps ?? [];
  const isStaleCustom =
    scenario === undefined &&
    hasScenarioId &&
    test.scenarioId!.startsWith("custom.");

  const cleanError = hasError ? stripAnsi(test.error!) : "";

  const onCopy = async (e: MouseEvent): Promise<void> => {
    e.stopPropagation();
    if (!hasError) return;
    try {
      await navigator.clipboard.writeText(cleanError);
      pushSuccessToast("Ошибка скопирована в буфер");
    } catch {
      pushErrorToast("Не удалось скопировать (нет доступа к буферу обмена)");
    }
  };

  return (
    <>
      <tr
        className={`table__row--clickable ${isNew ? "table__row--new" : ""}`.trim()}
        onClick={() => setOpen(!open)}
      >
        <td>
          <div className="test-row__title">
            <IconChevron open={open} />
            <span>{test.title}</span>
          </div>
          {hasScenarioId && <span className="hint">{test.scenarioId}</span>}
        </td>
        <td>
          <StatusBadge status={test.status} />
        </td>
        <td>
          <DurationBar ms={test.durationMs} maxMs={maxMs} />
        </td>
        <td>{open ? "▲ свернуть" : "▼ детали"}</td>
      </tr>
      {open && (
        <tr>
          <td colSpan={4}>
            <div className="test-detail">
              {scenario !== undefined ? (
                <>
                  <div className="test-detail__head">
                    <strong>{scenario.title}</strong>
                    <KindBadge kind={scenario.kind} />
                    <button
                      type="button"
                      className="link-button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openCatalogWithSearch(scenario.id);
                      }}
                    >
                      Открыть в «Тестах проекта» →
                    </button>
                  </div>
                  {scenario.description !== undefined &&
                    scenario.description !== "" && (
                      <p className="hint">{scenario.description}</p>
                    )}
                  {/* Custom-сценарий: показываем его ШАГИ человекочитаемо (тот же
                      формат, что в мастере), а не авто-checks вида «шаг 1: open_page». */}
                  {isCustomScenario && customSteps.length > 0 ? (
                    <>
                      <div className="test-detail__label">Шаги теста</div>
                      <ol className="step-recap">
                        {customSteps.map((st, i) => (
                          <li key={i} className="step-recap__item">
                            <span
                              className="step-recap__glyph"
                              aria-hidden="true"
                            >
                              {stepGlyph(st.type)}
                            </span>
                            <span className="step-recap__text">
                              {describeDraftStep(st)}
                            </span>
                          </li>
                        ))}
                      </ol>
                    </>
                  ) : (
                    scenario.checks.length > 0 && (
                      <>
                        <div className="test-detail__label">Что проверяет</div>
                        <ul className="checks-list">
                          {scenario.checks.map((c, i) => (
                            <li key={c.id ?? i}>{c.text}</li>
                          ))}
                        </ul>
                      </>
                    )
                  )}
                  {(scenario.suites.length > 0 ||
                    scenario.platforms.length > 0) && (
                    <div className="chip-row">
                      {scenario.suites.map((s) => (
                        <Chip key={`s-${s}`} tone="muted">
                          {s}
                        </Chip>
                      ))}
                      {scenario.platforms.map((p) => (
                        <Chip key={`p-${p}`}>{p}</Chip>
                      ))}
                    </div>
                  )}
                </>
              ) : acceptanceTest !== undefined ? (
                <div className="test-detail__pack-source">
                  <div className="test-detail__label">
                    Что делает исходный автотест
                  </div>
                  <p className="hint">{acceptanceTest.titlePath.join(" → ")}</p>
                  <p className="hint">
                    Исходник зафиксирован в источнике автотестов:{" "}
                    <code>
                      {acceptanceTest.file}:{acceptanceTest.line}
                    </code>
                    . Исполняемые действия и проверки отображаются во вкладке
                    «Шаги», когда раннер их сообщает.
                  </p>
                </div>
              ) : (
                <p className="hint">
                  {isStaleCustom
                    ? "Свой тест из более раннего прогона — он был изменён или убран в архив, поэтому актуальной версии под этим id уже нет. Ищи её в «Тестах проекта» («Только свои»)."
                    : hasScenarioId
                      ? "Тест не найден в текущем проекте (создан прогоном или устаревший id)."
                      : "Тест без scenarioId — подробностей из «Тестов проекта» нет."}
                </p>
              )}

              {isFail && (
                <AiDiagnosisCard
                  runSeq={runSeq}
                  test={test}
                  entry={diagnosisEntry}
                  bulkReady={diagnosesReady}
                />
              )}

              {hasError && (
                <details className="tech-error">
                  <summary>Показать техническую ошибку</summary>
                  <div className="error-block">
                    <button
                      className="link-button"
                      onClick={(e) => void onCopy(e)}
                    >
                      <IconCopy /> копировать ошибку
                    </button>
                    <pre className="error-pre">{cleanError}</pre>
                  </div>
                </details>
              )}

              {test.attachments !== undefined &&
                test.attachments.length > 0 && (
                  <TestAttachments attachments={test.attachments} />
                )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

/** Число сегментов бара живого прогресса (в фосфорных темах — ASCII █/░). */
const PROGRESS_SEGMENTS = 32;

/**
 * Индикатор неопределённой загрузки в кассетно-терминальном духе (по мотивам
 * scificn-ui): бегущая «волна» блоков ▰▰▰▱▱ для фаз без числового прогресса
 * (очередь, разогрев). Уважает prefers-reduced-motion (см. styles.css).
 */
function BlockMeter({ cells = 14 }: { cells?: number }): JSX.Element {
  return (
    <div className="block-meter" aria-hidden="true">
      {Array.from({ length: cells }).map((_, i) => (
        <span
          key={i}
          className="block-meter__cell"
          style={{ animationDelay: `${(i / cells) * 1.1}s` }}
        />
      ))}
    </div>
  );
}

/** Терминальный токен статуса для ленты лога ([ OK ] / [FAIL] / …). */
function statusToken(status: string): string {
  if (status === "flaky") return "[FLAK]";
  const kind = classifyStatus(status);
  if (kind === "fail") return "[FAIL]";
  if (kind === "skip") return "[SKIP]";
  if (status === "stopped" || status === "interrupted") return "[STOP]";
  return "[ OK ]";
}

/** CSS-класс раскраски строки лога по статусу. */
function statusLogClass(status: string): string {
  const kind = classifyStatus(status);
  if (kind === "fail") return "term-log__fail";
  if (kind === "skip") return "term-log__skip";
  if (status === "stopped" || status === "interrupted") return "term-log__warn";
  return "term-log__ok";
}

/**
 * Терминальный лог прогона — моно-лента результатов тестов по мере их поступления,
 * с автоскроллом к последней строке. «Гвоздь» деталки: показывает ход прогона как
 * бортовой лог. Сам рассказывает, что происходит на каждой фазе:
 *   queued            → «в очереди, ждёт раннер»;
 *   running без тестов → «инициализация: поднимаются браузеры (~40 сек)»;
 *   running с тестами  → строки результатов + мигающий курсор;
 *   терминальный       → строки результатов + финальная строка-итог.
 *
 * @param tests Результаты тестов (perTest прогона).
 * @param status Текущий статус прогона.
 * @param summary Итоговая строка для терминальных статусов (или null пока идёт).
 */
function TerminalLog({
  tests,
  status,
  summary,
}: {
  tests: RunTestResult[];
  status: string;
  summary: string | null;
}): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el !== null) el.scrollTop = el.scrollHeight;
  }, [tests.length, summary]);

  const queued = status === "queued";
  const initializing = status === "running" && tests.length === 0;
  const live = status === "running";

  return (
    <div className="term-log" ref={ref} role="log" aria-live="polite">
      {queued && (
        <div className="term-log__line term-log__warn">
          ▸ В очереди — ждёт, когда освободится раннер (прогоны идут по одному)
          <span className="term-log__dots" aria-hidden="true" />
        </div>
      )}
      {initializing && (
        <div className="term-log__line term-log__ok">
          ▸ Инициализация: Playwright поднимает браузеры и читает каталог (~40
          сек)
          <span className="term-log__dots" aria-hidden="true" />
        </div>
      )}
      {tests.map((t, i) => (
        <div key={i} className="term-log__line">
          <span className="term-log__seq">
            {String(i + 1).padStart(3, "0")}
          </span>{" "}
          <span className={statusLogClass(t.status)}>
            {statusToken(t.status)}
          </span>{" "}
          {t.project} :: {t.title}
          {t.durationMs > 0 ? `  ·  ${formatDuration(t.durationMs)}` : ""}
        </div>
      ))}
      {summary !== null && (
        <div className={`term-log__line ${statusLogClass(status)}`}>
          {summary}
        </div>
      )}
      {(live || queued) && (
        <div className="term-log__line term-log__cursor" aria-hidden="true">
          <span className="term-log__seq">&gt;</span>{" "}
        </div>
      )}
    </div>
  );
}

/**
 * Живой прогресс прогона — центральный «боевой лог»: крупный счётчик done/total,
 * сегментированный неон-бар и текущий тест со спиннером.
 */
function RunProgressPanel({
  done,
  total,
  currentTitle,
  currentProject,
  currentStep,
}: {
  done: number;
  total: number;
  currentTitle: string | null;
  currentProject: string | null;
  currentStep: string | null;
}): JSX.Element {
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  const filled = Math.round((pct / 100) * PROGRESS_SEGMENTS);
  // Пока total===0, событий прогресса ещё не было — это фаза разогрева Playwright
  // (поднятие браузеров, чтение каталога). Не показываем голое «0/0 0%» без
  // пояснения — иначе читается как «зависло».
  const initializing = total === 0;
  return (
    <div className="run-progress" data-augmented-ui="tl-clip br-clip border">
      <span className="hud-annot">exec.live · 2s</span>
      <div className="run-progress__head">
        <span className="run-progress__big">
          <span className="run-progress__done">{done}</span>
          <span className="run-progress__sep">/</span>
          <span className="run-progress__total">{total}</span>
        </span>
        <span className="run-progress__pct">{pct}%</span>
      </div>
      {initializing && (
        <div className="run-progress__init">
          <span className="spinner" aria-hidden="true" />
          <span>
            Инициализация: Playwright поднимает браузеры и читает каталог
            <span className="term-log__dots" aria-hidden="true" /> обычно ~40
            сек, это нормально
          </span>
        </div>
      )}
      <div
        className="run-progress__segments"
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        {Array.from({ length: PROGRESS_SEGMENTS }).map((_, i) => (
          <span
            key={i}
            className={`run-progress__seg ${i < filled ? "run-progress__seg--on" : ""}`}
          />
        ))}
      </div>
      <div className="run-progress__ascii" aria-hidden="true">
        [<b>{"█".repeat(filled)}</b>
        {"░".repeat(PROGRESS_SEGMENTS - filled)}] {pct}%
      </div>
      {currentTitle !== null && (
        <div className="run-progress__current">
          <span className="spinner" aria-hidden="true" />
          <span>
            Сейчас выполняется: <strong>{currentTitle}</strong>
            {currentProject !== null && (
              <span className="hint"> ({currentProject})</span>
            )}
          </span>
        </div>
      )}
      {currentStep !== null && currentStep !== "" && (
        <div className="run-progress__step">
          <span>
            Шаг: <code>{currentStep}</code>
          </span>
        </div>
      )}
    </div>
  );
}

/** Один кадр живого экрана браузера — приходит в событии `frame` SSE-потока `GET /runs/:seq/live`. */
interface LiveFrame {
  frameNo: number;
  ts: number;
  dataBase64: string;
}

/** Порог троттлинга отправки mousemove в режиме управления (take-control), мс. */
const MOVE_THROTTLE_MS = 60;

/**
 * Именованные клавиши, которые пробрасываем как `key` (а не как печатаемый
 * текст): навигация/управление. Обычные символы уходят через `text`.
 */
const FORWARD_NAMED_KEYS = new Set<string>([
  "Enter",
  "Backspace",
  "Tab",
  "Escape",
  "Delete",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

/** Ограничивает число в [0, 1] (нормализованная координата кадра). */
function clamp01(n: number): number {
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

/**
 * Переводит экранную точку курсора в НОРМАЛИЗОВАННУЮ (0..1) точку внутри
 * отрисованного кадра `<img>`. Учитывает `object-fit: contain`: в
 * полноэкранном режиме кадр может быть с «полосами» по краям, поэтому считаем
 * от реального content-box (по natural-размерам картинки), а не от всего бокса
 * `<img>`. Раннер потом умножит нормализованные координаты на размеры вьюпорта.
 *
 * @param clientX Экранная X курсора (`MouseEvent.clientX`).
 * @param clientY Экранная Y курсора (`MouseEvent.clientY`).
 * @param img Элемент кадра.
 * @returns Точка {x,y} в 0..1 или null, если бокс/картинка ещё не измеримы.
 */
function normalizedPoint(
  clientX: number,
  clientY: number,
  img: HTMLImageElement,
): { x: number; y: number } | null {
  const rect = img.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  let contentW = rect.width;
  let contentH = rect.height;
  let offX = 0;
  let offY = 0;
  if (nw > 0 && nh > 0) {
    const imgAspect = nw / nh;
    const boxAspect = rect.width / rect.height;
    if (boxAspect > imgAspect) {
      // Бокс шире кадра — полосы слева/справа.
      contentH = rect.height;
      contentW = contentH * imgAspect;
      offX = (rect.width - contentW) / 2;
    } else {
      // Бокс выше кадра — полосы сверху/снизу.
      contentW = rect.width;
      contentH = contentW / imgAspect;
      offY = (rect.height - contentH) / 2;
    }
  }
  const px = clientX - rect.left - offX;
  const py = clientY - rect.top - offY;
  return { x: clamp01(px / contentW), y: clamp01(py / contentH) };
}

/**
 * Живой экран браузера. Два режима: «Смотреть» (наблюдение, вариант A —
 * подключается к SSE-потоку кадров `GET /runs/:seq/live` и показывает последний
 * JPEG-кадр в реальном времени) и «Взять управление» (take-control — клики,
 * ввод текста и скролл прямо в трансляции). Секция монтируется только когда
 * `run.live === true` (см. вызывающий код ниже).
 *
 * Контракт потока: `event: frame` → JSON `{frameNo, ts, dataBase64}` (кадр —
 * base64 JPEG); `event: end` → поток закрыт (тест на бэке завершился).
 *
 * Take-control: по событиям на кадре считаем НОРМАЛИЗОВАННЫЕ координаты (0..1
 * от реального размера `<img>`, letterbox-aware) и шлём POST /runs/:seq/input
 * (см. sendLiveInput). Раннер (e2e-фикстура) поллит буфер и применяет команды
 * к CDP-сессии. ОГРАНИЧЕНИЕ: интерактив работает только для Chromium
 * live-прогонов (CDP `Input.dispatch*`); mousemove троттлится, клики/клавиши —
 * сразу. Клавиатура — когда экран в фокусе (клик по нему фокусирует вьюпорт).
 *
 * @param seq Номер прогона (для URL потока).
 * @param status Актуальный статус прогона. Поток открываем ТОЛЬКО когда
 *   "running": в "queued" сервер откажет в подписке (см. control/src/http/api.ts),
 *   а терминальные статусы транслировать нечего. Переход queued→running должен
 *   переоткрыть поток — поэтому status приходит реальным, а не булевым finished
 *   (иначе queued→running не меняло флаг и поток не переоткрывался — cold-start
 *   баг: экран навсегда застревал на «загрузке»).
 */
function LiveScreen({
  seq,
  status,
  currentTitle,
  currentProject,
  videoUrl,
}: {
  seq: number;
  status: RunStatus;
  currentTitle: string | null;
  currentProject: string | null;
  /** Ссылка на видеозапись самого длинного теста прогона — показывается прямо
   *  в блоке после завершения, чтобы не искать «где-то ниже». null — записи нет. */
  videoUrl: string | null;
}): JSX.Element {
  const [frame, setFrame] = useState<LiveFrame | null>(null);
  const [ended, setEnded] = useState(false);
  // Счётчик мягких переподключений: растёт, когда сервер отказал в подписке,
  // т.к. прогон ещё не "running" (гонка cold-start) — заставляет эффект ниже
  // переоткрыть поток, не гася экран (см. onEnd).
  const [reconnectTick, setReconnectTick] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  // Живой прогон — только пока идёт исполнение; терминальные статусы (в т.ч.
  // событие end от сервера через `ended`) гасят экран в «завершено».
  const running = status === "running";
  const finished = status !== "queued" && status !== "running";
  // Режим «Взять управление» (take-control). По умолчанию — наблюдение.
  const [controlMode, setControlMode] = useState(false);
  const viewportRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  // Метка последней отправки mousemove — для троттлинга (см. MOVE_THROTTLE_MS).
  const lastMoveRef = useRef(0);

  useEffect(() => {
    // Поток открываем ТОЛЬКО когда прогон реально идёт (running): в "queued"
    // сервер откажет в подписке, а терминальные статусы транслировать нечего.
    // Зависимость от `running` гарантирует переоткрытие на переходе
    // queued→running (раньше зависели от булева finished, который на этом
    // переходе не менялся — поток не переоткрывался, экран застревал).
    if (!running) return;

    const es = new EventSource(liveStreamUrl(seq));
    let retryTimer: number | undefined;

    const onFrame = (e: Event): void => {
      try {
        const data = JSON.parse((e as MessageEvent<string>).data) as LiveFrame;
        setFrame(data);
      } catch {
        // Битый/неожиданный кадр — пропускаем, ждём следующий, экран не валим.
      }
    };
    const onEnd = (e: Event): void => {
      es.close();
      // Сервер шлёт event:end в двух разных смыслах — различаем по reason:
      //  - ОТКАЗ подписки, пока прогон ещё не "running" (reason со статусом
      //    "queued" либо "run not found", см. control/src/http/api.ts) — это НЕ
      //    конец прогона, а гонка cold-start: НЕ гасим экран, а через паузу
      //    мягко переподключаемся (bump reconnectTick → эффект переоткроет);
      //  - штатное завершение прогона (live/hub.ts шлёт пустой data) либо
      //    реконнект к уже терминальному прогону (reason с терминальным
      //    статусом) — реальный конец: гасим экран, как раньше.
      let notStarted = false;
      try {
        const d = JSON.parse((e as MessageEvent<string>).data) as {
          reason?: string;
        };
        if (
          typeof d.reason === "string" &&
          (d.reason.includes("queued") ||
            d.reason.includes("not found") ||
            d.reason.includes("inactive"))
        ) {
          notStarted = true;
        }
      } catch {
        // Пустой/битый data — трактуем как штатное завершение прогона.
      }
      if (notStarted) {
        retryTimer = window.setTimeout(
          () => setReconnectTick((t) => t + 1),
          1000,
        );
      } else {
        setEnded(true);
      }
    };
    es.addEventListener("frame", onFrame);
    es.addEventListener("end", onEnd);
    // onerror намеренно не обрабатываем — EventSource переподключается сам
    // (дефолтное поведение браузера). Ручное переоткрытие нужно лишь на
    // переходах статуса — это делает зависимость от `running`/reconnectTick
    // ниже; когда прогон дойдёт до терминала, running станет false и cleanup
    // закроет поток, а новый уже не откроется.

    return () => {
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      es.removeEventListener("frame", onFrame);
      es.removeEventListener("end", onEnd);
      es.close();
    };
  }, [seq, running, reconnectTick]);

  // Синхронизация состояния кнопки с реальным fullscreen (Esc/системный выход).
  useEffect(() => {
    const onFs = (): void =>
      setIsFullscreen(document.fullscreenElement !== null);
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  const toggleFullscreen = (): void => {
    const el = viewportRef.current;
    if (el === null) return;
    if (document.fullscreenElement === null) {
      void el.requestFullscreen?.().catch(() => {
        /* fullscreen может быть запрещён политикой — молча игнорируем */
      });
    } else {
      void document.exitFullscreen?.();
    }
  };

  const showDone = finished || ended;
  // Титр текущего действия: пока идёт — текущий тест/шаг, иначе — «завершено».
  const nowLabel =
    currentTitle !== null && currentTitle !== ""
      ? currentTitle
      : "выполняется тест";

  // Управление доступно только пока прогон живой (не завершён). controlMode —
  // выбор пользователя; controlActive — фактическая активность режима.
  const controlActive = controlMode && !showDone;

  // Прогон завершился — принудительно возвращаем режим наблюдения (управлять
  // нечем; заодно чистим UI-состояние тумблера при повторном открытии).
  useEffect(() => {
    if (showDone && controlMode) setControlMode(false);
  }, [showDone, controlMode]);

  /** Отправить команду ввода (fire-and-forget): ошибки сети/сессии — молча. */
  const send = (cmd: LiveInputCommand): void => {
    void sendLiveInput(seq, cmd).catch(() => {
      // Транзиентная ошибка — наблюдение важнее, экран не трогаем.
    });
  };

  /** Движение мыши над кадром → команда move (троттлинг). */
  const onImgMouseMove = (e: MouseEvent<HTMLImageElement>): void => {
    if (!controlActive) return;
    const now = Date.now();
    if (now - lastMoveRef.current < MOVE_THROTTLE_MS) return;
    lastMoveRef.current = now;
    const img = imgRef.current;
    if (img === null) return;
    const p = normalizedPoint(e.clientX, e.clientY, img);
    if (p === null) return;
    send({ type: "mouse", action: "move", x: p.x, y: p.y });
  };

  /** Клик по кадру → команда click + фокус на вьюпорт (чтобы пошла клавиатура). */
  const onImgClick = (e: MouseEvent<HTMLImageElement>): void => {
    if (!controlActive) return;
    const img = imgRef.current;
    if (img === null) return;
    const p = normalizedPoint(e.clientX, e.clientY, img);
    if (p === null) return;
    send({ type: "mouse", action: "click", x: p.x, y: p.y });
    viewportRef.current?.focus();
  };

  // Скролл (колесо) и клавиатура — нативные слушатели: wheel с passive:false
  // (нужен preventDefault, иначе прокрутится страница), keydown ловим при
  // фокусе на вьюпорте. Активны только в режиме управления.
  useEffect(() => {
    if (!controlActive) return;
    const viewport = viewportRef.current;
    if (viewport === null) return;

    const onWheel = (e: WheelEvent): void => {
      const img = imgRef.current;
      if (img === null) return;
      const p = normalizedPoint(e.clientX, e.clientY, img);
      if (p === null) return;
      e.preventDefault();
      send({
        type: "scroll",
        x: p.x,
        y: p.y,
        deltaY: e.deltaY,
        deltaX: e.deltaX,
      });
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      // Комбинации с Ctrl/Meta/Alt не перехватываем — оставляем браузеру
      // (обновление, devtools, копирование и прочие шорткаты).
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key.length === 1) {
        e.preventDefault();
        send({ type: "key", text: e.key });
      } else if (FORWARD_NAMED_KEYS.has(e.key)) {
        e.preventDefault();
        send({ type: "key", key: e.key });
      }
      // Прочие (F5, функциональные) — не трогаем.
    };

    viewport.addEventListener("wheel", onWheel, { passive: false });
    viewport.addEventListener("keydown", onKeyDown);
    return () => {
      viewport.removeEventListener("wheel", onWheel);
      viewport.removeEventListener("keydown", onKeyDown);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controlActive, seq]);

  return (
    <section
      className="panel-block live-screen"
      data-augmented-ui="tl-clip br-clip border"
    >
      <div className="panel-block__header">
        <h2>👁 Живой экран</h2>
        <div
          style={{
            display: "flex",
            gap: "8px",
            alignItems: "center",
            flexWrap: "wrap",
          }}
        >
          {!showDone && (
            <div
              className="filter-tabs"
              role="group"
              aria-label="Режим живого экрана"
            >
              <button
                type="button"
                className={
                  !controlMode ? "filter-tab filter-tab--active" : "filter-tab"
                }
                onClick={() => setControlMode(false)}
                title="Только наблюдение (по умолчанию)"
              >
                👁 Смотреть
              </button>
              <button
                type="button"
                className={
                  controlMode ? "filter-tab filter-tab--active" : "filter-tab"
                }
                onClick={() => {
                  setControlMode(true);
                  // Фокус на вьюпорт — чтобы сразу заработала клавиатура.
                  requestAnimationFrame(() => viewportRef.current?.focus());
                }}
                title="Кликать и печатать прямо в трансляции браузера (только Chromium)"
              >
                🕹 Взять управление
              </button>
            </div>
          )}
          <button
            type="button"
            className="live-screen__fs-btn"
            onClick={toggleFullscreen}
            title={
              isFullscreen
                ? "Выйти из полноэкранного режима (Esc)"
                : "Развернуть на весь экран"
            }
          >
            {isFullscreen ? "⇲ Свернуть" : "⛶ Во весь экран"}
          </button>
        </div>
      </div>

      {/* Заметный титр текущего действия — «один взгляд, живёт или нет». */}
      <div
        className={`live-screen__status ${showDone ? "live-screen__status--done" : ""}`}
      >
        {showDone ? (
          <span className="live-screen__now">
            ■ завершено — запись самого длинного теста прогона (не весь прогон)
          </span>
        ) : (
          <>
            <span className="live-screen__now">
              ▸ сейчас: <strong>{nowLabel}</strong>
              {currentProject !== null && (
                <span className="hint"> ({currentProject})</span>
              )}
            </span>
            <span className="live-screen__live" aria-live="polite">
              <span className="live-screen__badge-dot" aria-hidden="true" />
              {controlActive ? "УПРАВЛЕНИЕ" : "LIVE"}
              {frame !== null && (
                <span className="live-screen__frame">
                  {" "}
                  · кадр {frame.frameNo}
                </span>
              )}
            </span>
          </>
        )}
      </div>

      {/* Подсказка в режиме управления — «наведи и кликай прямо здесь». */}
      {controlActive && (
        <div
          style={{
            marginTop: "8px",
            padding: "8px 12px",
            border:
              "1px solid color-mix(in srgb, var(--accent) 45%, transparent)",
            borderRadius: "4px",
            background: "color-mix(in srgb, var(--accent) 8%, transparent)",
            fontSize: "13px",
            color: "var(--text)",
          }}
        >
          🕹 <strong>Управление включено.</strong> Наводи, кликай и печатай прямо
          в экране ниже. Клавиатура работает, когда экран в фокусе (кликни по
          нему). Скролл — колесом мыши. Работает только для Chromium-прогонов.
        </div>
      )}

      <div
        className="live-screen__viewport"
        ref={viewportRef}
        tabIndex={controlActive ? 0 : -1}
        aria-label={
          controlActive
            ? "Живой экран — режим управления: кликай и печатай прямо здесь"
            : undefined
        }
        style={
          controlActive
            ? {
                cursor: "crosshair",
                outline: "2px solid var(--accent)",
                outlineOffset: "-2px",
              }
            : undefined
        }
      >
        {!showDone && frame === null && (
          <div className="live-screen__placeholder">
            <span className="spinner" aria-hidden="true" />
            <span>▸ Подключаюсь к экрану браузера…</span>
          </div>
        )}
        {!showDone && frame !== null && (
          <img
            ref={imgRef}
            className="live-screen__img"
            src={`data:image/jpeg;base64,${frame.dataBase64}`}
            alt="Живой экран браузера во время теста"
            draggable={false}
            onMouseMove={controlActive ? onImgMouseMove : undefined}
            onClick={controlActive ? onImgClick : undefined}
            style={controlActive ? { cursor: "crosshair" } : undefined}
          />
        )}
        {showDone && videoUrl !== null && (
          <video
            className="live-screen__img"
            src={videoUrl}
            controls
            autoPlay
            muted
            playsInline
          />
        )}
        {showDone && videoUrl === null && (
          <div className="live-screen__done">
            <span>
              Прогон завершён. Запись появится здесь, как только будет готова —
              обнови страницу.
            </span>
          </div>
        )}
      </div>
      <p className="hint live-screen__foot">
        Экран браузера в реальном времени во время теста. «Взять управление» —
        кликать и печатать прямо в трансляции (только Chromium-прогоны).
      </p>
    </section>
  );
}

/** Страница деталки прогона: шапка со статистикой + живой прогресс + фильтр/группировка тестов. */
export function RunDetailSection({
  seq,
  navigate,
}: {
  seq: number;
  navigate: (route: Route) => void;
}): JSX.Element {
  // Пока прогон реально выполняется — опрос каждые 2с (см. п.2 ТЗ). До первого
  // ответа и пока прогон в очереди — умеренный опрос (3с), чтобы не пропустить
  // старт. После завершения — опрос не нужен вовсе (0 = выключен).
  const [pollMs, setPollMs] = useState(3000);
  const { data, error, loading, refresh, updatedAt } = useFetch(
    (signal) => getRun(seq, signal),
    {
      intervalMs: pollMs,
      deps: [seq],
    },
  );

  // Каталог для «голов» сценариев в раскрытых строках тестов (маппинг по scenarioId).
  // Меняется редко — тянем раз и держим (без polling).
  const catalogQuery = useFetch((signal) => getCatalog(signal), {});

  // Активный проект — «цель» прогона показываем по реальной цели проекта
  // (задача #47), а не по захардкоженной под один продукт карте. Недоступность
  // (404/501) не страшна — resolveTargetHost сам откатится на targetHost(env).
  const activeProjectQuery = useFetch((signal) => getActiveProject(signal), {
    intervalMs: 30000,
  });
  const activeProject = activeProjectQuery.data?.project ?? null;
  const activeTarget = activeProjectQuery.data?.target ?? null;
  const scenarioById = useMemo(() => {
    const map = new Map<string, ScenarioMeta>();
    for (const s of catalogQuery.data?.scenarios ?? []) map.set(s.id, s);
    for (const s of data?.run.snapshot?.scenarios ?? []) {
      map.set(s.id, {
        id: s.id,
        title: s.title,
        description: s.description ?? "",
        kind:
          s.kind === "custom" ||
          s.kind === "manual" ||
          s.kind === "semi" ||
          s.kind === "auto"
            ? s.kind
            : "auto",
        suites: [],
        platforms: [],
        requires: [],
        envPolicy: {},
        checks: s.checks ?? [],
        override: null,
        ...(s.steps ? { steps: s.steps } : {}),
        ...(s.sourceFile ? { sourceFile: s.sourceFile } : {}),
      });
    }
    return map;
  }, [catalogQuery.data, data?.run.snapshot]);

  // Импортированные тесты не являются сценариями Каталога. Источник берём из
  // immutable данных именно этого прогона, а не из активного сейчас проекта:
  // после подключения другой версии или переключения проекта история остаётся
  // объяснимой.
  const importedTestSource = useMemo(
    () => importedTestSourceForRun(data?.run),
    [data?.run],
  );
  const inventoryQuery = useFetch(
    (signal) =>
      importedTestSource === undefined
        ? Promise.resolve(null)
        : getTestPackInventory(
            importedTestSource.id,
            importedTestSource.version,
            signal,
          ),
    { deps: [importedTestSource?.id, importedTestSource?.version] },
  );
  const acceptanceTestByRunKey = useMemo(() => {
    const map = new Map<string, AcceptanceTest>();
    for (const item of inventoryQuery.data?.tests ?? []) {
      // Playwright JSON reports project + leaf title, exactly as inventory does.
      map.set(`${item.project}\u0000${item.title}`, item);
    }
    return map;
  }, [inventoryQuery.data]);

  const status = data?.run.status;
  useEffect(() => {
    const desired =
      status === "running"
        ? 2000
        : status === "queued" || status === undefined
          ? 3000
          : 0;
    setPollMs(desired);
  }, [status]);

  const [stopping, setStopping] = useState(false);
  const [repeating, setRepeating] = useState(false);
  const [rerunningFailed, setRerunningFailed] = useState(false);
  const matrixRepeatBlocked = (data?.run.platforms ?? "") !== "";
  const matrixRepeatWarning =
    "В этом историческом прогоне сохранена матрица платформ. Повтор не поддерживается: создайте новый прогон с одним профилем браузера на странице «Прогоны».";
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [view, setView] = useState<DetailView>("overview");

  const onStop = async (): Promise<void> => {
    setStopping(true);
    try {
      await stopRun(seq);
      pushSuccessToast(`Прогон #${seq} остановлен`);
      refresh();
    } catch (err) {
      pushErrorToast(
        `Не удалось остановить: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setStopping(false);
    }
  };

  /** Повторить прогон с тем же launch-context, а не только suite/env. */
  const onRepeat = async (): Promise<void> => {
    if (data === null) return;
    if (matrixRepeatBlocked) {
      pushErrorToast(matrixRepeatWarning);
      return;
    }
    const original = data.run;
    const liveTarget =
      original.executionContext?.target.riskClass === "live" ||
      (original.executionContext?.target.riskClass === undefined &&
        (original.executionContext?.target.env ?? original.env) === "prod");
    if (liveTarget) {
      const ok = await confirmDialog({
        title: "Повтор на живом сайте",
        message: `Повтор будет запущен на ${original.executionContext?.target.webUrl ?? original.env}. Продолжить?`,
        confirmLabel: "Подтвердить повтор",
        cancelLabel: "Отмена",
        danger: true,
      });
      if (!ok) return;
    }
    setRepeating(true);
    try {
      const run = data.run;
      const body: Parameters<typeof createRun>[0] = {
        env: run.env,
        ...(run.executionContext
          ? { targetId: run.executionContext.targetId }
          : {}),
        ...(liveTarget ? { safetyMode: "confirmed" as const } : {}),
        actor: "panel",
        live: run.live,
        accountId: run.accountId,
        role: run.accountRole,
        sessionName: run.sessionName,
        browserState: run.browserState,
        browserProfile: run.browserProfile,
      };
      if (run.scenarios !== undefined && run.scenarios.length > 0) {
        body.scenarios = run.scenarios;
      } else {
        body.suite = run.suite;
      }
      const res = await createRun(body);
      pushSuccessToast(
        `Прогон #${res.seq} поставлен в очередь (повтор #${seq}) — открыть →`,
        () => navigate({ name: "run-detail", seq: res.seq }),
      );
    } catch (err) {
      pushErrorToast(
        `Не удалось повторить прогон: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setRepeating(false);
    }
  };

  const perTest = data?.run.perTest ?? [];
  const progress = data?.run.progress ?? null;

  // ── ИИ-диагнозы падений (bulk, авто-показ) ──────────────────────────────────
  // Читаем ВСЕ уже посчитанные диагнозы прогона одним запросом (вместо N
  // точечных POST /ai/diagnose по каждому упавшему тесту) — control-plane сам
  // генерит их на падении прогона и кладёт в кэш. Лёгкий опрос — только пока
  // есть упавшие тесты без диагноза (авто-триггер бэка мог не успеть); как
  // только все упавшие тесты обзавелись диагнозом (или упавших нет), опрос сам
  // выключается.
  const [diagnosesPollMs, setDiagnosesPollMs] = useState(0);
  const diagnosesQuery = useFetch((signal) => getRunDiagnoses(seq, signal), {
    intervalMs: diagnosesPollMs,
    deps: [seq],
  });
  const diagnosesById = useMemo(() => {
    const map = new Map<string, AiDiagnosisEntry>();
    for (const d of diagnosesQuery.data?.diagnoses ?? []) map.set(d.testId, d);
    return map;
  }, [diagnosesQuery.data]);
  // «Готов» — bulk-запрос хотя бы раз ответил (успехом или ошибкой): не
  // показываем «ИИ ещё не проанализировал» во время самой первой загрузки.
  const diagnosesReady =
    diagnosesQuery.data !== null || diagnosesQuery.error !== null;
  useEffect(() => {
    const terminal =
      status === "passed" ||
      status === "failed" ||
      status === "stopped" ||
      status === "error";
    const missing =
      terminal &&
      perTest.some(
        (t) =>
          classifyStatus(t.status) === "fail" && !diagnosesById.has(testKey(t)),
      );
    setDiagnosesPollMs(missing ? 4000 : 0);
  }, [status, perTest, diagnosesById]);

  /**
   * Сервисы, «связанные» со сценариями этого прогона (ScenarioMeta.relatedServices,
   * см. каталог) — предзаполняют список сервисов на вкладке «Логи сервера»
   * (см. ServerLogsTab), чтобы не гадать, какие сервисы смотреть при падении.
   * Пусто, если ни у одного теста прогона нет «головы» в каталоге с этим полем
   * (кастомные/ручные сценарии, старые прогоны без scenarioId).
   */
  const relatedServicesForRun = useMemo(() => {
    const set = new Set<string>();
    for (const t of perTest) {
      if (
        t.scenarioId === undefined ||
        t.scenarioId === null ||
        t.scenarioId === ""
      )
        continue;
      const scenario = scenarioById.get(t.scenarioId);
      for (const svc of scenario?.relatedServices ?? []) set.add(svc);
    }
    return Array.from(set);
  }, [perTest, scenarioById]);

  /** Id упавших тестов, у которых есть scenarioId (только такие можно перезапустить точечно). */
  const failedScenarioIds = useMemo(() => {
    const ids = new Set<string>();
    for (const t of perTest) {
      if (
        classifyStatus(t.status) === "fail" &&
        t.scenarioId !== undefined &&
        t.scenarioId !== null &&
        t.scenarioId !== ""
      ) {
        ids.add(t.scenarioId);
      }
    }
    return Array.from(ids);
  }, [perTest]);

  /** Запустить заново только упавшие тесты (у которых есть scenarioId в каталоге). */
  const onRerunFailed = async (): Promise<void> => {
    if (data === null || failedScenarioIds.length === 0) return;
    if (matrixRepeatBlocked) {
      pushErrorToast(matrixRepeatWarning);
      return;
    }
    const run = data.run;
    const liveTarget =
      run.executionContext?.target.riskClass === "live" ||
      (run.executionContext?.target.riskClass === undefined &&
        (run.executionContext?.target.env ?? run.env) === "prod");
    if (liveTarget) {
      const ok = await confirmDialog({
        title: "Повтор упавших на живом сайте",
        message: `Упавшие тесты будут запущены на ${run.executionContext?.target.webUrl ?? run.env}. Продолжить?`,
        confirmLabel: "Подтвердить запуск",
        cancelLabel: "Отмена",
        danger: true,
      });
      if (!ok) return;
    }
    setRerunningFailed(true);
    try {
      const res = await createRun({
        env: run.env,
        ...(run.executionContext
          ? { targetId: run.executionContext.targetId }
          : {}),
        ...(liveTarget ? { safetyMode: "confirmed" as const } : {}),
        scenarios: failedScenarioIds,
        actor: "panel",
        live: run.live,
        accountId: run.accountId,
        role: run.accountRole,
        sessionName: run.sessionName,
        browserState: run.browserState,
        browserProfile: run.browserProfile,
      });
      pushSuccessToast(
        `Прогон #${res.seq} (${failedScenarioIds.length} упавших) поставлен в очередь — открыть →`,
        () => navigate({ name: "run-detail", seq: res.seq }),
      );
    } catch (err) {
      pushErrorToast(
        `Не удалось перезапустить упавшие: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setRerunningFailed(false);
    }
  };

  // Индексы строк, добавленных с прошлого рендера (для подсветки живой ленты).
  // resetKey=seq — при переходе на другой прогон базовая линия сбрасывается,
  // не подсвечивая уже имевшиеся строки как "новые".
  const newIndices = useGrowthHighlight(perTest.length, seq);

  const indexedTests: IndexedTest[] = useMemo(
    () => perTest.map((test, idx) => ({ test, idx })),
    [perTest],
  );

  const filtered = useMemo(() => {
    if (filter === "all") return indexedTests;
    if (filter === "failed")
      return indexedTests.filter(
        ({ test }) => classifyStatus(test.status) === "fail",
      );
    return indexedTests.filter(
      ({ test }) => classifyStatus(test.status) === "skip",
    );
  }, [indexedTests, filter]);

  const grouped = useMemo(() => {
    const map = new Map<string, IndexedTest[]>();
    for (const item of filtered) {
      const list = map.get(item.test.project) ?? [];
      list.push(item);
      map.set(item.test.project, list);
    }
    return Array.from(map.entries());
  }, [filtered]);

  const maxMs = useMemo(
    () => filtered.reduce((m, { test }) => Math.max(m, test.durationMs), 0),
    [filtered],
  );

  const failedCount = perTest.filter(
    (t) => classifyStatus(t.status) === "fail",
  ).length;
  const skippedCount = perTest.filter(
    (t) => classifyStatus(t.status) === "skip",
  ).length;

  // Финальная строка-итог для терминального лога (терминальные статусы) — чтобы
  // лог заканчивался человеческим резюме, а не обрывался на последнем тесте.
  const finalSummary = useMemo((): string | null => {
    if (data === null) return null;
    const st = data.run.status;
    const stats = data.run.stats;
    if (
      stats === undefined ||
      (st !== "passed" && st !== "failed" && st !== "stopped")
    )
      return null;
    const totalTests =
      stats.passed + stats.failed + stats.skipped + stats.flaky;
    const dur = formatDuration(runDurationMs(data.run));
    if (st === "passed")
      return `■ Прогон завершён успешно: ${stats.passed}/${totalTests} прошли за ${dur}`;
    if (st === "failed")
      return `■ Прогон завершён: ${stats.passed}/${totalTests} прошли, ${stats.failed} упали за ${dur}`;
    return `■ Прогон остановлен: успели пройти ${stats.passed}/${totalTests} за ${dur}`;
  }, [data]);

  return (
    <div className="page">
      <button
        className="link-button"
        onClick={() => navigate({ name: "dashboard" })}
      >
        ← к списку прогонов
      </button>

      {error !== null && <ApiErrorBanner error={error} />}
      {loading && data === null && <SkeletonRows rows={4} cols={4} />}

      {data !== null && (
        <>
          <section
            className="panel-block"
            data-augmented-ui="tl-clip br-clip border"
          >
            <div className="panel-block__header">
              <h2>
                Прогон #{data.run.seq} · {describeRunWhat(data.run)} ·{" "}
                {data.run.env} · {formatDateTime(data.run.createdAt)}
              </h2>
              <span className="run-detail__head-meta">
                {(data.run.status === "running" ||
                  data.run.status === "queued") && (
                  <LiveDot
                    updatedAt={updatedAt}
                    intervalMs={pollMs > 0 ? pollMs : undefined}
                    stalled={error !== null}
                  />
                )}
                <StatusBadge status={data.run.status} />
              </span>
            </div>
            <div className="run-target hint">
              цель:{" "}
              <strong>
                {resolveTargetHost(activeProject, activeTarget, data.run.env)}
              </strong>{" "}
              · {data.run.env}
            </div>
            <dl className="stat-grid">
              <div>
                <dt>Passed</dt>
                <dd className="num--ok">{data.run.stats?.passed ?? "—"}</dd>
              </div>
              <div>
                <dt>Failed</dt>
                <dd className="num--err">{data.run.stats?.failed ?? "—"}</dd>
              </div>
              <div>
                <dt>Skipped</dt>
                <dd className="num--muted">{data.run.stats?.skipped ?? "—"}</dd>
              </div>
              <div>
                <dt>Flaky</dt>
                <dd className="num--warn">{data.run.stats?.flaky ?? "—"}</dd>
              </div>
              <div>
                <dt>Длительность</dt>
                <dd>{formatDuration(runDurationMs(data.run))}</dd>
              </div>
              <div>
                <dt>Создан</dt>
                <dd>{formatDateTime(data.run.createdAt)}</dd>
              </div>
            </dl>

            {data.run.status === "queued" && (
              <div
                className="run-progress run-progress--queued"
                data-augmented-ui="tl-clip br-clip border"
              >
                <div className="run-progress__phase">
                  <span className="spinner" aria-hidden="true" />
                  <span>
                    <strong>В очереди</strong> — прогон ждёт, когда освободится
                    раннер (прогоны идут по одному). Старт — автоматически.
                  </span>
                </div>
                <BlockMeter />
              </div>
            )}

            {data.run.status === "running" && (
              <RunProgressPanel
                done={progress?.done ?? perTest.length}
                total={progress?.total ?? 0}
                currentTitle={progress?.current?.title ?? null}
                currentProject={progress?.current?.project ?? null}
                currentStep={progress?.currentStep ?? null}
              />
            )}

            {(data.run.status === "running" ||
              data.run.status === "queued" ||
              (perTest.length > 0 &&
                (data.run.status === "passed" ||
                  data.run.status === "failed" ||
                  data.run.status === "stopped"))) && (
              <TerminalLog
                tests={perTest}
                status={data.run.status}
                summary={finalSummary}
              />
            )}

            {data.run.errorMessage !== undefined && (
              <div className="banner banner--error">
                Ошибка раннера: {data.run.errorMessage}
              </div>
            )}

            {matrixRepeatBlocked && (
              <div className="banner banner--info" role="status">
                {matrixRepeatWarning}
              </div>
            )}
            <div className="actions">
              {data.run.status === "running" && (
                <button onClick={() => void onStop()} disabled={stopping}>
                  {stopping ? "Останавливаю…" : "Стоп"}
                </button>
              )}
              <button
                onClick={() => void onRepeat()}
                disabled={repeating || matrixRepeatBlocked}
                title={matrixRepeatBlocked ? matrixRepeatWarning : undefined}
              >
                {repeating ? "Повторяю…" : "↻ Повторить прогон"}
              </button>
              <button
                onClick={() => void onRerunFailed()}
                disabled={
                  rerunningFailed ||
                  failedScenarioIds.length === 0 ||
                  matrixRepeatBlocked
                }
                title={
                  matrixRepeatBlocked
                    ? matrixRepeatWarning
                    : failedScenarioIds.length === 0
                      ? "Нет упавших тестов с известным scenarioId для точечного перезапуска"
                      : undefined
                }
              >
                {rerunningFailed
                  ? "Запускаю…"
                  : `▶ Запустить только упавшие (${failedScenarioIds.length})`}
              </button>
              {data.run.artifactsPath !== undefined && (
                <>
                  <a
                    href={htmlReportUrl(data.run.seq)}
                    target="_blank"
                    rel="noreferrer"
                    className="link-button"
                  >
                    HTML-отчёт ↗
                  </a>
                </>
              )}
            </div>
          </section>

          {data.run.live === true && (
            <LiveScreen
              seq={data.run.seq}
              status={data.run.status}
              currentTitle={progress?.current?.title ?? null}
              currentProject={progress?.current?.project ?? null}
              videoUrl={(() => {
                // Видеозапись самого ДЛИННОГО теста прогона. Раньше брали первый
                // попавшийся video-артефакт, но в live-прогоне стадия схлопнута в
                // один прогон с несколькими тестами, у каждого свой .webm; первым
                // часто идёт короткий тест (~2с) — и показывалась именно его запись
                // вместо основной. Выбираем тест с максимальным durationMs среди
                // всех, у кого запись есть; если записи нет ни у кого — null.
                let best: { url: string; durationMs: number } | null = null;
                for (const t of perTest) {
                  const v = (t.attachments ?? []).find(
                    (a) => a.kind === "video",
                  );
                  if (v === undefined) continue;
                  if (best === null || t.durationMs > best.durationMs) {
                    best = {
                      url: artifactUrl(v.path),
                      durationMs: t.durationMs,
                    };
                  }
                }
                return best?.url ?? null;
              })()}
            />
          )}

          <section
            className="panel-block"
            data-augmented-ui="tl-clip br-clip border"
          >
            <div className="panel-block__header">
              <h2>{DETAIL_VIEW_TITLE[view]}</h2>
              <div
                className="filter-tabs"
                role="group"
                aria-label="Вид деталки прогона"
              >
                {DETAIL_TABS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className={
                      view === t.id
                        ? "filter-tab filter-tab--active"
                        : "filter-tab"
                    }
                    onClick={() => setView(t.id)}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              {view === "overview" && (
                <div className="filter-tabs">
                  <button
                    className={
                      filter === "all"
                        ? "filter-tab filter-tab--active"
                        : "filter-tab"
                    }
                    onClick={() => setFilter("all")}
                  >
                    Все ({perTest.length})
                  </button>
                  <button
                    className={
                      filter === "failed"
                        ? "filter-tab filter-tab--active"
                        : "filter-tab"
                    }
                    onClick={() => setFilter("failed")}
                  >
                    Упавшие ({failedCount})
                  </button>
                  <button
                    className={
                      filter === "skipped"
                        ? "filter-tab filter-tab--active"
                        : "filter-tab"
                    }
                    onClick={() => setFilter("skipped")}
                  >
                    Скипнутые ({skippedCount})
                  </button>
                </div>
              )}
            </div>

            {/* «Шаги» — существующий журнал шагов, содержимое не менялось (см. RunLiveLog),
                только переехал под вкладку в общей раскладке (задача #19). */}
            {view === "step" && (
              <RunLiveLog seq={data.run.seq} status={data.run.status} />
            )}

            {/* Браузерная наблюдаемость (задача #19) — лениво монтируется только для
                активной вкладки, чтобы не тянуть все 3 канала впрок (см. BrowserEventsTab). */}
            {view === "console" && (
              <BrowserEventsTab
                seq={data.run.seq}
                status={data.run.status}
                channel="console"
              />
            )}
            {view === "network" && (
              <BrowserEventsTab
                seq={data.run.seq}
                status={data.run.status}
                channel="network"
              />
            )}
            {view === "sse" && (
              <BrowserEventsTab
                seq={data.run.seq}
                status={data.run.status}
                channel="sse"
              />
            )}

            {/* Серверные логи (Grafana/Loki, задача #19) — env берём из самого прогона,
                сервисы предзаполняем relatedServices сценариев прогона (см. выше). */}
            {view === "serverLogs" && (
              <ServerLogsTab
                env={data.run.env}
                defaultServices={relatedServicesForRun}
              />
            )}

            {view === "overview" && perTest.length === 0 && (
              <div className="empty-state">
                <div className="empty-state__title">
                  {data.run.status === "queued"
                    ? "▸ Прогон в очереди"
                    : data.run.status === "running"
                      ? "▸ Идёт инициализация"
                      : "▸ Результатов тестов нет"}
                </div>
                <div className="empty-state__hint">
                  {data.run.status === "queued"
                    ? "Тесты появятся здесь, как только раннер возьмёт прогон в работу."
                    : data.run.status === "running"
                      ? "Playwright ещё поднимает браузеры — первые строки появятся через ~40 сек."
                      : "Раннер не отдал ни одного результата (возможно, прогон упал на старте — см. блок ошибки выше)."}
                </div>
              </div>
            )}
            {view === "overview" &&
              perTest.length > 0 &&
              filtered.length === 0 && (
                <div className="empty-state">
                  <div className="empty-state__title">
                    ▸ Под фильтр ничего не попало
                  </div>
                  <div className="empty-state__hint">
                    Переключи фильтр на «Все», чтобы увидеть весь список тестов.
                  </div>
                </div>
              )}

            {view === "overview" &&
              grouped.map(([project, tests]) => (
                <div key={project} className="test-group">
                  <div className="test-group__header">{project}</div>
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>Тест</th>
                          <th>Статус</th>
                          <th>Длительность</th>
                          <th></th>
                        </tr>
                      </thead>
                      <tbody>
                        {tests.map(({ test, idx }) => (
                          <TestRow
                            key={`${test.scenarioId ?? "?"}-${idx}`}
                            test={test}
                            runSeq={data.run.seq}
                            maxMs={maxMs}
                            isNew={newIndices.has(idx)}
                            scenario={
                              test.scenarioId !== undefined &&
                              test.scenarioId !== null
                                ? scenarioById.get(test.scenarioId)
                                : undefined
                            }
                            acceptanceTest={acceptanceTestByRunKey.get(
                              `${test.project}\u0000${test.title}`,
                            )}
                            diagnosisEntry={diagnosesById.get(testKey(test))}
                            diagnosesReady={diagnosesReady}
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
          </section>
        </>
      )}
    </div>
  );
}
