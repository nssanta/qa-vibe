/** Юнит-тесты сборщика каталога `buildCatalog()`. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { buildCatalog } from "../build.js";
import type { ScenarioMeta } from "../schema.js";

/** Создаёт временный корень e2e с подкаталогом tests/ и возвращает путь. */
async function makeE2eDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "qa-catalog-e2e-"));
  await fs.mkdir(path.join(dir, "tests"), { recursive: true });
  return dir;
}

/**
 * Пишет фикстурный сайдкар `<name>.meta.ts` с plain-object мета.
 * Сборщик валидирует мету схемой сам, поэтому импорт хелпера не требуется.
 */
async function writeMetaFixture(
  e2eDir: string,
  relPath: string,
  meta: Record<string, unknown>,
): Promise<void> {
  const full = path.join(e2eDir, "tests", relPath);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(
    full,
    `export const meta = ${JSON.stringify(meta)};\n`,
    "utf8",
  );
}

/** Пустой набор manual — чтобы тесты сборки не зависели от реального чек-листа. */
const noManual: ScenarioMeta[] = [];

/** Заготовка валидной меты. */
function fixtureMeta(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    title: `Сценарий ${id}`,
    kind: "auto",
    suites: ["smoke"],
    platforms: ["chromium"],
    checks: [{ text: "проверка" }],
    ...extra,
  };
}

test("собирает только manual, если .meta.ts нет", async () => {
  const e2eDir = await makeE2eDir();
  const manual = [
    {
      id: "manual.only",
      title: "Ручной",
      kind: "manual",
      suites: ["manual", "daily"],
      platforms: ["web"],
      requires: [],
      envPolicy: { dev: "full", prod: "safe" },
      destructive: false,
      relatedServices: [],
      checks: [{ text: "a" }, { text: "b" }],
    },
  ] as unknown as ScenarioMeta[];

  const catalog = await buildCatalog({ e2eDir, outFile: null, manual });
  assert.equal(catalog.scenarios.length, 1);
  assert.equal(catalog.scenarios[0]!.id, "manual.only");
  assert.deepEqual(catalog.suites["manual"], ["manual.only"]);
  assert.deepEqual(catalog.suites["daily"], ["manual.only"]);
  // generatedAt — валидная ISO-строка.
  assert.equal(
    new Date(catalog.generatedAt).toISOString(),
    catalog.generatedAt,
  );
});

test("обходит вложенные каталоги и собирает меты", async () => {
  const e2eDir = await makeE2eDir();
  await writeMetaFixture(e2eDir, "web/chat.meta.ts", fixtureMeta("web.chat"));
  await writeMetaFixture(
    e2eDir,
    "admin/login.meta.ts",
    fixtureMeta("admin.login"),
  );

  const catalog = await buildCatalog({
    e2eDir,
    outFile: null,
    manual: noManual,
  });
  assert.equal(catalog.scenarios.length, 2);
  // Отсортированы по id: admin.login < web.chat.
  assert.deepEqual(
    catalog.scenarios.map((s) => s.id),
    ["admin.login", "web.chat"],
  );
});

test("роняет сборку на дубликате id", async () => {
  const e2eDir = await makeE2eDir();
  await writeMetaFixture(e2eDir, "a.meta.ts", fixtureMeta("dup.id"));
  await writeMetaFixture(e2eDir, "b.meta.ts", fixtureMeta("dup.id"));

  await assert.rejects(
    buildCatalog({ e2eDir, outFile: null, manual: noManual }),
    /Дубликат id.*dup\.id/s,
  );
});

test("роняет сборку на конфликте id меты с manual", async () => {
  const e2eDir = await makeE2eDir();
  await writeMetaFixture(e2eDir, "a.meta.ts", fixtureMeta("clash.me"));
  const manual = [
    {
      id: "clash.me",
      title: "Ручной",
      kind: "manual",
      suites: ["manual"],
      platforms: ["web"],
      requires: [],
      envPolicy: {},
      destructive: false,
      relatedServices: [],
      checks: [{ text: "a" }],
    },
  ] as unknown as ScenarioMeta[];

  await assert.rejects(
    buildCatalog({ e2eDir, outFile: null, manual }),
    /Дубликат id.*clash\.me/s,
  );
});

test("роняет сборку на невалидной мете", async () => {
  const e2eDir = await makeE2eDir();
  await writeMetaFixture(e2eDir, "bad.meta.ts", fixtureMeta("Bad Id"));
  await assert.rejects(
    buildCatalog({ e2eDir, outFile: null, manual: noManual }),
    /Невалидная мета/,
  );
});

test("пишет catalog.json с корректной структурой", async () => {
  const e2eDir = await makeE2eDir();
  await writeMetaFixture(
    e2eDir,
    "z.meta.ts",
    fixtureMeta("z.last", { suites: ["smoke", "regression"] }),
  );
  await writeMetaFixture(
    e2eDir,
    "a.meta.ts",
    fixtureMeta("a.first", { suites: ["smoke"] }),
  );
  const outFile = path.join(e2eDir, "catalog.json");

  const catalog = await buildCatalog({ e2eDir, outFile, manual: noManual });
  const onDisk = JSON.parse(await fs.readFile(outFile, "utf8"));

  assert.deepEqual(onDisk, catalog);
  assert.deepEqual(
    onDisk.scenarios.map((s: ScenarioMeta) => s.id),
    ["a.first", "z.last"],
  );
  assert.deepEqual(onDisk.suites["smoke"], ["a.first", "z.last"]);
  assert.deepEqual(onDisk.suites["regression"], ["z.last"]);
  assert.equal(typeof onDisk.generatedAt, "string");
  // Дефолты применены при сборке.
  assert.deepEqual(onDisk.scenarios[0].envPolicy, {
    dev: "full",
    prod: "safe",
  });
});

test("игнорирует файлы не *.meta.ts", async () => {
  const e2eDir = await makeE2eDir();
  await writeMetaFixture(e2eDir, "real.meta.ts", fixtureMeta("real.one"));
  // Обычный spec — не должен попасть в каталог.
  await fs.writeFile(
    path.join(e2eDir, "tests", "real.spec.ts"),
    'export const meta = { id: "should.ignore" };\n',
    "utf8",
  );
  const catalog = await buildCatalog({
    e2eDir,
    outFile: null,
    manual: noManual,
  });
  assert.deepEqual(
    catalog.scenarios.map((s) => s.id),
    ["real.one"],
  );
});
