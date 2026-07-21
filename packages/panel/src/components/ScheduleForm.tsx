import { useState, type FormEvent } from "react";
import {
  createSchedule,
  describeCron,
  updateSchedule,
  type Schedule,
  type ScheduleInput,
} from "../api/schedules";
import { ENV_LABELS, KNOWN_ENVS, SCHEDULE_PRESETS, SUITE_PRESETS } from "../constants";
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
  const [suite, setSuite] = useState(schedule?.suite ?? SUITE_PRESETS[0]?.id ?? "daily");
  const [env, setEnv] = useState(schedule?.env ?? KNOWN_ENVS[0] ?? "dev");
  const [enabled, setEnabled] = useState(schedule?.enabled ?? true);
  const [webhookUrl, setWebhookUrl] = useState(schedule?.webhookUrl ?? "");
  const [submitting, setSubmitting] = useState(false);

  const nameValid = name.trim() !== "";
  const cronValid = cron.trim() !== "";

  const onSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!nameValid || !cronValid) return;
    // Защита от рассинхрона данных: правим существующее расписание, но у него
    // почему-то нет _id — не проваливаемся молча в создание дубля, а сообщаем.
    if (isEdit && schedule?._id === undefined) {
      pushErrorToast("Не удалось сохранить: у расписания нет id");
      return;
    }
    setSubmitting(true);
    try {
      const body: ScheduleInput = {
        name: name.trim(),
        cron: cron.trim(),
        suite,
        env,
        enabled,
        webhookUrl: webhookUrl.trim() !== "" ? webhookUrl.trim() : undefined,
      };
      if (isEdit && schedule?._id !== undefined) {
        await updateSchedule(schedule._id, body);
        pushSuccessToast("Расписание обновлено");
      } else {
        await createSchedule(body);
        pushSuccessToast("Расписание создано — сработает по таймеру само");
      }
      onSaved();
    } catch (err) {
      pushErrorToast(`Не сохранено: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form className="run-form schedule-form" onSubmit={(e) => void onSubmit(e)}>
      <label>
        Имя расписания
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="например, ежедневная приёмка"
          required
        />
      </label>

      <label>
        Набор (suite)
        <Select
          value={suite}
          onChange={setSuite}
          options={SUITE_PRESETS.map((s) => ({ value: s.id, label: `${s.title} (${s.id})` }))}
          ariaLabel="Набор для автопрогона"
        />
      </label>

      <label>
        Env
        <Select
          value={env}
          onChange={setEnv}
          options={KNOWN_ENVS.map((s) => ({ value: s, label: ENV_LABELS[s] ?? s }))}
          ariaLabel="Окружение"
        />
      </label>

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
              onClick={() => setCron(p.cron)}
            >
              {p.label}
            </button>
          ))}
        </div>
        <span className="schedule-form__preview hint">
          {cronValid ? `▸ ${describeCron(cron)}` : "введите cron-выражение"}
        </span>
      </div>

      <div className="schedule-form__actions">
        <button type="submit" disabled={submitting || !nameValid || !cronValid}>
          {submitting ? (isEdit ? "Сохраняю…" : "Создаю…") : isEdit ? "Сохранить" : "Создать"}
        </button>
        <button type="button" className="modal__btn-ghost" onClick={onCancel} disabled={submitting}>
          Отмена
        </button>
      </div>
    </form>
  );
}
