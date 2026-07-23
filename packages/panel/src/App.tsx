import { useEffect, useState } from "react";
import { getHitlPending, getRuns } from "./api";
import { ConfirmHost } from "./components/ConfirmModal";
import { HudBar } from "./components/HudBar";
import { Sidebar } from "./components/Sidebar";
import { ToastHost } from "./components/Toast";
import { Tour } from "./components/Tour";
import { useFetch, useHashRoute, useHotkeys, useTheme } from "./hooks";
import { runsHealth } from "./runStats";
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

/** Корневой компонент панели: сайдбар + текущий раздел по hash-маршруту. */
export function App(): JSX.Element {
  const [route, navigate] = useHashRoute();
  const [theme, setTheme] = useTheme();
  useHotkeys(navigate);

  // Онбординг-тур: автопоказ при первом входе (флаг в localStorage), перезапуск —
  // из сайдбара «▸ обучение». Тур подсвечивает элементы Дашборда, поэтому при
  // старте уводим на дашборд.
  const [tourOpen, setTourOpen] = useState(false);
  useEffect(() => {
    try {
      if (window.localStorage.getItem(TOUR_DONE_KEY) === null) {
        navigate({ name: "dashboard" });
        setTourOpen(true);
      }
    } catch {
      /* localStorage недоступен — просто не показываем автотур */
    }
    // Только один раз при монтировании.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startTour = (): void => {
    navigate({ name: "dashboard" });
    setTourOpen(true);
  };

  const closeTour = (): void => {
    setTourOpen(false);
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

  // Фоновый счётчик ожидающих HITL-запросов — для бейджа в навигации (показываем
  // ТОЛЬКО когда есть ожидающие). Модуль может быть не подключён (404) — тогда
  // data=null и бейдж не рисуется. Опрос редкий, чтобы не шуметь.
  const hitl = useFetch((signal) => getHitlPending(signal), { intervalMs: 20000 });
  const hitlPending = hitl.data?.prompts.length ?? 0;

  useEffect(() => {
    const run = lastRun.data?.runs[0];
    const emoji = run !== undefined ? (STATUS_TITLE_EMOJI[run.status] ?? "•") : "";
    document.title = emoji !== "" ? `${emoji} QA-панель` : "QA-панель";
  }, [lastRun.data]);

  const online = lastRun.error === null && lastRun.updatedAt !== null;

  return (
    <div className="app">
      <HudBar online={online} updatedAt={lastRun.updatedAt} theme={theme} health={health} />
      <div className="app__body">
        <Sidebar
          route={route}
          theme={theme}
          onThemeChange={setTheme}
          onStartTour={startTour}
          hitlPending={hitlPending}
        />
        <main className="app__main">
          {route.name === "dashboard" && <DashboardSection navigate={navigate} theme={theme} />}
          {route.name === "run-detail" && <RunDetailSection seq={route.seq} navigate={navigate} />}
          {route.name === "catalog" && <CatalogSection navigate={navigate} />}
          {route.name === "create" && <CreateSection editId={route.editId} navigate={navigate} />}
          {route.name === "gallery" && <TemplateGallerySection navigate={navigate} />}
          {route.name === "trends" && <TrendsSection />}
          {route.name === "hitl" && <HitlSection />}
          {route.name === "help" && <HelpSection />}
          {route.name === "accounts" && <AccountsSection />}
          {route.name === "analytics" && <AnalyticsSection />}
          {route.name === "schedules" && <SchedulesSection />}
          {route.name === "projects" && <ProjectsSection />}
        </main>
      </div>
      <Tour open={tourOpen} onClose={closeTour} />
      <ConfirmHost />
      <ToastHost />
    </div>
  );
}
