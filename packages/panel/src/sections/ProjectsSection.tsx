import { useState } from "react";
import "../styles/projects.css";
import { ApiError } from "../api";
import {
  activateProject,
  activateTarget,
  deleteProject,
  deleteTarget,
  getActiveProject,
  listProjects,
  type ProjectDoc,
  type TargetProfile,
} from "../api/projects";
import { ApiErrorBanner } from "../components/Banner";
import { listTestPacks, type RegisteredTestPack } from "../api/testPacks";
import { BrowserProfilesPanel } from "../components/BrowserProfilesPanel";
import { confirmDialog } from "../components/ConfirmModal";
import { LiveDot } from "../components/LiveDot";
import { ProjectModal } from "../components/ProjectModal";
import { ProjectPacksPanel } from "../components/ProjectPacksPanel";
import { SkeletonRows } from "../components/Skeleton";
import {
  isLogSourceMuted,
  logSourceBadgeLabel,
  TargetLogSourcePanel,
} from "../components/TargetLogSourcePanel";
import { TargetModal } from "../components/TargetModal";
import { pushErrorToast, pushSuccessToast } from "../components/Toast";
import { emitGlobalRefresh, useFetch } from "../hooks";

/** Открытая модалка цели: под каким проектом и какую цель правим (или новая). */
interface TargetModalState {
  projectId: string;
  editing?: TargetProfile;
}

/** Одна строка метаданных цели (подпись + значение, «—» если пусто). */
function TargetMeta({
  label,
  value,
}: {
  label: string;
  value?: string;
}): JSX.Element {
  return (
    <div className="target-card__meta-item">
      <span className="target-card__meta-k">{label}</span>
      {value !== undefined && value !== "" ? (
        <span className="target-card__meta-v">{value}</span>
      ) : (
        <span className="hint">—</span>
      )}
    </div>
  );
}

/** Карточка одной цели проекта (сайт + креды) + действия. */
function TargetCard({
  projectId,
  target,
  isActive,
  busy,
  onActivate,
  onEdit,
  onDelete,
  onLogSourceChanged,
}: {
  projectId: string;
  target: TargetProfile;
  isActive: boolean;
  busy: boolean;
  onActivate: () => void;
  onEdit: () => void;
  onDelete: () => void;
  /** Рефреш списка проектов после сохранения/сброса источника логов цели. */
  onLogSourceChanged: () => void;
}): JSX.Element {
  const [logOpen, setLogOpen] = useState(false);
  return (
    <div className={`target-card ${isActive ? "target-card--active" : ""}`}>
      <div className="target-card__head">
        <strong className="target-card__name">{target.name}</strong>
        <span
          className="chip chip--muted"
          title="Внутренний технический код цели"
        >
          код: {target.env}
        </span>
        <span
          className={`chip ${target.riskClass === "live" ? "chip--warn" : "chip--muted"}`}
        >
          {target.riskClass === "live" ? "живой сайт" : "безопасная цель"}
        </span>
        <span
          className={`chip ${isLogSourceMuted(target) ? "chip--muted" : ""}`}
          title="Источник серверных логов, настроенный для этой цели"
        >
          {logSourceBadgeLabel(target)}
        </span>
        {isActive && (
          <span
            className="badge"
            style={{ color: "var(--c-ok)" }}
            title="Активная цель проекта"
          >
            <span className="badge__dot" aria-hidden="true" />
            активна
          </span>
        )}
      </div>
      <div className="target-card__meta">
        <TargetMeta label="веб" value={target.webUrl} />
        <TargetMeta label="API" value={target.apiUrl} />
        <TargetMeta label="админка" value={target.adminUrl} />
        <TargetMeta label="cookie" value={target.sessionCookieName} />
        <TargetMeta label="домен cookie" value={target.sessionCookieDomain} />
      </div>
      {target.note !== undefined && target.note !== "" && (
        <p className="hint">{target.note}</p>
      )}
      <div className="target-card__actions">
        <button
          type="button"
          className="btn-sm"
          disabled={busy || isActive}
          onClick={onActivate}
          title={
            isActive ? "Цель уже активна" : "Сделать активной целью проекта"
          }
        >
          {isActive ? "активна" : "Сделать активной"}
        </button>
        <button
          type="button"
          className="btn-sm"
          disabled={busy}
          onClick={onEdit}
        >
          Изменить
        </button>
        <button
          type="button"
          className="btn-sm"
          onClick={() => setLogOpen((v) => !v)}
          aria-expanded={logOpen}
        >
          Источник логов {logOpen ? "▴" : "▾"}
        </button>
        <button
          type="button"
          className="btn-sm btn-sm--danger"
          disabled={busy}
          onClick={onDelete}
        >
          {busy ? "…" : "Удалить"}
        </button>
      </div>
      {logOpen && (
        <TargetLogSourcePanel
          projectId={projectId}
          target={target}
          onSaved={onLogSourceChanged}
        />
      )}
    </div>
  );
}

