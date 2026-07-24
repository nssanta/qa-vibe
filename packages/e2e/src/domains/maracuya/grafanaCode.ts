// maracuya-доменное — не ядро; для другого продукта — свой domain-пакет.
//
// Перенесено из `auth/grafana.ts` без изменения логики (задача #46, орг.
// изоляция maracuya-специфики от ядра e2e-пакета) — стратегия получения кода
// логина через Grafana/Loki завязана на конкретный формат лога api-gateway
// (`login code issued`, `auth_code`, `auth_code_dest`) и на конкретные
// dev/prod-инстансы Grafana платформы maracuya, поэтому это доменный, а не
// общий (core) код.

import { grafana } from "../../config";

/**
 * Получение одноразового кода логина из логов gateway через Grafana/Loki.
 *
 * api-gateway пишет выданный код в лог zerolog-строкой (QA-приём, включаемый
 * флагом LOG_LOGIN_CODES на стороне шлюза):
 *   {"level":"info","auth_code_channel":"email","auth_code_dest":"<dest>",
 *    "auth_code":"<code>","message":"login code issued", ...}
 * Логинимся в Grafana, находим её Loki-датасорс и вычитываем самую свежую
 * такую строку для нужного адресата через datasource-proxy.
 *
 * ОТЛИЧИЕ от типового браузерного флоу Grafana: наш инстанс принимает HTTP
 * Basic Auth напрямую на все API-эндпоинты (см. CLAUDE.md, раздел «Доступ к
 * логам» — проверено вживую и на prod, и на dev через `curl -u admin:пароль`),
 * поэтому отдельный `POST /login` с разбором `Set-Cookie` не нужен — достаточно
 * заголовка `Authorization` на каждый запрос. Так проще и надёжнее, чем
 * держать cookie-сессию руками.
 *
 * Второе отличие: лейбл сервиса в нашем Loki — `service_name` (НЕ Docker
 * `container`, как можно было бы предположить по историческому имени
 * переменной `GRAFANA_GATEWAY_CONTAINER`). На проде gateway лейблится как
 * `api-gateway-ru`, на dev-стенде — `api-gateway-dev` (см. CLAUDE.md).
 */

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Заголовок HTTP Basic Auth из логина/пароля Grafana. */
function authHeader(): string {
  const token = Buffer.from(`${grafana.user}:${grafana.password}`).toString(
    "base64",
  );
  return `Basic ${token}`;
}

/** Определить uid Loki-датасорса: явный оверрайд либо автопоиск по типу. */
async function lokiUid(): Promise<string> {
  if (grafana.lokiDatasource) return grafana.lokiDatasource;
  const res = await fetch(`${grafana.url}/api/datasources`, {
    headers: { Authorization: authHeader() },
  });
  if (!res.ok) {
    throw new Error(
      `grafana /api/datasources failed: ${res.status} ${await res.text()}`,
    );
  }
  const list = (await res.json()) as Array<{ uid: string; type: string }>;
  const loki = list.find((d) => d.type === "loki");
  if (!loki) {
    throw new Error(
      "grafana: датасорс Loki не найден (задайте GRAFANA_LOKI_DS явно)",
    );
  }
  return loki.uid;
}

/** Одна запись из ответа Loki `query_range`. */
interface LogEntry {
  /** Unix-время в наносекундах, 19-значная строка (формат Loki). */
  ts: string;
  line: string;
}

/** Один вызов `query_range` через datasource-proxy Grafana. */
async function queryRange(
  uid: string,
  query: string,
  startNs: string,
  endNs: string,
): Promise<LogEntry[]> {
  const qs = new URLSearchParams({
    query,
    start: startNs,
    end: endNs,
    limit: "50",
    direction: "backward",
  });
  const url = `${grafana.url}/api/datasources/proxy/uid/${uid}/loki/api/v1/query_range?${qs.toString()}`;
  const res = await fetch(url, { headers: { Authorization: authHeader() } });
  if (!res.ok) {
    throw new Error(
      `loki query_range failed: ${res.status} ${await res.text()}`,
    );
  }
  const body = (await res.json()) as {
    data?: { result?: Array<{ values?: [string, string][] }> };
  };
  const out: LogEntry[] = [];
  for (const stream of body.data?.result ?? []) {
    for (const [ts, line] of stream.values ?? []) out.push({ ts, line });
  }
  return out;
}

/** Выбрать самую свежую запись `login code issued`, адресованную `dest`. */
function newestCodeFor(entries: LogEntry[], dest: string): string | null {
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
    if (rec.message !== "login code issued") continue;
    if (String(rec.auth_code_dest ?? "").toLowerCase() !== target) continue;
    const code = String(rec.auth_code ?? "");
    if (!code) continue;
    const t = BigInt(ts);
    if (t > bestTs) {
      bestTs = t;
      best = code;
    }
  }
  return best;
}

/**
 * Забрать одноразовый код логина, который gateway залогировал для `dest`
 * (email), опрашивая Loki до появления записи.
 *
 * @param dest Адрес (email), на который был запрошен код.
 * @param requestedAtMs Unix-время (мс) момента запроса кода по wall-clock;
 *   по умолчанию — текущий момент вызова. Окно запроса открывается на минуту
 *   раньше этой отметки (запас на рассинхрон часов и буферизацию логов), а
 *   возвращается только самая свежая подходящая строка.
 * @returns Код логина либо `null`, если не найден за отведённый таймаут
 *   (вызывающий код тогда самоскипает тир — не роняет прогон).
 * @throws Error При пустом `GRAFANA_PASSWORD` либо при устойчивом сбое
 *   Grafana/Loki (не просто временном — таковой поглощается ретраями).
 */
export async function fetchLoginCodeFromGrafana(
  dest: string,
  requestedAtMs: number = Date.now(),
): Promise<string | null> {
  if (!grafana.password) {
    throw new Error("E2E_CODE_STRATEGY=grafana, но GRAFANA_PASSWORD пуст");
  }
  const uid = await lokiUid();
  const query = `{service_name=${JSON.stringify(grafana.gatewayContainer)}} |= "login code issued" |= ${JSON.stringify(dest)}`;
  const startNs = (
    (BigInt(Math.floor(requestedAtMs)) - 60_000n) *
    1_000_000n
  ).toString();

  const deadline = Date.now() + grafana.timeoutMs;
  let lastErr: unknown = null;
  do {
    const endNs = ((BigInt(Date.now()) + 5_000n) * 1_000_000n).toString();
    try {
      const code = newestCodeFor(
        await queryRange(uid, query, startNs, endNs),
        dest,
      );
      if (code) return code;
    } catch (err) {
      // Временный сбой прокси/задержка индексации — продолжаем опрос до дедлайна.
      lastErr = err;
    }
    if (Date.now() >= deadline) break;
    await sleep(grafana.pollMs);
  } while (Date.now() < deadline);

  if (lastErr) {
    throw new Error(
      `grafana code retrieval failed: ${(lastErr as Error).message}`,
    );
  }
  return null;
}
