import {
  test,
  expect,
  request as pwRequest,
  type APIRequestContext,
} from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { annotateScenario } from "../src/fixtures/scenario";
import { localStack } from "../src/config";
import { meta } from "./shared-chat-search.meta";

annotateScenario(test, meta);

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Reproduces the fixed bug (Olga Yurchak, 08.07): a user shares a chat, another
 * adds it to themselves, and search over the accepted chat must now work.
 *
 * Flow (all client calls go through the local api-gateway on :8000, either
 * directly or via the web dev-server /gateway proxy on :3000):
 *   A: login → create conversation → post a message (normal index path) → share
 *   B: login → accept the share (this is the code path the fix touches) → then,
 *      through the real web UI, open the sidebar search and confirm the accepted
 *      chat is found. Screenshots are captured of the successful search.
 */

const RUN = String(Date.now()).slice(-5);
const PHRASE = `ZEBRAQUEST${RUN}`;
const TOPIC = `Проект ${PHRASE}`;
const CONTENT = `Обсуждаем секретный проект ${PHRASE} и телепортацию грузов на Марс к 2032 году`;

const SHOTS = resolve(here, "..", "screenshots");
mkdirSync(SHOTS, { recursive: true });

/** Read the passwordless verification code the gateway wrote to Mongo. */
function readVerificationCode(email: string): string {
  const js = `print(db.getSiblingDB('users_db').users.findOne({email:'${email}'},{verification_code:1,_id:0}).verification_code)`;
  // execFileSync с массивом аргументов: пароль не попадает в shell-строку.
  return execFileSync(
    "docker",
    [
      "exec",
      localStack.mongoContainer,
      "mongosh",
      "--quiet",
      "-u",
      "admin",
      "-p",
      localStack.mongoPassword,
      "--authenticationDatabase",
      "admin",
      "--eval",
      js,
    ],
    { encoding: "utf8" },
  ).trim();
}

async function login(
  req: APIRequestContext,
  base: string,
  email: string,
): Promise<{ token: string; id: string }> {
  const codeReq = await req.post(`${base}/users/login/code`, {
    data: { email },
    headers: { "Content-Type": "application/json" },
  });
  expect(
    codeReq.ok(),
    `login/code ${email} → ${codeReq.status()}`,
  ).toBeTruthy();
  await new Promise((r) => setTimeout(r, 1200));
  const code = readVerificationCode(email);
  expect(code, `verification code for ${email}`).toMatch(/^\d{4,8}$/);
  const verify = await req.post(`${base}/users/verify`, {
    data: { email, token: code },
    headers: { "Content-Type": "application/json" },
  });
  expect(verify.ok(), `verify ${email} → ${verify.status()}`).toBeTruthy();
  const j = await verify.json();
  return { token: j.tokens.access_token, id: j.user.id };
}

