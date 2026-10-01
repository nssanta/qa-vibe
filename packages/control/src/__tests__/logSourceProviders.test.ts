/**
 * Юнит-тесты провайдер-абстракции источника логов (задача #42):
 *  - общий LogQL-билдер (`observability/logql.ts`) — селектор/параметры/парсинг;
 *  - провайдеры `grafana-loki`/`loki` (`observability/providers.ts`) — URL,
 *    basic-auth, кастомный serviceLabel/extraLabels;
 *  - реестр `createLogProvider` — `"none"`/неизвестный provider → null;
 *  - обратная совместимость `loki.ts` (queryLoki/lokiTargetFromEnv) —
 *    поведение НЕ изменилось после рефакторинга на общий logql.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildLogQlSelector,
  buildQueryRangeParams,
  escapeLogql,
  fetchLogQlRange,
} from "../observability/logql.js";
import {
  createDirectLokiProvider,
  createGrafanaLokiProvider,
  createLogProvider,
} from "../observability/providers.js";
import { lokiTargetFromEnv, queryLoki } from "../observability/loki.js";
import type { LogSourceConfig } from "../store/types.js";

// ── logql.ts: билдер запроса ────────────────────────────────────────────────

test("escapeLogql: экранирует спецсимволы regex/кавычки", () => {
  assert.equal(escapeLogql('a"b\\c'), 'a\\"b\\\\c');
  assert.equal(escapeLogql("a.b*c"), "a\\.b\\*c");
});

test("buildLogQlSelector: без extraLabels — только сервисный лейбл", () => {
  assert.equal(
    buildLogQlSelector("service_name", "llm-orchestrator-dev"),
    '{service_name="llm-orchestrator-dev"}',
  );
});

test("buildLogQlSelector: с extraLabels — добавляются следом за сервисным", () => {
  assert.equal(
    buildLogQlSelector("service_name", "web", { namespace: "prod", pod: "x" }),
    '{service_name="web", namespace="prod", pod="x"}',
  );
});

test("buildQueryRangeParams: без contains — нет |~, окно/лимит/направление корректны", () => {
  const from = new Date("2026-01-01T00:00:00.000Z");
  const to = new Date("2026-01-01T01:00:00.000Z");
  const params = buildQueryRangeParams('{service_name="x"}', {
    from,
    to,
    limit: 42,
  });
  assert.equal(params.get("query"), '{service_name="x"}');
  assert.equal(params.get("start"), `${from.getTime()}000000`);
  assert.equal(params.get("end"), `${to.getTime()}000000`);
  assert.equal(params.get("limit"), "42");
  assert.equal(params.get("direction"), "backward");
});

test("buildQueryRangeParams: с contains — добавляет экранированный |~ фильтр; лимит по умолчанию 100", () => {
  const from = new Date();
  const to = new Date();
  const params = buildQueryRangeParams('{service_name="x"}', {
    from,
    to,
    contains: 'error "boom"',
  });
  assert.equal(params.get("query"), '{service_name="x"} |~ "error \\"boom\\""');
  assert.equal(params.get("limit"), "100");
});

test("fetchLogQlRange: успешный ответ — парсит values в LogLine[] с проставленным service", async () => {
  const fakeFetch = (async () =>
    new Response(
      JSON.stringify({
        data: { result: [{ values: [["1735689600000000000", "hello"]] }] },
      }),
      { status: 200 },
    )) as unknown as typeof fetch;
  const lines = await fetchLogQlRange(
    "https://example.com/query_range",
    new URLSearchParams({ query: "x" }),
    "Basic abc",
    "svc-dev",
    fakeFetch,
  );
  assert.equal(lines.length, 1);
  assert.equal(lines[0]?.line, "hello");
  assert.equal(lines[0]?.service, "svc-dev");
  assert.equal(lines[0]?.ts.getTime(), 1735689600000);
});

test("fetchLogQlRange: HTTP-ошибка — одна диагностическая строка, не бросает", async () => {
  const fakeFetch = (async () =>
    new Response("boom", { status: 502 })) as unknown as typeof fetch;
  const lines = await fetchLogQlRange(
    "https://example.com/query_range",
    new URLSearchParams({ query: "x" }),
    undefined,
    "svc",
    fakeFetch,
  );
  assert.equal(lines.length, 1);
  assert.match(lines[0]!.line, /HTTP 502/);
  assert.equal(lines[0]!.service, "svc");
});

test("fetchLogQlRange: заголовок Authorization пробрасывается ровно тогда, когда задан", async () => {
  let seenAuth: string | undefined;
  const fakeFetch = (async (_url: string, init?: RequestInit) => {
    seenAuth = (init?.headers as Record<string, string> | undefined)
      ?.Authorization;
    return new Response(JSON.stringify({ data: { result: [] } }), {
      status: 200,
    });
  }) as unknown as typeof fetch;
  await fetchLogQlRange(
    "https://x",
    new URLSearchParams(),
    "Basic zzz",
    "svc",
    fakeFetch,
  );
  assert.equal(seenAuth, "Basic zzz");
  await fetchLogQlRange(
    "https://x",
    new URLSearchParams(),
    undefined,
    "svc",
    fakeFetch,
  );
  assert.equal(seenAuth, undefined);
});

// ── providers.ts: grafana-loki / loki / реестр ──────────────────────────────

test("createGrafanaLokiProvider: URL через datasource-proxy, basic-auth из user/password, дефолтный serviceLabel", async () => {
  let seenUrl = "";
  let seenAuth: string | undefined;
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    seenUrl = url;
    seenAuth = (init?.headers as Record<string, string> | undefined)
      ?.Authorization;
    return new Response(JSON.stringify({ data: { result: [] } }), {
      status: 200,
    });
  }) as unknown as typeof fetch;
  const cfg: LogSourceConfig = {
    provider: "grafana-loki",
    url: "https://grafana.example.com/",
    user: "admin",
    password: "secret",
    datasourceUid: "UID123",
  };
  const provider = createGrafanaLokiProvider(cfg, fakeFetch);
  const lines = await provider.fetchLogs({
    services: ["llm-orchestrator-prod"],
    from: new Date(),
    to: new Date(),
  });
  assert.deepEqual(lines, []);
  assert.ok(
    seenUrl.startsWith(
      "https://grafana.example.com/api/datasources/proxy/uid/UID123/loki/api/v1/query_range?",
    ),
  );
  assert.equal(
    new URL(seenUrl).searchParams.get("query"),
    '{service_name="llm-orchestrator-prod"}',
  );
  assert.equal(
    seenAuth,
    "Basic " + Buffer.from("admin:secret").toString("base64"),
  );
});

test("createGrafanaLokiProvider: кастомный serviceLabel + extraLabels попадают в селектор", async () => {
  let seenUrl = "";
  const fakeFetch = (async (url: string) => {
    seenUrl = url;
    return new Response(JSON.stringify({ data: { result: [] } }), {
      status: 200,
    });
  }) as unknown as typeof fetch;
  const cfg: LogSourceConfig = {
    provider: "grafana-loki",
    url: "https://g.example",
    user: "u",
    password: "p",
    datasourceUid: "uid",
    serviceLabel: "job",
    extraLabels: { namespace: "qa" },
  };
  const provider = createGrafanaLokiProvider(cfg, fakeFetch);
  await provider.fetchLogs({
    services: ["svc"],
    from: new Date(),
    to: new Date(),
  });
  assert.equal(
    new URL(seenUrl).searchParams.get("query"),
    '{job="svc", namespace="qa"}',
  );
});

test("createDirectLokiProvider: URL напрямую в Loki (без Grafana-proxy), без auth-заголовка при пустых user/password", async () => {
  let seenUrl = "";
  let seenAuth: string | undefined;
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    seenUrl = url;
    seenAuth = (init?.headers as Record<string, string> | undefined)
      ?.Authorization;
    return new Response(JSON.stringify({ data: { result: [] } }), {
      status: 200,
    });
  }) as unknown as typeof fetch;
  const cfg: LogSourceConfig = {
    provider: "loki",
    url: "http://loki.internal:3100",
  };
  const provider = createDirectLokiProvider(cfg, fakeFetch);
  await provider.fetchLogs({
    services: ["svc"],
    from: new Date(),
    to: new Date(),
  });
  assert.ok(
    seenUrl.startsWith("http://loki.internal:3100/loki/api/v1/query_range?"),
  );
  assert.equal(seenAuth, undefined);
});

test("createDirectLokiProvider: basic-auth добавляется, если задан user/password", async () => {
  let seenAuth: string | undefined;
  const fakeFetch = (async (_url: string, init?: RequestInit) => {
    seenAuth = (init?.headers as Record<string, string> | undefined)
      ?.Authorization;
    return new Response(JSON.stringify({ data: { result: [] } }), {
      status: 200,
    });
  }) as unknown as typeof fetch;
  const cfg: LogSourceConfig = {
    provider: "loki",
    url: "http://loki.internal:3100",
    user: "u",
    password: "p",
  };
  await createDirectLokiProvider(cfg, fakeFetch).fetchLogs({
    services: ["svc"],
    from: new Date(),
    to: new Date(),
  });
  assert.equal(seenAuth, "Basic " + Buffer.from("u:p").toString("base64"));
});

test("createGrafanaLokiProvider/createDirectLokiProvider: несколько сервисов — сливает и сортирует по времени", async () => {
  const responses: Record<string, [string, string][]> = {
    a: [["2000000000000000", "second"]],
    b: [["1000000000000000", "first"]],
  };
  const fakeFetch = (async (url: string) => {
    const svc = new URL(url).searchParams.get("query")!.includes('"a"')
      ? "a"
      : "b";
    return new Response(
      JSON.stringify({ data: { result: [{ values: responses[svc] }] } }),
      { status: 200 },
    );
  }) as unknown as typeof fetch;
  const cfg: LogSourceConfig = { provider: "loki", url: "http://loki" };
  const lines = await createDirectLokiProvider(cfg, fakeFetch).fetchLogs({
    services: ["a", "b"],
    from: new Date(),
    to: new Date(),
  });
  assert.deepEqual(
    lines.map((l) => l.line),
    ["first", "second"],
  ); // отсортировано по ts
});

test("createLogProvider: реестр возвращает провайдер по имени, null для none/неизвестного", () => {
  assert.ok(
    createLogProvider({
      provider: "grafana-loki",
      url: "https://g",
      user: "u",
      password: "p",
      datasourceUid: "uid",
    }),
  );
  assert.ok(createLogProvider({ provider: "loki", url: "http://loki" }));
  assert.equal(createLogProvider({ provider: "none" }), null);
  assert.equal(
    createLogProvider({
      provider: "unknown-future-provider",
    } as unknown as LogSourceConfig),
    null,
  );
});

// ── loki.ts: обратная совместимость после рефакторинга на logql.ts ─────────

test("lokiTargetFromEnv: не сконфигурировано → null; сконфигурировано → LokiTarget как раньше", () => {
  assert.equal(lokiTargetFromEnv("dev", {}), null);
  const target = lokiTargetFromEnv("dev", {
    QA_GRAFANA_URL_DEV: "https://grafana.atlas.example.test",
    QA_GRAFANA_USER_DEV: "admin",
    QA_GRAFANA_PASSWORD_DEV: "pass",
    QA_LOKI_UID: "P8E80F9AEF21F6940",
    QA_LOKI_SUFFIX_DEV: "-dev",
  });
  assert.deepEqual(target, {
    grafanaUrl: "https://grafana.atlas.example.test",
    user: "admin",
    password: "pass",
    datasourceUid: "P8E80F9AEF21F6940",
    serviceSuffix: "-dev",
  });
});

test("queryLoki: URL/суффикс/лейбл — поведение НЕ изменилось (Grafana datasource-proxy, service_name, суффикс стенда)", async () => {
  let seenUrl = "";
  const fakeFetch = (async (url: string) => {
    seenUrl = url;
    return new Response(
      JSON.stringify({
        data: { result: [{ values: [["1000000000000000", "line1"]] }] },
      }),
      { status: 200 },
    );
  }) as unknown as typeof fetch;
  const lines = await queryLoki(
    {
      grafanaUrl: "https://grafana.atlas.example.test",
      datasourceUid: "UID",
      user: "admin",
      password: "pw",
      serviceSuffix: "-dev",
    },
    { services: ["llm-orchestrator"], from: new Date(), to: new Date() },
    fakeFetch,
  );
  assert.ok(
    seenUrl.startsWith(
      "https://grafana.atlas.example.test/api/datasources/proxy/uid/UID/loki/api/v1/query_range?",
    ),
  );
  assert.equal(
    new URL(seenUrl).searchParams.get("query"),
    '{service_name="llm-orchestrator-dev"}',
  );
  assert.equal(lines[0]?.service, "llm-orchestrator-dev");
});
