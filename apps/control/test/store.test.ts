import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { TaskStore, StoreError } from '../src/store.js';
import { temporaryDirectory } from './helpers.js';

function task(store: TaskStore, projectId: string, title = 'HUD') {
  return store.createTask({ project_id: projectId, title, request: 'Show stamina', acceptance_criteria: ['Visible at spawn'] });
}
function statusError(code: string) { return (error: unknown) => error instanceof StoreError && error.code === code; }

test('SQLite WAL persists projects, isolated tasks, user messages and ordered events after reopen', () => {
  const temp = temporaryDirectory(); const path = join(temp.path, 'control.sqlite');
  let store = new TaskStore(path);
  try {
    const project = store.createProject({ name: 'Sandbox' });
    const otherProject = store.createProject({ name: 'Other' });
    const first = task(store, project.id); const second = task(store, project.id, 'Inventory');
    const third = task(store, otherProject.id);
    const appended = store.appendMessage(first.id, { content: 'Blue bar', expected_version: 1 });
    assert.equal(appended.message.role, 'user');
    store.act(second.id, { action: 'pause', expected_version: 1 });
    store.close(); store = new TaskStore(path);
    assert.equal(store.getTask(first.id).version, 2);
    assert.equal(store.getDetail(first.id).messages[0]?.content, 'Blue bar');
    assert.equal(store.getDetail(second.id).messages.length, 0);
    assert.equal(store.getDetail(third.id).events.length, 1);
    assert.ok(store.getDetail(first.id).events.every(event => event.task_id === first.id));
    assert.deepEqual(store.listTasks(project.id).map(value => value.id).sort(), [first.id, second.id].sort());
    assert.deepEqual(store.listTasks(otherProject.id).map(value => value.id), [third.id]);
    assert.equal(store.act(second.id, { action: 'resume', expected_version: 2 }).status, 'draft');
    assert.equal(store.getTask(first.id).status, 'draft');
    const db = new DatabaseSync(path);
    assert.equal(db.prepare('PRAGMA journal_mode').get()?.journal_mode, 'wal'); db.close();
    const firstEvent = store.listEvents(first.id, 0, 1)[0]!;
    assert.equal(store.listEvents(first.id, firstEvent.id)[0]?.kind, 'message.created');
  } finally { store.close(); temp.cleanup(); }
});

test('stale CAS through independent connections leaves messages and events unchanged', () => {
  const temp = temporaryDirectory(); const path = join(temp.path, 'control.sqlite');
  const first = new TaskStore(path); const second = new TaskStore(path);
  try {
    const value = task(first, first.createProject({ name: 'Project' }).id);
    first.appendMessage(value.id, { content: 'Winner', expected_version: 1 });
    assert.throws(() => second.appendMessage(value.id, { content: 'Stale', expected_version: 1 }), statusError('VERSION_CONFLICT'));
    assert.throws(() => second.act(value.id, { action: 'cancel', expected_version: 1 }), statusError('VERSION_CONFLICT'));
    assert.equal(second.getDetail(value.id).messages.length, 1);
    assert.equal(second.getDetail(value.id).events.length, 2);
    assert.equal(second.getTask(value.id).status, 'draft');
  } finally { first.close(); second.close(); temp.cleanup(); }
});

test('event failure rolls back message insert and version update together', () => {
  const temp = temporaryDirectory(); const path = join(temp.path, 'control.sqlite');
  const store = new TaskStore(path); const db = new DatabaseSync(path);
  try {
    const value = task(store, store.createProject({ name: 'Project' }).id);
    db.exec("CREATE TRIGGER fail_event BEFORE INSERT ON events WHEN NEW.kind = 'message.created' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END");
    assert.throws(() => store.appendMessage(value.id, { content: 'Must roll back', expected_version: 1 }), /fixture failure/);
    assert.equal(store.getTask(value.id).version, 1);
    assert.equal(store.getDetail(value.id).messages.length, 0);
    assert.equal(store.listEvents(value.id).length, 1);
  } finally { db.close(); store.close(); temp.cleanup(); }
});

test('lifecycle enforces criteria, pause history and terminal states without fabricating execution', () => {
  const store = new TaskStore(':memory:');
  try {
    const project = store.createProject({ name: 'Project' });
    const missing = store.createTask({ project_id: project.id, title: 'Draft', request: 'Do work' });
    assert.throws(() => store.act(missing.id, { action: 'queue', expected_version: 1 }), statusError('CRITERIA_REQUIRED'));
    assert.equal(store.getTask(missing.id).version, 1);
    const value = task(store, project.id);
    assert.throws(() => store.act(value.id, { action: 'resume', expected_version: 1 }), statusError('INVALID_TRANSITION'));
    assert.throws(() => store.act(value.id, { action: 'archive', expected_version: 1 }), statusError('INVALID_TRANSITION'));
    assert.equal(store.act(value.id, { action: 'clarify', expected_version: 1 }).status, 'clarifying');
    assert.equal(store.act(value.id, { action: 'queue', expected_version: 2 }).status, 'queued');
    assert.equal(store.act(value.id, { action: 'pause', expected_version: 3 }).status, 'paused');
    store.appendMessage(value.id, { content: 'Keep queued', expected_version: 4 });
    assert.equal(store.act(value.id, { action: 'resume', expected_version: 5 }).status, 'queued');
    assert.deepEqual(store.getDetail(value.id).runs, []);
    assert.throws(() => store.act(value.id, { action: 'completed', expected_version: 6 }), /Unsupported task action/);
    assert.equal(store.act(value.id, { action: 'cancel', expected_version: 6 }).status, 'cancelled');
    assert.throws(() => store.appendMessage(value.id, { content: 'No', expected_version: 7 }), statusError('INVALID_TRANSITION'));
    assert.equal(store.act(value.id, { action: 'archive', expected_version: 7 }).status, 'archived');
    assert.throws(() => task(store, randomUUID()), statusError('NOT_FOUND'));
  } finally { store.close(); }
});

test('project and event pagination is bounded and task-local', () => {
  const store = new TaskStore(':memory:');
  try {
    const project = store.createProject({ name: 'Project' });
    const values = Array.from({ length: 102 }, (_, index) => task(store, project.id, `Task ${index}`));
    const page = store.listTasks(project.id);
    assert.equal(page.length, 100);
    const remainder = store.listTasks(project.id, { cursor: page.at(-1)!.id });
    assert.equal(remainder.length, 2);
    assert.equal(new Set([...page, ...remainder].map(value => value.id)).size, values.length);
    assert.throws(() => store.listTasks(project.id, { limit: 101 }), statusError('VALIDATION_ERROR'));
  } finally { store.close(); }
});
