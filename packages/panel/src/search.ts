/**
 * Умный (fuzzy) поиск по каталогу сценариев + «похожие тесты» — целиком на
 * клиенте, поверх уже загруженного каталога (GET /catalog). Без внешних
 * библиотек (CSP не пускает сторонние скрипты) и без обращений к бэкенду.
 *
 * Что внутри:
 *  - searchScenarios — опечатко-устойчивый ранжированный поиск по
 *    id/title/description/suites/tags/типам шагов/текстам проверок, со
 *    скорингом по весам полей и подсветкой совпавших фрагментов.
 *  - findSimilarScenarios — «похожие тесты» по ЛЕКСИЧЕСКОЙ близости (общие
 *    suite/теги/типы шагов/слова заголовка). Это НЕ семантика — сравнение
 *    по смыслу через эмбеддинги сюда сознательно не входит (см. пометку
 *    у функции ниже): это отдельная будущая задача, которой тут нет.
 *
 * Модуль не зависит от React — чистые функции над ScenarioMeta[], их удобно
 * тестировать изолированно.
 */

import { stepTypeLabel } from "./steps";
import type { ScenarioMeta } from "./types";

// ── Нормализация текста ──────────────────────────────────────────────────────

/**
 * Свернуть текст для сравнения: регистр + ё→е. Намеренно НЕ триммим и не
 * схлопываем пробелы — длина строки не меняется, поэтому индексы совпадений
 * 1:1 соответствуют исходному (не свёрнутому) тексту — это и используем для
 * подсветки без отдельного маппинга координат.
 */
function fold(text: string): string {
  return text.toLowerCase().replace(/ё/g, "е");
}

/** Разбить текст на токены (буквы/цифры любого алфавита — остальное разделитель). */
function tokenize(text: string): string[] {
  return text.split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 0);
}

// ── Расстояние Левенштейна — только для нечёткого сравнения коротких токенов ─

/** Классическая DP-реализация по двум строкам (токены — отдельные слова, не абзацы). */
function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      // charCodeAt (не индексация строки) — всегда число, даже если бы индекс вышел
      // за границы (тут не выходит: i∈[1,m], j∈[1,n]).
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      // Индексы массивов prev/curr гарантированно в границах (размер n+1, j∈[0..n]) —
      // noUncheckedIndexedAccess всё равно считает их возможно undefined, берём с
      // фолбэком (Infinity на практике недостижим).
      const up = prev[j] ?? Infinity;
      const left = curr[j - 1] ?? Infinity;
      const diag = prev[j - 1] ?? Infinity;
      curr[j] = Math.min(up + 1, left + 1, diag + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n] ?? Math.max(m, n);
}

/** Сходство токенов через Левенштейна, нормализованное в 0..1 (1 — идентичны). */
function tokenSimilarity(a: string, b: string): number {
  const dist = levenshtein(a, b);
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  return 1 - dist / maxLen;
}

// ── Подсветка: сегменты «совпало / не совпало» для рендера <mark> ──────────

/** Один сегмент текста поля — для подсветки совпавшего фрагмента в UI. */
export interface HighlightSegment {
  text: string;
  matched: boolean;
}

/** Собрать сегменты из списка (возможно пересекающихся) диапазонов [start, end). */
function buildSegments(
  text: string,
  ranges: Array<[number, number]>,
): HighlightSegment[] {
  if (ranges.length === 0) return [{ text, matched: false }];
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const [s, e] of sorted) {
    const last = merged[merged.length - 1];
    if (last !== undefined && s <= last[1]) {
      last[1] = Math.max(last[1], e);
    } else {
      merged.push([s, e]);
    }
  }
  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const [s, e] of merged) {
    if (s > cursor)
      segments.push({ text: text.slice(cursor, s), matched: false });
    segments.push({ text: text.slice(s, e), matched: true });
    cursor = e;
  }
  if (cursor < text.length)
    segments.push({ text: text.slice(cursor), matched: false });
  return segments;
}

// ── Совпадение запроса с одним текстовым полем ──────────────────────────────

interface FieldMatch {
  /** 0..1 — 0 значит «не совпало». */
  score: number;
  ranges: Array<[number, number]>;
}

const NO_MATCH: FieldMatch = { score: 0, ranges: [] };

