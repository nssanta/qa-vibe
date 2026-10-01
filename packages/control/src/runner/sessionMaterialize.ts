import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { VaultRole } from "../store/types.js";

/**
 * Материализация авторизованной сессии из vault во временный storageState-файл
 * прогона. Вынесено из runner.ts для юнит-тестируемости (принимает минимальный
 * интерфейс источника сессий, не весь Vault).
 */

/** Минимальный интерфейс источника сессий (подмножество Vault). */
export interface SessionSource {
  /**
   * Расшифрованный storageState для env+role (опционально сужается по email
   * конкретного аккаунта, имени именованной сессии и/или id ПРОЕКТА прогона —
   * см. {@link materializeSession}) или null, если валидной сессии нет.
   */
  getSession(
    env: string,
    role: VaultRole,
    email?: string,
    name?: string,
    projectId?: string,
  ): Promise<string | null>;
}

/** Материализованная сессия: путь к временному файлу + очистка. */
export interface MaterializedSession {
  /** Путь к временному storageState-файлу (во временном подкаталоге os.tmpdir()). */
  path: string;
  /** Удаляет временный подкаталог целиком (идемпотентно, force). */
  cleanup: () => Promise<void>;
}

/**
 * Достаёт сессию из источника (vault) и пишет её во ВРЕМЕННЫЙ storageState-файл
 * в уникальном подкаталоге `os.tmpdir()`.
 *
 * Важно: файл кладётся ВНЕ каталога артефактов прогона (тот раздаётся статикой
 * по `/artifacts`) — расшифрованный storageState не должен утечь по HTTP.
 * Временный файл именуется по роли; вызывающий ОБЯЗАН вызвать `cleanup()` после
 * прогона (в т.ч. при ошибке), чтобы не оставлять расшифрованный storageState на
 * диске. `cleanup()` удаляет весь временный подкаталог (идемпотентно, force).
 *
 * @param source Источник сессий (обычно Vault).
 * @param env    Окружение прогона.
 * @param role   Роль аккаунта (user|admin).
 * @param email  Email выбранного аккаунта (опционально); непустой сужает поиск
 *               сессии до этого аккаунта (см. Vault.getSession).
 * @param name   Имя именованной сессии аккаунта (опционально); задано (в т.ч.
 *               "") — сужает поиск до конкретной именованной сессии.
 * @param projectId Id ПРОЕКТА ПРОГОНА (задача #18, КРИТИЧНАЯ точка стыка —
 *               см. `RunDoc.projectId`, `runner/runner.ts` `resolveSessionState`).
 *               Не задан ⇒ БЕЗ скоупа по проекту (буквально прежнее поведение,
 *               см. `Vault.getSession`) — легаси-прогоны (заведённые до
 *               «Проектов», без `RunDoc.projectId`) резолвят сессию как раньше.
 *               Задан ⇒ сужает поиск до сессий ИМЕННО этого проекта (легаси
 *               vault-доки без `projectId` — под ДЕФОЛТНЫМ, см.
 *               store/projects.ts) — НАМЕРЕННО скоуп ПО ПРОЕКТУ ПРОГОНА, а не
 *               по текущему активному проекту панели: он мог разойтись с ним к
 *               моменту фактического исполнения (прогон в очереди/параллельно
 *               с переключением активного проекта).
 * @returns Материализованная сессия или null, если валидной сессии в vault нет.
 */
export async function materializeSession(
  source: SessionSource,
  env: string,
  role: VaultRole,
  email?: string,
  name?: string,
  projectId?: string,
): Promise<MaterializedSession | null> {
  const json = await source.getSession(env, role, email, name, projectId);
  if (json === null || json === "") return null;
  // Уникальный подкаталог во временном каталоге ОС (ВНЕ artifactsDir).
  const tmpRoot = await mkdtemp(join(tmpdir(), "qa-session-"));
  const path = join(tmpRoot, `session-${role}.json`);
  await writeFile(path, json, "utf8");
  return {
    path,
    cleanup: async (): Promise<void> => {
      // Удаляем весь временный подкаталог целиком (идемпотентно, force).
      await rm(tmpRoot, { recursive: true, force: true });
    },
  };
}

/** Explicitly overwrite ambient account state for both selected and guest runs. */
export function sessionStorageEnv(path: string | null): Record<string, string> {
  return { QA_AUTH_STORAGE_STATE: path ?? "" };
}
