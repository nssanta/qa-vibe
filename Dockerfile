# QA-платформа «под ключ» в одном образе — для быстрого локального запуска
# (напр. коллегой на Windows через Docker Desktop). Один контейнер:
#   • ставит зависимости всех workspace,
#   • собирает веб-панель (@qa/panel → dist),
#   • ставит браузер Playwright + системные библиотеки (chromium) — прогоны идут
#     прямо внутри этого контейнера (control-plane спавнит `npx playwright test`),
#   • запускает control-plane (раздаёт панель + REST API на PORT).
#
# База — node:24 (проект требует Node >=24; официальный playwright-образ идёт с
# более старым Node, поэтому берём node:24 и доустанавливаем браузеры сами).
# Для платформенного деплоя есть отдельные Dockerfile.control / Dockerfile.runner —
# этот файл именно для «поднять целиком одной командой».
FROM node:24-bookworm

WORKDIR /app

# Сначала манифесты — слой зависимостей кешируется отдельно от кода.
COPY package.json package-lock.json ./
COPY packages/catalog/package.json packages/catalog/
COPY packages/control/package.json packages/control/
COPY packages/panel/package.json packages/panel/
COPY packages/e2e/package.json packages/e2e/
RUN npm ci

# Браузер Playwright + системные зависимости (нужны для реальных прогонов).
# Ставим ДО копирования исходников: версия браузера зависит только от
# package-lock (playwright уже установлен через npm ci выше), а НЕ от нашего кода.
# Благодаря этому изменение кода в новой версии архива не инвалидирует этот слой —
# Chromium берётся из кеша Docker, и обновление образа проходит быстро (без
# повторной загрузки ~150 МБ браузера + apt-зависимостей).
# --with-deps ставит apt-библиотеки Chromium (запускаем от root — до смены USER).
RUN cd packages/e2e && npx playwright install --with-deps chromium

# Код всех пакетов.
COPY . .

# Сборка веб-панели (Vite → packages/panel/dist), её раздаёт control-plane статикой.
RUN npm run catalog && npm run build --workspace @qa/panel

# Build metadata deliberately comes after expensive dependency/browser layers:
# changing a commit label must not redownload npm/Playwright on the next build.
ARG QA_BUILD_SHA=unknown
ARG QA_BUILD_TIME=unknown

ENV NODE_ENV=production \
    QA_BUILD_SHA=${QA_BUILD_SHA} \
    QA_BUILD_TIME=${QA_BUILD_TIME} \
    PORT=8091 \
    QA_PANEL_DIR=/app/packages/panel/dist \
    QA_E2E_DIR=/app/packages/e2e \
    QA_ARTIFACTS_DIR=/app/artifacts

EXPOSE 8091
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:8091/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# control-plane: раздаёт панель на PORT и исполняет прогоны.
WORKDIR /app/packages/control
CMD ["node", "--import", "tsx", "src/server.ts"]
