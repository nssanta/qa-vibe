import { deflateSync } from 'node:zlib';
import { type Page, expect, test } from '@playwright/test';
import { WebApp } from './selectors/web';
import { bodyCarriesFile, uploadedFile } from './uploads';

// ── Build a valid solid-colour PNG the model can actually interpret ────────────
function crc32(buf: Buffer): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c) >>> 0;
}
function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
export function solidPng(size: number, rgb: [number, number, number]): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: RGB
  const pixel = Buffer.from(rgb);
  const row = Buffer.concat([Buffer.from([0]), ...Array.from({ length: size }, () => pixel)]);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}

/**
 * Attach a solid-red image to a fresh chat, ask the model its colour, and assert
 * the reply names red — only possible if the image reached a vision-capable path.
 * Consumes ONE message from the daily quota. Shared by the Free and paid vision
 * specs so the flow stays identical across tiers.
 */
export async function expectTierSeesImage(page: Page): Promise<void> {
  const app = new WebApp(page);
  // Earlier gating specs may persist a locked PLUS selection on an Air account.
  // Air is available on every tested paid tier and supports image input.
  await app.ensureModel('Air');
  await app.startNewChat();
  // Neutral filename so "red" in the answer can only come from actually seeing it.
  const uploadResponsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/files\/upload\/bulk(?:[/?]|$)/.test(new URL(response.url()).pathname),
    // Slow tester connections: the upload itself can take a while.
    { timeout: 120_000 },
  );
  await app.chatFileInput().setInputFiles({
    name: 'e2e-vision.png',
    mimeType: 'image/png',
    buffer: solidPng(96, [220, 30, 30]),
  });
  const uploadResponse = await uploadResponsePromise;
  expect(uploadResponse.ok(), `vision upload → ${uploadResponse.status()}`).toBeTruthy();
  const attached = await uploadedFile(uploadResponse, 'e2e-vision.png');
  await expect(page.getByText(/^\d+%$/)).toHaveCount(0, { timeout: 120_000 });

  // The upload response alone does NOT mean the composer is ready to send: the
  // app commits the uploaded file a moment later and keeps the send button
  // disabled until then. Sending too early posts a bare question ("what colour
  // is this image?" with no image) and the model rightly answers "I see no
  // image" — a red test caused by the harness, not the product.
  //
  // Deliberately NOT matched on the attachment preview markup (a thumbnail with
  // no filename text and no blob: URL — guessing its selector produced exactly
  // such a false red). The product's own readiness signal is used instead: type
  // the question, then wait for the send button to become enabled.
  // The attachment chip (SelectedAttachments.tsx) is the readiness signal: while
  // the file is still going up it renders with status "uploading" and a percent
  // label; the name itself is rendered truncated, so match it LOOSELY — an exact
  // text match silently never resolves. Waiting only for the send button proved
  // insufficient: it enables as soon as there is text, before the uploaded file
  // is committed to the outgoing message, and the ask then left without it.
  // SelectedAttachments.tsx renders an image attachment as <img alt="attachment">
  // once its preview exists; the filename is NOT shown for images (only a
  // thumbnail), which is why matching on the name never resolved.
  const attachmentChip = page.locator('img[alt="attachment"]').first();
  await expect(attachmentChip, 'превью вложения должно появиться в поле ввода').toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/^\d+%$/)).toHaveCount(0, { timeout: 120_000 });

  // Check both blocking modals HERE, before the 60s send-button-enabled wait
  // below: neither has anything to do with the upload finishing, so leaving
  // them unchecked at this point meant a modal already up here silently ate
  // that whole 60s and then failed with the misleading "the button never
  // unblocked after upload" message — the real cause was a gate, not a slow
  // upload (this is how a Free run failed in ~1.1 min on live prod).
  if (await app.insufficientFundsVisible()) {
    throw new Error('[NO_BALANCE] недостаточно средств на аккаунте — отправка невозможна');
  }
  if (await app.modelUnavailableVisible()) {
    throw new Error('[VISION_MODEL_UNAVAILABLE] выбрана недоступная аккаунту модель');
  }

  const sendButton = page.locator('[data-state="send"]');
  await app.composer().click();
  await app.composer().fill('Какого цвета это изображение? Ответь одним словом.');
  await expect(sendButton, 'кнопка отправки должна разблокироваться после загрузки файла').toBeEnabled({
    timeout: 60_000,
  });

  const askRequest = page.waitForRequest(
    (request) => request.method() === 'POST' && /\/llm\/user\/chat\/ask(?:[/?]|$)/.test(new URL(request.url()).pathname),
    { timeout: 120_000 },
  );
  await sendButton.click();
  const askBody = (await askRequest).postData() ?? '';
  expect(
    bodyCarriesFile(askBody, attached),
    `запрос ask должен нести именно загруженный файл (${attached.id || attached.name}) — ` +
      'иначе модель физически не видит картинку',
  ).toBeTruthy();
  // Re-check after the click too (in addition to the pre-wait check above): a
  // gate can also only surface once Send is actually pressed, not merely once
  // the model/file are in place.
  if (await app.modelUnavailableVisible()) {
    throw new Error('[VISION_MODEL_UNAVAILABLE] выбрана недоступная аккаунту модель');
  }
  // Scope the colour check to the model's OWN reply and use word boundaries.
  // Matching /red/i across the whole page would also hit "prepared", "required",
  // sidebar titles or an earlier message — a broken vision path could then pass.
  const reply = page.locator('[data-chat-message-id]').last();
  await expect(reply, 'модель должна ответить (появится сообщение ассистента)').toBeVisible({ timeout: 150_000 });
  // Quota check before asserting on the reply — see WebApp.assertDailyLimitNotReached
  await app.assertDailyLimitNotReached();
  await expect
    .poll(async () => (await reply.innerText()).trim(), {
      message: 'модель должна назвать цвет изображения (красный)',
      timeout: 150_000,
    })
    // No \w/\b around the Russian stem: both are ASCII-only in JS, so
    // /\bкрасн\w*\b/ never matches "Красный". The match is already scoped to the
    // model's own reply, so a bare stem cannot pick up stray page text.
    .toMatch(/красн|\bred\b/i);
}
