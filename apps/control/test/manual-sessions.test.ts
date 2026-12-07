import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { join } from 'node:path';
import { MANUAL_SESSION_LIMITS as L } from '@vibemod/contracts';
import type { ManualSessionExecution as Execution, ManualSession } from '@vibemod/contracts';
import { createControlServer } from '../src/server.js';
import { listenManualSessionManager } from '../src/manual-session-manager.js';
import { loadManualSessionsConfig } from '../src/manual-session-config.js';
import { browserHost, identity, sessionFixture } from './manual-session-fixture.js';

function counts(path: string) {
  const db = new DatabaseSync(path);
  try { return Object.fromEntries(['manual_sessions', 'vibemod_jobs_queue', 'manual_session_receipts', 'events'].map(table => [table, Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n)])); }
  finally { db.close(); }
}
async function stop(f: Awaited<ReturnType<typeof sessionFixture>>, execution: Execution) {
  const input = { request_id: randomUUID(), expected_version: execution.session.version };
  const response = await f.browser(`/api/manual-sessions/${execution.session.id}/stop`, 'POST', input);
  assert.equal(response.statusCode, 200, response.body);
  return { input, session: response.json<{ session: ManualSession }>().session };
}
function clear(execution: Execution, version: number, now: number, owned = execution.identity) {
  return { claim: execution.claim, request_id: randomUUID(), expected_version: version,
    attestation: { state: owned ? 'stopped' : 'absent', identity: owned, checked_at: new Date(now).toISOString(), resource_clear: true, retired: false } };
}

test('unconfigured control retains its existing routes and memory store behavior', async () => {
  const app = await createControlServer({ databasePath: ':memory:' });
  try {
    const cookie = String((await app.inject({ url: '/api/session', headers: { host: browserHost } })).headers['set-cookie']).split(';')[0]!;
    for (const path of ['/api/manual-session-profiles', `/api/tasks/${randomUUID()}/manual-sessions`, '/manager/v1/claim']) {
      const response = await app.inject({ url: path, headers: { host: browserHost, cookie } }); assert.equal(response.statusCode, 404);
    }
  } finally { await app.close(); }
});

test('create atomically commits Task event, single-attempt host/game Job and session; receipts survive reopen', async () => {
  const f = await sessionFixture();
  try {
    const created = await f.create();
    assert.equal(created.task.status, 'draft'); assert.equal(created.task.version, 2);
    const before = counts(f.dbPath);
    await f.reopen();
    const replay = await f.browser(`/api/tasks/${f.task.id}/manual-sessions`, 'POST', created.input);
    assert.equal(replay.statusCode, 201); assert.deepEqual(replay.json(), { task: created.task, session: created.session });
    assert.deepEqual(counts(f.dbPath), before);
    const stale = await f.browser(`/api/tasks/${f.task.id}/manual-sessions`, 'POST', { ...created.input, request_id: randomUUID() });
    assert.equal(stale.statusCode, 409); assert.deepEqual(counts(f.dbPath), before);
    const conflicting = await f.browser(`/api/tasks/${f.task.id}/manual-sessions`, 'POST', { ...created.input, expected_version: 2 });
    assert.equal(conflicting.statusCode, 409); assert.equal(conflicting.json().error.code, 'IDEMPOTENCY_CONFLICT'); assert.deepEqual(counts(f.dbPath), before);
    const db = new DatabaseSync(f.dbPath);
    try {
      const job = db.prepare('SELECT resource_key, max_attempts, status FROM vibemod_jobs_queue').get()!;
      assert.deepEqual({ ...job }, { resource_key: 'host/game', max_attempts: 1, status: 'queued' });
      assert.equal(db.prepare('PRAGMA journal_mode').get()?.journal_mode, 'wal');
      db.exec("CREATE TRIGGER fail_manual_event BEFORE INSERT ON events WHEN NEW.kind = 'manual_session.created' BEGIN SELECT RAISE(ABORT, 'fixture event failure'); END");
      const failed = await f.browser(`/api/tasks/${f.task.id}/manual-sessions`, 'POST', { request_id: randomUUID(), profile_id: f.profile.profile_id, expected_version: 2 });
      assert.equal(failed.statusCode, 500); assert.deepEqual(counts(f.dbPath), before); assert.equal(f.store.getTask(f.task.id).version, 2);
    } finally { db.close(); }
    const detail = f.store.getDetail(f.task.id);
    assert.deepEqual(detail.runs, []); assert.deepEqual(detail.intents, []); assert.deepEqual(detail.reviews, []);
    assert.equal(detail.events.filter(e => e.kind === 'manual_session.created').length, 1);
  } finally { await f.close(); }
});

