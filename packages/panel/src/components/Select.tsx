import { useEffect, useId, useRef, useState } from "react";

/**
 * Кастомный dropdown в фосфор-стиле ВМЕСТО нативного <select>: у нативного
 * браузер рисует раскрытый список СИСТЕМНЫМИ стилями (белое окно мимо тёмной
 * темы, нечитаемый текст). Здесь список — наш: тёмный, augmented-ui рамка,
 * hover-подсветка, работает во всех 7 темах.
 *
 * Доступность: trigger role=combobox (aria-haspopup=listbox, aria-expanded,
 * aria-activedescendant), список role=listbox, пункты role=option/aria-selected.
 * Клавиатура: ↑/↓ перебор, Home/End края, Enter/Space выбор, Esc закрыть.
 * Клик вне — закрывает.
 */

/** Опция селекта: значение + человекочитаемая подпись. */
export interface SelectOption {
  value: string;
  label: string;
}

export function Select({
  value,
  onChange,
  options,
  ariaLabel,
  placement = "auto",
  triggerClassName,
}: {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  ariaLabel?: string;
  /** Куда раскрывать список: авто (по месту), вверх или вниз. */
  placement?: "auto" | "up" | "down";
  /** Доп. класс триггера (для точечной подгонки под контейнер). */
  triggerClassName?: string;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [openUp, setOpenUp] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const baseId = useId();

  const selectedIdx = options.findIndex((o) => o.value === value);
  const current = selectedIdx >= 0 ? options[selectedIdx] : undefined;

  // Клик вне компонента — закрыть.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      if (wrapRef.current !== null && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);

  const openMenu = (): void => {
    const el = wrapRef.current;
    if (placement === "auto" && el !== null) {
      const r = el.getBoundingClientRect();
      setOpenUp(window.innerHeight - r.bottom < 260);
    } else {
      setOpenUp(placement === "up");
    }
    setActiveIdx(selectedIdx >= 0 ? selectedIdx : 0);
    setOpen(true);
  };

  const commit = (idx: number): void => {
    const o = options[idx];
    if (o !== undefined) onChange(o.value);
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (!open) {
      if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openMenu();
      }
      return;
    }
    switch (e.key) {
      case "Escape":
        e.preventDefault();
        setOpen(false);
        break;
      case "ArrowDown":
        e.preventDefault();
        setActiveIdx((i) => Math.min(options.length - 1, i + 1));
        break;
      case "ArrowUp":
        e.preventDefault();
        setActiveIdx((i) => Math.max(0, i - 1));
        break;
      case "Home":
        e.preventDefault();
        setActiveIdx(0);
        break;
      case "End":
        e.preventDefault();
        setActiveIdx(options.length - 1);
        break;
      case "Enter":
      case " ":
        e.preventDefault();
        commit(activeIdx);
        break;
      case "Tab":
        setOpen(false);
        break;
    }
  };

  return (
    <div className="ui-select" ref={wrapRef}>
      <button
        type="button"
        className={`ui-select__trigger ${triggerClassName ?? ""}`.trim()}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        aria-activedescendant={open ? `${baseId}-opt-${activeIdx}` : undefined}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={onKeyDown}
      >
        <span className="ui-select__value">{current?.label ?? value}</span>
        <span className="ui-select__chev" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <ul
          className={`ui-select__menu ${openUp ? "ui-select__menu--up" : ""}`.trim()}
          role="listbox"
          aria-label={ariaLabel}
          data-augmented-ui="tl-clip br-clip border"
        >
          {options.map((o, i) => (
            <li
              key={o.value}
              id={`${baseId}-opt-${i}`}
              role="option"
              aria-selected={o.value === value}
              className={
                "ui-select__option" +
                (i === activeIdx ? " is-active" : "") +
                (o.value === value ? " is-selected" : "")
              }
              onMouseEnter={() => setActiveIdx(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                commit(i);
              }}
            >
              <span className="ui-select__check" aria-hidden="true">
                {o.value === value ? "▸" : ""}
              </span>
              <span className="ui-select__opt-label">{o.label}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
