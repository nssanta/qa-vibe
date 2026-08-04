import { useMemo, useState } from "react";
import { parseAccountKeyForRun } from "../api";
import {
  getActiveProjectTestPackInventory,
  runActiveProjectTestPack,
  type ActiveProjectTestPackInventoryResponse,
  type TestPackSelection,
} from "../api/testPacks";
import type { TargetProfile } from "../api/projects";
import { ApiErrorBanner } from "./Banner";
import { AccountPicker } from "./AccountPicker";
import { confirmDialog } from "./ConfirmModal";
import { SkeletonRows } from "./Skeleton";
import { pushErrorToast, pushSuccessToast } from "./Toast";
import type { Route } from "../hooks";
import { useFetch } from "../hooks";
import "../styles/test-pack-explorer.css";

type InventoryTest = ActiveProjectTestPackInventoryResponse["inventory"]["tests"][number];

type ProjectBranch = {
  id: string;
  files: Array<{ file: string; tests: InventoryTest[] }>;
  tests: number;
};

type ConnectedPackRef = { id: string; version: string };

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MiB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KiB`;
  return `${bytes} B`;
}

/** Загружает один источник автотестов текущего проекта. */
export function ConnectedTestPackExplorer({
  packRef,
  env,
  target,
  accountKey,
  sessionName,
  navigate,
}: {
  packRef: ConnectedPackRef;
  env: string;
  target: TargetProfile | null;
  accountKey: string;
  sessionName: string;
  navigate: (route: Route) => void;
}): JSX.Element | null {
  const inventoryFetch = useFetch(
    (signal) =>
      getActiveProjectTestPackInventory(packRef.id, packRef.version, signal),
    { intervalMs: 30000, deps: [packRef.id, packRef.version] },
  );

  if (inventoryFetch.data?.kind === "templates") {
    // Источник только с шаблонами принадлежит экрану создания, а не дереву
    // запускаемых тестов проекта.
    return null;
  }

  return (
    <TestPackExplorer
      data={inventoryFetch.data}
      loading={inventoryFetch.loading}
      error={inventoryFetch.error}
      env={env}
      target={target}
      accountKey={accountKey}
      sessionName={sessionName}
      navigate={navigate}
    />
  );
}

/** Дерево автотестов, полученных из исходного репозитория проекта. */
export function TestPackExplorer({
  data,
  loading,
  error,
  env,
  target,
  accountKey,
  sessionName,
  navigate,
}: {
  data: ActiveProjectTestPackInventoryResponse | null;
  loading: boolean;
  error: unknown;
  env: string;
  target: TargetProfile | null;
  accountKey: string;
  sessionName: string;
  navigate: (route: Route) => void;
}): JSX.Element {
  const [query, setQuery] = useState("");
  const [openProjects, setOpenProjects] = useState<Set<string>>(new Set());
  const [openFiles, setOpenFiles] = useState<Set<string>>(new Set());
  const [running, setRunning] = useState<string | null>(null);
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const recommendedCount =
    data === null
      ? 0
      : Math.max(
          0,
          data.inventory.totals.tests -
            (data.pack.knownProductGaps?.length ?? 0) -
            (data.pack.heavyFixtures?.length ?? 0),
        );

  const branches = useMemo<ProjectBranch[]>(() => {
    if (data === null) return [];
    const byProject = new Map<string, InventoryTest[]>();
    for (const test of data.inventory.tests) {
      const list = byProject.get(test.project) ?? [];
      list.push(test);
      byProject.set(test.project, list);
    }
    return data.inventory.projects
      .map((project) => {
        const all = byProject.get(project.id) ?? [];
        const projectMatches = project.id.toLocaleLowerCase().includes(normalizedQuery);
        const visible =
          normalizedQuery === "" || projectMatches
            ? all
            : all.filter((test) =>
                [
                  test.id,
                  test.title,
                  test.titlePath.join(" "),
                  test.file,
                  test.tags.join(" "),
                ]
                  .join(" ")
                  .toLocaleLowerCase()
                  .includes(normalizedQuery),
              );
        const byFile = new Map<string, InventoryTest[]>();
        for (const test of visible) {
          const list = byFile.get(test.file) ?? [];
          list.push(test);
          byFile.set(test.file, list);
        }
        return {
          id: project.id,
          tests: visible.length,
          files: [...byFile.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([file, tests]) => ({ file, tests })),
        };
      })
      .filter((branch) => branch.tests > 0);
  }, [data, normalizedQuery]);

  const toggleProject = (id: string): void => {
    setOpenProjects((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleFile = (key: string): void => {
    setOpenFiles((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const run = async (selection: TestPackSelection, label: string): Promise<void> => {
    if (data === null) return;
    if (target?.riskClass === "live") {
      const ok = await confirmDialog({
        title: "Запуск на живом сайте",
        message: `«${label}» будет запущен на ${target.webUrl}. Продолжить?`,
        confirmLabel: "Подтвердить запуск",
        cancelLabel: "Отмена",
        danger: true,
      });
      if (!ok) return;
    }
    const key =
      selection.kind === "all"
        ? "all"
        : selection.kind === "recommended"
          ? "recommended"
        : selection.kind === "project"
          ? `project:${selection.project}`
          : selection.kind === "file"
            ? `file:${selection.project ?? "legacy"}:${selection.file}`
            : `test:${selection.testId}`;
    setRunning(key);
    const account = parseAccountKeyForRun(accountKey);
    try {
      const res = await runActiveProjectTestPack(data.ref.id, {
        version: data.ref.version,
        selection,
        env,
        ...(target ? { targetId: target.id } : {}),
        ...(target?.riskClass === "live" ? { safetyMode: "confirmed" as const } : {}),
        actor: "panel-library",
        ...(account !== null
          ? {
              accountId: account.accountId,
              role: account.role,
              ...(sessionName !== "" ? { sessionName } : {}),
            }
          : {}),
      });
      pushSuccessToast(
        `Прогон #${res.seq} («${label}») поставлен в очередь — открыть →`,
        () => navigate({ name: "run-detail", seq: res.seq }),
      );
    } catch (err) {
      pushErrorToast(
        `Не удалось запустить «${label}»: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setRunning(null);
    }
  };

  if (loading && data === null) return <SkeletonRows rows={4} cols={1} />;
  if (error !== null) return <ApiErrorBanner error={error} />;

  if (data === null) {
    return (
      <div className="empty-state">
        <div className="empty-state__title">▸ Автотесты пока не подключены</div>
        <div className="empty-state__hint">
          Автотесты из исходного репозитория появятся здесь после подключения
          источника к проекту.
        </div>
      </div>
    );
  }

  const allKey = "all";
  return (
    <section className="test-pack-explorer" aria-label="Автотесты проекта">
      <div className="test-pack-explorer__summary">
        <div>
          <span className="test-pack-explorer__eyebrow">Автотесты проекта</span>
          <h3>Проверки из исходного репозитория</h3>
          <p className="hint">
            {data.inventory.totals.tests} тестов · {data.inventory.totals.files} файлов · {data.inventory.totals.projects} групп запуска
          </p>
        </div>
        <div className="test-pack-explorer__launches">
          <button
            type="button"
            className="new-test-btn"
            disabled={running !== null}
            onClick={() => void run({ kind: "recommended" }, "обычный запуск")}
          >
            {running === "recommended"
              ? "Запускаю…"
              : `▶ Обычный запуск: ${recommendedCount}`}
          </button>
          <button
            type="button"
            className="btn-sm"
            disabled={running !== null}
            onClick={() => void run({ kind: "all" }, "все автотесты")}
          >
            {running === allKey
              ? "Запускаю…"
              : `▶ Все ${data.inventory.totals.tests}`}
          </button>
        </div>
      </div>

      <p className="test-pack-explorer__intro hint">
        Проверки получены из исходного репозитория. Здесь можно выбрать группу,
        файл или отдельный тест и запустить точную проверку; изменения в коде
        вносятся в самом репозитории.
      </p>

      <div className="test-pack-explorer__notice test-pack-explorer__notice--summary">
        <strong>Как запускать:</strong> «Обычный запуск» исключает известные
        ограничения и тяжёлые временные файлы. «Все» запускает все проверки.
        Для узкой проверки выбери группу, файл или тест ниже.
      </div>

      <div className="test-pack-explorer__account">
        <div>
          <strong>Под каким аккаунтом запускать</strong>
          <p className="hint">
            Этот выбор и выбранная сессия будут переданы в запуск. Если тест
            выполняет отдельный вход, это описано в его шагах.
          </p>
        </div>
        <AccountPicker ariaLabel="Аккаунт и сессия для запуска автотестов" />
      </div>

      {data.pack.knownProductGaps !== undefined &&
        data.pack.knownProductGaps.length > 0 && (
          <details className="test-pack-explorer__notice test-pack-explorer__notice--gap">
            <summary>
              Известные ограничения: {data.pack.knownProductGaps.length}
            </summary>
            <p className="hint">
              Эти проверки остаются в полном запуске и могут падать ожидаемо:
              это не выдано за зелёный результат.
            </p>
            <ul>
              {data.pack.knownProductGaps.map((gap) => (
                <li key={gap.id}>
                  <code>{gap.sourcePath}</code> — {gap.reason}
                </li>
              ))}
            </ul>
          </details>
        )}

      {data.pack.heavyFixtures !== undefined &&
        data.pack.heavyFixtures.length > 0 && (
          <details className="test-pack-explorer__notice test-pack-explorer__notice--heavy">
            <summary>
              Тяжёлые временные файлы: {data.pack.heavyFixtures.length}
            </summary>
            <ul>
              {data.pack.heavyFixtures.map((fixture) => (
                <li key={fixture.sourcePath}>
                  <code>{fixture.sourcePath}</code> — {formatBytes(fixture.bytes)}; {fixture.reason}
                </li>
              ))}
            </ul>
          </details>
        )}

      <label className="test-pack-explorer__search">
        Поиск среди автотестов
        <input
          type="search"
          placeholder="название, ID, файл, тег или Playwright-проект"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>

      {branches.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state__title">▸ Автотесты не найдены</div>
          <div className="empty-state__hint">Очисти или измени запрос.</div>
        </div>
      ) : (
        <div className="test-pack-explorer__tree">
          {branches.map((branch) => {
            const projectKey = `project:${branch.id}`;
            const projectOpen = openProjects.has(branch.id) || normalizedQuery !== "";
            return (
              <article className="test-pack-branch" key={branch.id}>
                <div className="test-pack-branch__head">
                  <button
                    type="button"
                    className="test-pack-branch__toggle"
                    onClick={() => toggleProject(branch.id)}
                    aria-expanded={projectOpen}
                  >
                    <span aria-hidden="true">{projectOpen ? "⌄" : "›"}</span>
                    <strong>{branch.id}</strong>
                    <span className="hint">{branch.tests} тестов · {branch.files.length} файлов</span>
                  </button>
                  <button
                    type="button"
                    className="btn-sm"
                    disabled={running !== null}
                    onClick={() => void run({ kind: "project", project: branch.id }, `проект ${branch.id}`)}
                  >
                    {running === projectKey ? "Запускаю…" : "▶ Запустить"}
                  </button>
                </div>
                {projectOpen && (
                  <div className="test-pack-branch__files">
                    {branch.files.map(({ file, tests }) => {
                      const fileKey = `${branch.id}:${file}`;
                      const runningKey = `file:${branch.id}:${file}`;
                      const fileOpen = openFiles.has(fileKey) || normalizedQuery !== "";
                      return (
                        <div className="test-pack-file" key={fileKey}>
                          <div className="test-pack-file__head">
                            <button
                              type="button"
                              className="test-pack-file__toggle"
                              onClick={() => toggleFile(fileKey)}
                              aria-expanded={fileOpen}
                            >
                              <span aria-hidden="true">{fileOpen ? "⌄" : "›"}</span>
                              <code>{file}</code>
                              <span className="hint">{tests.length} тестов</span>
                            </button>
                            <button
                              type="button"
                              className="link-button"
                              disabled={running !== null}
                              onClick={() =>
                                void run(
                                  { kind: "file", file, project: branch.id },
                                  `файл ${file} в проекте ${branch.id}`,
                                )
                              }
                            >
                              {running === runningKey ? "Запускаю…" : "▶ файл"}
                            </button>
                          </div>
                          {fileOpen && (
                            <ul className="test-pack-tests">
                              {tests.map((test) => {
                                const testKey = `test:${test.id}`;
                                return (
                                  <li key={test.id}>
                                    <div>
                                      <strong>{test.title}</strong>
                                      <span className="hint">
                                        {test.id} · строка {test.line}
                                        {test.tags.length > 0 ? ` · ${test.tags.join(", ")}` : ""}
                                      </span>
                                    </div>
                                    <button
                                      type="button"
                                      className="link-button"
                                      disabled={running !== null}
                                      onClick={() => void run({ kind: "test", testId: test.id }, test.title)}
                                    >
                                      {running === testKey ? "Запускаю…" : "▶ тест"}
                                    </button>
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
