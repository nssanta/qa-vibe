# Disposable fixture job. This image is built by the internal broker, never
# receives the Docker socket, host mounts, QA secrets or network access.
FROM node:24-bookworm-slim

WORKDIR /app
RUN npm install --omit=dev --no-audit --no-fund \
    docx@9.5.1 exceljs@4.4.0 pdf-lib@1.17.1 pngjs@7.0.0 \
 && useradd --uid 10001 --create-home --shell /usr/sbin/nologin fixture

COPY job-runner.mjs /app/job-runner.mjs
USER fixture
