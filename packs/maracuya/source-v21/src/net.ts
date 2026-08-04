import type { Page } from '@playwright/test';

// Third-party beacons that add latency/noise but are irrelevant to behaviour.
const NOISE = [
  '**/mc.yandex.ru/**',
  '**/mc.webvisor.org/**',
  '**/www.googletagmanager.com/**',
  '**/www.google-analytics.com/**',
  '**/accounts.google.com/gsi/**',
];

/** Abort known analytics/tracking requests to keep tests fast and deterministic. */
export async function blockAnalytics(page: Page): Promise<void> {
  for (const pattern of NOISE) {
    await page.route(pattern, (route) => route.abort());
  }
}
