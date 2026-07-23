import { useEffect, useRef, useState, type ReactNode } from "react";
import { TARGET_HOST } from "../constants";
import { takeHelpSoonIntent } from "../hooks";
import {
  IconAccounts,
  IconAgent,
  IconBlueTeam,
  IconCopy,
  IconDashboard,
  IconGallery,
  IconPalette,
  IconRedTeam,
  IconSun,
  IconTrends,
} from "../components/icons";

/* Справка-«комикс»: минимум слов, максимум наглядности. Все иллюстрации —
   инлайновый SVG (панель самодостаточна, CSP строгий: внешних файлов нет).
   Штрих — currentColor, поэтому картинки живут во всех 7 темах. */

const svgBase = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

/** 1 · Открыть стенд — окно браузера с терминальным приглашением. */
function ArtStand(): JSX.Element {
  return (
    <svg viewBox="0 0 72 48" {...svgBase} className="help-art__svg" aria-hidden="true">
      <rect x="6" y="7" width="60" height="36" rx="3" />
      <path d="M6 15h60" />
      <circle cx="12" cy="11" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="17" cy="11" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="22" cy="11" r="1.2" fill="currentColor" stroke="none" />
      <path d="M13 24l4 3-4 3" />
      <path d="M21 30h10" />
      <path d="M13 36h34" opacity="0.5" />
    </svg>
  );
}

/** 2 · Выбрать набор — стопка карточек, одна выбрана галочкой. */
function ArtSuite(): JSX.Element {
  return (
    <svg viewBox="0 0 72 48" {...svgBase} className="help-art__svg" aria-hidden="true">
      <rect x="9" y="9" width="28" height="14" rx="2" />
      <rect x="9" y="27" width="28" height="14" rx="2" />
      <rect x="41" y="9" width="22" height="32" rx="2" className="help-art__hl" />
      <path d="M14 16h16M14 34h12" opacity="0.6" />
      <path d="M47 24l4 4 8-9" className="help-art__hl" strokeWidth="2" />
    </svg>
  );
}

/** 3 · Запустить — кнопка «play» с сигналом запуска. */
function ArtRun(): JSX.Element {
  return (
    <svg viewBox="0 0 72 48" {...svgBase} className="help-art__svg" aria-hidden="true">
      <circle cx="28" cy="24" r="15" />
      <path d="M24 17l11 7-11 7z" fill="currentColor" stroke="none" className="help-art__hl" />
      <path d="M49 16c4 3 4 13 0 16" opacity="0.55" />
      <path d="M55 12c6 5 6 19 0 24" opacity="0.35" />
    </svg>
  );
}

/** 4 · Смотреть ход — сегментный прогресс-бар + бегущая строка лога. */
function ArtProgress(): JSX.Element {
  return (
    <svg viewBox="0 0 72 48" {...svgBase} className="help-art__svg" aria-hidden="true">
      <rect x="8" y="12" width="8" height="9" rx="1" className="help-art__hl" fill="currentColor" stroke="none" />
      <rect x="19" y="12" width="8" height="9" rx="1" className="help-art__hl" fill="currentColor" stroke="none" />
      <rect x="30" y="12" width="8" height="9" rx="1" opacity="0.4" />
      <rect x="41" y="12" width="8" height="9" rx="1" opacity="0.4" />
      <rect x="52" y="12" width="8" height="9" rx="1" opacity="0.4" />
      <path d="M8 30h20M8 36h34M8 42h26" opacity="0.55" />
    </svg>
  );
}

/** 5 · Разобрать падение — лупа над «крестиком»-ошибкой. */
function ArtDiagnose(): JSX.Element {
  return (
    <svg viewBox="0 0 72 48" {...svgBase} className="help-art__svg" aria-hidden="true">
      <rect x="10" y="8" width="34" height="32" rx="3" />
      <path d="M18 18l8 8M26 18l-8 8" className="help-art__err" strokeWidth="2" />
      <path d="M18 33h14" opacity="0.5" />
      <circle cx="48" cy="30" r="9" />
      <path d="M55 37l7 7" strokeWidth="2" />
    </svg>
  );
}

