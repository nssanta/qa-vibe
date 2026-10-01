import { apiFetch } from "../api";
import { pluralizeRu } from "../format";
import type { TargetProfile } from "./projects";

/**
 * API-модуль раздела «Расписания»: cron-автозапуск прогонов.
 *
 * ВНИМАНИЕ: бэк-эндпоинты /schedules могут отвечать 404/501, пока бэкенд-агент
 * их не реализует. Вызывающий код трактует 404/501 как «модуль ещё не готов».
 */

/** Состояние браузера прогона (сброс кук/кэша, подмена ua/локали и т.п.). */
export interface ScheduleBrowserState {
  clearCookies?: boolean;
  clearCache?: boolean;
  userAgent?: string;
  locale?: string;
  timezone?: string;
  /** Формат `"<ширина>x<высота>"`, напр. `"1280x800"`. */
  viewport?: string;
}

/** Расписание автозапуска прогона (ответ GET /schedules). */
export interface Schedule {
  _id?: string;
  name: string;
  /** Cron-выражение периодичности (напр. `"0 6 * * *"`). */
  cron: string;
  suite?: string;
  env: string;
  scenarios?: string[];
  accountId?: string;
  browserState?: ScheduleBrowserState;
  enabled: boolean;
  webhookUrl?: string;
  createdAt: string;
  updatedAt: string;
  lastRunAt?: string;
  lastRunSeq?: number;
  executionContext?: {
    projectId: string;
    targetId: string;
    target: TargetProfile;
    safetyMode: "safe" | "confirmed";
  };
}

/** Тело создания/обновления расписания. */
export interface ScheduleInput {
  name: string;
  targetId?: string;
  safetyMode?: "safe" | "confirmed";
  cron: string;
  suite?: string;
  env: string;
  scenarios?: string[];
  accountId?: string;
  browserState?: ScheduleBrowserState;
  enabled?: boolean;
  webhookUrl?: string;
}

/** GET /schedules — список расписаний. */
export function listSchedules(
  signal?: AbortSignal,
): Promise<{ schedules: Schedule[] }> {
  return apiFetch<{ schedules: Schedule[] }>("/schedules", { signal });
}

