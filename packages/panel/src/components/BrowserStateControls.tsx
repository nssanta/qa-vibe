import { useState } from "react";
import "../styles/browser-state.css";
import { InfoTip } from "./InfoTip";
import { Select, type SelectOption } from "./Select";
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

/** Одна опция пресет-селекта: значение поля browserState + человекочитаемая подпись. */
interface Preset {
  value: string;
  label: string;
}

/**
 * Служебное значение селекта «поле не задано» — реальное значение в
 * browserState при этом `undefined` (владелец не знает валидных значений,
 * но должен уметь оставить решение за e2e-профилем/браузером по умолчанию).
 */
const UNSET = "";

/**
 * Служебное значение селекта «свой вариант» — не пересекается ни с одним
 * реальным значением поля (locale/timezone/UA/viewport такими не бывают).
 * При выборе показывается текстовый ввод — гибкость сохраняется полностью.
 */
const CUSTOM = "__custom__";

/** Готовые размеры окна просмотра — самые частые десктоп/мобильные разрешения. */
const VIEWPORT_PRESETS: Preset[] = [
  { value: UNSET, label: "Не задано" },
  { value: "1280x800", label: "Desktop 1280×800" },
  { value: "1440x900", label: "Desktop 1440×900" },
  { value: "1920x1080", label: "Full HD 1920×1080" },
  { value: "1366x768", label: "Laptop 1366×768" },
  { value: "768x1024", label: "Tablet 768×1024" },
  { value: "390x844", label: "iPhone 390×844" },
  { value: "360x740", label: "Android 360×740" },
];
const VIEWPORT_OPTIONS: SelectOption[] = [...VIEWPORT_PRESETS, { value: CUSTOM, label: "Свой размер…" }];

/** Готовые locale — язык/регион окружения браузера (Accept-Language, формат дат и т.п.). */
const LOCALE_PRESETS: Preset[] = [
  { value: UNSET, label: "Не задано" },
  { value: "ru-RU", label: "ru-RU — русский (Россия)" },
  { value: "en-US", label: "en-US — английский (США)" },
  { value: "en-GB", label: "en-GB — английский (Великобритания)" },
  { value: "de-DE", label: "de-DE — немецкий (Германия)" },
  { value: "fr-FR", label: "fr-FR — французский (Франция)" },
  { value: "es-ES", label: "es-ES — испанский (Испания)" },
];
const LOCALE_OPTIONS: SelectOption[] = [...LOCALE_PRESETS, { value: CUSTOM, label: "Свой…" }];

/** Готовые часовые пояса — влияют на отображаемое время/даты в интерфейсе бота. */
const TIMEZONE_PRESETS: Preset[] = [
  { value: UNSET, label: "Не задано" },
  { value: "Europe/Moscow", label: "Europe/Moscow — Москва (UTC+3)" },
  { value: "Europe/London", label: "Europe/London — Лондон (UTC+0/+1)" },
  { value: "Europe/Berlin", label: "Europe/Berlin — Берлин (UTC+1/+2)" },
  { value: "America/New_York", label: "America/New_York — Нью-Йорк (UTC-5/-4)" },
  { value: "America/Los_Angeles", label: "America/Los_Angeles — Лос-Анджелес (UTC-8/-7)" },
  { value: "Asia/Tokyo", label: "Asia/Tokyo — Токио (UTC+9)" },
  { value: "UTC", label: "UTC — без смещения" },
];
const TIMEZONE_OPTIONS: SelectOption[] = [...TIMEZONE_PRESETS, { value: CUSTOM, label: "Свой…" }];

/**
 * Готовые User-Agent — реальные строки актуальных браузеров. «По умолчанию»
 * — это НЕ отдельный флаг, а буквально пустое значение поля (UNSET): раннер
 * тогда не переопределяет UA, и сайт видит настоящую строку Playwright.
 */
const USER_AGENT_PRESETS: Preset[] = [
  { value: UNSET, label: "По умолчанию (как в Playwright)" },
  {
    value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    label: "Desktop Chrome",
  },
  {
    value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:125.0) Gecko/20100101 Firefox/125.0",
    label: "Desktop Firefox",
  },
  {
    value:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
    label: "iPhone Safari",
  },
  {
    value: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
    label: "Android Chrome",
  },
];
const USER_AGENT_OPTIONS: SelectOption[] = [...USER_AGENT_PRESETS, { value: CUSTOM, label: "Свой…" }];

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
 * Определить, какой пункт пресет-селекта соответствует уже сохранённому
 * значению поля: пусто → «Не задано» (UNSET), совпадает с одним из пресетов
 * (включая UNSET) → сам пресет, иначе (значение пришло не из наших пресетов —
 * например, из старого запуска или API) → «Свой…» (CUSTOM).
 */
function matchPreset(current: string | undefined, presets: Preset[]): string {
  const normalized = (current ?? "").trim();
  if (normalized === "") return UNSET;
  return presets.some((p) => p.value === normalized) ? normalized : CUSTOM;
}

/**
 * Хендлеры одного текстового пресет-поля (Locale/Timezone/User-Agent):
 * - выбор реального пресета — сразу пишет его значение в browserState;
 * - выбор «Свой…» — только переключает селект в режим кастомного ввода, само
 *   значение поля не трогаем (если оно уже было задано — не теряем его);
 * - выбор «Не задано» — очищает поле (`undefined`);
 * - ввод текста в открывшемся поле — пишет его в browserState (пустая
 *   строка → `undefined`, как и у сырых полей раньше).
 */
