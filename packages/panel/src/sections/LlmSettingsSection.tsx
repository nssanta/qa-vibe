import { useEffect, useMemo, useState, type FormEvent } from "react";
import "../styles/llm-settings.css";
import { ApiErrorBanner, EmptyState } from "../components/Banner";
import { confirmDialog } from "../components/ConfirmModal";
import {
  LlmModelPickerModal,
  type LlmModelOption,
} from "../components/LlmModelPickerModal";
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
  removeLlmPolicy,
  saveLlmConnection,
  saveLlmPolicy,
  type LlmConnection,
  type LlmFeature,
  type LlmModel,
  type LlmPolicy,
  type LlmProvider,
  type LlmRoute,
  type LlmScope,
  type LlmTier,
} from "../api/llm";

const FEATURES: Array<{ value: LlmFeature; label: string }> = [
  { value: "default", label: "Все обычные задачи" },
  { value: "draft", label: "Создание теста" },
  { value: "agent", label: "AI-агент" },
  { value: "diagnose", label: "Диагностика" },
];
const TIERS: Array<{ value: LlmTier; label: string }> = [
  { value: "standard", label: "Стандартная" },
  { value: "advanced", label: "Продвинутая" },
];
type PickerTarget = "main" | "route" | "compare";
type EffectiveFeature = "draft" | "agent" | "diagnose" | "compare";
const PROBE_CONTRACT_VERSION = 2;
const EFFECTIVE_FEATURES: Array<{
  value: EffectiveFeature;
  label: string;
  description: string;
}> = [
  {
    value: "draft",
    label: "Создание тестов",
    description: "Черновик шагов по описанию",
  },
  {
    value: "agent",
    label: "Браузерный агент",
    description: "Inspect и проверочный dry-run",
  },
  {
    value: "diagnose",
    label: "Диагностика",
    description: "Разбор причин падения",
  },
  {
    value: "compare",
    label: "Сравнение",
    description: "Базовая модель до добавления других",
  },
];

function routeKey(route: LlmRoute): string {
  return `${route.connectionId}:${route.modelId}`;
}

function modelForRoute(
  route: LlmRoute | null | undefined,
  options: LlmModelOption[],
): LlmModel | undefined {
  if (route === null || route === undefined) return undefined;
  return options.find(
    (option) =>
      option.connectionId === route.connectionId &&
      option.model.modelId === route.modelId,
  )?.model;
}

interface EffectivePolicy {
  routes: LlmRoute[];
  source: string;
}

/**
 * Повторяет порядок наследования backend `LlmSettingsStore.resolve`.
 * Для compare отдельной policy backend не имеет: базовой считается effective
 * default-модель, а дополнительные routes пользователь выбирает явно.
 */
function resolveEffectivePolicy(
  policies: LlmPolicy[],
  feature: LlmFeature | "compare",
  tier: LlmTier,
): EffectivePolicy | null {
  const requestedFeature: LlmFeature =
    feature === "compare" ? "default" : feature;
  const featureCandidates: LlmFeature[] =
    requestedFeature === "default"
      ? ["default"]
      : [requestedFeature, "default"];
  const tierCandidates: LlmTier[] =
    tier === "advanced" ? ["advanced", "standard"] : ["standard"];

  for (const scope of ["project", "platform"] as const) {
    for (const candidateTier of tierCandidates) {
      for (const candidateFeature of featureCandidates) {
        const policy = policies.find(
          (item) =>
            item.scope === scope &&
            item.feature === candidateFeature &&
            item.tier === candidateTier &&
            item.routes.length > 0,
        );
        if (policy === undefined) continue;
        const scopeLabel =
          scope === "project" ? "текущий проект" : "вся платформа";
        const source =
          feature === "compare"
            ? `основная модель · ${scopeLabel}`
            : candidateFeature === requestedFeature
              ? `отдельная настройка · ${scopeLabel}`
              : `унаследована из основной · ${scopeLabel}`;
        return {
          routes: policy.routes,
          source:
            candidateTier === tier ? source : `${source} · уровень standard`,
        };
      }
    }
  }
  return null;
}

