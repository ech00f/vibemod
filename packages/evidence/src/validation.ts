import { createHash } from 'node:crypto';
import {
  BRIDGE_LIMITS, DROP_REASONS, EvidenceError,
  type BridgeBatch, type BridgeContext, type BridgeEvent, type DropCounters,
  type EvidenceIssue, type Json, type TrustedContext, type ValidatedBatch,
} from './types.js';

type ObjectValue = Record<string, unknown>;
const contextKeys = ['project_id', 'target_id', 'task_id', 'run_id',
  'instance_generation', 'source_revision'] as const;
const eventKeys = ['schema_version', 'id', 'bridge_session', 'seq', 'source', 'realm',
  'kind', 'observed_at', 'received_at', 'bridge_revision', 'actor', 'payload', ...contextKeys];
const netKeys = ['version', 'session', 'client_instance', 'seq', 'kind', 'revision',
  'observed_at', 'dropped', 'operation_id'];

function requireValue(condition: unknown, message: string): asserts condition {
  if (!condition) throw new EvidenceError('schema', message);
}
function object(value: unknown, keys: readonly string[], label: string): ObjectValue {
  requireValue(value !== null && typeof value === 'object' && !Array.isArray(value), `${label}: expected object`);
  const result = value as ObjectValue;
  requireValue(Object.keys(result).every(key => keys.includes(key)), `${label}: unknown field`);
  return result;
}
function text(value: unknown, max: number, label: string): asserts value is string {
  requireValue(typeof value === 'string' && Buffer.byteLength(value, 'utf8') <= max, `${label}: invalid text`);
}
export function token(value: unknown, max: number, label: string): asserts value is string {
  requireValue(typeof value === 'string' && value.length > 0 && value.length <= max
    && /^[A-Za-z0-9_.-]+$/.test(value), `${label}: invalid token`);
}
function integer(value: unknown, min: number, max: number, label: string): asserts value is number {
  requireValue(typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max,
    `${label}: invalid integer`);
}
function optionalText(value: unknown, max: number, label: string): void {
  if (value !== undefined) text(value, max, label);
}
function optionalToken(value: unknown, max: number, label: string): void {
  if (value !== undefined) token(value, max, label);
}
function collection(value: unknown, label: string): unknown[] {
  if (Array.isArray(value)) return value;
  const empty = object(value, [], label);
  requireValue(Object.keys(empty).length === 0, `${label}: expected empty collection`);
  return [];
}
function drops(value: unknown, label: string): DropCounters {
  if (Array.isArray(value)) {
    requireValue(value.length === 0, `${label}: only empty arrays are allowed`);
    return {};
  }
  const result = object(value, DROP_REASONS, label);
  for (const [key, count] of Object.entries(result)) integer(count, 0, Number.MAX_SAFE_INTEGER, `${label}.${key}`);
  return result as DropCounters;
}

