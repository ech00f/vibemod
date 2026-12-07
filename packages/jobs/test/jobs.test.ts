import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { DurableJobs, JobsError } from '../src/index.js';

function fixture(options: { max_jobs?: number; max_concurrency?: number } = {}) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'vibemod-jobs-')));
  const path = join(directory, 'control.sqlite');
  const connections: DatabaseSync[] = [];
  let now = 1_000;
  function connect() {
    const db = new DatabaseSync(path);
    db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000');
    connections.push(db);
    return { db, jobs: new DurableJobs(db, { kinds: ['runtime.start', 'observe'], clock: () => now, ...options }) };
  }
  return {
    path, connect,
    set_time(value: number) { now = value; },
    cleanup() {
      for (const db of connections) if (db.isOpen) db.close();
      const resolved = realpathSync(directory);
      assert.equal(resolved, directory);
      assert.ok(directory.startsWith(join(realpathSync(tmpdir()), 'vibemod-jobs-')));
      rmSync(directory, { recursive: true });
    },
  };
}

function code(expected: string) {
  return (error: unknown) => error instanceof JobsError && error.code === expected;
}

const request = { kind: 'runtime.start', idempotency_key: 'start-1', payload: { profile: 'dev', snapshot: 'abc' }, resource_key: 'host/game' };

test('enqueue deduplicates canonical requests, rejects conflicting reuse, and joins caller rollback', (t) => {
  const f = fixture({ max_jobs: 2 }); t.after(f.cleanup);
  const { db, jobs } = f.connect();
  db.exec('PRAGMA user_version = 41; BEGIN IMMEDIATE');
  const transient = jobs.enqueue(request);
  assert.equal(jobs.get({ job_id: transient.id })?.status, 'queued');
  db.exec('ROLLBACK');
  assert.equal(jobs.get({ job_id: transient.id }), null);
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 41);
  const original = jobs.enqueue(request);
  f.set_time(2_000);
  assert.equal(jobs.enqueue({ ...request, payload: { snapshot: 'abc', profile: 'dev' } }).id, original.id);
  assert.throws(() => jobs.enqueue({ ...request, payload: { snapshot: 'changed' } }), code('idempotency_conflict'));
  jobs.enqueue({ ...request, idempotency_key: 'start-2' });
  assert.throws(() => jobs.enqueue({ ...request, idempotency_key: 'start-3' }), code('capacity'));
  assert.equal(jobs.enqueue(request).id, original.id);
  assert.equal(jobs.list().length, 2);
});

test('claims are bounded, heartbeats extend live ownership, and finish receipts are immutable', (t) => {
  const f = fixture(); t.after(f.cleanup);
  const { jobs } = f.connect();
  const first = jobs.enqueue(request);
  jobs.enqueue({ ...request, idempotency_key: 'start-2', resource_key: 'other/game' });
  const claim = jobs.claim({ owner: 'worker-1', lease_ms: 100 })!;
  assert.equal(claim.id, first.id);
  assert.equal(claim.attempt, 1);
  assert.equal(claim.fencing_token, 1);
  assert.equal(jobs.claim({ owner: 'worker-2', lease_ms: 100 }), null);
  const lease = { job_id: claim.id, owner: 'worker-1', fencing_token: claim.fencing_token };
  assert.throws(() => jobs.heartbeat({ ...lease, owner: 'worker-2', lease_ms: 100 }), code('lease_lost'));
  assert.throws(() => jobs.finish({ ...lease, fencing_token: 99, outcome: 'succeeded', result: null }), code('lease_lost'));
  f.set_time(1_050);
  assert.equal(jobs.heartbeat({ ...lease, lease_ms: 100 }).lease_deadline, 1_150);
  f.set_time(1_100);
  assert.equal(jobs.heartbeat({ ...lease, lease_ms: 1 }).lease_deadline, 1_150);
  const completion = { ...lease, outcome: 'succeeded' as const, result: { receipt: 'container-1', ready: true } };
  const receipt = jobs.finish(completion);
  assert.equal(receipt.status_after, 'succeeded');
  f.set_time(2_000);
  assert.deepEqual(jobs.finish(completion), receipt);
  assert.throws(() => jobs.finish({ ...completion, result: { receipt: 'different' } }), code('receipt_conflict'));
  assert.throws(() => jobs.finish({ ...completion, owner: 'wrong' }), code('lease_lost'));
  assert.throws(() => jobs.heartbeat({ ...lease, lease_ms: 100 }), code('lease_lost'));
  assert.equal(jobs.claim({ owner: 'worker-2', lease_ms: 100 })!.fencing_token, 2);
});

test('cancellation holds a shared resource until live owner acknowledgement or post-expiry reconciliation', (t) => {
  const f = fixture({ max_concurrency: 3 }); t.after(f.cleanup);
  const a = f.connect().jobs;
  const b = f.connect().jobs;
  const first = a.enqueue(request);
  const second = a.enqueue({ ...request, idempotency_key: 'start-2' });
  const third = a.enqueue({ ...request, idempotency_key: 'start-3' });
  const claim = a.claim({ owner: 'worker-1', lease_ms: 100 })!;
  const lease = { job_id: claim.id, owner: 'worker-1', fencing_token: claim.fencing_token };
  assert.equal(a.cancel({ job_id: first.id }).status, 'cancelling');
  assert.equal(b.claim({ owner: 'worker-2', lease_ms: 100 }), null);
  assert.deepEqual(b.reconcile(), []);
  assert.throws(() => a.heartbeat({ ...lease, lease_ms: 100 }), code('lease_lost'));
  assert.throws(() => a.finish({ ...lease, outcome: 'succeeded', result: null }), code('invalid_state'));
  const ack = a.finish({ ...lease, outcome: 'cancelled', result: { stopped: 'owned-generation' } });
  assert.equal(ack.status_after, 'cancelled');
  assert.deepEqual(a.finish({ ...lease, outcome: 'cancelled', result: { stopped: 'owned-generation' } }), ack);
  const next = b.claim({ owner: 'worker-2', lease_ms: 100 })!;
  assert.equal(next.id, second.id);
  assert.ok(next.fencing_token > claim.fencing_token);
  b.cancel({ job_id: second.id });
  f.set_time(1_100);
  assert.throws(() => b.finish({ job_id: next.id, owner: 'worker-2', fencing_token: next.fencing_token, outcome: 'cancelled', result: null }), code('lease_lost'));
  assert.equal(a.claim({ owner: 'worker-3', lease_ms: 100 }), null);
  assert.equal(a.reconcile()[0]?.status, 'reconciling');
  assert.equal(a.claim({ owner: 'worker-3', lease_ms: 100 }), null);
  assert.throws(() => a.reconcile({ job_id: next.id, fencing_token: claim.fencing_token, resource_clear: true }), code('lease_lost'));
  assert.equal(a.reconcile({ job_id: next.id, fencing_token: next.fencing_token, resource_clear: true }).status, 'cancelled');
  assert.equal(a.claim({ owner: 'worker-3', lease_ms: 100 })!.id, third.id);
});

