import { useEffect, useRef, useState } from "react";
import { Select, type SelectOption } from "./Select";
import "../styles/copy-to-project.css";

/**
 * Компактный попап «Скопировать в проект →» — переиспользуется и для
 * аккаунтов vault (см. AccountsSection, POST /vault/accounts/:id/copy), и для
 * своих тестов каталога (см. CatalogSection, POST /custom-scenarios/:id/copy).
 *
 * Сам HTTP-вызов копирования и опрос списка проектов — забота вызывающего
 * кода (список целевых проектов приходит уже готовым в `projects`, обычно
 * тем же источником, что у ProjectSwitcher: GET /projects минус активный
 * проект) — этот компонент только UI выбора цели + подтверждение.
 */
export function CopyToProjectMenu({
  projects,
  disabled = false,
  busy = false,
  onCopy,
  label = "→ проект",
  icon,
  ariaLabel,
  title,
  triggerClassName = "btn-sm",
}: {
  /** Опции целевых проектов (уже БЕЗ активного — копия «в себя» бессмысленна). */
  projects: SelectOption[];
  disabled?: boolean;
  busy?: boolean;
  onCopy: (toProjectId: string) => void;
  /** Текст кнопки-триггера — игнорируется, если задан `icon` (плотные строки каталога). */
  label?: string;
  /** Иконка вместо текстовой подписи — для плотных однострочных рядов (см. CatalogScenarioRow). */
  icon?: JSX.Element;
  /** aria-label триггера — обязателен при `icon` (иначе кнопка без подписи для скринридера). */
  ariaLabel?: string;
  title?: string;
  /** Класс кнопки-триггера (по умолчанию btn-sm — как остальные действия строки/карточки). */
  triggerClassName?: string;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState("");
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      if (wrapRef.current !== null && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const selectOptions: SelectOption[] = [{ value: "", label: "— выбери проект —" }, ...projects];

  return (
    <div className="copy-to-project" ref={wrapRef}>
      <button
        type="button"
        className={triggerClassName}
        disabled={disabled || busy}
        title={title ?? "Скопировать в другой проект"}
        aria-label={icon !== undefined ? (ariaLabel ?? title ?? "Скопировать в другой проект") : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        {icon !== undefined ? icon : busy ? "Копирую…" : label}
      </button>
      {open && (
        <div
          className="copy-to-project__popup"
          data-augmented-ui="tl-clip br-clip border"
          onMouseDown={(e) => e.stopPropagation()}
        >
          {projects.length === 0 ? (
            <p className="hint">Других проектов нет — сначала создай ещё один в разделе «Проекты».</p>
          ) : (
            <>
              <Select value={target} onChange={setTarget} options={selectOptions} ariaLabel="Целевой проект" />
              <button
                type="button"
                className="btn-sm"
                disabled={target === ""}
                onClick={() => {
                  const toProjectId = target;
                  setOpen(false);
                  setTarget("");
                  onCopy(toProjectId);
                }}
              >
                Скопировать
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
