import type { EnvName } from "./types";

/** Пресет набора (suite): id — как в каталоге, title/desc — понятные подписи. */
export interface SuitePreset {
  id: string;
  title: string;
  desc: string;
}

/** Display labels only; available suites are derived from the active catalogue. */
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
];

/** Only show suites present in the active catalogue, including user-defined names. */
export function catalogSuitePresets(
  scenarios: { kind: string; suites?: string[] }[],
): SuitePreset[] {
  const ids = [
    ...new Set(
      scenarios
        .filter((scenario) => scenario.kind !== "manual")
        .flatMap((scenario) => scenario.suites ?? []),
    ),
  ];
  return ids
    .sort((left, right) => left.localeCompare(right))
    .map(
      (id) =>
        SUITE_PRESETS.find((preset) => preset.id === id) ?? {
          id,
          title: id,
          desc: "набор сценариев активного проекта",
        },
    );
}

/** Resolve exact runnable IDs; a suite name is never forwarded as a broad grep. */
export function catalogSuiteScenarioIds(
  suite: string,
  scenarios: { id: string; kind: string; suites?: string[] }[],
): string[] {
  return scenarios
    .filter(
      (scenario) =>
        scenario.kind !== "manual" && (scenario.suites ?? []).includes(suite),
    )
    .map((scenario) => scenario.id);
}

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
 * Пресеты cron для конструктора расписаний (раздел «Расписания»).
 * Заготовка-каркас: фича-агент дополнит/переиспользует по мере наполнения.
 */
export const SCHEDULE_PRESETS: { cron: string; label: string }[] = [
  { cron: "0 6 * * *", label: "каждый день в 06:00" },
  { cron: "0 */4 * * *", label: "каждые 4 часа" },
  { cron: "0 8 * * 1-5", label: "по будням в 08:00" },
  { cron: "0 0 * * 0", label: "еженедельно (вс в 00:00)" },
];
