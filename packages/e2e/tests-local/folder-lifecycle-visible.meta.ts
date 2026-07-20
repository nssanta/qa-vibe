/** Мета сценария: видимая отмена загрузки большой папки (локальный стек). */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "local.folder-lifecycle",
  title: "Локально · отмена загрузки большой папки",
  description:
    "Локальный сценарий с прямым доступом к Mongo: под реальной сессией пользователь " +
    "открывает «Папки», начинает загрузку большой папки и добровольно отменяет её; " +
    "проверяется, что отмена корректно очищает загрузку.",
  kind: "auto",
  suites: ["regression"],
  platforms: ["chromium"],
  requires: ["mongo-direct", "local-stack"],
  envPolicy: { local: "full", dev: "skip", prod: "skip" },
  destructive: true,
  relatedServices: ["api-gateway", "file-service", "conversations-service"],
  checks: [
    {
      text: "Под реальной сессией открывается вкладка «Папки», доступна «Новая папка», гейтящие плейсхолдеры скрыты; загрузка большой папки достигает индикатора «из 200 MB», после отмены диалог названия папки скрывается — загрузка очищена.",
    },
  ],
  tags: ["local", "folders", "upload"],
});
