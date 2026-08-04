import type { Store } from "../store/mongo.js";
import type { TargetProfile } from "../store/types.js";
import { Vault } from "./vault.js";

/**
 * One-way, idempotent migration for target log-source passwords created before
 * `passwordEnc` existed. It intentionally runs only with an encrypted Vault:
 * a local plaintext Vault must never relabel a plaintext value as protected.
 *
 * The function returns only a count. Callers must not log source documents,
 * because they can contain the legacy plaintext while this migration runs.
 */
export async function migrateLegacyTargetLogSecrets(
  store: Store,
  vault: Vault,
): Promise<number> {
  if (!vault.readiness().encrypted) return 0;
  let migrated = 0;
  const projects = await store.projects.find().toArray();
  for (const project of projects) {
    let changed = false;
    const targets = (project.targets ?? []).map((target) => {
      const source = target.logSource;
      if (!source || source.password === undefined) return target;
      const { password, passwordEnc: _oldEnvelope, ...restSource } = source;
      changed = true;
      // Empty legacy values convey no credential. Do not preserve an empty raw
      // field; non-empty values are sealed through the configured AES-GCM key.
      const logSource =
        password === ""
          ? restSource
          : { ...restSource, passwordEnc: vault.sealOpaqueSecret(password) };
      return { ...target, logSource } as TargetProfile;
    });
    if (changed && project._id) {
      await store.projects.updateOne(
        { _id: project._id },
        { $set: { targets } },
      );
      migrated += 1;
    }
  }
  return migrated;
}
