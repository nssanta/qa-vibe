import { useMemo, useState } from "react";
import { ApiError } from "../api";
import { listAccounts } from "../api/accounts";
import { getBrowserProfiles } from "../api/browserProfiles";
import { getActiveProject } from "../api/projects";
import {
  runGroupFanout,
  setGroupOverrides,
  type GroupFanoutRun,
  type NetworkConfig,
  type NetworkPreset,
  type OverrideConfig,
  type ScenarioGroup,
  type TimeoutsConfig,
} from "../api/scenarioGroups";
import { KNOWN_ENVS } from "../constants";
import { useEscapeToClose, useFetch, type Route } from "../hooks";
import type { ScenarioMeta } from "../types";
import { confirmDialog } from "./ConfirmModal";
import { InfoTip } from "./InfoTip";
import { Select, type SelectOption } from "./Select";
import { pushErrorToast, pushSuccessToast } from "./Toast";

/**
 * «Конфиг по тестам» — гибкий режим поверх простого «запустить весь набор
 * одним прогоном»: таблица оверрайдов запуска ПО КАЖДОМУ сценарию набора
 * (env/аккаунт/роль/сессия/сеть/таймауты) + отдельная кнопка «Запустить набор
 * (по конфигу)» (fan-out — см. api/scenarioGroups.ts). Пусто в ячейке =
 * «(как в запуске)» — сценарий наследует общий конфиг, ничего не переопределено.
 *
 * Рендерится РАЗВЁРНУТОЙ панелью внутри карточки набора (ScenarioGroupsBoard),
 * которая уже владеет состоянием "свёрнуто/развёрнуто" — этот компонент
 * монтируется только когда панель открыта (не тратит опрос аккаунтов и
 * состояние черновика впустую на свёрнутых карточках).
 */

/** Опции роли: пусто = наследовать, иначе явный user/admin. */
const ROLE_OPTIONS: SelectOption[] = [
  { value: "", label: "(как в запуске)" },
  { value: "user", label: "user" },
  { value: "admin", label: "admin" },
];

/** Базовые опции сети — только пресеты (точные kbps/latency в таблице не редактируем, см. задачу). */
const NETWORK_BASE_OPTIONS: SelectOption[] = [
  { value: "", label: "(как в запуске)" },
  { value: "offline", label: "Offline" },
  { value: "slow-3g", label: "Slow 3G" },
  { value: "fast-3g", label: "Fast 3G" },
];

/** Служебное значение селекта сети — «задано точными параметрами, не пресетом» (см. networkSelectValue). */
const NETWORK_CUSTOM = "__custom__";

/** Строковое значение селекта сети для текущего оверрайда (пресет как есть, точные параметры → служебная метка). */
function networkSelectValue(n: NetworkConfig | undefined): string {
  if (n === undefined) return "";
  return typeof n === "string" ? n : NETWORK_CUSTOM;
}

/** Опции селекта сети — с пометкой «особые параметры», если сейчас там НЕ пресет (не теряем непонятное значение молча). */
function networkOptionsFor(current: string): SelectOption[] {
  if (current !== NETWORK_CUSTOM) return NETWORK_BASE_OPTIONS;
  return [
    ...NETWORK_BASE_OPTIONS,
    { value: NETWORK_CUSTOM, label: "особые параметры (заданы не здесь)" },
  ];
}

/** Одно числовое поле таймаутов — ключ/подпись/пояснение для формы редактора. */
const TIMEOUT_FIELDS: {
  key: keyof TimeoutsConfig;
  label: string;
  hint: string;
}[] = [
  {
    key: "test",
    label: "Тест целиком",
    hint: "Общий лимит на один тест (test timeout Playwright).",
  },
  {
    key: "action",
    label: "Действие",
    hint: "Клик/ввод/и т.п. — таймаут одного действия.",
  },
  { key: "navigation", label: "Навигация", hint: "Переход/загрузка страницы." },
  {
    key: "expect",
    label: "Проверка (expect)",
    hint: "Ожидание условия в assert’ах.",
  },
  {
    key: "element",
    label: "Ожидание элемента",
    hint: "Появление/видимость элемента на странице.",
  },
  {
    key: "chatReply",
    label: "Ответ бота",
    hint: "Ожидание ответа LLM/бота в чате — обычно самое долгое.",
  },
  {
    key: "download",
    label: "Скачивание файла",
    hint: "Ожидание завершения загрузки файла.",
  },
];

