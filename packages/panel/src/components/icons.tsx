/**
 * Инлайн SVG-иконки для сайдбара и мелких UI-элементов.
 * Все — 20×20, stroke=currentColor, без внешних зависимостей/шрифтов.
 */
type IconProps = { size?: number };

const base = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

export function IconDashboard({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <rect x="3" y="3" width="7" height="9" rx="1.5" />
      <rect x="14" y="3" width="7" height="5" rx="1.5" />
      <rect x="14" y="12" width="7" height="9" rx="1.5" />
      <rect x="3" y="16" width="7" height="5" rx="1.5" />
    </svg>
  );
}

export function IconCatalog({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <path d="M4 4.5A1.5 1.5 0 0 1 5.5 3H18a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6a2 2 0 0 1-2-2z" />
      <path d="M4 4.5v14A1.5 1.5 0 0 0 5.5 20H19" />
      <path d="M8 8h8M8 12h8" />
    </svg>
  );
}

export function IconGallery({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1" />
    </svg>
  );
}

export function IconTrends({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <path d="M4 19h16" />
      <path d="M6 16l4-5 3 3 5-7" />
    </svg>
  );
}

export function IconHitl({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <path d="M9 11.5V6a1.5 1.5 0 0 1 3 0v5" />
      <path d="M12 11V4.5a1.5 1.5 0 0 1 3 0V11" />
      <path d="M15 11.2V7a1.5 1.5 0 0 1 3 0v7c0 3.9-2.7 6.5-6 6.5-2 0-3.3-.7-4.6-2.2L4 13.8c-.6-.8-.4-1.8.4-2.3.7-.4 1.6-.3 2.2.3L9 14" />
    </svg>
  );
}

export function IconAccounts({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3.5 20a5.5 5.5 0 0 1 11 0" />
      <circle cx="18" cy="9" r="2" />
      <path d="M18 11v5M15.5 13.5h5" />
    </svg>
  );
}

export function IconProjects({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <path d="M12 3l8 4.5-8 4.5-8-4.5z" />
      <path d="M4 12l8 4.5 8-4.5" />
      <path d="M4 16.5l8 4.5 8-4.5" />
    </svg>
  );
}

export function IconAnalytics({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <path d="M4 4v16h16" />
      <rect x="7" y="12" width="3" height="5" rx="0.6" />
      <rect x="12.5" y="8" width="3" height="9" rx="0.6" />
      <rect x="18" y="5" width="3" height="12" rx="0.6" />
    </svg>
  );
}

export function IconSchedule({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <rect x="3.5" y="5" width="17" height="15" rx="2" />
      <path d="M3.5 9h17M8 3v4M16 3v4" />
      <path d="M12 12.5v3l2 1.2" />
    </svg>
  );
}

export function IconSun({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
  );
}

export function IconMoon({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" />
    </svg>
  );
}

export function IconCopy({ size = 16 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <rect x="9" y="9" width="11" height="11" rx="1.5" />
      <path d="M5 15V5a1 1 0 0 1 1-1h10" />
    </svg>
  );
}

export function IconHelp({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.2 9a2.8 2.8 0 0 1 5.5.8c0 1.9-2.7 2.4-2.7 4" />
      <path d="M12 17.5h.01" />
    </svg>
  );
}

