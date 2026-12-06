import { EvidenceError, type BridgeBatch, type BridgeEvent, type TrustedContext } from '../src/index.js';

export const context: TrustedContext = {
  projectId: 'project-a', targetId: 'target-a', instanceId: 'instance-a',
  taskId: 'task-a', runId: 'run-a', sourceSnapshotId: 'snapshot-a',
};
export function event(seq = 1, patch: Partial<BridgeEvent> = {}): BridgeEvent {
  return {
    schema_version: 1, id: `1796590000-12345-1:${seq}`, bridge_session: '1796590000-12345-1',
    seq, source: 'server.bridge', realm: 'server', kind: 'revision',
    observed_at: 1_796_590_000, received_at: 1_796_590_000, bridge_revision: 'bridge-smoke-v1',
    payload: { revision: 'bridge-smoke-v1' }, ...patch,
  };
}
export function batch(events = [event()], patch: Partial<BridgeBatch> = {}): BridgeBatch {
  return { schema_version: 1, bridge_session: '1796590000-12345-1', delivery: 'best_effort',
    batch_seq: 1, dropped: {}, events, ...patch };
}
export function bytes(value: unknown): Buffer { return Buffer.from(JSON.stringify(value)); }
export function code(expected: string): (error: unknown) => boolean {
  return error => error instanceof EvidenceError && error.code === expected;
}
export const actor = { steam_id64: '76561198000000001', user_id: 1 };
export function errorEvent(seq = 1, patch: Partial<BridgeEvent> = {}): BridgeEvent {
  return event(seq, { source: 'server.OnLuaError', kind: 'lua_error',
    payload: { message: 'VIBEMOD_DEV_SERVER_MARKER revision=bridge-smoke-v1', stack: [],
      stack_empty: true, stack_truncated: false, message_truncated: false, reported_realm: 'server' }, ...patch });
}
export function clientEvent(seq = 1, patch: Partial<BridgeEvent> = {}): BridgeEvent {
  return event(seq, { source: 'client_reported.net', realm: 'client', kind: 'hello', actor,
    payload: { version: 1, session: '1796590000-12345-1', client_instance: 'client-1', seq,
      kind: 'hello', revision: 'bridge-smoke-v1', observed_at: 1_796_590_000, dropped: 0 }, ...patch });
}
