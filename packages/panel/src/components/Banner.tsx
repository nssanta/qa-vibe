import type { ReactNode } from "react";
import { ApiError, ApiUnavailableError } from "../api";

/** Тип баннера — влияет на цвет. */
type BannerKind = "error" | "info";

/** Простой цветной баннер сообщения. */
export function Banner({
  kind,
  children,
}: {
  kind: BannerKind;
  children: ReactNode;
}): JSX.Element {
  return (
    <div
      className={`banner banner--${kind}`}
      role={kind === "error" ? "alert" : "status"}
    >
      {children}
    </div>
  );
}

/**
 * Баннер ошибки API. Если ошибка сети/недоступности control-plane —
 * показывает единый текст «control-plane недоступен», иначе — сообщение
 * из ответа сервера.
 */
export function ApiErrorBanner({ error }: { error: unknown }): JSX.Element {
  if (error instanceof ApiUnavailableError) {
    return (
      <Banner kind="error">
        Control-plane недоступен. Проверьте, что сервис запущен.
      </Banner>
    );
  }
  if (error instanceof ApiError) {
    return (
      <Banner kind="error">
        Ошибка API ({error.status}): {error.message}
      </Banner>
    );
  }
  return <Banner kind="error">Неизвестная ошибка: {String(error)}</Banner>;
}

/** Пустое состояние — сообщение по центру блока. */
export function EmptyState({ children }: { children: ReactNode }): JSX.Element {
  return <div className="empty-state">{children}</div>;
}
