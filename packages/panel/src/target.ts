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

/**
 * Подходящая цель активного проекта под конкретный env: сначала ищем цель
 * проекта с совпадающим `env`, иначе берём активную цель проекта (какой бы env
 * у неё ни был) — так же, как определяется «цель» в лончбаре дашборда.
 *
 * @param project Активный проект (или null, если проекты недоступны).
 * @param activeTarget Активная цель проекта (или null).
 * @param env Нужное окружение (env формы/аккаунта/прогона).
 * @return Подходящая цель или null, если проект недоступен/у него нет целей.
 */
function resolveTargetForEnv(
  project: ProjectDoc | null,
  activeTarget: TargetProfile | null,
  env: string,
): TargetProfile | null {
  if (project === null) return null;
  const byEnv = project.targets.find((t) => t.env === env);
  if (byEnv !== undefined) return byEnv;
  return activeTarget;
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

/**
 * Родительский (регистрируемый) домен хоста — если хост похож на
 * «поддомен.домен.zone» (3+ метки), отбрасываем первую метку (поддомен):
 * куки сессии почти всегда ставятся на родительский домен, общий для
 * web-/api-поддоменов. Хосты покороче (`example.com`, `localhost`, IP) не
 * трогаем — резать нечего.
 */
function parentDomain(host: string): string {
  const parts = host.split(".");
  return parts.length > 2 ? parts.slice(1).join(".") : host;
}

/** Дефолты полей куки сессии для мастера «Добавить сессию» (см. AddSessionWizard). */
export interface SessionCookieDefaults {
  /** Имя куки сессии. */
  name: string;
  /** Домен куки (с ведущей точкой). */
  domain: string;
}

/**
 * Дефолты имени/домена куки сессии под env — из `sessionCookieName`/
 * `sessionCookieDomain` подходящей цели активного проекта (см.
 * `resolveTargetForEnv`). Если у цели явно не задан домен куки, оцениваем его
 * от `webUrl` (родительский домен, см. `parentDomain`). Если проекта/цели нет
 * вовсе или у неё пуст и `webUrl` — нейтральный плейсхолдер (не привязан к
 * продукту), а не значение под конкретный сайт.
 *
 * @param project Активный проект (или null).
 * @param activeTarget Активная цель проекта (или null).
 * @param env Окружение аккаунта, под который создаётся сессия.
 * @return Имя и домен куки для полей формы (остаются редактируемыми).
 */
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
      domain: rawDomain.startsWith(".") ? rawDomain : `.${rawDomain}`,
    };
  }

  const webUrl = target?.webUrl?.trim();
  if (webUrl !== undefined && webUrl !== "") {
    const host = hostFromWebUrl(webUrl).replace(/:\d+$/, "");
    return { name, domain: `.${parentDomain(host)}` };
  }

  return { name, domain: ".example.com" };
}
