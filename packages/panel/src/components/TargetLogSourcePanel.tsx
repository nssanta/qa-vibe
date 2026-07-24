import { useState } from "react";
import {
  clearTargetLogSource,
  setTargetLogSource,
  type LogSourceConfig,
  type LogSourceProvider,
  type TargetProfile,
} from "../api/projects";
import { Select, type SelectOption } from "./Select";
import { pushErrorToast, pushSuccessToast } from "./Toast";

/**
 * Инлайн-редактор источника логов ОДНОЙ цели проекта (задача #42): платформа
 * не привязана к Grafana/Loki — у каждой цели свой провайдер источника логов
 * (или его отсутствие вовсе — тогда бэк фолбэчится на process-env). Живёт
 * свёрнутым внутри карточки цели (см. ProjectsSection.tsx → TargetCard),
 * разворачивается по кнопке «Источник логов».
 *
 * Пароль НИКОГДА не предзаполняется значением с бэка — только то, что сам
 * пользователь ввёл в текущем открытии формы; если конфиг уже есть, вместо
 * значения показываем подсказку «пароль задан». `PUT .../log-source` —
 * ПОЛНАЯ перезапись конфига (бэк не мержит с прежним, см. api/projects.ts),
 * поэтому для `grafana-loki` пароль обязателен КАЖДЫЙ раз при сохранении, а
 * не только при первой настройке — иначе бэк ответит 400.
 */

/** Опции провайдера — те же три, что понимает бэк (validateLogSourceConfig). */
const PROVIDER_OPTIONS: SelectOption[] = [
  { value: "grafana-loki", label: "Grafana-Loki (через прокси)" },
  { value: "loki", label: "Loki напрямую" },
  { value: "none", label: "Нет (выключить логи)" },
];

/**
 * Короткая подпись провайдера для бейджа на карточке цели.
 *
 * @param target Цель проекта (см. `logSource`).
 */
export function logSourceBadgeLabel(target: TargetProfile): string {
  const src = target.logSource;
  if (src === undefined) return "логи: env-дефолт";
  if (src.provider === "none") return "логи: отключены";
  return `логи: ${src.provider}`;
}

/** «Приглушённый» бейдж (нет явного провайдера) — для стилизации на карточке. */
export function isLogSourceMuted(target: TargetProfile): boolean {
  return target.logSource === undefined || target.logSource.provider === "none";
}

export function TargetLogSourcePanel({
  projectId,
  target,
  onSaved,
}: {
  projectId: string;
  target: TargetProfile;
  onSaved: () => void;
}): JSX.Element {
  const existing = target.logSource;
  const [provider, setProvider] = useState<LogSourceProvider>(existing?.provider ?? "none");
  const [url, setUrl] = useState(existing?.url ?? "");
  const [user, setUser] = useState(existing?.user ?? "");
  const [password, setPassword] = useState("");
  const [datasourceUid, setDatasourceUid] = useState(existing?.datasourceUid ?? "");
  const [serviceLabel, setServiceLabel] = useState(existing?.serviceLabel ?? "");
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Конфиг с паролем уже существовал (для подсказки у поля пароля) — сам
  // пароль не читаем, только сам факт, что провайдер его использует.
  const hadPasswordCapableConfig =
    existing !== undefined && (existing.provider === "grafana-loki" || existing.provider === "loki");

  const canSave =
    !saving &&
    (provider === "none" ||
      (provider === "loki" && url.trim() !== "") ||
      (provider === "grafana-loki" &&
        url.trim() !== "" &&
        user.trim() !== "" &&
        password.trim() !== "" &&
        datasourceUid.trim() !== ""));

  const onSave = async (): Promise<void> => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    const cfg: LogSourceConfig = { provider };
    if (provider !== "none") {
      if (url.trim() !== "") cfg.url = url.trim();
      if (user.trim() !== "") cfg.user = user.trim();
      if (password.trim() !== "") cfg.password = password.trim();
      if (provider === "grafana-loki" && datasourceUid.trim() !== "") {
        cfg.datasourceUid = datasourceUid.trim();
      }
      if (serviceLabel.trim() !== "") cfg.serviceLabel = serviceLabel.trim();
    }
    try {
      await setTargetLogSource(projectId, target.id, cfg);
      pushSuccessToast(`Источник логов цели «${target.name}» сохранён`);
      setPassword("");
      onSaved();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      pushErrorToast(`Не удалось сохранить источник логов: ${msg}`);
    } finally {
      setSaving(false);
    }
  };

  const onClear = async (): Promise<void> => {
    setClearing(true);
    setError(null);
    try {
      await clearTargetLogSource(projectId, target.id);
      pushSuccessToast(`Источник логов цели «${target.name}» сброшен на env-дефолт`);
      setProvider("none");
      setUrl("");
      setUser("");
      setPassword("");
      setDatasourceUid("");
      setServiceLabel("");
      onSaved();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      pushErrorToast(`Не удалось сбросить источник логов: ${msg}`);
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="log-source">
      <label className="log-source__field">
        <span>Провайдер</span>
        <Select
          value={provider}
          onChange={(v) => setProvider(v as LogSourceProvider)}
          options={PROVIDER_OPTIONS}
          ariaLabel="Провайдер источника логов"
        />
      </label>

      {provider !== "none" && (
        <>
          <label className="log-source__field log-source__field--wide">
            <span>URL {provider === "grafana-loki" ? "Grafana" : "Loki"}</span>
            <input
              type="text"
              placeholder={
                provider === "grafana-loki"
                  ? "https://grafana.example.com"
                  : "http://loki.internal:3100"
              }
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </label>
          <label className="log-source__field">
            <span>
              Логин {provider === "loki" && <span className="hint">— опционально</span>}
            </span>
            <input type="text" value={user} onChange={(e) => setUser(e.target.value)} placeholder="admin" />
          </label>
          <label className="log-source__field">
            <span>
              Пароль {provider === "loki" && <span className="hint">— опционально</span>}
            </span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={hadPasswordCapableConfig ? "задан — впишите новый, чтобы изменить" : "••••••"}
              autoComplete="new-password"
            />
          </label>
          {provider === "grafana-loki" && (
            <label className="log-source__field">
              <span>Datasource UID</span>
              <input
                type="text"
                value={datasourceUid}
                onChange={(e) => setDatasourceUid(e.target.value)}
                placeholder="P8E80F9AEF21F6940"
              />
            </label>
          )}
          <label className="log-source__field">
            <span>
              Лейбл сервиса <span className="hint">— опционально, дефолт «service_name»</span>
            </span>
            <input
              type="text"
              value={serviceLabel}
              onChange={(e) => setServiceLabel(e.target.value)}
              placeholder="service_name"
            />
          </label>
        </>
      )}

      {hadPasswordCapableConfig && (
        <p className="hint log-source__hint">
          Пароль задан на бэке и не показывается повторно — впиши новый, только если хочешь его сменить.
        </p>
      )}

      {error !== null && <div className="banner banner--error">{error}</div>}

      <div className="log-source__actions">
        <button type="button" className="btn-sm" disabled={!canSave} onClick={() => void onSave()}>
          {saving ? "Сохраняю…" : "Сохранить источник логов"}
        </button>
        <button
          type="button"
          className="btn-sm"
          disabled={clearing || existing === undefined}
          onClick={() => void onClear()}
          title={existing === undefined ? "Конфиг не задан — нечего сбрасывать" : "Вернуть цель к env-дефолту"}
        >
          {clearing ? "…" : "Сбросить"}
        </button>
      </div>
    </div>
  );
}
