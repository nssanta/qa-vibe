import { KNOWN_ENVS } from "../constants";
import { PlatformChips } from "./PlatformChips";
import { Select } from "./Select";

/**
 * Плавающая панель массового запуска — появляется в каталоге, когда выбрано
 * >0 сценариев чекбоксами. Даёт свой env/платформы для батча (независимо от
 * глобального селектора — тот лишь задаёт стартовое значение при монтировании).
 */
export function SelectionBar({
  count,
  env,
  onEnvChange,
  platforms,
  onTogglePlatform,
  submitting,
  onRun,
  onClear,
}: {
  count: number;
  env: string;
  onEnvChange: (env: string) => void;
  platforms: ReadonlySet<string>;
  onTogglePlatform: (platform: string) => void;
  submitting: boolean;
  onRun: () => void;
  onClear: () => void;
}): JSX.Element {
  return (
    <div className="selection-bar">
      <span className="selection-bar__count">Выбрано {count}</span>
      <span className="selection-bar__field">
        env
        <Select
          value={env}
          onChange={onEnvChange}
          options={KNOWN_ENVS.map((e) => ({ value: e, label: e }))}
          ariaLabel="Окружение для массового запуска"
          placement="up"
        />
      </span>
      <PlatformChips selected={platforms} onToggle={onTogglePlatform} />
      <button type="button" onClick={onRun} disabled={submitting || count === 0}>
        {submitting ? "Запускаю…" : "Запустить"}
      </button>
      <button type="button" className="link-button" onClick={onClear}>
        очистить
      </button>
    </div>
  );
}