test('retry receipts survive restart and replay without touching a newer attempt', (t) => {
  const f = fixture(); t.after(f.cleanup);
  const first = f.connect();
  const job = first.jobs.enqueue({ ...request, max_attempts: 2, retry_delay_ms: 50 });
  const claim = first.jobs.claim({ owner: 'worker', lease_ms: 100 })!;
  const completion = {
    job_id: job.id, owner: 'worker', fencing_token: claim.fencing_token,
    outcome: 'failed' as const, retryable: true, result: { reason: 'transient' },
  };
  const receipt = first.jobs.finish(completion);
  assert.equal(receipt.status_after, 'queued');
  assert.equal(first.jobs.get({ job_id: job.id })?.available_at, 1_050);
  assert.equal(first.jobs.claim({ owner: 'too-early', lease_ms: 100 }), null);
  first.db.close();

  f.set_time(1_050);
  const second = f.connect();
  const next = second.jobs.claim({ owner: 'worker', lease_ms: 100 })!;
  assert.equal(next.attempt, 2);
  assert.ok(next.fencing_token > claim.fencing_token);
  assert.deepEqual(second.jobs.finish(completion), receipt);
  assert.deepEqual(second.jobs.get({ job_id: job.id }), next);
  assert.throws(() => second.jobs.finish({ ...completion, result: 'different' }), code('receipt_conflict'));
  assert.throws(() => second.jobs.heartbeat({ job_id: job.id, owner: 'worker', fencing_token: claim.fencing_token, lease_ms: 100 }), code('lease_lost'));
  const exhausted = second.jobs.finish({ ...completion, fencing_token: next.fencing_token });
  assert.equal(exhausted.status_after, 'failed');
  assert.equal(second.jobs.get({ job_id: job.id })?.failure_reason, 'attempts_exhausted');
  assert.equal(second.jobs.claim({ owner: 'worker', lease_ms: 100 }), null);
  assert.equal(second.jobs.enqueue({ ...request, max_attempts: 2, retry_delay_ms: 50 }).id, job.id);
  assert.deepEqual(second.jobs.finish(completion), receipt);
});

test('observing expiry permanently fences a lease even when the wall clock moves backwards', (t) => {
  const f = fixture(); t.after(f.cleanup);
  const { db, jobs } = f.connect();
  const job = jobs.enqueue(request);
  const claim = jobs.claim({ owner: 'worker', lease_ms: 100 })!;
  const lease = { job_id: job.id, owner: 'worker', fencing_token: claim.fencing_token };
  f.set_time(1_100);
  assert.throws(() => jobs.heartbeat({ ...lease, lease_ms: 100 }), code('lease_lost'));
  db.close();
  f.set_time(1_050);
  const restarted = f.connect().jobs;
  assert.throws(() => restarted.finish({ ...lease, outcome: 'succeeded', result: null }), code('lease_lost'));
  assert.throws(() => restarted.heartbeat({ ...lease, lease_ms: 100 }), code('lease_lost'));
  assert.equal(restarted.reconcile()[0]?.status, 'reconciling');
});

const module_url = new URL(`../src/index.${import.meta.url.endsWith('.ts') ? 'ts' : 'js'}`, import.meta.url).href;

test('two simultaneous WAL connections claim once and retain the default global slot', { timeout: 10_000 }, async (t) => {
  const f = fixture();
  const workers: Worker[] = [];
  t.after(async () => {
    await Promise.all(workers.map((worker) => worker.terminate()));
    f.cleanup();
  });
  const { db, jobs } = f.connect();
  const first = jobs.enqueue(request);
  jobs.enqueue({ ...request, idempotency_key: 'other', resource_key: 'other/game' });
  db.close();
  const gate = new SharedArrayBuffer(4);
  workers.push(...['one', 'two'].map((owner) => new Worker(new URL('./claim-worker.mjs', import.meta.url), {
    workerData: { module_url, path: f.path, gate, owner },
  })));
  let ready = 0;
  const outcomes = await Promise.all(workers.map((worker) => new Promise<unknown>((resolve, reject) => {
    let received = false;
    let result: unknown;
    worker.on('error', reject);
    worker.on('message', (message: { ready?: boolean; job?: unknown }) => {
      if (message.ready) {
        if (++ready === 2) {
          Atomics.store(new Int32Array(gate), 0, 1);
          Atomics.notify(new Int32Array(gate), 0, 2);
        }
      } else {
        received = true;
        result = message.job;
      }
    });
    worker.on('exit', (status) => {
      if (status !== 0 || !received) reject(new Error(`Claim worker exited ${status} before its result`));
      else resolve(result);
    });
  })));
  assert.equal(outcomes.filter((result) => result !== null).length, 1);
  const restarted = f.connect().jobs;
  assert.equal(restarted.get({ job_id: first.id })?.attempt, 1);
  assert.equal(restarted.get({ job_id: first.id })?.fencing_token, 1);
  f.set_time(1_100);
  assert.equal(restarted.claim({ owner: 'replacement', lease_ms: 100 }), null);
  const expired = restarted.reconcile();
  assert.equal(expired.length, 1);
  assert.equal(restarted.claim({ owner: 'replacement', lease_ms: 100 }), null);
  restarted.reconcile({ job_id: first.id, fencing_token: 1, resource_clear: true });
  assert.ok(restarted.claim({ owner: 'replacement', lease_ms: 100 })!.fencing_token > 1);
});

