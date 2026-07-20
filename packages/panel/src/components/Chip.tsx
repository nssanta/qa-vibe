import type { ReactNode } from "react";

/** Маленький чип-тег (для requires/platforms/tags). */
export function Chip({ children, tone = "default" }: { children: ReactNode; tone?: "default" | "muted" }): JSX.Element {
  return <span className={`chip ${tone === "muted" ? "chip--muted" : ""}`}>{children}</span>;
}

/** Русская подпись типа сценария (custom → «свой», прочие — как есть). */
const KIND_LABEL: Record<string, string> = { custom: "свой" };

/** Цветной бейдж типа сценария (auto/semi/manual/custom). */
export function KindBadge({ kind }: { kind: "auto" | "semi" | "manual" | "custom" }): JSX.Element {
  return <span className={`kind-badge kind-badge--${kind}`}>{KIND_LABEL[kind] ?? kind}</span>;
}