/** 6 · Создать свой тест с ИИ — реплика чата → «волшебная палочка» шагов. */
function ArtCreate(): JSX.Element {
  return (
    <svg viewBox="0 0 72 48" {...svgBase} className="help-art__svg" aria-hidden="true">
      <path d="M8 12h26a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H18l-6 5v-5h-4a3 3 0 0 1-3-3v-9a3 3 0 0 1 3-3z" />
      <path d="M12 18h18M12 22h12" opacity="0.6" />
      <path d="M46 34l14-14" className="help-art__hl" strokeWidth="2" />
      <path d="M58 16l2 4 4 2-4 2-2 4-2-4-4-2 4-2z" className="help-art__hl" fill="currentColor" stroke="none" />
      <path d="M44 30l1.4 2.6L48 34l-2.6 1.4L44 38l-1.4-2.6L40 34l2.6-1.4z" opacity="0.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Один шаг «комикса»: номер + иллюстрация + короткий заголовок и одна строка. */
function StepCard({
  n,
  art,
  title,
  children,
}: {
  n: number;
  art: ReactNode;
  title: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className="help-step" data-augmented-ui="tl-clip br-clip border">
      <div className="help-step__num">{String(n).padStart(2, "0")}</div>
      <div className="help-art">{art}</div>
      <div className="help-step__title">{title}</div>
      <p className="help-step__text">{children}</p>
    </div>
  );
}

/* ── Мини-иконки словаря (24×24, штрих currentColor) ──────────────────────── */

function GlyphScenario(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" {...svgBase} aria-hidden="true">
      <rect x="4" y="3" width="16" height="18" rx="2" />
      <path d="M8 9l2 2 3-4" />
      <path d="M8 16h8" opacity="0.6" />
    </svg>
  );
}
function GlyphSuite(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" {...svgBase} aria-hidden="true">
      <rect x="3" y="4" width="18" height="5" rx="1.5" />
      <rect x="3" y="11" width="18" height="5" rx="1.5" />
      <rect x="3" y="18" width="12" height="3" rx="1.5" opacity="0.6" />
    </svg>
  );
}
function GlyphRun(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" {...svgBase} aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M10 8l6 4-6 4z" fill="currentColor" stroke="none" />
    </svg>
  );
}
function GlyphEnv(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" {...svgBase} aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" opacity="0.7" />
    </svg>
  );
}
function GlyphPlatforms(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" {...svgBase} aria-hidden="true">
      <rect x="3" y="5" width="13" height="9" rx="1.5" />
      <rect x="15" y="10" width="6" height="9" rx="1.5" />
    </svg>
  );
}
function GlyphQuarantine(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" {...svgBase} aria-hidden="true">
      <path d="M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7z" />
      <path d="M12 8v4M12 15h.01" strokeWidth="2" />
    </svg>
  );
}
function GlyphFlaky(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" {...svgBase} aria-hidden="true">
      <path d="M4 15c3-8 6 4 8-2s5 6 8-2" />
      <path d="M4 20h16" opacity="0.5" />
    </svg>
  );
}
function GlyphHitl(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" {...svgBase} aria-hidden="true">
      <circle cx="12" cy="7" r="3" />
      <path d="M5 20c0-4 3-6 7-6s7 2 7 6" />
    </svg>
  );
}
function GlyphDiag(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" {...svgBase} aria-hidden="true">
      <circle cx="10" cy="10" r="6" />
      <path d="M14.5 14.5L20 20" strokeWidth="2" />
      <path d="M10 7v3M10 12.5h.01" />
    </svg>
  );
}

/** Одна строка словаря: иконка + термин + одна строка пояснения. */
function Term({ icon, term, children }: { icon: ReactNode; term: string; children: ReactNode }): JSX.Element {
  return (
    <div className="help-term">
      <span className="help-term__icon" aria-hidden="true">
        {icon}
      </span>
      <span className="help-term__k">{term}</span>
      <span className="help-term__v">{children}</span>
    </div>
  );
}

/* ── Витрина «Скоро» (issue #35) ──────────────────────────────────────────
   Данные — просто массив, добавить/убрать пункт = одна строка. Иконки — те
   же, что уже есть в components/icons.tsx (переиспользуем под новый смысл,
   без внешних либ и эмодзи). */
