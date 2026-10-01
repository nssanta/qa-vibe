import { readFile, stat } from "node:fs/promises";
import { test, expect } from "@playwright/test";
import { captureBrowserSession } from "../../src/auth/captureSession";
import { customStorageState } from "../../src/customSession";

test("authorized UI state capture restores only the selected browser session", async ({
  browser,
  baseURL,
}, testInfo) => {
  const outPath = testInfo.outputPath("captured-session.json");
  let confirmed = false;
  await captureBrowserSession(
    { url: baseURL!, outPath, headless: true, readySelector: "#name" },
    async (page) => {
      await page.getByLabel("Your name").fill("Captured fixture");
      await page.getByRole("button", { name: "Create demo order" }).click();
      await expect(page.getByRole("status")).toHaveText(
        "Order ready for Captured fixture",
      );
      await page
        .context()
        .addCookies([
          { name: "fixture-session", value: "synthetic-only", url: baseURL! },
        ]);
      await page.evaluate(
        () =>
          new Promise<void>((resolve, reject) => {
            const request = indexedDB.open("fixture-session", 1);
            request.onupgradeneeded = () =>
              request.result.createObjectStore("state");
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
              const db = request.result;
              const tx = db.transaction("state", "readwrite");
              tx.objectStore("state").put("synthetic-only", "identity");
              tx.oncomplete = () => {
                db.close();
                resolve();
              };
              tx.onerror = () => reject(tx.error);
            };
          }),
      );
      confirmed = true;
    },
  );
  expect(confirmed).toBe(true);
  const state = JSON.parse(await readFile(outPath, "utf8"));
  expect(
    state.cookies.some(
      (cookie: { name: string }) => cookie.name === "fixture-session",
    ),
  ).toBe(true);
  expect(state.origins[0].indexedDB[0].name).toBe("fixture-session");
  if (process.platform !== "win32")
    expect((await stat(outPath)).mode & 0o777).toBe(0o600);
  const selected = await browser.newContext({
    storageState: customStorageState({
      QA_CUSTOM_AUTH_MODE: "login",
      QA_CUSTOM_STORAGE_STATE: outPath,
    }),
  });
  const guest = await browser.newContext({
    storageState: customStorageState({
      QA_CUSTOM_AUTH_MODE: "guest",
      QA_CUSTOM_STORAGE_STATE: outPath,
    }),
  });
  try {
    const page = await selected.newPage();
    await page.goto(baseURL!);
    await expect(page.getByRole("status")).toHaveText(
      "Order ready for Captured fixture",
    );
    const guestPage = await guest.newPage();
    await guestPage.goto(baseURL!);
    await expect(guestPage.getByRole("status")).toHaveText("Ready to test");
    expect(await guest.cookies()).toEqual([]);
  } finally {
    await selected.close();
    await guest.close();
  }
});

test("cancelled capture never saves a snapshot", async ({
  baseURL,
}, testInfo) => {
  const outPath = testInfo.outputPath("cancelled-session.json");
  await expect(
    captureBrowserSession(
      { url: baseURL!, outPath, headless: true },
      async () => {
        throw new Error("User cancelled capture");
      },
    ),
  ).rejects.toThrow("User cancelled capture");
  await expect(stat(outPath)).rejects.toMatchObject({ code: "ENOENT" });
});
