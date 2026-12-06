import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createEvidenceStore, type TrustedContext } from '../src/index.js';
import { actor, batch, bytes, clientEvent, code, context, errorEvent, event } from './fixtures.js';
import { connect, workspace } from './filesystem.js';

test('caller owns the database and close lifecycle; receipts and events survive reopen', t => {
  const { database } = workspace(t);
  const db = new DatabaseSync(database);
  db.exec('PRAGMA user_version = 71; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; CREATE TABLE control_owned (value TEXT)');
  const store = createEvidenceStore(db, { now: () => 1_796_590_001_000 });
  const accepted = store.ingest(bytes(batch([event(), clientEvent(2), errorEvent(3)])), context);
  assert.equal(accepted.status, 'accepted');
  assert.equal(accepted.receipt.insertedEvents, 3);
  assert.equal(accepted.receipt.completeness, 'not_asserted');
  assert.deepEqual(accepted.receipt.attribution, { taskId: 'task-a', runId: 'run-a', sourceSnapshotId: 'snapshot-a' });
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 71);
  db.prepare('INSERT INTO control_owned VALUES (?)').run('still owned by control');
  db.close();
  const reopened = connect(t, database);
  assert.deepEqual(reopened.store.getReceipt(context, accepted.receipt.receiptId), accepted.receipt);
  const stored = reopened.store.queryEvents({ ...context, limit: 3 });
  assert.deepEqual(stored.map(value => value.provenance), ['server_observation', 'client_reported', 'server_observation']);
  assert.equal(stored[1]?.event.payload.observed_at, 1_796_590_000);
  assert.equal(stored[1]?.acceptedAt, 1_796_590_001_000);
  assert.equal(reopened.db.prepare('SELECT value FROM control_owned').get()?.value, 'still owned by control');
  assert.equal(reopened.db.prepare('PRAGMA user_version').get()?.user_version, 71);
});

test('canonical retries are no-ops across reopen and returned receipts cannot mutate storage', t => {
  const { database } = workspace(t);
  const first = connect(t, database);
  const raw = bytes(batch([errorEvent()]));
  const accepted = first.store.ingest(raw, context);
  first.db.close();
  const { store } = connect(t, database);
  const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
  const reordered = Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(parsed).reverse()), null, 2));
  const duplicate = store.ingest(reordered, context);
  assert.equal(duplicate.status, 'duplicate');
  assert.deepEqual(duplicate.receipt, accepted.receipt);
  duplicate.receipt.issues.push({ kind: 'out_of_order_batch', previousHigh: 100, incoming: 1 });
  assert.deepEqual(store.getReceipt(context, accepted.receipt.receiptId), accepted.receipt);
  assert.equal(store.queryEvents({ projectId: context.projectId }).length, 1);
  assert.equal(store.queryReceipts({ projectId: context.projectId }).length, 1);
});

test('an event repeated in a later batch gets a new batch receipt without a second occurrence', t => {
  const { store } = connect(t, workspace(t).database);
  const original = store.ingest(bytes(batch()), context);
  const again = store.ingest(bytes(batch([event()], { batch_seq: 2 })), context);
  assert.equal(again.status, 'accepted');
  assert.equal(again.receipt.insertedEvents, 0);
  assert.equal(again.receipt.duplicateEvents, 1);
  assert.notEqual(again.receipt.receiptId, original.receipt.receiptId);
  assert.equal(store.queryEvents({ projectId: context.projectId }).length, 1);
});

test('same-batch identity conflict and changed trusted attribution are explicit and leave no writes', t => {
  const { store } = connect(t, workspace(t).database);
  store.ingest(bytes(batch()), context);
  assert.throws(() => store.ingest(bytes(batch([event()], { dropped: { queue_full: 1 } })), context), code('conflict'));
  for (const patch of [{ taskId: 'other' }, { runId: 'other' }, { sourceSnapshotId: 'other' }]) {
    assert.throws(() => store.ingest(bytes(batch()), { ...context, ...patch }), code('conflict'));
    assert.throws(() => store.ingest(bytes(batch([event()], { batch_seq: 2 })), { ...context, ...patch }), code('conflict'));
  }
  assert.equal(store.queryReceipts({ projectId: context.projectId }).length, 1);
});

test('a late event conflict rolls back earlier inserts, receipt, high water and drop counters', t => {
  const { database } = workspace(t);
  const { db, store } = connect(t, database);
  store.ingest(bytes(batch([event(2)])), context);
  const conflicting = event(2, { observed_at: 1_796_590_010 });
  assert.throws(() => store.ingest(bytes(batch([event(), conflicting], {
    batch_seq: 2, dropped: { queue_full: 9 },
  })), context), code('conflict'));
  assert.equal(db.isTransaction, false);
  db.close();
  const reopened = connect(t, database).store;
  assert.deepEqual(reopened.queryEvents({ projectId: context.projectId }).map(value => value.event.seq), [2]);
  assert.equal(reopened.queryReceipts({ projectId: context.projectId }).length, 1);
  const retry = reopened.ingest(bytes(batch([event()], { batch_seq: 2 })), context);
  assert.deepEqual(retry.receipt.maxReportedDrops, {});
  assert.equal(retry.receipt.insertedEvents, 1);
  assert.equal(retry.receipt.issues.some(issue => issue.kind === 'drop_counter_regression'), false);
});

