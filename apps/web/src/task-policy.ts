import type { Task, TaskAction, TaskStatus } from "./types.ts";

export const statusLabels: Record<TaskStatus, string> = {
  draft: "Черновик",
  clarifying: "Уточнение",
  queued: "В очереди",
  running: "Выполняется",
  awaiting_acceptance: "Ждёт приёмки",
  accepted: "Принята",
  completed: "Завершена",
  paused: "На паузе",
  blocked: "Заблокирована",
  failed: "Ошибка",
  cancelled: "Отменена",
  archived: "В архиве",
};

export const actionLabels: Record<TaskAction, string> = {
  clarify: "К уточнению",
  queue: "В очередь",
  pause: "Пауза",
  resume: "Продолжить",
  cancel: "Отменить",
  archive: "В архив",
};

const sources: Record<TaskAction, readonly TaskStatus[]> = {
  clarify: ["draft"],
  queue: ["draft", "clarifying"],
  pause: [
    "draft",
    "clarifying",
    "queued",
    "running",
    "blocked",
    "awaiting_acceptance",
  ],
  resume: ["paused"],
  cancel: [
    "draft",
    "clarifying",
    "queued",
    "running",
    "paused",
    "blocked",
    "failed",
    "awaiting_acceptance",
  ],
  archive: ["completed", "cancelled", "failed"],
};

export function actionReason(task: Task, action: TaskAction): string | null {
  if (!sources[action].includes(task.status))
    return `Недоступно для статуса «${statusLabels[task.status]}».`;
  if (
    action === "queue" &&
    (!task.request.trim() ||
      !task.acceptance_criteria.some((criterion) => criterion.trim()))
  ) {
    return "Для очереди нужны запрос и хотя бы один непустой критерий приёмки.";
  }
  return null;
}

export function canMessage(status: TaskStatus): boolean {
  return !["archived", "cancelled", "completed", "accepted"].includes(status);
}

export function parseCriteria(value: string): string[] {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

export function criteriaError(criteria: string[]): string | null {
  if (criteria.length > 50) return "Допускается не более 50 критериев приёмки.";
  if (criteria.some((criterion) => criterion.length > 2000))
    return "Каждый критерий должен быть не длиннее 2000 символов.";
  return null;
}

export function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return value;
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}
