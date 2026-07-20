/** Мета сценария: переключатель модели/агента в чате. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.chat-model-switcher",
  title: "Веб · чат-ядро · переключатель модели/агента",
  description:
    "Не тратит квоту. Диалог выбора модели/агента (aria-label «Change chat agent») " +
    "открывается, содержит непустой список моделей (data-bot-id) в секции «Модели», " +
    "текущая выбранная модель из тоггла в шапке присутствует в списке. Выбор любой " +
    "модели гостем заблокирован на уровне UI (useGuestGuard в handleSelectBot) — " +
    "вместо переключения открывается модалка входа «Войдите», выбранная модель не меняется.",
  kind: "auto",
  suites: ["daily"],
  platforms: ["chromium"],
  requires: [],
  envPolicy: { dev: "full", prod: "safe" },
  relatedServices: ["api-gateway", "bots-service"],
  checks: [
    {
      text: "Диалог переключателя открывается (aria-label «Change chat agent»), содержит секцию «Модели» минимум с одной моделью (data-bot-id) и закрывается по Escape.",
    },
    {
      text: "Модель, показанная в тоггле шапки до открытия диалога, присутствует среди опций списка моделей.",
    },
    {
      text: "Клик по модели, отличной от текущей, открывает модалку входа «Войдите» вместо переключения; после её закрытия тоггл модели остаётся прежним.",
    },
  ],
  tags: ["web", "chat", "guest", "model-switcher", "core"],
});
