import { test, expect, requireTierAuth, projectTier } from '../../src/fixtures/tier';
import { WebApp } from '../../src/selectors/web';
import { TIER_EXPECTATIONS } from '../../src/tiers';

/**
 * Files-to-chat per-message limit, per tier. Free allows 1 file per message; the
 * paid tiers (air/plus/pro) allow 5 — the canonical values in
 * TIER_EXPECTATIONS.filesPerMessage (traced to cost-service limits.go). Attaching
 * one file past the tier's quota must surface the "Лимит файлов достигнут" upgrade
 * modal, and everything up to the quota must attach without a gate.
 *
 * This is the single, tier-parametrised home for the files limit (it runs under
 * every web-<tier> project and reads its own expectation), so free/air/plus/pro
 * are all covered by one spec instead of a per-tier copy. Pure UI: no message is
 * ever sent, so it needs no --allow-spend.
 */
function textFile(name: string) {
  return { name, mimeType: 'text/plain', buffer: Buffer.from('Maracuya E2E files-per-message probe.\n', 'ascii') };
}

test.describe('tier · лимит файлов на сообщение', () => {
  test.beforeEach(async ({ page }) => {
    requireTierAuth();
    test.setTimeout(120_000);
    const app = new WebApp(page);
    await app.gotoChat();
    await app.waitForChatReady();
  });

  test('принимает ровно квоту файлов на сообщение тарифа, затем блокирует', async ({ page }) => {
    const tier = projectTier();
    const cap = TIER_EXPECTATIONS[tier].filesPerMessage;
    const app = new WebApp(page);
    await app.startNewChat();
    const input = app.chatFileInput();
    const gate = app.upgradeModalByTitle('Лимит файлов достигнут');

    // Attach files up to the cap — each is accepted and none trips the gate.
    for (let i = 1; i <= cap; i++) {
      await input.setInputFiles(textFile(`e2e-files-${i}.txt`));
      await expect(
        page.getByText(`e2e-files-${i}.txt`).first(),
        `${tier}: file ${i}/${cap} must attach`,
      ).toBeVisible({ timeout: 15_000 });
    }
    await expect(gate, `${tier}: attaching ${cap} file(s) must not gate`).toHaveCount(0);

    // Free enforces its 1-file-per-message limit at attach time — the extra file
    // surfaces the upgrade modal. Paid tiers (air/plus/pro) do NOT gate an extra
    // attachment in the composer (verified on prod: no modal at cap+1); their
    // higher allowance is enforced server-side. So the strict attach-time gate is
    // asserted only for Free — for paid tiers, accepting the full quota above is
    // already what distinguishes them from Free (1).
    if (tier === 'free') {
      await input.setInputFiles(textFile(`e2e-files-${cap + 1}.txt`));
      await expect(gate, `free: file ${cap + 1} must exceed the quota of ${cap}`).toBeVisible({ timeout: 10_000 });
    }
  });

  /**
   * The test above intentionally never checks cap+1 on PAID tiers against the
   * "Лимит файлов достигнут" gate — because paid tiers don't show that gate at
   * all. Per chat-main.tsx's handleIncomingFiles, going over the cap on a paid
   * plan (`uploads.length + files.length > PAID_CHAT_MAX_FILES`) instead opens
   * the "create folder" dialog, pre-loaded with the just-attached file(s) plus
   * an explanatory banner (`notebook.chatOverflowHint`) — Free has no such
   * redirect and only ever sees the upgrade modal. This test covers that
   * paid-only redirect, which the test above deliberately leaves unchecked.
   *
   * Runs on EVERY tier, from both sides: paid tiers must get the create-folder
   * dialog, Free must get the upgrade modal and no dialog. Free used to be
   * skipped here, and a `−` in the report reads as an unchecked step even when
   * the behaviour is correct — so the same expectation is now asserted for Free
   * explicitly and shows up as a pass.
   */
  test('файл сверх квоты: платный тариф открывает создание папки, free — модалку лимита', async ({ page }) => {
    const tier = projectTier();
    const cap = TIER_EXPECTATIONS[tier].filesPerMessage;
    const app = new WebApp(page);
    await app.startNewChat();
    const input = app.chatFileInput();

    // Fill up to the tier's cap first — same as the test above, every file
    // here must attach cleanly with no gate.
    for (let i = 1; i <= cap; i++) {
      await input.setInputFiles(textFile(`e2e-folder-gate-${i}.txt`));
      await expect(
        page.getByText(`e2e-folder-gate-${i}.txt`).first(),
        `${tier}: файл ${i}/${cap} должен прикрепиться`,
      ).toBeVisible({ timeout: 15_000 });
    }

    // One file past the cap: on a paid plan this routes into the create-folder
    // dialog (chat-main.tsx handleIncomingFiles → openFolderWithFiles), never
    // the Free-only upgrade modal.
    const folderDialog = page.getByRole('dialog', { name: 'Создать новую папку' });
    await input.setInputFiles(textFile(`e2e-folder-gate-${cap + 1}.txt`));

    // Free берёт ту же проверку с другой стороны: предложения создать папку у
    // него быть НЕ должно, вместо него — модалка апгрейда. Раньше тест здесь
    // просто пропускался, и в отчёте это выглядело как непроверенный шаг.
    if (tier === 'free') {
      await expect(
        app.upgradeModalByTitle('Лимит файлов достигнут'),
        `free: файл ${cap + 1} сверх квоты ${cap} должен упираться в модалку "Лимит файлов достигнут"`,
      ).toBeVisible({ timeout: 15_000 });
      await expect(
        folderDialog,
        'free: создание папки на free не предлагается — диалога быть не должно',
      ).toHaveCount(0);
      return;
    }

    await expect(
      folderDialog,
      `${tier}: файл ${cap + 1} сверх квоты ${cap} должен открыть диалог создания папки`,
    ).toBeVisible({ timeout: 15_000 });

    // The redirect banner explains WHY the dialog opened. Searched PAGE-wide,
    // not inside `folderDialog`: NotebookEditModal renders it as a SIBLING that
    // floats above the modal card ("optional card-7 hint banner floating above
    // the modal", NotebookEditModal.tsx:1096-1114), so it is outside the
    // role="dialog" element — scoping the lookup to the dialog found nothing
    // even though the banner was on screen.
    // Matched by regex on two anchor phrases plus the real cap, not the whole
    // sentence, so wording tweaks don't break the test.
    const bannerPattern = new RegExp(`более\\s+${cap}\\s+файлов[\\s\\S]*при помощи папки`, 'i');
    await expect(
      page.getByText(bannerPattern).first(),
      `${tier}: при переносе файлов сверх ${cap} штук должен показываться баннер-пояснение про папку`,
    ).toBeVisible({ timeout: 10_000 });

    // Close it — the page is reused by later tests on this worker, and a
    // leftover open dialog would bleed into whatever runs next.
    await page.keyboard.press('Escape');
    await expect(folderDialog, `${tier}: диалог создания папки должен закрыться по Escape`).toBeHidden({
      timeout: 5_000,
    });
  });
});
