import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { ManualSessionExecution as Execution, ManualSessionProfile } from '@vibemod/contracts';
import { TaskStore } from '../src/store.js';
import { temporaryDirectory } from './helpers.js';

function clockFixture(duration = 300_000) {
  const temp = temporaryDirectory(); const dbPath = join(temp.path, 'clock.sqlite');
  const clock = { now: Date.parse('2026-12-07T12:00:00.000Z'), samples: [] as number[] };
  let store = new TaskStore(dbPath);
  const project = store.createProject({ name: 'Clock recovery' });
  const task = store.createTask({ project_id: project.id, title: 'Keep expired ownership fenced', request: 'Retain host/game until exact cleanup' });
  store.close();
  const profile: ManualSessionProfile = { profile_id: 'server-dev', target_id: 'target-dev', project_id: project.id,
    label: 'Clock recovery', map: 'gm_flatgrass', max_duration_ms: duration };
  const options = { manualSessions: { profiles: [profile], clock: () => clock.samples.length ? clock.samples.shift()! : clock.now } };
  store = new TaskStore(dbPath, options);
  const manager = randomUUID();
  const create = () => store.manualSessions!.create(task.id, { request_id: randomUUID(), profile_id: profile.profile_id, expected_version: store.getTask(task.id).version });
  const report = (execution: Execution) => ({ claim: execution.claim, request_id: randomUUID(), expected_version: execution.session.version, identity: execution.identity,
    observation: { state: 'starting', map: profile.map, server_heartbeat_at: null, ready_files: 0, dropped_events: 0 } });
  return { clock, task, manager, profile, create, report,
    get store() { return store; }, get sessions() { return store.manualSessions!; },
    start() {
      create(); let execution = store.manualSessions!.claim(manager)!;
      const identity = { profile_id: profile.profile_id, target_id: profile.target_id, claim: execution.claim, container_id: 'a'.repeat(64), launch_digest: 'b'.repeat(64) };
      execution = store.manualSessions!.report(manager, { ...report(execution), identity });
      return execution;
    },
    reopen() { store.close(); store = new TaskStore(dbPath, options); },
    close() { store.close(); temp.cleanup(); },
  };
}
function authorization(execution: Execution) {
  return { profile_id: execution.profile.profile_id, target_id: execution.profile.target_id, claim: execution.claim,
    identity: execution.identity, action: 'start', phase: 'start' };
}
function batch(execution: Execution, sequence: number) {
  const bridgeSession = '1796644800-12345-1';
  return { claim: execution.claim, batch_base64: Buffer.from(JSON.stringify({ schema_version: 1, bridge_session: bridgeSession,
    delivery: 'best_effort', batch_seq: sequence, dropped: {}, events: [{ schema_version: 1, id: `${bridgeSession}:${sequence}`,
      bridge_session: bridgeSession, seq: sequence, source: 'server.OnLuaError', realm: 'server', kind: 'lua_error', observed_at: 1796644800,
      received_at: 1796644800, bridge_revision: 'clock-test', payload: { message: 'Clock recovery observation', stack: [], stack_empty: true,
        stack_truncated: false, message_truncated: false, reported_realm: 'server' } }] })).toString('base64') };
}
function cleanup(execution: Execution, now: number) {
  return { claim: execution.claim, request_id: randomUUID(), expected_version: execution.session.version,
    attestation: { state: 'stopped', identity: execution.identity, checked_at: new Date(now).toISOString(), resource_clear: true, retired: false } };
}

test('rejected start authorization remembers Jobs-observed lease expiry after backward clock and WAL reopen', () => {
  const f = clockFixture();
  try {
    const base = f.clock.now; const execution = f.start(); const second = f.create();
    assert.equal(f.sessions.ingest(f.manager, batch(execution, 1)).status, 'accepted');
    const events = f.store.listEvents(f.task.id);
    const expired = Date.parse(execution.session.lease_deadline!) + 1;
    f.clock.samples = [base, expired]; f.clock.now = expired;
    assert.throws(() => f.sessions.authorize(f.manager, authorization(execution)));
    assert.deepEqual(f.store.listEvents(f.task.id), events, 'rejected authorization rolls back session and Task events');
    f.clock.now = base; f.reopen();
    const restored = f.sessions.get(execution.session.id);
    assert.equal(restored.job_status, 'reconciling', 'observed expiry survives rejection, rollback and reopen');
    assert.equal(restored.desired_state, 'stopped'); assert.equal(restored.stop_reason, 'lease_expired');
    assert.throws(() => f.sessions.authorize(f.manager, authorization(execution)));
    assert.throws(() => f.sessions.ingest(f.manager, batch(execution, 2)));
    const held = f.sessions.claim(randomUUID())!;
    assert.deepEqual(held.claim, execution.claim); assert.deepEqual(held.identity, execution.identity);
    assert.equal(f.sessions.get(second.session.id).job_status, 'queued');
    assert.throws(() => f.sessions.stopped(f.manager, { ...cleanup(held, expired), claim: { ...held.claim, instance_id: randomUUID() } }));
    f.reopen(); assert.equal(f.sessions.get(second.session.id).job_status, 'queued');
    const current = f.sessions.poll(f.manager, execution.claim);
    assert.equal(f.sessions.stopped(f.manager, cleanup(current, expired)).session.job_status, 'cancelled');
    const next = f.sessions.claim(f.manager)!;
    assert.equal(next.session.id, second.session.id); assert.notEqual(next.claim.fencing_token, execution.claim.fencing_token);
    assert.throws(() => f.sessions.authorize(f.manager, authorization(execution)));
    assert.throws(() => f.sessions.report(f.manager, f.report(current)));
    assert.throws(() => f.sessions.ingest(f.manager, batch(execution, 2)));
    assert.equal(f.sessions.evidence(execution.session.id).events.length, 1);
    assert.equal(f.store.getTask(f.task.id).status, 'draft');
  } finally { f.close(); }
});

