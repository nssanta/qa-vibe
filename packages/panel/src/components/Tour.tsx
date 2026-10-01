import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";

/** Один шаг тура: селектор цели (data-tour) + текст коачмарки. */
interface TourStep {
  target: string;
  title: string;
  text: string;
}

/**
 * Шаги онбординг-тура. Цели помечены атрибутом data-tour в разметке
 * (Dashboard/Sidebar). Порядок = порядок показа.
 */
const STEPS: TourStep[] = [
  {
    target: '[data-tour="suites"]',
    title: "1 · Что проверяем",
    text: "Выбери, что запустить. Для регулярной приёмки выбери «Обычный запуск»: он исключает известные product-gap и тяжёлые временные файлы. Один клик выбирает набор.",
  },
  {
    target: '[data-tour="env"]',
    title: "2 · На каком сайте",
    text: "Выбери цель проекта — конкретный адрес сайта. Для live-цели перед запуском платформа отдельно попросит подтверждение.",
  },
  {
    target: '[data-tour="launch"]',
    title: "3 · Запуск",
    text: "Жми «Запустить» — прогон встанет в очередь и появится в блоках «Сейчас»/«Журнал» ниже. Перед кнопкой видны набор, цель и адрес.",
  },
  {
    target: '[data-tour="create"]',
    title: "4 · Свой тест",
    text: "«➕ Новый тест» — собери свой тест словами: опиши по-русски, что проверить, ИИ разложит на шаги. Готовый тест появится в «Библиотеке тестов» во вкладке «Мои тесты».",
  },
  {
    target: '[data-tour="runs"]',
    title: "5 · Журнал",
    text: "«Сейчас» — что выполняется прямо сейчас, «Журнал» — лента всех прогонов. Клик по прогону — деталка с логом каждого теста, медиа и ИИ-диагнозом падения.",
  },
  {
    target: '[data-tour="nav"]',
    title: "6 · Разделы",
    text: "Новый тест — мастер создания. Шаблоны тестов — стартовые примеры. Тесты проекта — рабочая библиотека и точечный запуск. Тренды — статистика pass-rate. HITL — когда тесту нужен человек.",
  },
  {
    target: '[data-tour="theme"]',
    title: "7 · Тема",
    text: "Вид под себя: 6 фосфорных тем терминала + строгая тёмная. Выбор запоминается.",
  },
];

const POP_W = 340;
const RING = 6;

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

/**
 * Онбординг-тур: приветствие + коачмарки с подсветкой элементов. Реализация своя
 * и лёгкая (position: fixed + getBoundingClientRect), без внешних зависимостей.
 * Уважает prefers-reduced-motion (переходы гасятся в CSS).
 *
 * @param open Показывать ли тур.
 * @param onClose Закрыть тур (done=true — отметить пройденным в localStorage).
 */