test('private claim/report/authorize hold resource across start, stop and immutable stopped receipt replay', async () => {
  const f = await sessionFixture();
  try {
    await f.create(); let execution = await f.claim();
    const same = await f.claim(); assert.deepEqual(same, execution);
    let authorization = await f.manager('authorize', { profile_id: execution.profile.profile_id, target_id: execution.profile.target_id, claim: execution.claim, action: 'start', phase: 'create', identity: null });
    assert.equal(authorization.status, 409);
    execution = await f.report(execution);
    for (const phase of ['admission', 'create', 'start']) {
      authorization = await f.manager('authorize', { profile_id: execution.profile.profile_id, target_id: execution.profile.target_id, claim: execution.claim, action: 'start', phase, identity: null });
      assert.equal(authorization.status, 200); assert.equal(authorization.body.authorized, true);
    }
    const owned = identity(execution); execution = await f.report(execution, { state: 'running', server_heartbeat_at: new Date(f.clock.now).toISOString() }, owned);
    assert.equal(execution.session.job_status, 'leased'); assert.equal(execution.action, 'observe');
    const premature = await f.manager('stopped', clear(execution, execution.session.version, f.clock.now));
    assert.equal(premature.status, 409); assert.equal((await f.browser(`/api/manual-sessions/${execution.session.id}`)).json().session.job_status, 'leased');
    const second = await f.create();
    const stopped = await stop(f, execution);
    assert.equal(stopped.session.job_status, 'cancelling'); assert.equal(stopped.session.observed_state, 'stopping');
    const stopReplay = await f.browser(`/api/manual-sessions/${execution.session.id}/stop`, 'POST', stopped.input);
    assert.deepEqual(stopReplay.json(), { session: stopped.session });
    assert.equal((await f.claim()).session.id, execution.session.id);
    assert.equal((await f.manager('authorize', { profile_id: execution.profile.profile_id, target_id: execution.profile.target_id, claim: execution.claim, action: 'start', phase: 'start', identity: owned })).status, 409);
    assert.equal((await f.manager('authorize', { profile_id: execution.profile.profile_id, target_id: execution.profile.target_id, claim: execution.claim, action: 'stop', phase: 'stop', identity: owned })).status, 200);
    const foreign = { ...owned, container_id: 'c'.repeat(64) };
    const bad = clear(execution, stopped.session.version, f.clock.now, foreign);
    const before = counts(f.dbPath); assert.equal((await f.manager('stopped', bad)).status, 409); assert.deepEqual(counts(f.dbPath), before);
    const proof = clear(execution, stopped.session.version, f.clock.now);
    const db = new DatabaseSync(f.dbPath);
    try {
      db.exec("CREATE TRIGGER fail_stopped_event BEFORE INSERT ON events WHEN NEW.kind = 'manual_session.stopped' BEGIN SELECT RAISE(ABORT, 'fixture stopped failure'); END");
      assert.equal((await f.manager('stopped', proof)).status, 500);
      assert.equal((await f.browser(`/api/manual-sessions/${execution.session.id}`)).json().session.job_status, 'cancelling');
      assert.equal(db.prepare('SELECT count(*) AS n FROM vibemod_jobs_receipts').get()!.n, 0);
      db.exec('DROP TRIGGER fail_stopped_event');
    } finally { db.close(); }
    const finished = await f.manager('stopped', proof); assert.equal(finished.status, 200, JSON.stringify(finished.body)); assert.equal(finished.body.session.job_status, 'cancelled');
    await f.reopen(); assert.deepEqual((await f.manager('stopped', proof)).body, finished.body);
    assert.equal((await f.manager('stopped', { ...proof, expected_version: proof.expected_version + 1 })).status, 409);
    assert.equal((await f.claim()).session.id, second.session.id);
    assert.equal(f.store.getTask(f.task.id).status, 'draft');
  } finally { await f.close(); }
});

