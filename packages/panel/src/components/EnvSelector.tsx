import { ENV_LABELS, ENV_WARNINGS, KNOWN_ENVS } from "../constants";
import { InfoTip } from "./InfoTip";
import { Select } from "./Select";

/**
 * Глобальный селектор окружения — виден в сайдбаре на любой странице.
 * Определяет env по умолчанию для формы запуска на дашборде и для точечных
 * "▶ Запустить" в каталоге (см. useSelectedEnv в hooks.ts).
 */
export function EnvSelector({
  env,
  onChange,
  compact = false,
}: {
  env: string;
  onChange: (env: string) => void;
  compact?: boolean;
}): JSX.Element {
  const warning = ENV_WARNINGS[env as keyof typeof ENV_WARNINGS];
  return (
    <div className={`env-selector ${compact ? "env-selector--compact" : ""} ${env === "prod" ? "env-selector--danger" : ""}`}>
      <div className="field-label-row">
        <span>Окружение</span>
        <InfoTip text="Окружение, в котором выполняются тесты. dev/local — без ограничений. prod — только safe smoke (щадящий набор), чтобы не тратить продовые ресурсы/деньги. Общий выбор для всей панели." />
      </div>
      <Select
        value={env}
        onChange={onChange}
        options={KNOWN_ENVS.map((e) => ({ value: e, label: ENV_LABELS[e] ?? e }))}
        ariaLabel="Окружение"
      />
      {warning !== undefined && <div className="env-selector__warning">{warning}</div>}
    </div>
  );
}
