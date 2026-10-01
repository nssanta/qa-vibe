import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  createSchedule,
  describeCron,
  formatNextRunAt,
  nextRunAfter,
  updateSchedule,
  type Schedule,
  type ScheduleInput,
} from "../api/schedules";
import { SCHEDULE_PRESETS, SUITE_PRESETS } from "../constants";
import { getCatalog } from "../api";
import { getActiveProject } from "../api/projects";
import { useFetch } from "../hooks";
import { scheduleScenarioSelection } from "../scheduleSelection";
import { ApiErrorBanner, Banner } from "./Banner";
import { confirmDialog } from "./ConfirmModal";
import { pushErrorToast, pushSuccessToast } from "./Toast";
import { Select } from "./Select";
import { Switch } from "./Switch";

/**
 * Доп. пресеты cron поверх SCHEDULE_PRESETS (constants.ts) — покрывают
 * «каждый час» и «каждый понедельник», которых нет в общей заготовке.
 * constants.ts трогать нельзя (общий read-only файл для всех разделов),
 * поэтому недостающие пресеты добавляем локально, рядом с формой.
 */
const EXTRA_CRON_PRESETS: { cron: string; label: string }[] = [
  { cron: "0 * * * *", label: "каждый час" },
  { cron: "0 9 * * 1", label: "каждый понедельник в 09:00" },
];

const CRON_PRESETS = [...SCHEDULE_PRESETS, ...EXTRA_CRON_PRESETS];

/**
 * Форма создания/правки расписания автопрогона.
 *
 * MVP: цель прогона — только suite (набор из каталога), без точечного выбора
 * сценариев — так проще и покрывает основной сценарий использования.
 * Мутацию (create/update) и тосты форма делает сама (тот же паттерн, что у
 * HitlRow в HitlSection) — родитель только получает сигнал `onSaved` для
 * обновления списка и закрытия формы.
 */