test('expired ownership and stale CAS/tokens never clear host/game, including after time rollback and restart', async () => {
  const f = await sessionFixture();
  try {
    await f.create(); let execution = await f.claim(); execution = await f.report(execution, { state: 'running' }, identity(execution));
    const second = await f.create(); const before = counts(f.dbPath);
    const staleReport = { claim: execution.claim, request_id: randomUUID(), expected_version: execution.session.version - 1, identity: execution.identity,
      observation: { state: 'running', map: f.profile.map, server_heartbeat_at: null, ready_files: 0, dropped_events: 0 } };
    assert.equal((await f.manager('report', staleReport)).status, 409); assert.deepEqual(counts(f.dbPath), before);
    f.clock.now += L.leaseMs + 1;
    const staleAuth = await f.manager('authorize', { profile_id: execution.profile.profile_id, target_id: execution.profile.target_id, claim: execution.claim, action: 'start', phase: 'start', identity: execution.identity }); assert.equal(staleAuth.status, 409);
    f.clock.now -= L.leaseMs + 1;
    assert.equal((await f.manager('authorize', { profile_id: execution.profile.profile_id, target_id: execution.profile.target_id, claim: execution.claim, action: 'start', phase: 'start', identity: execution.identity })).status, 409);
    await f.reopen();
    const scan = await f.manager('scan'); assert.equal(scan.status, 200);
    const old = scan.body.executions[0] as Execution;
    assert.equal(old.session.job_status, 'reconciling'); assert.equal(old.session.desired_state, 'stopped'); assert.equal(old.session.stop_reason, 'lease_expired');
    assert.deepEqual(old.claim, execution.claim); assert.deepEqual(old.identity, execution.identity);
    assert.equal((await f.claim()).session.id, execution.session.id);
    const tokenBad = { ...old.claim, fencing_token: String(Number(old.claim.fencing_token) + 1) };
    assert.equal((await f.manager('poll', { claim: tokenBad })).status, 409);
    const generationBad = { ...old.claim, instance_id: randomUUID() };
    assert.equal((await f.manager('poll', { claim: generationBad })).status, 409);
    // The durable watermark is ahead after the rejected operation; attestation uses that time.
    f.clock.now += L.leaseMs + 1;
    const finished = await f.manager('stopped', clear(old, old.session.version, f.clock.now)); assert.equal(finished.status, 200, JSON.stringify(finished.body));
    const next = await f.claim(); assert.equal(next.session.id, second.session.id); assert.notEqual(next.claim.fencing_token, old.claim.fencing_token);
    assert.equal((await f.manager('report', { ...staleReport, expected_version: old.session.version })).status, 409);
  } finally { await f.close(); }
});

test('uncertain create cannot clear by absence until separately authorized driver retirement', async () => {
  const f = await sessionFixture();
  try {
    await f.create(); let execution = await f.claim(); execution = await f.report(execution);
    assert.equal((await f.manager('authorize', { profile_id: execution.profile.profile_id, target_id: execution.profile.target_id, claim: execution.claim, action: 'start', phase: 'create', identity: null })).status, 200);
    await f.reopen(); execution = (await f.manager('poll', { claim: execution.claim })).body.execution;
    const stopped = await stop(f, execution); const proof = clear(execution, stopped.session.version, f.clock.now);
    assert.equal((await f.manager('stopped', proof)).status, 409);
    assert.equal((await f.manager('stopped', { ...proof, attestation: { ...proof.attestation, retired: true } })).status, 409);
    assert.equal((await f.manager('authorize', { profile_id: execution.profile.profile_id, target_id: execution.profile.target_id, claim: execution.claim, action: 'stop', phase: 'retire', identity: null })).status, 200);
    const accepted = await f.manager('stopped', { ...proof, attestation: { ...proof.attestation, retired: true } });
    assert.equal(accepted.status, 200); assert.equal(accepted.body.session.observed_state, 'stopped');
  } finally { await f.close(); }
});

