import type { EnvName } from "./types";

/** Пресет набора (suite): id — как в каталоге, title/desc — понятные подписи. */
export interface SuitePreset {
  id: string;
  title: string;
  desc: string;
}

/** Известные наборы (suites) с человеческими подписями — плюс возможность ввести свой. */
export const SUITE_PRESETS: SuitePreset[] = [
  {
    id: "daily",
    title: "Ежедневный чек-лист",
    desc: "основные проверки продукта на каждый день",
  },
  {
    id: "smoke",
    title: "Быстрая проверка",
    desc: "ключевые сценарии, несколько минут",
  },
  {
    id: "regression",
    title: "Полная регрессия",
    desc: "расширенный набор, идёт долго",
  },
  {
    id: "all",
    title: "Все доступные проверки",
    desc: "полный набор доступных автотестов и сценариев",
  },
  {
    id: "web-guest",
    title: "Веб: гость",
    desc: "сценарии без входа в аккаунт",
  },
  { id: "web-auth", title: "Веб: с входом", desc: "сценарии под QA-аккаунтом" },
  { id: "admin", title: "Админка", desc: "проверки админ-панели" },
  { id: "telegram", title: "Telegram", desc: "телеграм-вход и мини-апп" },
];

/**
 * Дополнительные Playwright-проекты пакета Maracuya. Они намеренно не входят
 * в базовый список выше: другой проект не должен видеть чужие тарифные
 * проверки. Дашборд добавляет их только когда активен соответствующий pack и
 * его immutable inventory подтверждает, что проекты реально существуют.
 */
export const MARACUYA_SUITE_PRESETS: SuitePreset[] = [
  { id: "unit", title: "Unit", desc: "быстрые проверки доменной логики" },
  { id: "web-free", title: "Веб: Free", desc: "сценарии тарифа Free" },
  { id: "web-air", title: "Веб: Air", desc: "сценарии тарифа Air" },
  { id: "web-plus", title: "Веб: Plus", desc: "сценарии тарифа Plus" },
  { id: "web-pro", title: "Веб: Pro", desc: "сценарии тарифа Pro" },
];

/** Совместимость: голый список id наборов. */
export const KNOWN_SUITES = SUITE_PRESETS.map((s) => s.id);

/** Известные окружения запуска. */
export const KNOWN_ENVS: EnvName[] = ["dev", "prod", "local"];

/**
 * Резервная («последняя надежда») карта «окружение → адрес цели» — только для
 * показа в UI, не кликабельно. Используется, ТОЛЬКО когда данные активного
 * проекта недоступны (эндпоинт `/projects/active` не смонтирован / ещё не
 * загрузился / нет подходящей цели) — основной путь показа «цели» берёт
 * реальный `webUrl` цели АКТИВНОГО ПРОЕКТА (см. `resolveTargetHost` в
 * `target.ts`), т.к. платформа мультипродуктовая (#47): у каждого проекта
 * свой сайт, панель не завязана на один конкретный. Поэтому значения здесь —
 * намеренно нейтральные (не адрес какого-то реального продукта).
 */
export const TARGET_HOST: Record<string, string> = {
  dev: "dev",
  prod: "prod",
  local: "localhost:3000",
};

/** Короткий адрес цели для env (фолбэк — само имя env, если карта не знает). */
export function targetHost(env: string): string {
  return TARGET_HOST[env] ?? env;
}

/** Расшифровки окружений для селекта. */
export const ENV_LABELS: Record<string, string> = {
  dev: "dev — тестовый стенд (безопасно)",
  prod: "prod — live-сайт",
  local: "local — локальный стек разработчика",
};

/** Предупреждение под селектом окружения — показывается, когда выбран рискованный env. */
export const ENV_WARNINGS: Partial<Record<EnvName, string>> = {
  prod: "⚠️ Live-цель: перед запуском платформа покажет адрес и попросит подтверждение.",
};

/**
 * Доп. платформы (браузеры/устройства) для мультивыбора чипами в форме запуска.
 * Пусто (ничего не выбрано) = базовый chromium.
 */
export const PLATFORM_OPTIONS: { value: string; label: string }[] = [
  { value: "firefox", label: "firefox" },
  { value: "webkit", label: "webkit (Safari)" },
  { value: "mobile-chrome", label: "mobile-chrome" },
  { value: "mobile-safari", label: "mobile-safari" },
];

/**
 * Пресеты cron для конструктора расписаний (раздел «Расписания»).
 * Заготовка-каркас: фича-агент дополнит/переиспользует по мере наполнения.
 */
export const SCHEDULE_PRESETS: { cron: string; label: string }[] = [
  { cron: "0 6 * * *", label: "каждый день в 06:00" },
  { cron: "0 */4 * * *", label: "каждые 4 часа" },
  { cron: "0 8 * * 1-5", label: "по будням в 08:00" },
  { cron: "0 0 * * 0", label: "еженедельно (вс в 00:00)" },
];