test('identical addon session and event IDs remain isolated by trusted project, target and instance', t => {
  const { store } = connect(t, workspace(t).database);
  const contexts = [context, { ...context, projectId: 'project-b' }, { ...context, targetId: 'target-b' },
    { ...context, instanceId: 'instance-b' }];
  const receipts = contexts.map(value => store.ingest(bytes(batch()), value).receipt);
  assert.equal(new Set(receipts.map(value => value.receiptId)).size, 4);
  for (const [index, value] of contexts.entries()) {
    assert.equal(store.queryEvents({ projectId: value.projectId, targetId: value.targetId, instanceId: value.instanceId }).length, 1);
    assert.deepEqual(store.getReceipt(value, receipts[index]!.receiptId), receipts[index]);
  }
  assert.equal(store.getReceipt({ ...context, projectId: 'project-b' }, receipts[0]!.receiptId), undefined);
  assert.equal(store.queryEvents({ projectId: 'unknown' }).length, 0);
});

test('optional addon declarations cannot replace trusted attribution and mismatches are explicit', t => {
  const { store } = connect(t, workspace(t).database);
  const declared = event(1, { project_id: 'project-a', target_id: 'target-a', instance_generation: 'instance-a',
    task_id: 'task-a', run_id: 'run-a', source_revision: 'source-sha' });
  const accepted = store.ingest(bytes(batch([declared])), context);
  assert.deepEqual(accepted.receipt.issues, [{ kind: 'unverified_context', eventId: declared.id,
    field: 'source_revision', declared: 'source-sha' }]);
  for (const field of ['project_id', 'target_id', 'instance_generation', 'task_id', 'run_id'] as const) {
    assert.throws(() => store.ingest(bytes(batch([event(2, { [field]: 'forged' })], { batch_seq: 2 })), context), code('context'));
  }
  assert.throws(() => store.ingest(bytes(batch([event(2, { source_revision: 'wrong' })], { batch_seq: 2 })), {
    ...context, expectedBridgeContext: { source_revision: 'expected-source' },
  }), code('context'));
  const unbound: TrustedContext = { projectId: 'project-a', targetId: 'target-a', instanceId: 'instance-a' };
  const loose = store.ingest(bytes(batch([event(2, { task_id: 'raw-task', run_id: 'raw-run', source_revision: 'raw-source' })], { batch_seq: 2 })), unbound);
  assert.deepEqual(loose.receipt.attribution, {});
  assert.equal(loose.receipt.issues.filter(issue => issue.kind === 'unverified_context').length, 3);
  assert.equal(store.queryEvents({ projectId: 'project-a', taskId: 'raw-task' }).length, 0);
  assert.equal(store.queryEvents({ projectId: 'project-a', taskId: null }).length, 1);
});

test('control can supply explicit aliases for bridge declarations without changing product identities', t => {
  const { store } = connect(t, workspace(t).database);
  const accepted = store.ingest(bytes(batch([event(1, { project_id: 'addon-project', source_revision: 'git-sha' })])), {
    ...context, expectedBridgeContext: { project_id: 'addon-project', source_revision: 'git-sha' },
  });
  assert.equal(accepted.receipt.namespace.projectId, 'project-a');
  assert.equal(accepted.receipt.attribution.sourceSnapshotId, 'snapshot-a');
  assert.deepEqual(accepted.receipt.issues, []);
});

test('gaps, out-of-order batches and cumulative drop maxima remain best-effort observations', t => {
  const { store } = connect(t, workspace(t).database);
  const early = store.ingest(bytes(batch([event(3)], { batch_seq: 3, dropped: { queue_full: 4 } })), context);
  assert.deepEqual(early.receipt.issues, [
    { kind: 'batch_sequence_gap_observed', from: 1, to: 2 },
    { kind: 'event_sequence_gap_observed', from: 1, to: 2 },
  ]);
  const late = store.ingest(bytes(batch([event()], { dropped: { queue_full: 2 } })), context);
  assert.deepEqual(late.receipt.issues, [{ kind: 'out_of_order_batch', previousHigh: 3, incoming: 1 }]);
  assert.deepEqual(late.receipt.maxReportedDrops, { queue_full: 4 });
  const regressed = store.ingest(bytes(batch([event(5)], { batch_seq: 4, dropped: { queue_full: 1, net_schema: 2 } })), context);
  assert.deepEqual(regressed.receipt.maxReportedDrops, { queue_full: 4, net_schema: 2 });
  assert.ok(regressed.receipt.issues.some(issue => issue.kind === 'drop_counter_regression'));
  assert.ok(regressed.receipt.issues.some(issue => issue.kind === 'event_sequence_gap_observed' && issue.from === 4 && issue.to === 4));
  assert.equal(regressed.receipt.delivery, 'best_effort');
  assert.equal(regressed.receipt.completeness, 'not_asserted');
  assert.deepEqual(store.queryEvents({ projectId: context.projectId }).map(value => value.event.seq), [3, 1, 5]);
});