function bindPresetField(
  current: string | undefined,
  setSelected: (v: string) => void,
  setCustomText: (v: string) => void,
  commit: (v: string | undefined) => void,
): { onSelect: (v: string) => void; onCustomText: (v: string) => void } {
  return {
    onSelect: (v: string): void => {
      setSelected(v);
      if (v === CUSTOM) {
        setCustomText(current ?? "");
      } else if (v === UNSET) {
        commit(undefined);
      } else {
        commit(v);
      }
    },
    onCustomText: (v: string): void => {
      setCustomText(v);
      commit(v.trim() === "" ? undefined : v);
    },
  };
}

/**
 * Свёрнутый по умолчанию блок настроек состояния браузера для формы запуска.
 * Полностью контролируемый: значение и его изменение — через `value`/`onChange`.
 *
 * Поля — пресет-селекты (владелец не знает, какие значения тут валидны):
 * выбор готового варианта сразу пишет значение в `value`, «Свой…» открывает
 * текстовый ввод — гибкость произвольного значения при этом не теряется.
 *
 * Локальные буферы (`widthText`/`heightText` и режимы селектов) живут в
 * состоянии компонента, инициализируются из `value` один раз при монтировании
 * — иначе при неполном вводе (например, выбрали «Свой…», но ещё не начали
 * печатать) уже введённый текст стирался бы обратно на каждый ре-рендер.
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
  const initialViewport = splitViewport(value.viewport);
  const [widthText, setWidthText] = useState(initialViewport.w);
  const [heightText, setHeightText] = useState(initialViewport.h);

  const [viewportSelected, setViewportSelected] = useState(() => matchPreset(value.viewport, VIEWPORT_PRESETS));
  const [uaSelected, setUaSelected] = useState(() => matchPreset(value.userAgent, USER_AGENT_PRESETS));
  const [uaCustom, setUaCustom] = useState(() => (uaSelected === CUSTOM ? (value.userAgent ?? "") : ""));
  const [localeSelected, setLocaleSelected] = useState(() => matchPreset(value.locale, LOCALE_PRESETS));
  const [localeCustom, setLocaleCustom] = useState(() => (localeSelected === CUSTOM ? (value.locale ?? "") : ""));
  const [tzSelected, setTzSelected] = useState(() => matchPreset(value.timezone, TIMEZONE_PRESETS));
  const [tzCustom, setTzCustom] = useState(() => (tzSelected === CUSTOM ? (value.timezone ?? "") : ""));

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

  /** Выбор пункта в селекте размера окна: пресет пишет готовый "WxH" сразу, «Свой размер…» открывает пару полей. */
  const onViewportSelect = (v: string): void => {
    setViewportSelected(v);
    if (v === CUSTOM) {
      const cur = splitViewport(value.viewport);
      setWidthText(cur.w);
      setHeightText(cur.h);
    } else if (v === UNSET) {
      setField("viewport", undefined);
      setWidthText("");
      setHeightText("");
    } else {
      setField("viewport", v);
      const parts = splitViewport(v);
      setWidthText(parts.w);
      setHeightText(parts.h);
    }
  };

  const uaHandlers = bindPresetField(value.userAgent, setUaSelected, setUaCustom, (v) => setField("userAgent", v));
  const localeHandlers = bindPresetField(value.locale, setLocaleSelected, setLocaleCustom, (v) => setField("locale", v));
  const tzHandlers = bindPresetField(value.timezone, setTzSelected, setTzCustom, (v) => setField("timezone", v));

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
            <label className="browser-state__field">
              <span className="field-label-row">
                User-Agent
                <InfoTip text="Строка User-Agent, которую увидит сайт. «По умолчанию» — не переопределяем, уходит настоящая строка браузера Playwright." />
              </span>
              <Select value={uaSelected} onChange={uaHandlers.onSelect} options={USER_AGENT_OPTIONS} ariaLabel="User-Agent" />
              {uaSelected === CUSTOM && (
                <input
                  type="text"
                  placeholder="Mozilla/5.0 (...)"
                  value={uaCustom}
                  onChange={(e) => uaHandlers.onCustomText(e.target.value)}
                />
              )}
            </label>

            <label className="browser-state__field">
              <span className="field-label-row">
                Locale
                <InfoTip text="Язык/регион окружения браузера — влияет на Accept-Language и форматы дат/чисел на странице." />
              </span>
              <Select value={localeSelected} onChange={localeHandlers.onSelect} options={LOCALE_OPTIONS} ariaLabel="Locale" />
              {localeSelected === CUSTOM && (
                <input
                  type="text"
                  placeholder="например, pt-BR"
                  value={localeCustom}
                  onChange={(e) => localeHandlers.onCustomText(e.target.value)}
                />
              )}
            </label>

            <label className="browser-state__field">
              <span className="field-label-row">
                Timezone
                <InfoTip text="Часовой пояс браузера — влияет на отображаемое время/даты в интерфейсе бота." />
              </span>
              <Select value={tzSelected} onChange={tzHandlers.onSelect} options={TIMEZONE_OPTIONS} ariaLabel="Timezone" />
              {tzSelected === CUSTOM && (
                <input
                  type="text"
                  placeholder="например, Asia/Almaty"
                  value={tzCustom}
                  onChange={(e) => tzHandlers.onCustomText(e.target.value)}
                />
              )}
            </label>

            <div className="browser-state__field browser-state__field--wide">
              <span className="field-label-row">
                Размер окна
                <InfoTip text="Ширина/высота окна браузера (viewport) — влияет на то, десктопная или мобильная вёрстка сайта откроется." />
              </span>
              <Select
                value={viewportSelected}
                onChange={onViewportSelect}
                options={VIEWPORT_OPTIONS}
                ariaLabel="Размер окна"
              />
              {viewportSelected === CUSTOM && (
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
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
