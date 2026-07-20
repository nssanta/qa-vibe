import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { annotateScenario } from "../src/fixtures/scenario";
import { meta } from "./folder-lifecycle-visible.meta";

annotateScenario(test, meta);

const email = "foldertest@maracuya.ru";
const mongoPassword = "REDACTED";
const testFolder =
  "/Users/vladimirgavrilenko/Downloads/test/lootsoffiles/тестовая папка";

function existingSessionID(): string {
  const expression = `print(db.getSiblingDB('users_db').sessions.findOne({user_id:'6a562d03a30eb4d5be1af347',expires_at:{$gt:new Date()}},{_id:1})._id)`;
  return execFileSync(
    "docker",
    [
      "exec",
      "api-gateway-mongodb-dev",
      "mongosh",
      "--quiet",
      "-u",
      "admin",
      "-p",
      mongoPassword,
      "--authenticationDatabase",
      "admin",
      "--eval",
      expression,
    ],
    { encoding: "utf8" },
  ).trim();
}

function readVerificationCode(): string {
  const expression = `print(db.getSiblingDB('users_db').users.findOne({email:'${email}'},{verification_code:1,_id:0}).verification_code)`;
  return execFileSync(
    "docker",
    [
      "exec",
      "api-gateway-mongodb-dev",
      "mongosh",
      "--quiet",
      "-u",
      "admin",
      "-p",
      mongoPassword,
      "--authenticationDatabase",
      "admin",
      "--eval",
      expression,
    ],
    { encoding: "utf8" },
  ).trim();
}

function clearVerificationCode(): void {
  const expression = `db.getSiblingDB('users_db').users.updateOne({email:'${email}'},{$set:{verification_code:'',verification_expiry:new Date(0)}})`;
  execFileSync("docker", [
    "exec",
    "api-gateway-mongodb-dev",
    "mongosh",
    "--quiet",
    "-u",
    "admin",
    "-p",
    mongoPassword,
    "--authenticationDatabase",
    "admin",
    "--eval",
    expression,
  ]);
}

test("visible voluntary cancellation cleans the large folder upload", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const sessionID = existingSessionID();
  expect(sessionID).toBeTruthy();
  await page.context().addCookies([
    {
      name: "maracuya_session",
      value: sessionID,
      url: "http://localhost:3000",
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
          id: "6a562d03a30eb4d5be1af347",
          email: "foldertest@maracuya.ru",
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
  await page.addInitScript(() => {
    localStorage.setItem(
      "userStore",
      JSON.stringify({
        state: {
          user: {
            id: "6a562d03a30eb4d5be1af347",
            email: "foldertest@maracuya.ru",
            role: "user",
            plan: "air",
          },
          isAuth: true,
        },
        version: 0,
      }),
    );
  });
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
  await input.setInputFiles(testFolder);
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
