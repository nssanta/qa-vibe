/** Мета сценария: страница входа админ-панели. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "admin.login",
  title: "Админка · страница входа",
  description:
    "Проверка формы входа админ-панели: рендер полей, нативная валидация пустой " +
    "и некорректной формы, серверная ошибка при неверных учётных данных.",
  kind: "auto",
  suites: ["smoke", "daily"],
  platforms: ["chromium"],
  requires: [],
  envPolicy: { dev: "full", prod: "safe" },
  relatedServices: ["api-gateway"],
  checks: [
    {
      text: "Форма учётных данных отрисована: заголовок «Войти», поля email и пароля, кнопка «Войти».",
    },
    {
      text: "Пустая отправка блокируется нативной валидацией: остаёмся на /login, email невалиден.",
    },
    {
      text: "Некорректный email отклоняется (type=email): формы не переходит, email невалиден.",
    },
    {
      text: "Неверные учётные данные дают серверную ошибку: остаёмся на /login, кнопка «Войти» видима.",
    },
  ],
  tags: ["admin", "auth"],
});
