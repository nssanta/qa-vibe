import { useMemo, useState } from "react";
import { createRun, deleteCustomScenario, getCatalog, putCatalogOverride } from "../api";
import { ApiErrorBanner } from "../components/Banner";
import { Chip, KindBadge } from "../components/Chip";
import { confirmDialog } from "../components/ConfirmModal";
import { LiveDot } from "../components/LiveDot";
import { SelectionBar } from "../components/SelectionBar";
import { SkeletonRows } from "../components/Skeleton";
import { Switch } from "../components/Switch";
import { IconChevron } from "../components/icons";
import { pushErrorToast, pushSuccessToast } from "../components/Toast";
import { takeCatalogSearchIntent, useFetch, useSelectedEnv, type Route } from "../hooks";
import { describeDraftStep, stepGlyph } from "../steps";
import type { CatalogOverride, ScenarioMeta } from "../types";

/** Локальные оптимистичные правки override поверх последних данных с сервера. */
type OverridesPatch = Record<string, Partial<CatalogOverride>>;

function effectiveOverride(scenario: ScenarioMeta, patch: OverridesPatch): CatalogOverride {
  const base: CatalogOverride = {
    enabled: scenario.override?.enabled ?? true,
    quarantined: scenario.override?.quarantined ?? false,
    note: scenario.override?.note ?? "",
  };
  return { ...base, ...patch[scenario.id] };
}

