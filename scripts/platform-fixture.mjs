import { createServer } from "node:http";

/** A tiny, local-only target for exercising the real scenario runner. */
export async function startFixture(port = 0) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Atlas Store · QA fixture</title>
  <style>body{font:17px system-ui;background:#eff3fa;color:#18233e;max-width:680px;margin:70px auto;padding:24px}main{background:white;padding:36px;border-radius:20px}button,input{font:inherit;padding:12px;border:1px solid #bbc8dd;border-radius:8px}button{background:#365ce6;color:white;cursor:pointer}label{display:block;margin:20px 0 8px}.tag{color:#657494;font-size:13px}#result{margin-top:24px;padding:16px;background:#edf6ed;border-radius:8px}</style></head>
  <body><main><p class="tag">QA VIBE / LOCAL FIXTURE / NO REAL ORDERS</p><h1>Atlas Store</h1><p>A safe workspace for your first browser test.</p><form id="order"><label for="name">Your name</label><input id="name" required autocomplete="off" placeholder="Demo tester"><button type="submit">Create demo order</button></form><p id="result" role="status">Ready to test</p><a href="/details">Product details</a></main>
  <script>const saved=localStorage.getItem('demo-order');if(saved)document.querySelector('#result').textContent=saved;document.querySelector('#order').addEventListener('submit',e=>{e.preventDefault();const result='Order ready for '+document.querySelector('#name').value;localStorage.setItem('demo-order',result);document.querySelector('#result').textContent=result;console.info('Demo order created')});</script></body></html>`;
  const server = createServer((req, res) => {
    if (req.url === "/favicon.ico") {
      res.writeHead(204).end();
      return;
    }
    if (req.url?.startsWith("/api/")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    });
    if (req.url?.split("?")[0] === "/details") {
      res.end(
        html
          .replace(
            /<main>[\s\S]*?<\/main>/,
            `<main><p class="tag">QA VIBE / LOCAL FIXTURE / NO REAL ORDERS</p><h1>Demo product details</h1><p>This imaginary item exists only for browser-automation practice.</p><ul><li>No checkout or payment</li><li>Orders stay in this browser's local storage</li><li>Safe to reset and test again</li></ul><a href="/">Back to store</a></main>`,
          )
          .replace(/<script>[\s\S]*?<\/script>/, ""),
      );
    } else {
      res.end(html);
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