/**
 * Оценить совпадение запроса с текстом одного поля. Порядок попыток — от
 * точного сигнала к нечёткому:
 *  1. Вхождение всей фразы запроса подстрокой — самый сильный сигнал, скор
 *     растёт с долей длины запроса в длине поля (короткое точное поле лучше
 *     длинного, где фраза — случайный кусок).
 *  2. Токенное покрытие: для каждого токена запроса ищем лучший токен текста
 *     (точное равенство / вхождение подстрокой в любую сторону / нечёткое
 *     через Левенштейна для токенов длиной ≥3). Итог — доля покрытых токенов
 *     запроса, взвешенная их сходством; ниже порога покрытия — не совпало.
 *
 * @param queryFolded Свёрнутый (fold) запрос целиком.
 * @param queryTokens Токенизированный свёрнутый запрос.
 * @param text Исходный (НЕ свёрнутый) текст поля — сохраняем для индексов подсветки.
 * @returns Скор 0..1 и диапазоны совпадений в исходном тексте.
 */
function matchField(
  queryFolded: string,
  queryTokens: string[],
  text: string,
): FieldMatch {
  if (text === "" || queryFolded === "") return NO_MATCH;
  const textFolded = fold(text);

  // 1) Фраза запроса целиком — подстрокой.
  const idx = textFolded.indexOf(queryFolded);
  if (idx !== -1) {
    const lengthRatio = Math.min(1, queryFolded.length / textFolded.length);
    return {
      score: 0.7 + 0.3 * lengthRatio,
      ranges: [[idx, idx + queryFolded.length]],
    };
  }

  // 2) Токенное покрытие с нечётким сравнением.
  const textTokens = tokenize(textFolded);
  if (textTokens.length === 0 || queryTokens.length === 0) return NO_MATCH;

  // Позиции токенов текста в свёрнутой строке (для диапазонов подсветки).
  const tokenPositions: Array<[number, number]> = [];
  {
    let cursor = 0;
    for (const t of textTokens) {
      const pos = textFolded.indexOf(t, cursor);
      const start = pos === -1 ? cursor : pos;
      tokenPositions.push([start, start + t.length]);
      cursor = start + t.length;
    }
  }

  let coverage = 0;
  const ranges: Array<[number, number]> = [];
  for (const qt of queryTokens) {
    let best = 0;
    let bestRange: [number, number] | null = null;
    for (const [i, tt] of textTokens.entries()) {
      let sim = 0;
      if (tt === qt) {
        sim = 1;
      } else if (tt.includes(qt) || qt.includes(tt)) {
        const shorter = Math.min(tt.length, qt.length);
        const longer = Math.max(tt.length, qt.length);
        sim = 0.82 + 0.13 * (shorter / longer);
      } else if (qt.length >= 3 && tt.length >= 3) {
        const s = tokenSimilarity(qt, tt);
        if (s >= 0.72) sim = s * 0.85;
      }
      if (sim > best) {
        best = sim;
        bestRange = tokenPositions[i] ?? null;
      }
    }
    if (best > 0) {
      coverage += best;
      if (bestRange !== null) ranges.push(bestRange);
    }
  }
  const rawScore = coverage / queryTokens.length;
  // Меньше ~45% покрытых токенов запроса — считаем шумом, не совпадением.
  if (rawScore < 0.45) return NO_MATCH;
  return { score: rawScore * 0.85, ranges };
}

// ── Многополевой скоринг сценария ───────────────────────────────────────────

/** Вес поля в общем скоринге — насколько сильно совпадение в нём поднимает результат. */
const FIELD_WEIGHT = {
  title: 6,
  id: 4,
  tags: 3,
  suites: 2.2,
  description: 2,
  stepTypes: 1.6,
  checks: 1.2,
} as const;

/** Одно «откуда нашлось» — для строки-подсказки под результатом (не title/description). */
export interface ScenarioMatchVia {
  field: "suite" | "тег" | "шаг" | "проверка";
  value: string;
}

/** Ранжированное совпадение сценария с поисковым запросом. */
export interface ScenarioSearchMatch {
  scenario: ScenarioMeta;
  score: number;
  titleSegments: HighlightSegment[];
  idSegments: HighlightSegment[];
  /** Пусто, если у сценария нет описания. */
  descriptionSegments: HighlightSegment[];
  /** До 4 дополнительных полей, где нашлось совпадение (suite/тег/шаг/проверка). */
  via: ScenarioMatchVia[];
}

