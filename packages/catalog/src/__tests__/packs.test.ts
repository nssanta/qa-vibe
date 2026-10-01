import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ATLAS_DEMO_PACK,
  listTestPacks,
  resolveTestPack,
  resolveTestPacks,
  stepTemplatesForPacks,
  stepsSchemaForPacks,
} from "../packs.js";
import { STEP_TEMPLATES } from "../steps.js";

test("generic-web exposes every universal step with no domain actions", () => {
  assert.deepEqual(
    stepTemplatesForPacks().map((template) => template.type),
    STEP_TEMPLATES.map((template) => template.type),
  );
  assert.ok(
    stepTemplatesForPacks().some(
      (template) => template.type === "upload_asset",
    ),
  );
  assert.ok(
    stepTemplatesForPacks().some((template) => template.type === "eval_js"),
  );
});

test("Atlas is an explicit immutable runtime pack and does not widen the step language", () => {
  assert.deepEqual(
    resolveTestPacks([{ id: "atlas-demo", version: "v1" }]).map(
      (pack) => pack.id,
    ),
    ["generic-web", "atlas-demo"],
  );
  assert.deepEqual(
    stepTemplatesForPacks([{ id: "atlas-demo", version: "v1" }]),
    stepTemplatesForPacks(),
  );
  const pack = resolveTestPack({ id: "atlas-demo", version: "v1" });
  assert.deepEqual(pack, ATLAS_DEMO_PACK);
  assert.deepEqual(pack.playwrightProjects, ["atlas"]);
  assert.deepEqual(pack.credentialSlots, []);
  assert.equal(pack.runtime?.sourceDir, "packs/atlas-demo/source-v1");
  assert.equal(pack.source?.acceptanceTests, 3);
});

test("unknown and removed pack references fail closed instead of retargeting", () => {
  for (const ref of [
    { id: "retired-product", version: "v8" },
    { id: "atlas-demo", version: "v999" },
    { id: "generic-web", version: "999" },
  ]) {
    assert.throws(() => resolveTestPack(ref));
    assert.throws(() => resolveTestPacks([ref]));
    assert.throws(() => stepTemplatesForPacks([ref]));
    assert.throws(() => stepsSchemaForPacks([ref]));
  }
});

test("pack resolution deduplicates IDs and always includes generic-web", () => {
  assert.equal(resolveTestPacks().length, 1);
  assert.equal(
    resolveTestPacks([
      { id: "generic-web" },
      { id: "atlas-demo" },
      { id: "atlas-demo", version: "v1" },
    ]).length,
    2,
  );
  assert.deepEqual(
    listTestPacks().map((pack) => pack.id),
    ["generic-web", "atlas-demo"],
  );
});

test("callers cannot mutate registry arrays, runtime or provenance", () => {
  const pack = resolveTestPack({ id: "atlas-demo" });
  pack.playwrightProjects.push("injected");
  pack.credentialSlots.push("unexpected");
  pack.runtime!.sourceDir = "other";
  pack.source!.checksum = "changed";
  const fresh = resolveTestPack({ id: "atlas-demo" });
  assert.deepEqual(fresh, ATLAS_DEMO_PACK);
  const list = listTestPacks();
  list[0]!.stepTypes.length = 0;
  assert.ok(resolveTestPack({ id: "generic-web" }).stepTypes.length > 0);
});

test("pack step validation accepts generic operations and rejects obsolete actions", () => {
  const schema = stepsSchemaForPacks([{ id: "atlas-demo" }]);
  assert.equal(
    schema.safeParse([{ type: "open_page", path: "/details" }]).success,
    true,
  );
  assert.equal(
    schema.safeParse([{ type: "obsolete-domain-action" }]).success,
    false,
  );
  assert.equal(schema.safeParse([]).success, false);
});
