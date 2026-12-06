import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { api, ApiError, errorText, isAbort } from "./api.ts";
import { useMutationSignal, usePagedResource, useResource } from "./hooks.ts";
import { firstPage, mergeItems, PAGE_SIZE } from "./pagination.ts";
import {
  criteriaError,
  formatDate,
  parseCriteria,
  statusLabels,
} from "./task-policy.ts";
import type { Diagnostics, NewTask, Project, Task } from "./types.ts";
import { TaskWorkspace } from "./TaskWorkspace.tsx";
import { Empty, Icon, Modal, Notice, Status } from "./ui.tsx";

function ProjectForm({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (project: Project) => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useMutationSignal();
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || busy) return;
    const operation = request();
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ project: Project }>("/projects", {
        signal: operation.signal,
        body: { name: name.trim(), description: description.trim() },
      });
      if (!operation.signal.aborted) onCreated(result.project);
    } catch (error) {
      if (!isAbort(error)) setError(errorText(error));
    } finally {
      operation.done();
      if (!operation.signal.aborted) setBusy(false);
    }
  }
  return (
    <Modal
      title="Новый проект"
      description="Общее пространство для режима, аддона или сборки."
      onClose={onClose}
    >
      <form onSubmit={submit} className="stack-form">
        <label>
          Название проекта
          <input
            autoFocus
            required
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Например, мой sandbox"
          />
        </label>
        <label>
          Описание <span className="optional">необязательно</span>
          <textarea
            rows={3}
            maxLength={4000}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="Что вы разрабатываете и для кого"
          />
        </label>
        <p className="form-hint">
          Проект и его задачи сохраняются локально через control API.
        </p>
        {error && <Notice>{error}</Notice>}
        <div className="form-actions">
          <button type="button" className="button secondary" onClick={onClose}>
            Отмена
          </button>
          <button className="button primary" disabled={busy || !name.trim()}>
            {busy ? "Создаём…" : "Создать проект"}
            <Icon name="arrow" />
          </button>
        </div>
      </form>
    </Modal>
  );
}

function TaskForm({
  project,
  onClose,
  onCreated,
}: {
  project: Project;
  onClose: () => void;
  onCreated: (task: Task) => void;
}) {
  const [title, setTitle] = useState("");
  const [requestText, setRequestText] = useState("");
  const [criteria, setCriteria] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useMutationSignal();
  const parsedCriteria = parseCriteria(criteria);
  const criteriaProblem = criteriaError(parsedCriteria);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (
      !title.trim() ||
      !requestText.trim() ||
      !parsedCriteria.length ||
      criteriaProblem ||
      busy
    )
      return;
    const operation = request();
    setBusy(true);
    setError(null);
    const body: NewTask = {
      project_id: project.id,
      title: title.trim(),
      request: requestText.trim(),
      acceptance_criteria: parsedCriteria,
    };
    try {
      const result = await api<{ task: Task }>("/tasks", {
        signal: operation.signal,
        body,
      });
      if (!operation.signal.aborted) onCreated(result.task);
    } catch (error) {
      if (!isAbort(error)) setError(errorText(error));
    } finally {
      operation.done();
      if (!operation.signal.aborted) setBusy(false);
    }
  }
  return (
    <Modal
      title="Новая задача"
      description={`Проект: ${project.name}. Начните с результата, который хотите получить.`}
      onClose={onClose}
    >
      <form onSubmit={submit} className="stack-form">
        <label>
          Название
          <input
            autoFocus
            required
            maxLength={200}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Что нужно сделать"
          />
        </label>
        <label>
          Запрос
          <textarea
            required
            rows={4}
            maxLength={20000}
            value={requestText}
            onChange={(event) => setRequestText(event.target.value)}
            placeholder="Опишите поведение, ограничения и важные детали"
          />
        </label>
        <label>
          Критерии приёмки
          <textarea
            required
            rows={3}
            maxLength={16000}
            value={criteria}
            onChange={(event) => setCriteria(event.target.value)}
            placeholder={
              "Каждый критерий с новой строки\nКак вы поймёте, что задача выполнена?"
            }
          />
          <span className="form-hint">
            {criteriaProblem ??
              `Один проверяемый результат на строку · ${parsedCriteria.length} критериев`}
          </span>
        </label>
        <div className="inline-note">
          Задача будет создана как черновик. Исполнитель модели пока не
          подключён.
        </div>
        {error && <Notice>{error}</Notice>}
        <div className="form-actions">
          <button type="button" className="button secondary" onClick={onClose}>
            Отмена
          </button>
          <button
            className="button primary"
            disabled={
              busy ||
              !title.trim() ||
              !requestText.trim() ||
              !parsedCriteria.length ||
              !!criteriaProblem
            }
          >
            {busy ? "Сохраняем…" : "Создать задачу"}
            <Icon name="arrow" />
          </button>
        </div>
      </form>
    </Modal>
  );
}

