import { useState } from "react";
import "../styles/browser-state.css";
import { Switch } from "./Switch";

/**
 * Состояние браузера прогона — очистка кук, подмена user-agent/локали/
 * часового пояса/окна просмотра. Форма прокидывания в createRun/расписание —
 * забота вызывающего кода (см. пометку в задаче на этот компонент).
 *
 * `viewport` — строка `"<ширина>x<высота>"` (напр. `"1280x800"`), тот же
 * формат, что уже использует ScheduleBrowserState (src/api/schedules.ts) —
 * держим единый контракт для одного и того же понятия по всей панели.
 */
export interface BrowserState {
  clearCookies?: boolean;
  userAgent?: string;
  locale?: string;
  timezone?: string;
  viewport?: string;
}

/** Посчитать, сколько полей реально заданы — для бейджа рядом со свёрнутым заголовком. */
function countActive(v: BrowserState): number {
  let n = 0;
  if (v.clearCookies === true) n++;
  if ((v.userAgent ?? "").trim() !== "") n++;
  if ((v.locale ?? "").trim() !== "") n++;
  if ((v.timezone ?? "").trim() !== "") n++;
  if ((v.viewport ?? "").trim() !== "") n++;
  return n;
}

/** Разобрать "1280x800" на строковые буферы ширины/высоты для полей ввода. */
function splitViewport(viewport: string | undefined): { w: string; h: string } {
  const m = /^(\d+)\s*[x×]\s*(\d+)$/i.exec((viewport ?? "").trim());
  return m ? { w: m[1]!, h: m[2]! } : { w: "", h: "" };
}

/**
 * Свёрнутый по умолчанию блок настроек состояния браузера для формы запуска.
 * Полностью контролируемый: значение и его изменение — через `value`/`onChange`.
 *
 * Буферы полей ширины/высоты живут локально (инициализируются из `value` один
 * раз при монтировании) — иначе при неполной паре (ширина набрана, высота ещё
 * пуста) `viewport` наружу не собирается, и без локального буфера уже введённая
 * цифра ширины стиралась бы обратно в пустоту на каждый ре-рендер.
 */
export function BrowserStateControls({
  value,
  onChange,
  defaultOpen = false,
}: {
  value: BrowserState;
  onChange: (next: BrowserState) => void;
  defaultOpen?: boolean;
}): JSX.Element {
  const [open, setOpen] = useState(defaultOpen);
  const initial = splitViewport(value.viewport);
  const [widthText, setWidthText] = useState(initial.w);
  const [heightText, setHeightText] = useState(initial.h);

  const activeCount = countActive(value);

  const setField = <K extends keyof BrowserState>(key: K, v: BrowserState[K]): void => {
    onChange({ ...value, [key]: v });
  };

  const commitViewport = (w: string, h: string): void => {
    const wNum = Number(w.trim());
    const hNum = Number(h.trim());
    const valid =
      w.trim() !== "" && h.trim() !== "" && Number.isFinite(wNum) && Number.isFinite(hNum) && wNum > 0 && hNum > 0;
    setField("viewport", valid ? `${Math.round(wNum)}x${Math.round(hNum)}` : undefined);
  };

  return (
    <div className="browser-state">
      <button
        type="button"
        className="browser-state__toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="browser-state__chev" aria-hidden="true">
          {open ? "▾" : "▸"}
        </span>
        Состояние браузера
        {activeCount > 0 && (
          <span className="hint browser-state__count">настроено: {activeCount}</span>
        )}
      </button>

      {open && (
        <div className="browser-state__body">
          <Switch
            checked={value.clearCookies === true}
            onChange={(next) => setField("clearCookies", next ? true : undefined)}
            label="Очистить куки перед стартом"
          />

          <div className="browser-state__grid">
            <label>
              User-Agent
              <input
                type="text"
                placeholder="по умолчанию — как в браузере Playwright"
                value={value.userAgent ?? ""}
                onChange={(e) => setField("userAgent", e.target.value === "" ? undefined : e.target.value)}
              />
            </label>
            <label>
              Locale
              <input
                type="text"
                placeholder="ru-RU"
                value={value.locale ?? ""}
                onChange={(e) => setField("locale", e.target.value === "" ? undefined : e.target.value)}
              />
            </label>
            <label>
              Timezone
              <input
                type="text"
                placeholder="Europe/Moscow"
                value={value.timezone ?? ""}
                onChange={(e) => setField("timezone", e.target.value === "" ? undefined : e.target.value)}
              />
            </label>
            <div className="browser-state__viewport">
              <label>
                Ширина
                <input
                  type="text"
                  inputMode="numeric"
                  placeholder="1280"
                  value={widthText}
                  onChange={(e) => {
                    const v = e.target.value.replace(/[^\d]/g, "");
                    setWidthText(v);
                    commitViewport(v, heightText);
                  }}
                />
              </label>
              <span className="browser-state__x" aria-hidden="true">
                ×
              </span>
              <label>
                Высота
                <input
                  type="text"
                  inputMode="numeric"
                  placeholder="800"
                  value={heightText}
                  onChange={(e) => {
                    const v = e.target.value.replace(/[^\d]/g, "");
                    setHeightText(v);
                    commitViewport(widthText, v);
                  }}
                />
              </label>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