type SoonItem = {
  icon: (p: { size?: number }) => JSX.Element;
  title: string;
  text: string;
};

const SOON_ITEMS: SoonItem[] = [
  {
    icon: IconRedTeam,
    title: "Red team (атака)",
    text: "Атакующие сценарии: prompt-injection, обход ограничений, попытки сломать продукт со стороны злоумышленника.",
  },
  {
    icon: IconBlueTeam,
    title: "Blue team (защита)",
    text: "Проверки защиты: что фильтры, лимиты и валидация отбивают атаку и не ломают легитимный поток.",
  },
  {
    icon: IconTrends,
    title: "Нагрузочные тесты",
    text: "Профиль нагрузки поверх сценариев — как продукт держит параллельных пользователей.",
  },
  {
    icon: IconAgent,
    title: "Режим агента",
    text: "Автономный агент сам проходит продукт по цели, а не по жёсткому скрипту — исследовательские прогоны.",
  },
  {
    icon: IconAccounts,
    title: "Мульти-актёр",
    text: "Несколько ролей в одном сценарии — переписка, координация, гонки состояний.",
  },
  {
    icon: IconGallery,
    title: "Проверка макетов",
    text: "Сверка вёрстки с дизайн-макетом: визуальные диффы и отклонения раскладки.",
  },
  {
    icon: IconDashboard,
    title: "Проекты",
    text: "Отдельные рабочие окружения: свои наборы, доступы и настройки под проект.",
  },
  {
    icon: IconPalette,
    title: "Профили браузера",
    text: "Готовые профили (cookies, локаль, устройство) — переиспользуемые между прогонами.",
  },
  {
    icon: IconCopy,
    title: "Гибкий per-test конфиг",
    text: "Переопределение параметров прогона на уровне отдельного теста.",
  },
  {
    icon: IconSun,
    title: "Ambient-статус",
    text: "Фоновый индикатор здоровья стенда — виден без захода в панель.",
  },
];

/** Одна карточка витрины «Скоро»: иконка + название + строка + бейдж. */
function SoonCard({ icon, title, text }: SoonItem): JSX.Element {
  const Icon = icon;
  return (
    <div className="help-step soon-card" data-augmented-ui="tl-clip br-clip border">
      <span className="soon-card__badge">СКОРО</span>
      <span className="soon-card__icon" aria-hidden="true">
        <Icon size={22} />
      </span>
      <div className="help-step__title">{title}</div>
      <p className="help-step__text">{text}</p>
    </div>
  );
}

/**
 * Раздел «Справка» — наглядный курс по столу автотестов: шаги-карточки с
 * рисованными SVG и визуальный словарь терминов. По-русски, в терминальном тоне.
 */