test('committed jobs and leases survive abrupt process exit without auto-releasing resources', (t) => {
  const f = fixture(); t.after(f.cleanup);
  f.connect().db.close();
  const child = spawnSync(process.execPath, [...process.execArgv, '--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite';
    const { DurableJobs } = await import(${JSON.stringify(module_url)});
    const db = new DatabaseSync(${JSON.stringify(f.path)});
    const jobs = new DurableJobs(db, { kinds: ['runtime.start', 'observe'], clock: () => 1000 });
    const job = jobs.enqueue(${JSON.stringify(request)});
    const lease = jobs.claim({ owner: 'crashed', lease_ms: 100 });
    process.stdout.write(JSON.stringify({ job, lease }));
    process.exit(0);
  `], { encoding: 'utf8', timeout: 10_000 });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  const saved = JSON.parse(child.stdout) as { job: { id: string }; lease: { fencing_token: number } };
  const jobs = f.connect().jobs;
  assert.equal(jobs.enqueue(request).id, saved.job.id);
  assert.equal(jobs.get({ job_id: saved.job.id })?.lease_owner, 'crashed');
  f.set_time(1_100);
  assert.throws(() => jobs.heartbeat({ job_id: saved.job.id, owner: 'crashed', fencing_token: saved.lease.fencing_token, lease_ms: 100 }), code('lease_lost'));
  assert.equal(jobs.claim({ owner: 'replacement', lease_ms: 100 }), null);
  assert.equal(jobs.reconcile()[0]?.status, 'reconciling');
  assert.equal(jobs.reconcile({ job_id: saved.job.id, fencing_token: saved.lease.fencing_token, resource_clear: true }).status, 'queued');
  f.set_time(2_100);
  const next = jobs.claim({ owner: 'replacement', lease_ms: 100 })!;
  assert.equal(next.id, saved.job.id);
  assert.equal(next.attempt, 2);
  assert.ok(next.fencing_token > saved.lease.fencing_token);
});

test('caller-owned Task and outbox writes commit or roll back together with jobs and finish receipts', (t) => {
  const f = fixture(); t.after(f.cleanup);
  const { db, jobs } = f.connect();
  const observer = f.connect().jobs;
  db.exec('CREATE TABLE task_fixture (id TEXT PRIMARY KEY); CREATE TABLE outbox_fixture (id TEXT PRIMARY KEY)');
  db.exec('BEGIN IMMEDIATE');
  db.exec("INSERT INTO task_fixture VALUES ('rolled-back'); INSERT INTO outbox_fixture VALUES ('rolled-back')");
  const aborted = jobs.enqueue(request);
  assert.equal(observer.get({ job_id: aborted.id }), null);
  db.exec('ROLLBACK');
  assert.equal(observer.get({ job_id: aborted.id }), null);
  assert.equal(db.prepare('SELECT count(*) AS total FROM task_fixture').get()?.total, 0);
  assert.equal(db.prepare('SELECT count(*) AS total FROM outbox_fixture').get()?.total, 0);

  db.exec('SAVEPOINT caller');
  db.exec("INSERT INTO task_fixture VALUES ('committed'); INSERT INTO outbox_fixture VALUES ('committed')");
  const job = jobs.enqueue(request);
  db.exec('RELEASE SAVEPOINT caller');
  assert.equal(observer.get({ job_id: job.id })?.status, 'queued');
  assert.equal(db.prepare('SELECT count(*) AS total FROM task_fixture').get()?.total, 1);
  assert.equal(db.prepare('SELECT count(*) AS total FROM outbox_fixture').get()?.total, 1);

  db.exec('BEGIN IMMEDIATE');
  const provisional = jobs.claim({ owner: 'aborted-owner', lease_ms: 100 })!;
  jobs.finish({ job_id: job.id, owner: 'aborted-owner', fencing_token: provisional.fencing_token, outcome: 'succeeded', result: 'provisional' });
  db.exec('ROLLBACK');
  assert.equal(observer.get({ job_id: job.id })?.attempt, 0);
  assert.equal(observer.get({ job_id: job.id })?.status, 'queued');
  const current = jobs.claim({ owner: 'committed-owner', lease_ms: 100 })!;
  assert.throws(() => jobs.finish({ job_id: job.id, owner: 'aborted-owner', fencing_token: provisional.fencing_token, outcome: 'succeeded', result: 'provisional' }), code('lease_lost'));
  assert.equal(current.attempt, 1);
  assert.ok(db.isOpen);
});

test('configuration is strict, durable, WAL-only, and never owns the caller handle', (t) => {
  const f = fixture(); t.after(f.cleanup);
  const { db, jobs } = f.connect();
  jobs.enqueue(request);
  for (const value of [null, 0, 33, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => new DurableJobs(db, { kinds: ['runtime.start', 'observe'], max_concurrency: value as number }), code('invalid_input'));
  }
  for (const value of [null, 0, 100_001, 1.5, Number.NaN]) {
    assert.throws(() => new DurableJobs(db, { kinds: ['runtime.start', 'observe'], max_jobs: value as number }), code('invalid_input'));
  }
  for (const kinds of [[], ['runtime.start', 'runtime.start'], ['BadKind'], Array(65).fill('observe')]) {
    assert.throws(() => new DurableJobs(db, { kinds }), code('invalid_input'));
  }
  assert.throws(() => new DurableJobs(db, { kinds: ['runtime.start', 'observe'], max_concurrency: 2 }), code('configuration_mismatch'));
  assert.throws(() => new DurableJobs(db, { kinds: ['different'] }), code('configuration_mismatch'));
  assert.equal(jobs.list().length, 1);
  assert.ok(db.isOpen);
  const memory = new DatabaseSync(':memory:');
  t.after(() => memory.close());
  assert.throws(() => new DurableJobs(memory, { kinds: ['observe'] }), code('configuration_mismatch'));
  assert.ok(memory.isOpen);
});

test('sparse registered kinds cannot poison schema or configuration before valid construction', (t) => {
  const f = fixture();
  const db = new DatabaseSync(f.path);
  t.after(() => { db.close(); f.cleanup(); });
  db.exec('PRAGMA journal_mode = WAL');
  const schema_version = db.prepare('PRAGMA schema_version').get()?.schema_version;

  assert.throws(() => new DurableJobs(db, { kinds: new Array<string>(1) }), code('invalid_input'));
  assert.equal(db.prepare('PRAGMA schema_version').get()?.schema_version, schema_version);
  assert.equal(db.isTransaction, false);

  const jobs = new DurableJobs(db, { kinds: ['observe'] });
  const job = jobs.enqueue({ kind: 'observe', idempotency_key: 'after-invalid-registry', payload: null });
  const reopened = new DurableJobs(db, { kinds: ['observe'] });
  assert.deepEqual(reopened.get({ job_id: job.id }), job);
});

test('registered kinds reject non-data arrays and invalid names without executing custom code', (t) => {
  const f = fixture(); t.after(f.cleanup);
  let callbacks = 0;
  const getter = () => { callbacks++; return 'observe'; };
  const partial = ['observe']; partial.length = 2;
  const inherited = Object.create(Array.prototype, { 0: { get: getter } });
  class Registry extends Array<string> {}
  const invalid_registries: unknown[] = [
    null, undefined, 'observe', {}, [], ['observe', 'observe'], ['BadKind'], [''], [null], [undefined],
    ['a'.repeat(65)], Array.from({ length: 65 }, (_, index) => `kind.${index}`), partial,
    Object.defineProperty(['observe'], '0', { get: getter }),
    Object.defineProperty(['observe'], '0', { enumerable: false }),
    Object.assign(['observe'], { extra: true }),
    Object.defineProperty(['observe'], 'extra', { value: true }),
    Object.assign(['observe'], { [Symbol('extra')]: true }),
    Object.defineProperty(['observe'], 'map', { get() { callbacks++; return Array.prototype.map; } }),
    Object.assign(['observe'], { map() { callbacks++; return ['observe']; } }),
    Object.setPrototypeOf(['observe'], Object.create(Array.prototype)),
    Object.setPrototypeOf(['observe'], null),
    Object.setPrototypeOf(new Array<string>(1), inherited), new Registry('observe'),
  ];
  for (const [index, kinds] of invalid_registries.entries()) {
    const db = new DatabaseSync(`${f.path}.${index}`);
    try {
      db.exec('PRAGMA journal_mode = WAL');
      const schema_version = db.prepare('PRAGMA schema_version').get()?.schema_version;
      assert.throws(() => new DurableJobs(db, { kinds: kinds as readonly string[] }), code('invalid_input'), `registry ${index}`);
      assert.equal(db.prepare('PRAGMA schema_version').get()?.schema_version, schema_version);
      assert.equal(db.isTransaction, false);
      const jobs = new DurableJobs(db, { kinds: ['observe'] });
      assert.equal(jobs.enqueue({ kind: 'observe', idempotency_key: 'after-invalid', payload: null }).kind, 'observe');
    } finally {
      db.close();
    }
  }
  assert.equal(callbacks, 0);
});

test('plain frozen registries accept 64 unique kinds and 64-byte identifiers in any order', (t) => {
  const f = fixture();
  const db = new DatabaseSync(f.path);
  t.after(() => { db.close(); f.cleanup(); });
  db.exec('PRAGMA journal_mode = WAL');
  const names = Array.from({ length: 64 }, (_, index) => `kind.${index}`);
  names[0] = 'a'.repeat(64);
  const kinds = Object.freeze(names);
  const jobs = new DurableJobs(db, { kinds });
  const reopened = new DurableJobs(db, { kinds: [...kinds].reverse() });
  for (const kind of kinds) {
    const job = jobs.enqueue({ kind, idempotency_key: kind, payload: null });
    assert.deepEqual(reopened.get({ job_id: job.id }), job);
  }
});

for (const [label, surrogate] of [['high', '\ud800'], ['low', '\udc00']] as const) {
  test(`lone ${label} surrogates cannot consume attempts or impersonate a live owner`, (t) => {
    const f = fixture(); t.after(f.cleanup);
    const { jobs } = f.connect();
    const queued = jobs.enqueue(request);
    const malformed_owner = `worker${surrogate}`;
    assert.throws(() => jobs.claim({ owner: malformed_owner, lease_ms: 100 }), code('invalid_input'));
    assert.deepEqual(jobs.get({ job_id: queued.id }), queued);

    const owner = 'worker\ufffd';
    const claim = jobs.claim({ owner, lease_ms: 100 })!;
    assert.equal(claim.attempt, 1);
    assert.equal(claim.fencing_token, 1);
    assert.equal(claim.lease_owner, owner);
    const lease = { job_id: claim.id, owner, fencing_token: claim.fencing_token };
    assert.throws(() => jobs.heartbeat({ ...lease, owner: malformed_owner, lease_ms: 200 }), code('invalid_input'));
    assert.deepEqual(jobs.get({ job_id: claim.id }), claim);
    assert.throws(() => jobs.finish({ ...lease, owner: malformed_owner, outcome: 'succeeded', result: null }), code('invalid_input'));
    assert.deepEqual(jobs.get({ job_id: claim.id }), claim);
    assert.deepEqual(jobs.heartbeat({ ...lease, lease_ms: 100 }), claim);
    const completion = { ...lease, outcome: 'succeeded' as const, result: null };
    const receipt = jobs.finish(completion);
    assert.equal(receipt.owner, owner);
    assert.throws(() => jobs.finish({ ...completion, owner: malformed_owner }), code('invalid_input'));
    assert.deepEqual(jobs.finish(completion), receipt);
  });

  test(`lone ${label} surrogates cannot reserve idempotency keys or resource identities`, (t) => {
    const f = fixture({ max_concurrency: 2 }); t.after(f.cleanup);
    const { jobs } = f.connect();
    const malformed_key = `start-${surrogate}`;
    assert.throws(() => jobs.enqueue({ ...request, idempotency_key: malformed_key }), code('invalid_input'));
    assert.deepEqual(jobs.list(), []);

    const replacement_request = { ...request, idempotency_key: 'start-\ufffd', resource_key: 'host/\ufffd' };
    const first = jobs.enqueue(replacement_request);
    assert.equal(first.idempotency_key, 'start-\ufffd');
    assert.equal(first.resource_key, 'host/\ufffd');
    assert.throws(() => jobs.enqueue({ ...replacement_request, idempotency_key: malformed_key }), code('invalid_input'));
    assert.equal(jobs.enqueue(replacement_request).id, first.id);
    assert.throws(() => jobs.enqueue({ ...request, idempotency_key: 'after-invalid-resource', resource_key: `host/${surrogate}` }), code('invalid_input'));
    assert.deepEqual(jobs.list(), [first]);
    const second = jobs.enqueue({ ...replacement_request, idempotency_key: 'after-invalid-resource' });
    assert.deepEqual(jobs.list(), [first, second]);

    const claim = jobs.claim({ owner: 'worker', lease_ms: 100 })!;
    assert.equal(claim.id, first.id);
    assert.equal(jobs.claim({ owner: 'other', lease_ms: 100 }), null);
    jobs.finish({ job_id: first.id, owner: 'worker', fencing_token: claim.fencing_token, outcome: 'succeeded', result: null });
    const next = jobs.claim({ owner: 'other', lease_ms: 100 })!;
    assert.equal(next.id, second.id);
    assert.equal(next.attempt, 1);
  });

  test(`lone ${label} surrogates are rejected by every job ID boundary without losing a lease`, (t) => {
    const f = fixture(); t.after(f.cleanup);
    const { jobs } = f.connect();
    const job = jobs.enqueue(request);
    const claim = jobs.claim({ owner: 'worker', lease_ms: 100 })!;
    const lease = { job_id: `${job.id}${surrogate}`, owner: 'worker', fencing_token: claim.fencing_token };
    const operations: [string, () => unknown][] = [
      ['get', () => jobs.get({ job_id: lease.job_id })],
      ['cancel', () => jobs.cancel({ job_id: lease.job_id })],
      ['heartbeat', () => jobs.heartbeat({ ...lease, lease_ms: 200 })],
      ['finish', () => jobs.finish({ ...lease, outcome: 'succeeded', result: null })],
      ['reconcile', () => jobs.reconcile({ job_id: lease.job_id, fencing_token: lease.fencing_token, resource_clear: true })],
      ['list', () => jobs.list({ after_id: lease.job_id })],
    ];
    for (const [operation, run] of operations) {
      assert.throws(run, code('invalid_input'), operation);
      assert.deepEqual(jobs.get({ job_id: job.id }), claim);
    }
    const valid_lease = { ...lease, job_id: job.id };
    assert.deepEqual(jobs.heartbeat({ ...valid_lease, lease_ms: 100 }), claim);
    assert.equal(jobs.finish({ ...valid_lease, outcome: 'succeeded', result: null }).status_after, 'succeeded');
  });
}

test('well-formed Unicode identities and escaped JSON surrogates round trip without normalization', (t) => {
  const f = fixture({ max_concurrency: 2 }); t.after(f.cleanup);
  const { db, jobs } = f.connect();
  const owner = 'worker-é-🚀-\ufffd';
  const payload = { '\ud800': 'value\udc00', text: 'é-🚀-\ufffd' };
  const unicode_request = { ...request, idempotency_key: 'start-é-🚀-\ufffd', resource_key: 'host/é-🚀-\ufffd', payload };
  const first = jobs.enqueue(unicode_request);
  const decomposed = jobs.enqueue({ ...unicode_request, idempotency_key: 'start-e\u0301-🚀-\ufffd', resource_key: 'host/e\u0301-🚀-\ufffd' });
  assert.equal(first.idempotency_key, unicode_request.idempotency_key);
  assert.equal(first.resource_key, unicode_request.resource_key);
  assert.deepEqual(first.payload, payload);
  assert.notEqual(decomposed.id, first.id);
  const claim = jobs.claim({ owner, lease_ms: 100 })!;
  assert.equal(claim.lease_owner, owner);
  assert.equal(jobs.claim({ owner: 'worker-e\u0301-🚀-\ufffd', lease_ms: 100 })?.id, decomposed.id);
  const lease = { job_id: first.id, owner, fencing_token: claim.fencing_token };
  assert.equal(jobs.heartbeat({ ...lease, lease_ms: 100 }).lease_owner, owner);
  const completion = { ...lease, outcome: 'succeeded' as const, result: payload };
  const receipt = jobs.finish(completion);
  assert.equal(receipt.owner, owner);
  assert.deepEqual(receipt.result, payload);
  db.close();
  const reopened = f.connect().jobs;
  assert.deepEqual(reopened.finish(completion), receipt);
  assert.deepEqual(reopened.get({ job_id: first.id })?.payload, payload);
  assert.equal(reopened.get({ job_id: 'missing-é-🚀-\ufffd' }), null);
  assert.throws(() => reopened.cancel({ job_id: 'missing-é-🚀-\ufffd' }), code('not_found'));
});

function invalid_json_arrays(getter: () => number): unknown[] {
  class CustomArray extends Array<number> {}
  return [
    new CustomArray(1, 2),
    Object.setPrototypeOf([1, 2], Object.create(Array.prototype)),
    Object.setPrototypeOf([1, 2], null),
    Object.setPrototypeOf([1, 2], {}),
    Object.setPrototypeOf([1, 2], Object.create(Array.prototype, { toJSON: { get: getter } })),
    Object.defineProperty([1, 2], '0', { get: getter }),
  ];
}

test('payload rejects custom array prototypes without executing getters or reserving keys', (t) => {
  const f = fixture(); t.after(f.cleanup);
  const { jobs } = f.connect();
  let getters = 0;
  for (const payload of invalid_json_arrays(() => { getters++; return 1; })) {
    assert.throws(() => jobs.enqueue({ ...request, payload: { nested: payload } as never }), code('invalid_input'));
    assert.deepEqual(jobs.list(), []);
  }
  assert.equal(getters, 0);
  const nested = [2, 3]; Object.freeze(nested);
  const payload = [1, { nested }];
  const job = jobs.enqueue({ ...request, payload });
  assert.deepEqual(job.payload, [1, { nested: [2, 3] }]);
  assert.equal(jobs.enqueue({ ...request, payload: [1, { nested: [2, 3] }] }).id, job.id);
});

test('finish rejects custom array prototypes without executing getters or releasing a lease', (t) => {
  const f = fixture(); t.after(f.cleanup);
  const { jobs } = f.connect();
  const job = jobs.enqueue(request);
  const claim = jobs.claim({ owner: 'worker', lease_ms: 100 })!;
  const lease = { job_id: job.id, owner: 'worker', fencing_token: claim.fencing_token };
  let getters = 0;
  for (const result of invalid_json_arrays(() => { getters++; return 1; })) {
    assert.throws(() => jobs.finish({ ...lease, outcome: 'succeeded', result: [result] as never }), code('invalid_input'));
    assert.deepEqual(jobs.get({ job_id: job.id }), claim);
  }
  assert.equal(getters, 0);
  assert.deepEqual(jobs.heartbeat({ ...lease, lease_ms: 100 }), claim);
  const nested = [2, 3]; Object.freeze(nested);
  const result = [1, { nested }];
  const receipt = jobs.finish({ ...lease, outcome: 'succeeded', result });
  assert.deepEqual(receipt.result, [1, { nested: [2, 3] }]);
  assert.equal(receipt.status_after, 'succeeded');
  assert.deepEqual(jobs.finish({ ...lease, outcome: 'succeeded', result: [1, { nested: [2, 3] }] }), receipt);
});

test('strict JSON, registered kinds, pagination, and timing inputs have finite budgets', (t) => {
  const f = fixture(); t.after(f.cleanup);
  const { jobs } = f.connect();
  const cycle: Record<string, unknown> = {}; cycle.self = cycle;
  const sparse = Array(2);
  const extra = Object.assign([1], { extra: 2 });
  let deep: unknown = null;
  for (let i = 0; i < 34; i++) deep = { next: deep };
  let getter_ran = false;
  const getter = Object.defineProperty({}, 'value', { enumerable: true, get() { getter_ran = true; return 1; } });
  const invalid_json: unknown[] = [undefined, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, 1n,
    new Date(), () => 1, Buffer.from('x'), cycle, sparse, extra, deep, getter, Array(4096).fill(null), 'x'.repeat(65_535)];
  for (const payload of invalid_json) {
    assert.throws(() => jobs.enqueue({ ...request, payload: payload as never }), code('invalid_input'));
  }
  assert.equal(getter_ran, false);
  for (const changes of [
    { kind: 'unregistered' }, { idempotency_key: '' }, { resource_key: 'x'.repeat(201) },
    { max_attempts: 0 }, { max_attempts: 21 }, { max_attempts: 1.5 }, { max_attempts: null },
    { retry_delay_ms: -1 }, { retry_delay_ms: 86_400_001 }, { available_at: -1 }, { available_at: Number.NaN },
    { available_at: Number.MAX_SAFE_INTEGER + 1 }, { extra: true },
  ]) {
    assert.throws(() => jobs.enqueue({ ...request, ...changes } as never), code('invalid_input'));
  }
  assert.equal(jobs.list().length, 0);
  const first = jobs.enqueue({ ...request, payload: 'x'.repeat(65_534), available_at: 1_050 });
  const second = jobs.enqueue({ ...request, idempotency_key: 'second', resource_key: 'other' });
  const third = jobs.enqueue({ ...request, idempotency_key: 'third', resource_key: 'other' });
  assert.deepEqual(jobs.list({ limit: 1 }).map((job) => job.id), [first.id]);
  assert.deepEqual(jobs.list({ limit: 1, after_id: first.id }).map((job) => job.id), [second.id]);
  assert.deepEqual(jobs.list({ after_id: second.id }).map((job) => job.id), [third.id]);
  for (const limit of [0, 101, 1.5, Number.POSITIVE_INFINITY, null]) {
    assert.throws(() => jobs.list({ limit: limit as number }), code('invalid_input'));
    assert.throws(() => jobs.reconcile({ limit: limit as number }), code('invalid_input'));
  }
  assert.throws(() => jobs.list({ after_id: 'unknown' }), code('not_found'));
  assert.throws(() => jobs.list({ status: 'accepted' as never }), code('invalid_input'));
  assert.throws(() => jobs.get({ job_id: 'bad\nkey' }), code('invalid_input'));
  assert.equal(jobs.get({ job_id: 'unknown' }), null);
  assert.throws(() => jobs.cancel({ job_id: 'unknown' }), code('not_found'));
  for (const lease_ms of [0, -1, 3_600_001, 1.5, Number.NaN, null]) {
    assert.throws(() => jobs.claim({ owner: 'worker', lease_ms: lease_ms as number }), code('invalid_input'));
  }
  const claimed = jobs.claim({ owner: 'worker', lease_ms: 1 })!;
  assert.equal(claimed.id, second.id);
  assert.equal(jobs.cancel({ job_id: first.id }).status, 'cancelled');
  assert.equal(jobs.get({ job_id: first.id })?.attempt, 0);
  assert.deepEqual(jobs.list({ status: 'cancelled' }).map((job) => job.id), [first.id]);
  f.set_time(1_001);
  assert.equal(jobs.reconcile()[0]?.id, second.id);
  jobs.reconcile({ job_id: second.id, fencing_token: claimed.fencing_token, resource_clear: true });
  f.set_time(Number.MAX_SAFE_INTEGER);
  assert.throws(() => jobs.claim({ owner: 'overflow', lease_ms: 1 }), code('invalid_input'));
  assert.equal(jobs.get({ job_id: third.id })?.attempt, 0);
});

test('expired attempts exhaust their budget and cancellation during reconciliation never retries', (t) => {
  const f = fixture(); t.after(f.cleanup);
  const { jobs } = f.connect();
  const job = jobs.enqueue({ ...request, max_attempts: 1 });
  const claim = jobs.claim({ owner: 'worker', lease_ms: 1 })!;
  assert.throws(() => jobs.reconcile({ job_id: job.id, fencing_token: claim.fencing_token, resource_clear: true }), code('invalid_state'));
  f.set_time(1_001);
  assert.equal(jobs.reconcile({ limit: 1 })[0]?.id, job.id);
  assert.throws(() => jobs.reconcile({ job_id: job.id, fencing_token: claim.fencing_token, resource_clear: false as never }), code('invalid_input'));
  assert.equal(jobs.reconcile({ job_id: job.id, fencing_token: claim.fencing_token, resource_clear: true }).status, 'failed');
  assert.equal(jobs.get({ job_id: job.id })?.failure_reason, 'attempts_exhausted');
  const next = jobs.enqueue({ ...request, idempotency_key: 'next' });
  const lease = jobs.claim({ owner: 'worker', lease_ms: 1 })!;
  f.set_time(1_002);
  jobs.reconcile();
  assert.equal(jobs.cancel({ job_id: next.id }).status, 'reconciling');
  assert.equal(jobs.reconcile({ job_id: next.id, fencing_token: lease.fencing_token, resource_clear: true }).status, 'cancelled');
  assert.equal(jobs.claim({ owner: 'replacement', lease_ms: 100 }), null);
});

test('schema initialization participates in caller rollback without changing global user_version', (t) => {
  const f = fixture();
  const db = new DatabaseSync(f.path);
  t.after(() => { db.close(); f.cleanup(); });
  db.exec('PRAGMA journal_mode = WAL; PRAGMA user_version = 73; BEGIN IMMEDIATE');
  const provisional = new DurableJobs(db, { kinds: ['observe'], max_jobs: 1, clock: () => 1_000 });
  const job = provisional.enqueue({ kind: 'observe', idempotency_key: 'observe', payload: null });
  assert.ok(db.isTransaction);
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 73);
  db.exec('ROLLBACK');
  const jobs = new DurableJobs(db, { kinds: ['runtime.start', 'observe'], clock: () => 1_000 });
  assert.equal(jobs.get({ job_id: job.id }), null);
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 73);
  assert.equal(db.isTransaction, false);
  assert.ok(db.isOpen);
});

test('completion validates its ACK before releasing any lease or resource', (t) => {
  const f = fixture(); t.after(f.cleanup);
  const { jobs } = f.connect();
  const job = jobs.enqueue(request);
  const claim = jobs.claim({ owner: 'worker', lease_ms: 100 })!;
  const lease = { job_id: job.id, owner: 'worker', fencing_token: claim.fencing_token };
  for (const change of [
    { result: undefined }, { result: 'x'.repeat(65_535) }, { result: Number.NaN },
    { outcome: 'accepted' }, { retryable: true }, { outcome: 'failed' },
    { outcome: 'failed', retryable: 1 }, { fencing_token: 0 }, { fencing_token: 1.5 },
  ]) {
    assert.throws(() => jobs.finish({ ...lease, outcome: 'succeeded', result: null, ...change } as never), code('invalid_input'));
    assert.deepEqual(jobs.get({ job_id: job.id }), claim);
  }
  assert.throws(() => jobs.finish({ ...lease, outcome: 'cancelled', result: null }), code('invalid_state'));
  const receipt = jobs.finish({ ...lease, outcome: 'failed', result: { reason: 'permanent' }, retryable: false });
  assert.equal(receipt.status_after, 'failed');
  assert.equal(jobs.get({ job_id: job.id })?.failure_reason, 'worker_failed');
  assert.deepEqual(jobs.cancel({ job_id: job.id }), jobs.get({ job_id: job.id }));
});

const unicode_controls = [
  ...Array.from({ length: 32 }, (_, index) => String.fromCodePoint(index)),
  ...Array.from({ length: 33 }, (_, index) => String.fromCodePoint(0x7f + index)),
];

test('Unicode controls cannot reserve idempotency keys or resource identities', (t) => {
  const f = fixture({ max_concurrency: 2 }); t.after(f.cleanup);
  const { jobs } = f.connect();
  const first = jobs.enqueue(request);
  for (const control of unicode_controls) {
    assert.throws(() => jobs.enqueue({ ...request, idempotency_key: `key${control}` }), code('invalid_input'));
    assert.throws(() => jobs.enqueue({ ...request, idempotency_key: 'after-invalid-resource', resource_key: `game${control}` }), code('invalid_input'));
    assert.deepEqual(jobs.list(), [first]);
    assert.equal(jobs.enqueue(request).id, first.id);
  }
  const second = jobs.enqueue({ ...request, idempotency_key: 'after-invalid-resource' });
  const claim = jobs.claim({ owner: 'worker', lease_ms: 100 })!;
  assert.equal(claim.id, first.id);
  assert.equal(claim.attempt, 1);
  assert.equal(claim.fencing_token, 1);
  assert.equal(jobs.claim({ owner: 'other', lease_ms: 100 }), null);
  jobs.finish({ job_id: first.id, owner: 'worker', fencing_token: claim.fencing_token, outcome: 'succeeded', result: null });
  const next = jobs.claim({ owner: 'other', lease_ms: 100 })!;
  assert.equal(next.id, second.id);
  assert.equal(next.attempt, 1);
  assert.equal(next.fencing_token, 2);
});

test('Unicode controls in owners cannot consume attempts, change leases, or mutate receipts', (t) => {
  const f = fixture(); t.after(f.cleanup);
  const { jobs } = f.connect();
  const job = jobs.enqueue(request);
  for (const control of unicode_controls) {
    assert.throws(() => jobs.claim({ owner: `worker${control}`, lease_ms: 100 }), code('invalid_input'));
    assert.deepEqual(jobs.get({ job_id: job.id }), job);
  }
  const claim = jobs.claim({ owner: 'worker', lease_ms: 100 })!;
  assert.equal(claim.attempt, 1);
  assert.equal(claim.fencing_token, 1);
  const lease = { job_id: job.id, owner: 'worker', fencing_token: claim.fencing_token };
  const completion = { ...lease, outcome: 'succeeded' as const, result: null };
  for (const control of unicode_controls) {
    assert.throws(() => jobs.heartbeat({ ...lease, owner: `worker${control}`, lease_ms: 200 }), code('invalid_input'));
    assert.throws(() => jobs.finish({ ...completion, owner: `worker${control}` }), code('invalid_input'));
    assert.deepEqual(jobs.get({ job_id: job.id }), claim);
  }
  assert.deepEqual(jobs.heartbeat({ ...lease, lease_ms: 100 }), claim);
  const receipt = jobs.finish(completion);
  const finished = jobs.get({ job_id: job.id });
  for (const control of unicode_controls) {
    assert.throws(() => jobs.finish({ ...completion, owner: `worker${control}` }), code('invalid_input'));
    assert.deepEqual(jobs.finish(completion), receipt);
    assert.deepEqual(jobs.get({ job_id: job.id }), finished);
  }
});

test('Unicode controls are rejected at every job ID boundary without losing ownership', (t) => {
  const f = fixture(); t.after(f.cleanup);
  const { jobs } = f.connect();
  const job = jobs.enqueue(request);
  const claim = jobs.claim({ owner: 'worker', lease_ms: 100 })!;
  const lease = { job_id: job.id, owner: 'worker', fencing_token: claim.fencing_token };
  for (const control of unicode_controls) {
    const job_id = `${job.id}${control}`;
    const operations: [string, () => unknown][] = [
      ['get', () => jobs.get({ job_id })],
      ['cancel', () => jobs.cancel({ job_id })],
      ['heartbeat', () => jobs.heartbeat({ ...lease, job_id, lease_ms: 200 })],
      ['finish', () => jobs.finish({ ...lease, job_id, outcome: 'succeeded', result: null })],
      ['reconcile', () => jobs.reconcile({ job_id, fencing_token: lease.fencing_token, resource_clear: true })],
      ['list', () => jobs.list({ after_id: job_id })],
    ];
    for (const [operation, run] of operations) {
      assert.throws(run, code('invalid_input'), operation);
      assert.deepEqual(jobs.get({ job_id: job.id }), claim);
    }
  }
  assert.equal(jobs.finish({ ...lease, outcome: 'succeeded', result: null }).status_after, 'succeeded');
});

test('Unicode boundaries outside controls preserve identity and unrestricted JSON text', (t) => {
  const f = fixture(); t.after(f.cleanup);
  const { db, jobs } = f.connect();
  const accepted = [' ', '~', '\u00a0', '\u00ad', '\u200d', '\u2060', '\ufeff', '\ud7ff', '\ue000', '\ufffd', '🚀', 'é', 'e\u0301'];
  const payload = { [unicode_controls.join('')]: '\ud800', text: unicode_controls.join(''), '\udfff': '\ufffd🚀' };
  const completed = accepted.map((text) => {
    const owner = `worker${text}`;
    const input = { ...request, idempotency_key: `key${text}`, resource_key: `game${text}`, payload };
    const job = jobs.enqueue(input);
    assert.equal(job.idempotency_key, input.idempotency_key);
    assert.equal(job.resource_key, input.resource_key);
    assert.deepEqual(job.payload, payload);
    assert.equal(jobs.enqueue(input).id, job.id);
    const claim = jobs.claim({ owner, lease_ms: 100 })!;
    assert.equal(claim.id, job.id);
    assert.equal(claim.lease_owner, owner);
    const lease = { job_id: job.id, owner, fencing_token: claim.fencing_token };
    assert.equal(jobs.heartbeat({ ...lease, lease_ms: 100 }).lease_owner, owner);
    const completion = { ...lease, outcome: 'succeeded' as const, result: payload };
    const receipt = jobs.finish(completion);
    assert.equal(receipt.owner, owner);
    assert.deepEqual(receipt.result, payload);
    assert.equal(jobs.get({ job_id: `missing${text}` }), null);
    return { job, completion, receipt };
  });
  assert.equal(jobs.list().length, accepted.length);
  db.close();
  const reopened = f.connect().jobs;
  for (const { job, completion, receipt } of completed) {
    assert.deepEqual(reopened.finish(completion), receipt);
    assert.deepEqual(reopened.get({ job_id: job.id })?.payload, payload);
  }
});