test("shared chat is searchable by the user who added it to themselves", async ({
  browser,
}) => {
  test.skip(
    !localStack.mongoPassword,
    "нужен локальный стек: задай E2E_LOCAL_MONGO_PASSWORD (и подними api-gateway на :8000/:3000)",
  );
  // ── A: seed a source chat via the gateway directly ────────────────────────
  const apiA = await pwRequest.newContext();
  const a = await login(apiA, localStack.gatewayUrl, localStack.searchEmailA);
  const authA = {
    Authorization: `Bearer ${a.token}`,
    "Content-Type": "application/json",
  };

  const convRes = await apiA.post(`${localStack.gatewayUrl}/conversations`, {
    headers: authA,
    data: { topic: TOPIC, bots: [] },
  });
  expect(
    convRes.ok(),
    `create conversation → ${convRes.status()}`,
  ).toBeTruthy();
  const convA = (await convRes.json()).conversation_id as string;

  const msgRes = await apiA.post(
    `${localStack.gatewayUrl}/conversations/${convA}/messages`,
    {
      headers: authA,
      data: {
        content: CONTENT,
        sender_type: "user",
        sender_id: a.id,
        sender_name: "Search Tester A",
      },
    },
  );
  expect(msgRes.ok(), `create message → ${msgRes.status()}`).toBeTruthy();

  const shareRes = await apiA.post(
    `${localStack.gatewayUrl}/conversations/${convA}/share`,
    { headers: authA, data: {} },
  );
  expect(shareRes.ok(), `create share → ${shareRes.status()}`).toBeTruthy();
  const shareToken = (await shareRes.json()).share_token as string;
  expect(shareToken, "share token").toBeTruthy();

  // Baseline: the owner can already find the source chat (indexing pipeline up).
  await expect
    .poll(
      async () => {
        const r = await apiA.get(
          `${localStack.gatewayUrl}/conversations/search?q=${PHRASE}&limit=50`,
          { headers: authA },
        );
        const cs = r.ok() ? ((await r.json()).conversations ?? []) : [];
        return cs.some(
          (c: { conversation_id: string }) => c.conversation_id === convA,
        );
      },
      { timeout: 20_000, intervals: [500, 1000] },
    )
    .toBeTruthy();

  // ── B: in a real browser context, log in via the web proxy so the session ──
  //       cookie is stored for localhost, then accept the shared chat.
  const ctxB = await browser.newContext({
    baseURL: localStack.webUrl,
    viewport: { width: 1440, height: 900 },
    locale: "ru-RU",
  });
  const b = await login(
    ctxB.request,
    "/gateway/api/v1",
    localStack.searchEmailB,
  );
  const authB = {
    Authorization: `Bearer ${b.token}`,
    "Content-Type": "application/json",
  };

  const acceptRes = await ctxB.request.post(
    `/gateway/api/v1/conversations/share/${shareToken}/accept`,
    { headers: authB, data: {} },
  );
  expect(acceptRes.ok(), `accept share → ${acceptRes.status()}`).toBeTruthy();
  const accepted = await acceptRes.json();
  const convB = accepted.conversation_id as string;
  expect(accepted.owner_user_id, "accepted chat is owned by B").toBe(b.id);
  expect(convB, "accepted chat id differs from source").not.toBe(convA);

  // API-level proof: B can find the ACCEPTED (cloned) chat — the fix.
  await expect
    .poll(
      async () => {
        const r = await ctxB.request.get(
          `/gateway/api/v1/conversations/search?q=${PHRASE}&limit=50`,
          { headers: authB },
        );
        const cs = r.ok() ? ((await r.json()).conversations ?? []) : [];
        return cs.some(
          (c: { conversation_id: string }) => c.conversation_id === convB,
        );
      },
      { timeout: 20_000, intervals: [500, 1000] },
    )
    .toBeTruthy();

  // ── B: drive the real web UI and screenshot the successful search ─────────
  const page = await ctxB.newPage();
  await page.goto("/chat", { waitUntil: "domcontentloaded" });

  // Dismiss cookie-consent banner if present (overlays clickable UI).
  try {
    await page
      .getByRole("button", { name: "Принять" })
      .click({ timeout: 4000 });
  } catch {
    /* no banner */
  }

  // The accepted chat should be listed in the sidebar.
  await expect(page.getByText(TOPIC).first()).toBeVisible({ timeout: 20_000 });
  await page.screenshot({
    path: resolve(SHOTS, "1-sidebar-has-shared-chat.png"),
    fullPage: false,
  });

  // Reveal the sidebar search input. The toggle is the header button carrying
  // the search icon (Tailwind arbitrary class z-[7], unique in that header).
  const searchToggle = page.locator('button[class*="z-[7]"]').first();
  await expect(searchToggle).toBeVisible({ timeout: 10_000 });
  await searchToggle.click();

  const searchInput = page.getByPlaceholder("Поиск").first();
  await expect(searchInput).toBeVisible({ timeout: 10_000 });
  await searchInput.fill(PHRASE);

  // The ES-backed sidebar search renders matching snippets (data-testid hook).
  const snippet = page.locator('[data-testid="sidebar-snippet"]').first();
  await expect(snippet).toBeVisible({ timeout: 20_000 });
  await expect(snippet).toContainText("ZEBRAQUEST");
  // The matched conversation's topic is shown alongside the snippet.
  await expect(page.getByText(TOPIC).first()).toBeVisible();

  await page.screenshot({
    path: resolve(SHOTS, "2-search-result-shared-chat.png"),
    fullPage: false,
  });

  // Open the found chat from the search result and screenshot the message.
  await snippet.click();
  await expect(page.getByText(CONTENT).first()).toBeVisible({
    timeout: 20_000,
  });
  await page.screenshot({
    path: resolve(SHOTS, "3-opened-shared-chat-message.png"),
    fullPage: false,
  });

  // eslint-disable-next-line no-console
  console.log(
    `\n[shared-chat-search] phrase=${PHRASE} source=${convA} accepted=${convB} ownerB=${b.id}\n  screenshots in ${SHOTS}\n`,
  );

  await apiA.dispose();
  await ctxB.close();
});