test('Task cancellation and deadline update existing desired state without another job or fake execution', async () => {
  const f = await sessionFixture(1_000);
  try {
    const created = await f.create(); const execution = await f.claim();
    const cancelled = await f.browser(`/api/tasks/${f.task.id}/actions`, 'POST', { action: 'cancel', expected_version: created.task.version });
    assert.equal(cancelled.statusCode, 200); assert.equal(cancelled.json().task.status, 'cancelled');
    const saved = (await f.browser(`/api/manual-sessions/${execution.session.id}`)).json().session;
    assert.equal(saved.desired_state, 'stopped'); assert.equal(saved.stop_reason, 'task_cancelled'); assert.equal(counts(f.dbPath).vibemod_jobs_queue, 1);
    assert.deepEqual(f.store.getDetail(f.task.id).runs, []);
  } finally { await f.close(); }
  const deadline = await sessionFixture(1_000);
  try {
    await deadline.create(); const execution = await deadline.claim(); deadline.clock.now += 1_001;
    const polled = await deadline.manager('poll', { claim: execution.claim });
    assert.equal(polled.body.execution.session.stop_reason, 'deadline'); assert.equal(polled.body.execution.session.job_status, 'cancelling');
    assert.equal(counts(deadline.dbPath).vibemod_jobs_queue, 1);
    const newSession = await deadline.create(); deadline.clock.now += 1_001;
    assert.equal((await deadline.browser(`/api/manual-sessions/${newSession.session.id}`)).json().session.job_status, 'cancelled');
  } finally { await deadline.close(); }
});

test('capacity and drop reports stop conservatively; unknown/foreign observations retain the slot', async () => {
  const f = await sessionFixture();
  try {
    await f.create(); let execution = await f.claim();
    execution = await f.report(execution, { state: 'conflict', ready_files: 32, dropped_events: 3 });
    assert.equal(execution.session.stop_reason, 'capacity'); assert.equal(execution.session.job_status, 'cancelling');
    assert.equal(execution.session.observation?.dropped_events, 3);
    const oldVersion = execution.session.version;
    execution = await f.report(execution, { state: 'unknown', dropped_events: 0 });
    assert.ok(execution.session.version > oldVersion); assert.equal(execution.session.observation?.dropped_events, 3);
    await f.create(); assert.equal((await f.claim()).session.id, execution.session.id);
    const spoof = { ...identity(execution), target_id: 'foreign-target' };
    assert.equal((await f.manager('authorize', { profile_id: execution.profile.profile_id, target_id: execution.profile.target_id, claim: execution.claim, action: 'stop', phase: 'stop', identity: spoof })).status, 409);
    assert.equal((await f.manager('stopped', { ...clear(execution, execution.session.version, f.clock.now), attestation: { state: 'conflict', identity: null, checked_at: new Date(f.clock.now).toISOString(), resource_clear: true, retired: false } })).status, 400);
  } finally { await f.close(); }
});

