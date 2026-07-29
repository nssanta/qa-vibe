import { grafana } from '../config';

/**
 * Grafana/Loki retrieval of the one-time login code.
 *
 * The gateway writes the emailed/SMS code to its logs when LOG_LOGIN_CODES is on
 * (a deliberate QA aid — see api-gateway user_service.go logAuthCode). The line is
 * a zerolog JSON record:
 *   {"level":"info","auth_code_channel":"email","auth_code_dest":"<dest>",
 *    "auth_code":"<code>","message":"login code issued", ...}
 * We log into Grafana, find its Loki datasource, and query the gateway container
 * for the freshest such line matching the target address.
 */

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Split a combined/Node Set-Cookie response into individual cookie pairs. */
function setCookieLines(res: Response): string[] {
  if (typeof res.headers.getSetCookie === 'function') return res.headers.getSetCookie();
  const raw = res.headers.get('set-cookie') ?? '';
  return raw ? raw.split(/,(?=[^;]+=)/) : [];
}

/** Authenticate against Grafana; return the reusable `Cookie` header AND the
 * measured server/local clock offset (see serverFloorNs for why we need it). */
async function login(): Promise<{ cookie: string; serverOffsetMs: number }> {
  const before = Date.now();
  const res = await fetch(`${grafana.url}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user: grafana.user, password: grafana.password }),
  });
  const after = Date.now();
  if (!res.ok) throw new Error(`grafana login failed: ${res.status} ${await res.text()}`);
  const session = setCookieLines(res)
    .map((c) => c.split(';')[0]?.trim() ?? '')
    .find((c) => c.startsWith('grafana_session=') || c.startsWith('grafana_sess='));
  if (!session) throw new Error('grafana login: no session cookie in response');
  // Anchor code-freshness to the SERVER clock, not this machine's: the `Date`
  // response header is the server's "now". offset = server − local (measured at
  // the request midpoint to cancel round-trip latency). If the header is missing
  // or unparseable we fall back to 0 (previous local-clock behaviour).
  const serverMs = Date.parse(res.headers.get('date') ?? '');
  const localMid = before + (after - before) / 2;
  const serverOffsetMs = Number.isFinite(serverMs) ? serverMs - localMid : 0;
  return { cookie: session, serverOffsetMs };
}

/** Resolve the Loki datasource uid: explicit override, else auto-detect by type. */
async function lokiUid(cookie: string): Promise<string> {
  if (grafana.lokiDatasource) return grafana.lokiDatasource;
  const res = await fetch(`${grafana.url}/api/datasources`, { headers: { Cookie: cookie } });
  if (!res.ok) throw new Error(`grafana /api/datasources failed: ${res.status} ${await res.text()}`);
  const list = (await res.json()) as Array<{ uid: string; type: string; name: string }>;
  const loki = list.find((d) => d.type === 'loki');
  if (!loki) throw new Error('grafana: no loki datasource found (set GRAFANA_LOKI_DS)');
  return loki.uid;
}

export interface Entry {
  /** Nanosecond Unix epoch, as a 19-digit string. */
  ts: string;
  line: string;
}

/** One `query_range` call through the Grafana datasource proxy. */
async function queryRange(
  cookie: string,
  uid: string,
  query: string,
  startNs: string,
  endNs: string,
): Promise<Entry[]> {
  const qs = new URLSearchParams({
    query,
    start: startNs,
    end: endNs,
    limit: '50',
    direction: 'backward',
  });
  const url = `${grafana.url}/api/datasources/proxy/uid/${uid}/loki/api/v1/query_range?${qs.toString()}`;
  const res = await fetch(url, { headers: { Cookie: cookie } });
  if (!res.ok) throw new Error(`loki query_range failed: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { data?: { result?: Array<{ values?: [string, string][] }> } };
  const out: Entry[] = [];
  for (const stream of body.data?.result ?? []) {
    for (const [ts, line] of stream.values ?? []) out.push({ ts, line });
  }
  return out;
}

/**
 * Pick the newest `login code issued` entry for `dest` logged at/after `floorNs`
 * (nanoseconds). The floor rejects STALE codes left in the window by earlier login
 * requests — returning one of those fails verify with "wrong code". Returns null
 * when only stale codes are present, so the caller keeps polling until the freshly
 * requested code is ingested.
 */
/**
 * Nanosecond floor for accepting a login code: a code logged more than `skewMs`
 * before the request is treated as STALE (from an earlier login) and ignored.
 * Exported so the unit test asserts the exact rule instead of duplicating the number.
 */
export function computeFloorNs(requestedAtMs: number, skewMs = 15_000): bigint {
  return (BigInt(Math.floor(requestedAtMs)) - BigInt(skewMs)) * 1_000_000n;
}

/**
 * Server-anchored freshness floor. Translates the LOCAL request moment into the
 * server's clock via `serverOffsetMs` (server − local, from login's Date header),
 * then applies the skew tolerance. Without this, a tester whose machine clock runs
 * fast would compute a floor in the future, reject the perfectly fresh code as
 * "stale", and hang the login until timeout (exactly the empty-OTP-boxes symptom).
 * The tolerance stays tight so genuinely old codes are still rejected.
 */
export function serverFloorNs(requestedAtMs: number, serverOffsetMs: number, skewMs = 15_000): bigint {
  return computeFloorNs(requestedAtMs + serverOffsetMs, skewMs);
}

export function newestCodeFor(entries: Entry[], dest: string, floorNs: bigint): string | null {
  const target = dest.toLowerCase();
  let bestTs = -1n;
  let best: string | null = null;
  for (const { ts, line } of entries) {
    let rec: Record<string, unknown>;
    try {
      rec = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (rec.message !== 'login code issued') continue;
    if (String(rec.auth_code_dest ?? '').toLowerCase() !== target) continue;
    const code = String(rec.auth_code ?? '');
    if (!code) continue;
    const t = BigInt(ts);
    if (t < floorNs) continue; // stale code from an earlier request — ignore
    if (t > bestTs) {
      bestTs = t;
      best = code;
    }
  }
  return best;
}

/**
 * Fetch the one-time login code the gateway logged for `dest` (email or phone),
 * polling Loki until it is ingested. `requestedAtMs` is the wall-clock moment the
 * code was requested; the query window opens a minute earlier to absorb clock
 * skew and only the newest matching line is returned. Null when none appears
 * within the timeout (the caller then self-skips).
 */
export async function fetchLoginCodeFromGrafana(dest: string, requestedAtMs: number): Promise<string | null> {
  if (!grafana.password) throw new Error('E2E_CODE_STRATEGY=grafana but GRAFANA_PASSWORD is empty');
  const { cookie, serverOffsetMs } = await login();
  const uid = await lokiUid(cookie);
  const query = `{container=${JSON.stringify(grafana.gatewayContainer)}} |= "login code issued" |= ${JSON.stringify(dest)}`;
  // All timestamps below are in SERVER time (requestedAt + serverOffsetMs), so a
  // skewed tester clock can't misjudge freshness. Query a little before the
  // request (skew tolerance), but only ACCEPT a code logged at/after `floorNs` —
  // stale codes from earlier requests are ignored and we wait for the fresh one.
  const serverRequestedAtMs = requestedAtMs + serverOffsetMs;
  const startNs = ((BigInt(Math.floor(serverRequestedAtMs)) - 60_000n) * 1_000_000n).toString();
  const floorNs = serverFloorNs(requestedAtMs, serverOffsetMs);

  const deadline = Date.now() + grafana.timeoutMs;
  let lastErr: unknown = null;
  do {
    // Upper bound also in server time (+5s slack), so a slow local clock does not
    // close the window before the freshly-logged code's server timestamp.
    const endNs = ((BigInt(Math.floor(Date.now() + serverOffsetMs)) + 5_000n) * 1_000_000n).toString();
    try {
      const code = newestCodeFor(await queryRange(cookie, uid, query, startNs, endNs), dest, floorNs);
      if (code) return code;
    } catch (err) {
      // Transient proxy/ingestion hiccup — keep polling until the deadline.
      lastErr = err;
    }
    if (Date.now() >= deadline) break;
    await sleep(grafana.pollMs);
  } while (Date.now() < deadline);

  if (lastErr) throw new Error(`grafana code retrieval failed: ${(lastErr as Error).message}`);
  return null;
}
