import assert from "node:assert/strict";
import test from "node:test";
import type { LlmConfig } from "../config.js";
import type { LlmSettingsStore } from "../llm/settings.js";
import {
  assertCustomEndpointAllowed,
  completeProvider,
  fetchProviderModels,
  LlmRequestError,
  LlmUpstreamError,
  probeProvider,
  validateBaseUrl,
} from "../llm/settings.js";
import { RoutedLlmClient } from "../llm/routedClient.js";

test("LLM settings: custom endpoint accepts public HTTPS and rejects SSRF targets", () => {
  assert.equal(
    validateBaseUrl("https://llm.example.com/v1/", true),
    "https://llm.example.com/v1",
  );
  assert.throws(
    () => validateBaseUrl("http://llm.example.com", true),
    /только HTTPS/,
  );
  assert.throws(
    () => validateBaseUrl("https://127.0.0.1/v1", true),
    /запрещены/,
  );
  assert.throws(
    () => validateBaseUrl("https://169.254.169.254", true),
    /запрещены/,
  );
});

test("LLM settings: custom endpoint requires exact allowlist and public DNS", async () => {
  const publicLookup = async () => [{ address: "203.0.114.10", family: 4 }];
  await assert.doesNotReject(() =>
    assertCustomEndpointAllowed(
      "https://llm.example.com/v1",
      ["llm.example.com"],
      publicLookup,
    ),
  );
  await assert.rejects(
    () =>
      assertCustomEndpointAllowed(
        "https://other.example.com/v1",
        ["llm.example.com"],
        publicLookup,
      ),
    /не входит/,
  );
  await assert.rejects(
    () =>
      assertCustomEndpointAllowed(
        "https://llm.example.com/v1",
        ["llm.example.com"],
        async () => [{ address: "127.0.0.1", family: 4 }],
      ),
    /private/,
  );
});

test("LLM settings: model catalog comes from upstream and marks only confirmed free routes", async () => {
  const calls: string[] = [];
  const models = await fetchProviderModels(
    { providerId: "openrouter", baseUrl: "https://openrouter.ai/api/v1" },
    "secret",
    async (url) => {
      calls.push(String(url));
      return new Response(
        JSON.stringify({
          data: [
            { id: "vendor/free", pricing: { prompt: "0", completion: "0" } },
            {
              id: "vendor/paid",
              pricing: { prompt: "0.1", completion: "0.2" },
            },
          ],
        }),
        { status: 200 },
      );
    },
  );
  assert.deepEqual(calls, ["https://openrouter.ai/api/v1/models"]);
  assert.deepEqual(models, [
    { modelId: "vendor/free", name: "vendor/free", free: true },
    { modelId: "vendor/paid", name: "vendor/paid" },
  ]);
});

