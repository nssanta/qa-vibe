import { Router, raw } from "express";
import { readFile, rm } from "node:fs/promises";
import type { Store } from "../../store/mongo.js";
import { getActiveProjectDoc } from "../../store/projects.js";
import {
  createTestAsset,
  DEFAULT_TEST_ASSET_MAX_BYTES,
  DEFAULT_TEST_ASSET_PROJECT_MAX_BYTES,
  normalizeAssetFileName,
  normalizeMimeType,
  projectAssetUsage,
  pruneExpiredTemporaryAssets,
  resolveAssetPath,
  testAssetPublic,
} from "../../testAssets/library.js";
import type { TestAssetGenerator } from "../../testAssets/generator.js";

function headerFileName(value: string | undefined): string {
  if (!value) throw new Error("X-QA-Asset-Name обязателен");
  try {
    return normalizeAssetFileName(decodeURIComponent(value));
  } catch (error) {
    throw new Error(
      error instanceof Error ? error.message : "некорректное имя файла",
    );
  }
}

export function testAssetsRouter(deps: {
  store: Store;
  root: string;
  maxBytes?: number;
  projectMaxBytes?: number;
  generator?: TestAssetGenerator;
}): Router {
  const r = Router();
  const maxBytes = deps.maxBytes ?? DEFAULT_TEST_ASSET_MAX_BYTES;
  const projectMaxBytes =
    deps.projectMaxBytes ?? DEFAULT_TEST_ASSET_PROJECT_MAX_BYTES;

  r.get("/test-assets", async (req, res) => {
    await pruneExpiredTemporaryAssets(deps.store, deps.root);
    const project = await getActiveProjectDoc(deps.store);
    const includeArchived = req.query.archived === "true";
    const assets = await deps.store.testAssets
      .find({
        projectId: String(project._id),
        ...(includeArchived ? {} : { archived: false }),
      })
      .sort({ createdAt: -1 })
      .toArray();
    res.json({
      assets: assets.map(testAssetPublic),
      maxBytes,
      projectMaxBytes,
    });
  });

  r.post(
    "/test-assets",
    raw({ type: "application/octet-stream", limit: maxBytes }),
    async (req, res) => {
      try {
        const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (body.byteLength === 0) {
          res
            .status(400)
            .json({ error: "пустой файл нельзя добавить в тестовые данные" });
          return;
        }
        if (body.byteLength > maxBytes) {
          res
            .status(413)
            .json({ error: `файл больше лимита ${maxBytes} байт` });
          return;
        }
        const project = await getActiveProjectDoc(deps.store);
        const projectId = String(project._id);
        const used = await projectAssetUsage(deps.store, projectId);
        if (used + body.byteLength > projectMaxBytes) {
          res.status(413).json({
            error: `превышен лимит тестовых данных проекта (${projectMaxBytes} байт)`,
          });
          return;
        }
        const lifecycle =
          req.query.temporary === "true" ? "temporary" : "library";
        const asset = await createTestAsset({
          store: deps.store,
          root: deps.root,
          projectId,
          fileName: headerFileName(req.header("x-qa-asset-name") ?? undefined),
          mimeType: normalizeMimeType(
            req.header("x-qa-asset-mime") ?? undefined,
          ),
          body,
          source: "uploaded",
          lifecycle,
        });
        res.status(201).json({ asset: testAssetPublic(asset) });
      } catch (error) {
        res.status(400).json({
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
  );

  r.post("/test-assets/generate", async (req, res) => {
    if (!deps.generator) {
      res
        .status(503)
        .json({ error: "генератор fixtures не включён на этом стенде" });
      return;
    }
    try {
      const body = req.body as {
        code?: unknown;
        fileName?: unknown;
        mimeType?: unknown;
        temporary?: unknown;
        inputAssetIds?: unknown;
      };
      if (typeof body.code !== "string") throw new Error("code обязателен");
      if (
        body.inputAssetIds !== undefined &&
        (!Array.isArray(body.inputAssetIds) ||
          body.inputAssetIds.some((id) => typeof id !== "string"))
      ) {
        throw new Error("inputAssetIds должен быть массивом строк");
      }
      const project = await getActiveProjectDoc(deps.store);
      const asset = await deps.generator.generate({
        projectId: String(project._id),
        code: body.code,
        ...(typeof body.fileName === "string"
          ? { fileName: body.fileName }
          : {}),
        ...(typeof body.mimeType === "string"
          ? { mimeType: body.mimeType }
          : {}),
        ...(Array.isArray(body.inputAssetIds)
          ? { inputAssetIds: body.inputAssetIds }
          : {}),
        lifecycle: body.temporary === false ? "library" : "temporary",
      });
      res.status(201).json({ asset: testAssetPublic(asset) });
    } catch (error) {
      res.status(422).json({
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  r.get("/test-assets/:id/content", async (req, res) => {
    const project = await getActiveProjectDoc(deps.store);
    const asset = await deps.store.testAssets.findOne({
      id: req.params.id,
      projectId: String(project._id),
      archived: false,
    });
    if (!asset) {
      res.status(404).json({ error: "test asset не найден" });
      return;
    }
    try {
      const body = await readFile(
        resolveAssetPath(deps.root, asset.storageKey),
      );
      res.setHeader("Content-Type", asset.mimeType);
      res.setHeader(
        "Content-Disposition",
        `attachment; filename*=UTF-8''${encodeURIComponent(asset.fileName)}`,
      );
      res.send(body);
    } catch {
      res
        .status(410)
        .json({ error: "содержимое test asset отсутствует в хранилище" });
    }
  });

  r.delete("/test-assets/:id", async (req, res) => {
    const project = await getActiveProjectDoc(deps.store);
    const projectId = String(project._id);
    const asset = await deps.store.testAssets.findOne({
      id: req.params.id,
      projectId,
      archived: false,
    });
    if (!asset) {
      res.status(404).json({ error: "test asset не найден" });
      return;
    }
    const referenced = await deps.store.customScenarios.findOne({
      projectId,
      archived: false,
      "steps.assetId": asset.id,
    });
    if (referenced) {
      res.status(409).json({
        error: `asset используется сценарием «${referenced.title}»; сначала убери его из шагов`,
      });
      return;
    }
    // The asset has no active scenario reference, so removing the bytes now is
    // safe and prevents the library volume from accumulating archived fixtures.
    await rm(resolveAssetPath(deps.root, asset.storageKey), { force: true });
    await deps.store.testAssets.updateOne(
      { _id: asset._id },
      { $set: { archived: true, updatedAt: new Date() } },
    );
    res.json({ archived: true });
  });

  return r;
}
