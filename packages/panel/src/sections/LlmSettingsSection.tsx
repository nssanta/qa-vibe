import { useEffect, useMemo, useState, type FormEvent } from "react";
import "../styles/llm-settings.css";
import { ApiErrorBanner, EmptyState } from "../components/Banner";
import { confirmDialog } from "../components/ConfirmModal";
import { pushErrorToast, pushSuccessToast } from "../components/Toast";
import { emitGlobalRefresh, useFetch } from "../hooks";
import {
  addManualLlmModel,
  compareLlm,
  listLlmConnections,
  listLlmModels,
  listLlmPolicies,
  listLlmProviders,
  probeLlmConnection,
  refreshLlmModels,
  removeLlmConnection,
  saveLlmConnection,
  removeLlmPolicy,
  saveLlmPolicy,
  type LlmConnection,
  type LlmFeature,
  type LlmModel,
  type LlmRoute,
  type LlmScope,
  type LlmTier,
} from "../api/llm";

const FEATURES: Array<{ value: LlmFeature; label: string }> = [
  { value: "default", label: "По умолчанию" },
  { value: "draft", label: "Создание теста" },
  { value: "agent", label: "AI-агент" },
  { value: "diagnose", label: "Диагностика" },
];
const TIERS: Array<{ value: LlmTier; label: string }> = [
  { value: "standard", label: "Обычная" },
  { value: "advanced", label: "Продвинутая" },
];

function routeKey(route: LlmRoute): string {
  return `${route.connectionId}:${route.modelId}`;
}

