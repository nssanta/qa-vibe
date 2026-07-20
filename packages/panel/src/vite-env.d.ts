/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Базовый URL REST API control-plane (по умолчанию /api/v1/qa — same-origin). */
  readonly VITE_QA_API_URL?: string;
  /** Внутренний секрет для заголовка X-Internal-Secret (только для dev). */
  readonly VITE_QA_API_SECRET?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
