import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { annotateScenario } from "../src/fixtures/scenario";
import { localStack } from "../src/config";
import { meta } from "./folder-lifecycle-visible.meta";

annotateScenario(test, meta);

/** Достаёт из Mongo локального шлюза активную сессию тест-аккаунта (по user_id). */
function existingSessionID(): string {
  const expression = `print(db.getSiblingDB('users_db').sessions.findOne({user_id:'${localStack.folderTestUserId}',expires_at:{$gt:new Date()}},{_id:1})._id)`;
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
      expression,
    ],
    { encoding: "utf8" },
  ).trim();
}

test("visible voluntary cancellation cleans the large folder upload", async ({
  page,
}) => {
  test.skip(
    !localStack.mongoPassword ||
      !localStack.folderTestPath ||
      !localStack.folderTestUserId,
    "нужен локальный стек: задай E2E_LOCAL_MONGO_PASSWORD + E2E_LOCAL_TEST_FOLDER_PATH + E2E_FOLDER_TEST_USER_ID",
  );
  test.setTimeout(300_000);
  const sessionID = existingSessionID();
  expect(sessionID).toBeTruthy();
  await page.context().addCookies([
    {
      name: "maracuya_session",
      value: sessionID,
      url: localStack.webUrl,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page
    .context()
    .setExtraHTTPHeaders({ Authorization: `Bearer ${sessionID}` });
  await page.route("**/users/session/bootstrap", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        user: {
          id: localStack.folderTestUserId,
          email: localStack.folderTestEmail,
          role: "user",
          plan: "air",
          is_active: true,
          is_email_verified: true,
        },
        tokens: {
          access_token: sessionID,
          refresh_token: "",
          expires_in: 5184000,
          token_type: "bearer",
        },
      }),
    });
  });
  await page.addInitScript(
    (u) => {
      localStorage.setItem(
        "userStore",
        JSON.stringify({
          state: {
            user: { id: u.id, email: u.email, role: "user", plan: "air" },
            isAuth: true,
          },
          version: 0,
        }),
      );
    },
    { id: localStack.folderTestUserId, email: localStack.folderTestEmail },
  );
  await page.goto("/chat", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2500);
  const acceptCookies = page.getByRole("button", { name: "Принять" });
  if (await acceptCookies.isVisible().catch(() => false))
    await acceptCookies.click();

  await expect(page.getByText("Папки", { exact: true }).first()).toBeVisible({
    timeout: 20_000,
  });
  await page.getByText("Папки", { exact: true }).first().click();
  await expect(
    page.getByText("Новая папка", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Работайте с документами, файлами и изображениями в одном месте.",
    ),
  ).toBeHidden();
  await expect(
    page.getByText("Чтобы разблокировать все функции maracuya."),
  ).toBeHidden();
  await page.getByText("Новая папка", { exact: true }).first().click();
  const input = page.locator('input[type="file"]').last();
  await expect(input).toBeAttached({ timeout: 20_000 });
  await input.evaluate((element) =>
    element.setAttribute("webkitdirectory", ""),
  );
  await input.setInputFiles(localStack.folderTestPath);
  await expect(page.getByText(/из 200 (?:MB|МБ)/).first()).toBeVisible({
    timeout: 60_000,
  });
  await page.waitForTimeout(10_000);
  await page
    .getByRole("button", { name: "Отмена", exact: true })
    .last()
    .click();
  await expect(page.getByPlaceholder("Введите название папки...")).toBeHidden({
    timeout: 180_000,
  });
  await page.waitForTimeout(10_000);
});
