import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import type {
  ClaimInput, EnqueueInput, FinishInput, FinishReceipt, HeartbeatInput, Job, JobKey,
  JobsOptions, JobStatus, JsonValue, LeaseKey, ListInput, ReconcileAcknowledgement, ReconcileScan,
} from './types.js';
import { JobsError } from './types.js';
import { canonical_json, deadline, integer, invalid, MAX_LIST, record, STATUSES, text } from './validation.js';

export * from './types.js';

type Row = Record<string, SQLOutputValue>;
const ACTIVE = "'leased', 'cancelling', 'reconciling'";
const LEASE_FIELDS = ['job_id', 'owner', 'fencing_token'] as const;

/** Synchronous state module hosted by control, on control's externally owned WAL connection. */
export class DurableJobs {
  readonly #db: DatabaseSync;
  readonly #clock: () => number;
  readonly #kinds: Set<string>;
  readonly #max_jobs: number;
  readonly #max_concurrency: number;
  #savepoint_id = 0;

  constructor(db: DatabaseSync, options: JobsOptions) {
    const input = record(options, ['kinds', 'clock', 'max_jobs', 'max_concurrency'], ['kinds']);
    const registry = input.kinds;
    if (!Array.isArray(registry) || Object.getPrototypeOf(registry) !== Array.prototype || registry.length === 0 || registry.length > 64) {
      invalid('kinds must contain 1..64 registered kinds in a plain array');
    }
    if (Reflect.ownKeys(registry).length !== registry.length + 1) invalid('kinds must be dense without extra properties');
    const kinds: string[] = [];
    for (let index = 0; index < registry.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(registry, index);
      if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) invalid('kinds entries must be enumerable data properties');
      const name = text(descriptor.value, 'kind', 64);
      if (!/^[a-z][a-z0-9._-]*$/u.test(name)) invalid('kind must be a registered lowercase identifier');
      kinds.push(name);
    }
    kinds.sort();
    if (new Set(kinds).size !== kinds.length) invalid('Duplicate registered kind');
    if (Object.hasOwn(input, 'clock') && typeof input.clock !== 'function') invalid('clock must be a function');
    this.#db = db;
    this.#clock = (input.clock as (() => number) | undefined) ?? Date.now;
    this.#kinds = new Set(kinds);
    this.#max_jobs = Object.hasOwn(input, 'max_jobs') ? integer(input.max_jobs, 'max_jobs', 1, 100_000) : 10_000;
    this.#max_concurrency = Object.hasOwn(input, 'max_concurrency') ? integer(input.max_concurrency, 'max_concurrency', 1, 32) : 1;
    if (db.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'wal') {
      throw new JobsError('configuration_mismatch', 'Owner must configure a file-backed WAL database before constructing DurableJobs');
    }
    const config = JSON.stringify({ kinds, max_jobs: this.#max_jobs, max_concurrency: this.#max_concurrency });
    // Schema inspection can start a WAL read snapshot. Reserve the writer first;
    // an existing caller transaction remains entirely under its caller's control.
    const own_transaction = !db.isTransaction;
    if (own_transaction) db.exec('BEGIN IMMEDIATE');
    try {
      this.#atomic(() => {
        db.exec(`CREATE TABLE IF NOT EXISTS vibemod_jobs_meta (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          schema_version INTEGER NOT NULL,
          config_json TEXT NOT NULL,
          fencing_token INTEGER NOT NULL CHECK (fencing_token BETWEEN 0 AND 9007199254740991),
          last_now INTEGER NOT NULL CHECK (last_now BETWEEN 0 AND 9007199254740991)
        ) STRICT`);
        db.prepare(`INSERT OR IGNORE INTO vibemod_jobs_meta VALUES (1, 1, ?, 0, 0)`).run(config);
        const meta = db.prepare('SELECT * FROM vibemod_jobs_meta WHERE singleton = 1').get()!;
        if (meta.schema_version !== 1) throw new JobsError('schema_mismatch', 'Unsupported jobs schema marker');
        if (meta.config_json !== config) throw new JobsError('configuration_mismatch', 'Jobs configuration differs from the durable configuration');
        db.exec(`CREATE TABLE IF NOT EXISTS vibemod_jobs_queue (
          sequence INTEGER PRIMARY KEY AUTOINCREMENT,
          id TEXT NOT NULL UNIQUE,
          kind TEXT NOT NULL,
          payload_json TEXT NOT NULL CHECK (length(CAST(payload_json AS BLOB)) <= 65536),
          idempotency_key TEXT NOT NULL UNIQUE,
          request_json TEXT NOT NULL,
          resource_key TEXT,
          status TEXT NOT NULL CHECK (status IN ('queued', ${ACTIVE}, 'succeeded', 'failed', 'cancelled')),
          attempt INTEGER NOT NULL CHECK (attempt BETWEEN 0 AND 20),
          max_attempts INTEGER NOT NULL CHECK (max_attempts BETWEEN 1 AND 20 AND attempt <= max_attempts),
          retry_delay_ms INTEGER NOT NULL CHECK (retry_delay_ms BETWEEN 0 AND 86400000),
          available_at INTEGER NOT NULL CHECK (available_at BETWEEN 0 AND 9007199254740991),
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          lease_owner TEXT,
          lease_deadline INTEGER,
          fencing_token INTEGER NOT NULL CHECK (fencing_token BETWEEN 0 AND 9007199254740991),
          cancel_requested INTEGER NOT NULL CHECK (cancel_requested IN (0, 1)),
          last_result_json TEXT CHECK (length(CAST(last_result_json AS BLOB)) <= 65536),
          failure_reason TEXT CHECK (failure_reason IN ('attempts_exhausted', 'worker_failed')),
          CHECK ((status IN (${ACTIVE}) AND lease_owner IS NOT NULL AND lease_deadline IS NOT NULL)
            OR (status NOT IN (${ACTIVE}) AND lease_owner IS NULL AND lease_deadline IS NULL))
        ) STRICT;
        CREATE INDEX IF NOT EXISTS vibemod_jobs_ready ON vibemod_jobs_queue (status, available_at, sequence);
        CREATE UNIQUE INDEX IF NOT EXISTS vibemod_jobs_active_resource ON vibemod_jobs_queue (resource_key)
          WHERE resource_key IS NOT NULL AND status IN (${ACTIVE});
        CREATE TABLE IF NOT EXISTS vibemod_jobs_receipts (
          job_id TEXT NOT NULL,
          fencing_token INTEGER NOT NULL,
          owner TEXT NOT NULL,
          request_json TEXT NOT NULL,
          outcome TEXT NOT NULL CHECK (outcome IN ('succeeded', 'failed', 'cancelled')),
          result_json TEXT NOT NULL CHECK (length(CAST(result_json AS BLOB)) <= 65536),
          retryable INTEGER NOT NULL CHECK (retryable IN (0, 1)),
          accepted_at INTEGER NOT NULL,
          status_after TEXT NOT NULL CHECK (status_after IN ('queued', 'succeeded', 'failed', 'cancelled')),
          PRIMARY KEY (job_id, fencing_token)
        ) STRICT`);
      }, false);
      if (own_transaction) db.exec('COMMIT');
    } catch (error) {
      if (own_transaction && db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  enqueue(input: EnqueueInput): Job {
    const value = record(input, ['kind', 'payload', 'idempotency_key', 'resource_key', 'max_attempts', 'retry_delay_ms', 'available_at'], ['kind', 'payload', 'idempotency_key']);
    const kind = text(value.kind, 'kind', 64);
    if (!this.#kinds.has(kind)) invalid('Unregistered job kind');
    const key = text(value.idempotency_key, 'idempotency_key');
    const payload = canonical_json(value.payload);
    const resource = Object.hasOwn(value, 'resource_key') ? text(value.resource_key, 'resource_key') : null;
    const attempts = Object.hasOwn(value, 'max_attempts') ? integer(value.max_attempts, 'max_attempts', 1, 20) : 3;
    const delay = Object.hasOwn(value, 'retry_delay_ms') ? integer(value.retry_delay_ms, 'retry_delay_ms', 0, 86_400_000) : 1_000;
    const available = Object.hasOwn(value, 'available_at') ? integer(value.available_at, 'available_at', 0) : null;
    const request = JSON.stringify([kind, payload, key, resource, attempts, delay, available]);
    return this.#atomic(() => {
      const existing = this.#db.prepare('SELECT * FROM vibemod_jobs_queue WHERE idempotency_key = ?').get(key);
      if (existing) {
        if (existing.request_json !== request) throw new JobsError('idempotency_conflict', 'Idempotency key already names a different request');
        return this.#job(existing);
      }
      if ((this.#db.prepare('SELECT count(*) AS total FROM vibemod_jobs_queue').get()!.total as number) >= this.#max_jobs) {
        throw new JobsError('capacity', 'Durable retained-job capacity reached');
      }
      const now = this.#now();
      const id = randomUUID();
      this.#db.prepare(`INSERT INTO vibemod_jobs_queue (
        id, kind, payload_json, idempotency_key, request_json, resource_key, status, attempt, max_attempts,
        retry_delay_ms, available_at, created_at, updated_at, lease_owner, lease_deadline, fencing_token, cancel_requested
      ) VALUES (?, ?, ?, ?, ?, ?, 'queued', 0, ?, ?, ?, ?, ?, NULL, NULL, 0, 0)`)
        .run(id, kind, payload, key, request, resource, attempts, delay, available ?? now, now, now);
      return this.#required(id);
    });
  }

  claim(input: ClaimInput): Job | null {
    const value = record(input, ['owner', 'lease_ms'], ['owner', 'lease_ms']);
    const owner = text(value.owner, 'owner');
    const duration = integer(value.lease_ms, 'lease_ms', 1, 3_600_000);
    return this.#atomic(() => {
      const now = this.#now();
      const expires = deadline(now, duration);
      const active = this.#db.prepare(`SELECT count(*) AS total FROM vibemod_jobs_queue WHERE status IN (${ACTIVE})`).get()!.total as number;
      if (active >= this.#max_concurrency) return null;
      const candidate = this.#db.prepare(`SELECT ready.id FROM vibemod_jobs_queue AS ready
        WHERE ready.status = 'queued' AND ready.available_at <= ? AND ready.attempt < ready.max_attempts
          AND (ready.resource_key IS NULL OR NOT EXISTS (
            SELECT 1 FROM vibemod_jobs_queue AS held
            WHERE held.resource_key = ready.resource_key AND held.status IN (${ACTIVE})
          )) ORDER BY ready.available_at, ready.sequence LIMIT 1`).get(now);
      if (!candidate) return null;
      const token = integer((this.#db.prepare('SELECT fencing_token FROM vibemod_jobs_meta WHERE singleton = 1').get()!.fencing_token as number) + 1, 'fencing token', 1);
      this.#db.prepare('UPDATE vibemod_jobs_meta SET fencing_token = ? WHERE singleton = 1').run(token);
      this.#db.prepare(`UPDATE vibemod_jobs_queue SET status = 'leased', attempt = attempt + 1,
        lease_owner = ?, lease_deadline = ?, fencing_token = ?, updated_at = ? WHERE id = ?`)
        .run(owner, expires, token, now, candidate.id!);
      return this.#required(candidate.id as string);
    });
  }

  heartbeat(input: HeartbeatInput): Job {
    const value = record(input, [...LEASE_FIELDS, 'lease_ms'], [...LEASE_FIELDS, 'lease_ms']);
    const lease = this.#lease_key(value);
    const duration = integer(value.lease_ms, 'lease_ms', 1, 3_600_000);
    return this.#atomic(() => {
      const now = this.#now();
      const job = this.#live_lease(lease, now);
      if (job.status !== 'leased') throw new JobsError('lease_lost', 'Cancellation/reconciliation prevents heartbeat');
      this.#db.prepare('UPDATE vibemod_jobs_queue SET lease_deadline = ?, updated_at = ? WHERE id = ?')
        .run(Math.max(job.lease_deadline!, deadline(now, duration)), now, job.id);
      return this.#required(job.id);
    });
  }

  finish(input: FinishInput): FinishReceipt {
    const value = record(input, [...LEASE_FIELDS, 'outcome', 'result', 'retryable'], [...LEASE_FIELDS, 'outcome', 'result']);
    const lease = this.#lease_key(value);
    if (value.outcome !== 'succeeded' && value.outcome !== 'failed' && value.outcome !== 'cancelled') invalid('Invalid finish outcome');
    const outcome = value.outcome;
    if (outcome === 'failed' ? typeof value.retryable !== 'boolean' : Object.hasOwn(value, 'retryable')) {
      invalid('retryable is a required boolean only for failed outcomes');
    }
    const retryable = outcome === 'failed' && value.retryable === true;
    const result = canonical_json(value.result);
    const request = JSON.stringify([outcome, result, retryable]);
    return this.#atomic(() => {
      const prior = this.#db.prepare('SELECT * FROM vibemod_jobs_receipts WHERE job_id = ? AND fencing_token = ?')
        .get(lease.job_id, lease.fencing_token);
      if (prior) {
        if (prior.owner !== lease.owner) throw new JobsError('lease_lost', 'Receipt belongs to another owner');
        if (prior.request_json !== request) throw new JobsError('receipt_conflict', 'A different finish was already accepted for this lease');
        return this.#receipt(prior);
      }
      const now = this.#now();
      const job = this.#live_lease(lease, now);
      if ((job.status === 'cancelling') !== (outcome === 'cancelled')) {
        throw new JobsError('invalid_state', 'Cancelling ownership must acknowledge cancellation and clear its side effects');
      }
      const retry = outcome === 'failed' && retryable && job.attempt < job.max_attempts;
      const status: JobStatus = retry ? 'queued' : outcome;
      const available = retry ? deadline(now, job.retry_delay_ms) : job.available_at;
      const reason = outcome === 'failed' && !retry ? (retryable ? 'attempts_exhausted' : 'worker_failed') : null;
      this.#db.prepare(`UPDATE vibemod_jobs_queue SET status = ?, available_at = ?, lease_owner = NULL,
        lease_deadline = NULL, last_result_json = ?, failure_reason = ?, updated_at = ? WHERE id = ?`)
        .run(status, available, result, reason, now, job.id);
      this.#db.prepare('INSERT INTO vibemod_jobs_receipts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(job.id, lease.fencing_token, lease.owner, request, outcome, result, retryable ? 1 : 0, now, status);
      return this.#receipt(this.#db.prepare('SELECT * FROM vibemod_jobs_receipts WHERE job_id = ? AND fencing_token = ?').get(job.id, lease.fencing_token)!);
    });
  }

  cancel(input: JobKey): Job {
    const value = record(input, ['job_id'], ['job_id']);
    const id = text(value.job_id, 'job_id');
    return this.#atomic(() => {
      const job = this.#required(id);
      if (!['queued', 'leased', 'cancelling', 'reconciling'].includes(job.status) || job.cancel_requested) return job;
      const now = this.#now();
      const status = job.status === 'queued' ? 'cancelled' : job.status === 'leased' ? 'cancelling' : job.status;
      this.#db.prepare('UPDATE vibemod_jobs_queue SET status = ?, cancel_requested = 1, updated_at = ? WHERE id = ?')
        .run(status, now, id);
      return this.#required(id);
    });
  }

  reconcile(input: ReconcileAcknowledgement): Job;
  reconcile(input?: ReconcileScan): Job[];
  reconcile(input: ReconcileAcknowledgement | ReconcileScan = {}): Job | Job[] {
    const value = record(input, ['job_id', 'fencing_token', 'resource_clear', 'limit']);
    if (Object.hasOwn(value, 'job_id')) {
      record(input, ['job_id', 'fencing_token', 'resource_clear'], ['job_id', 'fencing_token', 'resource_clear']);
      const id = text(value.job_id, 'job_id');
      const token = integer(value.fencing_token, 'fencing_token', 1);
      if (value.resource_clear !== true) invalid('Reconciliation requires an explicit resource_clear: true acknowledgement');
      return this.#atomic(() => {
        const now = this.#now();
        const job = this.#required(id);
        if (job.fencing_token !== token) throw new JobsError('lease_lost', 'Reconciliation belongs to a replaced lease');
        if (job.status !== 'reconciling') throw new JobsError('invalid_state', 'Scan the expired lease before acknowledging its reconciliation');
        const status = job.cancel_requested ? 'cancelled' : job.attempt >= job.max_attempts ? 'failed' : 'queued';
        const available = status === 'queued' ? deadline(now, job.retry_delay_ms) : job.available_at;
        this.#db.prepare(`UPDATE vibemod_jobs_queue SET status = ?, available_at = ?, lease_owner = NULL,
          lease_deadline = NULL, failure_reason = ?, updated_at = ? WHERE id = ?`)
          .run(status, available, status === 'failed' ? 'attempts_exhausted' : null, now, id);
        return this.#required(id);
      });
    }
    record(input, ['limit']);
    const limit = Object.hasOwn(value, 'limit') ? integer(value.limit, 'limit', 1, MAX_LIST) : MAX_LIST;
    return this.#atomic(() => {
      const now = this.#now();
      this.#db.prepare(`UPDATE vibemod_jobs_queue SET status = 'reconciling', updated_at = ? WHERE id IN (
        SELECT id FROM vibemod_jobs_queue WHERE status IN ('leased', 'cancelling') AND lease_deadline <= ?
        ORDER BY lease_deadline, sequence LIMIT ?
      )`).run(now, now, limit);
      return this.#db.prepare("SELECT * FROM vibemod_jobs_queue WHERE status = 'reconciling' ORDER BY sequence LIMIT ?")
        .all(limit).map((row) => this.#job(row));
    });
  }

  get(input: JobKey): Job | null {
    const value = record(input, ['job_id'], ['job_id']);
    const row = this.#db.prepare('SELECT * FROM vibemod_jobs_queue WHERE id = ?').get(text(value.job_id, 'job_id'));
    return row ? this.#job(row) : null;
  }

  list(input: ListInput = {}): Job[] {
    const value = record(input, ['limit', 'status', 'after_id']);
    const limit = Object.hasOwn(value, 'limit') ? integer(value.limit, 'limit', 1, MAX_LIST) : MAX_LIST;
    if (Object.hasOwn(value, 'status') && !STATUSES.includes(value.status as JobStatus)) invalid('Invalid job status');
    let after = 0;
    if (Object.hasOwn(value, 'after_id')) {
      const row = this.#db.prepare('SELECT sequence FROM vibemod_jobs_queue WHERE id = ?').get(text(value.after_id, 'after_id'));
      if (!row) throw new JobsError('not_found', 'Unknown list cursor');
      after = row.sequence as number;
    }
    return this.#db.prepare(`SELECT * FROM vibemod_jobs_queue WHERE sequence > ?
      AND (? IS NULL OR status = ?) ORDER BY sequence LIMIT ?`).all(after, value.status as string ?? null, value.status as string ?? null, limit)
      .map((row) => this.#job(row));
  }

  #lease_key(value: Record<string, unknown>): LeaseKey {
    return {
      job_id: text(value.job_id, 'job_id'), owner: text(value.owner, 'owner'),
      fencing_token: integer(value.fencing_token, 'fencing_token', 1),
    };
  }

  #live_lease(lease: LeaseKey, now: number): Job {
    const job = this.#required(lease.job_id);
    if ((job.status !== 'leased' && job.status !== 'cancelling') || job.lease_owner !== lease.owner ||
      job.fencing_token !== lease.fencing_token || job.lease_deadline === null || job.lease_deadline <= now) {
      throw new JobsError('lease_lost', 'Lease is expired, replaced, or owned by another worker');
    }
    return job;
  }

  #receipt(row: Row): FinishReceipt {
    return {
      job_id: row.job_id as string, owner: row.owner as string, fencing_token: row.fencing_token as number,
      outcome: row.outcome as FinishReceipt['outcome'], result: JSON.parse(row.result_json as string) as JsonValue,
      retryable: row.retryable === 1, accepted_at: row.accepted_at as number, status_after: row.status_after as JobStatus,
    };
  }

  #atomic<T>(operation: () => T, lock = true): T {
    const name = `vibemod_jobs_op_${++this.#savepoint_id}`;
    this.#db.exec(`SAVEPOINT ${name}`);
    try {
      // The first write serializes contenders before any claim/capacity reads, including under WAL.
      if (lock) this.#db.exec('UPDATE vibemod_jobs_meta SET fencing_token = fencing_token WHERE singleton = 1');
      const value = operation();
      this.#db.exec(`RELEASE SAVEPOINT ${name}`);
      return value;
    } catch (error) {
      // A rejected lease must not revive after clock rollback. Keep only the observed
      // clock watermark; roll back every other change made by the operation.
      const observed = lock && error instanceof JobsError
        ? this.#db.prepare('SELECT last_now FROM vibemod_jobs_meta WHERE singleton = 1').get()!.last_now as number
        : null;
      this.#db.exec(`ROLLBACK TO SAVEPOINT ${name}`);
      if (observed !== null) this.#db.prepare('UPDATE vibemod_jobs_meta SET last_now = ? WHERE singleton = 1').run(observed);
      this.#db.exec(`RELEASE SAVEPOINT ${name}`);
      throw error;
    }
  }

  #now(): number {
    const sample = integer(this.#clock(), 'clock', 0);
    const previous = this.#db.prepare('SELECT last_now FROM vibemod_jobs_meta WHERE singleton = 1').get()!.last_now as number;
    const now = Math.max(sample, previous);
    this.#db.prepare('UPDATE vibemod_jobs_meta SET last_now = ? WHERE singleton = 1').run(now);
    return now;
  }

  #required(id: string): Job {
    const row = this.#db.prepare('SELECT * FROM vibemod_jobs_queue WHERE id = ?').get(id);
    if (!row) throw new JobsError('not_found', 'Unknown job');
    return this.#job(row);
  }

  #job(row: Row): Job {
    return {
      id: row.id as string, kind: row.kind as string, payload: JSON.parse(row.payload_json as string) as JsonValue,
      idempotency_key: row.idempotency_key as string, resource_key: row.resource_key as string | null,
      status: row.status as JobStatus, attempt: row.attempt as number, max_attempts: row.max_attempts as number,
      retry_delay_ms: row.retry_delay_ms as number, available_at: row.available_at as number,
      created_at: row.created_at as number, updated_at: row.updated_at as number,
      lease_owner: row.lease_owner as string | null, lease_deadline: row.lease_deadline as number | null,
      fencing_token: row.fencing_token as number, cancel_requested: row.cancel_requested === 1,
      last_result: row.last_result_json === null ? null : JSON.parse(row.last_result_json as string) as JsonValue,
      failure_reason: row.failure_reason as Job['failure_reason'],
    };
  }
}
