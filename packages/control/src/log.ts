/**
 * Структурный JSON-логгер (конвенция tools-service: без внешних библиотек).
 */
type Level = "debug" | "info" | "warn" | "error";

function emit(
  level: Level,
  msg: string,
  extra?: Record<string, unknown>,
): void {
  // eslint-disable-next-line no-console
  console.log(
    JSON.stringify({
      level,
      service: "qa-control",
      ts: new Date().toISOString(),
      msg,
      ...extra,
    }),
  );
}

export const log = {
  debug: (msg: string, extra?: Record<string, unknown>): void =>
    emit("debug", msg, extra),
  info: (msg: string, extra?: Record<string, unknown>): void =>
    emit("info", msg, extra),
  warn: (msg: string, extra?: Record<string, unknown>): void =>
    emit("warn", msg, extra),
  error: (msg: string, extra?: Record<string, unknown>): void =>
    emit("error", msg, extra),
};
