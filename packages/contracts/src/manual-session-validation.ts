import { ValidationError, parseUuid } from './validation.js';
import { MANUAL_SESSION_LIMITS as L } from './manual-sessions.js';
import type {
  CreateManualSessionInput, StopManualSessionInput, ManualSessionProfile, ManualSessionClaim,
  ManualSessionContainerIdentity, ManualSessionObservation, ManualSessionReportInput,
  ManualSessionStoppedInput, ManualSessionAuthorizeInput, ManualSessionIngestInput,
} from './manual-sessions.js';
function fail(message: string): never { throw new ValidationError(message); }
export function sessionObject(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail('Expected a plain JSON object');
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !keys.includes(key)) fail('Unknown session field');
    const field = Object.getOwnPropertyDescriptor(value, key)!;
    if (!('value' in field) || !field.enumerable) fail('Expected enumerable data fields');
  }
  return value as Record<string, unknown>;
}
export function sessionInteger(value: unknown, field: string, min = 1, max = Number.MAX_SAFE_INTEGER - 1): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) fail(`${field} is outside its integer bounds`);
  return value;
}
function text(value: unknown, field: string, max: number, pattern?: RegExp): string {
  if (typeof value !== 'string' || !value.length || value.length > max || /[\u0000-\u001f\u007f]/u.test(value) || value.trim() !== value || (pattern && !pattern.test(value))) fail(`Invalid ${field}`);
  return value;
}
function slug(value: unknown, field: string): string { return text(value, field, 48, /^[a-z][a-z0-9-]{0,47}$/u); }
export function sessionUtc(value: unknown, field = 'timestamp'): string {
  const parsed = text(value, field, 24, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u);
  if (!Number.isFinite(Date.parse(parsed)) || new Date(parsed).toISOString() !== parsed) fail(`Invalid UTC ${field}`);
  return parsed;
}
export function parseManualProfile(value: unknown): ManualSessionProfile {
  const v = sessionObject(value, ['profile_id', 'project_id', 'target_id', 'label', 'map', 'max_duration_ms']);
  return { profile_id: slug(v.profile_id, 'profile_id'),
    project_id: parseUuid(v.project_id, 'project_id'), target_id: slug(v.target_id, 'target_id'),
    label: text(v.label, 'label', 120), map: text(v.map, 'map', 64, /^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/u),
    max_duration_ms: sessionInteger(v.max_duration_ms, 'max_duration_ms', 1_000, L.durationMs) };
}
export function parseCreateManualSession(value: unknown): CreateManualSessionInput {
  const v = sessionObject(value, ['request_id', 'profile_id', 'expected_version']);
  return { request_id: parseUuid(v.request_id, 'request_id'),
    profile_id: slug(v.profile_id, 'profile_id'), expected_version: sessionInteger(v.expected_version, 'expected_version') };
}
export function parseStopManualSession(value: unknown): StopManualSessionInput {
  const v = sessionObject(value, ['request_id', 'expected_version']);
  return { request_id: parseUuid(v.request_id, 'request_id'), expected_version: sessionInteger(v.expected_version, 'expected_version') };
}
export function parseManualClaim(value: unknown): ManualSessionClaim {
  const v = sessionObject(value, ['job_id', 'attempt', 'fencing_token', 'session_id', 'instance_id']);
  return { job_id: parseUuid(v.job_id, 'job_id'), attempt: sessionInteger(v.attempt, 'attempt', 1, 1),
    fencing_token: text(v.fencing_token, 'fencing_token', 128, /^[A-Za-z0-9_.-]+$/u),
    session_id: parseUuid(v.session_id, 'session_id'), instance_id: parseUuid(v.instance_id, 'instance_id') };
}
export function parseManualIdentity(value: unknown): ManualSessionContainerIdentity | null {
  if (value === null) return null;
  const v = sessionObject(value, ['profile_id', 'target_id', 'claim', 'container_id', 'launch_digest']);
  return { profile_id: slug(v.profile_id, 'profile_id'),
    target_id: slug(v.target_id, 'target_id'), claim: parseManualClaim(v.claim),
    container_id: text(v.container_id, 'container_id', 64, /^[a-f0-9]{64}$/u),
    launch_digest: text(v.launch_digest, 'launch_digest', 64, /^[a-f0-9]{64}$/u) };
}
function observation(value: unknown): ManualSessionObservation {
  const v = sessionObject(value, ['state', 'map', 'server_heartbeat_at', 'ready_files', 'dropped_events']);
  if (typeof v.state !== 'string' || !['starting', 'running', 'unknown', 'conflict'].includes(v.state)) fail('Invalid observation state');
  return { state: v.state as ManualSessionObservation['state'],
    map: v.map === null ? null : text(v.map, 'map', 64, /^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/u),
    server_heartbeat_at: v.server_heartbeat_at === null ? null : sessionUtc(v.server_heartbeat_at, 'server_heartbeat_at'),
    ready_files: sessionInteger(v.ready_files, 'ready_files', 0, L.readyFiles),
    dropped_events: sessionInteger(v.dropped_events, 'dropped_events', 0) };
}
export function parseManualReport(value: unknown): ManualSessionReportInput {
  const v = sessionObject(value, ['claim', 'expected_version', 'request_id', 'identity', 'observation']);
  return { claim: parseManualClaim(v.claim), expected_version: sessionInteger(v.expected_version, 'expected_version'),
    request_id: parseUuid(v.request_id, 'request_id'), identity: parseManualIdentity(v.identity), observation: observation(v.observation) };
}
export function parseManualStopped(value: unknown): ManualSessionStoppedInput {
  const v = sessionObject(value, ['claim', 'expected_version', 'request_id', 'attestation']);
  const a = sessionObject(v.attestation, ['state', 'identity', 'checked_at', 'resource_clear', 'retired']);
  if (typeof a.state !== 'string' || !['stopped', 'absent'].includes(a.state) || a.resource_clear !== true || typeof a.retired !== 'boolean') fail('Explicit bounded resource-clear attestation required');
  return { claim: parseManualClaim(v.claim), expected_version: sessionInteger(v.expected_version, 'expected_version'),
    request_id: parseUuid(v.request_id, 'request_id'), attestation: {
      state: a.state as 'stopped' | 'absent', identity: parseManualIdentity(a.identity),
      checked_at: sessionUtc(a.checked_at, 'checked_at'), resource_clear: true, retired: a.retired as boolean } };
}
export function parseManualAuthorize(value: unknown): ManualSessionAuthorizeInput {
  const v = sessionObject(value, ['profile_id', 'target_id', 'claim', 'action', 'phase', 'identity']);
  if (typeof v.action !== 'string' || !['inspect', 'reconcile', 'start', 'stop'].includes(v.action) ||
    typeof v.phase !== 'string' || !['admission', 'create', 'start', 'stop', 'retire'].includes(v.phase)) fail('Invalid driver authorization');
  return { profile_id: slug(v.profile_id, 'profile_id'), target_id: slug(v.target_id, 'target_id'),
    claim: parseManualClaim(v.claim), action: v.action as ManualSessionAuthorizeInput['action'],
    phase: v.phase as ManualSessionAuthorizeInput['phase'], identity: parseManualIdentity(v.identity) };
}
export function parseManualIngest(value: unknown): ManualSessionIngestInput {
  const v = sessionObject(value, ['claim', 'batch_base64']);
  return { claim: parseManualClaim(v.claim), batch_base64: text(v.batch_base64, 'batch_base64', 4 * Math.ceil(L.batchBytes / 3), /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u) };
}