test('evidence ingests outside session transaction using only saved trusted context and durable receipts', async () => {
  const f = await sessionFixture();
  try {
    await f.create(); const execution = await f.claim();
    const raw = { schema_version: 1, bridge_session: '1796590000-12345-1', delivery: 'best_effort', batch_seq: 1, dropped: { spool_full: 2 }, events: [1, 2].map(seq => ({
      schema_version: 1, id: `1796590000-12345-1:${seq}`, bridge_session: '1796590000-12345-1', seq,
      source: 'server.OnLuaError', realm: 'server', kind: 'lua_error', observed_at: 1796590000, received_at: 1796590000,
      bridge_revision: 'test-bridge', project_id: 'spoof-project', task_id: 'spoof-task', target_id: 'spoof-target',
      instance_generation: 'spoof-instance', source_revision: 'unreviewed-marker',
      payload: { message: `observed error ${seq}`, stack: [], stack_empty: true, stack_truncated: false, message_truncated: false, reported_realm: 'server' },
    })) };
    const spoof = { claim: execution.claim, batch_base64: Buffer.from(JSON.stringify(raw)).toString('base64') };
    assert.equal((await f.manager('ingest', spoof)).status, 400);
    for (const event of raw.events) Object.assign(event, { project_id: f.project.id, task_id: f.task.id, target_id: f.profile.target_id, instance_generation: execution.claim.instance_id });
    const input = { claim: execution.claim, batch_base64: Buffer.from(JSON.stringify(raw)).toString('base64') };
    const accepted = await f.manager('ingest', input); assert.equal(accepted.status, 200, JSON.stringify(accepted.body)); assert.equal(accepted.body.status, 'accepted');
    const receipt = accepted.body.receipt;
    assert.equal(receipt.insertedEvents, 2);
    assert.deepEqual(receipt.namespace, { projectId: f.project.id, targetId: f.profile.target_id, instanceId: execution.claim.instance_id });
    assert.deepEqual(receipt.attribution, { taskId: f.task.id }); assert.ok(receipt.issues.some((i: any) => i.kind === 'unverified_context'));
    await f.reopen(); const duplicate = await f.manager('ingest', input); assert.equal(duplicate.body.status, 'duplicate'); assert.deepEqual(duplicate.body.receipt, receipt);
    const evidenceUrl = `/api/manual-sessions/${execution.session.id}/evidence`;
    const evidence = await f.browser(`${evidenceUrl}?after=0&limit=1`);
    assert.equal(evidence.statusCode, 200);
    const firstPage = evidence.json();
    assert.deepEqual(Object.keys(firstPage), ['events']); assert.equal(firstPage.events.length, 1);
    const first = firstPage.events[0];
    assert.equal(typeof first.recordId, 'number'); assert.ok(Number.isSafeInteger(first.recordId) && first.recordId > 0);
    assert.equal(first.provenance, 'server_observation'); assert.deepEqual(first.event, raw.events[0]);
    const next = await f.browser(`${evidenceUrl}?after=${first.recordId}&limit=1`);
    assert.equal(next.statusCode, 200);
    const secondPage = next.json();
    assert.deepEqual(Object.keys(secondPage), ['events']); assert.equal(secondPage.events.length, 1);
    const second = secondPage.events[0];
    assert.equal(typeof second.recordId, 'number'); assert.ok(Number.isSafeInteger(second.recordId) && second.recordId > first.recordId);
    assert.deepEqual(second.event, raw.events[1]);
    const exhausted = await f.browser(`${evidenceUrl}?after=${second.recordId}&limit=1`);
    assert.equal(exhausted.statusCode, 200); assert.deepEqual(exhausted.json(), { events: [] });
    for (const after of ['9007199254740992', '-1', '0.5', 'NaN', 'Infinity', randomUUID(), '1e0', '00000000000000000']) {
      assert.equal((await f.browser(`${evidenceUrl}?after=${after}&limit=1`)).statusCode, 400);
    }
    assert.equal((await f.manager('ingest', { ...input, project_id: randomUUID() })).status, 400);
    const conflict = structuredClone(raw); conflict.events[0]!.payload.message = 'changed';
    assert.equal((await f.manager('ingest', { claim: execution.claim, batch_base64: Buffer.from(JSON.stringify(conflict)).toString('base64') })).status, 409);
    assert.equal(f.store.getTask(f.task.id).status, 'draft');
    const maximum = await f.browser(`${evidenceUrl}?after=9007199254740991&limit=1`);
    assert.equal(maximum.statusCode, 200, 'maximum safe evidence cursor must return HTTP 200');
    assert.deepEqual(maximum.json(), { events: [] });
  } finally { await f.close(); }
});

test('manager reports enforce exact UTC, bounded observations and immutable idempotent receipts', async () => {
  const f = await sessionFixture();
  try {
    await f.create(); const execution = await f.claim();
    const value = { claim: execution.claim, request_id: randomUUID(), expected_version: execution.session.version, identity: null,
      observation: { state: 'starting', map: f.profile.map, server_heartbeat_at: null as string | null, ready_files: 0, dropped_events: 0 } };
    const before = counts(f.dbPath);
    for (const timestamp of ['2026-12-07T12:00:00Z', '2026-12-07T15:00:00.000+03:00', '2026-02-30T12:00:00.000Z', new Date(f.clock.now + 1).toISOString()]) {
      assert.equal((await f.manager('report', { ...value, observation: { ...value.observation, server_heartbeat_at: timestamp } })).status, 400);
    }
    for (const ready_files of [-1, 33, 0.5, '0']) assert.equal((await f.manager('report', { ...value, observation: { ...value.observation, ready_files } })).status, 400);
    assert.equal((await f.manager('report', { ...value, claim: { ...value.claim, fencing_token: Number(value.claim.fencing_token) } })).status, 400);
    assert.equal((await f.manager('report', { ...value, claim: { ...value.claim, attempt: 2 } })).status, 400);
    assert.equal((await f.manager('report', { ...value, identity: { ...identity(execution), container_id: 'a'.repeat(12) } })).status, 400);
    assert.deepEqual(counts(f.dbPath), before);
    const accepted = await f.manager('report', value); assert.equal(accepted.status, 200);
    const after = counts(f.dbPath); await f.reopen();
    assert.deepEqual((await f.manager('report', value)).body, accepted.body); assert.deepEqual(counts(f.dbPath), after);
    assert.equal((await f.manager('report', { ...value, observation: { ...value.observation, map: 'gm_construct' } })).status, 409);
    assert.deepEqual(counts(f.dbPath), after);
  } finally { await f.close(); }
});

