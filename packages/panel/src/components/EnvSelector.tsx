import { useEffect } from "react";
import { getActiveProject } from "../api/projects";
import { useFetch } from "../hooks";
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
  const projectQuery = useFetch((signal) => getActiveProject(signal), {
    intervalMs: 30000,
  });
  const targets = projectQuery.data?.project.targets ?? [];
  const selected = targets.find((target) => target.env === env);
  useEffect(() => {
    if (targets.length === 0 || selected) return;
    const active =
      targets.find(
        (target) => target.id === projectQuery.data?.project.activeTargetId,
      ) ?? targets[0];
    if (active) onChange(active.env);
  }, [onChange, projectQuery.data?.project.activeTargetId, selected, targets]);
  const live =
    selected?.riskClass === "live" ||
    (selected?.riskClass === undefined && selected?.env === "prod");
  return (
    <div
      className={`env-selector ${compact ? "env-selector--compact" : ""} ${live ? "env-selector--danger" : ""}`}
    >
      <div className="field-label-row">
        <span>Цель запуска</span>
        <InfoTip text="Конкретный сайт активного проекта. Название может быть любым; для живых целей платформа всегда просит подтверждение." />
      </div>
      <Select
        value={env}
        onChange={onChange}
        options={targets.map((target) => ({
          value: target.env,
          label: `${target.name} · ${target.webUrl}`,
        }))}
        ariaLabel="Цель запуска"
      />
      {live && (
        <div className="env-selector__warning">
          Живой сайт — перед запуском потребуется подтверждение.
        </div>
      )}
    </div>
  );
}