/** Всплывающая заметка: маленькая карточка редактирования текста поверх кнопки. */
function NotePopover({
  scenarioId,
  initialNote,
  onSave,
}: {
  scenarioId: string;
  initialNote: string;
  onSave: (note: string) => void;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(initialNote);

  return (
    <div className="note-popover-wrap">
      <button
        className="link-button"
        onClick={(e) => {
          e.stopPropagation();
          setText(initialNote);
          setOpen(!open);
        }}
      >
        {initialNote.trim() !== "" ? `заметка: ${initialNote.slice(0, 24)}${initialNote.length > 24 ? "…" : ""}` : "+ заметка"}
      </button>
      {open && (
        <div className="note-popover" onClick={(e) => e.stopPropagation()}>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={`почему сценарий ${scenarioId} выключен/в карантине…`}
            rows={3}
          />
          <div className="note-popover__actions">
            <button
              className="link-button"
              onClick={() => {
                setOpen(false);
                setText(initialNote);
              }}
            >
              отмена
            </button>
            <button
              onClick={() => {
                onSave(text);
                setOpen(false);
              }}
            >
              сохранить
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Одна карточка сценария внутри группы suite. */
function ScenarioRow({
  scenario,
  patch,
  selected,
  running,
  archiving,
  onToggle,
  onNoteSave,
  onToggleSelected,
  onRunSingle,
  onEdit,
  onArchive,
}: {
  scenario: ScenarioMeta;
  patch: OverridesPatch;
  selected: boolean;
  running: boolean;
  archiving: boolean;
  onToggle: (field: "enabled" | "quarantined", next: boolean) => void;
  onNoteSave: (note: string) => void;
  onToggleSelected: () => void;
  onRunSingle: () => void;
  onEdit: () => void;
  onArchive: () => void;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const eff = effectiveOverride(scenario, patch);
  const isCustom = scenario.kind === "custom";
  const steps = scenario.steps ?? [];
  const hasPlatforms = scenario.platforms.length > 0;
  const hasRequires = scenario.requires.length > 0;

  return (
    <div className={"scenario-card" + (isCustom ? " scenario-card--custom" : "")}>
      <div
        className="scenario-card__header"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setOpen(!open);
          }
        }}
      >
        <div className="scenario-card__title-row">
          <input
            type="checkbox"
            className="scenario-card__checkbox"
            checked={selected}
            onClick={(e) => e.stopPropagation()}
            onChange={onToggleSelected}
            title="Выбрать для массового запуска"
          />
          <span className="scenario-card__chev">
            <IconChevron open={open} />
          </span>
          <span className="scenario-card__title-text">
            <strong>{scenario.title}</strong>
            <span className="hint scenario-card__id">{scenario.id}</span>
          </span>
        </div>
        <div className="scenario-card__tags">
          <KindBadge kind={scenario.kind} />
          {eff.quarantined === true && <span className="tag tag--warn">карантин</span>}
          {eff.enabled === false && <span className="tag tag--err">выключен</span>}
          <button
            type="button"
            className="btn-sm scenario-card__run"
            disabled={running}
            title="Запустить только этот сценарий (env — из глобального селектора в сайдбаре)"
            onClick={(e) => {
              e.stopPropagation();
              onRunSingle();
            }}
          >
            {running ? "Запускаю…" : "▶ Запустить"}
          </button>
        </div>
      </div>

      {open && (
        <div className="scenario-card__body">
          {scenario.description !== undefined && scenario.description !== "" && (
            <p className="scenario-card__desc">{scenario.description}</p>
          )}

          {/* Досье: для custom — его шаги человекочитаемо (как в мастере),
              для встроенных — проверки из меты сценария. */}
          {isCustom && steps.length > 0 ? (
            <>
              <div className="test-detail__label">Шаги теста</div>
              <ol className="step-recap">
                {steps.map((st, i) => (
                  <li key={i} className="step-recap__item">
                    <span className="step-recap__glyph" aria-hidden="true">
                      {stepGlyph(st.type)}
                    </span>
                    <span className="step-recap__text">{describeDraftStep(st)}</span>
                  </li>
                ))}
              </ol>
            </>
          ) : (
            scenario.checks.length > 0 && (
              <>
                <div className="test-detail__label">Что проверяет</div>
                <ul className="checks-list">
                  {scenario.checks.map((c, i) => (
                    <li key={c.id ?? i}>{c.text}</li>
                  ))}
                </ul>
              </>
            )
          )}

          {(hasPlatforms || hasRequires) && (
            <div className="chip-row">
              {scenario.platforms.map((p) => (
                <Chip key={`p-${p}`}>{p}</Chip>
              ))}
              {scenario.requires.map((r) => (
                <Chip key={`r-${r}`} tone="muted">
                  {r}
                </Chip>
              ))}
            </div>
          )}

          {(scenario.relatedServices ?? []).length > 0 && (
            <p className="hint">Связанные сервисы: {(scenario.relatedServices ?? []).join(", ")}</p>
          )}

          {/* Редактирование: custom правится в мастере (заметные кнопки), встроенные —
              код-сценарии (честно объясняем, что кнопки правки нет). */}
          <div className="scenario-card__manage" onClick={(e) => e.stopPropagation()}>
            {isCustom ? (
              <div className="scenario-card__edit">
                <button
                  type="button"
                  className="scenario-card__edit-btn"
                  title="Изменить этот тест в мастере (с предзаполнением)"
                  onClick={onEdit}
                >
                  ✎ Изменить тест
                </button>
                <button
                  type="button"
                  className="btn-sm btn-sm--danger"
                  disabled={archiving}
                  title="Убрать тест из каталога (в архив, без удаления истории)"
                  onClick={onArchive}
                >
                  {archiving ? "Архивирую…" : "В архив"}
                </button>
              </div>
            ) : (
              <p className="scenario-card__code-note">
                🔒 Код-сценарий — шаги правятся в коде или пересоздаются как свой тест (➕ Новый тест, с ИИ).
                Управление ниже доступно для всех.
              </p>
            )}

            <div className="override-form">
              <Switch checked={eff.enabled ?? true} onChange={(v) => onToggle("enabled", v)} label="Включён" />
              <Switch
                checked={eff.quarantined ?? false}
                onChange={(v) => onToggle("quarantined", v)}
                label="Карантин"
              />
              <NotePopover scenarioId={scenario.id} initialNote={eff.note ?? ""} onSave={onNoteSave} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Страница каталога: аккордеоны по suite, чипы, счётчики, инлайн-override, запуск. */
export function CatalogSection({ navigate }: { navigate: (route: Route) => void }): JSX.Element {
  const { data, error, loading, refresh, updatedAt } = useFetch((signal) => getCatalog(signal), {
    intervalMs: 30000,
  });
  // Начальный поиск может прийти из деталки прогона («Открыть в Каталоге →»).
  const [search, setSearch] = useState(() => takeCatalogSearchIntent());
  const [customOnly, setCustomOnly] = useState(false);
  const [openSuites, setOpenSuites] = useState<Set<string>>(new Set());
  const [patch, setPatch] = useState<OverridesPatch>({});
  const [archivingIds, setArchivingIds] = useState<Set<string>>(new Set());

  // ── Запуск: точечный (▶ на карточке) и массовый (плавающая панель) ─────────
  const [globalEnv] = useSelectedEnv();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [singleRunning, setSingleRunning] = useState<Set<string>>(new Set());
  const [bulkEnv, setBulkEnv] = useState(globalEnv);
  const [bulkPlatforms, setBulkPlatforms] = useState<Set<string>>(new Set());
  const [bulkSubmitting, setBulkSubmitting] = useState(false);

  const scenarios = data?.scenarios ?? [];

  const customCount = useMemo(() => scenarios.filter((s) => s.kind === "custom").length, [scenarios]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = scenarios;
    if (customOnly) list = list.filter((s) => s.kind === "custom");
    if (q === "") return list;
    return list.filter((s) => {
      return (
        s.id.toLowerCase().includes(q) ||
        s.title.toLowerCase().includes(q) ||
        (s.description ?? "").toLowerCase().includes(q) ||
        (s.tags ?? []).some((t) => t.toLowerCase().includes(q)) ||
        s.checks.some((c) => c.text.toLowerCase().includes(q))
      );
    });
  }, [scenarios, search, customOnly]);

  const bySuite = useMemo(() => {
    const map = new Map<string, ScenarioMeta[]>();
    for (const s of filtered) {
      for (const suite of s.suites) {
        const list = map.get(suite) ?? [];
        list.push(s);
        map.set(suite, list);
      }
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [filtered]);

  const quarantinedCount = scenarios.filter((s) => effectiveOverride(s, patch).quarantined === true).length;

  const applyOverride = async (scenario: ScenarioMeta, next: Partial<CatalogOverride>): Promise<boolean> => {
    const prevPatchValue = patch[scenario.id];
    setPatch((p) => ({ ...p, [scenario.id]: { ...effectiveOverride(scenario, p), ...next } }));
    try {
      const eff = { ...effectiveOverride(scenario, patch), ...next };
      await putCatalogOverride(scenario.id, {
        enabled: eff.enabled,
        quarantined: eff.quarantined,
        note: eff.note,
        updatedBy: "panel",
      });
      return true;
    } catch (err) {
      // откат оптимистичного изменения
      setPatch((p) => ({ ...p, [scenario.id]: prevPatchValue ?? {} }));
      pushErrorToast(`Не сохранено (${scenario.id}): ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  };

  const toggleSuite = (suite: string): void => {
    setOpenSuites((prev) => {
      const next = new Set(prev);
      if (next.has(suite)) next.delete(suite);
      else next.add(suite);
      return next;
    });
  };

  const toggleSelected = (id: string): void => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleBulkPlatform = (p: string): void => {
    setBulkPlatforms((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });
  };

  /** Запустить один сценарий (кнопка ▶ на карточке) — env берётся из глобального селектора. */
  const runSingle = async (scenario: ScenarioMeta): Promise<void> => {
    setSingleRunning((prev) => new Set(prev).add(scenario.id));
    try {
      const res = await createRun({ env: globalEnv, scenarios: [scenario.id], actor: "panel" });
      pushSuccessToast(`Прогон #${res.seq} (${scenario.title}) поставлен в очередь — открыть →`, () =>
        navigate({ name: "run-detail", seq: res.seq }),
      );
    } catch (err) {
      pushErrorToast(`Не удалось запустить ${scenario.id}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSingleRunning((prev) => {
        const next = new Set(prev);
        next.delete(scenario.id);
        return next;
      });
    }
  };

  /** Архивировать кастомный сценарий (мягкое удаление, с подтверждением). */
  const archiveCustom = async (scenario: ScenarioMeta): Promise<void> => {
    const ok = await confirmDialog({
      title: `Убрать тест «${scenario.title}» из каталога?`,
      message:
        "Он уйдёт в архив: история прогонов сохранится, но запускать его будет нельзя. Позже можно создать заново.",
      confirmLabel: "В архив",
      cancelLabel: "Отмена",
      danger: true,
    });
    if (!ok) return;
    setArchivingIds((prev) => new Set(prev).add(scenario.id));
    try {
      await deleteCustomScenario(scenario.id);
      pushSuccessToast(`Тест «${scenario.title}» отправлен в архив`);
      refresh();
    } catch (err) {
      pushErrorToast(`Не удалось архивировать: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setArchivingIds((prev) => {
        const next = new Set(prev);
        next.delete(scenario.id);
        return next;
      });
    }
  };

  /** Запустить набор выбранных чекбоксами сценариев (плавающая панель). */
  const runBulk = async (): Promise<void> => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBulkSubmitting(true);
    try {
      const res = await createRun({
        env: bulkEnv,
        scenarios: ids,
        platforms: bulkPlatforms.size > 0 ? Array.from(bulkPlatforms).join(",") : undefined,
        actor: "panel",
      });
      pushSuccessToast(`Прогон #${res.seq} (${ids.length} сценариев) поставлен в очередь — открыть →`, () =>
        navigate({ name: "run-detail", seq: res.seq }),
      );
      setSelectedIds(new Set());
    } catch (err) {
      pushErrorToast(`Не удалось запустить набор: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBulkSubmitting(false);
    }
  };

  return (
    <div className="page">
      <section className="panel-block" data-augmented-ui="tl-clip br-clip border">
        <div className="panel-block__header">
          <h2>Каталог сценариев</h2>
          <div className="panel-block__header-actions">
            <span className="hint">
              {data !== null ? `${filtered.length} из ${scenarios.length}` : ""}
              {quarantinedCount > 0 ? ` · ${quarantinedCount} в карантине` : ""}
            </span>
            <LiveDot updatedAt={updatedAt} intervalMs={30000} stalled={error !== null} />
            <button
              type="button"
              className="new-test-btn"
              onClick={() => navigate({ name: "create" })}
              title="Создать новый тест по описанию словами (с помощью ИИ) или вручную"
            >
              ➕ Новый тест
            </button>
          </div>
        </div>

        <div className="filters">
          <label>
            Поиск
            <input
              type="text"
              placeholder="id, заголовок, описание, тег, проверка…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <button
            type="button"
            className={"catalog-filter-chip" + (customOnly ? " catalog-filter-chip--active" : "")}
            onClick={() => setCustomOnly((v) => !v)}
            title="Показать только свои тесты (созданные в мастере)"
          >
            {customOnly ? "✓ " : ""}Только свои{customCount > 0 ? ` (${customCount})` : ""}
          </button>
          <button className="link-button" onClick={refresh}>
            обновить
          </button>
        </div>

        {error !== null && <ApiErrorBanner error={error} />}
        {loading && data === null && <SkeletonRows rows={8} cols={1} />}
        {data !== null && bySuite.length === 0 && (
          <div className="empty-state">
            <div className="empty-state__title">
              {scenarios.length === 0
                ? "▸ Каталог пуст"
                : customOnly && customCount === 0
                  ? "▸ Своих тестов пока нет"
                  : "▸ Ничего не найдено"}
            </div>
            <div className="empty-state__hint">
              {scenarios.length === 0 ? (
                "Control-plane не отдал ни одного сценария — проверь, что каталог собран (npm run catalog) и сервис его читает."
              ) : customOnly && customCount === 0 ? (
                <>
                  Ты ещё не создал ни одного своего теста.{" "}
                  <button className="link-button" onClick={() => navigate({ name: "create" })}>
                    ➕ Создать первый
                  </button>
                </>
              ) : (
                `По запросу «${search.trim()}» совпадений нет. Очисти поиск, чтобы увидеть все наборы.`
              )}
            </div>
          </div>
        )}

        <div className="suite-accordions">
          {bySuite.map(([suite, list]) => {
            const isOpen = openSuites.has(suite) || search.trim() !== "";
            const quarantinedInSuite = list.filter((s) => effectiveOverride(s, patch).quarantined === true).length;
            return (
              <div className="suite-accordion" key={suite}>
                <button className="suite-accordion__header" onClick={() => toggleSuite(suite)}>
                  <IconChevron open={isOpen} />
                  <strong>{suite}</strong>
                  <span className="hint">
                    {list.length} сценариев{quarantinedInSuite > 0 ? `, ${quarantinedInSuite} в карантине` : ""}
                  </span>
                </button>
                {isOpen && (
                  <div className="scenario-list">
                    {list.map((s) => (
                      <ScenarioRow
                        key={s.id}
                        scenario={s}
                        patch={patch}
                        selected={selectedIds.has(s.id)}
                        running={singleRunning.has(s.id)}
                        archiving={archivingIds.has(s.id)}
                        onToggle={(field, value) => void applyOverride(s, { [field]: value })}
                        onNoteSave={(note) => {
                          void applyOverride(s, { note }).then((ok) => {
                            if (ok) pushSuccessToast(`Заметка для ${s.id} сохранена`);
                          });
                        }}
                        onToggleSelected={() => toggleSelected(s.id)}
                        onRunSingle={() => void runSingle(s)}
                        onEdit={() => navigate({ name: "create", editId: s.id })}
                        onArchive={() => void archiveCustom(s)}
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {selectedIds.size > 0 && (
        <SelectionBar
          count={selectedIds.size}
          env={bulkEnv}
          onEnvChange={setBulkEnv}
          platforms={bulkPlatforms}
          onTogglePlatform={toggleBulkPlatform}
          submitting={bulkSubmitting}
          onRun={() => void runBulk()}
          onClear={() => setSelectedIds(new Set())}
        />
      )}
    </div>
  );
}