/** POST /schedules — создать расписание. */
export function createSchedule(
  body: ScheduleInput,
): Promise<{ schedule: Schedule }> {
  return apiFetch<{ schedule: Schedule }>("/schedules", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** PUT /schedules/:id — обновить расписание. */
export function updateSchedule(
  id: string,
  body: Partial<ScheduleInput>,
): Promise<{ schedule: Schedule }> {
  return apiFetch<{ schedule: Schedule }>(
    `/schedules/${encodeURIComponent(id)}`,
    { method: "PUT", body: JSON.stringify(body) },
  );
}

/** DELETE /schedules/:id — удалить расписание. */
export function deleteSchedule(id: string): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(`/schedules/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

// ── Человекочитаемая расшифровка cron ────────────────────────────────────────
//
// Свой лёгкий разборщик вместо внешней библиотеки (в панели её нет и заводить
// ради одной фичи не хочется) — покрывает типовые случаи (ежеминутно/ежечасно/
// ежедневно/по дням недели/ежемесячно), для экзотики — честный fallback.

const DOW_DATIVE_PL = [
  "воскресеньям",
  "понедельникам",
  "вторникам",
  "средам",
  "четвергам",
  "пятницам",
  "субботам",
];

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

/** Число из "звёздочка-слэш-N" — шаг повтора поля (напр. "каждые 4" → 4), иначе null. */
function stepOf(field: string): number | null {
  const m = /^\*\/(\d+)$/.exec(field);
  return m !== null ? Number(m[1] ?? "0") : null;
}

/** Голое число поля (напр. "6" → 6), иначе null. */
function numOf(field: string): number | null {
  return /^\d+$/.test(field) ? Number(field) : null;
}

/**
 * Разобрать поле "день недели" cron (0/7=вс, 1=пн, …), поддерживает список
 * через запятую и диапазоны ("1-5"). Возвращает отсортированный список дней
 * (0..6) или null, если синтаксис не распознан (шаги, имена дней и т.п.).
 */
function parseDowField(field: string): number[] | null {
  if (field === "*") return null;
  const days = new Set<number>();
  for (const part of field.split(",")) {
    const range = /^(\d)-(\d)$/.exec(part);
    if (range !== null) {
      const a = Number(range[1] ?? "0") % 7;
      const b = Number(range[2] ?? "0") % 7;
      if (a <= b) {
        for (let d = a; d <= b; d++) days.add(d);
      } else {
        return null; // экзотичный wrap-around диапазон — не гадаем
      }
      continue;
    }
    if (/^\d$/.test(part)) {
      days.add(Number(part) % 7);
      continue;
    }
    return null;
  }
  return days.size > 0 ? Array.from(days).sort((a, b) => a - b) : null;
}

/** Описать список дней недели по-русски (будни/выходные/конкретные дни). */
function describeDays(days: number[]): string {
  const sameSet = (a: number[], b: number[]): boolean =>
    a.length === b.length && a.every((v, i) => v === b[i]);
  if (sameSet(days, [1, 2, 3, 4, 5])) return "будним дням (пн–пт)";
  if (sameSet(days, [0, 6])) return "выходным (сб–вс)";
  if (days.length === 7) return "всем дням";
  return days.map((d) => DOW_DATIVE_PL[d]).join(" и ");
}

/**
 * Человекочитаемая расшифровка cron-выражения на русском (для конструктора
 * расписаний). Разбирает типовые схемы (интервал минут/часов, ежедневно,
 * по дням недели, ежемесячно); для нераспознанной комбинации — честный
 * fallback без выдумывания смысла.
 *
 * @param cronRaw Cron-выражение из 5 полей (минута час день месяц день-недели).
 */
export function describeCron(cronRaw: string): string {
  const cron = cronRaw.trim();
  if (cron === "") return "введите cron-выражение";

  const fields = cron.split(/\s+/);
  if (fields.length !== 5) {
    return "не похоже на cron — нужно 5 полей (минута час день месяц день-недели)";
  }
  const min = fields[0]!;
  const hour = fields[1]!;
  const dom = fields[2]!;
  const month = fields[3]!;
  const dow = fields[4]!;

  if (dom === "*" && month === "*") {
    const minStep = stepOf(min);
    const hourStep = stepOf(hour);
    const minNum = numOf(min);
    const hourNum = numOf(hour);

    if (minStep !== null && hour === "*" && dow === "*") {
      return `каждые ${minStep} ${pluralizeRu(minStep, ["минуту", "минуты", "минут"])}`;
    }
    if (minNum !== null && hour === "*" && dow === "*") {
      return minNum === 0
        ? "каждый час"
        : `каждый час, в :${pad2(minNum)} каждого часа`;
    }
    if (minNum !== null && hourStep !== null && dow === "*") {
      const suffix = minNum !== 0 ? ` (в :${pad2(minNum)} каждого раза)` : "";
      return `каждые ${hourStep} ${pluralizeRu(hourStep, ["час", "часа", "часов"])}${suffix}`;
    }
    if (minNum !== null && hourNum !== null) {
      const time = `${pad2(hourNum)}:${pad2(minNum)}`;
      if (dow === "*") return `каждый день в ${time}`;
      const days = parseDowField(dow);
      if (days !== null) return `по ${describeDays(days)} в ${time}`;
    }
  }

  if (month === "*" && dow === "*") {
    const domNum = numOf(dom);
    const minNum = numOf(min);
    const hourNum = numOf(hour);
    if (domNum !== null && minNum !== null && hourNum !== null) {
      return `ежемесячно, ${domNum}-го числа в ${pad2(hourNum)}:${pad2(minNum)}`;
    }
  }

  return `нестандартное выражение «${cron}» — сработает по стандартным правилам cron`;
}

// ── Ближайший следующий запуск ───────────────────────────────────────────────
//
// Считаем ТОЛЬКО для тех же типовых схем, что уже распознаёт describeCron
// выше (интервал минут/часов, ежедневно, по дням недели, ежемесячно) — те же
// парсеры полей (stepOf/numOf/parseDowField), просто вместо строки описания
// вычисляем конкретный Date. Для нераспознанной комбинации (шаги вида */7,
// конкретные месяцы и т.п.) — честно возвращаем null, не гадаем: UI просто не
// показывает подсказку «ближайший запуск», без внешних cron-библиотек.

/** Клонировать дату и выставить часы:минуты (секунды/мс — в ноль). */
function atTime(base: Date, hour: number, minute: number): Date {
  const d = new Date(base);
  d.setHours(hour, minute, 0, 0);
  return d;
}

/**
 * Приблизительный следующий момент срабатывания cron-выражения — СТРОГО
 * после `from`. Возвращает null, если схема выражения не входит в набор,
 * который распознаёт describeCron (см. пояснение блока выше).
 *
 * @param cronRaw Cron-выражение (5 полей).
 * @param from Момент отсчёта (по умолчанию — сейчас); параметр — ради тестируемости.
 */
export function nextRunAfter(
  cronRaw: string,
  from: Date = new Date(),
): Date | null {
  const cron = cronRaw.trim();
  const fields = cron.split(/\s+/);
  if (fields.length !== 5) return null;
  const min = fields[0]!;
  const hour = fields[1]!;
  const dom = fields[2]!;
  const month = fields[3]!;
  const dow = fields[4]!;

  if (dom === "*" && month === "*") {
    const minStep = stepOf(min);
    const hourStep = stepOf(hour);
    const minNum = numOf(min);
    const hourNum = numOf(hour);

    // Каждые N минут (в пределах часа: :00, :N, :2N, …).
    if (minStep !== null && hour === "*" && dow === "*") {
      const next = new Date(from);
      next.setSeconds(0, 0);
      const slot = Math.floor(next.getMinutes() / minStep) * minStep + minStep;
      if (slot <= 59) {
        next.setMinutes(slot);
      } else {
        next.setHours(next.getHours() + 1, 0, 0, 0);
      }
      return next;
    }

    // Каждый час, в :MM.
    if (minNum !== null && hour === "*" && dow === "*") {
      let next = atTime(from, from.getHours(), minNum);
      if (next <= from) next = new Date(next.getTime() + 3_600_000);
      return next;
    }

    // Каждые N часов (в :MM каждого раза) — слоты часов кратны hourStep от 00:00.
    if (minNum !== null && hourStep !== null && dow === "*") {
      for (let dayOffset = 0; dayOffset <= 1; dayOffset++) {
        const dayStart = new Date(from);
        dayStart.setDate(dayStart.getDate() + dayOffset);
        dayStart.setHours(0, 0, 0, 0);
        for (let h = 0; h < 24; h += hourStep) {
          const candidate = atTime(dayStart, h, minNum);
          if (candidate > from) return candidate;
        }
      }
      return null;
    }

    // Ежедневно / по конкретным дням недели, в HH:MM.
    if (minNum !== null && hourNum !== null) {
      if (dow === "*") {
        const next = atTime(from, hourNum, minNum);
        return next > from
          ? next
          : atTime(
              new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1),
              hourNum,
              minNum,
            );
      }
      const days = parseDowField(dow);
      if (days !== null && days.length > 0) {
        for (let add = 0; add <= 7; add++) {
          const day = new Date(
            from.getFullYear(),
            from.getMonth(),
            from.getDate() + add,
          );
          if (!days.includes(day.getDay())) continue;
          const candidate = atTime(day, hourNum, minNum);
          if (candidate > from) return candidate;
        }
      }
      return null;
    }
  }

  // Ежемесячно: конкретный день месяца, в HH:MM.
  if (month === "*" && dow === "*") {
    const domNum = numOf(dom);
    const minNum = numOf(min);
    const hourNum = numOf(hour);
    if (domNum !== null && minNum !== null && hourNum !== null) {
      for (let addMonth = 0; addMonth <= 12; addMonth++) {
        const expectedMonth = (from.getMonth() + addMonth) % 12;
        const candidate = new Date(
          from.getFullYear(),
          from.getMonth() + addMonth,
          domNum,
          hourNum,
          minNum,
          0,
          0,
        );
        // Защита от переполнения месяца (напр. 31-е число в феврале — такого
        // дня не существует, JS молча перекатит дату в следующий месяц) —
        // считаем совпадением, только если месяц не «уехал».
        if (candidate.getMonth() !== expectedMonth) continue;
        if (candidate > from) return candidate;
      }
      return null;
    }
  }

  return null;
}

/** Компактно отформатировать «ближайший запуск» (без секунд — эта точность не нужна). */
export function formatNextRunAt(d: Date): string {
  return d.toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}
