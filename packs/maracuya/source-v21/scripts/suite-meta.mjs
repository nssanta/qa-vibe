/**
 * Suite identity shared by the runner (scripts/run-qa.mjs) and the packer
 * (scripts/pack.mjs).
 *
 * Kept in one module on purpose: while the version and the removed-test list
 * lived inside the runner only, nothing stopped an archive from shipping a
 * file that same runner rejects as "stale" — which is exactly how the
 * 2026-07-28 handoff shipped registration.spec.ts inside the zip while the
 * runner refused to start because of it. The packer now reads the same list
 * and cannot build such an archive.
 */

/** Bump on every handoff archive; it names the zip and is printed in every log. */
export const suiteVersion = '2026-08-04-full-v21';

/**
 * Tests deleted or renamed in this suite version. A copy left behind by
 * unzipping over an older folder would run dead scenarios or duplicate live
 * ones, so the runner deletes them before the run.
 *
 * A path belongs here ONLY while the file is absent from the suite. Bringing a
 * test back means removing its line here too.
 */
export const removedLegacyTests = [
  'tests/web/auth/chat-ops/branch.spec.ts',
  'tests/web/auth/misc/two-agents-chat.spec.ts',
  'tests/web/auth/chat-ops/prompt-trace.spec.ts',
  'tests/web/auth/rag/file-in-chat.spec.ts',
  'tests/web/auth/rag/file-refresh.spec.ts',
  // Renamed to rag-attachment.spec.ts when the "known defect" marking was dropped —
  // a leftover copy would run the same scenarios twice.
  'tests/web/auth/rag/known-prod-defects.spec.ts',
  // Dropped on the tester's call 2026-07-31: it probed the public password login
  // endpoint (live on prod, answers 422 "Неверные учетные данные"), but the
  // product signs users in by a one-time code, so the scenario has no user
  // behind it. The gap it leaves — a WRONG code — is not covered by this suite
  // at all and is worth its own test.
  'tests/web/auth/misc/wrong-password.spec.ts',
  // Фича удалена из продукта 2026-07-31 (maracuya_web 90de19c6): RAG-режим
  // (ragMode/isRag/is_rag) выпилен целиком — ни одна кнопка UI его не выставляла
  // с тех пор, как убрали кнопку mmemo, и ни один бэкенд его не читал. Заменён
  // тестом на chat_settings, которые пришли на его место.
  'tests/web/auth/rag/rag-state.spec.ts',
];
