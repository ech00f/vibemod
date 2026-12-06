import { useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import { ApiError, api, errorText, isAbort } from "./api.ts";
import { useMutationSignal, useResource } from "./hooks.ts";
import {
  actionLabels,
  actionReason,
  canMessage,
  formatDate,
} from "./task-policy.ts";
import type {
  Message,
  Project,
  Task,
  TaskAction,
  TaskDetail,
} from "./types.ts";
import { Empty, Icon, Notice, Status } from "./ui.tsx";

const tabs = [
  ["overview", "Обзор"],
  ["dialog", "Диалог"],
  ["plan", "План"],
  ["agents", "Агенты"],
  ["checks", "Проверки"],
  ["changes", "Изменения"],
  ["context", "Контекст"],
] as const;
type Tab = (typeof tabs)[number][0];

function Budget({ task }: { task: Task }) {
  return (
    <section className="surface budget-panel">
      <div className="panel-heading">
        <h3>Лимиты задачи</h3>
        <span className="subtle-tag">Бюджет</span>
      </div>
      <div className="budget-grid">
        <div>
          <span>Токены</span>
          <strong>{task.budget.token_limit.toLocaleString("ru-RU")}</strong>
        </div>
        <div>
          <span>Время</span>
          <strong>
            {task.budget.wall_time_seconds.toLocaleString("ru-RU")}{" "}
            <small>сек.</small>
          </strong>
        </div>
        <div>
          <span>Параллельные агенты</span>
          <strong>{task.budget.max_parallel_agents}</strong>
        </div>
      </div>
      <p className="form-hint">
        Настроенные ограничения. Расход не измеряется: запусков ещё нет.
      </p>
    </section>
  );
}

function EventLog({ detail }: { detail: TaskDetail }) {
  return (
    <section className="surface">
      <div className="panel-heading">
        <h3>История задачи</h3>
        <span className="subtle-tag">События API</span>
      </div>
      {detail.events.length === 0 ? (
        <p className="muted">Событий пока нет.</p>
      ) : (
        <ol className="event-list">
          {detail.events
            .slice(-12)
            .reverse()
            .map((event) => (
              <li key={event.id}>
                <span className="event-marker" />
                <div>
                  <p>{event.summary}</p>
                  <div className="event-meta">
                    <time dateTime={event.created_at}>
                      {formatDate(event.created_at)}
                    </time>
                    <code>{event.kind}</code>
                    <span>#{event.id}</span>
                  </div>
                </div>
              </li>
            ))}
        </ol>
      )}
    </section>
  );
}

function Overview({
  detail,
  openDialog,
}: {
  detail: TaskDetail;
  openDialog: () => void;
}) {
  const task = detail.task;
  return (
    <div className="overview-layout">
      <div className="overview-main">
        <section className="surface request-panel">
          <div className="panel-heading">
            <h3>Исходный запрос</h3>
            <span className="subtle-tag">Цель задачи</span>
          </div>
          <p className="prose-text">{task.request}</p>
        </section>
        <section className="surface criteria-panel">
          <div className="panel-heading">
            <h3>
              Критерии приёмки{" "}
              <span className="count">{task.acceptance_criteria.length}</span>
            </h3>
            <span className="muted small">Проверок ещё нет</span>
          </div>
          {task.acceptance_criteria.length ? (
            <ol className="criteria-list">
              {task.acceptance_criteria.map((criterion, index) => (
                <li key={`${index}:${criterion}`}>
                  <span>{String(index + 1).padStart(2, "0")}</span>
                  <p>{criterion}</p>
                </li>
              ))}
            </ol>
          ) : (
            <p className="muted">
              Критерии не заданы. Поставить задачу в очередь пока нельзя.
            </p>
          )}
        </section>
        <EventLog detail={detail} />
      </div>
      <aside className="overview-aside">
        <Budget task={task} />
        <section className="surface next-step">
          <span className="eyebrow">ЧТО ДАЛЬШЕ</span>
          <h3>
            {task.status === "queued"
              ? "Задача ждёт executor"
              : task.status === "paused"
                ? "Работа на паузе"
                : "Сохраните важные детали"}
          </h3>
          <p>
            {task.status === "queued"
              ? "Очередь сохранена. Модель и исполнители пока не подключены; выполнение автоматически не начнётся."
              : task.status === "paused"
                ? "Состояние сохранено. Продолжение вернёт задачу к состоянию до паузы; исполнители модели пока не подключены."
                : "Дополните запрос в диалоге. Сообщения сохраняются отдельно для каждой задачи."}
          </p>
          <button className="button secondary" onClick={openDialog}>
            Открыть диалог
            <Icon name="arrow" size={16} />
          </button>
        </section>
        <div className="task-timestamps">
          <span>
            Создана{" "}
            <time dateTime={task.created_at}>
              {formatDate(task.created_at)}
            </time>
          </span>
          <span>
            Обновлена{" "}
            <time dateTime={task.updated_at}>
              {formatDate(task.updated_at)}
            </time>
          </span>
        </div>
      </aside>
    </div>
  );
}

function Conversation({
  detail,
  draft,
  onDraft,
  busy,
  submit,
}: {
  detail: TaskDetail;
  draft: string;
  onDraft: (draft: string) => void;
  busy: boolean;
  submit: (event: FormEvent) => void;
}) {
  const writable = canMessage(detail.task.status);
  return (
    <div className="conversation">
      <div className="conversation-stream">
        <div className="conversation-intro">
          <span className="eyebrow">ДИАЛОГ ЗАДАЧИ</span>
          <h2>Детали остаются в контексте</h2>
          <p>
            Исполнитель модели пока не подключён. Здесь можно сохранить
            уточнения; автоматических ответов пока нет.
          </p>
        </div>
        <article className="message original-message">
          <div className="message-heading">
            <span className="avatar">З</span>
            <strong>Исходный запрос</strong>
            <time dateTime={detail.task.created_at}>
              {formatDate(detail.task.created_at)}
            </time>
          </div>
          <p className="prose-text">{detail.task.request}</p>
        </article>
        {detail.messages.map((message: Message) => (
          <article
            className={`message message-${message.role}`}
            key={message.id}
          >
            <div className="message-heading">
              <span
                className={`avatar ${message.role === "system" ? "system-avatar" : ""}`}
              >
                {message.role === "user" ? "В" : "С"}
              </span>
              <strong>{message.role === "user" ? "Вы" : "Система"}</strong>
              <time dateTime={message.created_at}>
                {formatDate(message.created_at)}
              </time>
            </div>
            <p className="prose-text">{message.content}</p>
          </article>
        ))}
        {detail.messages.length === 0 && (
          <p className="conversation-empty">
            Уточнений пока нет. Первое сообщение появится здесь после
            сохранения.
          </p>
        )}
      </div>
      <form className="composer" onSubmit={submit}>
        <label htmlFor="message-draft">
          {writable ? "Дополнить задачу" : "Диалог закрыт для этого статуса"}
        </label>
        <textarea
          id="message-draft"
          rows={3}
          maxLength={20000}
          value={draft}
          disabled={!writable || busy}
          onChange={(event) => onDraft(event.target.value)}
          placeholder={
            writable
              ? "Уточнение, ограничение или важная деталь…"
              : "Сообщения остаются доступны для чтения"
          }
        />
        <div className="composer-bottom">
          <span>Сохранится в Task · без отправки модели</span>
          <button
            className="button primary"
            disabled={!writable || busy || !draft.trim()}
          >
            {busy ? "Сохраняем…" : "Сохранить сообщение"}
            <Icon name="arrow" size={16} />
          </button>
        </div>
      </form>
    </div>
  );
}

function Context({
  detail,
  project,
}: {
  detail: TaskDetail;
  project: Project;
}) {
  return (
    <div className="context-layout">
      <section className="surface">
        <div className="panel-heading">
          <h3>Идентичность задачи</h3>
          <span className="subtle-tag">Локальный API</span>
        </div>
        <dl className="identity-list">
          <div>
            <dt>Проект</dt>
            <dd>{project.name}</dd>
          </div>
          <div>
            <dt>Project ID</dt>
            <dd>
              <code>{project.id}</code>
            </dd>
          </div>
          <div>
            <dt>Task ID</dt>
            <dd>
              <code>{detail.task.id}</code>
            </dd>
          </div>
          <div>
            <dt>Версия Task</dt>
            <dd>v{detail.task.version}</dd>
          </div>
          <div>
            <dt>Создана</dt>
            <dd>{formatDate(detail.task.created_at)}</dd>
          </div>
          <div>
            <dt>Источник</dt>
            <dd>Control API · локальное хранилище</dd>
          </div>
        </dl>
      </section>
      <section className="surface">
        <span className="eyebrow">ПАМЯТЬ ПРОЕКТА</span>
        <h3>Связи появятся вместе с engine</h3>
        <p className="muted">
          Общая карта кода, решения и происхождение claims ещё не реализованы.
          Запрос, критерии, сообщения и история уже привязаны к этой Task.
        </p>
      </section>
    </div>
  );
}

export function TaskWorkspace({
  taskId,
  project,
  onChanged,
  onBack,
}: {
  taskId: string;
  project: Project;
  onChanged: () => void;
  onBack: () => void;
}) {
  const resource = useResource<TaskDetail>(`task:${taskId}`, async (signal) => {
    const detail = await api<TaskDetail>(
      `/tasks/${encodeURIComponent(taskId)}`,
      { signal },
    );
    if (detail.task.project_id !== project.id)
      throw new Error(
        "Эта задача относится к другому проекту. Выберите её в соответствующем проекте.",
      );
    return detail;
  });
  const [tab, setTab] = useState<Tab>("overview");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    text: string;
    kind: "error" | "info" | "success";
  } | null>(null);
  const [conflict, setConflict] = useState(false);
  const request = useMutationSignal();
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const detail = resource.data;

  function moveTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
    else if (event.key === "ArrowLeft")
      next = (index + tabs.length - 1) % tabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    else return;
    event.preventDefault();
    setTab(tabs[next][0]);
    tabRefs.current[next]?.focus();
  }

  async function mutate(action: TaskAction | "message") {
    if (!detail || busy || resource.loading || resource.error || conflict) return;
    if (
      action === "message" &&
      (!draft.trim() || !canMessage(detail.task.status))
    )
      return;
    if (action !== "message" && actionReason(detail.task, action)) return;
    const operation = request();
    setBusy(action);
    setNotice(null);
    try {
      if (action === "message") {
        await api(`/tasks/${encodeURIComponent(taskId)}/messages`, {
          signal: operation.signal,
          body: {
            content: draft.trim(),
            expected_version: detail.task.version,
          },
        });
        if (!operation.signal.aborted) setDraft("");
      } else {
        await api(`/tasks/${encodeURIComponent(taskId)}/actions`, {
          signal: operation.signal,
          body: { action, expected_version: detail.task.version },
        });
      }
      if (!operation.signal.aborted) {
        resource.reload();
        onChanged();
        setNotice({
          kind: "success",
          text:
            action === "message"
              ? "Сообщение сохранено."
              : "Состояние задачи сохранено.",
        });
      }
    } catch (error) {
      if (!operation.signal.aborted && !isAbort(error)) {
        if (error instanceof ApiError && error.status === 409) {
          setConflict(true);
          resource.reload();
          onChanged();
          setNotice({
            kind: "info",
            text: "Состояние изменилось. Перечитываем Task; текст сообщения сохранён. Проверьте новую версию перед повтором.",
          });
        } else setNotice({ kind: "error", text: errorText(error) });
      }
    } finally {
      operation.done();
      if (!operation.signal.aborted) setBusy(null);
    }
  }

  if (!detail)
    return (
      <div className="center-content">
        {resource.error ? (
          <Empty
            title="Не удалось открыть задачу"
            action={
              <div className="button-group">
                <button className="button secondary" onClick={onBack}>
                  К списку
                </button>
                <button className="button primary" onClick={resource.reload}>
                  Повторить
                </button>
              </div>
            }
          >
            <p>{resource.error}</p>
          </Empty>
        ) : (
          <>
            <span className="loader" />
            <p role="status" className="muted">
              Загружаем Task…
            </p>
          </>
        )}
      </div>
    );
  const disabled = !!busy || resource.loading || !!resource.error || conflict;
  return (
    <div className="task-workspace">
      <header className="task-header">
        <div className="task-breadcrumb">
          <button className="button text-button" onClick={onBack}>
            Задачи
          </button>
          <span>/</span>
          <span className="mono">{detail.task.id.slice(0, 8)}</span>
          <span className="version-tag">v{detail.task.version}</span>
          <button
            className="icon-button refresh-task"
            title="Обновить задачу"
            aria-label="Обновить задачу"
            onClick={() => {
              resource.reload();
              onChanged();
            }}
            disabled={!!busy || resource.loading}
          >
            <Icon name="refresh" size={16} />
          </button>
        </div>
        <div className="task-title-row">
          <h1>{detail.task.title}</h1>
          <Status status={detail.task.status} />
        </div>
        <div className="task-actions" aria-label="Действия с задачей">
          {(Object.keys(actionLabels) as TaskAction[]).map((action) => {
            const reason = actionReason(detail.task, action);
            return (
              <span key={action} title={reason ?? undefined}>
                <button
                  className={`button ${action === "queue" ? "primary" : action === "cancel" ? "danger-button" : "secondary"}`}
                  disabled={disabled || !!reason}
                  onClick={() => void mutate(action)}
                >
                  {busy === action ? "Сохраняем…" : actionLabels[action]}
                  {action === "queue" && <Icon name="arrow" size={15} />}
                </button>
              </span>
            );
          })}
        </div>
        {detail.task.status === "draft" &&
          !detail.task.acceptance_criteria.some((criterion) =>
            criterion.trim(),
          ) && (
            <p className="action-hint">
              Для очереди нужен хотя бы один критерий. В текущем API критерии
              задаются при создании Task.
            </p>
          )}
      </header>
      <div className="task-tabs" role="tablist" aria-label="Разделы задачи">
        {tabs.map(([id, label], index) => (
          <button
            key={id}
            ref={(element) => {
              tabRefs.current[index] = element;
            }}
            role="tab"
            id={`tab-${id}`}
            aria-controls={`panel-${id}`}
            aria-selected={tab === id}
            tabIndex={tab === id ? 0 : -1}
            className={tab === id ? "active" : ""}
            onClick={() => setTab(id)}
            onKeyDown={(event) => moveTab(event, index)}
          >
            {label}
            {id === "dialog" && detail.messages.length > 0 && (
              <span className="tab-count">{detail.messages.length}</span>
            )}
          </button>
        ))}
      </div>
      <div className="task-notices">
        {resource.error && (
          <Notice retry={resource.reload}>{resource.error}</Notice>
        )}
        {notice && <Notice kind={notice.kind}>{notice.text}</Notice>}
        {conflict && !resource.loading && !resource.error && (
          <div className="conflict-recovery">
            <span>
              Загружена версия v{detail.task.version}. Сверьте состояние и
              продолжите.
            </span>
            <button
              className="button secondary"
              onClick={() => {
                setConflict(false);
                setNotice(null);
              }}
            >
              Продолжить с v{detail.task.version}
            </button>
          </div>
        )}
        {resource.loading && (
          <p className="refreshing-note" role="status">
            Обновляем состояние…
          </p>
        )}
      </div>
      <section
        id={`panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`tab-${tab}`}
        tabIndex={0}
        className={`tab-panel panel-${tab}`}
      >
        {tab === "overview" && (
          <Overview detail={detail} openDialog={() => setTab("dialog")} />
        )}
        {tab === "dialog" && (
          <Conversation
            detail={detail}
            draft={draft}
            onDraft={setDraft}
            busy={disabled}
            submit={(event) => {
              event.preventDefault();
              void mutate("message");
            }}
          />
        )}
        {tab === "plan" && (
          <Empty eyebrow="ПЛАН И INTENTS" title="План ещё не построен">
            <p>
              Planner и executor модели пока не подключены. После подключения
              здесь появятся реальные шаги, зависимости и результаты.
            </p>
            <p className="empty-detail">
              Intents из API: {detail.intents.length} · Запусков:{" "}
              {detail.runs.length}
            </p>
          </Empty>
        )}
        {tab === "agents" && (
          <Empty
            eyebrow="ИСПОЛНИТЕЛИ И REVIEWERS"
            title="Назначенных агентов пока нет"
          >
            <p>
              Агентный engine ещё не подключён. Создание задачи и постановка в
              очередь сохраняют намерение, но не запускают модель.
            </p>
          </Empty>
        )}
        {tab === "checks" && (
          <Empty
            eyebrow="ПРОВЕРКИ И EVIDENCE"
            title="Работоспособность ещё не проверена"
          >
            <p>
              Нет игровых сценариев, кадров или независимого verdict. Критерии
              приёмки остаются непроверенными до появления реальных evidence.
            </p>
            <p className="empty-detail">
              Reviews из API: {detail.reviews.length}
            </p>
          </Empty>
        )}
        {tab === "changes" && (
          <Empty eyebrow="DIFF И GIT" title="Изменений пока нет">
            <p>
              У задачи ещё нет выполненных запусков, source snapshot или commit
              receipt. Здесь появятся реальные изменения и результат сохранения
              в Git.
            </p>
          </Empty>
        )}
        {tab === "context" && <Context detail={detail} project={project} />}
      </section>
    </div>
  );
}