test('query cursors are ordered, bounded and can filter all trusted attribution independently of raw IDs', t => {
  const { store } = connect(t, workspace(t).database);
  store.ingest(bytes(batch([event(2)])), context);
  store.ingest(bytes(batch([event()], { batch_seq: 2 })), { ...context, taskId: 'task-b', runId: 'run-b', sourceSnapshotId: 'snapshot-b' });
  const page = store.queryEvents({ projectId: context.projectId, limit: 1 });
  const next = store.queryEvents({ projectId: context.projectId, afterId: page[0]!.recordId, limit: 1 });
  assert.deepEqual([page[0]?.event.seq, next[0]?.event.seq], [2, 1]);
  assert.equal(store.queryEvents({ projectId: context.projectId, taskId: 'task-a', runId: 'run-a', sourceSnapshotId: 'snapshot-a' }).length, 1);
  assert.equal(store.queryEvents({ projectId: context.projectId, bridgeSession: 'other' }).length, 0);
  const receipts = store.queryReceipts({ projectId: context.projectId, limit: 1 });
  assert.equal(store.queryReceipts({ projectId: context.projectId, afterId: receipts[0]!.receiptId }).length, 1);
  for (const query of [{ projectId: context.projectId, limit: 0 }, { projectId: context.projectId, limit: 501 },
    { projectId: context.projectId, afterId: -1 }, { projectId: context.projectId, afterId: 0.5 },
    { projectId: context.projectId, limit: null as never }, { projectId: context.projectId, afterId: null as never }]) {
    assert.throws(() => store.queryEvents(query), code('size'));
    assert.throws(() => store.queryReceipts(query), code('size'));
  }
  assert.throws(() => store.queryEvents({} as never), code('schema'));
  assert.throws(() => store.queryEvents({ projectId: context.projectId, sql: '1=1' } as never), code('schema'));
  assert.throws(() => store.queryEvents({ projectId: "' OR 1=1 --" }), code('schema'));
});

test('server-forwarded errors retain their provenance and missing actor is visible', t => {
  const { store } = connect(t, workspace(t).database);
  const forwarded = errorEvent(1, { source: 'server.OnClientLuaError', realm: 'client',
    payload: { stack: [], stack_empty: true, stack_truncated: false, message_truncated: false, reported_realm: 'client' } });
  const result = store.ingest(bytes(batch([forwarded, { ...forwarded, id: '1796590000-12345-1:2', seq: 2, actor }])), context);
  assert.deepEqual(result.receipt.issues, [{ kind: 'missing_actor', eventId: forwarded.id }]);
  assert.deepEqual(store.queryEvents({ projectId: context.projectId }).map(value => value.provenance),
    ['server_forwarded_client_error', 'server_forwarded_client_error']);
});

test('invalid bytes and attribution fail before writes; evidence will not join an external transaction', t => {
  const { db, store } = connect(t, workspace(t).database);
  assert.throws(() => store.ingest(Buffer.from('{'), context), code('json'));
  assert.throws(() => store.ingest(bytes(batch()), { ...context, projectId: '' }), code('context'));
  assert.equal(store.queryReceipts({ projectId: context.projectId }).length, 0);
  db.exec('BEGIN');
  assert.throws(() => store.ingest(bytes(batch()), context), code('transaction'));
  assert.throws(() => createEvidenceStore(db), code('transaction'));
  assert.equal(db.isTransaction, true);
  db.exec('ROLLBACK');
  assert.equal(store.ingest(bytes(batch()), context).status, 'accepted');
});

test('unknown package schema versions roll back initialization without touching global user_version', t => {
  const { database } = workspace(t);
  const db = new DatabaseSync(database);
  t.after(() => db.close());
  db.exec('PRAGMA user_version = 72; CREATE TABLE vibemod_evidence_meta (singleton INTEGER PRIMARY KEY, schema_version INTEGER NOT NULL); INSERT INTO vibemod_evidence_meta VALUES (1, 2)');
  assert.throws(() => createEvidenceStore(db), code('database_version'));
  assert.equal(db.isTransaction, false);
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 72);
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name = 'vibemod_evidence_batches'").get()?.n, 0);
});
