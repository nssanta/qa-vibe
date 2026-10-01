/** Client for the internal disposable fixture sandbox broker. */

const MAX_OUTPUT_BYTES = 25 * 1024 * 1024;

export interface FixtureSandboxInput {
  code: string;
  inputs?: Array<{ id: string; body: Buffer }>;
}

export interface GeneratedFixture {
  fileName: string;
  mimeType: string;
  body: Buffer;
}

export class FixtureSandboxClient {
  constructor(
    private readonly baseUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async generate(input: FixtureSandboxInput): Promise<GeneratedFixture> {
    const response = await this.fetchImpl(
      `${this.baseUrl.replace(/\/$/, "")}/generate`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: input.code,
          ...(input.inputs && input.inputs.length > 0
            ? {
                inputs: input.inputs.map((asset) => ({
                  id: asset.id,
                  base64: asset.body.toString("base64"),
                })),
              }
            : {}),
        }),
        signal: AbortSignal.timeout(60_000),
      },
    );
    const payload = (await response.json().catch(() => ({}))) as {
      error?: string;
      name?: string;
      mimeType?: string;
      base64?: string;
    };
    if (!response.ok) {
      throw new Error(
        payload.error ?? `fixture sandbox ответил HTTP ${response.status}`,
      );
    }
    if (
      typeof payload.name !== "string" ||
      typeof payload.mimeType !== "string" ||
      typeof payload.base64 !== "string"
    ) {
      throw new Error("fixture sandbox вернул неполный ответ");
    }
    const body = Buffer.from(payload.base64, "base64");
    if (body.byteLength === 0 || body.byteLength > MAX_OUTPUT_BYTES) {
      throw new Error("fixture sandbox вернул файл вне допустимого размера");
    }
    return { fileName: payload.name, mimeType: payload.mimeType, body };
  }
}