export function Tour({
  open,
  onClose,
}: {
  open: boolean;
  onClose: (done: boolean) => void;
}): JSX.Element | null {
  // -1 = экран приветствия, 0..N-1 = шаги коачмарок.
  const [step, setStep] = useState(-1);
  const [rect, setRect] = useState<Rect | null>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open) return;
    previousFocus.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    return () => {
      const target = previousFocus.current?.isConnected
        ? previousFocus.current
        : document.getElementById("main-content");
      target?.focus({ preventScroll: true });
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() =>
      document
        .querySelector<HTMLButtonElement>(".tour button:not(:disabled)")
        ?.focus({ preventScroll: true }),
    );
    return () => cancelAnimationFrame(frame);
  }, [open, step]);

  // При каждом открытии начинаем с приветствия.
  useEffect(() => {
    if (open) setStep(-1);
  }, [open]);

  const measure = useCallback(() => {
    if (step < 0) {
      setRect(null);
      return;
    }
    const el = document.querySelector(STEPS[step]!.target);
    if (el === null || el.getClientRects().length === 0) {
      setRect(null);
      return;
    }
    const r = el.getBoundingClientRect();
    setRect({ top: r.top, left: r.left, width: r.width, height: r.height });
  }, [step]);

  // Прокрутить цель в вид и измерить (после смены шага).
  useEffect(() => {
    if (!open || step < 0) return;
    const el = document.querySelector(STEPS[step]!.target);
    if (el !== null) el.scrollIntoView({ block: "center", behavior: "smooth" });
    const id = window.setTimeout(measure, 260);
    return () => window.clearTimeout(id);
  }, [open, step, measure]);

  // Переизмерять при ресайзе/скролле, пока тур открыт.
  useLayoutEffect(() => {
    if (!open) return;
    const onMove = (): void => measure();
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
  }, [open, measure]);

  // Esc закрывает тур.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose(true);
      if (e.key === "Tab") {
        const buttons = Array.from(
          document.querySelectorAll<HTMLButtonElement>(
            ".tour button:not(:disabled)",
          ),
        );
        const first = buttons[0];
        const last = buttons[buttons.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const finish = (): void => onClose(true);
  const next = (): void => {
    if (step >= STEPS.length - 1) finish();
    else setStep(step + 1);
  };
  const back = (): void => setStep((s) => Math.max(-1, s - 1));

  // ── Экран приветствия ──────────────────────────────────────────────────────
  if (step < 0) {
    return (
      <div
        className="tour"
        role="dialog"
        aria-modal="true"
        aria-label="Приветствие"
      >
        <div className="tour__scrim" />
        <div
          className="tour__welcome panel-block"
          data-augmented-ui="tl-clip br-clip border"
        >
          <div className="tour__welcome-glyph">▮▮▮▯▯</div>
          <h2 className="tour__welcome-title">
            QA Vibe — рабочее пространство тестирования
          </h2>
          <p className="tour__welcome-text">
            Здесь запускают проверки продукта (веб, админка, Telegram) и
            разбирают результаты. Показать за минуту, как всё устроено?
          </p>
          <div className="tour__welcome-actions">
            <button
              type="button"
              className="tour__btn tour__btn--primary"
              onClick={() => setStep(0)}
            >
              ▸ Показать как (1 мин)
            </button>
            <button
              type="button"
              className="tour__btn tour__btn--ghost"
              onClick={finish}
            >
              Пропустить
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── Коачмарка шага ─────────────────────────────────────────────────────────
  // Позиция тултипа: под целью, если влезает; иначе над ней. Горизонталь — клампим.
  const popWidth = Math.min(POP_W, window.innerWidth - 32);
  let popTop = 0;
  let popLeft = 0;
  let holeStyle: CSSProperties | undefined;
  if (rect !== null) {
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const below = rect.top + rect.height + 16;
    const placeBelow = below + 180 < vh;
    popTop = placeBelow
      ? rect.top + rect.height + 16
      : Math.max(16, rect.top - 176);
    popLeft = Math.min(Math.max(16, rect.left), vw - popWidth - 16);
    holeStyle = {
      top: rect.top - RING,
      left: rect.left - RING,
      width: rect.width + RING * 2,
      height: rect.height + RING * 2,
    };
  }

  const s = STEPS[step]!;
  // Цель не найдена (напр. ушли со страницы) — не бросаем тултип в угол,
  // а показываем его по центру поверх затемнения.
  const centered = rect === null;
  const popStyle: CSSProperties = centered
    ? {
        top: "50%",
        left: "50%",
        transform: "translate(-50%, -50%)",
        width: popWidth,
      }
    : { top: popTop, left: popLeft, width: popWidth };
  return (
    <div className="tour" role="dialog" aria-modal="true" aria-label={s.title}>
      {rect !== null ? (
        <div className="tour__hole" style={holeStyle} />
      ) : (
        <div className="tour__scrim" />
      )}
      <div
        className="tour__pop panel-block"
        data-augmented-ui="tl-clip br-clip border"
        style={popStyle}
      >
        <div className="tour__pop-step">
          шаг {step + 1} / {STEPS.length}
        </div>
        <div className="tour__pop-title">{s.title}</div>
        <p className="tour__pop-text">{s.text}</p>
        <div className="tour__pop-actions">
          <button
            type="button"
            className="tour__btn tour__btn--ghost"
            onClick={finish}
          >
            Пропустить
          </button>
          <div className="tour__pop-nav">
            <button
              type="button"
              className="tour__btn tour__btn--ghost"
              onClick={back}
              disabled={step === 0}
            >
              Назад
            </button>
            <button
              type="button"
              className="tour__btn tour__btn--primary"
              onClick={next}
            >
              {step >= STEPS.length - 1 ? "Готово" : "Дальше"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
