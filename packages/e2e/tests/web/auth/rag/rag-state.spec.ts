import { test, expect, requireUserAuth } from "../../../../src/fixtures/web";
import { urls } from "../../../../src/config";
import { ChatPage } from "../../../../src/pages";
import { annotateScenario } from "../../../../src/fixtures/scenario";
import { meta } from "./rag-state.meta";

annotateScenario(test, meta);

test.describe("web · auth · rag · флаг is_rag диалога", () => {
  test.beforeEach(() => requireUserAuth());

  test("PATCH is_rag сохраняется и виден в GET диалога (true → false → true)", async ({
    page,
  }) => {
    // Гейтвей резолвит session-куку по Origin (см. tests/web/auth/authed-chat.spec.ts).
    const headers = { Origin: urls.web };

    const createRes = await page.request.post(`${urls.api}/conversations`, {
      headers,
      data: { topic: `qa-rag-state-${Date.now()}`, bots: [] },
    });
    expect(
      createRes.ok(),
      `POST /conversations → ${createRes.status()}`,
    ).toBeTruthy();
    const created = await createRes.json();
    const conversationId = created.conversation_id as string;
    expect(conversationId, "conversation_id создан").toBeTruthy();
    // Дефолт нового диалога — is_rag: true (подтверждено живым прогоном на dev).
    expect(created.is_rag, "дефолт нового диалога — is_rag=true").toBe(true);

    try {
      // ── is_rag: false ────────────────────────────────────────────────────
      const patchFalse = await page.request.patch(
        `${urls.api}/conversations/${conversationId}`,
        { headers, data: { is_rag: false } },
      );
      expect(
        patchFalse.ok(),
        `PATCH is_rag=false → ${patchFalse.status()}`,
      ).toBeTruthy();
      expect((await patchFalse.json()).is_rag).toBe(false);

      const getAfterFalse = await page.request.get(
        `${urls.api}/conversations/${conversationId}`,
        { headers },
      );
      expect(
        getAfterFalse.ok(),
        `GET /conversations/:id → ${getAfterFalse.status()}`,
      ).toBeTruthy();
      expect((await getAfterFalse.json()).is_rag).toBe(false);

      // ── is_rag: true ─────────────────────────────────────────────────────
      const patchTrue = await page.request.patch(
        `${urls.api}/conversations/${conversationId}`,
        { headers, data: { is_rag: true } },
      );
      expect(
        patchTrue.ok(),
        `PATCH is_rag=true → ${patchTrue.status()}`,
      ).toBeTruthy();
      expect((await patchTrue.json()).is_rag).toBe(true);

      const getAfterTrue = await page.request.get(
        `${urls.api}/conversations/${conversationId}`,
        { headers },
      );
      expect(
        getAfterTrue.ok(),
        `GET /conversations/:id → ${getAfterTrue.status()}`,
      ).toBeTruthy();
      expect((await getAfterTrue.json()).is_rag).toBe(true);
    } finally {
      // Уборка за собой — диалог создан только для этого теста.
      await page.request
        .delete(`${urls.api}/conversations/${conversationId}`, { headers })
        .catch(() => {});
    }
  });

  // Находка волны web.rag-* зафиксирована здесь как отслеживаемый баг (fixme),
  // а не потеряна в отчёте: подтверждена и статическим чтением кода, и живым
  // перехватом сети на dev (2026-07-17).
  //   - maracuya_web/src/components/ChatPage/new/ToggleButtons.tsx:21,38 —
  //     `setRagMode` объявлен в интерфейсе пропсов, но закомментирован и
  //     никогда не передаётся кнопке; в разметке композера кнопки тумблера
  //     RAG вообще нет (только «поиск» и «глубокое исследование»).
  //   - maracuya_web/src/components/ChatPage/index.tsx:1340 — в реальном
  //     сетевом вызове `sendMessageStream({...})` (это и есть смонтированная
  //     страница, см. RouterProvider.tsx: `{ path: "chat", element: <ChatPage /> }`)
  //     строка `// rag: isRag,` закомментирована.
  //   - maracuya_web/src/components/ChatPage/new/MessagesArea.tsx:762 — тот же
  //     `// rag: isRag,` закомментирован во втором месте, где поле раньше
  //     пробрасывалось в оптимистичное сообщение.
  // Итог: is_rag диалога (проверено выше) существует и сохраняется, но никогда
  // не попадает в тело ask — поле `rag` там отсутствует независимо от is_rag.
  // РЕШЕНИЕ КОМАНДЫ (2026-07-19): это НЕ баг — RAG-роутинг серверный
  // (llm-orchestrator internal/chat/service.go:843 applyRAGRoutingPolicy
  // игнорирует клиентское поле rag). fixme оставлен как документирующий маркер
  // контракта: если фронт снова начнёт слать rag — тест напомнит пересмотреть головы.
  test.fixme("поле rag отсутствует в теле ask — норма: RAG-роутинг серверный (applyRAGRoutingPolicy)", async ({
    page,
  }) => {
    const chat = new ChatPage(page);
    await chat.open();
    await chat.waitReady();
    await chat.sidebar.newChatButton().click();
    await chat.waitReady();

    const askResponse = chat.composer.waitForAskResponse(60_000);
    await chat.composer.send("fixme-репродукция: проверка поля rag в ask");
    const response = await askResponse;
    const body = response.request().postDataJSON() as Record<string, unknown>;

    // Как должно быть после починки фронта: поле присутствует в теле ask.
    expect(body).toHaveProperty("rag");
  });
});
