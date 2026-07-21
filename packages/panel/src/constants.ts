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
  { id: "all", title: "Все сценарии", desc: "всё, что есть в каталоге" },
  {
    id: "web-guest",
    title: "Веб: гость",
    desc: "сценарии без входа в аккаунт",
  },
  { id: "web-auth", title: "Веб: с входом", desc: "сценарии под QA-аккаунтом" },
  { id: "admin", title: "Админка", desc: "проверки админ-панели" },
  { id: "telegram", title: "Telegram", desc: "телеграм-вход и мини-апп" },
];

/** Совместимость: голый список id наборов. */
export const KNOWN_SUITES = SUITE_PRESETS.map((s) => s.id);

/** Известные окружения запуска. */
export const KNOWN_ENVS: EnvName[] = ["dev", "prod", "local"];

/**
 * Цель прогона (адрес веб-фронта) по окружению — только для показа в UI
 * («цель: chat.maracuya.dev»), не кликабельно.
 *
 * Источник истины — встроенные профили e2e:
 * `packages/e2e/src/env/profiles.ts` → BUILTIN_FACTORIES[env].urls.web.
 * Здесь захардкожен короткий host этого web-URL. При смене адресов стендов
 * править ОБА места (панель — витрина, профили e2e — реальный прогон).
 */
export const TARGET_HOST: Record<string, string> = {
  dev: "chat.maracuya.dev",
  prod: "chat.maracuya.ru",
  local: "localhost:3000",
};

/** Короткий адрес цели для env (фолбэк — само имя env, если карта не знает). */
export function targetHost(env: string): string {
  return TARGET_HOST[env] ?? env;
}

/** Расшифровки окружений для селекта. */
export const ENV_LABELS: Record<string, string> = {
  dev: "dev — тестовый стенд (безопасно)",
  prod: "prod — боевой, полный режим (как dev)",
  local: "local — локальный стек разработчика",
};

/** Предупреждение под селектом окружения — показывается, когда выбран рискованный env. */
export const ENV_WARNINGS: Partial<Record<EnvName, string>> = {
  prod: "⚠️ prod — БОЕВОЙ стенд, полный режим (как dev): деструктив и трата кредитов разрешены. Запуск подтверждается вручную.",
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