function RuntimePanel({ onClose }: { onClose: () => void }) {
  const resource = useResource<Diagnostics>("diagnostics", (signal) =>
    api("/runtime/diagnostics", { signal }),
  );
  const labels = {
    ready: "Доступно",
    missing: "Отсутствует",
    unknown: "Неизвестно",
    error: "Ошибка",
  };
  return (
    <Modal
      wide
      title="Диагностика runtime"
      description="Проверка локальных зависимостей по запросу. Ничего не запускает и не устанавливает."
      onClose={onClose}
    >
      <div className="diagnostics-toolbar">
        <span className="mono">GET /api/runtime/diagnostics</span>
        <button
          className="button secondary"
          disabled={resource.loading}
          onClick={resource.reload}
        >
          <Icon name="refresh" />
          {resource.loading ? "Проверяем…" : "Обновить"}
        </button>
      </div>
      {resource.loading && !resource.data && (
        <p role="status" className="loading-line">
          Собираем состояние окружения…
        </p>
      )}
      {resource.error && (
        <Notice retry={resource.reload}>{resource.error}</Notice>
      )}
      {resource.data && (
        <>
          <div className="runtime-context">
            <span className="eyebrow">КОНТЕКСТ ВЫПОЛНЕНИЯ</span>
            <strong>
              {resource.data.execution_context === "container"
                ? "Контейнер"
                : "Хост"}
            </strong>
            <p>
              Результаты относятся к окружению процесса control:{" "}
              <span className="mono">{resource.data.execution_context}</span>.
            </p>
            <div className="system-spec">
              <span>
                {resource.data.system.platform} / {resource.data.system.arch}
              </span>
              <span>{resource.data.system.cpu_count} CPU</span>
              <span>
                {(
                  resource.data.system.memory_total_bytes /
                  1024 ** 3
                ).toLocaleString("ru-RU", { maximumFractionDigits: 1 })}{" "}
                ГиБ RAM
              </span>
            </div>
          </div>
          <div className="diagnostics-list">
            {resource.data.checks.length === 0 && (
              <p className="muted">
                Диагностика вернула пустой список проверок.
              </p>
            )}
            {resource.data.checks.map((check) => (
              <section className="diagnostic" key={check.id}>
                <div className="diagnostic-top">
                  <code>{check.id}</code>
                  <span className={`check-status check-${check.status}`}>
                    {labels[check.status]}
                  </span>
                </div>
                <p>{check.summary}</p>
                {!!check.details?.length && (
                  <details>
                    <summary>Подробности</summary>
                    <pre>{check.details.join("\n")}</pre>
                  </details>
                )}
              </section>
            ))}
          </div>
          <p className="form-hint">
            Собрано {formatDate(resource.data.collected_at)} · API может
            использовать кеш до 60 секунд.
          </p>
        </>
      )}
      <div className="inline-note">
        Доступные зависимости не подтверждают подключение GMod. Игровой
        readiness в этом срезе неизвестен.
      </div>
    </Modal>
  );
}

function initialSelection(name: string): string {
  const value = new URLSearchParams(window.location.search).get(name) ?? "";
  return /^[0-9a-f-]{36}$/i.test(value) ? value : "";
}

