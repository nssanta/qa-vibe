/** Юнит-тесты галереи готовых тест-заготовок (`SCENARIO_TEMPLATES`). */

import { test } from "node:test";
import assert from "node:assert/strict";

import { SCENARIO_TEMPLATES } from "../templates/gallery.js";
import { StepsSchema } from "../steps.js";

test("SCENARIO_TEMPLATES: содержит от 30 до 36 заготовок", () => {
  assert.ok(
    SCENARIO_TEMPLATES.length >= 30 && SCENARIO_TEMPLATES.length <= 36,
    `ожидалось 30-36 заготовок, получено ${SCENARIO_TEMPLATES.length}`,
  );
});

test("SCENARIO_TEMPLATES: generic-web содержит нейтральные заготовки с явной пометкой настройки", () => {
  const generic = SCENARIO_TEMPLATES.filter(
    (template) => template.packId === "generic-web",
  );
  assert.ok(generic.length >= 6);
  assert.ok(generic.every((template) => template.needsCustomization === true));
});

test("SCENARIO_TEMPLATES: у каждой заготовки шаги проходят StepsSchema", () => {
  for (const tmpl of SCENARIO_TEMPLATES) {
    const r = StepsSchema.safeParse(tmpl.steps);
    assert.equal(
      r.success,
      true,
      `заготовка «${tmpl.id}» имеет невалидные шаги: ${
        r.success ? "" : JSON.stringify(r.error.issues)
      }`,
    );
  }
});

test("SCENARIO_TEMPLATES: id уникальны", () => {
  const ids = SCENARIO_TEMPLATES.map((t) => t.id);
  assert.equal(
    new Set(ids).size,
    ids.length,
    "среди заготовок есть дублирующиеся id",
  );
});

test("SCENARIO_TEMPLATES: id имеют стабильный вид tmpl.<category>.<slug>", () => {
  for (const tmpl of SCENARIO_TEMPLATES) {
    assert.match(
      tmpl.id,
      /^tmpl\.[a-z0-9.-]+$/,
      `id «${tmpl.id}» не соответствует ожидаемому виду tmpl.<category>.<slug>`,
    );
  }
});

test("SCENARIO_TEMPLATES: category непустая у каждой заготовки", () => {
  for (const tmpl of SCENARIO_TEMPLATES) {
    assert.ok(
      tmpl.category.trim().length > 0,
      `заготовка «${tmpl.id}» имеет пустую category`,
    );
  }
});

test("SCENARIO_TEMPLATES: title и description непустые у каждой заготовки", () => {
  for (const tmpl of SCENARIO_TEMPLATES) {
    assert.ok(tmpl.title.trim().length > 0, `«${tmpl.id}»: пустой title`);
    assert.ok(
      tmpl.description.trim().length > 0,
      `«${tmpl.id}»: пустой description`,
    );
  }
});

test("SCENARIO_TEMPLATES: у каждой заготовки минимум 1 шаг", () => {
  for (const tmpl of SCENARIO_TEMPLATES) {
    assert.ok(
      tmpl.steps.length >= 1,
      `заготовка «${tmpl.id}» не содержит шагов`,
    );
  }
});

test("SCENARIO_TEMPLATES: категории сгруппированы (2-4 заготовки на категорию)", () => {
  const byCategory = new Map<string, number>();
  for (const tmpl of SCENARIO_TEMPLATES) {
    byCategory.set(tmpl.category, (byCategory.get(tmpl.category) ?? 0) + 1);
  }
  for (const [category, count] of byCategory) {
    assert.ok(
      count >= 2 && count <= 4,
      `категория «${category}» содержит ${count} заготовок (ожидалось 2-4)`,
    );
  }
});
