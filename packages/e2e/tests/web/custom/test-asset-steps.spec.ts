import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { PNG } from "pngjs";
import type { Step } from "@qa/catalog";
import {
  createStepContext,
  executeStep,
} from "../../../src/templates/registry";

function redPng(): Buffer {
  const png = new PNG({ width: 8, height: 8 });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = 220;
    png.data[i + 1] = 32;
    png.data[i + 2] = 32;
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
}

test("project test asset uploads and image result assertion work on a real page", async ({
  page,
}, testInfo) => {
  const root = join(testInfo.outputDir, "assets");
  const assetPath = join(root, "fixture.txt");
  const manifestPath = join(testInfo.outputDir, "test-assets.json");
  await mkdir(root, { recursive: true });
  await writeFile(assetPath, "fixture body");
  await writeFile(
    manifestPath,
    JSON.stringify([
      {
        id: "asset.local-fixture",
        fileName: "fixture.txt",
        mimeType: "text/plain",
        relativePath: "fixture.txt",
      },
    ]),
  );

  const beforeManifest = process.env.QA_TEST_ASSETS_MANIFEST;
  const beforeRoot = process.env.QA_TEST_ASSETS_ROOT;
  process.env.QA_TEST_ASSETS_MANIFEST = manifestPath;
  process.env.QA_TEST_ASSETS_ROOT = root;
  try {
    const image = redPng().toString("base64");
    await page.setContent(`
      <input id="asset" type="file">
      <span id="ready">ready</span>
      <img id="result" src="data:image/png;base64,${image}" alt="result">
    `);
    const ctx = createStepContext(page);
    await executeStep(
      page,
      {
        type: "upload_asset",
        assetId: "asset.local-fixture",
        selector: "#asset",
        readySelector: "#ready",
        name: "Прикрепить fixture",
      } satisfies Step,
      ctx,
    );
    expect(
      await page
        .locator("#asset")
        .evaluate((node) => (node as HTMLInputElement).files?.[0]?.name),
    ).toBe("fixture.txt");

    await executeStep(
      page,
      {
        type: "expect_image_output",
        selector: "#result",
        expectedColor: "red",
        minColorRatio: 0.8,
        name: "Красный результат",
      } satisfies Step,
      ctx,
    );
  } finally {
    if (beforeManifest === undefined)
      delete process.env.QA_TEST_ASSETS_MANIFEST;
    else process.env.QA_TEST_ASSETS_MANIFEST = beforeManifest;
    if (beforeRoot === undefined) delete process.env.QA_TEST_ASSETS_ROOT;
    else process.env.QA_TEST_ASSETS_ROOT = beforeRoot;
  }
});
