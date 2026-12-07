export const MANUAL_SESSION_PROTOCOL = 1 as const;
export const MANUAL_SESSION_LIMITS = Object.freeze({
  profiles: 64, sessions: 10_000, sessionsPerTask: 100, page: 100,
  leaseMs: 60_000, durationMs: 3_600_000, readyFiles: 32,
  batchBytes: 65_536, privateBodyBytes: 98_304, attestationAgeMs: 5_000,
});
export interface ManualSessionProfile {
  profile_id: string; project_id: string; target_id: string; label: string;
  map: string; max_duration_ms: number;
}
export type ManualSessionJobStatus = 'queued' | 'leased' | 'cancelling' | 'reconciling' | 'succeeded' | 'failed' | 'cancelled';
export type ManualSessionObservedState = 'queued' | 'starting' | 'running' | 'stopping' | 'unknown' | 'conflict' | 'stopped';
export type ManualSessionStopReason = 'requested' | 'deadline' | 'capacity' | 'task_cancelled' | 'lease_expired';
export interface ManualSessionObservation {
  state: 'starting' | 'running' | 'unknown' | 'conflict';
  map: string | null; server_heartbeat_at: string | null;
  ready_files: number; dropped_events: number;
}
export interface ManualSession {
  id: string; version: number; project_id: string; task_id: string; target_id: string; profile_id: string;
  desired_state: 'running' | 'stopped'; observed_state: ManualSessionObservedState;
  job_id: string; job_status: ManualSessionJobStatus; attempt: number;
  instance_generation: string; launch_digest: string | null; container_id: string | null;
  created_at: string; updated_at: string; deadline_at: string; lease_deadline: string | null;
  stopped_at: string | null; stop_reason: ManualSessionStopReason | null;
  observation: (ManualSessionObservation & { reported_at: string }) | null;
  coverage: 'server_only'; source_attribution: 'incomplete'; delivery: 'best_effort'; completeness: 'not_asserted';
}
export interface CreateManualSessionInput { request_id: string; profile_id: string; expected_version: number }
export interface StopManualSessionInput { request_id: string; expected_version: number }
export interface ManualSessionProfilesResponse { profiles: ManualSessionProfile[] }
export interface ManualSessionsResponse { sessions: ManualSession[] }
export interface ManualSessionResponse { session: ManualSession }
export interface ManualSessionEvidenceResponse { events: import('./evidence.js').StoredEvent[] }
export interface CreateManualSessionResponse extends ManualSessionResponse { task: import('./index.js').Task }
/** Private transport only. Control emits decimal strings; callers preserve tokens verbatim. */
export interface ManualSessionClaim {
  job_id: string; attempt: number; fencing_token: string; session_id: string; instance_id: string;
}
export interface ManualSessionContainerIdentity {
  profile_id: string; target_id: string; claim: ManualSessionClaim; container_id: string; launch_digest: string;
}
export interface ManualSessionExecution extends ManualSessionResponse {
  protocol_version: 1; profile: ManualSessionProfile; claim: ManualSessionClaim;
  identity: ManualSessionContainerIdentity | null;
  action: 'start' | 'observe' | 'stop' | 'reconcile' | 'none'; effect_deadline: string | null;
}
export type ManualSessionDriverAction = 'inspect' | 'reconcile' | 'start' | 'stop';
export type ManualSessionDriverPhase = 'admission' | 'create' | 'start' | 'stop' | 'retire';
export interface ManualSessionAuthorizeInput {
  profile_id: string; target_id: string;
  claim: ManualSessionClaim; action: ManualSessionDriverAction; phase: ManualSessionDriverPhase;
  identity: ManualSessionContainerIdentity | null;
}
export interface ManualSessionReportInput {
  claim: ManualSessionClaim; expected_version: number; request_id: string;
  identity: ManualSessionContainerIdentity | null; observation: ManualSessionObservation;
}
export interface ManualSessionStoppedInput {
  claim: ManualSessionClaim; expected_version: number; request_id: string;
  attestation: {
    state: 'stopped' | 'absent'; identity: ManualSessionContainerIdentity | null;
    checked_at: string; resource_clear: true; retired: boolean;
  };
}
export interface ManualSessionIngestInput { claim: ManualSessionClaim; batch_base64: string }
export * from './manual-session-validation.js';