/**
 * Умный поиск по каталогу сценариев: опечатко-устойчивое ранжированное
 * совпадение по id/title/description/suites/tags/типам шагов/текстам
 * проверок. Пустой запрос сюда передавать не нужно — вызывающий код (см.
 * CatalogSection) для пустого поля ввода показывает обычный список без
 * ранжирования.
 *
 * @param scenarios Сценарии для поиска (уже отфильтрованные вызывающим кодом,
 *   например «только свои»).
 * @param rawQuery Запрос пользователя как есть, из инпута.
 * @returns Совпадения (score > 0), отсортированные по убыванию релевантности.
 */
export function searchScenarios(
  scenarios: ScenarioMeta[],
  rawQuery: string,
): ScenarioSearchMatch[] {
  const query = rawQuery.trim();
  if (query === "") return [];
  const queryFolded = fold(query);
  const queryTokens = tokenize(queryFolded);
  if (queryTokens.length === 0) return [];

  const results: ScenarioSearchMatch[] = [];

  for (const s of scenarios) {
    let total = 0;
    let fieldsMatched = 0;
    const via: ScenarioMatchVia[] = [];

    const titleMatch = matchField(queryFolded, queryTokens, s.title);
    if (titleMatch.score > 0) {
      total += titleMatch.score * FIELD_WEIGHT.title;
      fieldsMatched++;
    }

    const idMatch = matchField(queryFolded, queryTokens, s.id);
    if (idMatch.score > 0) {
      total += idMatch.score * FIELD_WEIGHT.id;
      fieldsMatched++;
    }

    const descText = s.description ?? "";
    const descMatch = matchField(queryFolded, queryTokens, descText);
    if (descMatch.score > 0) {
      total += descMatch.score * FIELD_WEIGHT.description;
      fieldsMatched++;
    }

    let bestSuite: FieldMatch = NO_MATCH;
    let bestSuiteValue = "";
    for (const suite of s.suites) {
      const m = matchField(queryFolded, queryTokens, suite);
      if (m.score > bestSuite.score) {
        bestSuite = m;
        bestSuiteValue = suite;
      }
    }
    if (bestSuite.score > 0) {
      total += bestSuite.score * FIELD_WEIGHT.suites;
      fieldsMatched++;
      via.push({ field: "suite", value: bestSuiteValue });
    }

    let bestTag: FieldMatch = NO_MATCH;
    let bestTagValue = "";
    for (const tag of s.tags ?? []) {
      const m = matchField(queryFolded, queryTokens, tag);
      if (m.score > bestTag.score) {
        bestTag = m;
        bestTagValue = tag;
      }
    }
    if (bestTag.score > 0) {
      total += bestTag.score * FIELD_WEIGHT.tags;
      fieldsMatched++;
      via.push({ field: "тег", value: bestTagValue });
    }

    // Типы шагов есть только у custom-сценариев (см. ScenarioMeta.steps в types.ts) —
    // для встроенных steps не приходит, просто не даём вклада в скор.
    let bestStep: FieldMatch = NO_MATCH;
    let bestStepLabel = "";
    for (const step of s.steps ?? []) {
      const label = stepTypeLabel(step.type);
      const m = matchField(queryFolded, queryTokens, `${step.type} ${label}`);
      if (m.score > bestStep.score) {
        bestStep = m;
        bestStepLabel = label;
      }
    }
    if (bestStep.score > 0) {
      total += bestStep.score * FIELD_WEIGHT.stepTypes;
      fieldsMatched++;
      via.push({ field: "шаг", value: bestStepLabel });
    }

    let bestCheck: FieldMatch = NO_MATCH;
    let bestCheckValue = "";
    for (const check of s.checks) {
      const m = matchField(queryFolded, queryTokens, check.text);
      if (m.score > bestCheck.score) {
        bestCheck = m;
        bestCheckValue = check.text;
      }
    }
    if (bestCheck.score > 0) {
      total += bestCheck.score * FIELD_WEIGHT.checks;
      fieldsMatched++;
      via.push({ field: "проверка", value: bestCheckValue });
    }

    if (total <= 0) continue;

    // Небольшой бонус за «широту» совпадения: отклик сразу в нескольких полях —
    // обычно более уверенное совпадение, чем один точечный хит.
    const breadthBonus = fieldsMatched > 1 ? (fieldsMatched - 1) * 0.4 : 0;

    results.push({
      scenario: s,
      score: total + breadthBonus,
      titleSegments: buildSegments(s.title, titleMatch.ranges),
      idSegments: buildSegments(s.id, idMatch.ranges),
      descriptionSegments:
        descText !== "" ? buildSegments(descText, descMatch.ranges) : [],
      via: via.slice(0, 4),
    });
  }

  results.sort((a, b) => {
    const aExactId = fold(a.scenario.id) === queryFolded ? 1 : 0;
    const bExactId = fold(b.scenario.id) === queryFolded ? 1 : 0;
    return (
      bExactId - aExactId ||
      b.score - a.score ||
      a.scenario.title.localeCompare(b.scenario.title, "ru")
    );
  });
  return results;
}

