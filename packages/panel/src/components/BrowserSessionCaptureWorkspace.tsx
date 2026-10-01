import { useEffect, useRef, useState } from "react";
import {
  browserSessionCaptureFrameUrl,
  cancelBrowserSessionCapture,
  getBrowserSessionCapture,
  saveBrowserSessionCapture,
  sendBrowserSessionCaptureInput,
  startBrowserSessionCapture,
  type BrowserSessionCapture,
  type VaultAuthMethod,
  type VaultRole,
} from "../api/accounts";
import { getActiveProject, type TargetProfile } from "../api/projects";
import { useFetch } from "../hooks";
import { Select } from "./Select";
import { pushErrorToast, pushSuccessToast } from "./Toast";

type CaptureAccount = {
  env: string;
  role: VaultRole;
  email: string;
  authMethod?: VaultAuthMethod;
  service?: string;
  label?: string;
};

function point(
  event: { clientX: number; clientY: number },
  image: HTMLImageElement,
): { x: number; y: number } | null {
  const rect = image.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return {
    x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
    y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
  };
}

function targetLabel(target: TargetProfile): string {
  let origin = target.webUrl;
  try {
    origin = new URL(target.webUrl).origin;
  } catch {
    // Server validates targets; this only keeps a half-saved legacy target
    // from crashing the account wizard before the server can explain it.
  }
  return `${target.name} · ${target.env} · ${origin}`;
}

