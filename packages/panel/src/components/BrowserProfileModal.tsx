import { useState } from "react";
import {
  createBrowserProfile,
  updateBrowserProfile,
  type BrowserEngine,
  type BrowserProfile,
} from "../api/browserProfiles";
import { slugifyGroupName, type NetworkPreset } from "../api/scenarioGroups";
import { useEscapeToClose } from "../hooks";
import { InfoTip } from "./InfoTip";
import { Select, type SelectOption } from "./Select";
import { Switch } from "./Switch";
import { pushErrorToast, pushSuccessToast } from "./Toast";
import "../styles/browser-state.css";
import "../styles/browser-profiles.css";
import "../styles/projects.css";

/** Опции движка — пусто = не задан (дефолт e2e-профиля, chromium). */
const ENGINE_OPTIONS: SelectOption[] = [
  { value: "", label: "— не задан (дефолт: chromium) —" },
  { value: "chromium", label: "chromium" },
  { value: "firefox", label: "firefox" },
  { value: "webkit", label: "webkit" },
];

/** Опции сети — только готовые пресеты (точные kbps/latency в профиле не задаём, как и в «Конфиге по тестам»). */
const NETWORK_OPTIONS: SelectOption[] = [
  { value: "", label: "— без троттлинга —" },
  { value: "offline", label: "Offline" },
  { value: "slow-3g", label: "Slow 3G" },
  { value: "fast-3g", label: "Fast 3G" },
];

/**
 * Модалка создания/правки именованного профиля браузера («Профили браузера»,
 * задача #31): название + слаг (автогенерация из названия, как у ScenarioGroupModal)
 * + собственно настройки (движок/канал/устройство/viewport/сеть/очистка).
 *
 * `editing` задан → правка (name неизменен, PUT — ПОЛНАЯ замена редактируемых
 * полей, см. api/browserProfiles.ts updateBrowserProfile); не задан → создание
 * (POST). Встроенные профили (desktop-chrome/iphone-15/pixel-7/slow-3g-desktop)
 * правятся тем же путём, что и свои — бэк их не различает.
 */
