/**
 * Сборщик каталога QA-сценариев.
 *
 * Рекурсивно сканирует сайдкары `*.meta.ts` в каталоге тестов e2e, динамически
 * импортирует их, валидирует `export const meta` схемой, добавляет ручной
 * чек-лист и пишет единый `catalog.json`.
 *
 * Запуск: `npm run build --workspace @qa/catalog`.
 */

import { promises as fs } from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ScenarioMetaSchema } from "./schema.js";
import type { ScenarioMeta } from "./schema.js";
import { manualChecklist } from "./manual/checklist.js";

/** Абсолютный путь к каталогу `src/` этого пакета. */
const srcDir = path.dirname(fileURLToPath(import.meta.url));
/** Абсолютный путь к корню пакета `@qa/catalog`. */
const packageDir = path.resolve(srcDir, "..");

/** Опции сборки каталога. */
export interface BuildOptions {
  /**
   * Корень репозитория e2e-тестов. Сканируется подкаталог `<e2eDir>/tests`.
   * По умолчанию — `../e2e` относительно пакета (или env `QA_E2E_DIR`).
   */
  e2eDir?: string;
  /**
   * Путь для записи `catalog.json`. `null` — не писать на диск (только вернуть).
   * По умолчанию — `<packageDir>/catalog.json` (или env `QA_CATALOG_OUT`).
   */
  outFile?: string | null;
  /**
   * Набор ручных пунктов чек-листа. По умолчанию — `manualChecklist`.
   * Параметр вынесен ради тестируемости.
   */
  manual?: ScenarioMeta[];
}

/** Запись каталога: мета сценария + привязка к файлу спека. */
export type CatalogScenario = ScenarioMeta & {
  /**
   * Путь к спеку относительно корня e2e (например `tests/web/smoke.spec.ts`).
   * Отсутствует у ручных пунктов. Используется раннером для выбора файлов суиты.
   */
  sourceFile?: string;
};

/** Итоговая структура каталога. */
export interface Catalog {
  /** Момент сборки (ISO-8601). */
  generatedAt: string;
  /** Все сценарии, отсортированные по `id`. */
  scenarios: CatalogScenario[];
  /** Индекс: набор (suite) → список id сценариев в нём. */
  suites: Record<string, string[]>;
}

/**
 * Рекурсивно собирает пути всех файлов `*.meta.ts` внутри директории.
 *
 * @param dir Директория, с которой начинается обход.
 * @returns Отсортированный список абсолютных путей к найденным `*.meta.ts`.
 *   Пустой массив, если директории нет.
 */
async function walkMetaFiles(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw err;
  }
  const found: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await walkMetaFiles(full)));
    } else if (entry.isFile() && entry.name.endsWith(".meta.ts")) {
      found.push(full);
    }
  }
  return found.sort();
}

/**
 * Импортирует один сайдкар меты и валидирует его схемой.
 *
 * @param file Абсолютный путь к файлу `*.meta.ts`.
 * @returns Валидная мета сценария.
 * @throws Error, если у файла нет `export const meta` или мета невалидна.
 */
async function loadMeta(file: string): Promise<ScenarioMeta> {
  const mod: unknown = await import(pathToFileURL(file).href);
  const meta = (mod as { meta?: unknown }).meta;
  if (meta === undefined) {
    throw new Error(`Файл меты не экспортирует "meta": ${file}`);
  }
  const parsed = ScenarioMetaSchema.safeParse(meta);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map(
        (issue) =>
          `  - ${issue.path.join(".") || "(корень)"}: ${issue.message}`,
      )
      .join("\n");
    throw new Error(`Невалидная мета в ${file}\n${issues}`);
  }
  return parsed.data;
}

/**
 * Собирает индекс наборов: для каждого suite — отсортированный список id.
 *
 * @param scenarios Список сценариев.
 * @returns Отображение suite → массив id.
 */
function buildSuitesIndex(scenarios: ScenarioMeta[]): Record<string, string[]> {
  const suites: Record<string, string[]> = {};
  for (const scenario of scenarios) {
    for (const suite of scenario.suites) {
      (suites[suite] ??= []).push(scenario.id);
    }
  }
  for (const ids of Object.values(suites)) {
    ids.sort();
  }
  return suites;
}

/**
 * Собирает каталог сценариев: авто/полуавто меты из e2e + ручной чек-лист.
 *
 * @param options Опции сборки (директория e2e, путь вывода, набор manual).
 * @returns Собранный каталог.
 * @throws Error при дубликате id или невалидной мете.
 */
export async function buildCatalog(
  options: BuildOptions = {},
): Promise<Catalog> {
  const e2eDir =
    options.e2eDir ??
    process.env.QA_E2E_DIR ??
    path.resolve(packageDir, "..", "e2e");
  const manual = options.manual ?? manualChecklist;

  // Сканируем оба каталога тестов: основной (`tests/`) и локальный стек
  // (`tests-local/` — отдельный testDir Playwright, но полноценная часть каталога).
  const files = [
    ...(await walkMetaFiles(path.resolve(e2eDir, "tests"))),
    ...(await walkMetaFiles(path.resolve(e2eDir, "tests-local"))),
  ];

  const scenarios: CatalogScenario[] = [];
  const seen = new Map<string, string>();

  /** Регистрирует сценарий, проверяя уникальность id. */
  const register = (meta: CatalogScenario, source: string): void => {
    const prev = seen.get(meta.id);
    if (prev !== undefined) {
      throw new Error(
        `Дубликат id сценария "${meta.id}": ${source} конфликтует с ${prev}`,
      );
    }
    seen.set(meta.id, source);
    scenarios.push(meta);
  };

  for (const file of files) {
    const meta = await loadMeta(file);
    // Спек лежит рядом с сайдкаром: `<name>.meta.ts` → `<name>.spec.ts`.
    const specAbs = file.replace(/\.meta\.ts$/, ".spec.ts");
    const sourceFile = path.relative(path.resolve(e2eDir), specAbs);
    register({ ...meta, sourceFile }, file);
  }
  for (const meta of manual) {
    register(meta, "manualChecklist");
  }

  scenarios.sort((a, b) => a.id.localeCompare(b.id));

  const catalog: Catalog = {
    generatedAt: new Date().toISOString(),
    scenarios,
    suites: buildSuitesIndex(scenarios),
  };

  const outFile =
    options.outFile === null
      ? null
      : (options.outFile ??
        process.env.QA_CATALOG_OUT ??
        path.resolve(packageDir, "catalog.json"));
  if (outFile !== null) {
    await fs.writeFile(
      outFile,
      `${JSON.stringify(catalog, null, 2)}\n`,
      "utf8",
    );
  }

  return catalog;
}

/** Точка входа CLI: собрать каталог и записать его на диск. */
async function main(): Promise<void> {
  const catalog = await buildCatalog();
  const outFile =
    process.env.QA_CATALOG_OUT ?? path.resolve(packageDir, "catalog.json");
  // eslint-disable-next-line no-console
  console.log(
    `Каталог собран: ${catalog.scenarios.length} сценариев, ` +
      `${Object.keys(catalog.suites).length} наборов → ${outFile}`,
  );
}

// Запуск как самостоятельного скрипта (а не импорта из тестов).
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((err) => {
    // eslint-disable-next-line no-console
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
