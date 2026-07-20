import { PLATFORM_OPTIONS } from "../constants";

/**
 * Мультивыбор доп. платформ чипами (клик — toggle).
 * Пусто (ничего не выбрано) = базовый chromium, csv собирается вызывающей стороной.
 */
export function PlatformChips({
  selected,
  onToggle,
}: {
  selected: ReadonlySet<string>;
  onToggle: (platform: string) => void;
}): JSX.Element {
  return (
    <div className="chip-row chip-row--toggle">
      {PLATFORM_OPTIONS.map((opt) => (
        <button
          type="button"
          key={opt.value}
          className={`chip chip--toggle ${selected.has(opt.value) ? "chip--selected" : ""}`}
          onClick={() => onToggle(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}