export function ScheduleForm({
  schedule,
  onSaved,
  onCancel,
}: {
  /** Расписание для правки; не задано — режим создания. */
  schedule?: Schedule;
  onSaved: () => void;
  onCancel: () => void;
}): JSX.Element {
  const isEdit = schedule !== undefined;

  const [name, setName] = useState(schedule?.name ?? "");
  const [cron, setCron] = useState(schedule?.cron ?? CRON_PRESETS[0]!.cron);
  const [suite, setSuite] = useState(schedule?.suite ?? "");
  const [targetId, setTargetId] = useState(
    schedule?.executionContext?.targetId ?? "",
  );
  const active = useFetch((signal) => getActiveProject(signal));
  const catalog = useFetch((signal) => getCatalog(signal));
  const targets = active.data?.project.targets ?? [];
  const target = targets.find((candidate) => candidate.id === targetId);
  const suites = [
    ...new Set(
      catalog.data?.scenarios.flatMap((scenario) => scenario.suites) ?? [],
    ),
  ];
  if (schedule?.suite && !suites.includes(schedule.suite))
    suites.unshift(schedule.suite);
  const scenarios = scheduleScenarioSelection(
    schedule,
    suite,
    catalog.data?.scenarios ?? [],
  );
  const hasSelection =
    (scenarios?.length ?? 0) > 0 ||
    (isEdit && suite === (schedule?.suite ?? ""));
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!active.data || targetId) return;
    if (schedule) {
      const matches = active.data.project.targets.filter(
        (candidate) => candidate.env === schedule.env,
      );
      if (matches.length === 1) setTargetId(matches[0]!.id);
    } else {
      setTargetId(
        active.data.target?.id ?? active.data.project.targets[0]?.id ?? "",
      );
    }
  }, [active.data, targetId, schedule]);
  useEffect(() => {
    if (!suite && !schedule && catalog.data) {
      setSuite(
        catalog.data.scenarios.flatMap((scenario) => scenario.suites)[0] ?? "",
      );
    }
  }, [catalog.data, suite, schedule]);
  const [enabled, setEnabled] = useState(schedule?.enabled ?? true);
  const [webhookUrl, setWebhookUrl] = useState(schedule?.webhookUrl ?? "");
  const [submitting, setSubmitting] = useState(false);

  const nameValid = name.trim() !== "";
  const cronValid = cron.trim() !== "";

  // Ближайший момент срабатывания — считаем только для типовых схем (см.
  // nextRunAfter в api/schedules.ts); для экзотики честно ничего не показываем.
  const nextRun = useMemo(
    () => (cronValid ? nextRunAfter(cron) : null),
    [cron, cronValid],
  );

  const onSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (
      submitting ||
      !nameValid ||
      !cronValid ||
      !hasSelection ||
      (!target && enabled)
    )
      return;
    // Защита от рассинхрона данных: правим существующее расписание, но у него
    // почему-то нет _id — не проваливаемся молча в создание дубля, а сообщаем.
    if (isEdit && schedule?._id === undefined) {
      pushErrorToast("Не удалось сохранить: у расписания нет id");
      return;
    }
    setSubmitting(true);
    try {
      const live =
        target &&
        (target.riskClass === "live" ||
          (target.riskClass === undefined && target.env === "prod"));
      if (enabled && live) {
        const confirmed = await confirmDialog({
          title: "Автозапуск на живом сайте?",
          message: `«${name.trim()}» будет регулярно запускать ${suite || "выбранные тесты"} на ${target.name} (${target.webUrl}). Тесты могут менять данные и расходовать ресурсы. Расписание: ${cron.trim()}.`,
          confirmLabel: "Разрешить автозапуск",
          danger: true,
        });
        if (!confirmed || !mounted.current) return;
      }
      const body: ScheduleInput = {
        name: name.trim(),
        cron: cron.trim(),
        suite,
        env: target?.env ?? schedule?.env ?? "",
        ...(target ? { targetId: target.id } : {}),
        ...(enabled && live ? { safetyMode: "confirmed" as const } : {}),
        ...(scenarios !== undefined ? { scenarios } : {}),
        enabled,
        webhookUrl: webhookUrl.trim(),
      };
      if (isEdit && schedule?._id !== undefined) {
        await updateSchedule(schedule._id, body);
        pushSuccessToast("Расписание обновлено");
      } else {
        await createSchedule(body);
        pushSuccessToast("Расписание создано — сработает по таймеру само");
      }
      if (mounted.current) onSaved();
    } catch (err) {
      pushErrorToast(
        `Не сохранено: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      if (mounted.current) setSubmitting(false);
    }
  };

  return (
    <form className="run-form schedule-form" onSubmit={(e) => void onSubmit(e)}>
      <fieldset className="schedule-form__section">
        <legend className="schedule-form__legend">Основное</legend>
        <label className="schedule-form__name">
          Имя расписания
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="например, ежедневная приёмка"
            required
          />
        </label>
      </fieldset>

      {active.error !== null && <ApiErrorBanner error={active.error} />}
      {catalog.error !== null && <ApiErrorBanner error={catalog.error} />}
      {!active.loading && targets.length === 0 && (
        <Banner kind="info">Сначала добавьте цель в настройках проекта</Banner>
      )}
      {!catalog.loading && suites.length === 0 && !schedule && (
        <Banner kind="info">
          Сначала сохраните тест в библиотеке, затем создайте для него
          расписание
        </Banner>
      )}
      <fieldset className="schedule-form__section">
        <legend className="schedule-form__legend">Что и где</legend>
        <label>
          Набор сценариев
          <Select
            value={suite}
            onChange={setSuite}
            options={suites.map((id) => ({
              value: id,
              label:
                SUITE_PRESETS.find((preset) => preset.id === id)?.title ?? id,
            }))}
            ariaLabel="Набор для автопрогона"
          />
        </label>
        <label>
          Точная цель
          <Select
            value={targetId}
            onChange={setTargetId}
            options={targets.map((candidate) => ({
              value: candidate.id,
              label: `${candidate.name} · ${candidate.env} · ${candidate.webUrl}`,
            }))}
            ariaLabel="Цель расписания"
          />
        </label>
      </fieldset>

      <fieldset className="schedule-form__section">
        <legend className="schedule-form__legend">Когда</legend>
        <div className="schedule-form__cron">
          <label>
            Cron-выражение
            <input
              type="text"
              value={cron}
              onChange={(e) => setCron(e.target.value)}
              placeholder="0 6 * * *"
              required
            />
          </label>
          <div className="chip-row chip-row--toggle">
            {CRON_PRESETS.map((p) => (
              <button
                type="button"
                key={p.cron}
                className={`chip chip--toggle ${cron === p.cron ? "chip--selected" : ""}`}
                title={p.cron}
                onClick={() => setCron(p.cron)}
              >
                {p.label}
              </button>
            ))}
          </div>
          <span className="schedule-form__preview hint">
            {cronValid ? `▸ ${describeCron(cron)}` : "введите cron-выражение"}
          </span>
          {cronValid && nextRun !== null && (
            <span className="schedule-form__next-run">
              Ближайший запуск: {formatNextRunAt(nextRun)}
            </span>
          )}
        </div>
      </fieldset>

      <fieldset className="schedule-form__section">
        <legend className="schedule-form__legend">Дополнительно</legend>
        <label>
          Webhook (необязательно)
          <input
            type="text"
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
            placeholder="https://…, уведомит после прогона"
          />
        </label>
        <div className="schedule-form__enabled">
          <Switch checked={enabled} onChange={setEnabled} label="Включено" />
        </div>
      </fieldset>

      <div className="schedule-form__actions">
        <button
          type="submit"
          disabled={
            submitting ||
            !nameValid ||
            !cronValid ||
            !hasSelection ||
            (!target && enabled) ||
            active.loading ||
            catalog.loading
          }
        >
          {submitting
            ? isEdit
              ? "Сохраняю…"
              : "Создаю…"
            : isEdit
              ? "Сохранить"
              : "Создать"}
        </button>
        <button
          type="button"
          className="modal__btn-ghost"
          onClick={onCancel}
          disabled={submitting}
        >
          Отмена
        </button>
      </div>
    </form>
  );
}
