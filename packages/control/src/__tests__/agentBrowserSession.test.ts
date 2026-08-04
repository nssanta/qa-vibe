import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentBrowserSessionRegistry } from "../llm/agentBrowserSession.js";

async function testSite(): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const server = createServer((_req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(`<!doctype html>
      <html><head><title>Agent fixture</title></head><body>
        <button id="increment">Increment</button>
        <button id="delete">Delete account</button>
        <input id="name" aria-label="Name">
        <select id="color"><option value="red">Red</option><option value="blue">Blue</option></select>
        <input id="enabled" type="checkbox">
        <input id="file" type="file">
        <output id="state">Count 0</output>
        <script>
          let count = 0;
          const state = document.querySelector("#state");
          const render = (extra = "") => state.textContent =
            "Count " + count +
            " Name " + document.querySelector("#name").value +
            " Color " + document.querySelector("#color").value +
            " Checked " + document.querySelector("#enabled").checked +
            " " + extra;
          document.querySelector("#increment").onclick = () => { count++; render(); };
          document.querySelector("#delete").onclick = () => { render("DELETED"); };
          document.querySelector("#name").oninput = () => render();
          document.querySelector("#color").onchange = () => render();
          document.querySelector("#enabled").onchange = () => render();
          document.querySelector("#file").onchange = (event) =>
            render("File " + event.target.files[0].name);
          render();
        </script>
      </body></html>`);
  });
  server.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) =>
    server.once("listening", () => resolve()),
  );
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test("persistent agent browser исполняет actions, пишет evidence и требует server approval", async () => {
  const site = await testSite();
  const assetDir = await mkdtemp(join(tmpdir(), "qa-agent-browser-"));
  const fixturePath = join(assetDir, "fixture.txt");
  await writeFile(fixturePath, "fixture");
  const registry = new AgentBrowserSessionRegistry();
  try {
    const session = await registry.open({
      sessionId: "browser-actions",
      target: {
        id: "target-safe",
        name: "safe fixture",
        env: "qa",
        riskClass: "safe",
        webUrl: site.url,
      },
      assets: [
        {
          id: "asset.fixture",
          fileName: "fixture.txt",
          mimeType: "text/plain",
          bytes: 7,
          path: fixturePath,
        },
      ],
    });

    await session.execute("navigate", { url: site.url });
    const first = await session.execute("snapshot", {});
    assert.equal(first.status, "ok");
    assert.ok(
      first.evidence.elements.some((element) => element.name === "Increment"),
    );

    await session.execute("click", { selector: "#increment" });
    await session.execute("fill", { selector: "#name", value: "Alice" });
    await session.execute("select", { selector: "#color", value: "blue" });
    await session.execute("check", { selector: "#enabled", checked: true });
    await session.execute("press", { selector: "#name", key: "End" });
    await session.execute("wait", { selector: "#state", state: "visible" });

    const upload = await session.execute("upload", {
      selector: "#file",
      assetId: "asset.fixture",
    });
    assert.equal(upload.status, "approval_required");
    const uploaded = await session.execute(
      "upload",
      {
        selector: "#file",
        assetId: "asset.fixture",
      },
      { approvalId: upload.request.requestId },
    );
    assert.equal(uploaded.status, "ok");
    assert.match(uploaded.evidence.text, /File fixture\.txt/);

    const destructive = await session.execute("click", {
      selector: "#delete",
    });
    assert.equal(destructive.status, "approval_required");
    assert.equal(destructive.request.risk, "destructive");
    const approved = await session.execute(
      "click",
      { selector: "#delete" },
      { approvalId: destructive.request.requestId },
    );
    assert.equal(approved.status, "ok");
    assert.match(approved.evidence.text, /DELETED/);

    const screenshot = await session.execute("screenshot", {
      fullPage: true,
    });
    assert.equal(screenshot.status, "ok");
    assert.ok(screenshot.evidence.screenshotId);
    assert.ok(
      registry.getScreenshot(
        "browser-actions",
        screenshot.evidence.screenshotId!,
      )?.body.length,
    );
    assert.ok(session.evidence().length >= 10);
  } finally {
    await registry.close("browser-actions");
    await site.close();
    await rm(assetDir, { recursive: true, force: true });
  }
});

test("agent browser запрещает уход с exact target origin до навигации", async () => {
  const site = await testSite();
  const registry = new AgentBrowserSessionRegistry();
  try {
    const session = await registry.open({
      sessionId: "origin-guard",
      target: {
        id: "only-target",
        name: "only target",
        env: "qa",
        riskClass: "safe",
        webUrl: site.url,
      },
    });
    await assert.rejects(
      session.execute("navigate", { url: "https://example.com/" }),
      /outside selected target/,
    );
  } finally {
    await registry.close("origin-guard");
    await site.close();
  }
});
