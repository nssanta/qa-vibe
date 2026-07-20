import { createHash, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

/**
 * Middleware проверки внутреннего секрета (заголовок `X-Internal-Secret`,
 * фолбэк `X-Service-Token`). Сравнение constant-time (sha256 + timingSafeEqual),
 * как в tools-service. Пустой секрет (dev) отключает проверку.
 *
 * @param secret Ожидаемый секрет из конфигурации.
 * @returns Express-middleware.
 */
export function internalAuth(secret: string) {
  const expected = createHash("sha256").update(secret).digest();
  return (req: Request, res: Response, next: NextFunction): void => {
    if (secret === "") {
      next();
      return;
    }
    // Токен допускается и query-параметром (?token=…): браузерная навигация
    // (открытие HTML-отчёта в новой вкладке) не умеет проставлять заголовки.
    const presented =
      req.header("x-internal-secret") ??
      req.header("x-service-token") ??
      (typeof req.query.token === "string" ? req.query.token : "");
    const actual = createHash("sha256").update(presented).digest();
    if (presented !== "" && timingSafeEqual(expected, actual)) {
      next();
      return;
    }
    res.status(401).json({ error: "unauthorized" });
  };
}
