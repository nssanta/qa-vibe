import { useEffect, useRef, useState } from "react";
import { getHitlPending, getRuns } from "./api";
import { ConfirmHost } from "./components/ConfirmModal";
import { HudBar } from "./components/HudBar";
import { Sidebar } from "./components/Sidebar";
import {
  pushErrorToast,
  pushSuccessToast,
  ToastHost,
} from "./components/Toast";
import { Tour } from "./components/Tour";
import { formatDuration, runDurationMs } from "./format";
import {
  routeToHash,
  useFetch,
  useHashRoute,
  useHotkeys,
  useTheme,
} from "./hooks";
import { runsHealth } from "./runStats";
import type { RunDoc, RunStatus } from "./types";
import { DashboardSection } from "./sections/DashboardSection";
import { RunDetailSection } from "./sections/RunDetailSection";
import { CatalogSection } from "./sections/CatalogSection";
import { CreateSection } from "./sections/CreateSection";
import { TrendsSection } from "./sections/TrendsSection";
import { HitlSection } from "./sections/HitlSection";
import { HelpSection } from "./sections/HelpSection";
import { AccountsSection } from "./sections/AccountsSection";
import { AnalyticsSection } from "./sections/AnalyticsSection";
import { SchedulesSection } from "./sections/SchedulesSection";
import { ProjectsSection } from "./sections/ProjectsSection";
import { TemplateGallerySection } from "./sections/TemplateGallerySection";
import { LlmSettingsSection } from "./sections/LlmSettingsSection";

/** Флаг «онбординг-тур уже показывали» — чтобы не открывать его при каждом входе. */
const TOUR_DONE_KEY = "qa-panel-tour-done";

/** Русские подписи статуса для заголовка вкладки браузера. */
const STATUS_TITLE_EMOJI: Record<string, string> = {
  passed: "✅",
  failed: "❌",
  running: "🔄",
  queued: "⏳",
  stopped: "⏹",
  error: "⚠️",
};

/** Терминальные статусы прогона — те, на переход в которые показываем тост. */
const TERMINAL_STATUSES: ReadonlySet<RunStatus> = new Set<RunStatus>([
  "passed",
  "failed",
  "error",
  "stopped",
]);

/**
 * Показать тост о ВНОВЬ завершившемся прогоне: passed — зелёный (с длительностью),
 * прочие терминальные (failed/error/stopped) — красный. Клик по тосту открывает
 * деталку прогона (через hash-роутер — routeToHash, без зависимости от навигации).
 *
 * @param run Завершившийся прогон (уже в терминальном статусе).
 */
function notifyRunFinished(run: RunDoc): void {
  const openRun = (): void => {
    window.location.hash = routeToHash({ name: "run-detail", seq: run.seq });
  };
  if (run.status === "passed") {
    pushSuccessToast(
      `#${run.seq} passed за ${formatDuration(runDurationMs(run))}`,
      openRun,
    );
    return;
  }
  const label =
    run.status === "failed"
      ? `#${run.seq} FAILED`
      : run.status === "error"
        ? `#${run.seq} — ошибка прогона`
        : `#${run.seq} остановлен`;
  pushErrorToast(label, openRun);
}

