/** Мета сценария: скачивание ответа ассистента в разных форматах. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.chat-download",
  title: "Веб · misc · скачивание сообщения",
  description:
    "Реальная отправка сообщения авторизованным пользователем (тратит квоту на dev). " +
    "Кнопка «Скачать» на сообщении ассистента (MessageActions, data-tooltip-content " +
    "«Скачать») открывает DownloadModal с тремя форматами (PDF/Word/LaTeX — " +
    "ExportMessageFormat). Каждый формат вызывает POST " +
    "/conversations/:id/messages/:id/export → download_url → браузерное скачивание " +
    "(downloadBlobFromUrl). Прогон реально скачивает PDF и Word и проверяет " +
    "непустой файл с ожидаемым расширением; LaTeX по тому же пути покрывается " +
    "вручную (см. checks).",
  kind: "auto",
  suites: ["regression"],
  platforms: ["chromium"],
  requires: ["auth", "chat"],
  envPolicy: { dev: "full", prod: "skip" },
  destructive: true,
  relatedServices: ["conversations-service"],
  checks: [
    {
      text: "Кнопка «Скачать» на сообщении ассистента открывает меню форматов (PDF/Word/LaTeX).",
    },
    {
      text: "Экспорт в PDF: клик по пункту «PDF (.pdf)» триггерит браузерное скачивание непустого файла с расширением .pdf, тост «Экспорт успешно создан» появляется.",
    },
    {
      text: "Экспорт в Word: клик по пункту «Word (.docx)» триггерит браузерное скачивание непустого файла с расширением .docx (или .doc, нормализуется фронтом при OpenXML-содержимом).",
    },
    {
      text: "(Ручная проверка) Экспорт в LaTeX («LaTeX (.tex)») — не покрыт автотестом, тот же путь (exportMessageApi), проверить руками при необходимости.",
    },
  ],
  tags: ["web", "chat", "auth", "download", "export", "misc"],
});
