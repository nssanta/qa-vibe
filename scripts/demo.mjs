import { startPlatform } from "./platform-harness.mjs";

const app = await startPlatform({
  port: Number(process.env.QA_DEMO_PORT || 8091),
  sampleHistory: !process.argv.includes("--empty-history"),
});
console.log(
  `\nQA Vibe demo: ${app.baseURL}\nLocal test target: ${app.fixtureURL}\nHistorical metrics are synthetic. New runs use the real Playwright runner.\nAll demo data is temporary and removed on exit. Press Ctrl+C to stop.\n`,
);
let closing = false;
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, async () => {
    if (closing) return;
    closing = true;
    await app.stop();
    process.exit(0);
  });