export function LlmSettingsSection(): JSX.Element {
  const providers = useFetch((signal) => listLlmProviders(signal));
  const connections = useFetch((signal) => listLlmConnections(signal));
  const policies = useFetch((signal) => listLlmPolicies(signal));
  const [models, setModels] = useState<Record<string, LlmModel[]>>({});
  const [modelErrors, setModelErrors] = useState<Record<string, string>>({});
  const [modelsLoading, setModelsLoading] = useState(false);
  const [connectionModal, setConnectionModal] = useState<
    "new" | LlmConnection | null
  >(null);
  const [pickerTarget, setPickerTarget] = useState<PickerTarget | null>(null);
  const [mainCandidate, setMainCandidate] = useState<LlmRoute | null>(null);
  const [probeState, setProbeState] = useState<{
    key: string;
    latencyMs: number;
    resolvedModelId?: string;
  } | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  const [activating, setActivating] = useState(false);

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

  const allConnections = connections.data?.connections ?? [];
  const enabledConnections = useMemo(
    () => allConnections.filter((connection) => connection.enabled),
    [allConnections],
  );
  const enabledConnectionIds = useMemo(
    () => new Set(enabledConnections.map((connection) => connection.id)),
    [enabledConnections],
  );
  const modelOptions = useMemo<LlmModelOption[]>(
    () =>
      Object.entries(models)
        .filter(([connectionId]) => enabledConnectionIds.has(connectionId))
        .flatMap(([connectionId, list]) =>
          list.map((model) => ({ connectionId, model })),
        ),
    [enabledConnectionIds, models],
  );
  const visiblePolicies = policies.data?.policies ?? [];
  const effectiveMain = resolveEffectivePolicy(
    visiblePolicies,
    "default",
    "standard",
  );
  const activeMainRoute = effectiveMain?.routes[0] ?? null;
  const effectiveFeatures = EFFECTIVE_FEATURES.map((item) => ({
    ...item,
    effective: resolveEffectivePolicy(visiblePolicies, item.value, "standard"),
  }));
  const effectiveCompareRoute =
    effectiveFeatures.find((item) => item.value === "compare")?.effective
      ?.routes[0] ?? null;
  const selectedPolicy = policies.data?.policies.find(
    (policy) =>
      policy.scope === policyScope &&
      policy.feature === feature &&
      policy.tier === tier,
  );
  const mainConnection = allConnections.find(
    (connection) => connection.id === mainCandidate?.connectionId,
  );
  const mainModel = modelForRoute(mainCandidate, modelOptions);
  const persistedCheck =
    mainConnection?.lastCheck?.ok === true &&
    mainConnection.lastCheck.contractVersion === PROBE_CONTRACT_VERSION &&
    mainConnection.lastCheck.modelId === mainCandidate?.modelId
      ? mainConnection.lastCheck
      : undefined;
  const mainVerified =
    mainCandidate !== null &&
    probeError === null &&
    (probeState?.key === routeKey(mainCandidate) ||
      persistedCheck !== undefined);
  const verifiedResolvedModel =
    probeState?.key === (mainCandidate === null ? "" : routeKey(mainCandidate))
      ? probeState.resolvedModelId
      : persistedCheck?.resolvedModelId;
  const isMainActive =
    mainCandidate !== null &&
    activeMainRoute !== null &&
    routeKey(mainCandidate) === routeKey(activeMainRoute);
  const pageError = providers.error ?? connections.error ?? policies.error;

  useEffect(() => {
    if (mainCandidate === null && activeMainRoute !== null) {
      setMainCandidate(activeMainRoute);
    }
  }, [activeMainRoute, mainCandidate]);

  useEffect(() => {
    setRoutes(selectedPolicy?.routes ?? []);
  }, [selectedPolicy]);

  useEffect(() => {
    const missing = enabledConnections.filter(
      (connection) => models[connection.id] === undefined,
    );
    if (missing.length === 0) return;
    setModelsLoading(true);
    void Promise.allSettled(
      missing.map(async (connection) => {
        const response = await listLlmModels(connection.id);
        return [connection.id, response.models] as const;
      }),
    )
      .then((results) => {
        const nextModels: Record<string, LlmModel[]> = {};
        const nextErrors: Record<string, string> = {};
        results.forEach((result, index) => {
          const connection = missing[index];
          if (connection === undefined) return;
          if (result.status === "fulfilled") {
            nextModels[result.value[0]] = result.value[1];
          } else {
            nextModels[connection.id] = [];
            nextErrors[connection.id] =
              result.reason instanceof Error
                ? result.reason.message
                : "Каталог моделей недоступен";
          }
        });
        setModels((old) => ({ ...old, ...nextModels }));
        setModelErrors((old) => ({ ...old, ...nextErrors }));
      })
      .finally(() => setModelsLoading(false));
  }, [enabledConnections, models]);

  const refreshConnectionModels = async (
    connection: LlmConnection,
  ): Promise<void> => {
    setModelsLoading(true);
    try {
      const response = await refreshLlmModels(connection.id);
      setModels((old) => ({ ...old, [connection.id]: response.models }));
      setModelErrors((old) => {
        const next = { ...old };
        delete next[connection.id];
        return next;
      });
      pushSuccessToast(`Загружено моделей: ${response.models.length}`);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Не удалось обновить модели";
      setModelErrors((old) => ({ ...old, [connection.id]: message }));
      pushErrorToast(message);
    } finally {
      setModelsLoading(false);
    }
  };

  const selectModel = (route: LlmRoute): void => {
    if (pickerTarget === "main") {
      setMainCandidate(route);
      setProbeState(null);
      setProbeError(null);
    } else if (pickerTarget === "route") {
      setRoutes((old) =>
        old.length >= 5 ||
        old.some((item) => routeKey(item) === routeKey(route))
          ? old
          : [...old, route],
      );
    } else if (pickerTarget === "compare") {
      setCompareRoutes((old) =>
        old.length >= 5 ||
        old.some((item) => routeKey(item) === routeKey(route))
          ? old
          : [...old, route],
      );
    }
    setPickerTarget(null);
  };

  const addManualModel = async (
    connectionId: string,
    modelId: string,
  ): Promise<void> => {
    try {
      await addManualLlmModel(connectionId, modelId);
      const response = await listLlmModels(connectionId);
      setModels((old) => ({ ...old, [connectionId]: response.models }));
      pushSuccessToast("Модель добавлена");
    } catch (error) {
      pushErrorToast(
        error instanceof Error ? error.message : "Не удалось добавить модель",
      );
      throw error;
    }
  };

  const probeMain = async (): Promise<void> => {
    if (mainCandidate === null || probing) return;
    setProbing(true);
    setProbeState(null);
    setProbeError(null);
    try {
      const result = await probeLlmConnection(
        mainCandidate.connectionId,
        mainCandidate.modelId,
      );
      setProbeState({
        key: routeKey(mainCandidate),
        latencyMs: result.latencyMs,
        ...(result.resolvedModelId
          ? { resolvedModelId: result.resolvedModelId }
          : {}),
      });
      connections.refresh();
      pushSuccessToast(`Проверка прошла · ${result.latencyMs} мс`);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Модель не ответила";
      setProbeError(message);
      pushErrorToast(message);
    } finally {
      setProbing(false);
    }
  };

  const activateMain = async (): Promise<void> => {
    if (mainCandidate === null || !mainVerified || activating) return;
    setActivating(true);
    try {
      await saveLlmPolicy({
        scope: "project",
        feature: "default",
        tier: "standard",
        routes: [mainCandidate],
      });
      policies.refresh();
      emitGlobalRefresh();
      pushSuccessToast("Модель используется как основная");
    } catch (error) {
      pushErrorToast(
        error instanceof Error ? error.message : "Не удалось включить модель",
      );
    } finally {
      setActivating(false);
    }
  };

  const toggleConnection = async (connection: LlmConnection): Promise<void> => {
    const referenced =
      policies.data?.policies.filter((policy) =>
        policy.routes.some((route) => route.connectionId === connection.id),
      ) ?? [];
    if (connection.enabled && referenced.length > 0) {
      const ok = await confirmDialog({
        title: "Отключить провайдера?",
        message: `Подключение используется в ${referenced.length} настройках. Они временно перестанут работать.`,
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
      connections.refresh();
      pushSuccessToast(
        connection.enabled ? "Провайдер отключён" : "Провайдер включён",
      );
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
      title: "Удалить подключение?",
      message: `«${connection.name}», ключ и кэш моделей будут удалены.`,
      confirmLabel: "Удалить",
      danger: true,
    });
    if (!ok) return;
    try {
      await removeLlmConnection(connection.id);
      setModels((old) => {
        const next = { ...old };
        delete next[connection.id];
        return next;
      });
      connections.refresh();
      pushSuccessToast("Подключение удалено");
    } catch (error) {
      pushErrorToast(
        error instanceof Error ? error.message : "Не удалось удалить",
      );
    }
  };

  const saveAdvancedPolicy = async (): Promise<void> => {
    if (routes.length === 0) {
      pushErrorToast("Добавьте хотя бы одну модель");
      return;
    }
    try {
      await saveLlmPolicy({ scope: policyScope, feature, tier, routes });
      policies.refresh();
      emitGlobalRefresh();
      pushSuccessToast("Расширенная настройка сохранена");
    } catch (error) {
      pushErrorToast(
        error instanceof Error ? error.message : "Не удалось сохранить",
      );
    }
  };

  const clearAdvancedPolicy = async (): Promise<void> => {
    if (selectedPolicy === undefined) return;
    const ok = await confirmDialog({
      title: "Удалить эту настройку?",
      message: "Для функции снова начнёт действовать общая основная модель.",
      confirmLabel: "Удалить",
      danger: true,
    });
    if (!ok) return;
    try {
      await removeLlmPolicy(policyScope, feature, tier);
      setRoutes([]);
      policies.refresh();
      emitGlobalRefresh();
      pushSuccessToast("Настройка удалена");
    } catch (error) {
      pushErrorToast(
        error instanceof Error ? error.message : "Не удалось удалить",
      );
    }
  };

  const runCompare = async (): Promise<void> => {
    if (!prompt.trim() || compareRoutes.length === 0 || comparing) {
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
      <header className="section__header llm-header">
        <div>
          <h1>Настройка LLM</h1>
          <p>Подключите провайдера, выберите модель и проверьте её.</p>
        </div>
      </header>
      {pageError !== null && <ApiErrorBanner error={pageError} />}

      <article className="panel llm-setup" aria-label="Основная модель LLM">
        <div className="llm-setup__intro">
          <div>
            <span className="llm-eyebrow">Основная модель проекта</span>
            <h2>
              {isMainActive
                ? "LLM настроена и готова"
                : "Настройте LLM за несколько шагов"}
            </h2>
          </div>
          <SetupProgress
            connected={enabledConnections.length > 0}
            selected={mainCandidate !== null}
            verified={mainVerified}
            active={isMainActive}
          />
        </div>

        <div className="llm-setup__steps">
          <SetupStep
            number="1"
            title="Подключение"
            done={enabledConnections.length > 0}
          >
            {enabledConnections.length === 0 ? (
              <>
                <p>
                  Добавьте API-ключ провайдера. В браузере он не сохраняется.
                </p>
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={() => setConnectionModal("new")}
                >
                  Подключить провайдера
                </button>
              </>
            ) : (
              <div className="llm-ready-row">
                <div>
                  <strong>
                    {enabledConnections.length === 1
                      ? enabledConnections[0]?.name
                      : `${enabledConnections.length} провайдера подключено`}
                  </strong>
                  <span>API-ключ сохранён и зашифрован</span>
                </div>
                <span className="llm-ok-badge">Ключ сохранён</span>
              </div>
            )}
          </SetupStep>

          <SetupStep number="2" title="Модель" done={mainCandidate !== null}>
            {mainCandidate === null ? (
              <>
                <p>
                  Выберите модель из каталога. Бесплатные варианты показаны
                  первыми.
                </p>
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={enabledConnections.length === 0 || modelsLoading}
                  onClick={() => setPickerTarget("main")}
                >
                  {modelsLoading ? "Загружаю модели…" : "Выбрать модель"}
                </button>
              </>
            ) : (
              <>
                <SelectedModel
                  route={mainCandidate}
                  model={mainModel}
                  connection={mainConnection}
                  onChange={() => setPickerTarget("main")}
                />
                {mainCandidate.modelId === "openrouter/free" && (
                  <p className="llm-router-note">
                    AUTO выбирает случайную бесплатную модель для каждого
                    запроса. Для повторяемого результата выберите конкретную
                    модель с суффиксом :free.
                  </p>
                )}
              </>
            )}
          </SetupStep>

          <SetupStep number="3" title="Проверка" done={mainVerified}>
            {mainCandidate === null ? (
              <p>Сначала выберите модель.</p>
            ) : (
              <>
                <p>
                  Отправим один короткий реальный запрос с системной инструкцией
                  и проверим точный ответ.
                  {mainModel?.free === true
                    ? " Эта модель отмечена как FREE."
                    : " У платной модели возможна минимальная тарификация."}
                </p>
                <div className="llm-step-actions">
                  <button
                    type="button"
                    className="btn btn--primary"
                    disabled={probing}
                    onClick={() => void probeMain()}
                  >
                    {probing
                      ? "Проверяю…"
                      : mainVerified
                        ? "Проверить снова"
                        : "Проверить модель"}
                  </button>
                  {mainVerified && (
                    <span className="llm-probe-ok">
                      ✓ Системная инструкция работает
                      {probeState?.latencyMs !== undefined
                        ? ` · ${probeState.latencyMs} мс`
                        : mainConnection?.lastCheck?.latencyMs !== undefined
                          ? ` · ${mainConnection.lastCheck.latencyMs} мс`
                          : ""}
                    </span>
                  )}
                </div>
                {mainVerified && verifiedResolvedModel && (
                  <div className="llm-probe-model">
                    Фактически ответила: <code>{verifiedResolvedModel}</code>
                  </div>
                )}
                {probeError !== null && (
                  <div className="llm-inline-error">{probeError}</div>
                )}
              </>
            )}
          </SetupStep>

          <SetupStep number="4" title="Использование" done={isMainActive}>
            <p>
              {isMainActive
                ? "Эта модель используется для обычных LLM-задач текущего проекта."
                : "После успешной проверки назначьте модель основной для текущего проекта."}
            </p>
            <button
              type="button"
              className="btn btn--primary"
              disabled={!mainVerified || isMainActive || activating}
              onClick={() => void activateMain()}
            >
              {isMainActive
                ? "Используется как основная"
                : activating
                  ? "Сохраняю…"
                  : "Использовать как основную"}
            </button>
          </SetupStep>
        </div>
      </article>

      <article
        className="panel llm-effective"
        aria-label="Фактические модели функций"
      >
        <header className="llm-effective__header">
          <div>
            <span className="llm-eyebrow">Что используется сейчас</span>
            <h2>Модели по функциям</h2>
          </div>
          <p>
            Здесь показан итог наследования: отдельная настройка функции,
            основная модель проекта или общая модель платформы.
          </p>
        </header>
        <div className="llm-effective__grid">
          {effectiveFeatures.map((item) => {
            const route = item.effective?.routes[0];
            const model = modelForRoute(route, modelOptions);
            const connection = allConnections.find(
              (candidate) => candidate.id === route?.connectionId,
            );
            return (
              <section
                className={`llm-effective__card${
                  route === undefined ? " is-missing" : ""
                }`}
                key={item.value}
              >
                <span>{item.label}</span>
                <strong>
                  {model?.name ?? route?.modelId ?? "Не настроена"}
                </strong>
                {route !== undefined && <code>{route.modelId}</code>}
                <small>{item.description}</small>
                <em>
                  {item.effective?.source ?? "Нет доступного маршрута"}
                  {connection !== undefined ? ` · ${connection.name}` : ""}
                </em>
              </section>
            );
          })}
        </div>
      </article>

      <details className="panel llm-advanced">
        <summary>
          <span className="llm-advanced__summary-copy">
            <strong>Дополнительные настройки — необязательно</strong>
            <small>
              Откройте только для fallback, отдельной модели функции, управления
              подключениями или сравнения. Для обычной работы ничего менять не
              нужно.
            </small>
          </span>
          <span className="llm-advanced__toggle" aria-hidden="true">
            <span className="llm-advanced__open-label">
              Настроить вручную ↓
            </span>
            <span className="llm-advanced__close-label">Свернуть ↑</span>
          </span>
        </summary>

        <section className="llm-advanced__section">
          <header className="llm-advanced__header">
            <div>
              <h2>Подключения</h2>
              <p>Управление ключами и каталогами моделей.</p>
            </div>
            <button
              type="button"
              className="btn"
              onClick={() => setConnectionModal("new")}
            >
              + Провайдер
            </button>
          </header>
          {allConnections.length === 0 ? (
            <EmptyState>Подключений пока нет.</EmptyState>
          ) : (
            <div className="llm-connections">
              {allConnections.map((connection) => (
                <div className="llm-connection" key={connection.id}>
                  <div>
                    <strong>{connection.name}</strong>
                    <span>
                      {connection.providerId} · {connection.secretMask} ·{" "}
                      {models[connection.id]?.length ?? 0} моделей
                    </span>
                    {modelErrors[connection.id] !== undefined && (
                      <span className="llm-catalog-error">
                        Каталог недоступен.{" "}
                        <button
                          type="button"
                          className="link-button"
                          onClick={() =>
                            void refreshConnectionModels(connection)
                          }
                        >
                          Повторить
                        </button>
                      </span>
                    )}
                  </div>
                  <div className="llm-actions">
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setConnectionModal(connection)}
                    >
                      Изменить
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={modelsLoading}
                      onClick={() => void refreshConnectionModels(connection)}
                    >
                      Обновить модели
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void toggleConnection(connection)}
                    >
                      {connection.enabled ? "Отключить" : "Включить"}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void deleteConnection(connection)}
                    >
                      Удалить
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="llm-advanced__section">
          <header className="llm-advanced__header">
            <div>
              <h2>Маршрутизация и fallback</h2>
              <p>
                Необязательно: отдельные модели для функций и резервная цепочка.
              </p>
            </div>
          </header>
          <div className="llm-policy-controls">
            <label>
              Где действует
              <select
                value={policyScope}
                onChange={(event) =>
                  setPolicyScope(event.target.value as LlmScope)
                }
              >
                <option value="project">Текущий проект</option>
                <option value="platform">Вся платформа</option>
              </select>
            </label>
            <label>
              Для чего
              <select
                value={feature}
                onChange={(event) =>
                  setFeature(event.target.value as LlmFeature)
                }
              >
                {FEATURES.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Уровень
              <select
                value={tier}
                onChange={(event) => setTier(event.target.value as LlmTier)}
              >
                {TIERS.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <button
            type="button"
            className="btn"
            disabled={enabledConnections.length === 0}
            onClick={() => setPickerTarget("route")}
          >
            + Добавить модель в цепочку
          </button>
          <RouteChain
            routes={routes}
            connections={allConnections}
            onChange={setRoutes}
          />
          <div className="llm-actions">
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => void saveAdvancedPolicy()}
            >
              Сохранить настройку
            </button>
            {selectedPolicy !== undefined && (
              <button
                type="button"
                className="btn"
                onClick={() => void clearAdvancedPolicy()}
              >
                Удалить настройку
              </button>
            )}
          </div>
        </section>

        <section className="llm-advanced__section">
          <header className="llm-advanced__header">
            <div>
              <h2>Сравнение моделей</h2>
              <p>Один запрос отправляется выбранным моделям.</p>
            </div>
          </header>
          <textarea
            value={prompt}
            maxLength={4000}
            aria-label="Запрос для сравнения"
            onChange={(event) => setPrompt(event.target.value)}
          />
          <div className="llm-actions">
            {effectiveCompareRoute !== null &&
              compareRoutes.length < 5 &&
              !compareRoutes.some(
                (route) => routeKey(route) === routeKey(effectiveCompareRoute),
              ) && (
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    setCompareRoutes((old) => [effectiveCompareRoute, ...old])
                  }
                >
                  Использовать основную модель
                </button>
              )}
            <button
              type="button"
              className="btn"
              onClick={() => setPickerTarget("compare")}
            >
              + Добавить другую модель
            </button>
          </div>
          <RouteChain
            routes={compareRoutes}
            connections={allConnections}
            onChange={setCompareRoutes}
            compact
          />
          <button
            type="button"
            className="btn btn--primary"
            disabled={comparing || compareRoutes.length === 0}
            onClick={() => void runCompare()}
          >
            {comparing ? "Сравниваю…" : "Сравнить модели"}
          </button>
          {compareResult?.map((result) => (
            <div className="llm-result" key={routeKey(result)}>
              <strong>
                {result.modelId}
                {result.resolvedModelId &&
                result.resolvedModelId !== result.modelId
                  ? ` → ${result.resolvedModelId}`
                  : ""}{" "}
                · {result.latencyMs} мс
              </strong>
              <p>{result.ok ? result.text : `Ошибка: ${result.error}`}</p>
            </div>
          ))}
        </section>
      </details>

      {connectionModal !== null && (
        <ConnectionModal
          providers={providers.data?.providers ?? []}
          connections={allConnections}
          editing={connectionModal === "new" ? undefined : connectionModal}
          onClose={() => setConnectionModal(null)}
          onSaved={(connection) => {
            setConnectionModal(null);
            connections.refresh();
            void refreshConnectionModels(connection);
          }}
        />
      )}
      {pickerTarget !== null && (
        <LlmModelPickerModal
          title={
            pickerTarget === "main"
              ? "Выберите основную модель"
              : pickerTarget === "route"
                ? "Добавьте модель в fallback"
                : "Добавьте модель в сравнение"
          }
          options={modelOptions}
          connections={allConnections}
          selected={
            pickerTarget === "main" ? (mainCandidate ?? undefined) : undefined
          }
          onClose={() => setPickerTarget(null)}
          onSelect={selectModel}
          onManual={addManualModel}
        />
      )}
    </section>
  );
}

function SetupProgress({
  connected,
  selected,
  verified,
  active,
}: {
  connected: boolean;
  selected: boolean;
  verified: boolean;
  active: boolean;
}): JSX.Element {
  const steps = [
    ["Ключ", connected],
    ["Модель", selected],
    ["Проверка", verified],
    ["Готово", active],
  ] as const;
  return (
    <div className="llm-progress" aria-label="Прогресс настройки">
      {steps.map(([label, done], index) => (
        <span className={done ? "is-done" : ""} key={label}>
          <b>{done ? "✓" : index + 1}</b>
          {label}
        </span>
      ))}
    </div>
  );
}

function SetupStep({
  number,
  title,
  done,
  children,
}: {
  number: string;
  title: string;
  done: boolean;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <section className={`llm-step${done ? " is-done" : ""}`}>
      <div className="llm-step__number">{done ? "✓" : number}</div>
      <div className="llm-step__body">
        <h3>{title}</h3>
        {children}
      </div>
    </section>
  );
}

function SelectedModel({
  route,
  model,
  connection,
  onChange,
}: {
  route: LlmRoute;
  model?: LlmModel;
  connection?: LlmConnection;
  onChange: () => void;
}): JSX.Element {
  return (
    <div className="llm-selected-model">
      <div>
        <strong>{model?.name ?? route.modelId}</strong>
        <code>{route.modelId}</code>
        <span>{connection?.name ?? "Провайдер"}</span>
      </div>
      <span className="llm-selected-model__badges">
        {route.modelId === "openrouter/free" && <em>AUTO</em>}
        {model?.free === true && <em>FREE</em>}
      </span>
      <button type="button" className="btn" onClick={onChange}>
        Сменить
      </button>
    </div>
  );
}

function RouteChain({
  routes,
  connections,
  onChange,
  compact = false,
}: {
  routes: LlmRoute[];
  connections: LlmConnection[];
  onChange: (routes: LlmRoute[]) => void;
  compact?: boolean;
}): JSX.Element {
  if (routes.length === 0) {
    return <div className="llm-route-empty">Модели ещё не добавлены.</div>;
  }
  return (
    <ol className={`llm-routes${compact ? " llm-routes--compact" : ""}`}>
      {routes.map((route, index) => (
        <li key={routeKey(route)}>
          <span className="llm-route__order">
            {compact
              ? index + 1
              : index === 0
                ? "Основная"
                : `Fallback ${index}`}
          </span>
          <span className="llm-route__model">
            <strong>{route.modelId}</strong>
            <small>
              {connections.find((item) => item.id === route.connectionId)
                ?.name ?? "Подключение"}
            </small>
          </span>
          <span className="llm-route__actions">
            {!compact && (
              <>
                <button
                  type="button"
                  className="link-button"
                  disabled={index === 0}
                  aria-label="Поднять модель"
                  onClick={() => {
                    const next = [...routes];
                    const previous = next[index - 1];
                    const current = next[index];
                    if (previous === undefined || current === undefined) return;
                    next[index - 1] = current;
                    next[index] = previous;
                    onChange(next);
                  }}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="link-button"
                  disabled={index === routes.length - 1}
                  aria-label="Опустить модель"
                  onClick={() => {
                    const next = [...routes];
                    const following = next[index + 1];
                    const current = next[index];
                    if (following === undefined || current === undefined)
                      return;
                    next[index + 1] = current;
                    next[index] = following;
                    onChange(next);
                  }}
                >
                  ↓
                </button>
              </>
            )}
            <button
              type="button"
              className="link-button"
              onClick={() =>
                onChange(routes.filter((_, item) => item !== index))
              }
            >
              Убрать
            </button>
          </span>
        </li>
      ))}
    </ol>
  );
}

function ConnectionModal({
  providers,
  connections,
  editing,
  onClose,
  onSaved,
}: {
  providers: LlmProvider[];
  connections: LlmConnection[];
  editing?: LlmConnection;
  onClose: () => void;
  onSaved: (connection: LlmConnection) => void;
}): JSX.Element {
  const [providerId, setProviderId] = useState(editing?.providerId ?? "");
  const [secret, setSecret] = useState("");
  const [baseUrl, setBaseUrl] = useState(editing?.baseUrl ?? "");
  const [name, setName] = useState(editing?.name ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const provider = providers.find((item) => item.id === providerId);

  const generatedName = (): string => {
    if (name.trim()) return name.trim();
    const base = provider?.title ?? providerId;
    const used = new Set(connections.map((connection) => connection.name));
    if (!used.has(base)) return base;
    let suffix = 2;
    while (used.has(`${base} ${suffix}`)) suffix += 1;
    return `${base} ${suffix}`;
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!providerId || (!editing && !secret.trim()) || saving) return;
    setSaving(true);
    setError(null);
    try {
      const result = await saveLlmConnection(
        editing
          ? {
              id: editing.id,
              name: generatedName(),
              ...(secret.trim() ? { secret: secret.trim() } : {}),
              ...(provider?.customBaseUrl ? { baseUrl: baseUrl.trim() } : {}),
            }
          : {
              scope: "project",
              providerId,
              name: generatedName(),
              secret: secret.trim(),
              ...(provider?.customBaseUrl ? { baseUrl: baseUrl.trim() } : {}),
            },
      );
      pushSuccessToast(
        editing
          ? "Подключение обновлено"
          : "API-ключ сохранён и больше не показывается",
      );
      onSaved(result.connection);
    } catch (caught) {
      const message =
        caught instanceof Error ? caught.message : "Не удалось сохранить";
      setError(message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-scrim"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <form
        className="modal llm-connection-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="llm-connection-title"
        data-augmented-ui="tl-clip br-clip border"
        onSubmit={(event) => void submit(event)}
      >
        <div className="modal__title" id="llm-connection-title">
          {editing ? "Изменить подключение" : "Подключить провайдера"}
        </div>
        <p className="modal__body">
          Ключ отправляется прямо на локальный сервер, шифруется и не хранится в
          браузере.
        </p>
        <label>
          Провайдер
          <select
            required
            disabled={editing !== undefined}
            value={providerId}
            onChange={(event) => {
              setProviderId(event.target.value);
              const next = providers.find(
                (item) => item.id === event.target.value,
              );
              setBaseUrl(next?.baseUrl ?? "");
            }}
          >
            <option value="">Выберите провайдера</option>
            {providers.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
          </select>
        </label>
        {provider?.customBaseUrl === true && (
          <label>
            HTTPS endpoint
            <input
              required
              value={baseUrl}
              placeholder="https://llm.example.com/v1"
              onChange={(event) => setBaseUrl(event.target.value)}
            />
          </label>
        )}
        <label>
          API-ключ
          <input
            required={editing === undefined}
            type="password"
            autoComplete="new-password"
            value={secret}
            placeholder={
              editing
                ? "Оставьте пустым, чтобы сохранить текущий"
                : "Вставьте ключ провайдера"
            }
            onChange={(event) => setSecret(event.target.value)}
          />
        </label>
        <details className="llm-connection-modal__extra">
          <summary>Необязательно: своё название подключения</summary>
          <label>
            Название подключения
            <input
              value={name}
              placeholder={provider?.title ?? "Создаётся автоматически"}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
        </details>
        {error !== null && <div className="llm-inline-error">{error}</div>}
        <div className="modal__actions">
          <button type="button" className="modal__btn-ghost" onClick={onClose}>
            Отмена
          </button>
          <button
            type="submit"
            disabled={!providerId || (!editing && !secret.trim()) || saving}
          >
            {saving ? "Сохраняю…" : editing ? "Сохранить" : "Сохранить ключ"}
          </button>
        </div>
      </form>
    </div>
  );
}