// ── «Похожие тесты» — лексическая близость ──────────────────────────────────

/** Одно похожее (по лексике) на целевой сценарий. */
export interface SimilarScenario {
  scenario: ScenarioMeta;
  score: number;
  /** Короткие причины схожести для UI (напр. «suite: auth», «тег: smoke»). */
  reasons: string[];
}

/**
 * «Похожие тесты» по ЛЕКСИЧЕСКОЙ близости: общие suite, общие теги, общие
 * типы шагов (только для custom — см. ScenarioMeta.steps), общие слова
 * заголовка (≥3 букв, чтобы не считать предлоги/частицы). Дёшево, без сети.
 *
 * СЕМАНТИКА (похожесть по смыслу через эмбеддинги/векторную БД) — НЕ входит
 * в эту функцию, это осознанное упрощение по ТЗ. Если понадобится — это
 * отдельная будущая задача: нужен бэкенд, считающий embedding каждого
 * сценария (например, по title+description+checks) и векторный поиск
 * ближайших соседей; здесь для этого зарезервирован только сам факт
 * существования функции с таким же контрактом (scenario/score/reasons) —
 * подмену можно будет сделать без изменений в UI.
 *
 * @param target Сценарий, для которого ищем похожие.
 * @param all Весь каталог (кандидаты на совпадение).
 * @param limit Сколько вернуть (по умолчанию 5).
 * @returns Похожие, отсортированные по убыванию score.
 */
export function findSimilarScenarios(
  target: ScenarioMeta,
  all: ScenarioMeta[],
  limit = 5,
): SimilarScenario[] {
  const targetSuites = new Set(target.suites);
  const targetTags = new Set((target.tags ?? []).map((t) => fold(t)));
  const targetStepTypes = new Set((target.steps ?? []).map((st) => st.type));
  const targetTitleWords = new Set(
    tokenize(fold(target.title)).filter((t) => t.length >= 3),
  );

  const out: SimilarScenario[] = [];

  for (const c of all) {
    if (c.id === target.id) continue;

    const sharedSuites = c.suites.filter((s) => targetSuites.has(s));
    const sharedTags = (c.tags ?? []).filter((t) => targetTags.has(fold(t)));
    const cStepTypes = [...new Set((c.steps ?? []).map((st) => st.type))];
    const sharedStepTypes = cStepTypes.filter((t) => targetStepTypes.has(t));
    const cTitleWords = [
      ...new Set(tokenize(fold(c.title)).filter((t) => t.length >= 3)),
    ];
    const sharedTitleWords = cTitleWords.filter((w) => targetTitleWords.has(w));
    const sameKind = c.kind === target.kind;

    const score =
      sharedSuites.length * 3 +
      sharedTags.length * 2.5 +
      sharedStepTypes.length * 2 +
      sharedTitleWords.length * 1 +
      (sameKind ? 0.3 : 0);

    if (score <= 0) continue;

    const reasons: string[] = [];
    if (sharedSuites.length > 0)
      reasons.push(`suite: ${sharedSuites.join(", ")}`);
    if (sharedTags.length > 0) reasons.push(`тег: ${sharedTags.join(", ")}`);
    if (sharedStepTypes.length > 0)
      reasons.push(`общих типов шагов: ${sharedStepTypes.length}`);
    if (sharedTitleWords.length > 0)
      reasons.push(`общие слова: ${sharedTitleWords.slice(0, 3).join(", ")}`);

    out.push({ scenario: c, score, reasons });
  }

  out.sort(
    (a, b) =>
      b.score - a.score ||
      a.scenario.title.localeCompare(b.scenario.title, "ru"),
  );
  return out.slice(0, limit);
}
