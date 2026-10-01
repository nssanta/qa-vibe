import type { Express } from "express";
import type { Server } from "node:http";

/** Express 5 reports bind errors through its callback; never treat one as ready. */
export function listenHttp(
  app: Express,
  port: number,
  host: string,
): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host, (error?: Error) => {
      server.removeListener("error", reject);
      if (error) reject(error);
      else resolve(server);
    });
    // Also covers errors emitted directly by the underlying Node HTTP server.
    server.once("error", reject);
  });
}