function ManagedCaptureWorkspace({
  initial,
  account,
  onCreated,
  onClose,
  onCaptureActiveChange,
  onSavingChange,
}: {
  initial: BrowserSessionCapture;
  account: CaptureAccount;
  onCreated: () => void;
  onClose: () => void;
  onCaptureActiveChange: (id: string | null) => void;
  onSavingChange: (saving: boolean) => void;
}): JSX.Element {
  const [capture, setCapture] = useState(initial);
  const [revision, setRevision] = useState(1);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [label, setLabel] = useState(account.label ?? "");
  const imageRef = useRef<HTMLImageElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const saveInFlight = useRef(false);

  useEffect(() => {
    onSavingChange(busy === "save" || capture.status === "saving");
  }, [busy, capture.status, onSavingChange]);

  const update = async (): Promise<void> => {
    const current = await getBrowserSessionCapture(capture.id);
    setCapture(current.capture);
    setRevision((value) => value + 1);
  };

  useEffect(() => {
    let alive = true;
    const poll = async (): Promise<void> => {
      if (saveInFlight.current) return;
      try {
        await update();
        if (alive && !saveInFlight.current) setError(null);
      } catch (cause) {
        if (alive && !saveInFlight.current)
          setError(cause instanceof Error ? cause.message : String(cause));
      }
    };
    const interval = window.setInterval(() => void poll(), 1_000);
    return () => {
      alive = false;
      window.clearInterval(interval);
    };
  }, [capture.id]);

  const act = async (
    kind: string,
    action: () => Promise<unknown>,
  ): Promise<void> => {
    setBusy(kind);
    setError(null);
    try {
      await action();
      await update();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const sendMouse = (event: React.MouseEvent<HTMLImageElement>): void => {
    if (busy !== null || capture.status !== "waiting_for_login") return;
    const image = imageRef.current;
    if (!image) return;
    const normalized = point(event, image);
    if (!normalized) return;
    viewportRef.current?.focus();
    void act("input", () =>
      sendBrowserSessionCaptureInput(capture.id, {
        type: "mouse",
        action: "click",
        ...normalized,
      }),
    );
  };

  const sendKey = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (busy !== null || capture.status !== "waiting_for_login") return;
    if (event.key === "Tab") event.preventDefault();
    if (
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      event.key.length === 1
    ) {
      void act("input", () =>
        sendBrowserSessionCaptureInput(capture.id, {
          type: "key",
          text: event.key,
        }),
      );
      return;
    }
    void act("input", () =>
      sendBrowserSessionCaptureInput(capture.id, {
        type: "key",
        key: event.key,
      }),
    );
  };

  const sendWheel = (event: React.WheelEvent<HTMLDivElement>): void => {
    if (busy !== null || capture.status !== "waiting_for_login") return;
    const image = imageRef.current;
    if (!image) return;
    const normalized = point(event, image);
    if (!normalized) return;
    event.preventDefault();
    void act("input", () =>
      sendBrowserSessionCaptureInput(capture.id, {
        type: "scroll",
        ...normalized,
        deltaY: event.deltaY,
        deltaX: event.deltaX,
      }),
    );
  };

  const save = async (): Promise<void> => {
    if (
      saveInFlight.current ||
      busy !== null ||
      capture.status !== "waiting_for_login"
    )
      return;
    saveInFlight.current = true;
    // Notify the parent synchronously, before the request or a React re-render:
    // Escape/Back cannot turn an explicit save into an apparent cancellation.
    onSavingChange(true);
    setBusy("save");
    setError(null);
    try {
      const saved = await saveBrowserSessionCapture(capture.id, {
        confirmed: true,
        ...(name.trim() ? { name: name.trim() } : {}),
        ...(label.trim() ? { label: label.trim() } : {}),
        ...(account.service ? { service: account.service } : {}),
        ...(account.authMethod ? { authMethod: account.authMethod } : {}),
      });
      setCapture(saved.capture);
      onCaptureActiveChange(null);
      onSavingChange(false);
      pushSuccessToast(`Сессия для «${account.email}» сохранена в Vault`);
      onCreated();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      saveInFlight.current = false;
      setBusy(null);
      onSavingChange(false);
    }
  };

  const cancel = (): void => {
    // The wizard owns cancellation, including not-found dismissal and 409 errors.
    if (busy === null) onClose();
  };

  const active = capture.status === "waiting_for_login";
  const frameUrl = browserSessionCaptureFrameUrl(capture.id, revision);

  return (
    <div className="acc-wizard-stage browser-capture">
      <p className="modal__body">
        Временный чистый Chromium открыт для{" "}
        <strong>{capture.target.name}</strong>. Это не ваш обычный браузер:
        профиль, вкладки и существующие cookie не читаются. Войди вручную ниже,
        затем явно сохрани QA-сессию.
      </p>
      <p className="hint">
        Экран — последний эфемерный кадр, не видео и не артефакт прогона. Он
        исчезнет при отмене, сохранении или через 15 минут.
      </p>

      <div
        className="agent-workspace__screen agent-workspace__screen--manual browser-capture__screen"
        ref={viewportRef}
        tabIndex={active ? 0 : -1}
        onKeyDown={sendKey}
        onWheel={sendWheel}
      >
        <img
          ref={imageRef}
          src={frameUrl}
          alt="Текущий кадр временного браузера для ручного входа"
          onClick={sendMouse}
        />
      </div>
      {active && (
        <p className="hint">
          Кликни по кадру, прокручивай колесом и вводи с клавиатуры. Ввод не
          попадает в журнал панели или ИИ.
        </p>
      )}
      {capture.location && (
        <p className="hint">
          Открыто: {capture.location.origin}
          {capture.location.path}
        </p>
      )}
      {error && <div className="banner banner--error">{error}</div>}

      <div className="acc-wizard-fields-row">
        <label>
          Имя сессии
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="основная — оставь пустым"
          />
        </label>
        <label>
          Метка
          <input
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            placeholder="например: QA staging"
          />
        </label>
      </div>
      <div className="modal__actions">
        <button
          type="button"
          className="modal__btn-ghost"
          disabled={busy !== null}
          onClick={cancel}
        >
          Отменить без сохранения
        </button>
        <button
          type="button"
          disabled={!active || busy !== null}
          onClick={() => void save()}
        >
          {busy === "save"
            ? "Шифрую и сохраняю…"
            : "Я закончил вход — сохранить сессию"}
        </button>
      </div>
    </div>
  );
}

/** Browser-login path in AddSessionWizard: target is explicit and account-bound. */
export function BrowserSessionCaptureWorkspace({
  account,
  onCreated,
  onClose,
  onCaptureActiveChange,
  onSavingChange,
}: {
  account: CaptureAccount;
  onCreated: () => void;
  onClose: () => void;
  /** Parent uses this id to cancel on Escape, overlay close or back navigation. */
  onCaptureActiveChange: (id: string | null) => void;
  /** Locks wizard dismissal while an explicit Vault save is in flight. */
  onSavingChange: (saving: boolean) => void;
}): JSX.Element {
  const active = useFetch((signal) => getActiveProject(signal));
  const targets = (active.data?.project.targets ?? []).filter(
    (target) => target.env === account.env,
  );
  const [targetId, setTargetId] = useState("");
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [capture, setCapture] = useState<BrowserSessionCapture | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (targetId !== "" || targets.length === 0) return;
    const activeTarget = active.data?.target;
    setTargetId(
      activeTarget && activeTarget.env === account.env
        ? activeTarget.id
        : targets[0]!.id,
    );
  }, [account.env, active.data?.target, targetId, targets]);

  if (capture) {
    return (
      <ManagedCaptureWorkspace
        initial={capture}
        account={account}
        onCreated={onCreated}
        onClose={onClose}
        onCaptureActiveChange={onCaptureActiveChange}
        onSavingChange={onSavingChange}
      />
    );
  }

  const open = async (): Promise<void> => {
    if (!targetId) return;
    setOpening(true);
    setError(null);
    try {
      const started = await startBrowserSessionCapture({
        env: account.env,
        role: account.role,
        email: account.email,
        targetId,
      });
      if (!mounted.current) {
        // Closing/back during startup must not leave a newly opened browser alive.
        await cancelBrowserSessionCapture(started.capture.id);
        return;
      }
      setCapture(started.capture);
      onCaptureActiveChange(started.capture.id);
    } catch (cause) {
      if (mounted.current)
        setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (mounted.current) setOpening(false);
    }
  };

  return (
    <div className="acc-wizard-stage">
      <p className="modal__body">
        Откроем отдельный временный Playwright-браузер. Он стартует на выбранной
        цели проекта и не использует ваш профиль обычный браузер. Сессия попадёт
        в Vault только после вашей явной команды «сохранить».
      </p>
      {active.loading && (
        <p className="hint">Загружаю цели активного проекта…</p>
      )}
      {!active.loading && targets.length === 0 && (
        <div className="banner banner--error">
          В активном проекте нет цели с окружением «{account.env}». Сначала
          добавь её в «Проекты» или выбери QA-аккаунт для нужного окружения.
        </div>
      )}
      {targets.length > 0 && (
        <label>
          Открыть сайт для входа
          <Select
            value={targetId}
            onChange={setTargetId}
            options={targets.map((target) => ({
              value: target.id,
              label: targetLabel(target),
            }))}
            ariaLabel="Цель для управляемого входа"
          />
        </label>
      )}
      {error && <div className="banner banner--error">{error}</div>}
      <div className="modal__actions">
        <button
          type="button"
          disabled={!targetId || opening}
          onClick={() => void open()}
        >
          {opening ? "Открываю временный браузер…" : "Открыть окно входа"}
        </button>
      </div>
    </div>
  );
}
