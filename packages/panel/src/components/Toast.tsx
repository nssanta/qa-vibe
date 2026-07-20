import { useEffect, useState } from "react";

/** Один тост. */
interface ToastItem {
  id: number;
  kind: "error" | "success";
  text: string;
  /** Клик по тосту — например, переход в деталку прогона по ссылке "Прогон #N". */
  onClick?: () => void;
}

let nextId = 1;
let items: ToastItem[] = [];
const listeners = new Set<(items: ToastItem[]) => void>();

function emit(): void {
  for (const l of listeners) l(items);
}

/** Показать тост-ошибку (пропадает автоматически через 6с). */
export function pushErrorToast(text: string, onClick?: () => void): void {
  const id = nextId++;
  items = [...items, { id, kind: "error", text, onClick }];
  emit();
  setTimeout(() => dismiss(id), 6000);
}

/**
 * Показать тост об успехе (пропадает автоматически через 3с).
 *
 * @param onClick Если задан — тост кликабелен (напр. "Прогон #N — открыть →"),
 *   клик выполняет переход и закрывает тост.
 */
export function pushSuccessToast(text: string, onClick?: () => void): void {
  const id = nextId++;
  items = [...items, { id, kind: "success", text, onClick }];
  emit();
  setTimeout(() => dismiss(id), 3000);
}

function dismiss(id: number): void {
  items = items.filter((i) => i.id !== id);
  emit();
}

/**
 * Хост тостов — монтируется один раз в корне приложения (App.tsx).
 * Сам пул тостов живёт в модульном состоянии (простая pub/sub-шина),
 * чтобы вызывать `pushErrorToast`/`pushSuccessToast` из любого места
 * (обработчики мутаций в sections/*) без контекста и проп-дриллинга.
 */
export function ToastHost(): JSX.Element {
  const [list, setList] = useState<ToastItem[]>(items);

  useEffect(() => {
    listeners.add(setList);
    return () => {
      listeners.delete(setList);
    };
  }, []);

  return (
    <div className="toast-host">
      {list.map((t) => (
        <div
          key={t.id}
          className={`toast toast--${t.kind} ${t.onClick !== undefined ? "toast--link" : ""}`}
          onClick={() => {
            t.onClick?.();
            dismiss(t.id);
          }}
        >
          {t.text}
        </div>
      ))}
    </div>
  );
}
