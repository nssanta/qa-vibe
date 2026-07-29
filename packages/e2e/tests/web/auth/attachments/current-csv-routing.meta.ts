import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.current-csv-routing",
  title: "Веб · текущее CSV-вложение · upload до ask",
  description:
    "Браузерный контракт текущего CSV-вложения: реальный file input сначала " +
    "вызывает bulk-upload, клиент нормализует его ответ, и только затем отправляет " +
    "chat/ask с тем же file_id. Пока upload не завершён, отправка заблокирована.",
  kind: "auto",
  suites: ["regression"],
  platforms: ["chromium"],
  requires: ["auth"],
  envPolicy: { dev: "full", prod: "safe" },
  relatedServices: ["maracuya_web", "api-gateway", "llm-orchestrator"],
  checks: [
    {
      text: "POST /files/upload/bulk завершается до POST /llm/user/chat/ask; multipart содержит CSV-файл.",
    },
    {
      text: "Payload /chat/ask содержит ровно один текущий CSV с file_id, name, mime и url из upload-ответа.",
    },
    {
      text: "Пока upload остаётся pending, кнопка отправки disabled и /chat/ask не вызывается.",
    },
    {
      text: "После ошибки upload попытка отправки не вызывает /chat/ask без файла.",
    },
  ],
  tags: ["web", "chat", "auth", "attachments", "csv", "routing"],
});
