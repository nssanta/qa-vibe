import { test } from "node:test";
import assert from "node:assert/strict";
import {
  availablePackChoices,
  findRegisteredPack,
  samePackRefs,
} from "../projectPacks";

const registry = [
  { id: "generic-web", version: "1", title: "Universal web tests" },
  { id: "atlas-demo", version: "v1", title: "Atlas Store local demo" },
];

test("pack availability requires an exact registered version", () => {
  assert.equal(
    findRegisteredPack({ id: "atlas-demo", version: "retired" }, registry),
    undefined,
  );
  assert.equal(
    findRegisteredPack({ id: "missing-pack", version: "1" }, registry),
    undefined,
  );
  assert.equal(
    findRegisteredPack({ id: "atlas-demo", version: "v1" }, registry)?.title,
    "Atlas Store local demo",
  );
});

test("registry choices avoid duplicate pack IDs and permit replacement after removal", () => {
  const original = [{ id: "atlas-demo", version: "retired" }];
  assert.deepEqual(availablePackChoices(original, registry), [registry[0]]);
  assert.deepEqual(availablePackChoices([], registry), registry);
  assert.deepEqual(original, [{ id: "atlas-demo", version: "retired" }]);
});

test("pack readback comparison detects missing, different and duplicate versions", () => {
  const refs = registry.map(({ id, version }) => ({ id, version }));
  assert.equal(samePackRefs(refs, [...refs].reverse()), true);
  assert.equal(samePackRefs(refs, []), false);
  assert.equal(samePackRefs(refs, [refs[0]!, refs[0]!]), false);
  assert.equal(
    samePackRefs([refs[1]!], [{ id: "atlas-demo", version: "v2" }]),
    false,
  );
  assert.equal(samePackRefs([], []), true);
});
