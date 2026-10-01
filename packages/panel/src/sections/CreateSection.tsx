import { useEffect, useMemo, useState } from "react";
import {
  ApiError,
  aiDraft,
  aiEditDraft,
  createCustomScenario,
  createRun,
  getCustomScenario,
  getStepTemplates,
  parseAccountKeyForRun,
  startAiAgent,
  updateCustomScenario,
} from "../api";
import { moveScenario } from "../api/catalogGroups";
import { getActiveProject } from "../api/projects";
import { AccountPicker } from "../components/AccountPicker";
import { AiAgentWorkspace } from "../components/AiAgentWorkspace";
import { ApiErrorBanner } from "../components/Banner";
import { InfoTip } from "../components/InfoTip";
import { confirmDialog } from "../components/ConfirmModal";
import { SkeletonRows } from "../components/Skeleton";
import { Switch } from "../components/Switch";
import { TestAssetsPicker } from "../components/TestAssetsPicker";
import { pushErrorToast, pushSuccessToast } from "../components/Toast";
import {
  takeCatalogCreateFolderIntent,
  useFetch,
  useSelectedAccount,
  useSelectedSession,
  type Route,
} from "../hooks";
import "../styles/browser-state.css";
import "../styles/create-extra.css";
import {
  describeDraftStep,
  emptyStepFor,
  isArrayParam,
  isBooleanParam,
  isJsonParam,
  isNumberParam,
  isValidJsonField,
  normalizeSteps,
  readArrayFieldAsText,
  readBooleanField,
  readStringField,
  stepGlyph,
  stepTypeLabel,
  validateDraftStep,
} from "../steps";
import type { DraftStep, StepParamDoc, StepTemplateDoc } from "../types";

/** Плейсхолдер поля описания — начинается с «Например: …», задаёт тон «как писать». */
const DESCRIPTION_PLACEHOLDER =
  "Например: открой главную страницу, нажми «Войти» и проверь, что появилась форма авторизации";

/** Готовый пример для галереи: заголовок-ярлык + осмысленное описание под шаблоны шагов. */
interface Example {
  title: string;
  text: string;
}

/**
 * Галерея примеров под полем описания. Тексты написаны так, чтобы ИИ реально
 * собрал из них валидные шаги белого списка (open_page / fill / click /
 * expect_text / element_visible).
 */
const EXAMPLES: Example[] = [
  {
    title: "Форма входа открывается",
    text: "Открой главную страницу, нажми кнопку «Войти» и проверь, что появилась форма с полем email.",
  },
  {
    title: "Навигация работает",
    text: "Открой главную страницу, нажми ссылку «О нас» и проверь, что открылся нужный раздел и виден его заголовок.",
  },
  {
    title: "Форма показывает ошибку",
    text: "Открой форму обратной связи, оставь обязательные поля пустыми, нажми «Отправить» и проверь, что появилось сообщение об ошибке.",
  },
  {
    title: "Поиск на сайте",
    text: "Открой страницу поиска, введи слово «тест», запусти поиск и проверь, что появился список результатов.",
  },
];

/** Одна возможность ИИ (для панели «Что умеет ИИ») — глиф + человеческий текст. */
interface Capability {
  glyph: string;
  text: string;
}

/** Что ИИ умеет разложить из описания — человеческим языком, с глифами шагов. */
const CAPABILITIES: Capability[] = [
  { glyph: stepGlyph("open_page"), text: "открыть страницу" },
  { glyph: stepGlyph("expect_text"), text: "проверить элемент или текст" },
  { glyph: stepGlyph("click"), text: "кликнуть или ввести значение" },
  {
    glyph: stepGlyph("expect_url"),
    text: "проверить переход и адрес страницы",
  },
  { glyph: stepGlyph("wait"), text: "подождать паузу" },
];

/**
 * Фазы «мышления» ИИ при сборке шагов — честная имитация процесса: реального
 * пошагового фидбека от бэкенда нет (aiDraft — один запрос/ответ без
 * промежуточных событий), но пользователю нужно видеть, что именно сейчас
 * происходит, а не голое «СОБИРАЮ…». Фаза продвигается по таймеру, пока идёт
 * запрос (см. эффект на drafting в компоненте секции).
 */
const DRAFT_PHASES = [
  "Читаю описание",
  "Раскладываю на шаги из белого списка",
  "Подбираю параметры шагов",
  "Собираю сценарий",
] as const;

/**
 * Живой чек-лист фаз сборки: пройденные фазы — с галочкой, текущая — с
 * анимированной меткой и «бегущим» многоточием, будущие — приглушены.
 */
