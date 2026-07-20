import { useEffect, useRef, useState } from "react";

/**
 * Стилизованный модал подтверждения (арт-дирекция «Фосфор») ВМЕСТО нативного
 * window.confirm — у того чужеродная браузерная кнопка, ломающая характер.
 *
 * Использование императивное, как у тостов: `const ok = await confirmDialog({…})`.
 * Пул запросов живёт в модульном состоянии (простая pub/sub-шина), ConfirmHost
 * монтируется один раз в корне (App.tsx) и рисует текущий запрос.
 *
 * Поведение: оверлей + панель augmented-ui, кнопки «Отмена»/«Подтвердить»,
 * Esc и клик-вне = отмена, фокус-трап (Tab не выходит за пределы модала),
 * авто-фокус на кнопке подтверждения. Уважает prefers-reduced-motion (CSS).
 */

/** Параметры одного запроса подтверждения. */
export interface ConfirmOptions {
  /** Заголовок модала (короткий вопрос). */
  title: string;
  /** Тело — пояснение последствий (одна-две строки). */
  message: string;
  /** Подпись кнопки подтверждения (по умолчанию «Подтвердить»). */
  confirmLabel?: string;
  /** Подпись кнопки отмены (по умолчанию «Отмена»). */
  cancelLabel?: string;
  /** Опасное действие (архив/удаление) — кнопка подтверждения красная. */
  danger?: boolean;
}

/** Внутреннее представление активного запроса (опции + resolve промиса). */
interface ConfirmRequest extends ConfirmOptions {
  id: number;
  resolve: (ok: boolean) => void;
}

let nextId = 1;
let current: ConfirmRequest | null = null;
const listeners = new Set<(req: ConfirmRequest | null) => void>();

function emit(): void {
  for (const l of listeners) l(current);
}

/**
 * Показать модал подтверждения и дождаться выбора пользователя.
 *
 * @param opts Параметры модала (заголовок/текст/подписи/опасность).
 * @returns Промис: true — подтвердил, false — отменил (Esc/клик-вне/кнопка).
 */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    // Если один модал уже открыт — отменяем его, показываем новый (не копим стек).
    if (current !== null) current.resolve(false);
    current = { ...opts, id: nextId++, resolve };
    emit();
  });
}

function settle(ok: boolean): void {
  if (current === null) return;
  current.resolve(ok);
  current = null;
  emit();
}

/** Хост модала — монтируется один раз в корне приложения (App.tsx). */
export function ConfirmHost(): JSX.Element | null {
  const [req, setReq] = useState<ConfirmRequest | null>(current);
  const panelRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    listeners.add(setReq);
    return () => {
      listeners.delete(setReq);
    };
  }, []);

  // Авто-фокус на кнопке подтверждения при открытии.
  useEffect(() => {
    if (req !== null) confirmRef.current?.focus();
  }, [req]);

  // Esc = отмена; Tab — фокус-трап внутри модала.
  useEffect(() => {
    if (req === null) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        settle(false);
        return;
      }
      if (e.key !== "Tab") return;
      const panel = panelRef.current;
      if (panel === null) return;
      const focusable = panel.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement;
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [req]);

  if (req === null) return null;

  return (
    <div
      className="modal-scrim"
      onMouseDown={(e) => {
        // Клик именно по подложке (не по панели) = отмена.
        if (e.target === e.currentTarget) settle(false);
      }}
    >
      <div
        ref={panelRef}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        data-augmented-ui="tl-clip br-clip border"
      >
        <div className="modal__title" id="confirm-title">
          {req.title}
        </div>
        <p className="modal__body">{req.message}</p>
        <div className="modal__actions">
          <button type="button" className="modal__btn-ghost" onClick={() => settle(false)}>
            {req.cancelLabel ?? "Отмена"}
          </button>
          <button
            ref={confirmRef}
            type="button"
            className={req.danger === true ? "modal__btn-danger" : undefined}
            onClick={() => settle(true)}
          >
            {req.confirmLabel ?? "Подтвердить"}
          </button>
        </div>
      </div>
    </div>
  );
}
