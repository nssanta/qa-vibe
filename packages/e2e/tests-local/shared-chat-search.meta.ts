/** Мета сценария: поиск по принятому расшаренному чату (локальный стек). */
import { defineScenario } from "@qa/catalog";

export const meta = defineScenario({
  id: "local.shared-chat-search",
  title: "Локально · поиск по принятому расшаренному чату",
  description:
    "Репродукция исправленного бага: пользователь A расшаривает чат, пользователь B " +
    "добавляет его себе, и поиск по принятому (клонированному) чату должен работать — " +
    "как на уровне API, так и через реальный веб-UI.",
  kind: "auto",
  suites: ["regression"],
  platforms: ["chromium"],
  requires: ["mongo-direct", "local-stack"],
  envPolicy: { local: "full", dev: "skip", prod: "skip" },
  destructive: true,
  relatedServices: ["api-gateway", "conversations-service"],
  checks: [
    {
      text: "A создаёт чат с сообщением и расшаривает его; владелец A уже находит исходный чат поиском (индексация работает). B логинится, принимает шар (получает клон с owner=B, id отличается от исходного) и находит принятый чат поиском на уровне API. В реальном веб-UI B открывает сайдбар-поиск по фразе, видит сниппет с фразой и топиком, открывает найденный чат и видит сообщение.",
    },
  ],
  tags: ["local", "chat", "search", "share"],
});