export function IconPlus({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function IconPalette({ size = 16 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <path d="M12 3a9 9 0 1 0 0 18c1 0 1.6-.8 1.6-1.7 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.1 0-.9.7-1.6 1.6-1.6H16a5 5 0 0 0 5-5c0-3.6-4-6.4-9-6.4z" />
      <circle cx="7.5" cy="10.5" r="1" fill="currentColor" stroke="none" />
      <circle cx="12" cy="7.5" r="1" fill="currentColor" stroke="none" />
      <circle cx="16.5" cy="10.5" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

/**
 * Марка бренда QA.CONTROL (issue #29, branding polish) — шестиугольник со
 * срезанными верхне-левым/нижне-правым углами (та же форма, что у
 * augmented-ui-панелей data-augmented-ui="tl-clip br-clip") и чек-меткой
 * внутри: quality assurance + характер терминала панели в одном знаке.
 * currentColor — красится акцентом темы, как остальные иконки сайдбара.
 */
export function IconLogoMark({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <path d="M4 8.5 8.5 4H20v11.5L15.5 20H4z" />
      <path d="M8.3 12.6l2.6 2.6L16 9.3" />
    </svg>
  );
}

export function IconChevron({ size = 14, open = false }: IconProps & { open?: boolean }): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      {...base}
      style={{ transform: open ? "rotate(90deg)" : "none", transition: "transform 0.15s" }}
    >
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

/* ── Иконки будущих фич («В РАЗРАБОТКЕ» в сайдбаре) ────────────────────────── */

/** Red team (атака) — прицел-перекрестие. */
export function IconRedTeam({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <circle cx="12" cy="12" r="7" />
      <path d="M12 2v3.5M12 18.5V22M2 12h3.5M18.5 12H22" />
      <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Blue team (защита) — щит с галочкой. */
export function IconBlueTeam({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <path d="M12 3l7 3v5c0 4.6-3 7.6-7 8.7-4-1.1-7-4.1-7-8.7V6z" />
      <path d="M9 12l2.2 2.2L15 9.7" />
    </svg>
  );
}

/** Режим агента — робот-голова с антенной. */
export function IconAgent({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <rect x="5" y="8" width="14" height="11" rx="2.5" />
      <path d="M12 8V5" />
      <circle cx="12" cy="3.6" r="1.3" />
      <path d="M3 12.5v3M21 12.5v3" />
      <circle cx="9.6" cy="13" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="14.4" cy="13" r="1.1" fill="currentColor" stroke="none" />
      <path d="M9.6 16.3h4.8" />
    </svg>
  );
}

/* ── Иконки плотных строк «Моих папок» (CatalogFolderBoard/CatalogScenarioRow) ── */

/** Заливной треугольник «Запустить» (иконка-кнопка на строке теста). */
export function IconPlay({ size = 14 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base} fill="currentColor" stroke="none">
      <path d="M7 4.3v15.4a1 1 0 0 0 1.5.87l12.6-7.7a1 1 0 0 0 0-1.74L8.5 3.43A1 1 0 0 0 7 4.3z" />
    </svg>
  );
}

/** Карандаш «Изменить». */
export function IconEdit({ size = 14 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <path d="M4 20l0.9-4 10.7-10.7a1.5 1.5 0 0 1 2.1 0l1 1a1.5 1.5 0 0 1 0 2.1L8 19l-4 1z" />
      <path d="M13.5 6.5l4 4" />
    </svg>
  );
}

/** Папка со стрелкой внутрь — «Переместить в папку». */
export function IconMoveFolder({ size = 15 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <path d="M3.5 7.3V6a1.5 1.5 0 0 1 1.5-1.5h3.4l1.6 2H19A1.5 1.5 0 0 1 20.5 8v9A1.5 1.5 0 0 1 19 18.5H5A1.5 1.5 0 0 1 3.5 17z" />
      <path d="M9.3 14.2l3-2.7-3-2.7" />
    </svg>
  );
}

/** Корзина «Удалить/в архив». */
export function IconTrash({ size = 14 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <path d="M4.5 7h15" />
      <path d="M9 7V4.8a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1V7" />
      <path d="M6.7 7l0.9 12.3a1.4 1.4 0 0 0 1.4 1.3h6a1.4 1.4 0 0 0 1.4-1.3L17.3 7" />
      <path d="M10 10.5v6.5M14 10.5v6.5" />
    </svg>
  );
}

/** Документ со стрелкой вправо — «Скопировать в другой проект» (задача #18/#33). */
export function IconCopyToProject({ size = 14 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <rect x="3" y="4" width="10" height="14" rx="1.4" />
      <path d="M6 8.3h4M6 11.6h4" />
      <path d="M14.5 8.5l4 3-4 3M18.3 11.5h-5.8" />
    </svg>
  );
}

/** Мини-иконка «тест/чек-лист» перед заголовком строки (декоративная). */
export function IconTestDoc({ size = 14 }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} {...base}>
      <rect x="5" y="3.3" width="14" height="17.4" rx="1.6" />
      <path d="M9 3.3V3a1.2 1.2 0 0 1 1.2-1.2h3.6A1.2 1.2 0 0 1 15 3v0.3" />
      <path d="M8.3 11.2l1.8 1.8L14.3 9M8.3 16.2h6.4" />
    </svg>
  );
}