test('public session routes preserve Host/Origin/fetch-site/CAS and reject Docker or attribution input', async () => {
  const f = await sessionFixture();
  try {
    const base = `/api/tasks/${f.task.id}/manual-sessions`;
    const input = { request_id: randomUUID(), expected_version: 1, profile_id: f.profile.profile_id };
    for (const extra of [{ host: 'evil.test:4310' }, { origin: 'null' }, { 'sec-fetch-site': 'cross-site' }]) assert.equal((await f.browser(base, 'POST', input, extra)).statusCode, 403);
    for (const field of ['image', 'path', 'mounts', 'command', 'console', 'target_id', 'project_id', 'run_id', 'source_snapshot_id', 'grant', 'token']) assert.equal((await f.browser(base, 'POST', { ...input, [field]: 'forbidden' })).statusCode, 400);
    assert.equal((await f.browser(`${base}?grant=forbidden`, 'POST', input)).statusCode, 400);
    for (const expected_version of [0, -1, 1.5, '1', Number.MAX_SAFE_INTEGER]) assert.equal((await f.browser(base, 'POST', { ...input, expected_version })).statusCode, 400);
    assert.equal((await f.browser(base, 'POST', { ...input, profile_id: 'unknown-profile' })).statusCode, 404);
    assert.equal((await f.browser(base, 'POST', { ...input, request_id: 'not-uuid' })).statusCode, 400);
    const created = await f.create();
    const profiles = (await f.browser(`/api/manual-session-profiles?project_id=${f.project.id}`)).json().profiles;
    assert.deepEqual(profiles, [f.profile]);
    const list = await f.browser(`${base}?limit=1`); assert.equal(list.json().sessions.length, 1);
    assert.equal((await f.browser(`${base}?limit=101`)).statusCode, 400);
    assert.equal((await f.browser(`${base}?cursor=no`)).statusCode, 400);
    assert.equal((await f.browser(`${base}?target_id=${f.profile.target_id}`)).statusCode, 400);
    const view = JSON.stringify(created.session); for (const secret of ['fencing_token', 'manager_id', 'owner_labels', 'grant', 'image']) assert.equal(view.includes(secret), false);
    const execution = await f.claim(); const before = counts(f.dbPath);
    assert.equal((await f.browser(`/api/manual-sessions/${created.session.id}/stop?unexpected=1`, 'POST', { request_id: randomUUID(), expected_version: execution.session.version })).statusCode, 400);
    assert.equal((await f.browser(`/api/manual-sessions/${created.session.id}/stop`, 'POST', { request_id: randomUUID(), expected_version: 1 })).statusCode, 409);
    assert.deepEqual(counts(f.dbPath), before); assert.equal(execution.session.job_status, 'leased');
  } finally { await f.close(); }
});

test('browser cookies, headers, unknown routes and missing grant cannot reach private execution', async () => {
  const f = await sessionFixture();
  try {
    await f.create(); const before = counts(f.dbPath);
    assert.equal(lstatSync(f.socketDir).mode & 0o777, 0o700); assert.equal(lstatSync(f.socketPath).mode & 0o777, 0o600);
    assert.equal((await f.manager('claim', {}, {}, null)).status, 403);
    assert.equal((await f.manager('claim', {}, {}, '0'.repeat(64))).status, 403);
    for (const headers of [{ cookie: f.cookie }, { origin: `http://${browserHost}` }, { 'sec-fetch-site': 'same-origin' }, { host: browserHost }]) assert.equal((await f.manager('claim', {}, headers)).status, 403);
    for (const route of ['claim', 'report', 'authorize', 'stopped', 'ingest', 'scan']) assert.equal((await f.browser(`/api/manager/v1/${route}`, 'POST', {})).statusCode, 404);
    assert.equal((await f.manager('unknown')).status, 404); assert.equal((await f.manager('claim?x=1')).status, 404);
    assert.equal((await f.manager('claim', { owner: 'browser' })).status, 400); assert.deepEqual(counts(f.dbPath), before);
    const oversized = await f.manager('ingest', { batch_base64: 'a'.repeat(L.privateBodyBytes + 1) }); assert.equal(oversized.status, 413);
  } finally { await f.close(); }
});

