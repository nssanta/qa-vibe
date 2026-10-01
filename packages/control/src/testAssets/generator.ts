import { readFile } from "node:fs/promises";
import type { Store } from "../store/mongo.js";
import type { TestAssetDoc } from "../store/types.js";
import { FixtureSandboxClient } from "./fixtureSandbox.js";
import {
  createTestAsset,
  normalizeAssetFileName,
  normalizeMimeType,
  resolveAssetPath,
} from "./library.js";

const MAX_CODE_BYTES = 16 * 1024;

export interface TestAssetGenerator {
  generate(input: {
    projectId: string;
    code: string;
    fileName?: string;
    mimeType?: string;
    inputAssetIds?: string[];
    lifecycle?: TestAssetDoc["lifecycle"];
  }): Promise<TestAssetDoc>;
}

/** Bridges Mongo project assets to the sandbox without exposing paths to a model/UI. */
export class SandboxTestAssetGenerator implements TestAssetGenerator {
  constructor(
    private readonly store: Store,
    private readonly root: string,
    private readonly sandbox: FixtureSandboxClient,
  ) {}

  async generate(input: {
    projectId: string;
    code: string;
    fileName?: string;
    mimeType?: string;
    inputAssetIds?: string[];
    lifecycle?: TestAssetDoc["lifecycle"];
  }): Promise<TestAssetDoc> {
    if (
      input.code.trim() === "" ||
      Buffer.byteLength(input.code) > MAX_CODE_BYTES
    ) {
      throw new Error(
        `код fixture должен быть непустым и не больше ${MAX_CODE_BYTES} байт`,
      );
    }
    const ids = [...new Set(input.inputAssetIds ?? [])];
    if (ids.length > 10)
      throw new Error("для генератора можно выбрать до 10 входных файлов");
    const docs =
      ids.length > 0
        ? await this.store.testAssets
            .find({
              id: { $in: ids },
              projectId: input.projectId,
              archived: false,
            })
            .toArray()
        : [];
    const byId = new Map(docs.map((asset) => [asset.id, asset]));
    const missing = ids.filter((id) => !byId.has(id));
    if (missing.length > 0)
      throw new Error(`входные test-assets недоступны: ${missing.join(", ")}`);
    const generated = await this.sandbox.generate({
      code: input.code,
      ...(ids.length > 0
        ? {
            inputs: await Promise.all(
              ids.map(async (id) => ({
                id,
                body: await readFile(
                  resolveAssetPath(this.root, byId.get(id)!.storageKey),
                ),
              })),
            ),
          }
        : {}),
    });
    return createTestAsset({
      store: this.store,
      root: this.root,
      projectId: input.projectId,
      fileName: normalizeAssetFileName(input.fileName ?? generated.fileName),
      mimeType: normalizeMimeType(input.mimeType ?? generated.mimeType),
      body: generated.body,
      source: "generated",
      lifecycle: input.lifecycle ?? "temporary",
    });
  }
}
