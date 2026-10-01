import type { ProjectDoc, TargetProfile } from "./api/projects";
import { targetHost } from "./constants";

/**
 * Показ «цели» и полей сессии — вынесено из платформы (#47): панель работает
 * с ЛЮБЫМ активным проектом (`ProjectDoc`), у каждого свои сайты/куки
 * (`TargetProfile`). Ничего здесь не привязано к конкретному продукту —
 * реальные значения берутся из целей активного проекта; нейтральный фолбэк
 * (`targetHost` из `constants.ts`) используется, только если проекты
 * недоступны (эндпоинт не смонтирован / нет подходящей цели / пустые поля).
 */

/** Короткий адрес из webUrl (без протокола и хвостового слэша). */
export function hostFromWebUrl(webUrl: string): string {
  return webUrl
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
}

/** Select only an exact target of this project/env; never fall back across environments. */
function resolveTargetForEnv(
  project: ProjectDoc | null,
  activeTarget: TargetProfile | null,
  env: string,
): TargetProfile | null {
  if (project === null) return null;
  const matches = project.targets.filter((target) => target.env === env);
  const exact = matches.find((target) => target.id === activeTarget?.id);
  return exact ?? (matches.length === 1 ? matches[0]! : null);
}

/**
 * Адрес «цели» прогона для показа: берём webUrl подходящей цели АКТИВНОГО
 * ПРОЕКТА (см. `resolveTargetForEnv`). Фолбэк на статичный `targetHost(env)`
 * (нейтральный — см. `constants.ts`), если проекты недоступны, у подходящей
 * цели пуст webUrl, либо цели вовсе нет.
 *
 * @param project Активный проект (или null).
 * @param activeTarget Активная цель проекта (или null).
 * @param env Окружение, для которого нужен адрес.
 * @return Готовая к показу строка адреса цели.
 */
export function resolveTargetHost(
  project: ProjectDoc | null,
  activeTarget: TargetProfile | null,
  env: string,
): string {
  const target = resolveTargetForEnv(project, activeTarget, env);
  if (
    target !== null &&
    typeof target.webUrl === "string" &&
    target.webUrl.trim() !== ""
  ) {
    return hostFromWebUrl(target.webUrl);
  }
  return targetHost(env);
}

/** Дефолты полей куки сессии для мастера «Добавить сессию» (см. AddSessionWizard). */
export interface SessionCookieDefaults {
  /** Имя куки сессии. */
  name: string;
  /** Exact cookie domain; empty when no unambiguous matching target exists. */
  domain: string;
}

/** Default to the exact target host; broader cookie domains require explicit configuration. */
export function defaultSessionCookie(
  project: ProjectDoc | null,
  activeTarget: TargetProfile | null,
  env: string,
): SessionCookieDefaults {
  const target = resolveTargetForEnv(project, activeTarget, env);

  const rawName = target?.sessionCookieName?.trim();
  const name = rawName !== undefined && rawName !== "" ? rawName : "session";

  const rawDomain = target?.sessionCookieDomain?.trim();
  if (rawDomain !== undefined && rawDomain !== "") {
    return {
      name,
      domain: rawDomain,
    };
  }

  const webUrl = target?.webUrl?.trim();
  if (webUrl !== undefined && webUrl !== "") {
    try {
      return { name, domain: new URL(webUrl).hostname };
    } catch {
      return { name, domain: "" };
    }
  }

  return { name, domain: "" };
}
