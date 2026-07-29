import { fileURLToPath } from "node:url";
import type { Route } from "@playwright/test";
import { expect, requireUserAuth, test } from "../../../../src/fixtures/web";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { ChatPage } from "../../../../src/pages";
import { meta } from "./current-csv-routing.meta";

annotateScenario(test, meta);

const csvFixture = fileURLToPath(
  new URL(
    "../../../../fixtures/current-attachment-products.csv",
    import.meta.url,
  ),
);
const uploadedFile = {
  id: "qa-current-csv-file-001",
  name: "current-attachment-products.csv",
  mime: "text/csv",
  size: 64,
  url: "https://files.example.test/download/qa-current-csv-file-001",
};

type AskPayload = {
  conversation_id?: string;
  content?: string;
  files?: Array<{
    id?: string;
    file_id?: string;
    name?: string;
    mime?: string;
    size?: number;
    url?: string;
  }>;
  query_for_bots?: Array<{
    id?: string;
    name?: string | Record<string, string>;
    message_id?: string;
  }>;
};

function successfulUploadBody(): string {
  return JSON.stringify({
    status: "done",
    details: [uploadedFile],
  });
}

async function fulfillAsk(route: Route, payload: AskPayload): Promise<void> {
  const bot = payload.query_for_bots?.[0];
  const conversationId = payload.conversation_id || "qa-conversation";
  const messageId = bot?.message_id || "qa-assistant-message";
  const botId = bot?.id || "qa-pro";
  const body = [
    `event: message\ndata: ${JSON.stringify({
      type: "content",
      content: "CSV accepted by the current-attachment agent flow.",
      conversation_id: conversationId,
      message_id: messageId,
      bot_id: botId,
      bot_name: bot?.name || "PRO",
    })}\n\n`,
    `event: end\ndata: ${JSON.stringify({
      type: "end",
      conversation_id: conversationId,
      message_id: messageId,
      bot_id: botId,
    })}\n\n`,
  ].join("");
  await route.fulfill({
    status: 200,
    contentType: "text/event-stream; charset=utf-8",
    headers: { "cache-control": "no-cache" },
    body,
  });
}

test.describe("web · current CSV attachment routing", () => {
  test.beforeEach(() => requireUserAuth());

  test("uploads before ask and forwards the exact uploaded file identity", async ({
    page,
  }) => {
    const networkOrder: string[] = [];
    let uploadMultipart = "";
    let askPayload: AskPayload | undefined;

    await page.route("**/files/upload/bulk", async (route) => {
      networkOrder.push("upload");
      uploadMultipart = route.request().postData() || "";
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: successfulUploadBody(),
      });
    });
    await page.route("**/llm/user/chat/ask", async (route) => {
      networkOrder.push("ask");
      askPayload = route.request().postDataJSON() as AskPayload;
      await fulfillAsk(route, askPayload);
    });

    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();

    const uploadResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        /\/files\/upload\/bulk(?:[/?]|$)/.test(
          new URL(response.url()).pathname,
        ),
    );
    await chat.attachments.attach(csvFixture);
    expect((await uploadResponse).ok()).toBeTruthy();
    await chat.attachments.waitUploaded(uploadedFile.name);

    const askResponse = chat.composer.waitForAskResponse();
    await chat.composer.send(
      "Add Total = Price multiplied by Quantity and return CSV.",
    );
    expect((await askResponse).ok()).toBeTruthy();

    expect(networkOrder).toEqual(["upload", "ask"]);
    expect(uploadMultipart).toContain(
      'filename="current-attachment-products.csv"',
    );
    expect(askPayload?.content).toBe(
      "Add Total = Price multiplied by Quantity and return CSV.",
    );
    expect(askPayload?.files).toHaveLength(1);
    expect(askPayload?.files?.[0]).toMatchObject({
      id: uploadedFile.id,
      file_id: uploadedFile.id,
      name: uploadedFile.name,
      mime: uploadedFile.mime,
      size: uploadedFile.size,
      url: uploadedFile.url,
    });
  });

  test("does not send ask while the CSV upload is pending", async ({
    page,
  }) => {
    let releaseUpload: (() => void) | undefined;
    let markUploadStarted: (() => void) | undefined;
    let askCount = 0;
    const uploadStarted = new Promise<void>((resolve) => {
      markUploadStarted = resolve;
    });
    const uploadRelease = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });

    await page.route("**/files/upload/bulk", async (route) => {
      markUploadStarted?.();
      await uploadRelease;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: successfulUploadBody(),
      });
    });
    await page.route("**/llm/user/chat/ask", async (route) => {
      askCount += 1;
      const payload = route.request().postDataJSON() as AskPayload;
      await fulfillAsk(route, payload);
    });

    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    await chat.attachments.attach(csvFixture);
    await uploadStarted;

    await chat.composer.input().fill("Process this CSV and return a CSV file.");
    await expect(chat.composer.sendState()).toBeDisabled();
    await page.waitForTimeout(300);
    expect(askCount).toBe(0);

    releaseUpload?.();
    await chat.attachments.waitUploaded(uploadedFile.name);
    await expect(chat.composer.sendState()).toBeEnabled();
    expect(askCount).toBe(0);
  });

  test("does not send ask after the CSV upload fails", async ({ page }) => {
    let askCount = 0;
    await page.route("**/files/upload/bulk", async (route) => {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "qa injected upload failure" }),
      });
    });
    await page.route("**/llm/user/chat/ask", async (route) => {
      askCount += 1;
      const payload = route.request().postDataJSON() as AskPayload;
      await fulfillAsk(route, payload);
    });

    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    const uploadResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        /\/files\/upload\/bulk(?:[/?]|$)/.test(
          new URL(response.url()).pathname,
        ),
    );
    await chat.attachments.attach(csvFixture);
    expect((await uploadResponse).status()).toBe(500);
    await expect(chat.attachments.chip(uploadedFile.name)).toBeVisible();

    const prompt = "Process this CSV and return a CSV file.";
    await chat.composer.input().fill(prompt);
    await chat.composer.sendState().click();
    await page.waitForTimeout(300);

    expect(askCount).toBe(0);
  });
});
