/** Мета сценария: закрепление/открепление чата через контекстное меню сайдбара. */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "web.chat-list-pin",
  title: "Веб · список чатов · закрепление чата",
  description:
    "Создаём собственный чат (реальная отправка сообщения авторизованным " +
    "пользователем, тратит квоту на dev), затем через контекстное меню строки " +
    "(ChatMenu.tsx → «Закрепить этот чат»/«Открепить этот чат», store " +
    "`pinConversation`/`unpinConversation`) закрепляем и открепляем его. " +
    "Признак закрепления — иконка `Pin` (lucide-react, `svg.lucide-pin`) в теле " +
    "строки (ChatItem.tsx, рендерится только при `chat.is_pinned`); закреплённые " +
    "чаты также поднимаются в начало списка (сортировка по `pin_order`, до " +
    "непиновых). Чат — собственный, созданный в тесте.",
  kind: "auto",
  suites: ["regression"],
  platforms: ["chromium"],
  requires: ["auth", "chat"],
  envPolicy: { dev: "full", prod: "skip" },
  destructive: true,
  relatedServices: ["conversations-service", "api-gateway"],
  checks: [
    {
      text: "«Закрепить этот чат» в меню строки закрепляет чат — появляется иконка `Pin` в строке, пункт меню меняется на «Открепить этот чат».",
    },
    {
      text: "«Открепить этот чат» снимает закрепление — иконка `Pin` пропадает, пункт меню возвращается к «Закрепить этот чат».",
    },
  ],
  tags: ["web", "chat", "auth", "chat-list", "pin"],
});