function DraftProgress({ phase }: { phase: number }): JSX.Element {
  return (
    <ul className="draft-progress" aria-hidden="true">
      {DRAFT_PHASES.map((label, i) => {
        const state = i < phase ? "done" : i === phase ? "active" : "pending";
        return (
          <li
            key={label}
            className={`draft-progress__item draft-progress__item--${state}`}
          >
            <span className="draft-progress__mark">
              {state === "done" ? "✓" : state === "active" ? "●" : "○"}
            </span>
            <span className="draft-progress__label">
              {label}
              {state === "active" && <span className="term-log__dots" />}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** Полоса-стэппер: 1 · Опиши → 2 · Шаги → 3 · Сохрани. */
function Stepper({ stage }: { stage: 1 | 2 | 3 }): JSX.Element {
  const items: { n: 1 | 2 | 3; label: string }[] = [
    { n: 1, label: "Опиши" },
    { n: 2, label: "Шаги" },
    { n: 3, label: "Сохрани" },
  ];
  return (
    <div className="wizard-stepper">
      {items.map((it, i) => (
        <div key={it.n} className="wizard-stepper__item-wrap">
          <div
            className={
              "wizard-stepper__item " +
              (stage === it.n
                ? "wizard-stepper__item--active"
                : stage > it.n
                  ? "wizard-stepper__item--done"
                  : "")
            }
          >
            <span className="wizard-stepper__num">
              {stage > it.n ? "✓" : it.n}
            </span>
            <span className="wizard-stepper__label">{it.label}</span>
          </div>
          {i < items.length - 1 && (
            <span className="wizard-stepper__sep" aria-hidden="true">
              ──
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * Поле одного параметра шага. Тип поля берём из `param.type` белого списка
 * (см. steps.ts): `string[]` — textarea построчно, `number` — числовой input,
 * `boolean` — чекбокс (задача #40), `any/json` — textarea с парсингом и
 * инлайн-подсказкой об ошибке (задача #40), остальное — обычный текст/textarea
 * для длинных полей.
 */
function ParamField({
  step,
  param,
  assetIds,
  onChange,
}: {
  step: DraftStep;
  param: StepParamDoc;
  assetIds?: readonly string[];
  onChange: (name: string, value: unknown) => void;
}): JSX.Element {
  const isArray = isArrayParam(param);
  const isNumber = isNumberParam(param);
  const isBoolean = isBooleanParam(param);
  const isJson = isJsonParam(param);
  const isLong =
    param.name === "message" ||
    param.name === "value" ||
    param.name === "expression";

  // Булев параметр — свой макет (Switch уже рисует и подпись, и переключатель).
  if (isBoolean) {
    return (
      <label className="wizard-param wizard-param--bool">
        <span className="wizard-param__label">
          {param.name}
          {param.required && (
            <span className="wizard-param__req" title="обязательное поле">
              {" "}
              *
            </span>
          )}
          <InfoTip text={param.description} />
        </span>
        <Switch
          checked={readBooleanField(step, param.name)}
          onChange={(next) => onChange(param.name, next)}
          label={readBooleanField(step, param.name) ? "включено" : "выключено"}
        />
      </label>
    );
  }

  const jsonText = isJson ? readStringField(step, param.name) : "";
  const jsonInvalid = isJson && !isValidJsonField(jsonText);

  return (
    <label
      className={`wizard-param ${isJson || isLong ? "wizard-param--wide" : ""}`}
    >
      <span className="wizard-param__label">
        {param.name}
        {param.required && (
          <span className="wizard-param__req" title="обязательное поле">
            {" "}
            *
          </span>
        )}
        <InfoTip text={param.description} />
      </span>
      {step.type === "upload_asset" && param.name === "assetId" ? (
        <select
          value={readStringField(step, param.name)}
          onChange={(e) => onChange(param.name, e.target.value)}
        >
          <option value="">Сначала выбери файл выше</option>
          {(assetIds ?? []).map((assetId) => (
            <option key={assetId} value={assetId}>
              {assetId}
            </option>
          ))}
        </select>
      ) : isArray ? (
        <textarea
          rows={2}
          placeholder="по одному значению на строку"
          value={readArrayFieldAsText(step, param.name)}
          onChange={(e) => onChange(param.name, e.target.value.split("\n"))}
        />
      ) : isJson ? (
        <>
          <textarea
            rows={3}
            className={`wizard-param__code ${jsonInvalid ? "wizard-param__code--invalid" : ""}`}
            placeholder='JSON, например: true / "текст" / {"a":1} — пусто, если не нужно'
            value={jsonText}
            onChange={(e) => onChange(param.name, e.target.value)}
          />
          {jsonInvalid && (
            <span className="wizard-param__err">Невалидный JSON.</span>
          )}
        </>
      ) : isLong ? (
        <textarea
          rows={param.name === "expression" ? 3 : 2}
          className={
            param.name === "expression" ? "wizard-param__code" : undefined
          }
          value={readStringField(step, param.name)}
          onChange={(e) => onChange(param.name, e.target.value)}
        />
      ) : (
        <input
          type="text"
          inputMode={isNumber ? "numeric" : "text"}
          placeholder={isNumber ? "число" : param.description}
          value={readStringField(step, param.name)}
          onChange={(e) => onChange(param.name, e.target.value)}
        />
      )}
    </label>
  );
}

/**
 * Элемент вертикального таймлайна шагов: номер + соединительная линия (рельс),
 * глиф типа, человекочитаемое резюме в свёрнутом виде и раскрытие для правки
 * параметров. Управление (вверх/вниз/удалить) проявляется на hover/фокусе.
 */
function TimelineStep({
  step,
  index,
  total,
  template,
  assetIds,
  open,
  onToggle,
  onChangeField,
  onRemove,
  onMove,
}: {
  step: DraftStep;
  index: number;
  total: number;
  template: StepTemplateDoc | undefined;
  assetIds: readonly string[];
  open: boolean;
  onToggle: () => void;
  onChangeField: (name: string, value: unknown) => void;
  onRemove: () => void;
  onMove: (dir: -1 | 1) => void;
}): JSX.Element {
  const errors = validateDraftStep(step, template);
  const invalid = errors.length > 0;
  const xorHint = step.type === "element_visible" || step.type === "click";

  return (
    <li
      className={
        "wizard-tl" +
        (invalid ? " wizard-tl--invalid" : "") +
        (index === total - 1 ? " wizard-tl--last" : "")
      }
      // Появление по одному при первом монтировании (только что собранный ИИ
      // список или добавленный вручную шаг) — задержка растёт по индексу и
      // упирается в потолок, чтобы длинные сценарии не тянулись секундами.
      // На уже смонтированные шаги (правка/переключение) не влияет — CSS
      // анимация не переигрывается при обновлении пропсов, только при mount.
      style={{ animationDelay: `${Math.min(index, 10) * 70}ms` }}
    >
      <div className="wizard-tl__rail" aria-hidden="true">
        <span className="wizard-tl__num">
          {String(index + 1).padStart(2, "0")}
        </span>
      </div>

      <div className="wizard-tl__card">
        {/* Хедер шага: раньше ▲▼✕ (wizard-tl__ctrls) лежали абсолютным слоем
            поверх summary и налезали на бейдж «исправить»/шеврон (баг из
            скрина) — теперь summary и ctrls в одном флекс-ряду с зазором,
            см. фикс в styles/browser-state.css. */}
        <div className="wizard-tl__header">
          <button
            type="button"
            className="wizard-tl__summary"
            aria-expanded={open}
            onClick={onToggle}
          >
            <span className="wizard-tl__glyph" aria-hidden="true">
              {stepGlyph(step.type)}
            </span>
            <span className="wizard-tl__text">{describeDraftStep(step)}</span>
            {invalid && (
              <span
                className="wizard-tl__flag"
                title="в шаге есть незаполненные поля"
              >
                исправить
              </span>
            )}
            <span className="wizard-tl__chev" aria-hidden="true">
              {open ? "▾" : "▸"}
            </span>
          </button>

          <div className="wizard-tl__ctrls">
            <button
              type="button"
              className="btn-sm"
              disabled={index === 0}
              title="Выше"
              onClick={() => onMove(-1)}
            >
              ▲
            </button>
            <button
              type="button"
              className="btn-sm"
              disabled={index === total - 1}
              title="Ниже"
              onClick={() => onMove(1)}
            >
              ▼
            </button>
            <button
              type="button"
              className="btn-sm btn-sm--danger"
              title="Удалить шаг"
              onClick={onRemove}
            >
              ✕
            </button>
          </div>
        </div>

        {!open && invalid && <p className="wizard-tl__err-hint">{errors[0]}</p>}

        {open && (
          <div className="wizard-tl__editor">
            {template !== undefined && (
              <p className="hint wizard-tl__desc">{template.description}</p>
            )}

            {template !== undefined && template.params.length > 0 && (
              <div className="wizard-step-card__params">
                {xorHint && (
                  <p className="hint wizard-step-card__xor">
                    Заполни ровно одно: либо selector (CSS), либо text (видимый
                    текст).
                  </p>
                )}
                {template.params.map((p) => (
                  <ParamField
                    key={p.name}
                    step={step}
                    param={p}
                    assetIds={assetIds}
                    onChange={onChangeField}
                  />
                ))}
              </div>
            )}
            {template !== undefined && template.params.length === 0 && (
              <p className="hint">Без параметров — шаг выполняется как есть.</p>
            )}

            {invalid && (
              <ul className="wizard-step-card__errors">
                {errors.map((er, i) => (
                  <li key={i}>{er}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

/**
 * Мастер «➕ Новый тест» — создание кастомного сценария по русскому описанию с
 * помощью ИИ (или вручную). Три шага: описание → редактор шагов → сохранение.
 * В режиме правки (`editId`) предзаполняется существующим custom-сценарием (PUT).
 *
 * @param editId Id кастомного сценария для правки (иначе — создание нового).
 * @param navigate Навигация по маршрутам панели.
 */
export function CreateSection({
  editId,
  navigate,
}: {
  editId?: string;
  navigate: (route: Route) => void;
}): JSX.Element {
  const templatesQuery = useFetch((signal) => getStepTemplates(signal), {});
  const templates = useMemo(
    () => templatesQuery.data?.templates ?? [],
    [templatesQuery.data],
  );
  const templatesByType = useMemo(() => {
    const m = new Map<string, StepTemplateDoc>();
    for (const t of templates) m.set(t.type, t);
    return m;
  }, [templates]);

  const [stage, setStage] = useState<1 | 2 | 3>(1);
  const [description, setDescription] = useState("");
  /** Assets are selected explicitly; the agent never receives arbitrary local files. */
  const [selectedAssetIds, setSelectedAssetIds] = useState<string[]>([]);
  const [steps, setSteps] = useState<DraftStep[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  /** Индексы раскрытых шагов таймлайна (для правки параметров). */
  const [expanded, setExpanded] = useState<Set<number>>(new Set());

  const [drafting, setDrafting] = useState(false);
  const [agenting, setAgenting] = useState(false);
  /** Id живой сессии, которая теперь видна QA вместо скрытого polling-цикла. */
  const [agentSessionId, setAgentSessionId] = useState<string | null>(null);
  /** Safe fixtures are automatic by default; QA may request a gate per test. */
  const [fixtureMode, setFixtureMode] = useState<"auto" | "ask">("auto");
  const [draftError, setDraftError] = useState<string | null>(null);
  // Текущая фаза «мышления» ИИ для DraftProgress (см. эффект ниже).
  const [draftPhase, setDraftPhase] = useState(0);
  // Инструкция для ИИ-правки текущих шагов (шаг 2): «добавь проверку X» и т.п.
  const [editInstruction, setEditInstruction] = useState("");

  // Пока идёт сборка/правка (drafting) — по таймеру продвигаем фазу прогресса,
  // чтобы «СОБИРАЮ…» не висело голой надписью. Останавливается на последней
  // фазе, если ответ задерживается дольше цикла.
  useEffect(() => {
    if (!drafting) return;
    const id = setInterval(() => {
      setDraftPhase((p) => (p < DRAFT_PHASES.length - 1 ? p + 1 : p));
    }, 1700);
    return () => clearInterval(id);
  }, [drafting]);

  const [title, setTitle] = useState("");
  const [scenarioDesc, setScenarioDesc] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveIssues, setSaveIssues] = useState<string[] | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  /** Название папки, в которую реально попал только что созданный тест (см. save()). */
  const [savedInFolder, setSavedInFolder] = useState<string | null>(null);

  // Папка-цель, отложенная кнопкой «+ тест» в шапке конкретной папки «Моих
  // папок» (см. CatalogFolderBoard/hooks.setCatalogCreateFolderIntent) — забираем
  // (и очищаем) РОВНО ОДИН РАЗ при монтировании в режиме создания (не правки),
  // чтобы намерение не протухло/не прилипло к следующему созданию, если
  // пользователь уйдёт со страницы, не сохранив тест.
  const [targetFolderIntent] = useState(() =>
    editId === undefined ? takeCatalogCreateFolderIntent() : null,
  );

  /** Открыто ли меню выбора шаблона при добавлении шага вручную. */
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [dryRunning, setDryRunning] = useState(false);
  const [dryRunLive, setDryRunLive] = useState(false);
  // Аккаунт для dry-run проверки (без входа бот быстро упирается в гостевой
  // лимит сообщений) — глобальный выбор, тот же, что на Дашборде/в Каталоге.
  const [account] = useSelectedAccount();
  const [sessionName] = useSelectedSession();
  const activeProjectQuery = useFetch((signal) => getActiveProject(signal), {
    intervalMs: 30_000,
  });

  // ── Режим правки: подгрузка существующего сценария ──────────────────────────
  const [editLoading, setEditLoading] = useState(editId !== undefined);
  const [editError, setEditError] = useState<unknown>(null);
  useEffect(() => {
    if (editId === undefined) return;
    let cancelled = false;
    setEditLoading(true);
    getCustomScenario(editId)
      .then((res) => {
        if (cancelled) return;
        setTitle(res.scenario.title);
        setScenarioDesc(res.scenario.description ?? "");
        setSteps(res.scenario.steps.map((s) => ({ ...s })));
        setSelectedAssetIds(
          res.scenario.steps.flatMap((step) =>
            step.type === "upload_asset" && typeof step.assetId === "string"
              ? [step.assetId]
              : [],
          ),
        );
        setStage(2);
      })
      .catch((err) => {
        if (!cancelled) setEditError(err);
      })
      .finally(() => {
        if (!cancelled) setEditLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [editId]);

  const isEdit = editId !== undefined;

  // ── Действия ────────────────────────────────────────────────────────────────

  /**
   * Собрать шаги с ИИ по описанию из поля. Кнопка в разметке задизейблена при
   * пустом описании — сюда пустой текст дойти не должен, но подстраховываемся
   * (никакой молчаливой подстановки примера — это сбивало с толку: было
   * непонятно, «само отправилось» или нет).
   */
  const runDraft = async (): Promise<void> => {
    const text = description.trim();
    if (text === "") return;
    setDrafting(true);
    setDraftError(null);
    setDraftPhase(0);
    try {
      const res = await aiDraft(text);
      setSteps(res.steps.map((s) => ({ ...s })));
      setWarnings(res.warnings ?? []);
      setExpanded(new Set());
      setStage(2);
    } catch (err) {
      if (err instanceof ApiError && err.status === 503) {
        setDraftError(
          "LLM не настроена на этом стенде — собери шаги вручную кнопкой ниже.",
        );
      } else if (err instanceof ApiError && err.status === 422) {
        setDraftError(
          `ИИ не смог разложить это на шаги: ${err.message}. Опиши сценарий проще и по порядку — что открыть, что проверить, что ввести в форму.`,
        );
      } else {
        setDraftError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setDrafting(false);
    }
  };

  /** Агент видит реальную страницу Playwright и обязан завершить dry-run. */
  const runBrowserAgent = async (): Promise<void> => {
    const text = description.trim();
    if (text === "") return;
    setAgenting(true);
    setDraftError(null);
    try {
      const selected = parseAccountKeyForRun(account);
      const project = activeProjectQuery.data?.project;
      const target = project?.targets.find(
        (candidate) => candidate.id === project.activeTargetId,
      );
      if (!target) {
        throw new Error(
          "В проекте не выбрана точная цель. Открой «Проекты» и выбери сайт для проверки.",
        );
      }
      const runEnv = target.env;
      const isLive = target.riskClass === "live";
      if (isLive) {
        const confirmed = await confirmDialog({
          title: "Браузерный агент на live-сайте",
          message: `Агент откроет ${target.webUrl}${selectedAssetIds.length > 0 ? ` и сможет приложить ${selectedAssetIds.length} выбранн. файл(а)` : ""}. Обычные шаги этого сценария подтверждаются один раз; удаление, оплата и чувствительные действия всё равно остановят агента.`,
          confirmLabel: "Открыть live-сайт",
          cancelLabel: "Отмена",
          danger: true,
        });
        if (!confirmed) return;
      }
      const started = await startAiAgent({
        description: text,
        env: runEnv,
        targetId: target.id,
        safetyMode: isLive ? "confirmed" : "safe",
        fixtureMode,
        ...(selectedAssetIds.length > 0 ? { assetIds: selectedAssetIds } : {}),
        ...(selected
          ? {
              accountId: selected.accountId,
              accountRole: selected.role as "user" | "admin",
              ...(sessionName !== "" ? { sessionName } : {}),
            }
          : {}),
      });
      setAgentSessionId(started.sessionId);
      pushSuccessToast("Агент запущен: экран и решения доступны ниже");
    } catch (err) {
      setDraftError(err instanceof Error ? err.message : String(err));
    } finally {
      setAgenting(false);
    }
  };

  /**
   * Попросить ИИ ИЗМЕНИТЬ текущие шаги по инструкции (шаг 2). Шлёт текущие шаги
   * + инструкцию, заменяет набор шагов на обновлённый. Работает и при создании,
   * и при правке существующего сценария (в отличие от «собрать с нуля»).
   */
  const runEdit = async (): Promise<void> => {
    const instruction = editInstruction.trim();
    if (instruction === "" || steps.length === 0) return;
    setDrafting(true);
    setDraftError(null);
    try {
      const res = await aiEditDraft(
        normalizeSteps(steps, templatesByType),
        instruction,
      );
      setSteps(res.steps.map((s) => ({ ...s })));
      setWarnings(res.warnings ?? []);
      setExpanded(new Set());
      setEditInstruction("");
      pushSuccessToast("ИИ обновил шаги");
    } catch (err) {
      if (err instanceof ApiError && err.status === 503) {
        setDraftError("LLM не настроена на этом стенде — правь шаги вручную.");
      } else if (err instanceof ApiError && err.status === 422) {
        setDraftError(
          `ИИ не смог применить правку: ${err.message}. Сформулируй короче и конкретнее.`,
        );
      } else {
        setDraftError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setDrafting(false);
    }
  };

  /** Подставить пример в поле описания (клик по карточке галереи). */
  const useExample = (text: string): void => {
    setDescription(text);
    setDraftError(null);
  };

  const goManual = (): void => {
    if (steps.length === 0 && templates.length > 0) {
      setSteps([emptyStepFor(templates[0]!)]);
      setExpanded(new Set([0]));
    }
    setStage(2);
  };

  const changeField = (index: number, name: string, value: unknown): void => {
    setSteps((prev) =>
      prev.map((s, i) => (i === index ? { ...s, [name]: value } : s)),
    );
  };

  /** Пересобрать множество индексов после структурной операции над шагами. */
  const remapExpanded = (fn: (i: number) => number | null): void => {
    setExpanded((prev) => {
      const next = new Set<number>();
      for (const i of prev) {
        const m = fn(i);
        if (m !== null) next.add(m);
      }
      return next;
    });
  };

  const toggleExpand = (index: number): void => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const removeStep = (index: number): void => {
    setSteps((prev) => prev.filter((_, i) => i !== index));
    remapExpanded((i) => (i === index ? null : i > index ? i - 1 : i));
  };

  const moveStep = (index: number, dir: -1 | 1): void => {
    const j = index + dir;
    setSteps((prev) => {
      if (j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[j]] = [next[j]!, next[index]!];
      return next;
    });
    remapExpanded((i) => (i === index ? j : i === j ? index : i));
  };

  /** Добавить шаг выбранного типа и сразу раскрыть его для правки. */
  const addStepOfType = (type: string): void => {
    const t = templatesByType.get(type);
    if (t === undefined) return;
    setSteps((prev) => {
      setExpanded((ex) => new Set(ex).add(prev.length));
      return [...prev, emptyStepFor(t)];
    });
    setAddMenuOpen(false);
  };

  const stepErrors = useMemo(
    () => steps.map((s) => validateDraftStep(s, templatesByType.get(s.type))),
    [steps, templatesByType],
  );
  const stepsValid =
    steps.length > 0 && stepErrors.every((e) => e.length === 0);

  const save = async (): Promise<void> => {
    if (title.trim() === "" || !stepsValid) return;
    setSaving(true);
    setSaveIssues(null);
    try {
      const body = {
        title: title.trim(),
        ...(scenarioDesc.trim() !== ""
          ? { description: scenarioDesc.trim() }
          : {}),
        steps: normalizeSteps(steps, templatesByType),
      };
      const res = isEdit
        ? await updateCustomScenario(editId!, body)
        : await createCustomScenario(body);
      setSavedId(res.scenario.id);

      // Пришли сюда из «+ тест» в шапке конкретной папки — сразу переносим
      // новый тест туда (см. targetFolderIntent выше). Если перенос не
      // удался — тест всё равно сохранён, просто предупреждаем и оставляем
      // его в «Без папки» (не считаем это фатальной ошибкой сохранения).
      let landedInFolder: string | null = null;
      if (!isEdit && targetFolderIntent !== null) {
        try {
          await moveScenario({
            scenarioId: res.scenario.id,
            groupId: targetFolderIntent.groupId,
          });
          landedInFolder = targetFolderIntent.groupName;
        } catch (moveErr) {
          pushErrorToast(
            `Тест создан, но не удалось переместить в папку «${targetFolderIntent.groupName}»: ${
              moveErr instanceof Error ? moveErr.message : String(moveErr)
            }`,
          );
        }
      }
      setSavedInFolder(landedInFolder);

      pushSuccessToast(
        isEdit
          ? `Сценарий обновлён (${res.scenario.id}, v${res.scenario.version})`
          : landedInFolder !== null
            ? `Тест сохранён и перемещён в папку «${landedInFolder}» (${res.scenario.id})`
            : `Тест сохранён в каталог (${res.scenario.id})`,
      );
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.issues !== undefined &&
        err.issues.length > 0
      ) {
        setSaveIssues(err.issues.map((i) => `${i.path}: ${i.message}`));
      } else {
        setSaveIssues([err instanceof Error ? err.message : String(err)]);
      }
      pushErrorToast(
        `Не удалось сохранить: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setSaving(false);
    }
  };

  /** Проверка сохранённого сценария на точно выбранной цели проекта. */
  const dryRun = async (): Promise<void> => {
    if (savedId === null) return;
    setDryRunning(true);
    try {
      const project = activeProjectQuery.data?.project;
      const target = project?.targets.find(
        (candidate) => candidate.id === project.activeTargetId,
      );
      if (!target) {
        throw new Error(
          "В проекте не выбрана цель. Выбери сайт в разделе «Проекты».",
        );
      }
      const isLive = target.riskClass === "live";
      if (isLive) {
        const confirmed = await confirmDialog({
          title: `Запустить тест на «${target.name}»`,
          message: `Сценарий будет выполнен на ${target.webUrl}. Продолжить?`,
          confirmLabel: "Запустить",
          cancelLabel: "Отмена",
          danger: true,
        });
        if (!confirmed) return;
      }
      const parsedAccount = parseAccountKeyForRun(account);
      const res = await createRun({
        env: target.env,
        targetId: target.id,
        safetyMode: isLive ? "confirmed" : "safe",
        scenarios: [savedId],
        actor: "panel",
        live: dryRunLive ? true : undefined,
        ...(parsedAccount !== null
          ? {
              accountId: parsedAccount.accountId,
              role: parsedAccount.role,
              ...(sessionName !== "" ? { sessionName } : {}),
            }
          : {}),
      });
      pushSuccessToast(`Прогон #${res.seq} запущен — открываю деталку…`);
      navigate({ name: "run-detail", seq: res.seq });
    } catch (err) {
      pushErrorToast(
        `Не удалось запустить проверку: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setDryRunning(false);
    }
  };

  // ── Рендер ───────────────────────────────────────────────────────────────────

  if (editLoading) {
    return (
      <div className="page">
        <section
          className="panel-block"
          data-augmented-ui="tl-clip br-clip border"
        >
          <SkeletonRows rows={5} cols={1} />
        </section>
      </div>
    );
  }

  if (editError !== null) {
    return (
      <div className="page">
        <button
          className="link-button"
          onClick={() => navigate({ name: "catalog" })}
        >
          ← к Каталогу
        </button>
        <ApiErrorBanner error={editError} />
      </div>
    );
  }

  // Экран успеха (после сохранения) — предложение проверить прямо сейчас.
  if (savedId !== null) {
    return (
      <div className="page">
        <section
          className="panel-block wizard-done"
          data-augmented-ui="tl-clip br-clip border"
        >
          <div className="wizard-done__glyph">▮▮▮▮▮ ✓</div>
          <h2>{isEdit ? "Сценарий обновлён" : "Тест сохранён в каталог"}</h2>
          <p className="hint">
            Id: <strong>{savedId}</strong> ·{" "}
            {savedInFolder !== null ? (
              <>
                попал в папку <strong>{savedInFolder}</strong>
              </>
            ) : (
              <>
                попал в набор <strong>custom</strong>
              </>
            )}{" "}
            — теперь виден в Каталоге с бейджем «СВОЙ» и запускается как обычный
            сценарий.
          </p>
          <div className="mission-form__live-field">
            <span className="field-label-row">
              Под каким аккаунтом
              <InfoTip text="Без входа бот быстро упирается в лимит гостевых сообщений — выбери сохранённый в «Аккаунтах» аккаунт, чтобы проверка прошла как задумано. Общий выбор для всей панели." />
            </span>
            <AccountPicker ariaLabel="Аккаунт для проверки" />
          </div>
          <div className="mission-form__live-field">
            <span className="field-label-row">
              Режим проверки
              <InfoTip text="Покажет экран браузера в реальном времени во время теста. Работает для Chromium." />
            </span>
            <Switch
              checked={dryRunLive}
              onChange={setDryRunLive}
              label="👁 Смотреть вживую"
            />
          </div>
          <div className="actions">
            <button onClick={() => void dryRun()} disabled={dryRunning}>
              {dryRunning ? "Запускаю…" : "▶ Проверить на выбранном сайте"}
            </button>
            <button
              className="wizard-btn-ghost"
              onClick={() => navigate({ name: "catalog" })}
            >
              В Каталог
            </button>
            <button
              className="wizard-btn-ghost"
              onClick={() => {
                // Создать ещё один тест «с чистого листа».
                setSavedId(null);
                setSavedInFolder(null);
                setStage(1);
                setDescription("");
                setSteps([]);
                setWarnings([]);
                setTitle("");
                setScenarioDesc("");
                if (isEdit) navigate({ name: "create" });
              }}
            >
              ➕ Создать ещё
            </button>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="wizard-top">
        <button
          className="link-button"
          onClick={() => navigate({ name: "catalog" })}
        >
          ← к Каталогу
        </button>
        <Stepper stage={stage} />
      </div>

      <section
        className="panel-block"
        data-augmented-ui="tl-clip br-clip border"
      >
        <div className="panel-block__header">
          <h2>{isEdit ? "Изменить тест" : "Новый тест"}</h2>
          <span className="hint">
            {stage === 1
              ? "опиши словами — ИИ соберёт шаги"
              : stage === 2
                ? "проверь и поправь шаги"
                : "назови и сохрани"}
          </span>
        </div>

        {templatesQuery.error !== null && (
          <ApiErrorBanner error={templatesQuery.error} />
        )}

        {/* ── Шаг 1: описание ─────────────────────────────────────────────── */}
        {stage === 1 && (
          <div className="wizard-stage">
            <div className="wizard-step1">
              {/* Левая колонка: поле, кнопки, галерея примеров. */}
              <div className="wizard-step1__main">
                <label className="wizard-desc">
                  <span className="field-label-row">
                    Опиши тест по-русски
                    <InfoTip text="Обычными словами: что открыть, что проверить, что ввести в форму. ИИ разложит это на шаги из белого списка (открыть страницу, кликнуть, проверить текст, заполнить поле и т.п.)." />
                  </span>
                  <textarea
                    className="wizard-desc__input"
                    rows={5}
                    placeholder={DESCRIPTION_PLACEHOLDER}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                  />
                </label>
                <TestAssetsPicker
                  selectedIds={selectedAssetIds}
                  onChange={setSelectedAssetIds}
                />

                {drafting || agenting ? (
                  <div className="wizard-drafting">
                    <div className="wizard-drafting__label">
                      <span>
                        {agenting
                          ? "Агент изучает страницу и проверяет тест"
                          : "ИИ строит план теста"}
                      </span>
                      <span className="hint">
                        браузерный режим может занять до 5 минут
                      </span>
                    </div>
                    <DraftProgress phase={draftPhase} />
                  </div>
                ) : draftError !== null ? (
                  <div
                    className="wizard-draft-error"
                    data-augmented-ui="tl-clip br-clip border"
                  >
                    <div className="wizard-draft-error__title">
                      ИИ не собрал шаги
                    </div>
                    <p className="wizard-draft-error__text">{draftError}</p>
                    <button
                      type="button"
                      className="wizard-btn-ghost"
                      onClick={() => {
                        useExample(EXAMPLES[0]!.text);
                      }}
                    >
                      Подставить готовый пример
                    </button>
                  </div>
                ) : null}

                <div className="actions">
                  <button
                    onClick={() => void runDraft()}
                    disabled={
                      drafting ||
                      agenting ||
                      agentSessionId !== null ||
                      description.trim() === ""
                    }
                    title={
                      !drafting && !agenting && description.trim() === ""
                        ? "Сначала опиши тест выше — или выбери пример ниже"
                        : undefined
                    }
                  >
                    {drafting ? "Собираю…" : "🤖 Собрать шаги с ИИ"}
                  </button>
                  <button
                    type="button"
                    className="wizard-btn-ghost"
                    onClick={() => void runBrowserAgent()}
                    disabled={drafting || agenting || description.trim() === ""}
                    title="Откроет активную цель в Playwright, соберёт сценарий и примет его только после dry-run"
                  >
                    {agenting
                      ? "Открываю рабочее место…"
                      : agentSessionId !== null
                        ? "Агент уже работает ниже"
                        : "🧭 Браузерный агент + dry-run"}
                  </button>
                  <button
                    type="button"
                    className="wizard-btn-ghost"
                    onClick={goManual}
                  >
                    или собери вручную →
                  </button>
                </div>
                <section
                  className="agent-preflight"
                  data-augmented-ui="tl-clip br-clip border"
                >
                  <div className="agent-preflight__title">
                    Как агент откроет сайт
                  </div>
                  <p className="hint">
                    Выбери QA-аккаунт, если тест требует входа. Платформа не
                    читает открытый профиль твоего браузера: агент использует
                    только сохранённую QA-сессию выбранного аккаунта.
                  </p>
                  <AccountPicker ariaLabel="Аккаунт и сессия для браузерного агента" />
                  <label className="agent-preflight__fixture-mode hint">
                    <input
                      type="checkbox"
                      checked={fixtureMode === "ask"}
                      onChange={(event) =>
                        setFixtureMode(event.target.checked ? "ask" : "auto")
                      }
                    />
                    Спрашивать перед тем, как ИИ создаст тестовый файл
                  </label>
                  <p className="hint">
                    Если сценарию нужен файл, ИИ создаст его в изолированной
                    среде и покажет имя, тип, назначение и результат в ходе
                    работы. Он не получает доступ к диску QA.
                  </p>
                </section>
                {agentSessionId !== null && (
                  <AiAgentWorkspace
                    sessionId={agentSessionId}
                    onUseDraft={(nextSteps, summary) => {
                      setSteps(nextSteps.map((step) => ({ ...step })));
                      setWarnings(summary ? [summary] : []);
                      setExpanded(new Set());
                      setAgentSessionId(null);
                      setStage(2);
                      pushSuccessToast(
                        "Черновик агента перенесён в редактор шагов",
                      );
                    }}
                    onDismiss={() => setAgentSessionId(null)}
                  />
                )}
                <p className="hint">
                  Браузерный агент откроет:{" "}
                  {(() => {
                    const project = activeProjectQuery.data?.project;
                    const target = project?.targets.find(
                      (item) => item.id === project.activeTargetId,
                    );
                    return target
                      ? `${target.name}: ${target.webUrl}`
                      : "сначала выбери цель в «Проекты»";
                  })()}
                  {account !== "" ? " · сохранённая QA-сессия" : " · гость"}
                </p>

                {!drafting && description.trim() === "" && (
                  <p className="hint">
                    опиши тест в поле выше или выбери пример ниже — тогда
                    включится сборка с ИИ
                  </p>
                )}

                {!drafting && (
                  <div className="wizard-examples">
                    <div className="wizard-examples__title">
                      Примеры — клик подставит текст
                    </div>
                    <div className="wizard-examples__grid">
                      {EXAMPLES.map((ex) => (
                        <button
                          type="button"
                          key={ex.title}
                          className="wizard-example"
                          onClick={() => useExample(ex.text)}
                        >
                          <span className="wizard-example__title">
                            {ex.title}
                          </span>
                          <span className="wizard-example__text">
                            {ex.text}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Правая колонка: что умеет ИИ. */}
              <aside
                className="wizard-caps"
                data-augmented-ui="tl-clip br-clip border"
              >
                <div className="wizard-caps__title">Что умеет ИИ</div>
                <ul className="wizard-caps__list">
                  {CAPABILITIES.map((c) => (
                    <li className="wizard-caps__item" key={c.text}>
                      <span className="wizard-caps__glyph" aria-hidden="true">
                        {c.glyph}
                      </span>
                      <span className="wizard-caps__text">{c.text}</span>
                    </li>
                  ))}
                </ul>
                <p className="wizard-caps__foot">
                  собери из этого любой сценарий
                </p>
              </aside>
            </div>
          </div>
        )}

        {/* ── Шаг 2: редактор шагов ───────────────────────────────────────── */}
        {stage === 2 && (
          <div className="wizard-stage">
            {warnings.length > 0 && (
              <div className="wizard-warnings">
                <div className="wizard-warnings__title">⚠️ ИИ отметил</div>
                <ul>
                  {warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            )}

            <TestAssetsPicker
              selectedIds={selectedAssetIds}
              onChange={setSelectedAssetIds}
            />
            <p className="hint">
              Для шага «Приложить тестовый файл» выбери assetId из этого списка
              — так сценарий не зависит от файлов на компьютере QA.
            </p>

            {/* ── ИИ-правка текущих шагов по инструкции ────────────────────── */}
            {steps.length > 0 && (
              <div
                className="wizard-ai-edit"
                data-augmented-ui="tl-clip br-clip border"
              >
                <div className="wizard-ai-edit__title">
                  <span aria-hidden="true">🤖</span> Изменить шаги с ИИ
                  <InfoTip text="Опиши правку словами — ИИ применит её к текущим шагам и вернёт обновлённый список. Например: «добавь проверку заголовка», «убери шаг 3», «поменяй модель на Pro»." />
                </div>
                <div className="wizard-ai-edit__row">
                  <input
                    type="text"
                    className="wizard-ai-edit__input"
                    placeholder="например: добавь проверку «Ничего не найдено», убери шаг 3, поменяй модель на Pro"
                    value={editInstruction}
                    disabled={drafting}
                    onChange={(e) => setEditInstruction(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void runEdit();
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => void runEdit()}
                    disabled={drafting || editInstruction.trim() === ""}
                  >
                    {drafting ? "Меняю…" : "Изменить"}
                  </button>
                </div>
                {stage === 2 && draftError !== null && (
                  <p className="wizard-ai-edit__error">{draftError}</p>
                )}
              </div>
            )}

            {steps.length === 0 && (
              <div className="empty-state">
                <div className="empty-state__title">▸ Шагов пока нет</div>
                <div className="empty-state__hint">
                  Добавь первый шаг из меню ниже — тест должен содержать хотя бы
                  один шаг.
                </div>
              </div>
            )}

            {steps.length > 0 && (
              <ol className="wizard-timeline">
                {steps.map((s, i) => (
                  <TimelineStep
                    key={i}
                    step={s}
                    index={i}
                    total={steps.length}
                    template={templatesByType.get(s.type)}
                    assetIds={selectedAssetIds}
                    open={expanded.has(i)}
                    onToggle={() => toggleExpand(i)}
                    onChangeField={(name, value) => changeField(i, name, value)}
                    onRemove={() => removeStep(i)}
                    onMove={(dir) => moveStep(i, dir)}
                  />
                ))}
              </ol>
            )}

            <div className="wizard-add">
              <button
                type="button"
                className="wizard-add__toggle"
                aria-expanded={addMenuOpen}
                onClick={() => setAddMenuOpen((v) => !v)}
              >
                <span className="wizard-add__plus" aria-hidden="true">
                  ＋
                </span>
                Добавить шаг
                <span className="wizard-add__chev" aria-hidden="true">
                  {addMenuOpen ? "▾" : "▸"}
                </span>
              </button>
              {addMenuOpen && (
                <div className="wizard-add__menu">
                  {templates.map((t) => (
                    <button
                      type="button"
                      key={t.type}
                      className="wizard-add__option"
                      onClick={() => addStepOfType(t.type)}
                    >
                      <span
                        className="wizard-add__option-glyph"
                        aria-hidden="true"
                      >
                        {stepGlyph(t.type)}
                      </span>
                      <span className="wizard-add__option-body">
                        <span className="wizard-add__option-label">
                          {stepTypeLabel(t.type)}
                        </span>
                        <span className="wizard-add__option-desc">
                          {t.description}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="actions">
              {!isEdit && (
                <button
                  type="button"
                  className="wizard-btn-ghost"
                  onClick={() => setStage(1)}
                >
                  ← Назад к описанию
                </button>
              )}
              <button
                onClick={() => setStage(3)}
                disabled={!stepsValid}
                title={stepsValid ? undefined : "Поправь ошибки в шагах"}
              >
                Дальше: название →
              </button>
              {!stepsValid && steps.length > 0 && (
                <span className="hint">
                  исправь подсвеченные шаги, чтобы продолжить
                </span>
              )}
            </div>
          </div>
        )}

        {/* ── Шаг 3: название и сохранение ────────────────────────────────── */}
        {stage === 3 && (
          <div className="wizard-stage">
            <label className="wizard-desc">
              <span className="field-label-row">
                Название теста
                <InfoTip text="Короткое понятное имя — по нему тест ищут в Каталоге." />
              </span>
              <input
                type="text"
                placeholder="например, Гость: бот отвечает на 2+2"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>
            <label className="wizard-desc">
              <span className="field-label-row">
                Описание (необязательно)
                <InfoTip text="Пара слов, что и зачем проверяет тест." />
              </span>
              <textarea
                rows={2}
                placeholder="что проверяет этот тест"
                value={scenarioDesc}
                onChange={(e) => setScenarioDesc(e.target.value)}
              />
            </label>

            <div className="wizard-summary">
              <div className="wizard-summary__title">Шагов: {steps.length}</div>
              <ol className="wizard-summary__list">
                {steps.map((s, i) => (
                  <li key={i}>{describeDraftStep(s)}</li>
                ))}
              </ol>
            </div>

            {saveIssues !== null && (
              <div className="banner banner--error">
                Не сохранено:
                <ul className="wizard-step-card__errors">
                  {saveIssues.map((it, i) => (
                    <li key={i}>{it}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="actions">
              <button
                type="button"
                className="wizard-btn-ghost"
                onClick={() => setStage(2)}
              >
                ← Назад к шагам
              </button>
              <button
                onClick={() => void save()}
                disabled={saving || title.trim() === "" || !stepsValid}
              >
                {saving
                  ? "Сохраняю…"
                  : isEdit
                    ? "💾 Сохранить изменения"
                    : "💾 Сохранить в каталог"}
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
