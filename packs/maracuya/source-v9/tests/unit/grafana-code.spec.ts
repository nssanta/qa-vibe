import { test, expect } from '@playwright/test';
import { newestCodeFor, computeFloorNs, serverFloorNs, type Entry } from '../../src/auth/grafana';

/**
 * Unit test for the Grafana login-code picker — guards the "took a stale code"
 * bug: many `login code issued` lines accumulate in the gateway logs, and the
 * picker MUST return only the freshly-requested code (ts >= floor), never an old
 * one (which would fail verify with "wrong code"). No browser is used.
 */

/** ms → nanosecond string, as Loki timestamps arrive. */
const ns = (ms: number): string => (BigInt(ms) * 1_000_000n).toString();
const line = (dest: string, code: string): string =>
  JSON.stringify({ level: 'info', message: 'login code issued', auth_code_dest: dest, auth_code: code });

const REQ = 1_784_800_000_000; // request moment (ms)
const FLOOR = computeFloorNs(REQ); // exact production floor (no duplicated magic number)

test.describe('grafana · newestCodeFor (anti-stale)', () => {
  test('returns the fresh code, ignoring an older stale one for the same address', () => {
    const entries: Entry[] = [
      { ts: ns(REQ - 120_000), line: line('tester@x.ru', 'STALE1') }, // 2 min old → ignore
      { ts: ns(REQ - 60_000), line: line('tester@x.ru', 'STALE2') }, //  1 min old → ignore
      { ts: ns(REQ + 500), line: line('tester@x.ru', 'FRESH') }, //  just after request → take
    ];
    expect(newestCodeFor(entries, 'tester@x.ru', FLOOR)).toBe('FRESH');
  });

  test('returns null when ONLY stale codes exist (caller keeps polling)', () => {
    const entries: Entry[] = [
      { ts: ns(REQ - 30_000), line: line('tester@x.ru', 'OLD1') },
      { ts: ns(REQ - 20_000), line: line('tester@x.ru', 'OLD2') },
    ];
    expect(newestCodeFor(entries, 'tester@x.ru', FLOOR)).toBeNull();
  });

  test('picks the NEWEST among several fresh codes', () => {
    const entries: Entry[] = [
      { ts: ns(REQ + 1_000), line: line('tester@x.ru', 'FRESH_A') },
      { ts: ns(REQ + 3_000), line: line('tester@x.ru', 'FRESH_B') }, // newest
      { ts: ns(REQ + 2_000), line: line('tester@x.ru', 'FRESH_C') },
    ];
    expect(newestCodeFor(entries, 'tester@x.ru', FLOOR)).toBe('FRESH_B');
  });

  test('ignores codes for a different address', () => {
    const entries: Entry[] = [
      { ts: ns(REQ + 1_000), line: line('someone-else@x.ru', 'NOPE') },
      { ts: ns(REQ + 2_000), line: line('tester@x.ru', 'MINE') },
    ];
    expect(newestCodeFor(entries, 'tester@x.ru', FLOOR)).toBe('MINE');
    expect(newestCodeFor(entries, 'nobody@x.ru', FLOOR)).toBeNull();
  });

  test('address match is case-insensitive; within skew window is accepted', () => {
    const entries: Entry[] = [
      { ts: ns(REQ - 10_000), line: line('Tester@X.ru', 'WITHIN_SKEW') }, // 10s before, within 15s floor
    ];
    expect(newestCodeFor(entries, 'tester@x.ru', FLOOR)).toBe('WITHIN_SKEW');
  });

  test('a code logged exactly at the floor is accepted (boundary)', () => {
    const entries: Entry[] = [{ ts: FLOOR.toString(), line: line('tester@x.ru', 'AT_FLOOR') }];
    expect(newestCodeFor(entries, 'tester@x.ru', FLOOR)).toBe('AT_FLOOR');
  });

  test('server-anchored floor accepts a fresh code even when the local clock runs FAST (the hang bug)', () => {
    // Server "now" (absolute). The tester machine's clock is 60s AHEAD of server.
    const S = 1_784_800_000_000;
    const localRequestedAt = S + 60_000; // Date.now() on the skewed machine
    const serverOffsetMs = S - localRequestedAt; // = −60_000, from the Date header
    const floor = serverFloorNs(localRequestedAt, serverOffsetMs);
    // The gateway logs the fresh code at ~server-now (ts = S):
    const entries: Entry[] = [{ ts: ns(S), line: line('tester@x.ru', 'FRESH') }];
    // Server-anchored floor ACCEPTS it (the fix):
    expect(newestCodeFor(entries, 'tester@x.ru', floor)).toBe('FRESH');
    // While the naïve local-clock floor WRONGLY rejects it → login would hang:
    expect(newestCodeFor(entries, 'tester@x.ru', computeFloorNs(localRequestedAt))).toBeNull();
  });

  test('server-anchored floor still REJECTS a stale code when the local clock runs SLOW', () => {
    // Machine clock 60s BEHIND server; a genuinely stale code (2 min old in server
    // time) must still be ignored — the offset must not turn skew into a free pass.
    const S = 1_784_800_000_000;
    const localRequestedAt = S - 60_000;
    const serverOffsetMs = S - localRequestedAt; // = +60_000
    const floor = serverFloorNs(localRequestedAt, serverOffsetMs);
    const entries: Entry[] = [{ ts: ns(S - 120_000), line: line('tester@x.ru', 'STALE') }];
    expect(newestCodeFor(entries, 'tester@x.ru', floor)).toBeNull();
  });

  test('among concurrent fresh codes takes the NEWEST ts (documented limit: cannot tell own vs neighbour)', () => {
    // Two fresh codes for the SAME address in the window (e.g. a parallel worker
    // requested one too). The picker takes the newest ts — it cannot distinguish
    // "mine" from a neighbour's. Pinned so a regression here is noticed.
    const entries: Entry[] = [
      { ts: ns(REQ + 1_000), line: line('tester@x.ru', 'NEIGHBOUR') },
      { ts: ns(REQ + 2_000), line: line('tester@x.ru', 'NEWEST') },
    ];
    expect(newestCodeFor(entries, 'tester@x.ru', FLOOR)).toBe('NEWEST');
  });
});
