import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Симметричное шифрование секретов vault: AES-256-GCM (node:crypto).
 * Формат хранения — `v1:<iv b64>:<tag b64>:<ciphertext b64>`.
 * Ключ — hex-строка 64 символа (= 32 байта).
 */
const ALGO = "aes-256-gcm";
const IV_BYTES = 12;
const KEY_HEX_RE = /^[0-9a-fA-F]{64}$/;

/**
 * Проверяет, что ключ задан и валиден (64 hex-символа = 32 байта).
 *
 * @param key Ключ из env QA_VAULT_KEY.
 * @returns true, если ключ пригоден для шифрования.
 */
export function isKeyConfigured(key: string): boolean {
  return KEY_HEX_RE.test(key);
}

/** Разбирает hex-ключ в буфер, бросая при невалидном формате. */
function keyToBuffer(key: string): Buffer {
  if (!isKeyConfigured(key)) {
    throw new Error(
      "vault: QA_VAULT_KEY должен быть 64 hex-символа (32 байта)",
    );
  }
  return Buffer.from(key, "hex");
}

/**
 * Шифрует строку в blob `v1:<iv>:<tag>:<ct>`.
 *
 * @param plain Открытый текст.
 * @param key   Hex-ключ (64 символа).
 * @returns Зашифрованный blob.
 * @throws Error при невалидном ключе.
 */
export function encrypt(plain: string, key: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGO, keyToBuffer(key), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${ct.toString("base64")}`;
}

/**
 * Расшифровывает blob, полученный из {@link encrypt}.
 *
 * @param blob Зашифрованный blob `v1:<iv>:<tag>:<ct>`.
 * @param key  Hex-ключ (64 символа).
 * @returns Открытый текст.
 * @throws Error при невалидном формате, ключе или повреждении (провал GCM-тега).
 */
export function decrypt(blob: string, key: string): string {
  const parts = blob.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("vault: неверный формат зашифрованного значения");
  }
  const [, ivB64, tagB64, ctB64] = parts as [string, string, string, string];
  const decipher = createDecipheriv(
    ALGO,
    keyToBuffer(key),
    Buffer.from(ivB64, "base64"),
  );
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(ctB64, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

/**
 * Маскирует секрет для показа: только длина, БЕЗ утечки символов
 * (первые буквы пароля существенно сужают перебор — не показываем ничего).
 *
 * @param s Секрет.
 * @returns Маска (например, `••• (8 симв.)`), либо пустая строка для пустого входа.
 */
export function maskSecret(s: string): string {
  if (s === "") return "";
  return `••• (${s.length} симв.)`;
}
