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

export type GeneratedTestDataKind =
  "text" | "json" | "csv" | "image" | "docx" | "xlsx";

export const GENERATED_TEST_DATA_KINDS: Array<{
  value: GeneratedTestDataKind;
  label: string;
  defaultFileName: string;
  defaultContent: string;
}> = [
  {
    value: "text",
    label: "Текстовый файл",
    defaultFileName: "test-data.txt",
    defaultContent: "Тестовые данные",
  },
  {
    value: "json",
    label: "JSON",
    defaultFileName: "test-data.json",
    defaultContent: '{\n  "example": true\n}',
  },
  {
    value: "csv",
    label: "CSV",
    defaultFileName: "test-data.csv",
    defaultContent: "column,value\nexample,1",
  },
  {
    value: "image",
    label: "Изображение PNG",
    defaultFileName: "test-image.png",
    defaultContent: "",
  },
  {
    value: "docx",
    label: "Документ DOCX",
    defaultFileName: "test-document.docx",
    defaultContent: "Тестовый документ",
  },
  {
    value: "xlsx",
    label: "Таблица XLSX",
    defaultFileName: "test-table.xlsx",
    defaultContent: "column,value\nexample,1",
  },
];

export interface GenerateTestDataInput {
  kind: GeneratedTestDataKind;
  fileName: string;
  content: string;
  temporary: boolean;
  image?: { width: number; height: number; color: string };
}

function kindConfig(
  kind: GeneratedTestDataKind,
): (typeof GENERATED_TEST_DATA_KINDS)[number] {
  return (
    GENERATED_TEST_DATA_KINDS.find((item) => item.value === kind) ??
    GENERATED_TEST_DATA_KINDS[0]!
  );
}

function normalizedFileName(kind: GeneratedTestDataKind, raw: string): string {
  const fallback = kindConfig(kind).defaultFileName;
  const value = raw.trim() || fallback;
  return value.includes(".") ? value : `${value}.${fallback.split(".").at(-1)}`;
}

function imageDimension(value: number | undefined, fallback: number): number {
  const parsed = Number.isFinite(value) ? Math.round(value!) : fallback;
  return Math.max(1, Math.min(2048, parsed));
}

/** Builds only a fixed-library program. The text is user data; it never becomes
 * executable JavaScript in the browser or in the fixture job. */
export function buildGeneratedTestData(input: GenerateTestDataInput): {
  code: string;
  fileName: string;
  mimeType: string;
} {
  const fileName = normalizedFileName(input.kind, input.fileName);
  const content = input.content || kindConfig(input.kind).defaultContent;
  const data = JSON.stringify(content);
  switch (input.kind) {
    case "text":
      return {
        code: `export default async function (ctx) { await ctx.write({ name: ${JSON.stringify(fileName)}, mimeType: "text/plain", data: ${data} }); }`,
        fileName,
        mimeType: "text/plain",
      };
    case "json":
      return {
        code: `export default async function (ctx) { await ctx.write({ name: ${JSON.stringify(fileName)}, mimeType: "application/json", data: ${data} }); }`,
        fileName,
        mimeType: "application/json",
      };
    case "csv":
      return {
        code: `export default async function (ctx) { await ctx.write({ name: ${JSON.stringify(fileName)}, mimeType: "text/csv", data: ${data} }); }`,
        fileName,
        mimeType: "text/csv",
      };
    case "image": {
      const width = imageDimension(input.image?.width, 640);
      const height = imageDimension(input.image?.height, 400);
      const color = /^#[0-9a-f]{6}$/i.test(input.image?.color ?? "")
        ? input.image!.color
        : "#4f46e5";
      const rgb = [
        Number.parseInt(color.slice(1, 3), 16),
        Number.parseInt(color.slice(3, 5), 16),
        Number.parseInt(color.slice(5, 7), 16),
      ];
      return {
        code: [
          'import { PNG } from "pngjs";',
          "export default async function (ctx) {",
          `  const png = new PNG({ width: ${width}, height: ${height} });`,
          "  for (let i = 0; i < png.data.length; i += 4) {",
          `    png.data[i] = ${rgb[0]}; png.data[i + 1] = ${rgb[1]}; png.data[i + 2] = ${rgb[2]}; png.data[i + 3] = 255;`,
          "  }",
          `  await ctx.write({ name: ${JSON.stringify(fileName)}, mimeType: "image/png", data: PNG.sync.write(png) });`,
          "}",
        ].join("\n"),
        fileName,
        mimeType: "image/png",
      };
    }
    case "docx":
      return {
        code: [
          'import { Document, Packer, Paragraph } from "docx";',
          "export default async function (ctx) {",
          `  const document = new Document({ sections: [{ children: ${data}.split(/\\r?\\n/).map((text) => new Paragraph(text)) }] });`,
          `  await ctx.write({ name: ${JSON.stringify(fileName)}, mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", data: await Packer.toBuffer(document) });`,
          "}",
        ].join("\n"),
        fileName,
        mimeType:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      };
    case "xlsx":
      return {
        code: [
          'import ExcelJS from "exceljs";',
          "export default async function (ctx) {",
          "  const workbook = new ExcelJS.Workbook();",
          '  const sheet = workbook.addWorksheet("Test data");',
          `  ${data}.split(/\\r?\\n/).filter(Boolean).forEach((line) => sheet.addRow(line.split(",")));`,
          "  const output = await workbook.xlsx.writeBuffer();",
          `  await ctx.write({ name: ${JSON.stringify(fileName)}, mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", data: Buffer.from(output) });`,
          "}",
        ].join("\n"),
        fileName,
        mimeType:
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      };
  }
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

/** Creates a selected project test file through the isolated fixture sandbox. */
export function generateTestData(
  input: GenerateTestDataInput,
): Promise<{ asset: TestAsset }> {
  const payload = buildGeneratedTestData(input);
  return apiFetch("/test-assets/generate", {
    method: "POST",
    body: JSON.stringify({ ...payload, temporary: input.temporary }),
  });
}

export function archiveTestAsset(id: string): Promise<{ archived: boolean }> {
  return apiFetch(`/test-assets/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}
