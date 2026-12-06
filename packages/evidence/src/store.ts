import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import {
  BRIDGE_LIMITS, DROP_REASONS, EvidenceError,
  type BridgeEvent, type DropCounters, type EvidenceNamespace, type EvidenceQuery,
  type IngestReceipt, type IngestResult, type StoredEvent, type TrustedContext,
} from './types.js';
import { canonicalJson, contextIssues, provenance, token, validateBridgeBatch, validateTrustedContext } from './validation.js';

const schema = `
CREATE TABLE IF NOT EXISTS vibemod_evidence_meta (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1), schema_version INTEGER NOT NULL
);
INSERT OR IGNORE INTO vibemod_evidence_meta VALUES (1, 1);
CREATE TABLE IF NOT EXISTS vibemod_evidence_batches (
  receipt_id INTEGER PRIMARY KEY, project_id TEXT NOT NULL, target_id TEXT NOT NULL,
  instance_id TEXT NOT NULL, bridge_session TEXT NOT NULL, batch_seq INTEGER NOT NULL,
  task_id TEXT, run_id TEXT, source_snapshot_id TEXT, attribution_json TEXT NOT NULL,
  canonical_body TEXT NOT NULL, receipt_json TEXT NOT NULL,
  UNIQUE (project_id, target_id, instance_id, bridge_session, batch_seq)
);
CREATE TABLE IF NOT EXISTS vibemod_evidence_events (
  record_id INTEGER PRIMARY KEY, receipt_id INTEGER NOT NULL,
  project_id TEXT NOT NULL, target_id TEXT NOT NULL, instance_id TEXT NOT NULL,
  bridge_session TEXT NOT NULL, event_id TEXT NOT NULL, seq INTEGER NOT NULL,
  task_id TEXT, run_id TEXT, source_snapshot_id TEXT, attribution_json TEXT NOT NULL,
  accepted_at INTEGER NOT NULL, canonical_body TEXT NOT NULL,
  UNIQUE (project_id, target_id, instance_id, bridge_session, event_id)
);
CREATE TABLE IF NOT EXISTS vibemod_evidence_streams (
  project_id TEXT NOT NULL, target_id TEXT NOT NULL, instance_id TEXT NOT NULL,
  bridge_session TEXT NOT NULL, high_seq INTEGER NOT NULL,
  high_batch_seq INTEGER NOT NULL, max_drops_json TEXT NOT NULL,
  PRIMARY KEY (project_id, target_id, instance_id, bridge_session)
);
CREATE INDEX IF NOT EXISTS vibemod_evidence_batches_query
  ON vibemod_evidence_batches (project_id, target_id, task_id, receipt_id);
CREATE INDEX IF NOT EXISTS vibemod_evidence_events_query
  ON vibemod_evidence_events (project_id, target_id, task_id, record_id);
`;
const namespaceWhere = 'project_id = ? AND target_id = ? AND instance_id = ?';
function namespaceValues(context: EvidenceNamespace): string[] {
  return [context.projectId, context.targetId, context.instanceId];
}
function namespace(context: EvidenceNamespace): EvidenceNamespace {
  return { projectId: context.projectId, targetId: context.targetId, instanceId: context.instanceId };
}
function attribution(context: TrustedContext): IngestReceipt['attribution'] {
  return { ...(context.taskId !== undefined ? { taskId: context.taskId } : {}),
    ...(context.runId !== undefined ? { runId: context.runId } : {}),
    ...(context.sourceSnapshotId !== undefined ? { sourceSnapshotId: context.sourceSnapshotId } : {}) };
}
function ownedTransaction<T>(db: DatabaseSync, work: () => T): T {
  if (db.isTransaction) throw new EvidenceError('transaction', 'Evidence requires an idle externally owned connection');
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}
function queryFilter(query: EvidenceQuery, idColumn: string): { sql: string; params: SQLInputValue[] } {
  if (query === null || typeof query !== 'object') throw new EvidenceError('schema', 'Query must be an object');
  const allowed = ['projectId', 'targetId', 'instanceId', 'taskId', 'runId', 'sourceSnapshotId', 'bridgeSession', 'afterId', 'limit'];
  if (Object.keys(query).some(key => !allowed.includes(key))) throw new EvidenceError('schema', 'Unknown query field');
  token(query.projectId, 128, 'projectId');
  const clauses = ['project_id = ?'];
  const params: SQLInputValue[] = [query.projectId];
  for (const [field, column] of [
    ['targetId', 'target_id'], ['instanceId', 'instance_id'], ['taskId', 'task_id'],
    ['runId', 'run_id'], ['sourceSnapshotId', 'source_snapshot_id'], ['bridgeSession', 'bridge_session'],
  ] as const) {
    const value = query[field];
    if (value === undefined) continue;
    if (value === null && ['taskId', 'runId', 'sourceSnapshotId'].includes(field)) clauses.push(`${column} IS NULL`);
    else { token(value, field === 'bridgeSession' ? 96 : 128, field); clauses.push(`${column} = ?`); params.push(value); }
  }
  const after = query.afterId === undefined ? 0 : query.afterId;
  const limit = query.limit === undefined ? 100 : query.limit;
  if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > BRIDGE_LIMITS.queryLimit) {
    throw new EvidenceError('size', 'Invalid query cursor or limit');
  }
  clauses.push(`${idColumn} > ?`);
  params.push(after, limit);
  return { sql: `WHERE ${clauses.join(' AND ')} ORDER BY ${idColumn} ASC LIMIT ?`, params };
}