test('foreign sockets/files and insecure directories are preserved without claiming peer verification', async () => {
  const f = await sessionFixture();
  const foreignPath = join(f.socketDir, 'foreign.sock'); const foreign = createServer(); foreign.listen(foreignPath); await once(foreign, 'listening');
  try {
    const before = lstatSync(foreignPath);
    await assert.rejects(listenManualSessionManager(f.store, { socketPath: foreignPath, grant: f.grant, managerId: f.managerId }), /existing manager socket/);
    assert.equal(lstatSync(foreignPath).ino, before.ino);
    const file = join(f.socketDir, 'do-not-replace'); writeFileSync(file, 'foreign-data');
    await assert.rejects(listenManualSessionManager(f.store, { socketPath: file, grant: f.grant, managerId: f.managerId }), /existing manager socket/);
    assert.equal(readFileSync(file, 'utf8'), 'foreign-data');
    chmodSync(f.socketDir, 0o755);
    await assert.rejects(listenManualSessionManager(f.store, { socketPath: join(f.socketDir, 'new.sock'), grant: f.grant, managerId: f.managerId }), /0700/);
    chmodSync(f.socketDir, 0o700);
  } finally { await new Promise<void>(resolve => foreign.close(() => resolve())); await f.close(); }
});

test('driver-shaped authorization scopes profile/target, phases and exact retired-attempt cleanup', async () => {
  const f = await sessionFixture();
  try {
    await f.create(); let execution = await f.claim();
    execution = await f.report(execution, { state: 'running' }, identity(execution));
    const base = { profile_id: execution.profile.profile_id, target_id: execution.profile.target_id,
      claim: execution.claim, identity: execution.identity, action: 'inspect', phase: 'admission' };
    assert.equal((await f.manager('authorize', base)).body.authorized, true);
    assert.equal((await f.manager('authorize', { ...base, target_id: 'foreign-target' })).status, 409);
    assert.equal((await f.manager('authorize', { ...base, profile_id: 'foreign-profile' })).status, 409);
    assert.equal((await f.manager('authorize', { ...base, action: 'retire', phase: 'retire' })).status, 400);
    for (const action of ['inspect', 'reconcile']) for (const phase of ['create', 'start', 'stop', 'retire']) {
      assert.equal((await f.manager('authorize', { ...base, action, phase })).status, 409);
    }
    assert.equal((await f.manager('authorize', { ...base, claim: { ...base.claim, fencing_token: 'opaque-foreign-token' } })).status, 409);
    const next = await f.create(); const stopped = await stop(f, execution);
    assert.equal((await f.manager('stopped', clear(execution, stopped.session.version, f.clock.now))).status, 200);
    assert.equal((await f.claim()).session.id, next.session.id);
    const before = counts(f.dbPath);
    assert.equal((await f.manager('authorize', { ...base, action: 'stop', phase: 'retire' })).body.authorized, true);
    assert.equal((await f.manager('authorize', { ...base, action: 'start', phase: 'start' })).status, 409);
    assert.equal((await f.manager('authorize', { ...base, action: 'stop', phase: 'retire', identity: null })).status, 409);
    assert.deepEqual(counts(f.dbPath), before); assert.equal((await f.claim()).session.id, next.session.id);
    assert.equal(f.store.getTask(f.task.id).status, 'draft');
  } finally { await f.close(); }
});

test('startup profiles and execution grant come only from restrictive bounded owned files', async () => {
  const f = await sessionFixture();
  try {
    const grant = join(f.temp.path, 'execution-grant'); const config = join(f.temp.path, 'sessions.json');
    writeFileSync(grant, `${f.grant}\n`, { mode: 0o600 });
    writeFileSync(config, JSON.stringify({ profiles: [f.profile], manager_id: f.managerId, socket_path: f.socketPath, grant_file: grant }), { mode: 0o600 });
    const loaded = loadManualSessionsConfig(config); assert.equal(loaded.manager.grant, f.grant); assert.deepEqual(loaded.manualSessions.profiles, [f.profile]);
    chmodSync(grant, 0o644); assert.throws(() => loadManualSessionsConfig(config), /without group\/world access/);
    chmodSync(grant, 0o600); writeFileSync(config, JSON.stringify({ profiles: [f.profile], manager_id: f.managerId, socket_path: f.socketPath, grant_file: grant, docker: 'forbidden' }));
    assert.throws(() => loadManualSessionsConfig(config), /Unknown session field/);
  } finally { await f.close(); }
});
