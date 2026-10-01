import { test } from "node:test";
import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import type { Store } from "../store/mongo.js";
import { Vault } from "../vault/vault.js";
import { migrateLegacyTargetLogSecrets } from "../vault/migrateTargetSecrets.js";
import { FakeCollection } from "./fakeMongo.js";

const KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

test("migrateLegacyTargetLogSecrets: заменяет legacy password на vault envelope и повторный запуск идемпотентен", async () => {
  const projects = new FakeCollection();
  const store = { projects } as unknown as Store;
  projects.docs.push({
    _id: new ObjectId(),
    name: "P",
    createdAt: new Date(),
    targets: [
      {
        id: "qa",
        name: "QA",
        env: "qa",
        webUrl: "https://qa.example",
        logSource: {
          provider: "grafana-loki",
          url: "https://grafana.example",
          user: "reader",
          password: "fixture-password",
          datasourceUid: "loki",
        },
      },
    ],
  });
  const vault = new Vault(store, KEY);
  assert.equal(await migrateLegacyTargetLogSecrets(store, vault), 1);
  const source = (
    projects.docs[0]?.targets as Array<{
      logSource: { password?: string; passwordEnc?: string };
    }>
  )[0]!.logSource;
  assert.equal(source.password, undefined);
  assert.match(source.passwordEnc ?? "", /^v1:/);
  assert.equal(vault.openOpaqueSecret(source.passwordEnc!), "fixture-password");
  assert.equal(await migrateLegacyTargetLogSecrets(store, vault), 0);
});
