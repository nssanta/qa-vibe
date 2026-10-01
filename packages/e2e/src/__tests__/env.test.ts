/**
 * Юнит-тесты резолвера профилей окружения (`resolveProfile`).
 *
 * Запуск: `npm run test:unit --workspace @qa/e2e`.
 * Модуль `../env` — чистый (без dotenv/файловой системы), поэтому передаём env
 * явными объектами и не зависим от реального `process.env`.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveProfile } from "../env";

test("прод требует явного разрешения на трату и деструктивные операции", () => {
  const p = resolveProfile({ QA_ENV: "prod" });
  assert.equal(p.name, "prod");
  assert.equal(p.urls.web, "https://chat.maracuya.ru");
  assert.equal(p.urls.admin, "https://admin-panel.maracuya.ru");
  assert.equal(p.urls.telegram, "https://telegram.maracuya.ru");
  assert.equal(p.urls.api, "https://api.maracuya.ru/gateway/api/v1");
  assert.equal(p.sessionCookieDomain, "maracuya.ru");
  assert.equal(p.sessionCookieName, "maracuya_session");
  assert.deepEqual(p.capabilities, []);
  assert.equal(p.codeRetrieval, "env");
  assert.deepEqual(p.safety, {
    allowCreditSpend: false,
    allowDestructive: false,
  });
  assert.deepEqual(p.authConfig, {
    guestPath: "/users/guest",
    requestCodePath: "/users/login/code",
    verifyPath: "/users/verify",
    emailField: "email",
    codeField: "token",
  });
});

test("резолв профиля dev", () => {
  const p = resolveProfile({ QA_ENV: "dev" });
  assert.equal(p.name, "dev");
  assert.equal(p.urls.web, "https://chat.maracuya.dev");
  assert.equal(p.urls.api, "https://api.maracuya.dev/gateway/api/v1");
  assert.equal(p.sessionCookieDomain, "maracuya.dev");
  assert.equal(p.sessionCookieName, "maracuya_session");
  assert.deepEqual(p.capabilities, [
    "mongo-direct",
    "internal-seeding",
    "credit-topup",
    "llm",
    "chat-spend",
  ]);
  assert.equal(p.codeRetrieval, "mongo");
  assert.deepEqual(p.safety, {
    allowCreditSpend: true,
    allowDestructive: true,
  });
  assert.deepEqual(p.authConfig, {
    guestPath: "/users/guest",
    requestCodePath: "/users/login/code",
    verifyPath: "/users/verify",
    emailField: "email",
    codeField: "token",
  });
});

test("резолв профиля local", () => {
  const p = resolveProfile({ QA_ENV: "local" });
  assert.equal(p.name, "local");
  assert.equal(p.urls.web, "http://localhost:3000");
  assert.equal(p.urls.api, "http://127.0.0.1:8000/gateway/api/v1");
  assert.equal(p.sessionCookieDomain, "localhost");
  assert.equal(p.sessionCookieName, "maracuya_session");
  assert.equal(p.codeRetrieval, "mongo");
  assert.equal(p.safety.allowCreditSpend, true);
  assert.deepEqual(p.authConfig, {
    guestPath: "/users/guest",
    requestCodePath: "/users/login/code",
    verifyPath: "/users/verify",
    emailField: "email",
    codeField: "token",
  });
});

test("точечные оверрайды URL и домена cookie", () => {
  const p = resolveProfile({
    QA_ENV: "dev",
    WEB_URL: "https://staging.example.test",
    ADMIN_URL: "https://admin.example.test",
    TELEGRAM_URL: "https://tg.example.test",
    API_URL: "https://api.example.test/v1",
    SESSION_COOKIE_DOMAIN: "example.test",
  });
  assert.equal(p.urls.web, "https://staging.example.test");
  assert.equal(p.urls.admin, "https://admin.example.test");
  assert.equal(p.urls.telegram, "https://tg.example.test");
  assert.equal(p.urls.api, "https://api.example.test/v1");
  assert.equal(p.sessionCookieDomain, "example.test");
  // Остальное осталось от базового профиля dev.
  assert.equal(p.name, "dev");
});

test("оверрайд имени cookie сессии (E2E_SESSION_COOKIE_NAME)", () => {
  const p = resolveProfile({
    QA_ENV: "dev",
    E2E_SESSION_COOKIE_NAME: "custom_session",
  });
  assert.equal(p.sessionCookieName, "custom_session");
  // Домен cookie не затронут.
  assert.equal(p.sessionCookieDomain, "maracuya.dev");
});

test("пустая env-переменная не переопределяет дефолт профиля", () => {
  const p = resolveProfile({ QA_ENV: "prod", WEB_URL: "" });
  assert.equal(p.urls.web, "https://chat.maracuya.ru");
});

test("оверрайды auth-flow (QA_AUTH_*) переопределяют пути/поля точечно", () => {
  const p = resolveProfile({
    QA_ENV: "prod",
    QA_AUTH_GUEST_PATH: "/auth/guest",
    QA_AUTH_REQUEST_CODE_PATH: "/auth/code",
    QA_AUTH_VERIFY_PATH: "/auth/verify",
    QA_AUTH_EMAIL_FIELD: "identifier",
    QA_AUTH_CODE_FIELD: "otp",
  });
  assert.deepEqual(p.authConfig, {
    guestPath: "/auth/guest",
    requestCodePath: "/auth/code",
    verifyPath: "/auth/verify",
    emailField: "identifier",
    codeField: "otp",
  });
});

test("частичный оверрайд QA_AUTH_VERIFY_PATH не трогает остальные поля auth-flow", () => {
  const p = resolveProfile({
    QA_ENV: "prod",
    QA_AUTH_VERIFY_PATH: "/custom/verify",
  });
  assert.equal(p.authConfig.verifyPath, "/custom/verify");
  assert.equal(p.authConfig.guestPath, "/users/guest");
  assert.equal(p.authConfig.requestCodePath, "/users/login/code");
  assert.equal(p.authConfig.emailField, "email");
  assert.equal(p.authConfig.codeField, "token");
});

test("пустая QA_AUTH_* переменная не переопределяет дефолт", () => {
  const p = resolveProfile({ QA_ENV: "prod", QA_AUTH_VERIFY_PATH: "" });
  assert.equal(p.authConfig.verifyPath, "/users/verify");
});

test("QA_CAPABILITIES — полная замена набора (CSV, с дедупом и триммингом)", () => {
  const p = resolveProfile({
    QA_ENV: "prod",
    QA_CAPABILITIES: "llm, chat-spend , llm",
  });
  assert.deepEqual(p.capabilities, ["llm", "chat-spend"]);
});

test("QA_CAPABILITIES с неизвестной capability бросает", () => {
  assert.throws(
    () => resolveProfile({ QA_CAPABILITIES: "llm,bogus" }),
    /Неизвестная capability 'bogus'/,
  );
});

test("неизвестный QA_ENV бросает понятную ошибку со списком", () => {
  assert.throws(
    () => resolveProfile({ QA_ENV: "staging" }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /Неизвестный QA_ENV='staging'/);
      assert.match(err.message, /local, dev, prod/);
      return true;
    },
  );
});

test("обратная совместимость: E2E_CODE_STRATEGY переопределяет codeRetrieval", () => {
  const p = resolveProfile({ QA_ENV: "prod", E2E_CODE_STRATEGY: "mongo" });
  assert.equal(p.codeRetrieval, "mongo");
});

test("QA_CODE_STRATEGY имеет приоритет над легаси E2E_CODE_STRATEGY", () => {
  const p = resolveProfile({
    QA_ENV: "prod",
    QA_CODE_STRATEGY: "hitl",
    E2E_CODE_STRATEGY: "mongo",
  });
  assert.equal(p.codeRetrieval, "hitl");
});

test("невалидное значение стратегии кода бросает", () => {
  assert.throws(
    () => resolveProfile({ E2E_CODE_STRATEGY: "nope" }),
    /Неизвестное значение 'nope' в E2E_CODE_STRATEGY/,
  );
});

test("предохранители: QA_ALLOW_CREDIT_SPEND/QA_ALLOW_DESTRUCTIVE выставляют флаги", () => {
  const on = resolveProfile({
    QA_ENV: "prod",
    QA_ALLOW_CREDIT_SPEND: "1",
    QA_ALLOW_DESTRUCTIVE: "1",
  });
  assert.deepEqual(on.safety, {
    allowCreditSpend: true,
    allowDestructive: true,
  });

  const off = resolveProfile({ QA_ENV: "dev", QA_ALLOW_CREDIT_SPEND: "0" });
  assert.equal(off.safety.allowCreditSpend, false);
  assert.equal(off.safety.allowDestructive, true);
});

test("resolveProfile возвращает независимые объекты (без общего состояния)", () => {
  const a = resolveProfile({ QA_ENV: "dev" });
  a.urls.web = "mutated";
  a.capabilities.push("llm");
  a.authConfig.verifyPath = "mutated";
  const b = resolveProfile({ QA_ENV: "dev" });
  assert.equal(b.urls.web, "https://chat.maracuya.dev");
  assert.equal(b.capabilities.filter((c) => c === "llm").length, 1);
  assert.equal(b.authConfig.verifyPath, "/users/verify");
});

test("без QA_ENV выбирается только локальный стек", () => {
  for (const env of [{}, { QA_ENV: "" }]) {
    const p = resolveProfile(env);
    assert.equal(p.name, "local");
    for (const url of Object.values(p.urls)) {
      assert.ok(["localhost", "127.0.0.1"].includes(new URL(url).hostname));
    }
  }
});

test("capabilities не разрешают трату или деструктив на проде", () => {
  const p = resolveProfile({
    QA_ENV: "prod",
    QA_CAPABILITIES: "llm,chat-spend,internal-seeding",
  });
  assert.deepEqual(p.safety, {
    allowCreditSpend: false,
    allowDestructive: false,
  });
});

test("разрешения на проде независимы и только 1 включает опасные действия", () => {
  assert.deepEqual(
    resolveProfile({ QA_ENV: "prod", QA_ALLOW_CREDIT_SPEND: "1" }).safety,
    {
      allowCreditSpend: true,
      allowDestructive: false,
    },
  );
  assert.deepEqual(
    resolveProfile({ QA_ENV: "prod", QA_ALLOW_DESTRUCTIVE: "1" }).safety,
    {
      allowCreditSpend: false,
      allowDestructive: true,
    },
  );
  for (const value of ["", "0", "false", "true", "yes", " 1 "]) {
    assert.deepEqual(
      resolveProfile({
        QA_ENV: "prod",
        QA_ALLOW_CREDIT_SPEND: value,
        QA_ALLOW_DESTRUCTIVE: value,
      }).safety,
      {
        allowCreditSpend: false,
        allowDestructive: false,
      },
    );
  }
});
