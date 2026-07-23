/**
 * Убрать ANSI-escape-последовательности (коды цвета терминала) из строки.
 *
 * Playwright пишет ошибки с ANSI-раскраской (\x1b[31m …). В вебе они рендерятся
 * мусором («Ø[2m»), поэтому для показа/копирования их вычищаем.
 *
 * @param s Исходная строка (возможно с ANSI-кодами).
 * @returns Строка без управляющих последовательностей.
 */
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1B\[[0-9;]*[A-Za-z]/g;
export function stripAnsi(s: string): string {
  return s.replace(ANSI_RE, "");
}

/** Отформатировать длительность в мс в человекочитаемый вид ("2м 43с"). */
export function formatDuration(ms: number | undefined): string {
  if (ms === undefined || Number.isNaN(ms)) return "—";
  if (ms < 1000) return `${ms}мс`;
  const totalSec = Math.round(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min === 0) return `${sec}с`;
  return `${min}м ${sec}с`;
}

/**
 * Отформатировать ISO-дату как относительное время («только что» / «5 мин
 * назад» / «2 ч назад»), а на суточной дистанции — откатиться на абсолютный
 * `formatDateTime` (относительное «3 дня назад» на таком горизонте читается
 * хуже точной даты). Для ленты «Журнал» на Дашборде — там нужен вид
 * активности-фида, а не таблицы.
 *
 * @param iso Дата события (ISO-строка).
 */
export function formatRelativeTime(iso: string | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const diffSec = Math.round((Date.now() - d.getTime()) / 1000);
  if (diffSec < 5) return "только что";
  if (diffSec < 60) return `${diffSec}с назад`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin} мин назад`;
  const diffHour = Math.round(diffMin / 60);
  if (diffHour < 24) return `${diffHour} ч назад`;
  return formatDateTime(iso);
}

/** Отформатировать ISO-дату в локальный вид (ru-RU). */
export function formatDateTime(iso: string | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/**
 * Отформатировать ISO-дату как короткое время «ЧЧ:ММ:СС» (без даты) — для
 * компактных строк табличных логов (консоль/сеть/SSE/логи сервера), где дата
 * избыточна (весь прогон обычно укладывается в одни сутки).
 *
 * @param iso Момент события (ISO-строка).
 */
export function formatTimeShort(iso: string | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/**
 * Посчитать длительность прогона между createdAt/startedAt и finishedAt.
 *
 * Багфикс: раньше при отсутствии finishedAt длительность всегда считалась
 * "до сейчас", из-за чего осиротевшие прогоны (stopped/error без finishedAt,
 * например после рестарта control-plane) показывали абсурдные значения —
 * счёт от startedAt/createdAt до текущего момента, хотя прогон давно не идёт.
 * Теперь "до сейчас" считаем только для реально ЕЩЁ идущих прогонов
 * (status=running); во всех прочих случаях без finishedAt возвращаем
 * undefined — formatDuration(undefined) отрисует "—".
 */
export function runDurationMs(run: {
  status: string;
  startedAt?: string;
  createdAt: string;
  finishedAt?: string;
}): number | undefined {
  const start = new Date(run.startedAt ?? run.createdAt).getTime();
  if (run.finishedAt !== undefined) {
    return Math.max(0, new Date(run.finishedAt).getTime() - start);
  }
  if (run.status === "running") {
    return Math.max(0, Date.now() - start);
  }
  return undefined;
}

/**
 * Стабильный ключ теста для LLM-диагноза (POST /ai/diagnose `testId`).
 *
 * ВАЖНО: логика ОБЯЗАНА совпадать с бэком (`packages/control/src/analytics/key.ts`
 * → testKey): `scenarioId`, если он проставлен, иначе пара `title::project`.
 * Иначе control-plane не найдёт тест в прогоне (404 «тест не найден»).
 *
 * @param t Часть результата теста (scenarioId/title/project).
 * @returns Идентификатор теста для diagnose.
 */
export function testKey(t: {
  scenarioId?: string | null;
  title: string;
  project: string;
}): string {
  return t.scenarioId !== undefined &&
    t.scenarioId !== null &&
    t.scenarioId !== ""
    ? t.scenarioId
    : `${t.title}::${t.project}`;
}

/**
 * Русское склонение существительного по числу (1 сценарий, 2 сценария, 5 сценариев).
 *
 * @param n Число.
 * @param forms Кортеж форм [один, немного (2-4), много (0, 5-20)].
 */
export function pluralizeRu(
  n: number,
  forms: [string, string, string],
): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
  return forms[2];
}

/**
 * Честный подсчёт числа сценариев, которые РЕАЛЬНО отработают под данным набором
 * (suite), — ровно так, как их резолвит раннер control-plane. Разные наборы
 * резолвятся по-разному, поэтому и считаем по-разному:
 *
 *  - `web-guest` / `web-auth` / `admin` / `telegram` — это Playwright-ПРОЕКТЫ
 *    (см. `packages/e2e/playwright.config.ts`), а не suites из каталога. Проект
 *    отбирает спеки по testDir, поэтому и мы считаем по префиксу `sourceFile`
 *    (а НЕ по `scenario.suites` — там этих наборов нет, отсюда прежние «—»):
 *      web-guest → tests/web/** кроме tests/web/auth/**
 *      web-auth  → tests/web/auth/**
 *      admin     → tests/admin/**
 *      telegram  → tests/telegram/**
 *  - `daily` / `smoke` / `regression` — именованные suites из каталога, раннер
 *    резолвит их через `scenario.suites` → считаем по членству в suite.
 *  - `all` — прогоняет все 4 базовых проекта (union) → считаем их объединение.
 *  - Любой другой (свой suite/grep) — честно посчитать нельзя → null (счётчик прячем).
 *
 * Ручные сценарии (`kind==="manual"`, без `sourceFile`) не исполняются раннером —
 * они исключены из всех подсчётов (как и в `suiteArgs`/`scenarioStages` раннера).
 *
 * @param suiteId Идентификатор набора (как на карточке пресета).
 * @param scenarios Сценарии каталога.
 * @returns Число сценариев набора или null, если честный подсчёт невозможен.
 */
export function suiteScenarioCount(
  suiteId: string,
  scenarios: { kind: string; suites?: string[]; sourceFile?: string }[],
): number | null {
  const inProject = (sf: string, project: string): boolean => {
    switch (project) {
      case "web-guest":
        return sf.startsWith("tests/web/") && !sf.startsWith("tests/web/auth/");
      case "web-auth":
        return sf.startsWith("tests/web/auth/");
      case "admin":
        return sf.startsWith("tests/admin/");
      case "telegram":
        return sf.startsWith("tests/telegram/");
      default:
        return false;
    }
  };
  const auto = scenarios.filter((s) => s.kind !== "manual" && s.sourceFile);
  switch (suiteId) {
    case "all":
      return auto.filter((s) =>
        ["web-guest", "web-auth", "admin", "telegram"].some((p) =>
          inProject(s.sourceFile!, p),
        ),
      ).length;
    case "web-guest":
    case "web-auth":
    case "admin":
    case "telegram":
      return auto.filter((s) => inProject(s.sourceFile!, suiteId)).length;
    case "daily":
    case "smoke":
    case "regression":
      return scenarios.filter(
        (s) => s.kind !== "manual" && (s.suites ?? []).includes(suiteId),
      ).length;
    default:
      return null;
  }
}

/**
 * Описать, "что" запускалось в прогоне — для колонки таблицы и заголовка
 * деталки. Suite приоритетнее (если задан и непуст); иначе — количество
 * сценариев набора (новый контракт: прогон может быть набором scenarios без suite).
 */
export function describeRunWhat(run: {
  suite?: string;
  scenarios?: string[];
}): string {
  if (run.suite !== undefined && run.suite.trim() !== "") return run.suite;
  const n = run.scenarios?.length ?? 0;
  if (n > 0)
    return `${n} ${pluralizeRu(n, ["сценарий", "сценария", "сценариев"])}`;
  return "—";
}
