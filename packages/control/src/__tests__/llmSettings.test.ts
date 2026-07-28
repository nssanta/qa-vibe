import assert from "node:assert/strict";
import test from "node:test";
import type { LlmConfig } from "../config.js";
import type { LlmSettingsStore } from "../llm/settings.js";
import {
  assertCustomEndpointAllowed,
  fetchProviderModels,
  LlmUpstreamError,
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
        return { text: "OK" };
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
      complete: async (connection) => {
        calls.push(connection.providerId);
        if (connection.providerId === "first") {
          throw new LlmUpstreamError("HTTP 429", 429, 25);
        }
        return { text: "fallback" };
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
