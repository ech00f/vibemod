import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  parseCreateProject, parseCreateTask, parsePostMessage, parseTaskAction, parseUuid,
} from '@vibemod/contracts';
import type { ListOptions, Message, Project, Task, TaskDetail, TaskEvent, TaskStatus } from '@vibemod/contracts';
import { ManualSessions } from './manual-sessions.js';
import type { ManualSessionsOptions } from './manual-sessions.js';

export class StoreError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) { super(message); this.name = 'StoreError'; }
}
type Row = Record<string, unknown>;
function decode<T>(row: Row | undefined): T {
  if (!row) throw new StoreError(404, 'NOT_FOUND', 'Resource not found');
  return JSON.parse(String(row.data)) as T;
}
function pageSize(limit = 100): number {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new StoreError(400, 'VALIDATION_ERROR', 'limit must be between 1 and 100');
  return limit;
}
const pausable: TaskStatus[] = ['draft', 'clarifying', 'queued', 'running', 'blocked', 'awaiting_acceptance'];
const cancellable: TaskStatus[] = [...pausable, 'paused', 'failed'];

export class TaskStore {
  private readonly db: DatabaseSync;
  readonly manualSessions: ManualSessions | undefined;
  constructor(databasePath: string, options: { manualSessions?: ManualSessionsOptions } = {}) {
    if (databasePath !== ':memory:') mkdirSync(dirname(resolve(databasePath)), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(databasePath);
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data))
      );
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
        version INTEGER NOT NULL CHECK(version > 0), paused_from TEXT,
        data TEXT NOT NULL CHECK(json_valid(data))
      );
      CREATE INDEX IF NOT EXISTS tasks_project ON tasks(project_id, id);
      CREATE TABLE IF NOT EXISTS messages (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
        task_id TEXT NOT NULL REFERENCES tasks(id), data TEXT NOT NULL CHECK(json_valid(data))
      );
      CREATE INDEX IF NOT EXISTS messages_task ON messages(task_id, sequence);
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES tasks(id),
        kind TEXT NOT NULL, summary TEXT NOT NULL, created_at TEXT NOT NULL,
        payload TEXT NOT NULL CHECK(json_valid(payload))
      );
      CREATE INDEX IF NOT EXISTS events_task ON events(task_id, id);
      PRAGMA user_version = 1;
    `);
    try {
      this.manualSessions = options.manualSessions ? new ManualSessions(this.db, options.manualSessions, {
        task: id => this.getTask(id),
        event: (id, kind, payload, at, expectedVersion) => {
          const task = expectedVersion === undefined ? this.getTask(id) : this.compareVersion(id, expectedVersion);
          if (expectedVersion !== undefined) {
            task.version++; task.updated_at = at;
            const row = this.db.prepare('SELECT paused_from FROM tasks WHERE id = ?').get(id);
            this.save(task, expectedVersion, (row?.paused_from as TaskStatus | null) ?? null);
          }
          this.event({ ...task, updated_at: at }, kind, kind.replaceAll('_', ' '), payload);
          return task;
        },
      }) : undefined;
    } catch (error) { this.db.close(); throw error; }
  }
  close(): void { this.db.close(); }
  private transaction<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = action(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  private event(task: Task, kind: string, summary: string, payload: Record<string, unknown>): void {
    this.db.prepare('INSERT INTO events (task_id, kind, summary, created_at, payload) VALUES (?, ?, ?, ?, ?)')
      .run(task.id, kind, summary, task.updated_at, JSON.stringify(payload));
  }
  createProject(input: unknown): Project {
    const value = parseCreateProject(input);
    const now = new Date().toISOString();
    const project: Project = { id: randomUUID(), ...value, created_at: now, updated_at: now };
    this.db.prepare('INSERT INTO projects (id, data) VALUES (?, ?)').run(project.id, JSON.stringify(project));
    return project;
  }
  getProject(id: string): Project { return decode<Project>(this.db.prepare('SELECT data FROM projects WHERE id = ?').get(parseUuid(id))); }
  listProjects(options: ListOptions = {}): Project[] {
    const cursor = options.cursor === undefined ? '' : parseUuid(options.cursor, 'cursor');
    return this.db.prepare('SELECT data FROM projects WHERE id > ? ORDER BY id LIMIT ?')
      .all(cursor, pageSize(options.limit)).map(row => decode<Project>(row));
  }
  createTask(input: unknown): Task {
    const value = parseCreateTask(input);
    return this.transaction(() => {
      decode<Project>(this.db.prepare('SELECT data FROM projects WHERE id = ?').get(value.project_id));
      const now = new Date().toISOString();
      const task: Task = { id: randomUUID(), ...value, status: 'draft', version: 1, created_at: now, updated_at: now };
      this.db.prepare('INSERT INTO tasks (id, project_id, version, data) VALUES (?, ?, ?, ?)')
        .run(task.id, task.project_id, task.version, JSON.stringify(task));
      this.event(task, 'task.created', 'Task created as draft', { version: task.version });
      return task;
    });
  }
  listTasks(projectId: string, options: ListOptions = {}): Task[] {
    projectId = parseUuid(projectId, 'project_id');
    decode<Project>(this.db.prepare('SELECT data FROM projects WHERE id = ?').get(projectId));
    const cursor = options.cursor === undefined ? '' : parseUuid(options.cursor, 'cursor');
    return this.db.prepare('SELECT data FROM tasks WHERE project_id = ? AND id > ? ORDER BY id LIMIT ?')
      .all(projectId, cursor, pageSize(options.limit)).map(row => decode<Task>(row));
  }
  getTask(id: string): Task { return decode<Task>(this.db.prepare('SELECT data FROM tasks WHERE id = ?').get(parseUuid(id))); }
  getDetail(id: string): TaskDetail {
    id = parseUuid(id);
    return this.transaction(() => {
      const task = this.getTask(id);
      const messages = this.db.prepare('SELECT data FROM messages WHERE task_id = ? ORDER BY sequence DESC LIMIT 100')
        .all(id).map(row => decode<Message>(row)).reverse();
      const events = this.db.prepare('SELECT * FROM events WHERE task_id = ? ORDER BY id DESC LIMIT 100').all(id).reverse().map(this.decodeEvent);
      return { task, messages, events, intents: [], runs: [], reviews: [] };
    });
  }
  private decodeEvent(row: Row): TaskEvent {
    return { id: Number(row.id), task_id: String(row.task_id), kind: String(row.kind), summary: String(row.summary), created_at: String(row.created_at), payload: JSON.parse(String(row.payload)) as Record<string, unknown> };
  }
  listEvents(id: string, after = 0, limit = 100): TaskEvent[] {
    id = parseUuid(id);
    this.getTask(id);
    if (!Number.isSafeInteger(after) || after < 0) throw new StoreError(400, 'VALIDATION_ERROR', 'after must be a nonnegative safe integer');
    return this.db.prepare('SELECT * FROM events WHERE task_id = ? AND id > ? ORDER BY id LIMIT ?')
      .all(id, after, pageSize(limit)).map(this.decodeEvent);
  }
  private compareVersion(id: string, expectedVersion: number): Task {
    const task = this.getTask(id);
    if (task.version !== expectedVersion) throw new StoreError(409, 'VERSION_CONFLICT', 'Task changed; reload before retrying');
    return task;
  }
  private save(task: Task, expectedVersion: number, pausedFrom: TaskStatus | null): void {
    const result = this.db.prepare('UPDATE tasks SET data = ?, version = ?, paused_from = ? WHERE id = ? AND version = ?')
      .run(JSON.stringify(task), task.version, pausedFrom, task.id, expectedVersion);
    if (Number(result.changes) !== 1) throw new StoreError(409, 'VERSION_CONFLICT', 'Task changed; reload before retrying');
  }
  appendMessage(id: string, input: unknown): { message: Message; task: Task } {
    id = parseUuid(id);
    const value = parsePostMessage(input);
    return this.transaction(() => {
      const task = this.compareVersion(id, value.expected_version);
      if (['archived', 'cancelled', 'completed', 'accepted'].includes(task.status)) throw new StoreError(409, 'INVALID_TRANSITION', 'Task no longer accepts messages');
      const now = new Date().toISOString();
      const message: Message = { id: randomUUID(), task_id: id, role: 'user', content: value.content, created_at: now };
      task.version += 1; task.updated_at = now;
      const row = this.db.prepare('SELECT paused_from FROM tasks WHERE id = ?').get(id);
      this.save(task, value.expected_version, (row?.paused_from as TaskStatus | null) ?? null);
      this.db.prepare('INSERT INTO messages (id, task_id, data) VALUES (?, ?, ?)').run(message.id, id, JSON.stringify(message));
      this.event(task, 'message.created', 'User message added', { message_id: message.id, version: task.version });
      return { message, task };
    });
  }
  act(id: string, input: unknown): Task {
    id = parseUuid(id);
    const value = parseTaskAction(input);
    return this.transaction(() => {
      const task = this.compareVersion(id, value.expected_version);
      const previous = task.status;
      let next: TaskStatus | undefined;
      let pausedFrom: TaskStatus | null = null;
      switch (value.action) {
        case 'clarify': if (previous === 'draft') next = 'clarifying'; break;
        case 'queue':
          if (previous === 'draft' || previous === 'clarifying') {
            if (!task.request.trim() || !task.acceptance_criteria.length) throw new StoreError(409, 'CRITERIA_REQUIRED', 'Queue requires a request and at least one acceptance criterion');
            next = 'queued';
          }
          break;
        case 'pause': if (pausable.includes(previous)) { next = 'paused'; pausedFrom = previous; } break;
        case 'resume':
          if (previous === 'paused') {
            const row = this.db.prepare('SELECT paused_from FROM tasks WHERE id = ?').get(id);
            const stored = row?.paused_from as TaskStatus | null;
            if (stored && pausable.includes(stored)) next = stored === 'running' ? 'queued' : stored;
          }
          break;
        case 'cancel': if (cancellable.includes(previous)) next = 'cancelled'; break;
        case 'archive': if (['cancelled', 'completed', 'failed'].includes(previous)) next = 'archived'; break;
      }
      if (!next) throw new StoreError(409, 'INVALID_TRANSITION', `Cannot ${value.action} a ${previous} task`);
      task.status = next; task.version += 1; task.updated_at = new Date().toISOString();
      this.save(task, value.expected_version, pausedFrom);
      this.event(task, `task.${value.action}`, `Task changed from ${previous} to ${next}`, { action: value.action, from: previous, to: next, version: task.version });
      if (value.action === 'cancel') this.manualSessions?.stopForTask(id, task.updated_at);
      return task;
    });
  }
}