test('Jobs-observed session deadline denies start and survives rejected authorization and WAL reopen', () => {
  const f = clockFixture(1_000);
  try {
    const base = f.clock.now; const execution = f.start(); const deadline = Date.parse(execution.session.deadline_at);
    f.clock.samples = [base, deadline]; f.clock.now = deadline;
    assert.throws(() => f.sessions.authorize(f.manager, authorization(execution)), 'a deadline observed during refresh must deny this start');
    f.clock.now = base; f.reopen();
    const restored = f.sessions.poll(f.manager, execution.claim);
    assert.equal(restored.session.desired_state, 'stopped'); assert.equal(restored.session.stop_reason, 'deadline');
    assert.equal(restored.session.job_status, 'cancelling');
    assert.throws(() => f.sessions.authorize(f.manager, authorization(execution)));
    const second = f.create();
    assert.equal(f.sessions.claim(f.manager)!.session.id, execution.session.id);
    assert.equal(f.sessions.get(second.session.id).job_status, 'queued');
    f.sessions.stopped(f.manager, cleanup(restored, deadline));
    assert.equal(f.sessions.claim(f.manager)!.session.id, second.session.id);
  } finally { f.close(); }
});

for (const operation of ['report heartbeat', 'report version', 'ingest', 'poll', 'get', 'stopped'] as const) {
  test(`rejected ${operation} retains Jobs-observed lease expiry without partial writes after WAL reopen`, () => {
    const f = clockFixture();
    try {
      const base = f.clock.now; const execution = f.start(); const second = f.create();
      const events = f.store.listEvents(f.task.id); const task = f.store.getTask(f.task.id);
      const expired = Date.parse(execution.session.lease_deadline!) + 1;
      f.clock.samples = operation === 'report heartbeat' ? [base, base, expired] : [base, expired];
      f.clock.now = expired;
      assert.throws(() => {
        switch (operation) {
          case 'report heartbeat': return f.sessions.report(f.manager, f.report(execution));
          case 'report version': return f.sessions.report(f.manager, { ...f.report(execution), expected_version: 1 });
          case 'ingest': return f.sessions.ingest(f.manager, batch(execution, 1));
          case 'poll': return f.sessions.poll(f.manager, { ...execution.claim, instance_id: randomUUID() });
          case 'get': return f.sessions.get(randomUUID());
          case 'stopped': return f.sessions.stopped(f.manager, cleanup(execution, expired));
        }
      });
      assert.deepEqual(f.store.listEvents(f.task.id), events, 'failed operation leaves no new Task events');
      assert.deepEqual(f.store.getTask(f.task.id), task);
      f.clock.now = base; f.reopen();
      const restored = f.sessions.poll(f.manager, execution.claim);
      assert.equal(restored.session.job_status, 'reconciling'); assert.equal(restored.session.desired_state, 'stopped');
      assert.equal(restored.session.stop_reason, 'lease_expired'); assert.deepEqual(restored.claim, execution.claim);
      assert.equal(restored.session.updated_at, new Date(expired).toISOString(), 'recovered state uses the exact observed high-water');
      assert.deepEqual(restored.identity, execution.identity);
      assert.throws(() => f.sessions.authorize(f.manager, authorization(execution)));
      assert.throws(() => f.sessions.ingest(f.manager, batch(execution, 1)));
      assert.equal(f.sessions.claim(randomUUID())!.session.id, execution.session.id);
      assert.equal(f.sessions.get(second.session.id).job_status, 'queued');
      assert.equal(f.sessions.evidence(execution.session.id).events.length, 0);
      f.sessions.stopped(f.manager, cleanup(restored, expired));
      assert.equal(f.sessions.claim(f.manager)!.session.id, second.session.id);
      assert.throws(() => f.sessions.report(f.manager, f.report(restored)));
    } finally { f.close(); }
  });
}

