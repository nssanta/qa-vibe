import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Конфигурация Vite для панели QA.
 *
 * В dev-режиме панель раздаётся отдельным Vite-сервером и проксирует
 * `/api` и `/artifacts` на control-plane (по умолчанию http://127.0.0.1:8091).
 * В проде панель собирается статикой и раздаётся самим control-plane —
 * там прокси не нужен, запросы идут same-origin.
 */
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8091",
        changeOrigin: true,
      },
      "/artifacts": {
        target: "http://127.0.0.1:8091",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: true,
  },
});