export interface EvidenceStore {
  /** Validate all bytes, context and limits before BEGIN; commit before returning a receipt. */
  ingest(input: Uint8Array, context: TrustedContext): IngestResult;
  getReceipt(context: EvidenceNamespace, receiptId: number): IngestReceipt | undefined;
  queryReceipts(query: EvidenceQuery): IngestReceipt[];
  queryEvents(query: EvidenceQuery): StoredEvent[];
}

/** Control owns the connection, serialization, journaling policy, backups and close lifecycle. */
export function createEvidenceStore(db: DatabaseSync, options: { now?: () => number } = {}): EvidenceStore {
  ownedTransaction(db, () => {
    db.exec(schema);
    const version = db.prepare('SELECT schema_version FROM vibemod_evidence_meta WHERE singleton = 1').get();
    if (version?.schema_version !== 1) throw new EvidenceError('database_version', 'Unsupported evidence schema version');
  });
  const now = options.now ?? Date.now;
  return {
    ingest(input, suppliedContext) {
      const validated = validateBridgeBatch(input);
      const context = validateTrustedContext(suppliedContext);
      const issues = contextIssues(validated.batch, context);
      const acceptedAt = now();
      if (!Number.isSafeInteger(acceptedAt) || acceptedAt < 0) throw new EvidenceError('configuration', 'Invalid worker timestamp');
      const batch = validated.batch;
      const attr = attribution(context);
      const attrJson = canonicalJson(attr);
      const ns = namespaceValues(context);
      return ownedTransaction(db, () => {
        const old = db.prepare(`SELECT canonical_body, attribution_json, receipt_json FROM vibemod_evidence_batches
          WHERE ${namespaceWhere} AND bridge_session = ? AND batch_seq = ?`).get(...ns, batch.bridge_session, batch.batch_seq);
        if (old) {
          if (old.canonical_body !== validated.canonicalBody || old.attribution_json !== attrJson) {
            throw new EvidenceError('conflict', 'Conflicting batch identity or trusted attribution');
          }
          return { status: 'duplicate', receipt: JSON.parse(old.receipt_json as string) as IngestReceipt };
        }
        const stream = db.prepare(`SELECT high_seq, high_batch_seq, max_drops_json FROM vibemod_evidence_streams
          WHERE ${namespaceWhere} AND bridge_session = ?`).get(...ns, batch.bridge_session);
        let highSeq = Number(stream?.high_seq ?? 0);
        const highBatch = Number(stream?.high_batch_seq ?? 0);
        const maxDrops: DropCounters = stream ? JSON.parse(stream.max_drops_json as string) as DropCounters : {};
        if (batch.batch_seq > highBatch + 1) issues.push({ kind: 'batch_sequence_gap_observed', from: highBatch + 1, to: batch.batch_seq - 1 });
        if (batch.batch_seq < highBatch) issues.push({ kind: 'out_of_order_batch', previousHigh: highBatch, incoming: batch.batch_seq });
        for (const reason of DROP_REASONS) {
          const previous = maxDrops[reason] ?? 0;
          const incoming = batch.dropped[reason] ?? 0;
          if (batch.batch_seq > highBatch && incoming < previous) issues.push({ kind: 'drop_counter_regression', reason, previous, incoming });
          if (previous > 0 || batch.dropped[reason] !== undefined) maxDrops[reason] = Math.max(previous, incoming);
        }
        const inserted = db.prepare(`INSERT INTO vibemod_evidence_batches
          (project_id, target_id, instance_id, bridge_session, batch_seq, task_id, run_id,
           source_snapshot_id, attribution_json, canonical_body, receipt_json)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')`).run(...ns, batch.bridge_session,
          batch.batch_seq, context.taskId ?? null, context.runId ?? null, context.sourceSnapshotId ?? null,
          attrJson, validated.canonicalBody);
        const receiptId = Number(inserted.lastInsertRowid);
        let insertedEvents = 0;
        let duplicateEvents = 0;
        for (const event of batch.events) {
          const body = canonicalJson(event);
          const existing = db.prepare(`SELECT canonical_body, attribution_json FROM vibemod_evidence_events
            WHERE ${namespaceWhere} AND bridge_session = ? AND event_id = ?`).get(...ns, batch.bridge_session, event.id);
          if (existing) {
            if (existing.canonical_body !== body || existing.attribution_json !== attrJson) {
              throw new EvidenceError('conflict', 'Conflicting event identity or trusted attribution');
            }
            duplicateEvents++;
            continue;
          }
          if (event.seq > highSeq + 1) issues.push({ kind: 'event_sequence_gap_observed', from: highSeq + 1, to: event.seq - 1 });
          highSeq = Math.max(highSeq, event.seq);
          db.prepare(`INSERT INTO vibemod_evidence_events
            (receipt_id, project_id, target_id, instance_id, bridge_session, event_id, seq,
             task_id, run_id, source_snapshot_id, attribution_json, accepted_at, canonical_body)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(receiptId, ...ns,
            batch.bridge_session, event.id, event.seq, context.taskId ?? null, context.runId ?? null,
            context.sourceSnapshotId ?? null, attrJson, acceptedAt, body);
          insertedEvents++;
        }
        const receipt: IngestReceipt = { receiptId, namespace: namespace(context), attribution: attr,
          bridgeSession: batch.bridge_session, batchSeq: batch.batch_seq, bodySha256: validated.bodySha256,
          acceptedAt, eventCount: batch.events.length, insertedEvents, duplicateEvents,
          delivery: 'best_effort', completeness: 'not_asserted', reportedDrops: batch.dropped,
          maxReportedDrops: maxDrops, issues };
        db.prepare('UPDATE vibemod_evidence_batches SET receipt_json = ? WHERE receipt_id = ?').run(canonicalJson(receipt), receiptId);
        db.prepare(`INSERT INTO vibemod_evidence_streams
          (project_id, target_id, instance_id, bridge_session, high_seq, high_batch_seq, max_drops_json)
          VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (project_id, target_id, instance_id, bridge_session)
          DO UPDATE SET high_seq = excluded.high_seq, high_batch_seq = excluded.high_batch_seq,
            max_drops_json = excluded.max_drops_json`).run(...ns, batch.bridge_session,
          highSeq, Math.max(highBatch, batch.batch_seq), canonicalJson(maxDrops));
        return { status: 'accepted', receipt };
      });
    },
    getReceipt(context, receiptId) {
      validateTrustedContext(context);
      if (!Number.isSafeInteger(receiptId) || receiptId < 1) throw new EvidenceError('schema', 'Invalid receipt id');
      const row = db.prepare(`SELECT receipt_json FROM vibemod_evidence_batches WHERE ${namespaceWhere} AND receipt_id = ?`)
        .get(...namespaceValues(context), receiptId);
      return row ? JSON.parse(row.receipt_json as string) as IngestReceipt : undefined;
    },
    queryReceipts(query) {
      const filter = queryFilter(query, 'receipt_id');
      return db.prepare(`SELECT receipt_json FROM vibemod_evidence_batches ${filter.sql}`).all(...filter.params)
        .map(row => JSON.parse(row.receipt_json as string) as IngestReceipt);
    },
    queryEvents(query) {
      const filter = queryFilter(query, 'record_id');
      return db.prepare(`SELECT * FROM vibemod_evidence_events ${filter.sql}`).all(...filter.params).map(row => {
        const event = JSON.parse(row.canonical_body as string) as BridgeEvent;
        return { recordId: Number(row.record_id), receiptId: Number(row.receipt_id),
          namespace: { projectId: row.project_id as string, targetId: row.target_id as string, instanceId: row.instance_id as string },
          attribution: JSON.parse(row.attribution_json as string) as IngestReceipt['attribution'],
          acceptedAt: Number(row.accepted_at), provenance: provenance(event), event };
      });
    },
  };
}
