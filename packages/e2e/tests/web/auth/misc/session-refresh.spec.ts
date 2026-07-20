import { test, expect, requireUserAuth } from "../../../../src/fixtures/web";
import { urls } from "../../../../src/config";
import { ChatPage } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { meta } from "./session-refresh.meta";

annotateScenario(test, meta);

/** GET /users/me через гейтвей с Origin веб-клиента — резолвит роль сессии. */
async function fetchSessionRole(
  page: import("@playwright/test").Page,
): Promise<string | undefined> {
  const res = await page.request.get(
    `${urls.api.replace("/api/v1", "/private/api/v1")}/users/me`,
    { headers: { Origin: urls.web } },
  );
  expect(res.ok(), `GET /users/me → ${res.status()}`).toBeTruthy();
  const me = (await res.json()) as { role?: string };
  return me.role;
}

test.describe("web · misc · сессия переживает reload", () => {
  test.beforeEach(() => requireUserAuth());

  test("залогиненная сессия остаётся авторизованной после F5, композер работает", async ({
    page,
  }) => {
    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();

    await expect(chat.loginCta()).toHaveCount(0);
    expect(await fetchSessionRole(page)).not.toBe("guest");

    await page.reload({ waitUntil: "domcontentloaded" });
    await chat.waitReady();

    await expect(chat.loginCta()).toHaveCount(0);
    expect(await fetchSessionRole(page)).not.toBe("guest");

    // «Новый чат» гарантирует чистый композер (на общем dev-аккаунте после
    // reload могла открыться чужая/старая переписка с черновиком в поле ввода).
    await chat.sidebar.newChatButton().click();
    await chat.waitReady();

    // Композер интерактивен после reload: пустое поле держит кнопку отправки
    // disabled (canSend=false), ввод текста включает её — без реальной отправки.
    await expect(chat.composer.sendState()).toBeDisabled();
    await chat.composer.input().fill("проверка композера после reload");
    await expect(chat.composer.sendState()).toBeEnabled();
  });
});
