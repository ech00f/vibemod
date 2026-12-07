import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { DurableJobs } from '@vibemod/jobs';
import type { Job } from '@vibemod/jobs';
import { createEvidenceStore } from '@vibemod/evidence';
import type { EvidenceStore, TrustedContext } from '@vibemod/evidence';
import {
  MANUAL_SESSION_LIMITS as L, parseCreateManualSession, parseStopManualSession, parseManualProfile,
  parseManualClaim, parseManualReport, parseManualStopped, parseManualAuthorize, parseManualIngest,
  parseUuid, sessionInteger, ValidationError,
} from '@vibemod/contracts';
import type {
  ManualSession as Session, ManualSessionProfile as Profile, ManualSessionClaim as Claim,
  ManualSessionContainerIdentity as Identity, ManualSessionExecution as Execution,
  ManualSessionStopReason as StopReason, CreateManualSessionResponse, ManualSessionEvidenceResponse, ListOptions, Task,
} from '@vibemod/contracts';
import { StoreError } from './store.js';

export interface ManualSessionsOptions { profiles: readonly Profile[]; clock?: () => number }
interface Saved {
  session: Session; profile: Profile; manager_id: string | null;
  identity: Identity | null; effects_possible: boolean; retirement_authorized: boolean;
}
interface Hooks {
  task(id: string): Task;
  event(taskId: string, kind: string, payload: Record<string, unknown>, at: string, expectedTaskVersion?: number): Task;
}
const held = new Set(['leased', 'cancelling', 'reconciling']);
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
const denied = (message: string): never => { throw new StoreError(409, 'OWNERSHIP_CONFLICT', message); };

