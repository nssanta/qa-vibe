/**
 * Юнит-тесты клиента «зрения» ИИ-агента (`llm/webFetch.ts`): конфигурация,
 * успешный запрос (+ обрезка markdown), сетевой ретрай, HTTP-ошибка (без
 * ретрая), таймаут.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { HttpWebFetchClient } from "../llm/webFetch.js";

test("isConfigured: false при пустом baseUrl, true при непустом", () => {
  assert.equal(
    new HttpWebFetchClient({ baseUrl: "", token: "" }).isConfigured(),
    false,
  );
  assert.equal(
    new HttpWebFetchClient({ baseUrl: "http://x", token: "" }).isConfigured(),
    true,
  );
});

test("fetchPage: не сконфигурирован → error без сетевого вызова", async () => {
  let called = false;
  const client = new HttpWebFetchClient(
    { baseUrl: "", token: "" },
    (async () => {
      called = true;
      return new Response("", { status: 200 });
    }) as unknown as typeof fetch,
  );
  const result = await client.fetchPage("https://example.com");
  assert.equal(called, false);
  assert.match(result.error ?? "", /не сконфигурирован/);
});

test("fetchPage: успешный запрос → markdown, POST-тело и заголовок токена корректны", async () => {
  let capturedUrl = "";
  let capturedInit: RequestInit | undefined;
  const client = new HttpWebFetchClient(
    { baseUrl: "http://web-search-engine.local/", token: "secret-token" },
    (async (url: string, init?: RequestInit) => {
      capturedUrl = url;
      capturedInit = init;
      return new Response(
        JSON.stringify({ markdown: "# Заголовок страницы" }),
        {
          status: 200,
        },
      );
    }) as unknown as typeof fetch,
  );
  const result = await client.fetchPage("https://target.example/chat");
  assert.equal(result.markdown, "# Заголовок страницы");
  assert.equal(result.error, undefined);
  // Слэш baseUrl нормализован (не задвоен).
  assert.equal(capturedUrl, "http://web-search-engine.local/api/v1/web/fetch");
  assert.equal(capturedInit?.method, "POST");
  const headers = capturedInit?.headers as Record<string, string>;
  assert.equal(headers["x-service-token"], "secret-token");
  const body = JSON.parse(String(capturedInit?.body)) as {
    url: string;
    format: string;
    render_mode: string;
  };
  assert.deepEqual(body, {
    url: "https://target.example/chat",
    format: "markdown",
    render_mode: "auto",
  });
});

test("fetchPage: markdown длиннее 8000 символов обрезается", async () => {
  const long = "a".repeat(9000);
  const client = new HttpWebFetchClient(
    { baseUrl: "http://x", token: "" },
    (async () =>
      new Response(JSON.stringify({ markdown: long }), {
        status: 200,
      })) as unknown as typeof fetch,
  );
  const result = await client.fetchPage("https://example.com");
  assert.equal(result.markdown?.length, 8000);
});

test("fetchPage: HTTP-ошибка → error БЕЗ ретрая (ровно один вызов)", async () => {
  let calls = 0;
  const client = new HttpWebFetchClient(
    { baseUrl: "http://x", token: "" },
    (async () => {
      calls += 1;
      return new Response("upstream boom", { status: 502 });
    }) as unknown as typeof fetch,
  );
  const result = await client.fetchPage("https://example.com");
  assert.equal(calls, 1);
  assert.match(result.error ?? "", /HTTP 502/);
  assert.match(result.error ?? "", /upstream boom/);
});

test("fetchPage: сетевая ошибка на первой попытке → ретрай → успех со второй", async () => {
  let calls = 0;
  const client = new HttpWebFetchClient(
    { baseUrl: "http://x", token: "" },
    (async () => {
      calls += 1;
      if (calls === 1) throw new Error("ECONNRESET");
      return new Response(JSON.stringify({ markdown: "ok" }), { status: 200 });
    }) as unknown as typeof fetch,
  );
  const result = await client.fetchPage("https://example.com");
  assert.equal(calls, 2);
  assert.equal(result.markdown, "ok");
  assert.equal(result.error, undefined);
});

test("fetchPage: сетевая ошибка на ОБЕИХ попытках → error, ровно 2 вызова", async () => {
  let calls = 0;
  const client = new HttpWebFetchClient(
    { baseUrl: "http://x", token: "" },
    (async () => {
      calls += 1;
      throw new Error("ECONNRESET");
    }) as unknown as typeof fetch,
  );
  const result = await client.fetchPage("https://example.com");
  assert.equal(calls, 2);
  assert.match(result.error ?? "", /сетевая ошибка/);
});

// ── SSRF-гвард (код-ревью FIX7): валидация URL ДО пересылки ────────────────

/** URL, которые SSRF-гвард обязан отклонить (см. llm/webFetch.ts assertSafeUrl). */
const BLOCKED_URLS = [
  "ftp://example.com/file", // недопустимая схема
  "file:///etc/passwd", // недопустимая схема
  "http://localhost/", // localhost по имени
  "http://127.0.0.1/", // loopback IPv4
  "http://127.0.0.1:8080/admin",
  "http://0.0.0.0/", // unspecified
  "http://10.0.0.5/", // частная сеть 10/8
  "http://172.16.0.1/", // частная сеть 172.16/12
  "http://172.31.255.255/", // верхняя граница 172.16/12
  "http://192.168.1.1/", // частная сеть 192.168/16
  "http://169.254.169.254/latest/meta-data/", // метаданные облака (link-local)
  "http://metadata/computeMetadata/v1/", // метаданные облака по имени хоста
  "http://metadata.google.internal/computeMetadata/v1/",
  "http://[::1]/", // loopback IPv6
  "http://[fc00::1]/", // ULA IPv6
  "http://[fe80::1]/", // link-local IPv6
];