test("LLM transport: OpenAI-compatible sends instructions as system and keeps history clean", async () => {
  let calls = 0;
  let requestBody: Record<string, unknown> | undefined;
  const result = await completeProvider(
    { providerId: "openrouter", baseUrl: "https://openrouter.test/v1" },
    "secret",
    "openrouter/free",
    {
      instructions: "Trusted system instruction",
      messages: [{ role: "user", content: "Hello" }],
      temperature: 0,
    },
    async (_input, init) => {
      calls += 1;
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          id: "gen-1",
          created: 1,
          model: "vendor/resolved:free",
          choices: [
            {
              message: { role: "assistant", content: "OK" },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  );
  assert.equal(calls, 1);
  assert.deepEqual(requestBody?.messages, [
    { role: "system", content: "Trusted system instruction" },
    { role: "user", content: "Hello" },
  ]);
  assert.equal(result.text, "OK");
  assert.equal(result.requestedModelId, "openrouter/free");
  assert.equal(result.resolvedModelId, "vendor/resolved:free");
});

test("LLM transport: native Anthropic and Google preserve system instructions", async () => {
  const bodies: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    bodies.push({
      url,
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    if (url.includes("anthropic.test")) {
      return new Response(
        JSON.stringify({
          id: "msg-1",
          type: "message",
          role: "assistant",
          content: [{ type: "text", text: "ANTHROPIC_OK" }],
          model: "claude-test",
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 2, output_tokens: 1 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              role: "model",
              parts: [{ text: "GOOGLE_OK" }],
            },
            finishReason: "STOP",
            index: 0,
          },
        ],
        usageMetadata: {
          promptTokenCount: 2,
          candidatesTokenCount: 1,
          totalTokenCount: 3,
        },
        modelVersion: "gemini-test",
        responseId: "resp-1",
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  await completeProvider(
    { providerId: "anthropic", baseUrl: "https://anthropic.test" },
    "secret",
    "claude-test",
    {
      instructions: "Anthropic system",
      messages: [{ role: "user", content: "Hello" }],
    },
    fetchImpl,
  );
  await completeProvider(
    { providerId: "google", baseUrl: "https://google.test/v1beta" },
    "secret",
    "gemini-test",
    {
      instructions: "Google system",
      messages: [{ role: "user", content: "Hello" }],
    },
    fetchImpl,
  );

  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[0]?.body.system, [
    { type: "text", text: "Anthropic system" },
  ]);
  assert.deepEqual(bodies[0]?.body.messages, [
    { role: "user", content: [{ type: "text", text: "Hello" }] },
  ]);
  assert.deepEqual(bodies[1]?.body.systemInstruction, {
    parts: [{ text: "Google system" }],
  });
  assert.deepEqual(bodies[1]?.body.contents, [
    { role: "user", parts: [{ text: "Hello" }] },
  ]);
});

test("LLM transport: SDK retry is disabled and timeout aborts the request", async () => {
  let rateLimitCalls = 0;
  await assert.rejects(
    () =>
      completeProvider(
        { providerId: "openrouter", baseUrl: "https://openrouter.test/v1" },
        "secret",
        "vendor/model",
        { messages: [{ role: "user", content: "Hello" }] },
        async () => {
          rateLimitCalls += 1;
          return new Response(JSON.stringify({ error: { message: "slow" } }), {
            status: 429,
            headers: {
              "content-type": "application/json",
              "retry-after": "1",
            },
          });
        },
      ),
    (error: unknown) =>
      error instanceof LlmUpstreamError &&
      error.status === 429 &&
      error.retryable === true,
  );
  assert.equal(rateLimitCalls, 1);

  await assert.rejects(
    () =>
      completeProvider(
        { providerId: "openrouter", baseUrl: "https://openrouter.test/v1" },
        "secret",
        "vendor/model",
        {
          messages: [{ role: "user", content: "Hello" }],
          timeoutMs: 10,
        },
        (_input, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () =>
                reject(
                  new DOMException("The operation was aborted", "AbortError"),
                ),
              { once: true },
            );
          }),
      ),
    /таймаут|timeout|aborted/i,
  );
});

test("LLM probe: uses production transport, validates answer and reports resolved model", async () => {
  let body: Record<string, unknown> | undefined;
  const result = await probeProvider(
    { providerId: "openrouter", baseUrl: "https://openrouter.test/v1" },
    "secret",
    "openrouter/free",
    async (_input, init) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          id: "gen-2",
          model: "vendor/live:free",
          choices: [
            {
              message: { role: "assistant", content: "QA_SYSTEM_OK" },
              finish_reason: "stop",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  );
  assert.equal(
    (body?.messages as Array<{ role: string }> | undefined)?.[0]?.role,
    "system",
  );
  assert.equal(result.resolvedModelId, "vendor/live:free");
  assert.equal(result.contractVersion, 2);

  await assert.rejects(
    () =>
      probeProvider(
        { providerId: "openrouter", baseUrl: "https://openrouter.test/v1" },
        "secret",
        "openrouter/free",
        async () =>
          new Response(
            JSON.stringify({
              choices: [
                {
                  message: { role: "assistant", content: "Something else" },
                  finish_reason: "stop",
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      ),
    /не выполнила системную инструкцию/,
  );
});

const EMPTY_LEGACY: LlmConfig = {
  baseUrl: "",
  apiKey: "",
  model: "",
  proBaseUrl: "",
  proApiKey: "",
  proModel: "",
};

function routedSettings(
  routes: Array<{ connectionId: string; modelId: string }>,
): LlmSettingsStore {
  return {
    async resolve() {
      return routes;
    },
    async connectionWithSecret(id: string) {
      return {
        connection: {
          _id: id,
          scope: "platform",
          providerId: id,
          name: id,
          baseUrl: `https://${id}.example/v1`,
          secretEnc: "encrypted",
          enabled: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        secret: "test-secret",
      };
    },
  } as unknown as LlmSettingsStore;
}

test("LLM routing: auth error skips same connection and uses explicit other provider", async () => {
  const calls: string[] = [];
  const client = new RoutedLlmClient(
    routedSettings([
      { connectionId: "first", modelId: "one" },
      { connectionId: "first", modelId: "two" },
      { connectionId: "second", modelId: "three" },
    ]),
    EMPTY_LEGACY,
    {
      now: () => 0,
      sleep: async () => undefined,
      complete: async (connection, _secret, modelId) => {
        calls.push(`${connection.providerId}:${modelId}`);
        if (connection.providerId === "first") {
          throw new LlmUpstreamError("HTTP 401", 401);
        }
        return { text: "OK", requestedModelId: modelId };
      },
    },
  );
  assert.equal(
    await client.forFeature("draft").complete({ messages: [] }),
    "OK",
  );
  assert.deepEqual(calls, ["first:one", "second:three"]);
});

test("LLM routing: 429 retries same route and honors explicit fallback", async () => {
  const calls: string[] = [];
  const sleeps: number[] = [];
  const client = new RoutedLlmClient(
    routedSettings([
      { connectionId: "first", modelId: "one" },
      { connectionId: "second", modelId: "two" },
    ]),
    EMPTY_LEGACY,
    {
      now: () => 0,
      sleep: async (ms) => void sleeps.push(ms),
      complete: async (connection, _secret, modelId) => {
        calls.push(connection.providerId);
        if (connection.providerId === "first") {
          throw new LlmUpstreamError("HTTP 429", 429, 25);
        }
        return { text: "fallback", requestedModelId: modelId };
      },
    },
  );
  assert.equal(
    await client.forFeature("agent").complete({ messages: [] }),
    "fallback",
  );
  assert.deepEqual(calls, ["first", "first", "first", "second"]);
  assert.deepEqual(sleeps, [25, 25]);
});

test("LLM routing: request HTTP 400 never retries or falls back", async () => {
  let calls = 0;
  const client = new RoutedLlmClient(
    routedSettings([
      { connectionId: "first", modelId: "one" },
      { connectionId: "second", modelId: "two" },
    ]),
    EMPTY_LEGACY,
    {
      now: () => 0,
      sleep: async () => undefined,
      complete: async () => {
        calls += 1;
        throw new LlmUpstreamError("HTTP 400", 400);
      },
    },
  );
  await assert.rejects(
    () => client.forFeature("diagnose").complete({ messages: [] }),
    /400/,
  );
  assert.equal(calls, 1);
});

test("LLM routing: local prompt error never retries or falls back", async () => {
  let calls = 0;
  const client = new RoutedLlmClient(
    routedSettings([
      { connectionId: "first", modelId: "one" },
      { connectionId: "second", modelId: "two" },
    ]),
    EMPTY_LEGACY,
    {
      now: () => 0,
      sleep: async () => undefined,
      complete: async () => {
        calls += 1;
        throw new LlmRequestError("invalid local prompt");
      },
    },
  );
  await assert.rejects(
    () =>
      client.forFeature("draft").complete({
        instructions: "system",
        messages: [{ role: "user", content: "hello" }],
      }),
    /invalid local prompt/,
  );
  assert.equal(calls, 1);
});