/** Internal implementation: TaskStore opens, owns and closes the sole SQLite handle. */
export class ManualSessions {
  readonly #db: DatabaseSync;
  readonly #jobs: DurableJobs;
  readonly #evidence: EvidenceStore;
  readonly #profiles: Profile[];
  readonly #clock: () => number;
  readonly #hooks: Hooks;
  #observedNow: number | null = null;
  constructor(db: DatabaseSync, options: ManualSessionsOptions, hooks: Hooks) {
    if (!Array.isArray(options.profiles) || options.profiles.length < 1 || options.profiles.length > L.profiles) throw new ValidationError('Configure 1..64 profiles');
    this.#profiles = options.profiles.map(parseManualProfile);
    if (new Set(this.#profiles.map(p => p.profile_id)).size !== this.#profiles.length) throw new ValidationError('Duplicate profile_id');
    this.#db = db; this.#clock = options.clock ?? Date.now; this.#hooks = hooks;
    this.#jobs = new DurableJobs(db, { kinds: ['manual.server-session'],
      clock: () => this.#now(),
      max_jobs: L.sessions, max_concurrency: 1 });
    this.#evidence = createEvidenceStore(db, { now: this.#clock });
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS manual_sessions_meta (id INTEGER PRIMARY KEY CHECK(id = 1), schema_version INTEGER NOT NULL, last_now INTEGER NOT NULL);
      INSERT OR IGNORE INTO manual_sessions_meta VALUES (1, 1, 0);
      CREATE TABLE IF NOT EXISTS manual_sessions (
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), job_id TEXT NOT NULL UNIQUE,
        deadline INTEGER NOT NULL, terminal INTEGER NOT NULL CHECK(terminal IN (0, 1)),
        data TEXT NOT NULL CHECK(json_valid(data))
      );
      CREATE INDEX IF NOT EXISTS manual_sessions_task ON manual_sessions(task_id, id);
      CREATE INDEX IF NOT EXISTS manual_sessions_deadline ON manual_sessions(terminal, deadline);
      CREATE TABLE IF NOT EXISTS manual_session_receipts (
        request_id TEXT PRIMARY KEY, request_json TEXT NOT NULL, response_json TEXT NOT NULL CHECK(json_valid(response_json))
      );
    `);
    if (this.#db.prepare('SELECT schema_version FROM manual_sessions_meta WHERE id = 1').get()?.schema_version !== 1) throw new Error('Unsupported manual session schema');
  }
  #transaction<T>(work: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE');
    this.#observedNow = 0;
    try { const result = work(); this.#db.exec('COMMIT'); return result; }
    catch (error) {
      const observed = Math.max(this.#observedNow, Number(this.#db.prepare('SELECT last_now FROM manual_sessions_meta WHERE id = 1').get()!.last_now));
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK');
      this.#db.prepare('UPDATE manual_sessions_meta SET last_now = max(last_now, ?) WHERE id = 1').run(observed);
      throw error;
    } finally { this.#observedNow = null; }
  }
  #now(): number {
    const sample = sessionInteger(this.#clock(), 'clock', 0, 8_640_000_000_000_000 - L.durationMs);
    const previous = Number(this.#db.prepare('SELECT last_now FROM manual_sessions_meta WHERE id = 1').get()!.last_now);
    const now = Math.max(sample, previous, this.#observedNow ?? 0);
    // Jobs samples inside its own savepoints; rejection can roll those writes back.
    if (this.#observedNow !== null) this.#observedNow = now;
    this.#db.prepare('UPDATE manual_sessions_meta SET last_now = ? WHERE id = 1').run(now);
    return now;
  }
  #saved(id: string): Saved {
    const row = this.#db.prepare('SELECT data FROM manual_sessions WHERE id = ?').get(id);
    if (!row) throw new StoreError(404, 'NOT_FOUND', 'Manual session not found');
    return JSON.parse(String(row.data)) as Saved;
  }
  #job(saved: Saved): Job { return this.#jobs.get({ job_id: saved.session.job_id })!; }
  #view(saved: Saved): Session {
    const job = this.#job(saved);
    return { ...saved.session, job_status: job.status, attempt: job.attempt,
      lease_deadline: job.lease_deadline === null ? null : new Date(job.lease_deadline).toISOString() };
  }
  #write(saved: Saved): void {
    this.#db.prepare('UPDATE manual_sessions SET data = ?, terminal = ? WHERE id = ?')
      .run(JSON.stringify(saved), saved.session.stopped_at === null ? 0 : 1, saved.session.id);
  }
  #changed(saved: Saved, kind: string, now: number): void {
    saved.session.version++; saved.session.updated_at = new Date(now).toISOString();
    this.#write(saved);
    this.#hooks.event(saved.session.task_id, `manual_session.${kind}`, { session_id: saved.session.id, version: saved.session.version }, saved.session.updated_at);
  }
  #receipt<T>(id: string, request: unknown, work: () => T): T {
    const json = canonical(request);
    const prior = this.#db.prepare('SELECT request_json, response_json FROM manual_session_receipts WHERE request_id = ?').get(id);
    if (prior) {
      if (prior.request_json !== json) throw new StoreError(409, 'IDEMPOTENCY_CONFLICT', 'Request ID already names a different operation');
      return JSON.parse(String(prior.response_json)) as T;
    }
    if (Number(this.#db.prepare('SELECT count(*) AS n FROM manual_session_receipts').get()!.n) >= 100_000) throw new StoreError(409, 'RECEIPT_CAPACITY', 'Retained operation receipt capacity reached');
    const result = work();
    this.#db.prepare('INSERT INTO manual_session_receipts VALUES (?, ?, ?)').run(id, json, JSON.stringify(result));
    return result;
  }
  #version(saved: Saved, version: number): void {
    if (saved.session.version !== version) throw new StoreError(409, 'VERSION_CONFLICT', 'Session changed; reload before retrying');
  }
  #stop(saved: Saved, reason: StopReason, now: number): void {
    if (saved.session.desired_state === 'stopped') return;
    saved.session.desired_state = 'stopped'; saved.session.stop_reason = reason;
    const job = this.#jobs.cancel({ job_id: saved.session.job_id });
    saved.session.observed_state = job.status === 'cancelled' ? 'stopped' : job.status === 'reconciling' ? 'unknown' : 'stopping';
    if (job.status === 'cancelled') saved.session.stopped_at = new Date(now).toISOString();
    this.#changed(saved, 'stop_requested', now);
  }
  #refresh(now: number): number {
    this.#jobs.reconcile({ limit: L.page });
    now = Math.max(now, this.#observedNow ?? 0);
    const rows = this.#db.prepare('SELECT data FROM manual_sessions WHERE terminal = 0 ORDER BY id LIMIT ?').all(L.sessions);
    for (const row of rows) {
      const saved = JSON.parse(String(row.data)) as Saved;
      const job = this.#job(saved);
      if (job.status === 'reconciling' && saved.session.desired_state === 'running') this.#stop(saved, 'lease_expired', now);
      else if (Date.parse(saved.session.deadline_at) <= now) this.#stop(saved, 'deadline', now);
    }
    return Math.max(now, this.#observedNow ?? 0);
  }
  profiles(projectId: string): Profile[] {
    projectId = parseUuid(projectId, 'project_id');
    return structuredClone(this.#profiles.filter(profile => profile.project_id === projectId));
  }
  create(taskId: string, input: unknown): CreateManualSessionResponse {
    taskId = parseUuid(taskId, 'task_id'); const value = parseCreateManualSession(input);
    return this.#transaction(() => this.#receipt(value.request_id, ['create', taskId, value], () => {
      const task = this.#hooks.task(taskId);
      if (task.version !== value.expected_version) throw new StoreError(409, 'VERSION_CONFLICT', 'Task changed; reload before retrying');
      if (['cancelled', 'archived', 'completed', 'accepted'].includes(task.status)) throw new StoreError(409, 'INVALID_TRANSITION', 'Task no longer permits manual sessions');
      const profile = this.#profiles.find(p => p.profile_id === value.profile_id && p.project_id === task.project_id);
      if (!profile) throw new StoreError(404, 'PROFILE_NOT_FOUND', 'Configured profile not found for this project');
      const count = Number(this.#db.prepare('SELECT count(*) AS n FROM manual_sessions').get()!.n);
      const perTask = Number(this.#db.prepare('SELECT count(*) AS n FROM manual_sessions WHERE task_id = ?').get(taskId)!.n);
      if (count >= L.sessions || perTask >= L.sessionsPerTask) throw new StoreError(409, 'SESSION_CAPACITY', 'Retained session capacity reached');
      const now = this.#now(); const at = new Date(now).toISOString(); const id = randomUUID();
      const job = this.#jobs.enqueue({ kind: 'manual.server-session', payload: { session_id: id },
        idempotency_key: `manual-session:${value.request_id}`, resource_key: 'host/game', max_attempts: 1 });
      const session: Session = { id, version: 1, project_id: task.project_id, task_id: taskId,
        target_id: profile.target_id, profile_id: profile.profile_id, desired_state: 'running', observed_state: 'queued',
        job_id: job.id, job_status: job.status, attempt: 0, instance_generation: randomUUID(), launch_digest: null, container_id: null,
        created_at: at, updated_at: at, deadline_at: new Date(now + profile.max_duration_ms).toISOString(), lease_deadline: null,
        stopped_at: null, stop_reason: null, observation: null,
        coverage: 'server_only', source_attribution: 'incomplete', delivery: 'best_effort', completeness: 'not_asserted' };
      const saved: Saved = { session, profile, manager_id: null, identity: null, effects_possible: false, retirement_authorized: false };
      this.#db.prepare('INSERT INTO manual_sessions VALUES (?, ?, ?, ?, 0, ?)').run(id, taskId, job.id, now + profile.max_duration_ms, JSON.stringify(saved));
      const changedTask = this.#hooks.event(taskId, 'manual_session.created', { session_id: id, profile_id: profile.profile_id }, at, value.expected_version);
      return { session, task: changedTask };
    }));
  }
  get(id: string): Session {
    id = parseUuid(id);
    return this.#transaction(() => { this.#refresh(this.#now()); return this.#view(this.#saved(id)); });
  }
  list(taskId: string, options: ListOptions = {}): Session[] {
    taskId = parseUuid(taskId, 'task_id'); this.#hooks.task(taskId);
    const limit = sessionInteger(options.limit ?? L.page, 'limit', 1, L.page);
    const cursor = options.cursor === undefined ? '' : parseUuid(options.cursor, 'cursor');
    return this.#transaction(() => {
      this.#refresh(this.#now());
      return this.#db.prepare('SELECT data FROM manual_sessions WHERE task_id = ? AND id > ? ORDER BY id LIMIT ?').all(taskId, cursor, limit)
        .map(row => this.#view(JSON.parse(String(row.data)) as Saved));
    });
  }
  stop(id: string, input: unknown): { session: Session } {
    id = parseUuid(id); const value = parseStopManualSession(input);
    return this.#transaction(() => this.#receipt(value.request_id, ['stop', id, value], () => {
      const saved = this.#saved(id); this.#version(saved, value.expected_version);
      this.#stop(saved, 'requested', this.#now()); return { session: this.#view(saved) };
    }));
  }
  /** Called only inside TaskStore's task cancellation transaction. */
  stopForTask(taskId: string, at: string): void {
    if (!this.#db.isTransaction) throw new Error('Task cancellation requires the TaskStore transaction');
    const now = Math.max(this.#now(), Date.parse(at));
    this.#db.prepare('UPDATE manual_sessions_meta SET last_now = ? WHERE id = 1').run(now);
    const rows = this.#db.prepare('SELECT data FROM manual_sessions WHERE task_id = ? AND terminal = 0').all(taskId);
    for (const row of rows) this.#stop(JSON.parse(String(row.data)) as Saved, 'task_cancelled', now);
  }
  #claim(saved: Saved): Claim {
    const job = this.#job(saved);
    return { job_id: job.id, attempt: job.attempt, fencing_token: String(job.fencing_token), session_id: saved.session.id, instance_id: saved.session.instance_generation };
  }
  #match(claim: Claim, managerId: string, allowReconcile = false, allowCleanup = false): Saved {
    const saved = this.#saved(claim.session_id); const job = this.#job(saved);
    if (canonical(this.#claim(saved)) !== canonical(claim)) denied('Ownership claim is stale or belongs to another generation');
    if (allowCleanup && saved.session.desired_state === 'stopped' && saved.session.stopped_at !== null && saved.identity !== null && !held.has(job.status)) return saved;
    if (!held.has(job.status) || (!allowReconcile && job.status === 'reconciling')) denied('Lease is no longer live');
    if (job.status !== 'reconciling' && saved.manager_id !== managerId) denied('Another manager owns this lease');
    return saved;
  }
  #identity(saved: Saved, identity: Identity | null): void {
    if (identity === null) { if (saved.identity !== null) denied('Exact saved container identity required'); return; }
    if (identity.profile_id !== saved.profile.profile_id || identity.target_id !== saved.profile.target_id || canonical(identity.claim) !== canonical(this.#claim(saved))) denied('Identity does not match the saved session');
    if (saved.identity && canonical(saved.identity) !== canonical(identity)) denied('Container or launch identity changed');
  }
  #execution(saved: Saved): Execution {
    const session = this.#view(saved); const job = this.#job(saved);
    const action: Execution['action'] = job.status === 'reconciling' ? 'reconcile' : session.desired_state === 'stopped' ? (held.has(job.status) ? 'stop' : 'none') : session.observed_state === 'running' ? 'observe' : 'start';
    return { protocol_version: 1, session, profile: structuredClone(saved.profile), claim: this.#claim(saved), identity: saved.identity, action,
      effect_deadline: job.lease_deadline === null || !['start', 'observe'].includes(action) ? null : new Date(Math.min(job.lease_deadline, Date.parse(session.deadline_at))).toISOString() };
  }
  claim(managerId: string): Execution | null {
    managerId = parseUuid(managerId, 'manager_id');
    return this.#transaction(() => {
      const now = this.#refresh(this.#now());
      const active = (['leased', 'cancelling', 'reconciling'] as const)
        .map(status => this.#jobs.list({ status, limit: 1 })[0]).find(job => job !== undefined);
      if (active) {
        const saved = this.#saved((active.payload as { session_id: string }).session_id);
        return saved.manager_id === managerId || active.status === 'reconciling' ? this.#execution(saved) : null;
      }
      const job = this.#jobs.claim({ owner: managerId, lease_ms: L.leaseMs }); if (!job) return null;
      const saved = this.#saved((job.payload as { session_id: string }).session_id);
      saved.manager_id = managerId; saved.session.observed_state = 'starting'; this.#changed(saved, 'claimed', now);
      return this.#execution(saved);
    });
  }
  poll(managerId: string, input: unknown): Execution {
    const claim = parseManualClaim(input); managerId = parseUuid(managerId, 'manager_id');
    return this.#transaction(() => { this.#refresh(this.#now()); return this.#execution(this.#match(claim, managerId, true)); });
  }
  scan(managerId: string, limit: number = L.page): Execution[] {
    parseUuid(managerId, 'manager_id'); sessionInteger(limit, 'limit', 1, L.page);
    return this.#transaction(() => {
      this.#refresh(this.#now());
      return this.#jobs.list({ status: 'reconciling', limit }).map(job => this.#execution(this.#saved((job.payload as { session_id: string }).session_id)));
    });
  }
  authorize(managerId: string, input: unknown): { authorized: true; effect_deadline: string | null } {
    const value = parseManualAuthorize(input); managerId = parseUuid(managerId, 'manager_id');
    return this.#transaction(() => {
      const now = this.#refresh(this.#now());
      const saved = this.#match(value.claim, managerId, true, value.action !== 'start'); const job = this.#job(saved);
      if (value.profile_id !== saved.profile.profile_id || value.target_id !== saved.profile.target_id) denied('Authorization profile or target does not match the saved session');
      this.#identity(saved, value.identity);
      const { action, phase } = value;
      const validPhase = phase === 'admission' || (action === 'start' && ['create', 'start'].includes(phase)) || (action === 'stop' && ['stop', 'retire'].includes(phase));
      if (!validPhase) denied('Action and phase do not match');
      if (action === 'start') {
        const observation = saved.session.observation;
        if (job.status !== 'leased' || saved.session.desired_state !== 'running' || job.lease_deadline! <= now || Date.parse(saved.session.deadline_at) <= now) denied('Start no longer desired or leased');
        if (!observation || Date.parse(observation.reported_at) < now - L.attestationAgeMs || observation.ready_files >= L.readyFiles || observation.dropped_events > 0 || ['unknown', 'conflict'].includes(observation.state)) denied('Fresh measured spool capacity required before start');
        if (!this.#profiles.some(profile => canonical(profile) === canonical(saved.profile))) denied('Saved profile is no longer configured');
        if (phase === 'create' || phase === 'start') { saved.effects_possible = true; saved.retirement_authorized = false; this.#write(saved); }
      } else if (action === 'stop') {
        if (saved.session.desired_state !== 'stopped') denied('Stop/retire is not desired');
        if (phase === 'retire') { saved.retirement_authorized = true; this.#write(saved); }
      }
      const expires = job.lease_deadline === null ? now + L.attestationAgeMs : job.status === 'reconciling' ? now + L.attestationAgeMs : Math.min(now + L.attestationAgeMs, job.lease_deadline);
      return { authorized: true, effect_deadline: new Date(action === 'start' ? Math.min(expires, Date.parse(saved.session.deadline_at)) : expires).toISOString() };
    });
  }
  report(managerId: string, input: unknown): Execution {
    const value = parseManualReport(input); managerId = parseUuid(managerId, 'manager_id');
    return this.#transaction(() => this.#receipt(value.request_id, ['report', managerId, value], () => {
      const now = this.#refresh(this.#now());
      const saved = this.#match(value.claim, managerId, true); this.#version(saved, value.expected_version); this.#identity(saved, value.identity);
      if (value.observation.server_heartbeat_at !== null && Date.parse(value.observation.server_heartbeat_at) > now) throw new ValidationError('Server heartbeat cannot be in the future');
      if (value.observation.state === 'running' && value.identity === null) denied('Running requires an exact owned identity');
      if (value.identity !== null) {
        saved.identity = value.identity; saved.session.container_id = value.identity.container_id; saved.session.launch_digest = value.identity.launch_digest;
      }
      const oldDrops = saved.session.observation?.dropped_events ?? 0;
      saved.session.observation = { ...value.observation, dropped_events: Math.max(oldDrops, value.observation.dropped_events), reported_at: new Date(now).toISOString() };
      saved.session.observed_state = value.observation.state;
      this.#changed(saved, 'reported', now);
      if (value.observation.ready_files >= L.readyFiles || saved.session.observation.dropped_events > 0) this.#stop(saved, 'capacity', now);
      const job = this.#job(saved);
      if (job.status === 'leased') this.#jobs.heartbeat({ job_id: saved.session.job_id, owner: saved.manager_id!, fencing_token: job.fencing_token, lease_ms: L.leaseMs });
      return this.#execution(saved);
    }));
  }
  stopped(managerId: string, input: unknown): { session: Session } {
    const value = parseManualStopped(input); managerId = parseUuid(managerId, 'manager_id');
    return this.#transaction(() => this.#receipt(value.request_id, ['stopped', managerId, value], () => {
      const now = this.#refresh(this.#now());
      const saved = this.#match(value.claim, managerId, true); this.#version(saved, value.expected_version); this.#identity(saved, value.attestation.identity);
      if (saved.session.desired_state !== 'stopped') denied('A start report cannot finish a long-lived session job');
      const age = now - Date.parse(value.attestation.checked_at);
      if (age < 0 || age > L.attestationAgeMs) denied('Resource-clear attestation must be fresh');
      if (value.attestation.state === 'stopped' && value.attestation.identity === null) denied('Stopped proof requires exact container identity');
      if (saved.effects_possible && saved.identity === null && !(value.attestation.retired && saved.retirement_authorized)) denied('Uncertain effects require separately authorized retirement');
      if (value.attestation.retired && !saved.retirement_authorized) denied('Retirement was not separately authorized');
      const job = this.#job(saved);
      if (job.status === 'reconciling') this.#jobs.reconcile({ job_id: job.id, fencing_token: job.fencing_token, resource_clear: true });
      else this.#jobs.finish({ job_id: job.id, owner: saved.manager_id!, fencing_token: job.fencing_token, outcome: 'cancelled', result: { session_id: saved.session.id, resource_clear: true } });
      saved.session.observed_state = 'stopped'; saved.session.stopped_at = new Date(now).toISOString();
      this.#changed(saved, 'stopped', now); return { session: this.#view(saved) };
    }));
  }
  ingest(managerId: string, input: unknown) {
    const value = parseManualIngest(input); managerId = parseUuid(managerId, 'manager_id');
    const bytes = Buffer.from(value.batch_base64, 'base64');
    if (bytes.length > L.batchBytes || bytes.toString('base64') !== value.batch_base64) throw new ValidationError('Invalid bounded base64 batch');
    const context = this.#transaction((): TrustedContext => {
      this.#refresh(this.#now()); const saved = this.#match(value.claim, managerId);
      return this.#context(saved);
    });
    // Evidence owns its committed receipt transaction; never nest it inside the session transaction.
    return this.#evidence.ingest(bytes, context);
  }
  #context(saved: Saved): TrustedContext {
    const s = saved.session;
    return { projectId: s.project_id, taskId: s.task_id, targetId: s.target_id, instanceId: s.instance_generation };
  }
  evidence(id: string, after = 0, limit: number = L.page): ManualSessionEvidenceResponse {
    id = parseUuid(id); sessionInteger(after, 'after', 0, Number.MAX_SAFE_INTEGER); sessionInteger(limit, 'limit', 1, L.page);
    const context = this.#context(this.#saved(id));
    return { events: this.#evidence.queryEvents({ projectId: context.projectId, taskId: context.taskId!, targetId: context.targetId, instanceId: context.instanceId, afterId: after, limit }) };
  }
}
