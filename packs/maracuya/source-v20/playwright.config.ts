import { defineConfig, devices } from '@playwright/test';
import { urls, storageState, flags } from './src/config';

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: flags.ci,
  // The strict runner selects the acceptance projects explicitly. There is no
  // global quarantine filter: a test must run, or live in the documented
  // non-acceptance manifest rather than silently disappearing from collection.
  // Live prod is inherently flaky (gateway rate-limits, slow SPA hydration): a
  // request can transiently return a blank page. Retry so that self-heals into a
  // green result instead of showing the tester a spurious red test.
  retries: 2,
  // Visible runs use a SINGLE worker → one browser window the tester can actually
  // follow (not 3 flashing at once). Headless runs go wider for speed. Fewer
  // workers also means less prod rate-limiting (which shows up as a blank page).
  workers: flags.ci ? 2 : flags.headless ? 4 : 1,
  // Global per-test timeout 180s: live prod is slow (SPA hydration, Grafana
  // code-poll up to 90s, RAG processing) and a tester's connection can be much
  // slower still — pages that normally load in <5s were taking 15-22s on a slow
  // network and falsely timing out. Generous headroom so legit-slow steps finish;
  // heavier scenarios still raise it further via test.setTimeout().
  timeout: 180_000,
  // expect() polling raised to 20s so an assertion waiting on a slow-hydrating
  // element does not fail before the page has settled on a poor connection.
  expect: { timeout: 20_000 },
  // qa-reporter → live console log, numbered like `npm run list`/`--only` (see
  // scripts/qa-reporter.mjs — replaces the built-in `list`, which numbers
  // console LINES in execution order, so a retry printed under a new number
  // that meant nothing to `--only`); json → machine-readable log of every
  // problem; html → the report a tester opens. github reporter is added under
  // CI. Locally the HTML report auto-opens when something fails (so the
  // tester sees the result without hunting for localhost:9323).
  // Any time: `npm run report`.
  reporter: flags.ci
    ? [
        ['github'],
        ['json', { outputFile: 'test-results/results.json' }],
        ['html', { open: 'never' }],
        ['./scripts/qa-reporter.mjs'],
      ]
    : [
        ['./scripts/qa-reporter.mjs'],
        ['json', { outputFile: 'test-results/results.json' }],
        ['html', { open: process.env.QA_RUNNER ? 'never' : 'on-failure' }],
      ],
  globalSetup: './src/global-setup.ts',
  use: {
    // Headless by default (see config.ts flags.headless) — no windows in `--ui`
    // or bare runs. A single visible window opens only for `./qa.sh --demo` /
    // `--headed` (E2E_HEADED=1).
    headless: flags.headless,
    // Record a trace AND a video for EVERY test (not just failures) so a tester
    // can replay exactly what happened on the page for any test — in the HTML
    // report ("Video"/"Trace") and in the UI runner's snapshot timeline. This is
    // what makes passing tests watchable instead of showing about:blank.
    // CI stays lean (artifacts only on failure).
    trace: flags.ci ? 'retain-on-failure' : 'on',
    video: flags.ci ? 'retain-on-failure' : 'on',
    screenshot: 'only-on-failure',
    // slowMo makes the live headed window watchable (see qa.sh). 0 = full speed.
    launchOptions: {
      slowMo: flags.slowMo,
      args: [
        // Force plain TCP (HTTP/2) instead of QUIC. Measured on 2026-07-31 from
        // a recorded trace: 161 of 211 requests in a SINGLE test went over h3,
        // i.e. UDP — about 32k UDP request streams across a full 198-test run.
        // Consumer routers keep UDP translations by timeout instead of by
        // connection state, so that flood fills the NAT table and the whole
        // machine loses connectivity mid-run, recovering the moment the run is
        // killed — exactly what the tester reported twice. TCP is bookkept per
        // connection and closed properly, so the table drains.
        '--disable-quic',
        // Third-party counters the app embeds (13 + 3 + 3 requests per test,
        // ~7k per run) add nothing to any assertion but keep opening sockets to
        // hosts we don't test. Failed at DNS rather than blocked per-page, so it
        // covers every project without touching fixtures.
        // `~NOTFOUND`, NOT 127.0.0.1: loopback is not a dead address, and on the
        // tester's machine something usually listens on 80/443 (IIS/http.sys,
        // Docker Desktop port-proxy, endpoint agents) — the counters would then
        // connect to that local service and either hang until
        // navigationTimeout or feed the page a stranger's response.
        // Auth providers (accounts.google.com, id.vk.com, oauth.yandex.ru) are
        // deliberately NOT here — social-login tests assert on their redirects.
        // Шрифты Google здесь же: ни одна проверка на них не смотрит, а стоили
        // они 8 запросов и ~215 КБ на каждый тест плюс соединения к двум чужим
        // хостам. Текст отрисуется системным шрифтом — на утверждения теста это
        // не влияет.
        '--host-resolver-rules=MAP top-fwz1.mail.ru ~NOTFOUND,' +
          'MAP top.mail.ru ~NOTFOUND,' +
          'MAP privacy-cs.mail.ru ~NOTFOUND,' +
          'MAP mc.yandex.ru ~NOTFOUND,' +
          'MAP fonts.googleapis.com ~NOTFOUND,' +
          'MAP fonts.gstatic.com ~NOTFOUND',
        // Служебный фон самого браузера: обновления компонентов, отчёты о
        // надёжности домена, подсказки оптимизации, синхронизация, ping'и ссылок. К
        // тестам это отношения не имеет, но каждый такой запрос — ещё одна
        // трансляция в NAT-таблице роутера тестировщика, которая живёт минуту
        // после закрытия. Замеры 2026-08-03: прогон держит ~90-107 живых
        // соединений и до 110 в состоянии time-wait одновременно, и у
        // тестировщика на этом фоне на 1-2 секунды отваливается интернет во всей
        // системе.
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-domain-reliability',
        '--disable-sync',
        '--no-pings',
        // Предзагрузка DNS открывает запросы к хостам, на которые страница ещё
        // даже не пошла — лишние UDP-пакеты на том же узком месте.
        '--dns-prefetch-disable',
      ],
    },
    // Raised for slow tester networks: a single action/navigation on a poor
    // connection can exceed the old 15s/30s and trip a false timeout (was the
    // cause of random red guest tests like guest-limits/navigation at 16-22s).
    actionTimeout: 30_000,
    navigationTimeout: 60_000,
    locale: 'ru-RU',
    timezoneId: 'Europe/Moscow',
  },
  projects: [
    {
      // Pure-logic unit tests (no browser) — e.g. the Grafana login-code picker
      // (guards the "took a stale code" regression). Runs in the default suite.
      name: 'unit',
      testDir: './tests/unit',
    },
    {
      // Account provisioning: global-setup logs each tier in (creating the
      // account on first verify); this project just reports the outcome. Run in
      // isolation via `npm run create-accounts`.
      name: 'setup',
      testDir: './tests/setup',
      use: { ...devices['Desktop Chrome'], baseURL: urls.web },
    },
    {
      name: 'web-guest',
      testDir: './tests/web',
      testIgnore: process.env.E2E_DEMO === '1' ? '**/auth/**' : ['**/auth/**', '**/demo.spec.ts'],
      use: { ...devices['Desktop Chrome'], baseURL: urls.web, storageState: storageState.guest },
    },
    {
      name: 'web-auth',
      testDir: './tests/web/auth',
      use: { ...devices['Desktop Chrome'], baseURL: urls.web, storageState: storageState.user },
    },
    // One project per paid tier. Each runs the shared tier matrix (tests/tiers)
    // and self-skips when its seeded session is absent. metadata.tier is how a
    // spec learns which tier it is running as (see fixtures/web.ts projectTier).
    {
      name: 'web-free',
      testDir: './tests/tiers',
      // pro-search is a Pro-model spec — collected ONLY by web-pro (below), so the
      // lower tiers don't carry a test that could only ever self-skip.
      testIgnore:
        process.env.E2E_DEMO === '1'
          ? ['**/vision.spec.ts', '**/pro-*.spec.ts', '**/image-mode.spec.ts']
          : ['**/vision.spec.ts', '**/free-demo.spec.ts', '**/pro-*.spec.ts', '**/image-mode.spec.ts'],
      metadata: { tier: 'free' },
      use: { ...devices['Desktop Chrome'], baseURL: urls.web, storageState: storageState.free },
    },
    {
      name: 'web-air',
      testDir: './tests/tiers',
      // Free-only specs live in tests/tiers but apply only to Free — don't collect
      // them on paid tiers (they would just self-skip and inflate the skip count).
      // Same for pro-search, which is meaningful only on the Pro model.
      testIgnore: ['**/free-features.spec.ts', '**/free-demo.spec.ts', '**/pro-*.spec.ts'],
      metadata: { tier: 'air' },
      use: { ...devices['Desktop Chrome'], baseURL: urls.web, storageState: storageState.air },
    },
    {
      name: 'web-plus',
      testDir: './tests/tiers',
      testIgnore: ['**/free-features.spec.ts', '**/free-demo.spec.ts', '**/pro-*.spec.ts'],
      metadata: { tier: 'plus' },
      use: { ...devices['Desktop Chrome'], baseURL: urls.web, storageState: storageState.plus },
    },
    {
      name: 'web-pro',
      testDir: './tests/tiers',
      // PRO uses its own built-in image tool, not the «Изображение» composer mode.
      testIgnore: ['**/free-features.spec.ts', '**/free-demo.spec.ts', '**/image-mode.spec.ts'],
      metadata: { tier: 'pro' },
      use: { ...devices['Desktop Chrome'], baseURL: urls.web, storageState: storageState.pro },
    },
    {
      name: 'admin',
      testDir: './tests/admin',
      use: { ...devices['Desktop Chrome'], baseURL: urls.admin, storageState: storageState.admin },
    },
    {
      // Pixel 5 = Chromium-based mobile emulation (keeps a single browser engine).
      name: 'telegram',
      testDir: './tests/telegram',
      use: { ...devices['Pixel 5'], baseURL: urls.telegram, storageState: storageState.guest },
    },
  ],
});