/** Bound nesting and reject ambiguous duplicate keys before JSON.parse allocates the tree. */
function checkJsonStructure(raw: string): void {
  const stack: Array<Set<string> | null> = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"') {
      const start = i++;
      for (; i < raw.length; i++) {
        if (raw[i] === '\\') i++;
        else if (raw[i] === '"') break;
      }
      let next = i + 1;
      while (next < raw.length && /\s/.test(raw[next]!)) next++;
      const keys = stack.at(-1);
      if (raw[next] === ':' && keys) {
        const key: unknown = JSON.parse(raw.slice(start, i + 1));
        if (typeof key !== 'string' || keys.has(key)) throw new EvidenceError('json', 'Duplicate object key');
        keys.add(key);
        if (keys.size > BRIDGE_LIMITS.objectKeys) throw new EvidenceError('size', 'Too many object keys');
      }
    } else if (ch === '{' || ch === '[') {
      stack.push(ch === '{' ? new Set() : null);
      if (stack.length > BRIDGE_LIMITS.jsonDepth) throw new EvidenceError('size', 'JSON nesting limit exceeded');
    } else if (ch === '}' || ch === ']') stack.pop();
  }
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const values = value as ObjectValue;
  return `{${Object.keys(values).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(values[key])}`).join(',')}}`;
}

function validateActor(value: unknown): void {
  const actor = object(value, ['steam_id64', 'user_id'], 'actor');
  requireValue(typeof actor.steam_id64 === 'string' && /^[0-9]{1,20}$/.test(actor.steam_id64), 'actor: invalid steam_id64');
  integer(actor.user_id, 0, 2_147_483_647, 'actor.user_id');
}
function validateErrorPayload(payload: ObjectValue, source: string): void {
  const error = object(payload, ['message', 'stack', 'stack_empty', 'stack_truncated',
    'message_truncated', 'addon', 'addon_id', 'reported_realm'], 'error payload');
  optionalText(error.message, 2048, 'message');
  optionalText(error.addon, 128, 'addon');
  optionalText(error.addon_id, 32, 'addon_id');
  optionalText(error.reported_realm, 16, 'reported_realm');
  const frames = collection(error.stack, 'stack');
  requireValue(frames.length <= 8, 'stack: too many frames');
  error.stack = frames.map(item => {
    if (Array.isArray(item)) requireValue(item.length === 0, 'stack frame: only empty arrays are allowed');
    const frame = object(Array.isArray(item) ? {} : item, ['file', 'line', 'function'], 'stack frame');
    optionalText(frame.file, 256, 'frame.file');
    optionalText(frame.function, 128, 'frame.function');
    if (frame.line !== undefined) requireValue(typeof frame.line === 'number' && Number.isFinite(frame.line), 'frame.line: invalid number');
    return frame;
  });
  requireValue(typeof error.stack_empty === 'boolean' && error.stack_empty === (frames.length === 0), 'stack_empty: inconsistent');
  requireValue(typeof error.stack_truncated === 'boolean' && typeof error.message_truncated === 'boolean', 'error: invalid truncation flags');
  if (source === 'server.OnClientLuaError') {
    requireValue(error.addon_id === undefined, 'forwarded error: addon_id not emitted');
    requireValue(error.reported_realm === 'client', 'forwarded error: inconsistent realm');
  }
}
function validatePayload(event: ObjectValue): void {
  requireValue(event.payload !== null && typeof event.payload === 'object' && !Array.isArray(event.payload), 'payload: expected object');
  const payload = event.payload as ObjectValue;
  if (event.source === 'client_reported.net') {
    const net = object(payload, netKeys, 'client payload');
    requireValue(net.version === 1 && net.session === event.bridge_session && net.kind === event.kind, 'client payload: inconsistent version/session/kind');
    token(net.client_instance, 96, 'client_instance');
    token(net.revision, 128, 'client revision');
    integer(net.seq, 1, 2_147_483_647, 'client seq');
    integer(net.observed_at, 0, 4_102_444_800, 'client observed_at');
    integer(net.dropped, 0, 2_147_483_647, 'client dropped');
    optionalToken(net.operation_id, 96, 'operation_id');
    requireValue(net.kind !== 'marker_intent' || net.operation_id !== undefined, 'client marker: missing operation_id');
    requireValue(Buffer.byteLength(canonicalJson(net)) <= 2048, 'client payload: too large');
  } else if (event.source === 'server.OnLuaError' || event.source === 'server.OnClientLuaError') {
    validateErrorPayload(payload, event.source);
  } else if (event.kind === 'revision') {
    object(payload, ['revision'], 'revision payload');
    requireValue(payload.revision === event.bridge_revision, 'revision payload: inconsistent bridge revision');
  } else if (event.kind === 'heartbeat') {
    object(payload, ['revision', 'map', 'dropped'], 'heartbeat payload');
    requireValue(payload.revision === event.bridge_revision, 'heartbeat: inconsistent bridge revision');
    text(payload.map, BRIDGE_LIMITS.batchBytes, 'map');
    payload.dropped = drops(payload.dropped, 'heartbeat dropped');
  } else if (event.kind === 'marker_intent') {
    object(payload, ['marker'], 'marker payload');
    requireValue(payload.marker === 'VIBEMOD_DEV_SERVER_MARKER', 'marker payload: unknown marker');
  } else if (event.kind === 'client_request') {
    object(payload, ['op', 'operation_id'], 'request payload');
    token(payload.operation_id, 96, 'operation_id');
    requireValue(payload.op === 'heartbeat' || payload.op === 'test_error', 'request: unknown op');
  }
}
function validateEvent(value: unknown, session: string): BridgeEvent {
  const event = object(value, eventKeys, 'event');
  requireValue(event.schema_version === 1 && event.bridge_session === session, 'event: invalid version/session');
  integer(event.seq, 1, Number.MAX_SAFE_INTEGER, 'seq');
  requireValue(event.id === `${session}:${event.seq}`, 'event: id must equal session:seq');
  integer(event.observed_at, 0, Number.MAX_SAFE_INTEGER, 'observed_at');
  integer(event.received_at, 0, Number.MAX_SAFE_INTEGER, 'received_at');
  token(event.bridge_revision, 128, 'bridge_revision');
  for (const key of contextKeys) optionalToken(event[key], 128, key);
  requireValue(typeof event.kind === 'string', 'event.kind: expected string');
  const source = event.source;
  if (source === 'server.bridge') {
    requireValue(event.realm === 'server' && ['revision', 'heartbeat', 'marker_intent', 'client_request'].includes(event.kind), 'server.bridge: invalid realm/kind');
    requireValue(event.kind === 'client_request' ? event.actor !== undefined : event.actor === undefined, 'server.bridge: inconsistent actor');
  } else if (source === 'server.OnLuaError') {
    requireValue(event.realm === 'server' && event.kind === 'lua_error' && event.actor === undefined, 'OnLuaError: invalid realm/kind/actor');
  } else if (source === 'server.OnClientLuaError') {
    requireValue(event.realm === 'client' && event.kind === 'lua_error', 'OnClientLuaError: invalid realm/kind');
  } else if (source === 'client_reported.net') {
    requireValue(event.realm === 'client' && ['hello', 'heartbeat', 'marker_intent'].includes(event.kind) && event.actor !== undefined, 'client_reported.net: invalid realm/kind/actor');
  } else throw new EvidenceError('schema', 'Unknown source');
  if (event.actor !== undefined) validateActor(event.actor);
  validatePayload(event);
  return event as unknown as BridgeEvent;
}

export function validateBridgeBatch(input: Uint8Array): ValidatedBatch {
  if (!(input instanceof Uint8Array)) throw new EvidenceError('schema', 'Input must be UTF-8 bytes');
  if (input.byteLength === 0 || input.byteLength > BRIDGE_LIMITS.batchBytes) throw new EvidenceError('size', 'Batch byte limit exceeded');
  let parsed: unknown;
  try {
    const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(input);
    checkJsonStructure(raw);
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    if (error instanceof EvidenceError) throw error;
    throw new EvidenceError('json', 'Invalid UTF-8 or JSON');
  }
  const batch = object(parsed, ['schema_version', 'bridge_session', 'delivery', 'batch_seq', 'dropped', 'events'], 'batch');
  requireValue(batch.schema_version === 1 && batch.delivery === 'best_effort', 'batch: unsupported version/delivery');
  token(batch.bridge_session, 96, 'bridge_session');
  integer(batch.batch_seq, 1, Number.MAX_SAFE_INTEGER, 'batch_seq');
  batch.dropped = drops(batch.dropped, 'dropped');
  requireValue(Array.isArray(batch.events) && batch.events.length >= 1 && batch.events.length <= BRIDGE_LIMITS.eventsPerBatch, 'batch: invalid event count');
  let previous = 0;
  batch.events = batch.events.map(value => {
    const event = validateEvent(value, batch.bridge_session as string);
    requireValue(event.seq > previous, 'batch: event sequences must strictly increase');
    previous = event.seq;
    return event;
  });
  const canonicalBody = canonicalJson(batch);
  return { batch: batch as unknown as BridgeBatch, canonicalBody,
    bodySha256: createHash('sha256').update(canonicalBody).digest('hex'), byteLength: input.byteLength };
}

export function validateTrustedContext(value: TrustedContext): TrustedContext {
  try {
    const ctx = object(value, ['projectId', 'targetId', 'instanceId', 'taskId', 'runId',
      'sourceSnapshotId', 'expectedBridgeContext'], 'trusted context');
    for (const key of ['projectId', 'targetId', 'instanceId']) token(ctx[key], 128, key);
    for (const key of ['taskId', 'runId', 'sourceSnapshotId']) optionalToken(ctx[key], 128, key);
    if (ctx.expectedBridgeContext !== undefined) {
      const expected = object(ctx.expectedBridgeContext, contextKeys, 'expected context');
      for (const key of contextKeys) optionalToken(expected[key], 128, key);
    }
    return JSON.parse(JSON.stringify(ctx)) as TrustedContext;
  } catch (error) {
    throw new EvidenceError('context', error instanceof Error ? error.message : 'Invalid trusted context');
  }
}
export function contextIssues(batch: BridgeBatch, context: TrustedContext): EvidenceIssue[] {
  const expected: BridgeContext = { project_id: context.projectId, target_id: context.targetId,
    instance_generation: context.instanceId, ...context.expectedBridgeContext };
  if (context.taskId !== undefined && expected.task_id === undefined) expected.task_id = context.taskId;
  if (context.runId !== undefined && expected.run_id === undefined) expected.run_id = context.runId;
  const issues: EvidenceIssue[] = [];
  for (const event of batch.events) {
    for (const key of contextKeys) {
      const declared = event[key];
      if (declared === undefined) continue;
      if (expected[key] !== undefined && declared !== expected[key]) throw new EvidenceError('context', `Declared ${key} mismatches trusted expectation`);
      if (expected[key] === undefined) issues.push({ kind: 'unverified_context', eventId: event.id, field: key, declared });
    }
    if (event.source === 'server.OnClientLuaError' && event.actor === undefined) issues.push({ kind: 'missing_actor', eventId: event.id });
  }
  return issues;
}

export function provenance(event: BridgeEvent): 'server_observation' | 'server_forwarded_client_error' | 'client_reported' {
  return event.source === 'client_reported.net' ? 'client_reported'
    : event.source === 'server.OnClientLuaError' ? 'server_forwarded_client_error' : 'server_observation';
}
