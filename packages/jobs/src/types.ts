export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export type JobStatus = 'queued' | 'leased' | 'cancelling' | 'reconciling' | 'succeeded' | 'failed' | 'cancelled';
export type FinishOutcome = 'succeeded' | 'failed' | 'cancelled';

export interface JobsOptions {
  /** Persisted as queue configuration; all handles must register the same kinds. */
  kinds: readonly string[];
  /** Trusted control clock in integer Unix milliseconds; observed time never decreases. */
  clock?: () => number;
  /** Global held-attempt limit, including expired and cancelling attempts. Default 1. */
  max_concurrency?: number;
  /** Includes retained terminal jobs and their idempotency keys. */
  max_jobs?: number;
}

export interface EnqueueInput {
  kind: string;
  payload: JsonValue;
  idempotency_key: string;
  resource_key?: string;
  max_attempts?: number;
  retry_delay_ms?: number;
  available_at?: number;
}

export interface JobKey { job_id: string }

export interface Job {
  id: string;
  kind: string;
  payload: JsonValue;
  idempotency_key: string;
  resource_key: string | null;
  status: JobStatus;
  attempt: number;
  max_attempts: number;
  retry_delay_ms: number;
  available_at: number;
  created_at: number;
  updated_at: number;
  lease_owner: string | null;
  lease_deadline: number | null;
  fencing_token: number;
  cancel_requested: boolean;
  last_result: JsonValue | null;
  failure_reason: 'attempts_exhausted' | 'worker_failed' | null;
}

export interface ClaimInput { owner: string; lease_ms: number }
export interface LeaseKey extends JobKey { owner: string; fencing_token: number }
export interface HeartbeatInput extends LeaseKey { lease_ms: number }
/**
 * A live owner ACK: this attempt's effects are complete/stopped and its resource is clear.
 * Failed attempts may retry only after this ACK. Cancelling attempts must report cancelled.
 * Commit the caller's outer transaction before dispatching work or acknowledging completion.
 */
export type FinishInput = LeaseKey & (
  | { outcome: 'succeeded' | 'cancelled'; result: JsonValue }
  | { outcome: 'failed'; result: JsonValue; retryable: boolean }
);

/** Immutable per-attempt receipt; identical replay returns this receipt, not the current job. */
export interface FinishReceipt extends LeaseKey {
  outcome: FinishOutcome;
  result: JsonValue;
  retryable: boolean;
  accepted_at: number;
  status_after: JobStatus;
}

export interface ListInput {
  limit?: number;
  status?: JobStatus;
  /** Last returned id, in stable insertion order. */
  after_id?: string;
}

export interface ReconcileScan { limit?: number }
export interface ReconcileAcknowledgement extends JobKey {
  fencing_token: number;
  /** Trusted caller attests old side effects are stopped/absent and the resource is clear. */
  resource_clear: true;
}

export type JobsErrorCode =
  | 'invalid_input' | 'capacity' | 'idempotency_conflict' | 'lease_lost'
  | 'receipt_conflict' | 'not_found' | 'invalid_state' | 'schema_mismatch'
  | 'configuration_mismatch';

export class JobsError extends Error {
  constructor(public readonly code: JobsErrorCode, message: string) {
    super(message);
    this.name = 'JobsError';
  }
}
