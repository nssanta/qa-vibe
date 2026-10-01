import { useEffect, useRef, useState, type ReactNode } from "react";
import { getActiveProject } from "../api/projects";
import {
  routeToHash,
  takeHelpSoonIntent,
  useFetch,
  type Route,
} from "../hooks";
import {
  IconAccounts,
  IconAgent,
  IconAnalytics,
  IconBlueTeam,
  IconCatalog,
  IconCopy,
  IconDashboard,
  IconGallery,
  IconHitl,
  IconPalette,
  IconPlus,
  IconRedTeam,
  IconSchedule,
  IconTrends,
} from "../components/icons";

/* Справка = ДОКУМЕНТАЦИЯ панели: «и лёгкая, и полная».
   — Лёгкий уровень: короткий онбординг «Быстрый старт» + краткое «что это» у
     каждого раздела (всегда на виду).
   — Полный уровень: у каждого раздела разворачиваемое «Как пользоваться»
     (<details>), словарь терминов и дорожная карта.
   Навигация — оглавление вверху (мягкий скролл к разделу, с подсветкой).
   Контент держим ДАННЫМИ (DOC_SECTIONS / SOON_ITEMS) — дополнять фичи = одна
   строка. Все иллюстрации — инлайновый SVG (CSP строгий, внешних файлов нет);
   штрих — currentColor, поэтому картинки живут во всех 7 темах.

   Дата описания разделов: 2026-07-23. Реальных скриншотов тут нет намеренно
   (агент их вставить не может) — их место занимают иконки/рисованные SVG; вставка
   скриншотов — отдельный follow-up. */

/** Единая дата последнего обновления описаний (показывается у каждого раздела). */
const DOC_UPDATED = "2026-07-23";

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
    <svg
      viewBox="0 0 72 48"
      {...svgBase}
      className="help-art__svg"
      aria-hidden="true"
    >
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
    <svg
      viewBox="0 0 72 48"
      {...svgBase}
      className="help-art__svg"
      aria-hidden="true"
    >
      <rect x="9" y="9" width="28" height="14" rx="2" />
      <rect x="9" y="27" width="28" height="14" rx="2" />
      <rect
        x="41"
        y="9"
        width="22"
        height="32"
        rx="2"
        className="help-art__hl"
      />
      <path d="M14 16h16M14 34h12" opacity="0.6" />
      <path d="M47 24l4 4 8-9" className="help-art__hl" strokeWidth="2" />
    </svg>
  );
}

/** 3 · Запустить — кнопка «play» с сигналом запуска. */
function ArtRun(): JSX.Element {
  return (
    <svg
      viewBox="0 0 72 48"
      {...svgBase}
      className="help-art__svg"
      aria-hidden="true"
    >
      <circle cx="28" cy="24" r="15" />
      <path
        d="M24 17l11 7-11 7z"
        fill="currentColor"
        stroke="none"
        className="help-art__hl"
      />
      <path d="M49 16c4 3 4 13 0 16" opacity="0.55" />
      <path d="M55 12c6 5 6 19 0 24" opacity="0.35" />
    </svg>
  );
}

/** 4 · Смотреть ход — сегментный прогресс-бар + бегущая строка лога. */
function ArtProgress(): JSX.Element {
  return (
    <svg
      viewBox="0 0 72 48"
      {...svgBase}
      className="help-art__svg"
      aria-hidden="true"
    >
      <rect
        x="8"
        y="12"
        width="8"
        height="9"
        rx="1"
        className="help-art__hl"
        fill="currentColor"
        stroke="none"
      />
      <rect
        x="19"
        y="12"
        width="8"
        height="9"
        rx="1"
        className="help-art__hl"
        fill="currentColor"
        stroke="none"
      />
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
    <svg
      viewBox="0 0 72 48"
      {...svgBase}
      className="help-art__svg"
      aria-hidden="true"
    >
      <rect x="10" y="8" width="34" height="32" rx="3" />
      <path
        d="M18 18l8 8M26 18l-8 8"
        className="help-art__err"
        strokeWidth="2"
      />
      <path d="M18 33h14" opacity="0.5" />
      <circle cx="48" cy="30" r="9" />
      <path d="M55 37l7 7" strokeWidth="2" />
    </svg>
  );
}

