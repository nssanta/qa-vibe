import { basename } from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const MAX_OUTPUT_BYTES = 25 * 1024 * 1024;
const SAFE_MIME = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i;

function safeName(value) {
  const name = basename(String(value ?? "")).replace(/[\u0000-\u001f\\/]/g, "_").trim();
  if (!name || name === "." || name === ".." || name.length > 160) {
    throw new Error("ctx.write: name must be a file name up to 160 characters");
  }
  return name;
}

function toBuffer(value) {
  if (typeof value === "string") return Buffer.from(value, "utf8");
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  throw new Error("ctx.write: data must be string, Buffer or Uint8Array");
}

let output;
const context = Object.freeze({
  async readInput(assetId) {
    if (typeof assetId !== "string" || !/^[a-zA-Z0-9._-]{1,180}$/.test(assetId)) {
      throw new Error("ctx.readInput: invalid asset id");
    }
    return readFile(`/work/input/${assetId}.bin`);
  },
  async write({ name, mimeType, data }) {
    if (output) throw new Error("ctx.write: exactly one output file is allowed");
    const body = toBuffer(data);
    if (body.byteLength === 0 || body.byteLength > MAX_OUTPUT_BYTES) {
      throw new Error(`ctx.write: output must be 1..${MAX_OUTPUT_BYTES} bytes`);
    }
    const normalizedName = safeName(name);
    const normalizedMime = SAFE_MIME.test(String(mimeType ?? ""))
      ? String(mimeType).toLowerCase()
      : "application/octet-stream";
    await mkdir("/work/output", { recursive: true });
    await writeFile("/work/output/payload.bin", body, { mode: 0o600 });
    output = { name: normalizedName, mimeType: normalizedMime, bytes: body.byteLength };
  },
});

try {
  const module = await import("/work/job.mjs");
  if (typeof module.default !== "function") {
    throw new Error("fixture code must export default async function (ctx)");
  }
  await module.default(context);
  if (!output) throw new Error("fixture code did not call ctx.write(...)");
  await writeFile("/work/output/meta.json", JSON.stringify(output), { mode: 0o600 });
} catch (error) {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
}
