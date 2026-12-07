import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { TaskStore } from '../src/store.js';
import type { ManualSessionExecution as Execution } from '@vibemod/contracts';
import { sessionFixture } from './manual-session-fixture.js';
const source = import.meta.url.endsWith('.ts');
const childPath = fileURLToPath(new URL(`./manual-session-crash-child${source ? '.ts' : '.js'}`, import.meta.url));
async function killed(child: ChildProcess) {
  if (child.exitCode === null && child.signalCode === null) {
    const exit = once(child, 'exit'); child.kill('SIGKILL'); await exit;
  }
}

test('SIGKILL during the session event transaction leaves no session, job, receipt or Task version change', { timeout: 15_000 }, async () => {
  const f = await sessionFixture(); const db = new DatabaseSync(f.dbPath);
  const child = fork(childPath, { execArgv: source ? ['--import', 'tsx'] : [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  try {
    // The expensive SQL is confined to this ephemeral test database, after session/job INSERTs
    // but before the event transaction commits. Kill as soon as its writer lock is observed.
    db.exec(`PRAGMA busy_timeout = 1;
      CREATE TRIGGER hold_manual_event BEFORE INSERT ON events WHEN NEW.kind = 'manual_session.created' BEGIN
        SELECT sum(n) FROM (WITH RECURSIVE delay(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM delay WHERE n < 1000000000) SELECT n FROM delay);
      END;`);
    const ready = once(child, 'message');
    child.send({ path: f.dbPath, profile: f.profile, taskId: f.task.id, requestId: randomUUID(), mode: 'create' });
    assert.deepEqual((await ready)[0], { ready: true }); child.send({ go: true });
    let locked = false;
    for (let attempt = 0; attempt < 500; attempt++) {
      try { db.exec('BEGIN IMMEDIATE'); db.exec('ROLLBACK'); }
      catch (error) { if (String(error).includes('locked')) { locked = true; break; } throw error; }
      await delay(5);
    }
    assert.ok(locked, 'child acquired the transaction writer lock'); await killed(child);
    db.exec('DROP TRIGGER hold_manual_event');
    await f.reopen();
    assert.equal(f.store.getTask(f.task.id).version, 1);
    assert.equal(f.store.manualSessions!.list(f.task.id).length, 0);
    assert.equal(f.store.listEvents(f.task.id).length, 1);
    for (const table of ['manual_sessions', 'vibemod_jobs_queue', 'manual_session_receipts']) assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n, 0);
    assert.equal(db.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok');
    const created = await f.create(); assert.equal(created.task.version, 2);
  } finally { await killed(child); db.close(); await f.close(); }
});

test('SIGKILL after committed create/claim recovers identical generation and holds slot until old attempt clear', { timeout: 15_000 }, async () => {
  const f = await sessionFixture(); const child = fork(childPath, { execArgv: source ? ['--import', 'tsx'] : [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  try {
    const requestId = randomUUID(); const ready = once(child, 'message');
    child.send({ path: f.dbPath, profile: f.profile, taskId: f.task.id, requestId, mode: 'claim' });
    await ready; const done = once(child, 'message'); child.send({ go: true });
    const { created, execution } = (await done)[0] as { created: any; execution: Execution };
    assert.ok(execution); await killed(child); await f.reopen();
    const restored = f.store.manualSessions!.get(created.session.id);
    assert.equal(restored.instance_generation, execution.claim.instance_id); assert.equal(restored.job_id, execution.claim.job_id); assert.equal(restored.job_status, 'leased');
    const createAgain = f.store.manualSessions!.create(f.task.id, { request_id: requestId, profile_id: f.profile.profile_id, expected_version: 1 });
    assert.deepEqual(createAgain, created);
    const second = await f.create();
    // A replacement manager has no live ownership until the exact old attempt expires.
    assert.equal((await f.manager('claim')).body.execution, null);
    f.clock.now = Date.parse(restored.lease_deadline!) + 1;
    const scan = await f.manager('scan'); const old = scan.body.executions[0] as Execution;
    assert.deepEqual(old.claim, execution.claim); assert.equal(old.session.job_status, 'reconciling');
    assert.equal((await f.manager('claim')).body.execution.session.id, restored.id);
    const proof = { claim: old.claim, request_id: randomUUID(), expected_version: old.session.version,
      attestation: { state: 'absent', identity: null, checked_at: new Date(f.clock.now).toISOString(), resource_clear: true, retired: false } };
    assert.equal((await f.manager('stopped', proof)).status, 200);
    assert.equal((await f.claim()).session.id, second.session.id);
    const db = new DatabaseSync(f.dbPath);
    try { assert.equal(db.prepare('SELECT count(*) AS n FROM vibemod_jobs_queue').get()!.n, 2); assert.equal(db.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok'); }
    finally { db.close(); }
    assert.equal(f.store.getTask(f.task.id).status, 'draft');
  } finally { await killed(child); await f.close(); }
});