/** Пустой буфер текстовых полей редактора таймаутов (все — «не задано»). */
const EMPTY_TIMEOUTS_BUFFER: Record<keyof TimeoutsConfig, string> = {
  test: "",
  action: "",
  navigation: "",
  expect: "",
  element: "",
  chatReply: "",
  download: "",
};

/** Сколько полей таймаутов реально заданы — для бейджа на кнопке ячейки. */
function timeoutsCount(t: TimeoutsConfig | undefined): number {
  if (t === undefined) return 0;
  return Object.values(t).filter((v) => v !== undefined).length;
}

export function ScenarioGroupConfigPanel({
  group,
  scenarios,
  env,
  accountId,
  role,
  sessionName,
  navigate,
  onSaved,
}: {
  group: ScenarioGroup;
  /** Полный каталог (для заголовков сценариев в таблице по id). */
  scenarios: ScenarioMeta[];
  /** Глобально выбранный env — дефолт для «Запустить набор (по конфигу)». */
  env: string;
  /** Глобально выбранный аккаунт запуска (парсинг accountKey) — дефолт для fan-out. */
  accountId?: string;
  role?: string;
  sessionName?: string;
  navigate: (route: Route) => void;
  /** Список наборов у родителя мог устареть после сохранения — просим обновить. */
  onSaved: () => void;
}): JSX.Element {
  const titleById = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of scenarios) m.set(s.id, s.title);
    return m;
  }, [scenarios]);

  // Черновик оверрайдов — редактируется локально, на сервер уходит только по
  // явному «Сохранить конфиг» (PUT заменяет ВЕСЬ overrides набора, поэтому
  // копить правки в одном месте и слать пачкой логичнее, чем per-ячейку).
  const [initialSnapshot, setInitialSnapshot] = useState<
    Record<string, OverrideConfig>
  >(() => group.overrides ?? {});
  const [draft, setDraft] = useState<Record<string, OverrideConfig>>(
    () => group.overrides ?? {},
  );
  const dirty = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify(initialSnapshot),
    [draft, initialSnapshot],
  );
  const [saving, setSaving] = useState(false);

  // Аккаунты — для выпадающего списка ячейки «Аккаунт» (см. api/accounts.ts). Модуль
  // монтируется только пока панель развёрнута, поэтому фоновый опрос не копится
  // на свёрнутых карточках.
  const accountsQuery = useFetch((signal) => listAccounts(signal), {
    intervalMs: 30000,
  });

  // Активный проект — чтобы «цель» (адрес прод-стенда) в подтверждении фан-аута
  // бралась из реальной цели проекта, а не была захардкожена под один продукт
  // (задача #47). Недоступность (404/501/эндпоинт не смонтирован) не страшна —
  // resolveTargetHost сам откатится на нейтральный targetHost(env).
  const activeProjectQuery = useFetch((signal) => getActiveProject(signal), {
    intervalMs: 30000,
  });
  const activeProject = activeProjectQuery.data?.project ?? null;
  const accountOptions: SelectOption[] = useMemo(() => {
    const emails = new Set<string>();
    for (const a of accountsQuery.data?.accounts ?? []) emails.add(a.email);
    return [
      { value: "", label: "(как в запуске)" },
      ...Array.from(emails)
        .sort((a, b) => a.localeCompare(b))
        .map((e) => ({ value: e, label: e })),
    ];
  }, [accountsQuery.data]);

  const envOptions: SelectOption[] = useMemo(
    () => [
      { value: "", label: "(как в запуске)" },
      ...KNOWN_ENVS.map((e) => ({ value: e, label: e })),
    ],
    [],
  );

  // Профиль браузера (задача #31) — необязательный, только для «Запуск набора
  // (по конфигу)» (fan-out): резолвится ОДИН раз и передаётся в КАЖДЫЙ прогон
  // fan-out'а как база browserState (см. api/scenarioGroups.ts runGroupFanout).
  // Модуль может быть не примонтирован (404/501) — тогда просто прячем селект.
  const browserProfilesFetch = useFetch(
    (signal) => getBrowserProfiles(signal),
    { intervalMs: 30000 },
  );
  const browserProfilesNotReady =
    browserProfilesFetch.error instanceof ApiError &&
    (browserProfilesFetch.error.status === 404 ||
      browserProfilesFetch.error.status === 501);
  const browserProfileOptions: SelectOption[] = useMemo(
    () => [
      { value: "", label: "(как в запуске)" },
      ...(browserProfilesFetch.data?.profiles ?? []).map((p) => ({
        value: p.name,
        label: p.title,
      })),
    ],
    [browserProfilesFetch.data],
  );
  const [browserProfileName, setBrowserProfileName] = useState("");

  /** Слить патч в оверрайд сценария; поля со значением undefined убираем, пустой оверрайд — удаляем совсем. */
  const updateRow = (id: string, patch: Partial<OverrideConfig>): void => {
    setDraft((prev) => {
      const merged: OverrideConfig = { ...(prev[id] ?? {}), ...patch };
      for (const k of Object.keys(merged) as (keyof OverrideConfig)[]) {
        if (merged[k] === undefined) delete merged[k];
      }
      const next = { ...prev };
      if (Object.keys(merged).length === 0) delete next[id];
      else next[id] = merged;
      return next;
    });
  };

  /** Сбросить оверрайд сценария целиком (обратно на «как в запуске» по всем полям). */
  const resetRow = (id: string): void => {
    setDraft((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  // ── Редактор таймаутов (компактная модалка на 7 полей) ────────────────────
  const [timeoutsEditingId, setTimeoutsEditingId] = useState<string | null>(
    null,
  );
  const [timeoutsBuffer, setTimeoutsBuffer] = useState<
    Record<keyof TimeoutsConfig, string>
  >(EMPTY_TIMEOUTS_BUFFER);
  useEscapeToClose(timeoutsEditingId !== null, () =>
    setTimeoutsEditingId(null),
  );

  const openTimeoutsEditor = (id: string): void => {
    const t = draft[id]?.timeouts ?? {};
    setTimeoutsBuffer({
      test: t.test !== undefined ? String(t.test) : "",
      action: t.action !== undefined ? String(t.action) : "",
      navigation: t.navigation !== undefined ? String(t.navigation) : "",
      expect: t.expect !== undefined ? String(t.expect) : "",
      element: t.element !== undefined ? String(t.element) : "",
      chatReply: t.chatReply !== undefined ? String(t.chatReply) : "",
      download: t.download !== undefined ? String(t.download) : "",
    });
    setTimeoutsEditingId(id);
  };

  const applyTimeoutsEditor = (): void => {
    if (timeoutsEditingId === null) return;
    const next: TimeoutsConfig = {};
    for (const f of TIMEOUT_FIELDS) {
      const raw = timeoutsBuffer[f.key].trim();
      if (raw === "") continue;
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0) next[f.key] = Math.round(n);
    }
    updateRow(timeoutsEditingId, {
      timeouts: Object.keys(next).length > 0 ? next : undefined,
    });
    setTimeoutsEditingId(null);
  };

  // ── Сохранение конфига ──────────────────────────────────────────────────────
  const onSaveOverrides = async (): Promise<void> => {
    setSaving(true);
    try {
      // Защита от рассинхрона: если состав набора успел измениться (правка
      // где-то ещё), в PUT уходят только оверрайды сценариев, реально входящих
      // в набор СЕЙЧАС — иначе бэк отверг бы весь запрос из-за постороннего id.
      const toSave = Object.fromEntries(
        Object.entries(draft).filter(([id]) => group.scenarioIds.includes(id)),
      );
      const res = await setGroupOverrides(group.name, toSave);
      const saved = res.group.overrides ?? toSave;
      setInitialSnapshot(saved);
      setDraft(saved);
      pushSuccessToast(`Конфиг набора «${group.title}» сохранён`);
      onSaved();
    } catch (err) {
      pushErrorToast(
        `Не удалось сохранить конфиг: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setSaving(false);
    }
  };

  // ── Запуск по конфигу (fan-out) ─────────────────────────────────────────────
  const [fanoutRunning, setFanoutRunning] = useState(false);
  const [fanoutResult, setFanoutResult] = useState<GroupFanoutRun[] | null>(
    null,
  );

  const onRunFanout = async (): Promise<void> => {
    const effectiveEnvs = new Set([
      env,
      ...Object.values(draft)
        .map((override) => override.env)
        .filter((value): value is string => value !== undefined && value !== ""),
    ]);
    const liveTargets = (activeProject?.targets ?? []).filter(
      (target) => effectiveEnvs.has(target.env) && target.riskClass === "live",
    );
    if (liveTargets.length > 0) {
      const ok = await confirmDialog({
        title: "Запуск на живом сайте",
        message: `Набор «${group.title}» затронет: ${liveTargets.map((target) => `${target.name} — ${target.webUrl}`).join("; ")}. Продолжить?`,
        confirmLabel: "Подтвердить запуск",
        cancelLabel: "Отмена",
        danger: true,
      });
      if (!ok) return;
    }
    setFanoutRunning(true);
    setFanoutResult(null);
    try {
      const res = await runGroupFanout(group.name, {
        env,
        actor: "panel",
        ...(liveTargets.length > 0 ? { safetyMode: "confirmed" as const } : {}),
        ...(accountId !== undefined
          ? {
              accountId,
              role,
              ...(sessionName !== undefined ? { sessionName } : {}),
            }
          : {}),
        ...(browserProfileName !== ""
          ? { browserProfile: browserProfileName }
          : {}),
      });
      setFanoutResult(res.runs);
      const first = res.runs[0];
      pushSuccessToast(
        `Набор «${group.title}»: поставлено ${res.runs.length} прогон(ов) по конфигу`,
        first !== undefined
          ? () => navigate({ name: "run-detail", seq: first.seq })
          : undefined,
      );
    } catch (err) {
      pushErrorToast(
        `Не удалось запустить набор по конфигу: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setFanoutRunning(false);
    }
  };

  return (
    <div className="group-config-panel">
      <p className="hint group-config-panel__lead">
        Переопредели конфиг запуска для отдельных сценариев набора — пусто в
        ячейке значит «как в запуске» (общий конфиг). Сценарии с одинаковым
        итоговым конфигом при запуске «по конфигу» пойдут ОДНИМ прогоном.
      </p>

      {group.scenarioIds.length === 0 ? (
        <p className="hint">
          В наборе нет сценариев — добавь их через чекбоксы каталога и «Обновить
          набор».
        </p>
      ) : (
        <div className="table-wrap">
          <table className="table group-config-table">
            <thead>
              <tr>
                <th>Сценарий</th>
                <th>Env</th>
                <th>Аккаунт</th>
                <th>Роль</th>
                <th>Сессия</th>
                <th>Сеть</th>
                <th>Таймауты</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {group.scenarioIds.map((id) => {
                const ov = draft[id] ?? {};
                const hasOverride = Object.keys(ov).length > 0;
                const netValue = networkSelectValue(ov.network);
                const tCount = timeoutsCount(ov.timeouts);
                return (
                  <tr key={id}>
                    <td>
                      <div className="group-config-scenario">
                        <strong>{titleById.get(id) ?? id}</strong>
                        <span className="hint group-config-scenario__id">
                          {id}
                        </span>
                      </div>
                    </td>
                    <td>
                      <Select
                        value={ov.env ?? ""}
                        onChange={(v) =>
                          updateRow(id, { env: v === "" ? undefined : v })
                        }
                        options={envOptions}
                        ariaLabel={`Env для ${id}`}
                      />
                    </td>
                    <td>
                      <Select
                        value={ov.accountId ?? ""}
                        onChange={(v) =>
                          updateRow(id, { accountId: v === "" ? undefined : v })
                        }
                        options={accountOptions}
                        ariaLabel={`Аккаунт для ${id}`}
                      />
                    </td>
                    <td>
                      <Select
                        value={ov.role ?? ""}
                        onChange={(v) =>
                          updateRow(id, {
                            role:
                              v === "" ? undefined : (v as "user" | "admin"),
                          })
                        }
                        options={ROLE_OPTIONS}
                        ariaLabel={`Роль для ${id}`}
                      />
                    </td>
                    <td>
                      <input
                        type="text"
                        className="group-config-session-input"
                        placeholder="(как в запуске)"
                        value={ov.sessionName ?? ""}
                        onChange={(e) =>
                          updateRow(id, {
                            sessionName:
                              e.target.value.trim() === ""
                                ? undefined
                                : e.target.value,
                          })
                        }
                      />
                    </td>
                    <td>
                      <Select
                        value={netValue}
                        onChange={(v) =>
                          updateRow(id, {
                            network:
                              v === "" ? undefined : (v as NetworkPreset),
                          })
                        }
                        options={networkOptionsFor(netValue)}
                        ariaLabel={`Сеть для ${id}`}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn-sm group-config-timeouts-btn"
                        onClick={() => openTimeoutsEditor(id)}
                      >
                        {tCount > 0 ? `⏱ таймауты (${tCount})` : "⏱ таймауты…"}
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="link-button"
                        disabled={!hasOverride}
                        title="Сбросить оверрайд этого сценария"
                        onClick={() => resetRow(id)}
                      >
                        сброс
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="group-config-actions">
        <button
          type="button"
          className="btn-sm"
          disabled={!dirty || saving}
          onClick={() => void onSaveOverrides()}
        >
          {saving ? "Сохраняю…" : "💾 Сохранить конфиг"}
        </button>
        <button
          type="button"
          className="link-button"
          disabled={!dirty || saving}
          onClick={() => setDraft(initialSnapshot)}
        >
          отменить правки
        </button>
        <span className="group-config-actions__spacer" />
        {!browserProfilesNotReady && (
          <label className="group-config-actions__browser-profile">
            <span className="hint">профиль браузера</span>
            <Select
              value={browserProfileName}
              onChange={setBrowserProfileName}
              options={browserProfileOptions}
              ariaLabel="Профиль браузера для запуска по конфигу"
            />
          </label>
        )}
        <button
          type="button"
          className="btn-sm"
          disabled={dirty || fanoutRunning || group.scenarioIds.length === 0}
          title={
            dirty
              ? "Сначала сохрани конфиг — иначе запуск пойдёт по последнему СОХРАНЁННОМУ варианту"
              : `Запустить набор «${group.title}» с учётом конфига по тестам (env ${env}) — по одному прогону на уникальный эффективный конфиг`
          }
          onClick={() => void onRunFanout()}
        >
          {fanoutRunning
            ? "Запускаю…"
            : `▶ Запустить набор (по конфигу) @ ${env}`}
        </button>
      </div>

      {fanoutResult !== null && (
        <div className="group-config-fanout-result">
          <span className="hint">
            Поставлено {fanoutResult.length} прогон(ов):
          </span>
          <div className="chip-row">
            {fanoutResult.map((r) => (
              <button
                key={r.seq}
                type="button"
                className="chip chip--link"
                onClick={() => navigate({ name: "run-detail", seq: r.seq })}
                title={`${r.scenarios.length} сцен. · env ${r.config.env}`}
              >
                #{r.seq} · {r.scenarios.length} сцен.
              </button>
            ))}
          </div>
          <button
            type="button"
            className="link-button"
            onClick={() => setFanoutResult(null)}
          >
            скрыть
          </button>
        </div>
      )}

      {timeoutsEditingId !== null && (
        <div
          className="modal-scrim"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setTimeoutsEditingId(null);
          }}
        >
          <div
            className="modal group-config-timeouts-modal"
            role="dialog"
            aria-modal="true"
            data-augmented-ui="tl-clip br-clip border"
          >
            <div className="modal__title">
              Таймауты — {titleById.get(timeoutsEditingId) ?? timeoutsEditingId}
            </div>
            <p className="modal__body hint">
              Все поля в миллисекундах, необязательны — пустое значит «как в
              запуске».
            </p>
            <div className="group-config-timeouts-grid">
              {TIMEOUT_FIELDS.map((f) => (
                <label key={f.key} className="group-config-timeouts-field">
                  <span className="field-label-row">
                    {f.label}
                    <InfoTip text={f.hint} />
                  </span>
                  <input
                    type="number"
                    min={1}
                    step={100}
                    placeholder="—"
                    value={timeoutsBuffer[f.key]}
                    onChange={(e) =>
                      setTimeoutsBuffer((prev) => ({
                        ...prev,
                        [f.key]: e.target.value,
                      }))
                    }
                  />
                </label>
              ))}
            </div>
            <div className="modal__actions">
              <button
                type="button"
                className="modal__btn-ghost"
                onClick={() => setTimeoutsBuffer(EMPTY_TIMEOUTS_BUFFER)}
              >
                Очистить все
              </button>
              <button
                type="button"
                className="modal__btn-ghost"
                onClick={() => setTimeoutsEditingId(null)}
              >
                Отмена
              </button>
              <button type="button" onClick={applyTimeoutsEditor}>
                Применить
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
