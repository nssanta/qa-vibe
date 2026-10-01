import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * Кастомный dropdown в фосфор-стиле ВМЕСТО нативного <select>: у нативного
 * браузер рисует раскрытый список СИСТЕМНЫМИ стилями (белое окно мимо тёмной
 * темы, нечитаемый текст). Здесь список — наш: тёмный, augmented-ui рамка,
 * hover-подсветка, работает во всех 7 темах.
 *
 * Раскрытый список рендерится ПОРТАЛОМ в document.body с position:fixed по
 * координатам триггера — иначе его обрезали бы родительские контейнеры формы
 * (overflow / augmented-ui clip-path), и длинные списки не пролистывались бы.
 * При нехватке места список получает max-height и собственную прокрутку.
 *
 * Доступность: trigger role=combobox (aria-haspopup=listbox, aria-expanded,
 * aria-activedescendant), список role=listbox, пункты role=option/aria-selected.
 * Клавиатура: ↑/↓ перебор, Home/End края, Enter/Space выбор, Esc закрыть.
 * Клик вне (или прокрутка/resize окна) — закрывает.
 */

/** Опция селекта: значение + человекочитаемая подпись. */
export interface SelectOption {
  value: string;
  label: string;
}

/** Вычисленная позиция раскрытого списка (fixed, в координатах вьюпорта). */
interface MenuPos {
  left: number;
  /** Минимальная ширина списка — не уже триггера. */
  width: number;
  /**
   * Максимальная ширина списка — сам список раскрывается ПО КОНТЕНТУ
   * (см. `.ui-select__menu { width: max-content }`) между `width` и этим
   * пределом, чтобы длинные подписи опций не резались эллипсисом (баг:
   * «Пароль (AP…», «OAuth (соц…»). Ограничен и разумным максимумом, и
   * границей вьюпорта (список анкерится левым краем к триггеру и не должен
   * вылезать за правый край экрана).
   */
  maxWidth: number;
  /** Раскрытие вверх (не хватило места снизу). */
  up: boolean;
  /** Верхняя граница (для раскрытия вниз). */
  top?: number;
  /** Нижняя граница (для раскрытия вверх). */
  bottom?: number;
  /** Максимальная высота списка — при нехватке места включается прокрутка. */
  maxHeight: number;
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
  const [pos, setPos] = useState<MenuPos | null>(null);
  const [activeIdx, setActiveIdx] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);
  const baseId = useId();

  const selectedIdx = options.findIndex((o) => o.value === value);
  const current = selectedIdx >= 0 ? options[selectedIdx] : undefined;

  // Клик вне триггера И вне списка — закрыть. Прокрутка/resize окна — тоже
  // закрыть (позиция портала вычислена на момент открытия и уехала бы).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node;
      const inWrap = wrapRef.current !== null && wrapRef.current.contains(t);
      const inMenu = menuRef.current !== null && menuRef.current.contains(t);
      if (!inWrap && !inMenu) setOpen(false);
    };
    const onScrollResize = (event: Event): void => {
      // Scrolling the list itself must not dismiss a long dropdown.
      if (
        event.type === "scroll" &&
        event.target instanceof Node &&
        menuRef.current?.contains(event.target)
      )
        return;
      setOpen(false);
    };
    // Escape ловим в фазе CAPTURE на window: (1) список закрывается независимо
    // от того, на триггере ли фокус (нативная кнопка на части ОС фокус по клику
    // не держит — иначе Escape «не скрывал меню»); (2) stopPropagation не даёт
    // Escape долететь до родительской модалки (useEscapeToClose) и закрыть её
    // заодно — приоритет у открытого списка. Прочие клавиши не трогаем: они
    // доходят до onKeyDown триггера (стрелки/Enter/Home/End) как раньше.
    const onEscapeCapture = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onEscapeCapture, true);
    // capture=true — ловим прокрутку любого контейнера, не только окна.
    window.addEventListener("scroll", onScrollResize, true);
    window.addEventListener("resize", onScrollResize);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onEscapeCapture, true);
      window.removeEventListener("scroll", onScrollResize, true);
      window.removeEventListener("resize", onScrollResize);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    const option = menu?.children[activeIdx] as HTMLElement | undefined;
    if (!menu || !option) return;
    if (option.offsetTop < menu.scrollTop) menu.scrollTop = option.offsetTop;
    else if (
      option.offsetTop + option.offsetHeight >
      menu.scrollTop + menu.clientHeight
    ) {
      menu.scrollTop =
        option.offsetTop + option.offsetHeight - menu.clientHeight;
    }
  }, [activeIdx, open]);

  const openMenu = (): void => {
    const el = wrapRef.current;
    if (el !== null) {
      const r = el.getBoundingClientRect();
      const gap = 4;
      const margin = 12;
      const spaceBelow = window.innerHeight - r.bottom;
      const spaceAbove = r.top;
      const up =
        placement === "auto"
          ? spaceBelow < 260 && spaceAbove > spaceBelow
          : placement === "up";
      // Список раскрывается ПО КОНТЕНТУ (не уже триггера, но и не обрезает
      // длинные подписи опций эллипсисом) — верхний предел: разумный максимум
      // (480px) И граница вьюпорта справа от левого края триггера (список
      // анкерится левым краем и не должен вылезать за экран).
      const maxWidth = Math.max(
        r.width,
        Math.min(480, window.innerWidth - r.left - margin),
      );
      setPos({
        left: r.left,
        width: r.width,
        maxWidth,
        up,
        ...(up
          ? { bottom: window.innerHeight - r.top + gap }
          : { top: r.bottom + gap }),
        maxHeight: Math.max(120, (up ? spaceAbove : spaceBelow) - gap - margin),
      });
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
        aria-controls={open ? `${baseId}-listbox` : undefined}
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
      {open &&
        pos !== null &&
        createPortal(
          <ul
            ref={menuRef}
            id={`${baseId}-listbox`}
            className={`ui-select__menu ${pos.up ? "ui-select__menu--up" : ""}`.trim()}
            role="listbox"
            aria-label={ariaLabel}
            data-augmented-ui="tl-clip br-clip border"
            style={{
              position: "fixed",
              left: `${pos.left}px`,
              // Не фиксированная ширина — минимум (не уже триггера) и максимум
              // (разумный предел + граница вьюпорта), а сама ширина — по
              // контенту (см. `.ui-select__menu { width: max-content }` в
              // styles.css). Раньше жёсткая `width: pos.width` резала длинные
              // подписи опций эллипсисом — эту жёсткость убрали.
              minWidth: `${pos.width}px`,
              maxWidth: `${pos.maxWidth}px`,
              ...(pos.up
                ? { bottom: `${pos.bottom ?? 0}px` }
                : { top: `${pos.top ?? 0}px` }),
              maxHeight: `${pos.maxHeight}px`,
              overflowY: "auto",
              zIndex: 4000,
            }}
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
          </ul>,
          document.body,
        )}
    </div>
  );
}