test('invalid initial and Jobs clock samples fail closed without poisoning live ownership across reopen', () => {
  const f = clockFixture();
  try {
    const base = f.clock.now; const execution = f.start(); const events = f.store.listEvents(f.task.id);
    for (const invalid of [-1, 0.5, Number.NaN, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER]) {
      for (const samples of [[invalid], [base, invalid]]) {
        f.clock.samples = samples; f.clock.now = base;
        assert.throws(() => f.sessions.authorize(f.manager, authorization(execution)), `invalid clock ${invalid} must deny start`);
        assert.deepEqual(f.store.listEvents(f.task.id), events);
        f.reopen();
        const restored = f.sessions.poll(f.manager, execution.claim);
        assert.equal(restored.session.job_status, 'leased'); assert.equal(restored.session.desired_state, 'running');
        assert.equal(restored.session.version, execution.session.version);
        assert.equal(f.sessions.authorize(f.manager, authorization(execution)).authorized, true);
      }
    }
  } finally { f.close(); }
});

test('reconciling cleanup reports preserve the expired lease and held slot until terminal replacement', () => {
  const f = clockFixture();
  try {
    const base = f.clock.now;
    let execution = f.start(); const acceptedInput = f.report(execution);
    execution = f.sessions.report(f.manager, acceptedInput);
    const second = f.create(); const leaseDeadline = execution.session.lease_deadline;
    f.clock.now = Date.parse(leaseDeadline!) + 1;
    const expired = f.sessions.poll(f.manager, execution.claim);
    assert.equal(expired.session.job_status, 'reconciling');
    assert.equal(expired.session.lease_deadline, leaseDeadline);
    assert.deepEqual(f.sessions.report(f.manager, acceptedInput), execution, 'receipt replay describes the historical accepted report');
    f.clock.now += 2_000; const cleanupTime = f.clock.now;
    const cleanupReport = { ...f.report(expired), observation: { state: 'unknown', map: null, server_heartbeat_at: null, ready_files: 1, dropped_events: 0 } };
    const reported = f.sessions.report(f.manager, cleanupReport);
    assert.equal(reported.session.version, expired.session.version + 1);
    assert.equal(reported.session.observation!.state, 'unknown');
    assert.equal(reported.session.observation!.ready_files, 1);
    assert.equal(reported.session.observation!.reported_at, new Date(cleanupTime).toISOString());
    assert.equal(reported.session.job_status, 'reconciling'); assert.equal(reported.session.desired_state, 'stopped');
    assert.equal(reported.session.lease_deadline, leaseDeadline, 'cleanup reporting must not extend or revive the expired lease');
    assert.deepEqual(reported.claim, execution.claim); assert.deepEqual(reported.identity, execution.identity);
    assert.equal(reported.action, 'reconcile'); assert.equal(reported.effect_deadline, null);
    f.clock.now = base; f.reopen();
    const current = f.sessions.poll(f.manager, execution.claim);
    assert.deepEqual(current, reported, 'cleanup observation and expired ownership survive backward clock and WAL reopen');
    assert.throws(() => f.sessions.authorize(f.manager, authorization(current)));
    assert.throws(() => f.sessions.ingest(f.manager, batch(current, 1)));
    assert.deepEqual(f.sessions.claim(randomUUID())!.claim, current.claim, 'host/game remains held by the old attempt');
    assert.equal(f.sessions.get(second.session.id).job_status, 'queued');
    const terminal = f.sessions.stopped(f.manager, cleanup(current, cleanupTime)).session;
    assert.equal(terminal.job_status, 'cancelled');
    const next = f.sessions.claim(f.manager)!;
    assert.equal(next.session.id, second.session.id); assert.notEqual(next.claim.fencing_token, current.claim.fencing_token);
    const events = f.store.listEvents(f.task.id);
    assert.throws(() => f.sessions.report(f.manager, { ...f.report(current), expected_version: terminal.version }), 'fresh old report rejects even at the terminal version');
    assert.throws(() => f.sessions.ingest(f.manager, batch(current, 1)));
    assert.throws(() => f.sessions.authorize(f.manager, authorization(current)));
    assert.throws(() => f.sessions.stopped(f.manager, { ...cleanup(current, cleanupTime), expected_version: terminal.version }), 'fresh old release cannot affect the replacement');
    assert.deepEqual(f.sessions.report(f.manager, acceptedInput), execution);
    assert.deepEqual(f.sessions.report(f.manager, cleanupReport), reported, 'cleanup receipt replay remains historical after replacement');
    assert.deepEqual(f.store.listEvents(f.task.id), events);
    assert.deepEqual(f.sessions.poll(f.manager, next.claim), next);
  } finally { f.close(); }
});

test('a later invalid clock cannot erase a valid expiry observed inside Jobs before rejection', () => {
  const f = clockFixture();
  try {
    const base = f.clock.now; const execution = f.start(); const expired = Date.parse(execution.session.lease_deadline!) + 1;
    f.clock.samples = [base, expired, Number.NaN]; f.clock.now = expired;
    assert.throws(() => f.sessions.authorize(f.manager, authorization(execution)));
    f.clock.now = base; f.reopen();
    const restored = f.sessions.poll(f.manager, execution.claim);
    assert.equal(restored.session.job_status, 'reconciling'); assert.equal(restored.session.desired_state, 'stopped');
    assert.throws(() => f.sessions.authorize(f.manager, authorization(execution)));
    assert.throws(() => f.sessions.ingest(f.manager, batch(execution, 1)));
  } finally { f.close(); }
});
