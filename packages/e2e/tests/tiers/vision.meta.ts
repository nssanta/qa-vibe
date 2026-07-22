/** Мета сценария: vision — модель осмысленно читает приложенную картинку (тарифы air/plus/pro). */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "tiers.vision-image-read",
  title: "Тарифы · vision · модель читает содержимое приложенной картинки",
  description:
    "Гэп покрытия (Фаза 4): ни один существующий сценарий не проверяет, что модель " +
    "реально смотрит на приложенное изображение, а не игнорирует вложение. Прикрепляет " +
    "встроенную фикстуру-картинку (сплошной красный квадрат, tests/web/vision/assets) " +
    "через тот же AttachmentPicker, что и RAG-вложения текстовых файлов (см. " +
    "web.chat-file-attach), задаёт вопрос про цвет и проверяет ответ модели на " +
    "упоминание цвета — признак того, что вложение реально дошло до vision-input " +
    "модели (см. llm-orchestrator internal/shared/media/image_mime.go: image-mime " +
    "файлы идут в Images[] в обход RAG). Прогон по тарифам air/plus/pro — free вне " +
    "охвата задачи, самоскип внутри теста. Тратит реальную квоту (LLM-ответ) — " +
    "требует requireSpendAllowed().",
  kind: "auto",
  suites: ["tiers", "regression"],
  platforms: ["chromium"],
  requires: ["auth", "chat"],
  envPolicy: { dev: "full", prod: "safe" },
  destructive: false,
  relatedServices: ["llm-orchestrator", "file-service", "bots-service"],
  checks: [
    {
      text: "На тарифах air/plus/pro (предсеянная сессия, requireTier): новый чат, к сообщению прикреплена картинка-фикстура (сплошной красный цвет), клиентская загрузка завершается (waitUploaded).",
    },
    {
      text: "Вопрос «какой основной цвет на картинке» получает непустой ответ ассистента, содержащий упоминание красного цвета (containsAny: «красн», «red») — доказательство, что модель реально видела изображение, а не отвечает вслепую.",
    },
  ],
  tags: ["tiers", "vision", "chat", "attachments", "auth"],
});