/** Корневой компонент панели: сайдбар + текущий раздел по hash-маршруту. */
export function App(): JSX.Element {
  const [route, navigate] = useHashRoute();
  const [theme, setTheme] = useTheme();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const routeKey = routeToHash(route);
  const previousRoute = useRef(routeKey);
  useEffect(() => {
    if (previousRoute.current === routeKey) return;
    previousRoute.current = routeKey;
    setMobileNavOpen(false);
    window.scrollTo({ top: 0 });
    mainRef.current?.focus({ preventScroll: true });
  }, [routeKey]);
  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setMobileNavOpen(false);
        menuButtonRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobileNavOpen]);
  useHotkeys(navigate);

  // Offer onboarding inline so first visits and deep links stay usable.
  const [tourOpen, setTourOpen] = useState(false);
  const [showWelcome, setShowWelcome] = useState(() => {
    try {
      return window.localStorage.getItem(TOUR_DONE_KEY) === null;
    } catch {
      return false;
    }
  });

  const startTour = (): void => {
    navigate({ name: "dashboard" });
    setTourOpen(true);
  };

  const closeTour = (): void => {
    setTourOpen(false);
    setShowWelcome(false);
    try {
      window.localStorage.setItem(TOUR_DONE_KEY, "1");
    } catch {
      /* игнорируем недоступность localStorage */
    }
  };

  // Лёгкий фоновый опрос последних прогонов — бейдж в заголовке вкладки (первый
  // в списке — самый свежий) + ambient-индикатор здоровья тестов в HUD (см.
  // HudBar, runsHealth в runStats.ts). Один запрос на оба потребителя.
  const HUD_HEALTH_WINDOW = 10;
  const lastRun = useFetch((signal) => getRuns(HUD_HEALTH_WINDOW, signal), {
    intervalMs: 15000,
  });
  const health = runsHealth(lastRun.data?.runs ?? [], HUD_HEALTH_WINDOW);

  // Тосты о завершении прогонов (#36): `lastRun` — единственная всегда
  // смонтированная точка поллинга прогонов, поэтому уведомления работают на
  // любой странице панели. Между опросами сравниваем статус каждого прогона со
  // снапшотом прошлого опроса и уведомляем ТОЛЬКО о реальном переходе
  // не-терминальный → терминальный. Первый снапшот только фиксируем (не шумим о
  // ранее завершённых прогонах при первой загрузке / после смены проекта-env).
  const runStatusSnapshot = useRef<Map<number, RunStatus> | null>(null);
  useEffect(() => {
    const runs = lastRun.data?.runs;
    if (runs === undefined) {
      runStatusSnapshot.current = null;
      return;
    }
    const prev = runStatusSnapshot.current;
    const next = new Map<number, RunStatus>();
    for (const r of runs) next.set(r.seq, r.status);
    if (prev !== null) {
      for (const r of runs) {
        if (!TERMINAL_STATUSES.has(r.status)) continue;
        const before = prev.get(r.seq);
        // Уведомляем, только если прогон РАНЬШЕ был виден не-терминальным.
        // before === undefined (впервые увиден уже завершённым — напр. подгрузка
        // старого в окно) и уже-терминальный before пропускаем — иначе спам.
        if (before === undefined || TERMINAL_STATUSES.has(before)) continue;
        notifyRunFinished(r);
      }
    }
    runStatusSnapshot.current = next;
  }, [lastRun.data]);

  // Фоновый счётчик ожидающих HITL-запросов — для бейджа в навигации (показываем
  // ТОЛЬКО когда есть ожидающие). Модуль может быть не подключён (404) — тогда
  // data=null и бейдж не рисуется. Опрос редкий, чтобы не шуметь.
  const hitl = useFetch((signal) => getHitlPending(signal), {
    intervalMs: 20000,
  });
  const hitlPending = hitl.data?.prompts.length ?? 0;

  useEffect(() => {
    const run = lastRun.data?.runs[0];
    const emoji =
      run !== undefined ? (STATUS_TITLE_EMOJI[run.status] ?? "•") : "";
    document.title = emoji !== "" ? `${emoji} QA Vibe` : "QA Vibe";
  }, [lastRun.data]);

  const online = lastRun.error === null && lastRun.updatedAt !== null;

  return (
    <div className="app">
      <a
        className="skip-link"
        href="#main-content"
        onClick={(event) => {
          event.preventDefault();
          mainRef.current?.focus();
        }}
      >
        К основному содержимому
      </a>
      <HudBar
        online={online}
        connecting={lastRun.loading && lastRun.updatedAt === null}
        updatedAt={lastRun.updatedAt}
        theme={theme}
        health={health}
        menuOpen={mobileNavOpen}
        onMenuToggle={() => setMobileNavOpen((open) => !open)}
        menuButtonRef={menuButtonRef}
      />
      <div className="app__body">
        <Sidebar
          route={route}
          theme={theme}
          onThemeChange={setTheme}
          onStartTour={startTour}
          hitlPending={hitlPending}
          mobileOpen={mobileNavOpen}
          onNavigate={() => {
            setMobileNavOpen(false);
            mainRef.current?.focus({ preventScroll: true });
          }}
        />
        <main
          className="app__main"
          id="main-content"
          ref={mainRef}
          tabIndex={-1}
          aria-label="Основное содержимое"
        >
          {route.name === "dashboard" && (
            <DashboardSection
              navigate={navigate}
              theme={theme}
              showWelcome={showWelcome}
              onStartTour={startTour}
              onDismissWelcome={closeTour}
            />
          )}
          {route.name === "run-detail" && (
            <RunDetailSection seq={route.seq} navigate={navigate} />
          )}
          {route.name === "catalog" && <CatalogSection navigate={navigate} />}
          {route.name === "create" && (
            <CreateSection editId={route.editId} navigate={navigate} />
          )}
          {route.name === "gallery" && (
            <TemplateGallerySection navigate={navigate} />
          )}
          {route.name === "trends" && <TrendsSection />}
          {route.name === "hitl" && <HitlSection />}
          {route.name === "help" && <HelpSection />}
          {route.name === "accounts" && <AccountsSection />}
          {route.name === "analytics" && <AnalyticsSection />}
          {route.name === "schedules" && <SchedulesSection />}
          {route.name === "llm" && <LlmSettingsSection />}
          {route.name === "projects" && <ProjectsSection />}
        </main>
      </div>
      <Tour open={tourOpen} onClose={closeTour} />
      <ConfirmHost />
      <ToastHost />
    </div>
  );
}
