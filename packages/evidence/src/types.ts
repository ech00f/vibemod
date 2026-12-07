import type { BridgeContext, BridgeEvent, EvidenceAttribution, EvidenceNamespace } from '@vibemod/contracts';
export type {
  BridgeSource, BridgeKind, Json, BridgeContext, EvidenceNamespace, EvidenceAttribution,
  BridgeActor, BridgeEvent, StoredEvent,
} from '@vibemod/contracts';

export const BRIDGE_LIMITS = Object.freeze({
  batchBytes: 65_536,
  eventsPerBatch: 16,
  jsonDepth: 10,
  objectKeys: 32,
  queryLimit: 500,
  spoolFiles: 32,
  spoolBytes: 2_097_152,
  spoolEntries: 128,
});

export const DROP_REASONS = [
  'event_rate', 'queue_full', 'spool_full', 'serialization', 'write_failed',
  'unauthorized', 'client_rate', 'net_size', 'net_schema', 'stale_session',
  'missing_hello', 'client_sequence',
] as const;
export type DropReason = typeof DROP_REASONS[number];
export type DropCounters = Partial<Record<DropReason, number>>;
export interface TrustedContext extends EvidenceNamespace, EvidenceAttribution {
  /** Explicit aliases/expected addon declarations, supplied by control, never by a batch. */
  expectedBridgeContext?: BridgeContext;
}
export interface BridgeBatch {
  schema_version: 1;
  bridge_session: string;
  delivery: 'best_effort';
  batch_seq: number;
  dropped: DropCounters;
  events: BridgeEvent[];
}
export interface ValidatedBatch {
  batch: BridgeBatch;
  canonicalBody: string;
  bodySha256: string;
  byteLength: number;
}
export type EvidenceIssue =
  | { kind: 'unverified_context'; eventId: string; field: keyof BridgeContext; declared: string }
  | { kind: 'missing_actor'; eventId: string }
  | { kind: 'event_sequence_gap_observed' | 'batch_sequence_gap_observed'; from: number; to: number }
  | { kind: 'out_of_order_batch'; previousHigh: number; incoming: number }
  | { kind: 'drop_counter_regression'; reason: DropReason; previous: number; incoming: number };
export interface IngestReceipt {
  receiptId: number;
  namespace: EvidenceNamespace;
  attribution: EvidenceAttribution;
  bridgeSession: string;
  batchSeq: number;
  bodySha256: string;
  acceptedAt: number;
  eventCount: number;
  insertedEvents: number;
  duplicateEvents: number;
  delivery: 'best_effort';
  completeness: 'not_asserted';
  reportedDrops: DropCounters;
  /** Maxima of cumulative snapshots, never a sum. Not a total loss estimate. */
  maxReportedDrops: DropCounters;
  /** Historical observations at ingestion; late batches can fill previously seen gaps. */
  issues: EvidenceIssue[];
}
export interface IngestResult {
  status: 'accepted' | 'duplicate';
  receipt: IngestReceipt;
}
export interface EvidenceQuery {
  projectId: string;
  targetId?: string;
  instanceId?: string;
  taskId?: string | null;
  runId?: string | null;
  sourceSnapshotId?: string | null;
  bridgeSession?: string;
  /** Durable insertion cursor; timestamps and bridge sequences do not order different clocks. */
  afterId?: number;
  limit?: number;
}
export type EvidenceErrorCode = 'size' | 'json' | 'schema' | 'context' | 'conflict'
  | 'transaction' | 'database_version' | 'configuration';
export class EvidenceError extends Error {
  constructor(readonly code: EvidenceErrorCode, message: string) {
    super(message);
    this.name = 'EvidenceError';
  }
}
