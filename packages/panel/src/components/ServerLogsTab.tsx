import { useEffect, useMemo, useState } from "react";
import { ApiError, getServerLogs } from "../api";
import { formatTimeShort } from "../format";
import { Select } from "./Select";
import type { ServerLogLine } from "../types";

/**
 * Вкладка «Логи сервера» деталки прогона (задача #19): серверные логи сервисов
 * платформы из Loki (Grafana datasource-proxy, см. `GET /logs` и
 * control/src/observability/loki.ts) за окно времени вокруг прогона.
 *
 * Список сервисов — редактируемое CSV-поле (Loki знает имена СЕРВИСОВ
 * платформы, а не сценариев каталога), предзаполняется набором
 * `relatedServices`, собранным вызывающим кодом из сценариев прогона (см.
 * RunDetailSection) — так вкладка сразу открывает то, что могло сломаться.
 * Env берётся из самого прогона (не выбирается отдельно) — логи должны быть
 * ровно с того стенда, на котором шёл прогон.
 *
 * Модуль логов может быть не сконфигурирован для env (на бэке нет
 * `QA_GRAFANA_*` для стенда) — control-plane отвечает ApiError(503); это
 * показывается отдельным нейтральным пояснением, не как сбой панели.
 */

/** Опции окна «последние N минут» — соответствуют разумным пределам бэка (≤240). */
const MINUTES_OPTIONS = [
  { value: "15", label: "15 минут" },
  { value: "60", label: "1 час" },
  { value: "240", label: "4 часа" },
];

export function ServerLogsTab({
  env,
  defaultServices,
}: {
  /** Окружение прогона (dev/prod/local) — логи запрашиваются ровно с него. */
  env: string;
  /** Сервисы по умолчанию (relatedServices сценариев прогона), редактируемо. */
  defaultServices: string[];
}): JSX.Element {
  const [servicesInput, setServicesInput] = useState(
    defaultServices.join(", "),
  );
  const [minutes, setMinutes] = useState("15");
  const [contains, setContains] = useState("");
  const [lines, setLines] = useState<ServerLogLine[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notConfigured, setNotConfigured] = useState(false);

  const services = useMemo(
    () =>
      servicesInput
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s !== ""),
    [servicesInput],
  );

  const load = async (): Promise<void> => {
    if (services.length === 0) {
      setError("Укажите хотя бы один сервис через запятую");
      return;
    }
    setLoading(true);
    setError(null);
    setNotConfigured(false);
    try {
      const res = await getServerLogs({
        env,
        services,
        minutes: Number(minutes),
        contains: contains.trim() !== "" ? contains.trim() : undefined,
        limit: 200,
      });
      setLines(res.lines);
    } catch (err) {
      if (err instanceof ApiError && err.status === 503) {
        setNotConfigured(true);
        setLines(null);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setLoading(false);
    }
  };

  // Первая загрузка — автоматически, только если есть с чего стартовать
  // (сценарии прогона указали связанные сервисы). Иначе ждём, пока QA сам
  // впишет сервисы и нажмёт «Загрузить» — угадывать список неоткуда.
  useEffect(() => {
    if (defaultServices.length > 0) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="server-logs-tab">
      <div className="server-logs-tab__toolbar">
        <label className="server-logs-tab__field server-logs-tab__field--grow">
          <span className="hint">Сервисы (через запятую)</span>
          <input
            type="text"
            className="server-logs-tab__input"
            value={servicesInput}
            onChange={(e) => setServicesInput(e.target.value)}
            placeholder="web, api, worker"
          />
        </label>
        <label className="server-logs-tab__field">
          <span className="hint">Окно</span>
          <Select
            value={minutes}
            onChange={setMinutes}
            options={MINUTES_OPTIONS}
            ariaLabel="Окно логов"
          />
        </label>
        <label className="server-logs-tab__field server-logs-tab__field--grow">
          <span className="hint">Фильтр (подстрока)</span>
          <input
            type="text"
            className="server-logs-tab__input"
            value={contains}
            onChange={(e) => setContains(e.target.value)}
            placeholder="необязательно…"
          />
        </label>
        <button
          type="button"
          className="btn-sm"
          onClick={() => void load()}
          disabled={loading}
        >
          {loading ? "Загружаю…" : "↻ Загрузить логи"}
        </button>
      </div>

      {error !== null && <div className="banner banner--error">{error}</div>}

      {notConfigured && (
        <div className="banner banner--info">
          Логи для окружения «{env}» не настроены на бэке (нет доступа к
          Grafana/Loki для этого стенда).
        </div>
      )}

      {loading && lines === null && <p className="hint">Загружаю логи…</p>}

      {!loading &&
        !notConfigured &&
        error === null &&
        lines !== null &&
        lines.length === 0 && (
          <div className="empty-state">
            <div className="empty-state__title">
              ▸ Нет событий этого типа для прогона
            </div>
            <div className="empty-state__hint">
              За выбранное окно строк не найдено — попробуйте расширить окно или
              проверить список сервисов.
            </div>
          </div>
        )}

      {!loading &&
        lines === null &&
        !notConfigured &&
        error === null &&
        defaultServices.length === 0 && (
          <div className="empty-state">
            <div className="empty-state__title">
              ▸ Впишите сервисы и нажмите «Загрузить логи»
            </div>
            <div className="empty-state__hint">
              У сценариев прогона нет привязанных сервисов (relatedServices) —
              угадать список неоткуда.
            </div>
          </div>
        )}

      {lines !== null && lines.length > 0 && (
        <div className="table-wrap">
          <table className="table events-table">
            <thead>
              <tr>
                <th>Время</th>
                <th>Сервис</th>
                <th>Строка</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td className="hint">{formatTimeShort(l.ts)}</td>
                  <td className="hint">{l.service}</td>
                  <td className="events-table__mono">{l.line}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