export function HelpSection(): JSX.Element {
  // Витрина «Что скоро» — цель перехода из сайдбара (пункты «В разработке»).
  // При наличии намерения (или события, если мы уже на Справке) прокручиваем к
  // блоку и кратко подсвечиваем его. Прокрутку глушим под reduced-motion.
  const soonRef = useRef<HTMLElement>(null);
  const [soonFocus, setSoonFocus] = useState(false);

  useEffect(() => {
    const reduce =
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const focusSoon = (): void => {
      const el = soonRef.current;
      if (el === null) return;
      el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
      setSoonFocus(true);
      window.setTimeout(() => setSoonFocus(false), 1600);
    };
    // Переход с другой страницы: секция монтируется, намерение уже в sessionStorage.
    let t: number | undefined;
    if (takeHelpSoonIntent()) t = window.setTimeout(focusSoon, 60);
    // Клик по «скоро», когда мы уже на Справке (перемонтирования нет) — по событию.
    window.addEventListener("qa:help-soon", focusSoon);
    return () => {
      if (t !== undefined) window.clearTimeout(t);
      window.removeEventListener("qa:help-soon", focusSoon);
    };
  }, []);

  return (
    <div className="page">
      <section className="panel-block" data-augmented-ui="tl-clip br-clip border">
        <div className="panel-block__header">
          <h2>Справка · как это работает</h2>
          <span className="hint">наглядно · 2 минуты</span>
        </div>
        <p className="help-lead">
          QA.CONTROL — стол автотестов maracuya: запускаем проверки продукта (веб, админка, Telegram) и разбираем
          результаты. Весь путь — шесть шагов ниже. Пошаговый тур с подсветкой можно перезапустить в сайдбаре:
          <strong> ▸ обучение</strong>.
        </p>

        <div className="help-steps-grid">
          <StepCard n={1} art={<ArtStand />} title="Открыть стенд">
            Заходишь в панель — это пульт: слева разделы, сверху статус связи.
          </StepCard>
          <StepCard n={2} art={<ArtSuite />} title="Выбрать набор">
            На Дашборде жмёшь набор проверок (для приёмки — <strong>daily</strong>) и окружение.
          </StepCard>
          <StepCard n={3} art={<ArtRun />} title="Запустить">
            Кнопка <strong>«Запустить»</strong> — прогон встаёт в очередь и стартует сам.
          </StepCard>
          <StepCard n={4} art={<ArtProgress />} title="Смотреть ход">
            В «Прогонах» видно живой ход; клик по строке — лог каждого теста в реальном времени.
          </StepCard>
          <StepCard n={5} art={<ArtDiagnose />} title="Разобрать падение">
            Упавший тест раскрываешь: ошибка, скрин/видео, а <strong>«🤖 Диагноз ИИ»</strong> объяснит причину.
          </StepCard>
          <StepCard n={6} art={<ArtCreate />} title="Создать свой тест">
            <strong>➕ Новый тест</strong> — опиши словами, ИИ разложит на шаги, сохраняешь в Каталог.
          </StepCard>
        </div>
      </section>

      <section className="panel-block" data-augmented-ui="tl-clip br-clip border">
        <div className="panel-block__header">
          <h2>Словарь</h2>
          <span className="hint">термин — одна строка</span>
        </div>
        <div className="help-terms">
          <Term icon={<GlyphScenario />} term="сценарий">
            одна проверка продукта («гость открывает чат», «логин по коду»). Живёт в Каталоге.
          </Term>
          <Term icon={<GlyphSuite />} term="набор (suite)">
            группа сценариев под один прогон: <strong>daily</strong>, <strong>smoke</strong>,{" "}
            <strong>regression</strong>, а также по зоне (web / admin / telegram).
          </Term>
          <Term icon={<GlyphRun />} term="прогон">
            один запуск набора: очередь → инициализация → тесты идут → итог (passed / failed / stopped).
          </Term>
          <Term icon={<GlyphEnv />} term="env">
            где гоняем: <strong>dev</strong> → {TARGET_HOST.dev} (можно всё), <strong>prod</strong> → {TARGET_HOST.prod}{" "}
            (только safe smoke), <strong>local</strong> → {TARGET_HOST.local}.
          </Term>
          <Term icon={<GlyphPlatforms />} term="платформы">
            доп. браузеры/устройства сверх базового chromium (firefox, webkit, mobile) — каждый удлиняет прогон.
          </Term>
          <Term icon={<GlyphQuarantine />} term="карантин">
            пометка нестабильного сценария: временно исключён из прогонов, но остаётся в Каталоге.
          </Term>
          <Term icon={<GlyphFlaky />} term="флаки (flaky)">
            тест упал, но прошёл при повторе — «мигает». Кандидат в карантин или на починку.
          </Term>
          <Term icon={<GlyphHitl />} term="HITL">
            тесту нужен человек: ввести код из СМС/почты, подтвердить действие. Запросы копятся в разделе HITL.
          </Term>
          <Term icon={<GlyphDiag />} term="🤖 Диагноз ИИ">
            у упавшего теста в деталке — LLM по-русски объяснит, почему упал и что чинить (повтор — из кэша).
          </Term>
        </div>
      </section>

      <section
        ref={soonRef}
        className={`panel-block ${soonFocus ? "panel-block--focus" : ""}`}
        data-augmented-ui="tl-clip br-clip border"
      >
        <div className="panel-block__header">
          <h2>Что скоро</h2>
          <span className="hint">в разработке · список пополняется</span>
        </div>
        <div className="soon-grid">
          {SOON_ITEMS.map((item) => (
            <SoonCard key={item.title} {...item} />
          ))}
        </div>
      </section>
    </div>
  );
}