/** Карточка проекта: шапка + список целей + действия проекта. */
function ProjectCard({
  project,
  isActive,
  busy,
  busyTargets,
  onActivateProject,
  onEditProject,
  onDeleteProject,
  onAddTarget,
  onActivateTarget,
  onEditTarget,
  onDeleteTarget,
  onLogSourceChanged,
  registry,
  registryLoading,
  registryError,
  onRegistryRetry,
  onPacksSaved,
}: {
  project: ProjectDoc;
  isActive: boolean;
  busy: boolean;
  busyTargets: Set<string>;
  onActivateProject: () => void;
  onEditProject: () => void;
  onDeleteProject: () => void;
  onAddTarget: () => void;
  onActivateTarget: (t: TargetProfile) => void;
  onEditTarget: (t: TargetProfile) => void;
  onDeleteTarget: (t: TargetProfile) => void;
  /** Рефреш списка проектов после сохранения/сброса источника логов любой цели. */
  onLogSourceChanged: () => void;
  registry: RegisteredTestPack[];
  registryLoading: boolean;
  registryError: unknown;
  onRegistryRetry: () => void;
  onPacksSaved: () => void;
}): JSX.Element {
  const targets = project.targets ?? [];
  return (
    <div className={`project-card ${isActive ? "project-card--active" : ""}`}>
      <div className="project-card__head">
        <strong className="project-card__title">{project.name}</strong>
        {project.isDefault === true && (
          <span className="chip chip--muted">по умолчанию</span>
        )}
        {isActive && (
          <span
            className="badge"
            style={{ color: "var(--c-ok)" }}
            title="Активный проект — скоуп всей панели"
          >
            <span className="badge__dot" aria-hidden="true" />
            активен
          </span>
        )}
        <span className="project-card__count">
          {targets.length}{" "}
          {targets.length === 1
            ? "цель"
            : targets.length < 5
              ? "цели"
              : "целей"}
        </span>
      </div>

      {project.note !== undefined && project.note !== "" && (
        <p className="project-card__note hint">{project.note}</p>
      )}

      <div className="project-card__actions">
        <button
          type="button"
          className="btn-sm"
          disabled={busy || isActive}
          onClick={onActivateProject}
          title={isActive ? "Проект уже активен" : "Сделать проект активным"}
        >
          {isActive ? "активен" : "Сделать активным"}
        </button>
        <button
          type="button"
          className="btn-sm"
          disabled={busy}
          onClick={onEditProject}
        >
          Изменить
        </button>
        <button
          type="button"
          className="btn-sm btn-sm--danger"
          disabled={busy}
          onClick={onDeleteProject}
        >
          {busy ? "…" : "Удалить"}
        </button>
      </div>

      <ProjectPacksPanel
        project={project}
        registry={registry}
        loading={registryLoading}
        registryError={registryError}
        onRetry={onRegistryRetry}
        onSaved={onPacksSaved}
      />

      <div className="project-targets">
        <div className="project-targets__head">
          <span className="project-targets__title">Цели</span>
          <button type="button" className="btn-sm" onClick={onAddTarget}>
            ＋ Добавить цель
          </button>
        </div>
        {targets.length === 0 ? (
          <p className="hint">
            Целей пока нет — добавь сайт кнопкой выше. Аккаунт для проверки
            можно выбрать позже при создании или запуске теста.
          </p>
        ) : (
          <div className="target-list">
            {targets.map((t) => (
              <TargetCard
                key={t.id}
                projectId={project._id}
                target={t}
                isActive={t.id === project.activeTargetId}
                busy={busyTargets.has(t.id)}
                onActivate={() => onActivateTarget(t)}
                onEdit={() => onEditTarget(t)}
                onDelete={() => onDeleteTarget(t)}
                onLogSourceChanged={onLogSourceChanged}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Раздел «Проекты»: управление проектами (создать/править/удалить, сделать
 * активным) и их целями (сайт + креды: добавить/править/удалить, сделать
 * активной). Активный проект/цель скоупят все данные панели на бэке — смена
 * активного дёргает глобальный рефреш всех разделов.
 */
export function ProjectsSection(): JSX.Element {
  const packsQuery = useFetch((signal) => listTestPacks(signal));
  const projectsQuery = useFetch((signal) => listProjects(signal), {
    intervalMs: 20000,
  });
  const activeQuery = useFetch((signal) => getActiveProject(signal), {
    intervalMs: 20000,
  });
  const [projectModal, setProjectModal] = useState<"new" | ProjectDoc | null>(
    null,
  );
  const [targetModal, setTargetModal] = useState<TargetModalState | null>(null);
  const [busyProjects, setBusyProjects] = useState<Set<string>>(new Set());
  const [busyTargets, setBusyTargets] = useState<Set<string>>(new Set());

  const projects = projectsQuery.data?.projects ?? [];
  const activeProjectId = activeQuery.data?.project?._id ?? "";
  const showSkeleton = projectsQuery.loading && projectsQuery.data === null;

  const markProject = (id: string, on: boolean): void =>
    setBusyProjects((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const markTarget = (id: string, on: boolean): void =>
    setBusyTargets((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  /** Локальный рефреш списка проектов + активного (после CRUD без смены скоупа). */
  const refreshLocal = (): void => {
    projectsQuery.refresh();
    activeQuery.refresh();
  };

  const onActivateProject = async (p: ProjectDoc): Promise<void> => {
    markProject(p._id, true);
    try {
      await activateProject(p._id);
      pushSuccessToast(`Проект «${p.name}» активен`);
      emitGlobalRefresh({ clearData: true });
    } catch (err) {
      pushErrorToast(
        `Не удалось активировать: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      markProject(p._id, false);
    }
  };

  const onDeleteProject = async (p: ProjectDoc): Promise<void> => {
    const ok = await confirmDialog({
      title: `Удалить проект «${p.name}»?`,
      message:
        "Будут удалены проект и его цели. Историю прогонов и тестовые данные перед удалением лучше экспортировать: эта операция не должна восприниматься как очистка всей QA-базы.",
      confirmLabel: "Удалить",
      cancelLabel: "Отмена",
      danger: true,
    });
    if (!ok) return;
    markProject(p._id, true);
    try {
      await deleteProject(p._id);
      pushSuccessToast(`Проект «${p.name}» удалён`);
      emitGlobalRefresh();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        pushErrorToast("Нельзя удалить последний или дефолтный проект");
      } else {
        pushErrorToast(
          `Не удалось удалить: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } finally {
      markProject(p._id, false);
    }
  };

  const onActivateTarget = async (
    p: ProjectDoc,
    t: TargetProfile,
  ): Promise<void> => {
    markTarget(t.id, true);
    try {
      await activateTarget(p._id, t.id);
      pushSuccessToast(`Цель «${t.name}» активна`);
      emitGlobalRefresh();
    } catch (err) {
      pushErrorToast(
        `Не удалось активировать цель: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      markTarget(t.id, false);
    }
  };

  const onDeleteTarget = async (
    p: ProjectDoc,
    t: TargetProfile,
  ): Promise<void> => {
    const ok = await confirmDialog({
      title: `Удалить цель «${t.name}»?`,
      message: `${t.env} · ${t.webUrl}. Профиль сайта/кредов будет удалён из проекта.`,
      confirmLabel: "Удалить",
      cancelLabel: "Отмена",
      danger: true,
    });
    if (!ok) return;
    markTarget(t.id, true);
    try {
      await deleteTarget(p._id, t.id);
      pushSuccessToast(`Цель «${t.name}» удалена`);
      emitGlobalRefresh();
    } catch (err) {
      pushErrorToast(
        `Не удалось удалить цель: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      markTarget(t.id, false);
    }
  };

  return (
    <div className="page">
      <section
        className="panel-block"
        data-augmented-ui="tl-clip br-clip border"
      >
        <div className="panel-block__header">
          <h2>Проекты</h2>
          <div className="panel-block__header-actions">
            <LiveDot
              updatedAt={projectsQuery.updatedAt}
              intervalMs={20000}
              stalled={projectsQuery.error !== null}
            />
            {projectModal === null && (
              <button
                type="button"
                className="btn-sm"
                onClick={() => setProjectModal("new")}
              >
                ＋ Новый проект
              </button>
            )}
          </div>
        </div>

        <p className="help-lead">
          Проект объединяет сайты, тесты и аккаунты. Добавь хотя бы одну цель:
          достаточно названия и URL сайта; API, админка и cookie нужны только
          специальным сценариям с API, админкой или авторизацией.
        </p>

        {projectsQuery.error !== null && (
          <ApiErrorBanner error={projectsQuery.error} />
        )}

        {showSkeleton && <SkeletonRows rows={3} cols={4} />}

        {!showSkeleton &&
          projects.length === 0 &&
          projectsQuery.error === null && (
            <div className="empty-state">
              <div className="empty-state__title">▸ Проектов пока нет</div>
              <div className="empty-state__hint">
                Создай проект, добавь URL сайта и затем собери первый тест.
              </div>
            </div>
          )}

        {projects.length > 0 && (
          <div className="projects-list">
            {projects.map((p) => (
              <ProjectCard
                key={p._id}
                project={p}
                isActive={p._id === activeProjectId}
                busy={busyProjects.has(p._id)}
                busyTargets={busyTargets}
                onActivateProject={() => void onActivateProject(p)}
                onEditProject={() => setProjectModal(p)}
                onDeleteProject={() => void onDeleteProject(p)}
                onAddTarget={() => setTargetModal({ projectId: p._id })}
                onActivateTarget={(t) => void onActivateTarget(p, t)}
                onEditTarget={(t) =>
                  setTargetModal({ projectId: p._id, editing: t })
                }
                onDeleteTarget={(t) => void onDeleteTarget(p, t)}
                onLogSourceChanged={refreshLocal}
                registry={packsQuery.data?.packs ?? []}
                registryLoading={packsQuery.loading}
                registryError={packsQuery.error}
                onRegistryRetry={packsQuery.refresh}
                onPacksSaved={() => emitGlobalRefresh()}
              />
            ))}
          </div>
        )}
      </section>

      {projectModal !== null && (
        <ProjectModal
          editing={projectModal === "new" ? undefined : projectModal}
          onClose={() => setProjectModal(null)}
          onSaved={() => refreshLocal()}
        />
      )}

      {targetModal !== null && (
        <TargetModal
          projectId={targetModal.projectId}
          editing={targetModal.editing}
          onClose={() => setTargetModal(null)}
          onSaved={() => refreshLocal()}
        />
      )}

      <BrowserProfilesPanel />
    </div>
  );
}
