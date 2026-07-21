/**
 * Отправка скриншота для визуальной проверки (шаг `visual_check`) на
 * control-plane.
 *
 * Сам эталон и сравнение (diff-ratio против него) считает control-plane —
 * здесь только доставка кадра. Тот же принцип, что у `postFrame` в
 * `../fixtures/screencast.ts`: fire-and-forget с таймаутом, сетевые ошибки
 * (в т.ч. 404, если эндпоинт `/visual` ещё не реализован/недоступен) НЕ
 * должны ронять или замедлять тест.
 *
 * Вынесено в отдельный модуль (а не инлайн в `registry.ts`), чтобы конфиг
 * читался чистой функцией `resolveVisualCheckEnv` — так же, как
 * `resolveScreencastEnv` — и был пригоден для юнит-тестов без браузера.
 */

/** Разобранная конфигурация отправки визуальной проверки. */
export interface VisualCheckEnv {
  /** База control-plane для отправки скриншота (пусто — шаг no-op). */
  controlUrl: string;
  /** Секрет `X-Internal-Secret` (может быть пустым, если раннер его не задал). */
  internalSecret: string;
  /** Номер прогона (`QA_RUN_SEQ`), подставляется в путь эндпоинта. */
  runSeq: string;
}

/** Таймаут одного POST со скриншотом — не даём fire-and-forget сокету зависнуть. */
const VISUAL_POST_TIMEOUT_MS = 5_000;

/**
 * Прочитать конфигурацию отправки визуальной проверки из env (по умолчанию —
 * `process.env`).
 *
 * @param env Словарь переменных окружения.
 * @returns Разобранная конфигурация: `controlUrl`/`internalSecret`/`runSeq`.
 */
export function resolveVisualCheckEnv(
  env: NodeJS.ProcessEnv = process.env,
): VisualCheckEnv {
  return {
    controlUrl: (env.QA_CONTROL_URL ?? "").trim(),
    internalSecret: (env.QA_INTERNAL_SECRET ?? "").trim(),
    runSeq: (env.QA_RUN_SEQ ?? "").trim(),
  };
}

/**
 * Отправить скриншот на control-plane для визуального сравнения с эталоном
 * (`POST /api/v1/qa/internal/runs/:runSeq/visual`). Сам эндпоинт и логику
 * сравнения реализует control-plane — здесь важна только корректная
 * доставка. Помимо базового тела `{ name, dataBase64, runSeq }` шлём также
 * `maxDiffRatio` — порог допуска диффа этого конкретного шага (control-plane
 * может использовать его как оверрайд дефолтного порога сравнения, либо
 * игнорировать как неизвестное поле).
 *
 * Fire-and-forget: ошибки сети/HTTP/таймаута и 404 (эндпоинт ещё не готов) —
 * глотаются молча, шаг `visual_check` не должен падать из-за недоступности
 * визуального сравнения на control-plane.
 *
 * @param env Конфигурация отправки (URL/секрет/номер прогона control-plane).
 * @param name Имя эталона (`visual_check.name`).
 * @param dataBase64 Скриншот в base64 (PNG).
 * @param maxDiffRatio Допустимая доля отличающихся пикселей (0..1).
 */
export async function postVisualCheck(
  env: VisualCheckEnv,
  name: string,
  dataBase64: string,
  maxDiffRatio: number,
): Promise<void> {
  try {
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (env.internalSecret !== "") {
      headers["x-internal-secret"] = env.internalSecret;
    }
    await fetch(
      `${env.controlUrl}/api/v1/qa/internal/runs/${env.runSeq}/visual`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name,
          dataBase64,
          runSeq: env.runSeq,
          maxDiffRatio,
        }),
        signal: AbortSignal.timeout(VISUAL_POST_TIMEOUT_MS),
      },
    );
  } catch {
    // Фикстура/шаг НИКОГДА не роняет тест: сетевые ошибки, 404 и таймаут игнорируются.
  }
}
