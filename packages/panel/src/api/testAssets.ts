import { apiFetch } from "../api";

export interface TestAsset {
  id: string;
  fileName: string;
  mimeType: string;
  bytes: number;
  sha256: string;
  source: "uploaded" | "generated";
  lifecycle: "library" | "temporary";
  expiresAt?: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export function listTestAssets(signal?: AbortSignal): Promise<{
  assets: TestAsset[];
  maxBytes: number;
  projectMaxBytes: number;
}> {
  return apiFetch("/test-assets", { signal });
}

export async function uploadTestAsset(
  file: File,
  temporary = false,
): Promise<{ asset: TestAsset }> {
  const body = await file.arrayBuffer();
  return apiFetch(`/test-assets${temporary ? "?temporary=true" : ""}`, {
    method: "POST",
    body,
    headers: {
      "Content-Type": "application/octet-stream",
      "X-QA-Asset-Name": encodeURIComponent(file.name),
      "X-QA-Asset-Mime": file.type || "application/octet-stream",
    },
  });
}

/** Creates a deterministic red PNG through the isolated fixture sandbox. */
export function generateRedPngFixture(): Promise<{ asset: TestAsset }> {
  const code = [
    'import { PNG } from "pngjs";',
    "export default async function (ctx) {",
    "  const png = new PNG({ width: 64, height: 64 });",
    "  for (let i = 0; i < png.data.length; i += 4) {",
    "    png.data[i] = 220; png.data[i + 1] = 32; png.data[i + 2] = 32; png.data[i + 3] = 255;",
    "  }",
    '  await ctx.write({ name: "fixture-red.png", mimeType: "image/png", data: PNG.sync.write(png) });',
    "}",
  ].join("\n");
  return apiFetch("/test-assets/generate", {
    method: "POST",
    body: JSON.stringify({ code, temporary: true }),
  });
}

export function archiveTestAsset(id: string): Promise<{ archived: boolean }> {
  return apiFetch(`/test-assets/${encodeURIComponent(id)}`, { method: "DELETE" });
}
