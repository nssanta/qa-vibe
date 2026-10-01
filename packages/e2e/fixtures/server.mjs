import { startFixture } from "../../../scripts/platform-fixture.mjs";
const fixture = await startFixture(4174);
console.log(`Atlas fixture ready: ${fixture.url}`);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    await fixture.close();
    process.exit(0);
  });
}