export function BrowserProfileModal({
  editing,
  onClose,
  onSaved,
}: {
  editing?: BrowserProfile;
  onClose: () => void;
  onSaved: () => void;
}): JSX.Element {
  const isEdit = editing !== undefined;
  const [title, setTitle] = useState(editing?.title ?? "");
  const [name, setName] = useState(editing?.name ?? "");
  const [nameTouched, setNameTouched] = useState(isEdit);
  const [engine, setEngine] = useState<BrowserEngine | "">(editing?.engine ?? "");
  const [channel, setChannel] = useState(editing?.channel ?? "");
  const [device, setDevice] = useState(editing?.device ?? "");
  const [width, setWidth] = useState(editing?.viewport !== undefined ? String(editing.viewport.width) : "");
  const [height, setHeight] = useState(editing?.viewport !== undefined ? String(editing.viewport.height) : "");
  const [network, setNetwork] = useState<NetworkPreset | "">(
    typeof editing?.network === "string" ? editing.network : "",
  );
  const [clearCache, setClearCache] = useState(editing?.clearCache === true);
  const [clearCookies, setClearCookies] = useState(editing?.clearCookies === true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Escape закрывает модалку (в дополнение к клику по подложке).
  useEscapeToClose(true, onClose);

  const onTitleChange = (v: string): void => {
    setTitle(v);
    if (!isEdit && !nameTouched) setName(slugifyGroupName(v));
  };

  const trimmedTitle = title.trim();
  const trimmedName = name.trim();
  const nameValid = /^[a-z0-9-]+$/.test(trimmedName);
  const canSave = trimmedTitle !== "" && (isEdit || nameValid) && !saving;

  const wNum = Number(width.trim());
  const hNum = Number(height.trim());
  const viewportValid =
    width.trim() !== "" && height.trim() !== "" && Number.isFinite(wNum) && Number.isFinite(hNum) && wNum > 0 && hNum > 0;

  const onSubmit = async (): Promise<void> => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    const body = {
      title: trimmedTitle,
      ...(engine !== "" ? { engine } : {}),
      ...(channel.trim() !== "" ? { channel: channel.trim() } : {}),
      ...(device.trim() !== "" ? { device: device.trim() } : {}),
      ...(viewportValid ? { viewport: { width: Math.round(wNum), height: Math.round(hNum) } } : {}),
      ...(network !== "" ? { network } : {}),
      ...(clearCache ? { clearCache: true } : {}),
      ...(clearCookies ? { clearCookies: true } : {}),
    };
    try {
      if (isEdit) {
        await updateBrowserProfile(editing.name, body);
        pushSuccessToast(`Профиль «${trimmedTitle}» обновлён`);
      } else {
        await createBrowserProfile({ name: trimmedName, ...body });
        pushSuccessToast(`Профиль «${trimmedTitle}» создан`);
      }
      onSaved();
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      pushErrorToast(`Не удалось сохранить профиль: ${msg}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal modal--wide" role="dialog" aria-modal="true" data-augmented-ui="tl-clip br-clip border">
        <div className="modal__title">{isEdit ? "Изменить профиль браузера" : "Новый профиль браузера"}</div>
        <p className="modal__body hint">
          Переиспользуемый пресет настроек запуска — прогон ссылается на него по имени вместо ручного «Состояния
          браузера» каждый раз.
        </p>
        <div className="browser-profile-modal__fields">
          <label>
            Название
            <input
              type="text"
              placeholder="например, iPhone 15"
              value={title}
              onChange={(e) => onTitleChange(e.target.value)}
              autoFocus
            />
          </label>
          <label>
            Идентификатор (slug)
            <input
              type="text"
              placeholder="iphone-15"
              value={name}
              disabled={isEdit}
              onChange={(e) => {
                setNameTouched(true);
                setName(e.target.value);
              }}
            />
            {!isEdit && !nameValid && trimmedName !== "" && <span className="hint">только латиница, цифры и дефис</span>}
          </label>
          <label>
            <span className="field-label-row">
              Движок
              <InfoTip text="Chromium/Firefox/WebKit — какой браузер Playwright запускает под этим профилем." />
            </span>
            <Select value={engine} onChange={(v) => setEngine(v as BrowserEngine | "")} options={ENGINE_OPTIONS} ariaLabel="Движок" />
          </label>
          <label>
            <span className="field-label-row">
              Канал
              <InfoTip text="Канал chromium (chrome/msedge/…) — имеет смысл только при движке chromium." />
            </span>
            <input type="text" placeholder="например, chrome" value={channel} onChange={(e) => setChannel(e.target.value)} />
          </label>
          <label>
            <span className="field-label-row">
              Устройство
              <InfoTip text="Имя дескриптора устройства Playwright (напр. «iPhone 15», «Pixel 7») — подмешивает viewport/UA/touch." />
            </span>
            <input type="text" placeholder="например, iPhone 15" value={device} onChange={(e) => setDevice(e.target.value)} />
          </label>
          <div className="browser-profile-modal__field--wide">
            <span className="field-label-row">
              Размер окна
              <InfoTip text="Ширина/высота окна браузера (viewport) — влияет на десктопную/мобильную вёрстку сайта." />
            </span>
            <div className="browser-state__viewport">
              <label>
                Ширина
                <input
                  type="text"
                  inputMode="numeric"
                  placeholder="1280"
                  value={width}
                  onChange={(e) => setWidth(e.target.value.replace(/[^\d]/g, ""))}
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
                  value={height}
                  onChange={(e) => setHeight(e.target.value.replace(/[^\d]/g, ""))}
                />
              </label>
            </div>
          </div>
          <label>
            <span className="field-label-row">
              Сеть
              <InfoTip text="Пресет искусственного ограничения сети (троттлинг DevTools) — только Chromium." />
            </span>
            <Select value={network} onChange={(v) => setNetwork(v as NetworkPreset | "")} options={NETWORK_OPTIONS} ariaLabel="Сеть" />
          </label>
          <div className="browser-profile-modal__field--wide browser-profile-modal__switches">
            <Switch checked={clearCache} onChange={setClearCache} label="Очищать кэш перед стартом" />
            <Switch checked={clearCookies} onChange={setClearCookies} label="Очищать куки перед стартом" />
          </div>
        </div>
        {error !== null && <div className="banner banner--error">{error}</div>}
        <div className="modal__actions">
          <button type="button" className="modal__btn-ghost" onClick={onClose}>
            Отмена
          </button>
          <button type="button" disabled={!canSave} onClick={() => void onSubmit()}>
            {saving ? "Сохраняю…" : isEdit ? "Сохранить" : "Создать профиль"}
          </button>
        </div>
      </div>
    </div>
  );
}
