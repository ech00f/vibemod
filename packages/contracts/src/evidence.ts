export type BridgeSource = 'server.bridge' | 'server.OnLuaError'
  | 'server.OnClientLuaError' | 'client_reported.net';
export type BridgeKind = 'revision' | 'heartbeat' | 'marker_intent' | 'client_request'
  | 'lua_error' | 'hello';
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Addon declarations remain observations; these strings are not product identities. */
export interface BridgeContext {
  project_id?: string;
  target_id?: string;
  task_id?: string;
  run_id?: string;
  instance_generation?: string;
  source_revision?: string;
}
export interface EvidenceNamespace {
  projectId: string;
  targetId: string;
  instanceId: string;
}
export interface EvidenceAttribution {
  taskId?: string;
  runId?: string;
  sourceSnapshotId?: string;
}
export interface BridgeActor {
  steam_id64: string;
  user_id: number;
}
export interface BridgeEvent extends BridgeContext {
  schema_version: 1;
  id: string;
  bridge_session: string;
  seq: number;
  source: BridgeSource;
  realm: 'server' | 'client';
  kind: BridgeKind;
  observed_at: number;
  received_at: number;
  bridge_revision: string;
  actor?: BridgeActor;
  payload: { [key: string]: Json };
}
export interface StoredEvent {
  /** Durable insertion cursor; timestamps and bridge sequences do not order different clocks. */
  recordId: number;
  receiptId: number;
  namespace: EvidenceNamespace;
  attribution: EvidenceAttribution;
  /** Control acceptance time in Unix milliseconds, separate from raw bridge timestamps. */
  acceptedAt: number;
  provenance: 'server_observation' | 'server_forwarded_client_error' | 'client_reported';
  event: BridgeEvent;
}