/** 6 · Создать свой тест с ИИ — реплика чата → «волшебная палочка» шагов. */
function ArtCreate(): JSX.Element {
  return (
    <svg
      viewBox="0 0 72 48"
      {...svgBase}
      className="help-art__svg"
      aria-hidden="true"
    >
      <path d="M8 12h26a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H18l-6 5v-5h-4a3 3 0 0 1-3-3v-9a3 3 0 0 1 3-3z" />
      <path d="M12 18h18M12 22h12" opacity="0.6" />
      <path d="M46 34l14-14" className="help-art__hl" strokeWidth="2" />
      <path
        d="M58 16l2 4 4 2-4 2-2 4-2-4-4-2 4-2z"
        className="help-art__hl"
        fill="currentColor"
        stroke="none"
      />
      <path
        d="M44 30l1.4 2.6L48 34l-2.6 1.4L44 38l-1.4-2.6L40 34l2.6-1.4z"
        opacity="0.6"
        fill="currentColor"
        stroke="none"
      />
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
function Term({
  icon,
  term,
  children,
}: {
  icon: ReactNode;
  term: string;
  children: ReactNode;
}): JSX.Element {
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

/* ── Документация по разделам платформы (issue #24) ─────────────────────────
   Данные, а не разметка: добавить/поправить раздел = один объект в массиве.
   Иконки — те же, что в сайдбаре (components/icons.tsx), чтобы описание
   визуально совпадало с реальным пунктом навигации. `brief` — лёгкий уровень
   (всегда на виду), `usage` — полный (в разворачиваемом <details>). `to` —
   опциональный маршрут для ссылки «Открыть раздел →» (деталка прогона своего
   прямого пункта в навигации не имеет — открывается из Дашборда). */
type DocSection = {
  /** Якорь для оглавления (id элемента в DOM). */
  id: string;
  /** Иконка раздела — та же, что в сайдбаре. */
  icon: (p: { size?: number }) => JSX.Element;
  /** Заголовок раздела (как в навигации). */
  title: string;
  /** Короткая подпись для оглавления. */
  nav: string;
  /** Лёгкий уровень: «что это» одной-двумя фразами. */
  brief: ReactNode;
  /** Полный уровень: «как пользоваться» — пункты в <details>. */
  usage: ReactNode[];
  /** Маршрут для перехода в сам раздел (если у него есть пункт навигации). */
  to?: Route;
};

const DOC_SECTIONS: DocSection[] = [
  {
    id: "doc-dashboard",
    icon: IconDashboard,
    title: "Дашборд",
    nav: "Дашборд",
    to: { name: "dashboard" },
    brief: (
      <>
        Пульт и главная. Сводка здоровья (кольцо pass-rate, тренд, разбивка по
        наборам), форма запуска прогона, блок <strong>«Сейчас»</strong> (живые
        running/queued) и <strong>«Журнал»</strong> последних прогонов.
      </>
    ),
    usage: [
      <>
        <strong>Сводка</strong> сверху: кольцо pass-rate по последним
        завершённым прогонам, спарклайн-тренд и разбивка по наборам — быстрый
        ответ «всё ли зелёное».
      </>,
      <>
        <strong>Запуск прогона</strong>: выбери набор или отдельные тесты, цель
        проекта, при необходимости — профиль браузера и аккаунт под входом,
        затем жми <strong>«Запустить»</strong>. Для цели, помеченной как живой
        сайт, платформа отдельно попросит подтверждение.
      </>,
      <>
        <strong>«Наборы запуска»</strong> — именованные списки тестов
        запускаются одним кликом с выбранной целью.
      </>,
      <>
        <strong>«Сейчас»</strong> — что идёт и что ждёт очереди прямо в эту
        минуту; <strong>«Журнал»</strong> — лента последних прогонов, клик по
        строке открывает деталку прогона.
      </>,
    ],
  },
  {
    id: "doc-create",
    icon: IconPlus,
    title: "Новый тест",
    nav: "Новый тест",
    to: { name: "create" },
    brief: (
      <>
        Конструктор сценариев с <strong>ИИ-ассистентом</strong>: опиши проверку
        обычными словами — ИИ разложит её на шаги из белого списка; шаги можно
        править вручную и сохранить в «Тесты проекта».
      </>
    ),
    usage: [
      <>
        <strong>Шаг 1 · Опиши</strong>: напиши по-русски, что открыть, что
        проверить, что ввести в форму. Рядом — галерея готовых примеров и список
        того, что ИИ умеет разложить.
      </>,
      <>
        <strong>«🤖 Собрать шаги с ИИ»</strong> превращает описание в шаги
        (открыть страницу, кликнуть/ввести, проверить текст или элемент,
        заполнить поле, подождать). Если LLM на стенде не настроена — шаги можно
        собрать вручную.
      </>,
      <>
        <strong>Шаг 2 · Шаги</strong>: правь каждый шаг руками либо попроси ИИ
        изменить набор словами («добавь проверку заголовка», «убери шаг 3»).
      </>,
      <>
        <strong>Шаг 3 · Сохрани</strong>: тест уходит в «Тесты проекта» как свой
        сценарий — оттуда его можно запускать и класть в наборы.
      </>,
    ],
  },
  {
    id: "doc-gallery",
    icon: IconGallery,
    title: "Шаблоны тестов",
    nav: "Шаблоны тестов",
    to: { name: "gallery" },
    brief: (
      <>
        Стартовые <strong>примеры</strong>, а не готовые запуски. Универсальные
        подходят любому сайту; шаблоны подключённого источника относятся только
        к своему продукту.
      </>
    ),
    usage: [
      <>Фильтр по названию / описанию / категории — поле поиска сверху.</>,
      <>
        <strong>«Создать свой тест»</strong> создаёт редактируемую копию в
        текущем проекте и открывает её в конструкторе «Новый тест».
      </>,
    ],
  },
  {
    id: "doc-catalog",
    icon: IconCatalog,
    title: "Тесты проекта",
    nav: "Тесты проекта",
    to: { name: "catalog" },
    brief: (
      <>
        Рабочая библиотека выбранного проекта: свои тесты и автотесты из
        подключённых источников, <strong>умный поиск</strong>, точечный и
        массовый запуск.
      </>
    ),
    usage: [
      <>
        <strong>Умный поиск</strong> — опечатко-устойчивый, по id / заголовку /
        описанию / наборам / тегам / типам шагов / текстам проверок, с
        подсветкой совпадений; считается целиком на клиенте.
      </>,
      <>
        <strong>Запуск</strong>: ▶ на карточке — точечно; отметь чекбоксами
        несколько сценариев — появится плавающая панель массового запуска с
        выбором окружения.
      </>,
      <>
        <strong>«Папки моих тестов»</strong> — папки только для своих сценариев
        с drag&drop и копированием; <strong>«Наборы запуска»</strong> —
        именованные списки поверх отмеченных тестов. Автотест из исходного
        репозитория перед правкой скопируй как свой.
      </>,
      <>
        Инлайн-<strong>override</strong> на карточке — временно переопределить
        параметры сценария; <strong>карантин</strong> — исключить нестабильный
        сценарий из прогонов, оставив в тестах проекта.
      </>,
    ],
  },
  {
    id: "doc-analytics",
    icon: IconAnalytics,
    title: "Аналитика",
    nav: "Аналитика",
    to: { name: "analytics" },
    brief: (
      <>
        Разбор результатов: обзор по всем прогонам, отчёт одного прогона,{" "}
        <strong>дифф</strong> против базы (что сломалось / что починили), радар{" "}
        <strong>флаки</strong>-тестов и известные проблемы.
      </>
    ),
    usage: [
      <>
        Выбери <strong>прогон для анализа</strong> — соберутся его отчёт и
        сравнение с базой (предыдущий прогон / эталон golden / конкретный
        прогон).
      </>,
      <>
        <strong>Радар флаки</strong> и <strong>известные проблемы</strong>{" "}
        считаются независимо от выбора — по всей истории.
      </>,
      <>
        Каждый блок сам переживает отсутствие своего эндпоинта (модуль ещё не
        подключён на бэке) — раздел не падает целиком.
      </>,
    ],
  },
  {
    id: "doc-trends",
    icon: IconTrends,
    title: "Тренды",
    nav: "Тренды",
    to: { name: "trends" },
    brief: (
      <>
        Динамика по сценариям: pass-rate и средняя длительность за историю
        прогонов + <strong>спарклайн</strong> исходов каждого сценария.
      </>
    ),
    usage: [
      <>
        <strong>Сортировка</strong>: «умная» (проблемные и часто гоняемые —
        вверх), по pass-rate или по средней длительности.
      </>,
      <>
        Спарклайн — цепочка последних исходов сценария (passed / failed / …),
        собирается из деталок последних прогонов.
      </>,
    ],
  },
  {
    id: "doc-schedules",
    icon: IconSchedule,
    title: "Расписания",
    nav: "Расписания",
    to: { name: "schedules" },
    brief: (
      <>
        Автопрогоны по cron-таймеру: набор + окружение запускаются сами по
        расписанию.
      </>
    ),
    usage: [
      <>
        Создай расписание формой (набор, окружение, cron). Человекочитаемое
        описание расписания и время следующего запуска показываются в таблице.
      </>,
      <>
        Тумблер вкл/выкл — прямо в строке таблицы, без открытия формы правки.
      </>,
    ],
  },
  {
    id: "doc-accounts",
    icon: IconAccounts,
    title: "Аккаунты",
    nav: "Аккаунты",
    to: { name: "accounts" },
    brief: (
      <>
        Vault тестовых аккаунтов и сохранённых <strong>сессий</strong>: прогоны
        входят под нужной ролью, переиспользуя явно выбранное состояние браузера
        вместо повторного логина.
      </>
    ),
    usage: [
      <>
        <strong>Аккаунт</strong> = окружение + роль + email; способ входа и
        подписка — необязательные метаданные. Аккаунты раскладываются по папкам.
      </>,
      <>
        <strong>Сессии</strong> — сохранённые Playwright storageState. Статус
        «сохранена» не подтверждает текущий вход на сайте; недействительную
        сессию можно пометить вручную или удалить.
      </>,
      <>
        <strong>Мастер «Добавить сессию»</strong> — с конкретного аккаунта
        (окружение / роль / email уже известны) или отдельной кнопкой. Выбери
        управляемый браузер, явный импорт storageState или локальный ручной
        захват. Локальный CLI сохраняет файл после подтверждения; в Vault его
        нужно импортировать отдельно.
      </>,
    ],
  },
  {
    id: "doc-hitl",
    icon: IconHitl,
    title: "HITL",
    nav: "HITL",
    to: { name: "hitl" },
    brief: (
      <>
        Human-in-the-loop: когда тесту нужен живой человек (код из СМС / почты,
        подтверждение действия) — запросы копятся здесь.
      </>
    ),
    usage: [
      <>
        Открытые запросы показывают вид, прогон, время создания и истечения;
        отвечаешь текстом (код / подтверждение / значение).
      </>,
      <>
        Пустой экран — это норма: запросы появляются сами, когда возникают.
        Бейдж на пункте «HITL» в сайдбаре считает ожидающие.
      </>,
    ],
  },
  {
    id: "doc-run",
    icon: IconAgent,
    title: "Деталка прогона",
    nav: "Деталка прогона",
    brief: (
      <>
        Полная картина одного прогона: статистика, список тестов, живой
        прогресс, артефакты падений и <strong>«🤖 Диагноз ИИ»</strong>.
        Открывается кликом по прогону в «Журнале» или «Сейчас».
      </>
    ),
    usage: [
      <>
        Вкладки: <strong>«Обзор»</strong> (тесты с фильтром failed / skipped;
        раскрытие строки — ошибка, скрин / видео / трейс),{" "}
        <strong>«Шаги»</strong> (журнал шагов прогона в реальном времени),{" "}
        <strong>«Консоль» / «Сеть» / «SSE»</strong> (браузерная наблюдаемость:
        логи консоли, сетевые запросы, SSE-потоки — то, что видел браузер во
        время теста) и <strong>«Логи сервера»</strong> (логи сервисов платформы
        из Grafana/Loki за окно прогона).
      </>,
      <>
        <strong>Артефакты</strong>: скриншот — превью (клик = новая вкладка),
        видео — инлайн-плеер, трейс — Playwright Trace Viewer; плюс ссылки
        «HTML-отчёт» и «Артефакты».
      </>,
      <>
        <strong>«🤖 Диагноз ИИ»</strong> по-русски объясняет причину падения
        (повтор — из кэша). <strong>«↻ Повторить прогон»</strong> — та же
        конфигурация; упавшие тесты можно перезапустить точечно.
      </>,
      <>
        Пока прогон живой — доступны <strong>«Остановить»</strong> и ввод для
        HITL прямо из лога; «Открыть в Тестах проекта →» ведёт к сценарию теста.
      </>,
    ],
  },
];

/** Одна карточка документации раздела: лёгкий уровень (brief) + полный (details). */
function DocCard({
  section,
  focused,
}: {
  section: DocSection;
  focused: boolean;
}): JSX.Element {
  const Icon = section.icon;
  return (
    <div
      id={section.id}
      className={`doc-card ${focused ? "doc-card--focus" : ""}`}
      data-augmented-ui="tl-clip br-clip border"
    >
      <div className="doc-card__head">
        <span className="doc-card__icon" aria-hidden="true">
          <Icon size={20} />
        </span>
        <h3 className="doc-card__title">{section.title}</h3>
        {section.to !== undefined && (
          <a className="doc-card__open" href={routeToHash(section.to)}>
            Открыть раздел →
          </a>
        )}
        <span
          className="doc-card__updated"
          title="Дата последнего обновления описания"
        >
          обн. {DOC_UPDATED}
        </span>
      </div>
      <p className="doc-card__brief">{section.brief}</p>
      <details className="doc-details">
        <summary className="doc-details__summary">Как пользоваться</summary>
        <ul className="help-list doc-details__list">
          {section.usage.map((u, i) => (
            <li key={i}>{u}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}

/* ── Витрина «Скоро» = дорожная карта (issue #35) ──────────────────────────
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
    icon: IconPalette,
    title: "Профили браузера",
    text: "Готовые профили (cookies, локаль, устройство) — переиспользуемые между прогонами.",
  },
  {
    icon: IconCopy,
    title: "Гибкий per-test конфиг",
    text: "Переопределение параметров прогона на уровне отдельного теста.",
  },
];

/** Одна карточка витрины «Скоро»: иконка + название + строка + бейдж. */
function SoonCard({ icon, title, text }: SoonItem): JSX.Element {
  const Icon = icon;
  return (
    <div
      className="help-step soon-card"
      data-augmented-ui="tl-clip br-clip border"
    >
      <span className="soon-card__badge">СКОРО</span>
      <span className="soon-card__icon" aria-hidden="true">
        <Icon size={22} />
      </span>
      <div className="help-step__title">{title}</div>
      <p className="help-step__text">{text}</p>
    </div>
  );
}

/* ── Оглавление ────────────────────────────────────────────────────────────
   Единый список якорей: быстрый старт → разделы платформы → словарь → дорожная
   карта. Клик = мягкий скролл к блоку + кратковременная подсветка (глушится под
   reduced-motion). Якоря НЕ кладём в location.hash — hash занят роутером панели
   (#/help), поэтому переход к разделу делаем скроллом по id. */
type TocEntry = { id: string; label: string };

const TOC_HEAD: TocEntry[] = [{ id: "doc-start", label: "Быстрый старт" }];
const TOC_TAIL: TocEntry[] = [
  { id: "doc-glossary", label: "Словарь" },
  { id: "doc-roadmap", label: "Дорожная карта" },
];

/**
 * Раздел «Справка» — документация панели QA.CONTROL: онбординг «Быстрый старт»,
 * оглавление, документация по разделам (лёгкий + полный уровень), словарь и
 * дорожная карта. По-русски, в терминальном тоне.
 */
export function HelpSection(): JSX.Element {
  // Активная цель нужна в словаре ниже только как понятный пример текущего
  // контекста, а не как предположение о dev/prod-структуре проекта.
  const activeProjectQuery = useFetch((signal) => getActiveProject(signal), {
    intervalMs: 30000,
  });
  const activeTarget = activeProjectQuery.data?.target ?? null;

  // Витрина «Дорожная карта» — цель перехода из сайдбара (пункты «В разработке»).
  // При наличии намерения (или события, если мы уже на Справке) прокручиваем к
  // блоку и кратко подсвечиваем его. Прокрутку глушим под reduced-motion.
  const soonRef = useRef<HTMLElement>(null);
  const [soonFocus, setSoonFocus] = useState(false);

  // Подсветка блока при переходе по оглавлению (id последнего выбранного якоря).
  const [focusId, setFocusId] = useState<string | null>(null);
  const focusTimer = useRef<number | undefined>(undefined);

  // Скролл-спай: id раздела, который сейчас у верхней кромки — для подсветки
  // активного пункта в левой липкой суб-навигации (см. observer ниже).
  const [activeToc, setActiveToc] = useState<string | null>(null);

  /** Мягкий скролл к блоку по id + кратковременная подсветка. */
  const goTo = (id: string): void => {
    const el = document.getElementById(id);
    if (el === null) return;
    const reduce =
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    setFocusId(id);
    // Сразу подсвечиваем выбранный пункт в левой навигации (не дожидаясь спая).
    setActiveToc(id);
    if (focusTimer.current !== undefined)
      window.clearTimeout(focusTimer.current);
    focusTimer.current = window.setTimeout(() => setFocusId(null), 1600);
  };

  useEffect(() => {
    const reduce =
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const focusSoon = (): void => {
      const el = soonRef.current;
      if (el === null) return;
      el.scrollIntoView({
        behavior: reduce ? "auto" : "smooth",
        block: "start",
      });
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
      if (focusTimer.current !== undefined)
        window.clearTimeout(focusTimer.current);
      window.removeEventListener("qa:help-soon", focusSoon);
    };
  }, []);

  // Скролл-спай для левой суб-навигации: подсвечиваем раздел у верхней кромки.
  // Наблюдаем секции по их id (стабильны, из модульных констант — поэтому deps
  // пустые). rootMargin сверху ≈ высота липкой HUD-полосы, снизу отсекаем нижние
  // 55% вьюпорта, чтобы «активным» считался раздел ближе к верху. Наблюдатель
  // ничего не анимирует — под reduced-motion его трогать не нужно.
  useEffect(() => {
    const ids = [
      ...TOC_HEAD.map((e) => e.id),
      ...DOC_SECTIONS.map((s) => s.id),
      ...TOC_TAIL.map((e) => e.id),
    ];
    const els = ids
      .map((id) => document.getElementById(id))
      .filter((el): el is HTMLElement => el !== null);
    if (els.length === 0) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const top = entries
          .filter((e) => e.isIntersecting)
          .sort(
            (a, b) => a.boundingClientRect.top - b.boundingClientRect.top,
          )[0];
        if (top !== undefined) setActiveToc(top.target.id);
      },
      { rootMargin: "-88px 0px -55% 0px", threshold: 0 },
    );
    els.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, []);

  const toc: TocEntry[] = [
    ...TOC_HEAD,
    ...DOC_SECTIONS.map((s) => ({ id: s.id, label: s.nav })),
    ...TOC_TAIL,
  ];

  return (
    <div className="page help-page">
      {/* Левая липкая суб-навигация по разделам доки: на широком экране —
          оглавление всегда под рукой при скролле (растёт вместе с докой); на
          узком (CSS) колонка прячется, а роль оглавления берут верхние чипы
          (.doc-toc) — деградация к прежнему поведению. Стиль «Фосфор», токены. */}
      <aside className="help-subnav" aria-label="Навигация по документации">
        <div className="help-subnav__sticky">
          <div className="help-subnav__title">На странице</div>
          <nav className="help-subnav__nav">
            {toc.map((e) => (
              <button
                key={e.id}
                type="button"
                className={`help-subnav__link ${activeToc === e.id ? "help-subnav__link--active" : ""}`}
                aria-current={activeToc === e.id ? "true" : undefined}
                onClick={() => goTo(e.id)}
              >
                {e.label}
              </button>
            ))}
          </nav>
        </div>
      </aside>

      <div className="help-main">
        {/* Интро + оглавление */}
        <section
          className="panel-block doc-scroll"
          id="doc-top"
          data-augmented-ui="tl-clip br-clip border"
        >
          <div className="panel-block__header">
            <h2>Документация · QA.CONTROL</h2>
            <span className="hint">
              и лёгкая, и полная · обновлено {DOC_UPDATED}
            </span>
          </div>
          <p className="help-lead">
            Мультиплатформенный стол автотестов: запускаем браузерные проверки
            своих проектов и разбираем результаты. Новичку хватит{" "}
            <strong>«Быстрого старта»</strong> ниже; за деталями по каждому
            разделу — разворачивай <strong>«Как пользоваться»</strong>.
            Пошаговый тур с подсветкой можно перезапустить в сайдбаре:{" "}
            <strong>▸ обучение</strong>.
          </p>
          <nav className="doc-toc" aria-label="Оглавление справки">
            {toc.map((e) => (
              <button
                key={e.id}
                type="button"
                className="doc-toc__link"
                onClick={() => goTo(e.id)}
              >
                {e.label}
              </button>
            ))}
          </nav>
        </section>

        {/* Быстрый старт (онбординг-«комикс») */}
        <section
          className="panel-block doc-scroll"
          id="doc-start"
          data-augmented-ui="tl-clip br-clip border"
        >
          <div className="panel-block__header">
            <h2>Быстрый старт</h2>
            <span className="hint">с чего начать · 2 минуты</span>
          </div>
          <p className="help-lead">
            Весь путь — шесть шагов. Дальше по документации — подробности по
            каждому разделу.
          </p>

          <div className="help-steps-grid">
            <StepCard n={1} art={<ArtStand />} title="Открыть стенд">
              Заходишь в панель — это пульт: слева разделы, сверху статус связи.
            </StepCard>
            <StepCard n={2} art={<ArtSuite />} title="Выбрать набор">
              На Дашборде жмёшь набор проверок (для приёмки —{" "}
              <strong>daily</strong>) и окружение.
            </StepCard>
            <StepCard n={3} art={<ArtRun />} title="Запустить">
              Кнопка <strong>«Запустить»</strong> — прогон встаёт в очередь и
              стартует сам.
            </StepCard>
            <StepCard n={4} art={<ArtProgress />} title="Смотреть ход">
              В «Прогонах» видно живой ход; клик по строке — лог каждого теста в
              реальном времени.
            </StepCard>
            <StepCard n={5} art={<ArtDiagnose />} title="Разобрать падение">
              Упавший тест раскрываешь: ошибка, скрин/видео, а{" "}
              <strong>«🤖 Диагноз ИИ»</strong> объяснит причину.
            </StepCard>
            <StepCard n={6} art={<ArtCreate />} title="Создать свой тест">
              <strong>➕ Новый тест</strong> — опиши словами, ИИ разложит на
              шаги, сохраняешь в «Тесты проекта».
            </StepCard>
          </div>
        </section>

        {/* Документация по разделам платформы */}
        <section
          className="panel-block"
          data-augmented-ui="tl-clip br-clip border"
        >
          <div className="panel-block__header">
            <h2>Разделы платформы</h2>
            <span className="hint">что где живёт · как пользоваться</span>
          </div>
          <p className="help-lead">
            Каждый раздел панели — карточка ниже: коротко «что это» +
            разворачиваемое «как пользоваться». Скриншотов пока нет (их место —
            иконки и рисованные схемы); живые скриншоты добавим отдельно.
          </p>
          <div className="doc-cards">
            {DOC_SECTIONS.map((s) => (
              <DocCard key={s.id} section={s} focused={focusId === s.id} />
            ))}
          </div>
        </section>

        {/* Словарь */}
        <section
          className="panel-block doc-scroll"
          id="doc-glossary"
          data-augmented-ui="tl-clip br-clip border"
        >
          <div className="panel-block__header">
            <h2>Словарь</h2>
            <span className="hint">термин — одна строка</span>
          </div>
          <div className="help-terms">
            <Term icon={<GlyphScenario />} term="сценарий">
              одна проверка продукта («открыть страницу», «заполнить тестовую
              форму»). Живёт в «Тестах проекта».
            </Term>
            <Term icon={<GlyphSuite />} term="набор (suite)">
              группа сценариев под один прогон: <strong>daily</strong>,{" "}
              <strong>smoke</strong>, <strong>regression</strong> или любому
              собственному набору. Доступные наборы берутся из каталога
              активного проекта.
            </Term>
            <Term icon={<GlyphRun />} term="прогон">
              один запуск набора: очередь → инициализация → тесты идут → итог
              (passed / failed / stopped).
            </Term>
            <Term icon={<GlyphEnv />} term="цель проекта">
              сайт, на котором выполняется тест. Название цели произвольное; оно
              не обязано быть dev/prod. Для живой цели платформа попросит
              подтверждение перед запуском. Сейчас выбрана:{" "}
              {activeTarget?.name ?? "цель не выбрана"}.
            </Term>
            <Term icon={<GlyphPlatforms />} term="профиль браузера">
              Один браузер и устройство для прогона. Для сравнения браузеров
              создайте отдельные прогоны с разными профилями.
            </Term>
            <Term icon={<GlyphQuarantine />} term="карантин">
              пометка нестабильного сценария: временно исключён из прогонов, но
              остаётся в «Тестах проекта».
            </Term>
            <Term icon={<GlyphFlaky />} term="флаки (flaky)">
              тест упал, но прошёл при повторе — «мигает». Кандидат в карантин
              или на починку.
            </Term>
            <Term icon={<GlyphHitl />} term="HITL">
              тесту нужен человек: ввести код из СМС/почты, подтвердить
              действие. Запросы копятся в разделе HITL.
            </Term>
            <Term icon={<GlyphDiag />} term="🤖 Диагноз ИИ">
              у упавшего теста в деталке — LLM по-русски объяснит, почему упал и
              что чинить (повтор — из кэша).
            </Term>
          </div>
        </section>

        {/* Дорожная карта (витрина «Что скоро») */}
        <section
          ref={soonRef}
          id="doc-roadmap"
          className={`panel-block doc-scroll ${soonFocus || focusId === "doc-roadmap" ? "panel-block--focus" : ""}`}
          data-augmented-ui="tl-clip br-clip border"
        >
          <div className="panel-block__header">
            <h2>Дорожная карта · что скоро</h2>
            <span className="hint">в разработке · список пополняется</span>
          </div>
          <div className="soon-grid">
            {SOON_ITEMS.map((item) => (
              <SoonCard key={item.title} {...item} />
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