/** URL, которые SSRF-гвард обязан пропустить (публичные адреса/схемы). */
const ALLOWED_URLS = [
  "https://example.com/page",
  "http://example.com/page",
  "https://8.8.8.8/",
  "https://171.16.0.1/", // похоже на 172.16/12, но НЕ входит (171 ≠ 172)
  "https://192.169.1.1/", // похоже на 192.168/16, но НЕ входит (169 ≠ 168)
];

for (const url of BLOCKED_URLS) {
  test(`fetchPage: SSRF-гвард отклоняет запрещённый URL "${url}" (без сетевого вызова)`, async () => {
    let called = false;
    const client = new HttpWebFetchClient(
      { baseUrl: "http://x", token: "" },
      (async () => {
        called = true;
        return new Response(JSON.stringify({ markdown: "ok" }), {
          status: 200,
        });
      }) as unknown as typeof fetch,
    );
    await assert.rejects(() => client.fetchPage(url));
    assert.equal(
      called,
      false,
      "запрос не должен был уйти в web-search-engine",
    );
  });
}

for (const url of ALLOWED_URLS) {
  test(`fetchPage: SSRF-гвард пропускает разрешённый URL "${url}"`, async () => {
    let called = false;
    const client = new HttpWebFetchClient(
      { baseUrl: "http://x", token: "" },
      (async () => {
        called = true;
        return new Response(JSON.stringify({ markdown: "ok" }), {
          status: 200,
        });
      }) as unknown as typeof fetch,
    );
    const result = await client.fetchPage(url);
    assert.equal(called, true, "запрос должен был уйти в web-search-engine");
    assert.equal(result.markdown, "ok");
  });
}

test("fetchPage: таймаут (AbortError) трактуется как сетевая ошибка (ретраится)", async () => {
  let calls = 0;
  const client = new HttpWebFetchClient(
    { baseUrl: "http://x", token: "" },
    (async () => {
      calls += 1;
      const err = new Error("aborted");
      err.name = "AbortError";
      throw err;
    }) as unknown as typeof fetch,
  );
  const result = await client.fetchPage("https://example.com");
  assert.equal(calls, 2);
  assert.match(result.error ?? "", /таймаут/);
});
