import { DEFAULT_TASK_BUDGET, TASK_ACTIONS } from './index.js';
import type { CreateProjectInput, CreateTaskInput, PostMessageInput, TaskActionInput, TaskBudget } from './index.js';
export const INPUT_LIMITS = Object.freeze({ name: 120, description: 4_000, title: 200, request: 20_000, message: 20_000, criteria: 50, criterion: 2_000, page: 100 });
export class ValidationError extends Error {
  readonly code = 'VALIDATION_ERROR';
  constructor(message: string) { super(message); this.name = 'ValidationError'; }
}
function fail(message: string): never { throw new ValidationError(message); }
function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail('Expected a JSON object');
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) if (!keys.includes(key)) fail(`Unknown field: ${key}`);
  return record;
}
function text(value: unknown, field: string, maximum: number, nonempty = true): string {
  if (typeof value !== 'string') fail(`${field} must be a string`);
  if (value.length > maximum) fail(`${field} exceeds ${maximum} characters`);
  if (nonempty && !value.trim()) fail(`${field} must not be blank`);
  if (value.includes('\u0000')) fail(`${field} must not contain NUL`);
  return value.trim();
}
export function parseUuid(value: unknown, field = 'id'): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) fail(`${field} must be a UUID`);
  return value.toLowerCase();
}
function positiveInteger(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) fail(`${field} must be a positive safe integer`);
  return value;
}
export function parseBudget(value: unknown): TaskBudget {
  if (value === undefined) return { ...DEFAULT_TASK_BUDGET };
  const item = object(value, ['token_limit', 'wall_time_seconds', 'max_parallel_agents']);
  return {
    token_limit: item.token_limit === undefined ? DEFAULT_TASK_BUDGET.token_limit : positiveInteger(item.token_limit, 'budget.token_limit'),
    wall_time_seconds: item.wall_time_seconds === undefined ? DEFAULT_TASK_BUDGET.wall_time_seconds : positiveInteger(item.wall_time_seconds, 'budget.wall_time_seconds'),
    max_parallel_agents: item.max_parallel_agents === undefined ? DEFAULT_TASK_BUDGET.max_parallel_agents : positiveInteger(item.max_parallel_agents, 'budget.max_parallel_agents'),
  };
}
export function parseCreateProject(value: unknown): Required<CreateProjectInput> {
  const item = object(value, ['name', 'description']);
  return { name: text(item.name, 'name', INPUT_LIMITS.name), description: item.description === undefined ? '' : text(item.description, 'description', INPUT_LIMITS.description, false) };
}
export function parseCreateTask(value: unknown): Omit<Required<CreateTaskInput>, 'budget'> & { budget: TaskBudget } {
  const item = object(value, ['project_id', 'title', 'request', 'acceptance_criteria', 'budget']);
  const criteria = item.acceptance_criteria === undefined ? [] : item.acceptance_criteria;
  if (!Array.isArray(criteria) || criteria.length > INPUT_LIMITS.criteria) fail(`acceptance_criteria must be an array of at most ${INPUT_LIMITS.criteria} items`);
  return {
    project_id: parseUuid(item.project_id, 'project_id'), title: text(item.title, 'title', INPUT_LIMITS.title),
    request: text(item.request, 'request', INPUT_LIMITS.request, false),
    acceptance_criteria: criteria.map((criterion: unknown) => text(criterion, 'criterion', INPUT_LIMITS.criterion)), budget: parseBudget(item.budget),
  };
}
export function parsePostMessage(value: unknown): PostMessageInput {
  const item = object(value, ['content', 'expected_version']);
  return { content: text(item.content, 'content', INPUT_LIMITS.message), expected_version: positiveInteger(item.expected_version, 'expected_version') };
}
export function parseTaskAction(value: unknown): TaskActionInput {
  const item = object(value, ['action', 'expected_version']);
  if (!TASK_ACTIONS.includes(item.action as TaskActionInput['action'])) fail('Unsupported task action');
  return { action: item.action as TaskActionInput['action'], expected_version: positiveInteger(item.expected_version, 'expected_version') };
}
export function parseLimit(value: unknown): number {
  if (value === undefined) return INPUT_LIMITS.page;
  if (typeof value !== 'string' || !/^[1-9]\d{0,2}$/.test(value) || Number(value) > INPUT_LIMITS.page) fail('limit must be an integer between 1 and 100');
  return Number(value);
}
export function parseAfter(value: unknown): number {
  if (value === undefined) return 0;
  if (typeof value !== 'string' || !/^\d{1,16}$/.test(value) || !Number.isSafeInteger(Number(value))) fail('after must be a nonnegative safe integer');
  return Number(value);
}
export function parseQuery(value: unknown, allowed: readonly string[]): Record<string, unknown> { return object(value, allowed); }