export function LlmSettingsSection(): JSX.Element {
  const providers = useFetch((signal) => listLlmProviders(signal));
  const connections = useFetch((signal) => listLlmConnections(signal));
  const policies = useFetch((signal) => listLlmPolicies(signal));
  const [models, setModels] = useState<Record<string, LlmModel[]>>({});
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [scope, setScope] = useState<LlmScope>("project");
  const [providerId, setProviderId] = useState("");
  const [name, setName] = useState("");
  const [secret, setSecret] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [policyScope, setPolicyScope] = useState<LlmScope>("project");
  const [feature, setFeature] = useState<LlmFeature>("default");
  const [tier, setTier] = useState<LlmTier>("standard");
  const [routes, setRoutes] = useState<LlmRoute[]>([]);
  const [prompt, setPrompt] = useState(
    "Кратко опиши, какие риски есть у этого тестового сценария.",
  );
  const [compareRoutes, setCompareRoutes] = useState<LlmRoute[]>([]);
  const [compareResult, setCompareResult] = useState<
    Awaited<ReturnType<typeof compareLlm>>["results"] | null
  >(null);
  const [comparing, setComparing] = useState(false);

  const selectedProvider = providers.data?.providers.find(
    (provider) => provider.id === providerId,
  );
  const enabledConnectionIds = useMemo(
    () =>
      new Set(
        connections.data?.connections
          .filter((connection) => connection.enabled)
          .map((connection) => connection.id) ?? [],
      ),
    [connections.data],
  );
  const routeOptions = useMemo(
    () =>
      Object.entries(models)
        .filter(([connectionId]) => enabledConnectionIds.has(connectionId))
        .flatMap(([connectionId, list]) =>
          list.map((model) => ({ connectionId, model })),
        ),
    [models, enabledConnectionIds],
  );
  const pageError = providers.error ?? connections.error ?? policies.error;
  const selectedPolicy = policies.data?.policies.find(
    (policy) =>
      policy.scope === policyScope &&
      policy.feature === feature &&
      policy.tier === tier,
  );

  useEffect(() => {
    setRoutes(selectedPolicy?.routes ?? []);
  }, [selectedPolicy]);

  const resetConnectionForm = (): void => {
    setFormOpen(false);
    setEditingId(null);
    setScope("project");
    setProviderId("");
    setName("");
    setSecret("");
    setBaseUrl("");
  };
  const editConnection = (connection: LlmConnection): void => {
    setEditingId(connection.id);
    setScope(connection.scope);
    setProviderId(connection.providerId);
    setName(connection.name);
    setSecret("");
    setBaseUrl(connection.baseUrl);
    setFormOpen(true);
  };

  const loadModels = async (
    connection: LlmConnection,
    force = false,
  ): Promise<void> => {
    try {
      const response = force
        ? await refreshLlmModels(connection.id)
        : await listLlmModels(connection.id);
      setModels((old) => ({ ...old, [connection.id]: response.models }));
    } catch (error) {
      pushErrorToast(
        `Не удалось получить модели: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };
  const saveConnection = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!providerId || !name.trim() || (!editingId && !secret.trim()) || saving)
      return;
    setSaving(true);
    try {
      await saveLlmConnection(
        editingId
          ? {
              id: editingId,
              name: name.trim(),
              ...(secret.trim() ? { secret: secret.trim() } : {}),
              ...(selectedProvider?.customBaseUrl
                ? { baseUrl: baseUrl.trim() }
                : {}),
            }
          : {
              scope,
              providerId,
              name: name.trim(),
              secret: secret.trim(),
              ...(selectedProvider?.customBaseUrl
                ? { baseUrl: baseUrl.trim() }
                : {}),
            },
      );
      pushSuccessToast(
        editingId
          ? "LLM-подключение обновлено"
          : "LLM-подключение сохранено; ключ больше не показывается",
      );
      resetConnectionForm();
      connections.refresh();
    } catch (error) {
      pushErrorToast(
        `Не удалось сохранить: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setSaving(false);
    }
  };
  const toggleConnection = async (connection: LlmConnection): Promise<void> => {
    const referenced =
      policies.data?.policies.filter((policy) =>
        policy.routes.some((route) => route.connectionId === connection.id),
      ) ?? [];
    if (connection.enabled && referenced.length > 0) {
      const ok = await confirmDialog({
        title: "Отключить LLM-подключение?",
        message: `Оно используется в ${referenced.length} маршруте(ах). Эти маршруты будут пропускать подключение до повторного включения.`,
        confirmLabel: "Отключить",
        danger: true,
      });
      if (!ok) return;
    }
    try {
      await saveLlmConnection({
        id: connection.id,
        enabled: !connection.enabled,
      });
      pushSuccessToast(
        connection.enabled ? "Подключение отключено" : "Подключение включено",
      );
      connections.refresh();
    } catch (error) {
      pushErrorToast(
        error instanceof Error
          ? error.message
          : "Не удалось изменить подключение",
      );
    }
  };
  const deleteConnection = async (connection: LlmConnection): Promise<void> => {
    const ok = await confirmDialog({
      title: "Удалить LLM-подключение?",
      message: `«${connection.name}» и его кэш моделей будут удалены. Маршруты сначала нужно освободить.`,
      confirmLabel: "Удалить",
      danger: true,
    });
    if (!ok) return;
    try {
      await removeLlmConnection(connection.id);
      pushSuccessToast("Подключение удалено");
      connections.refresh();
    } catch (error) {
      pushErrorToast(
        error instanceof Error
          ? error.message
          : "Не удалось удалить подключение",
      );
    }
  };
  const addManualModel = async (connection: LlmConnection): Promise<void> => {
    const modelId = window.prompt(
      "ID модели (используй только если upstream пока её не отдаёт):",
    );
    if (!modelId?.trim()) return;
    try {
      await addManualLlmModel(connection.id, modelId.trim());
      await loadModels(connection);
      pushSuccessToast("Ручной ID модели добавлен");
    } catch (error) {
      pushErrorToast(
        error instanceof Error ? error.message : "Не удалось добавить модель",
      );
    }
  };
  const addRoute = (value: string, target: "policy" | "compare"): void => {
    const [connectionId, ...rest] = value.split(":");
    const modelId = rest.join(":");
    if (!connectionId || !modelId) return;
    const route = { connectionId, modelId };
    const current = target === "policy" ? routes : compareRoutes;
    if (
      current.some((item) => routeKey(item) === routeKey(route)) ||
      current.length >= 5
    )
      return;
    target === "policy"
      ? setRoutes([...current, route])
      : setCompareRoutes([...current, route]);
  };
  const savePolicy = async (): Promise<void> => {
    if (routes.length === 0) {
      pushErrorToast("Добавь хотя бы одну модель в маршрут");
      return;
    }
    try {
      await saveLlmPolicy({ scope: policyScope, feature, tier, routes });
      pushSuccessToast("Маршрут сохранён");
      policies.refresh();
      emitGlobalRefresh();
    } catch (error) {
      pushErrorToast(
        error instanceof Error ? error.message : "Не удалось сохранить маршрут",
      );
    }
  };
  const clearPolicy = async (): Promise<void> => {
    if (!selectedPolicy) return;
    const ok = await confirmDialog({
      title: "Очистить LLM-маршрут?",
      message: `${policyScope} · ${feature} · ${tier}`,
      confirmLabel: "Очистить",
      danger: true,
    });
    if (!ok) return;
    try {
      await removeLlmPolicy(policyScope, feature, tier);
      setRoutes([]);
      policies.refresh();
      emitGlobalRefresh();
      pushSuccessToast("Маршрут очищен");
    } catch (error) {
      pushErrorToast(
        error instanceof Error ? error.message : "Не удалось очистить маршрут",
      );
    }
  };
  const runCompare = async (): Promise<void> => {
    if (!prompt.trim() || compareRoutes.length === 0) {
      pushErrorToast("Нужны запрос и хотя бы одна модель");
      return;
    }
    setComparing(true);
    setCompareResult(null);
    try {
      setCompareResult(
        (await compareLlm(prompt.trim(), compareRoutes)).results,
      );
    } catch (error) {
      pushErrorToast(
        error instanceof Error ? error.message : "Сравнение не удалось",
      );
    } finally {
      setComparing(false);
    }
  };

  return (
    <section className="section llm-settings">
      <header className="section__header">
        <div>
          <h1>Настройки LLM</h1>
          <p>
            Подключения, модели, приоритеты и безопасная проверка — в одном
            месте.
          </p>
        </div>
        <button
          className="btn btn--primary"
          onClick={() => {
            if (formOpen) resetConnectionForm();
            else setFormOpen(true);
          }}
        >
          {formOpen ? "Отмена" : "+ Подключение"}
        </button>
      </header>
      {pageError !== null && <ApiErrorBanner error={pageError} />}
      {formOpen && (
        <form
          className="run-form llm-form"
          onSubmit={(event) => void saveConnection(event)}
        >
          <label>
            Область
            <select
              disabled={editingId !== null}
              value={scope}
              onChange={(e) => setScope(e.target.value as LlmScope)}
            >
              <option value="project">Этот проект</option>
              <option value="platform">Вся платформа</option>
            </select>
          </label>
          <label>
            Провайдер
            <select
              disabled={editingId !== null}
              required
              value={providerId}
              onChange={(e) => setProviderId(e.target.value)}
            >
              <option value="">Выбери провайдера</option>
              {providers.data?.providers.map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {provider.category === "aggregator" ? "Агрегатор · " : ""}
                  {provider.title}
                </option>
              ))}
            </select>
          </label>
          <label>
            Название
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Например, OpenRouter team"
            />
          </label>
          {selectedProvider?.customBaseUrl && (
            <label>
              HTTPS endpoint
              <input
                required
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://llm.example.com/v1"
              />
            </label>
          )}
          <label>
            API-ключ
            <input
              required={!editingId}
              type="password"
              autoComplete="new-password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder={
                editingId
                  ? "Оставь пустым, чтобы не менять"
                  : "Не сохраняется в браузере"
              }
            />
          </label>
          <button className="btn btn--primary" disabled={saving}>
            {saving
              ? "Сохраняю…"
              : editingId
                ? "Сохранить изменения"
                : "Сохранить"}
          </button>
        </form>
      )}
      <div className="llm-grid">
        <article className="panel llm-panel">
          <h2>1. Подключения</h2>
          <p className="muted">
            Ключи шифруются на сервере и возвращаются только маской.
          </p>
          {connections.loading && <p>Загрузка…</p>}
          {connections.data?.connections.length === 0 && (
            <EmptyState>
              Добавь первое подключение: OpenRouter, Groq, китайский провайдер
              или свой OpenAI-совместимый endpoint.
            </EmptyState>
          )}
          {connections.data?.connections.map((connection) => (
            <div className="llm-connection" key={connection.id}>
              <strong>{connection.name}</strong>
              <span>
                {connection.providerId} ·{" "}
                {connection.scope === "project" ? "проект" : "платформа"} ·{" "}
                {connection.secretMask} ·{" "}
                {connection.enabled ? "включено" : "отключено"}
              </span>
              <div className="llm-actions">
                <button
                  className="btn"
                  onClick={() => editConnection(connection)}
                >
                  Изменить
                </button>
                <button
                  className="btn"
                  onClick={() => void toggleConnection(connection)}
                >
                  {connection.enabled ? "Отключить" : "Включить"}
                </button>
                <button
                  className="btn"
                  onClick={() => void loadModels(connection, true)}
                >
                  ↻ Модели
                </button>
                <button
                  className="btn"
                  onClick={() => void addManualModel(connection)}
                >
                  + ID вручную
                </button>
                <button
                  className="btn"
                  onClick={() => void deleteConnection(connection)}
                >
                  Удалить
                </button>
              </div>
              {(models[connection.id] ?? []).length > 0 && (
                <div className="llm-models">
                  {models[connection.id]?.map((model) => (
                    <button
                      key={model.modelId}
                      className="chip"
                      title={model.modelId}
                      onClick={() =>
                        void probeLlmConnection(connection.id, model.modelId)
                          .then((r) =>
                            pushSuccessToast(
                              `${model.name}: ${r.latencyMs} мс`,
                            ),
                          )
                          .catch((e) =>
                            pushErrorToast(
                              e instanceof Error
                                ? e.message
                                : "Probe не удался",
                            ),
                          )
                      }
                    >
                      {model.name}
                      {model.free ? " · free" : ""}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </article>
        <article className="panel llm-panel">
          <h2>2. Маршруты</h2>
          <p className="muted">
            Первый маршрут основной; следующие — явный fallback. Переключений на
            платные модели автоматически не будет.
          </p>
          <div className="llm-policy-controls">
            <label>
              Область
              <select
                value={policyScope}
                onChange={(e) => setPolicyScope(e.target.value as LlmScope)}
              >
                <option value="project">Проект</option>
                <option value="platform">Платформа</option>
              </select>
            </label>
            <label>
              Функция
              <select
                value={feature}
                onChange={(e) => setFeature(e.target.value as LlmFeature)}
              >
                {FEATURES.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Класс
              <select
                value={tier}
                onChange={(e) => setTier(e.target.value as LlmTier)}
              >
                {TIERS.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            Добавить модель
            <select
              value=""
              onChange={(e) => {
                addRoute(e.target.value, "policy");
                e.currentTarget.value = "";
              }}
            >
              <option value="">Сначала обнови модели подключения</option>
              {routeOptions.map(({ connectionId, model }) => (
                <option
                  key={`${connectionId}:${model.modelId}`}
                  value={`${connectionId}:${model.modelId}`}
                >
                  {model.name}
                  {model.free ? " · free" : ""}
                </option>
              ))}
            </select>
          </label>
          <RouteList
            routes={routes}
            onRemove={(index) =>
              setRoutes(routes.filter((_, i) => i !== index))
            }
          />
          <div className="llm-actions">
            <button
              className="btn btn--primary"
              onClick={() => void savePolicy()}
            >
              Сохранить маршрут
            </button>
            {selectedPolicy && (
              <button className="btn" onClick={() => void clearPolicy()}>
                Очистить маршрут
              </button>
            )}
          </div>
          {policies.data?.policies.length ? (
            <details>
              <summary>
                Сохранённые маршруты ({policies.data.policies.length})
              </summary>
              {policies.data.policies.map((policy) => (
                <p key={`${policy.scope}:${policy.feature}:${policy.tier}`}>
                  {policy.scope} · {policy.feature} · {policy.tier}:{" "}
                  {policy.routes.map((route) => route.modelId).join(" → ")}
                </p>
              ))}
            </details>
          ) : null}
        </article>
        <article className="panel llm-panel">
          <h2>3. Тест-студия</h2>
          <textarea
            value={prompt}
            maxLength={4000}
            onChange={(e) => setPrompt(e.target.value)}
            aria-label="Запрос для сравнения"
          />
          <label>
            Добавить в сравнение
            <select
              value=""
              onChange={(e) => {
                addRoute(e.target.value, "compare");
                e.currentTarget.value = "";
              }}
            >
              <option value="">Выбери модель</option>
              {routeOptions.map(({ connectionId, model }) => (
                <option
                  key={`${connectionId}:${model.modelId}`}
                  value={`${connectionId}:${model.modelId}`}
                >
                  {model.name}
                </option>
              ))}
            </select>
          </label>
          <RouteList
            routes={compareRoutes}
            onRemove={(index) =>
              setCompareRoutes(compareRoutes.filter((_, i) => i !== index))
            }
          />
          <button
            className="btn btn--primary"
            disabled={comparing}
            onClick={() => void runCompare()}
          >
            {comparing ? "Сравниваю…" : "Сравнить модели"}
          </button>
          {compareResult?.map((result) => (
            <div className="llm-result" key={routeKey(result)}>
              <strong>
                {result.modelId} · {result.latencyMs} мс
              </strong>
              <p>{result.ok ? result.text : `Ошибка: ${result.error}`}</p>
            </div>
          ))}
        </article>
      </div>
    </section>
  );
}

function RouteList({
  routes,
  onRemove,
}: {
  routes: LlmRoute[];
  onRemove: (index: number) => void;
}): JSX.Element {
  return (
    <ol className="llm-routes">
      {routes.map((route, index) => (
        <li key={routeKey(route)}>
          <code>{route.modelId}</code>
          <button className="link-button" onClick={() => onRemove(index)}>
            убрать
          </button>
        </li>
      ))}
    </ol>
  );
}