export function App() {
  const [projectId, setProjectId] = useState(() => initialSelection("project"));
  const [taskId, setTaskId] = useState(() => initialSelection("task"));
  const boot = usePagedResource<Project>(
    "session",
    async (signal) => {
      await api("/session", { signal });
      const { projects } = await api<{ projects: Project[] }>(`/projects?limit=${PAGE_SIZE}`, { signal });
      const selected = projectId && !projects.some(project => project.id === projectId)
        ? (await api<{ project: Project }>(`/projects/${encodeURIComponent(projectId)}`, { signal })).project
        : undefined;
      return firstPage(projects, selected);
    },
    async (cursor, signal) => (await api<{ projects: Project[] }>(`/projects?limit=${PAGE_SIZE}&cursor=${encodeURIComponent(cursor)}`, { signal })).projects,
  );
  const [modal, setModal] = useState<"project" | "task" | "runtime" | null>(
    null,
  );
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("active");
  const projects = boot.data?.items ?? [];
  const activeProjectId = projectId || projects[0]?.id || "";
  const selectedProject = projects.find(
    (project) => project.id === activeProjectId,
  );
  const tasks = usePagedResource<Task>(
    boot.data && selectedProject ? `tasks:${activeProjectId}` : null,
    async (signal) => {
      const { tasks } = await api<{ tasks: Task[] }>(`/tasks?project_id=${encodeURIComponent(activeProjectId)}&limit=${PAGE_SIZE}`, { signal });
      let selected: Task | undefined;
      if (taskId && !tasks.some(task => task.id === taskId)) {
        try { selected = (await api<{ task: Task }>(`/tasks/${encodeURIComponent(taskId)}`, { signal })).task; }
        catch (error) { if (!(error instanceof ApiError && error.status === 404)) throw error; }
      }
      return firstPage(tasks, selected?.project_id === activeProjectId ? selected : undefined);
    },
    async (cursor, signal) => (await api<{ tasks: Task[] }>(`/tasks?project_id=${encodeURIComponent(activeProjectId)}&limit=${PAGE_SIZE}&cursor=${encodeURIComponent(cursor)}`, { signal })).tasks,
  );
  useEffect(() => {
    if (!boot.data || boot.error) return;
    const params = new URLSearchParams();
    if (activeProjectId) params.set("project", activeProjectId);
    if (taskId) params.set("task", taskId);
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${params.size ? `?${params}` : ""}`,
    );
  }, [activeProjectId, taskId, boot.data, boot.error]);
  function selectProject(id: string) {
    setProjectId(id);
    setTaskId("");
    setSearch("");
    setFilter("active");
  }
  const allTasks = tasks.data?.items ?? [];
  const visibleTasks = allTasks.filter(
    (task) =>
      (filter === "all" ||
        (filter === "active"
          ? task.status !== "archived"
          : task.status === filter)) &&
      `${task.title} ${task.request}`
        .toLocaleLowerCase("ru-RU")
        .includes(search.toLocaleLowerCase("ru-RU")),
  );
  const counts = {
    active: allTasks.filter(
      (task) => !["archived", "completed", "cancelled"].includes(task.status),
    ).length,
    queued: allTasks.filter((task) => task.status === "queued").length,
  };

  return (
    <div className="app-shell">
      <a className="skip-link" href="#workspace">
        К рабочей области
      </a>
      <header className="topbar">
        <a
          className="brand"
          href="/"
          aria-label="VibeMod — рабочее пространство"
        >
          <span className="brand-mark">
            v<span>m</span>
          </span>
          <strong>VibeMod</strong>
          <span className="brand-tag">LOCAL</span>
        </a>
        <div className="header-breadcrumb">
          <span>Рабочее пространство</span>
          <span className="slash">/</span>
          <strong>{selectedProject?.name ?? "Проекты"}</strong>
        </div>
        <button
          className="button runtime-button"
          aria-label="Диагностика runtime"
          onClick={() => setModal("runtime")}
          disabled={!boot.data}
        >
          <Icon name="activity" />
          <span>Диагностика</span>
          <span className="key-hint">runtime</span>
        </button>
      </header>
      <div className="workspace-grid">
        <aside className="sidebar" aria-label="Проекты и задачи">
          <div className="project-picker">
            <div className="section-caption">
              <span>ПРОЕКТ</span>
              <button
                className="icon-button"
                aria-label="Создать проект"
                title="Создать проект"
                onClick={() => setModal("project")}
                disabled={!boot.data}
              >
                <Icon name="plus" size={16} />
              </button>
            </div>
            <label className="sr-only" htmlFor="project-select">
              Выбрать проект
            </label>
            <div className="project-select-wrap">
              <Icon name="folder" />
              <select
                id="project-select"
                value={selectedProject ? activeProjectId : ""}
                onChange={(event) => selectProject(event.target.value)}
                disabled={!projects.length}
              >
                <option value="" disabled>
                  {boot.loading ? "Загрузка…" : "Нет проектов"}
                </option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </div>
            {selectedProject?.description && (
              <p className="project-description">
                {selectedProject.description}
              </p>
            )}
            {boot.moreError && <Notice retry={boot.loadMore}>{boot.moreError}</Notice>}
            {boot.data?.hasMore && (
              <button className="button text-button" onClick={() => void boot.loadMore()} disabled={boot.loading || boot.moreLoading}>
                {boot.moreLoading ? "Загружаем проекты…" : "Ещё проекты"}
              </button>
            )}
          </div>
          <div className="task-list-heading">
            <div>
              <h1>
                Задачи <span className="count">{allTasks.length}{tasks.data?.hasMore ? "+" : ""}</span>
              </h1>
              <p>От идеи к проверенному результату</p>
            </div>
            <button
              className="icon-button add-task"
              aria-label="Создать задачу"
              title="Создать задачу"
              onClick={() => setModal("task")}
              disabled={!selectedProject}
            >
              <Icon name="plus" />
            </button>
          </div>
          <div className="task-tools">
            <label className="search-box">
              <Icon name="search" size={16} />
              <span className="sr-only">Поиск задач</span>
              <input
                type="search"
                placeholder="Поиск по задачам…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
            <label className="filter-label">
              <span>Статус</span>
              <select
                aria-label="Фильтр задач по статусу"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              >
                <option value="active">Без архива</option>
                <option value="all">Все задачи</option>
                {Object.entries(statusLabels).map(([status, label]) => (
                  <option key={status} value={status}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div
            className="task-list"
            aria-label="Список задач"
            aria-busy={tasks.loading}
          >
            {tasks.error && <Notice retry={tasks.reload}>{tasks.error}</Notice>}
            {tasks.loading && !tasks.data && (
              <p className="sidebar-hint" role="status">
                Загружаем задачи…
              </p>
            )}
            {!tasks.loading && !tasks.error && visibleTasks.length === 0 && (
              <div className="list-empty">
                <span className="mini-plus">+</span>
                <strong>
                  {search || !["active", "all"].includes(filter)
                    ? "Ничего не найдено"
                    : "Здесь начнётся работа"}
                </strong>
                <p>
                  {search || !["active", "all"].includes(filter)
                    ? "Измените запрос или фильтр."
                    : selectedProject
                      ? "Создайте первую задачу проекта."
                      : "Сначала создайте проект."}
                </p>
                {(search || filter !== "active") && (
                  <button
                    className="button text-button"
                    onClick={() => {
                      setSearch("");
                      setFilter("active");
                    }}
                  >
                    Сбросить фильтры
                  </button>
                )}
              </div>
            )}
            {visibleTasks.map((task) => (
              <button
                key={task.id}
                className={`task-card ${taskId === task.id ? "selected" : ""}`}
                onClick={() => setTaskId(task.id)}
                aria-current={taskId === task.id ? "page" : undefined}
              >
                <div className="task-card-meta">
                  <span className="mono">{task.id.slice(0, 8)}</span>
                  <span>v{task.version}</span>
                </div>
                <strong>{task.title}</strong>
                <p>{task.request}</p>
                <div className="task-card-footer">
                  <Status status={task.status} />
                  <time dateTime={task.updated_at}>
                    {formatDate(task.updated_at)}
                  </time>
                </div>
              </button>
            ))}
            {tasks.moreError && <Notice retry={tasks.loadMore}>{tasks.moreError}</Notice>}
            {tasks.data?.hasMore && (
              <>
                <p className="sidebar-hint">Поиск и счётчики охватывают загруженные задачи.</p>
                <button className="button secondary" onClick={() => void tasks.loadMore()} disabled={tasks.loading || tasks.moreLoading}>
                  {tasks.moreLoading ? "Загружаем задачи…" : "Ещё задачи"}
                </button>
              </>
            )}
          </div>
          <div className="sidebar-footer">
            <span className="local-indicator" />
            <div>
              <strong>На вашей машине</strong>
              <span>Self-hosted · Локальное хранение</span>
            </div>
            <button
              className="icon-button"
              title="Обновить список"
              aria-label="Обновить список задач"
              onClick={tasks.reload}
              disabled={tasks.loading || !selectedProject}
            >
              <Icon name="refresh" size={16} />
            </button>
          </div>
        </aside>
        <main id="workspace" className="main-workspace" tabIndex={-1}>
          {boot.error ? (
            <div className="center-content">
              <Empty
                eyebrow="CONTROL API"
                title="Не удалось открыть workspace"
                action={
                  <button className="button primary" onClick={boot.reload}>
                    Повторить подключение
                    <Icon name="refresh" />
                  </button>
                }
              >
                <p>{boot.error}</p>
              </Empty>
            </div>
          ) : boot.loading && !boot.data ? (
            <div className="center-content" role="status">
              <span className="loader" />
              <p className="muted">Открываем локальную сессию…</p>
            </div>
          ) : taskId && selectedProject ? (
            <TaskWorkspace
              key={`${activeProjectId}:${taskId}`}
              taskId={taskId}
              project={selectedProject}
              onChanged={tasks.reload}
              onBack={() => setTaskId("")}
            />
          ) : (
            <div className="welcome">
              <div className="workspace-topline">
                <span className="eyebrow">WORKSPACE / TASKS</span>
                <span className="mono">локальный control</span>
              </div>
              <Empty
                eyebrow={
                  selectedProject
                    ? selectedProject.name
                    : "ВАШЕ ЛОКАЛЬНОЕ ПРОСТРАНСТВО"
                }
                title={
                  selectedProject
                    ? "Что создадим дальше?"
                    : "Начните со своего проекта"
                }
                action={
                  <button
                    className="button primary"
                    onClick={() =>
                      setModal(selectedProject ? "task" : "project")
                    }
                  >
                    <Icon name="plus" />
                    {selectedProject ? "Новая задача" : "Создать проект"}
                  </button>
                }
              >
                <p>
                  {selectedProject
                    ? "Выберите задачу слева или опишите новую. Запрос, критерии и диалог останутся в вашем проекте."
                    : "Соберите задачи режима, аддона или сборки в одном месте. Всё хранится локально под вашим контролем."}
                </p>
              </Empty>
              <div className="welcome-bottom">
                <div>
                  <span className="eyebrow">СНАЧАЛА — ЯСНАЯ ЦЕЛЬ</span>
                  <h3>Запрос. Критерии. Контекст.</h3>
                  <p>
                    Сохраните, что должно работать и как это проверить. Затем
                    отправьте задачу в очередь.
                  </p>
                </div>
                <div className="workspace-facts">
                  <div>
                    <span>Активных задач</span>
                    <strong>{counts.active}</strong>
                  </div>
                  <div>
                    <span>Ожидают в очереди</span>
                    <strong>{counts.queued}</strong>
                  </div>
                  <div>
                    <span>Исполнитель модели</span>
                    <strong className="muted">Не подключён</strong>
                  </div>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
      <footer className="statusbar">
        <span>
          <span className={`connection-dot ${boot.data ? "connected" : ""}`} />
          {boot.data ? "Локальная сессия открыта" : "Подключение к control"}
        </span>
        <span>
          Executor не подключён<span className="footer-separator">/</span>GMod:
          состояние неизвестно
        </span>
        <span className="mono">VIBEMOD 0.1</span>
      </footer>
      {modal === "project" && (
        <ProjectForm
          onClose={() => setModal(null)}
          onCreated={(project) => {
            boot.update((data) => ({ ...data, items: mergeItems(data.items, [project]) }));
            setProjectId(project.id);
            setTaskId("");
            setSearch("");
            setFilter("active");
            setModal(null);
          }}
        />
      )}
      {modal === "task" && selectedProject && (
        <TaskForm
          project={selectedProject}
          onClose={() => setModal(null)}
          onCreated={(task) => {
            setTaskId(task.id);
            setSearch("");
            setFilter("active");
            tasks.reload();
            setModal(null);
          }}
        />
      )}
      {modal === "runtime" && <RuntimePanel onClose={() => setModal(null)} />}
    </div>
  );
}
