import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { DROP_REASONS, importReadySpool, type IngestResult } from '../src/index.js';
import { batch, bytes, context, errorEvent, event } from './fixtures.js';
import { connect, workspace } from './filesystem.js';

async function rejectsReceipt(t: TestContext, patch: Record<string, unknown>,
  raw = bytes(batch([event()], { dropped: { queue_full: 9 } }))): Promise<void> {
  const { spool, database } = workspace(t);
  const { store } = connect(t, database);
  const file = path.join(spool, 'batch-1796590000-12345-1-00000001.json');
  writeFileSync(file, raw);
  let committed: IngestResult | undefined;
  const report = await importReadySpool({ root: spool, context, ingest: (input, trusted) => {
    committed = store.ingest(input, trusted);
    return { ...committed, receipt: { ...committed.receipt, ...patch } } as IngestResult;
  } });
  assert.equal(report.files.length, 1);
  assert.equal(report.files[0]?.status, 'rejected_preserved');
  assert.equal(report.files[0]?.reason, 'receipt');
  assert.equal(report.files[0]?.acknowledgement, 'not_attempted');
  assert.equal(report.files[0]?.result, undefined);
  assert.deepEqual(readFileSync(file), raw);
  assert.ok(committed);
  assert.deepEqual(store.getReceipt(context, committed.receipt.receiptId), committed.receipt);
  const retry = await importReadySpool({ root: spool, context, ingest: (input, trusted) => store.ingest(input, trusted) });
  assert.equal(retry.files[0]?.status, 'accepted_preserved');
  assert.equal(retry.files[0]?.result?.status, 'duplicate');
  assert.deepEqual(retry.files[0]?.result?.receipt, committed.receipt);
  assert.equal(retry.files[0]?.acknowledgement, 'not_attempted');
  assert.deepEqual(readFileSync(file), raw);
}

for (const [name, reportedDrops] of [
  ['omitted reported counter', {}],
  ['changed reported counter', { queue_full: 8 }],
  ['invented zero reported counter', { queue_full: 9, net_schema: 0 }],
] as const) {
  test(`spool rejects receipt ${name}`, async t => rejectsReceipt(t, { reportedDrops }));
}

for (const [name, maxReportedDrops] of [
  ['omitted drop maximum', {}],
  ['drop maximum below reported snapshot', { queue_full: 8 }],
] as const) {
  test(`spool rejects receipt ${name}`, async t => rejectsReceipt(t, { maxReportedDrops }));
}

test('spool rejects receipt null issue', async t => rejectsReceipt(t, { issues: [null] }));

const invalidIssues: Array<[string, unknown]> = [
  ['non-array issues', {}],
  ['array issue', [[]]],
  ['missing issue kind', [{}]],
  ['unsupported issue kind', [{ kind: 'ready', passed: true }]],
  ['unverified context missing field', [{ kind: 'unverified_context', eventId: event().id, declared: 'sha' }]],
  ['unverified context invalid field', [{ kind: 'unverified_context', eventId: event().id, field: 'projectId', declared: 'sha' }]],
  ['unverified context non-string declaration', [{ kind: 'unverified_context', eventId: event().id, field: 'source_revision', declared: 1 }]],
  ['unverified context oversized declaration', [{ kind: 'unverified_context', eventId: event().id, field: 'source_revision', declared: 'x'.repeat(129) }]],
  ['unverified context absent declaration', [{ kind: 'unverified_context', eventId: event().id, field: 'source_revision', declared: 'sha' }]],
  ['missing actor foreign event', [{ kind: 'missing_actor', eventId: 'other:1' }]],
  ['missing actor incompatible source', [{ kind: 'missing_actor', eventId: event().id }]],
  ['missing actor unknown field', [{ kind: 'missing_actor', eventId: event().id, passed: true }]],
  ['event gap missing range', [{ kind: 'event_sequence_gap_observed', from: 1 }]],
  ['event gap zero bound', [{ kind: 'event_sequence_gap_observed', from: 0, to: 0 }]],
  ['event gap string bound', [{ kind: 'event_sequence_gap_observed', from: '1', to: 1 }]],
  ['event gap fractional bound', [{ kind: 'event_sequence_gap_observed', from: 0.5, to: 1 }]],
  ['event gap unsafe bound', [{ kind: 'event_sequence_gap_observed', from: 1, to: Number.MAX_SAFE_INTEGER + 1 }]],
  ['event gap reversed range', [{ kind: 'event_sequence_gap_observed', from: 2, to: 1 }]],
  ['event gap without incoming endpoint', [{ kind: 'event_sequence_gap_observed', from: 1, to: 2 }]],
  ['batch gap missing range', [{ kind: 'batch_sequence_gap_observed', to: 1 }]],
  ['batch gap zero bound', [{ kind: 'batch_sequence_gap_observed', from: 0, to: 0 }]],
  ['batch gap reversed range', [{ kind: 'batch_sequence_gap_observed', from: 2, to: 1 }]],
  ['batch gap beyond incoming batch', [{ kind: 'batch_sequence_gap_observed', from: 1, to: 2 }]],
  ['out-of-order missing previous high', [{ kind: 'out_of_order_batch', incoming: 1 }]],
  ['out-of-order string previous high', [{ kind: 'out_of_order_batch', previousHigh: '2', incoming: 1 }]],
  ['out-of-order unsafe previous high', [{ kind: 'out_of_order_batch', previousHigh: Number.MAX_SAFE_INTEGER + 1, incoming: 1 }]],
  ['out-of-order reversed high', [{ kind: 'out_of_order_batch', previousHigh: 1, incoming: 1 }]],
  ['out-of-order wrong incoming', [{ kind: 'out_of_order_batch', previousHigh: 3, incoming: 2 }]],
  ['out-of-order unknown field', [{ kind: 'out_of_order_batch', previousHigh: 2, incoming: 1, ready: true }]],
  ['regression missing reason', [{ kind: 'drop_counter_regression', previous: 10, incoming: 9 }]],
  ['regression unsupported reason', [{ kind: 'drop_counter_regression', reason: 'other', previous: 10, incoming: 9 }]],
  ['regression negative incoming', [{ kind: 'drop_counter_regression', reason: 'queue_full', previous: 9, incoming: -1 }]],
  ['regression string previous', [{ kind: 'drop_counter_regression', reason: 'queue_full', previous: '10', incoming: 9 }]],
  ['regression fractional incoming', [{ kind: 'drop_counter_regression', reason: 'queue_full', previous: 9, incoming: 0.5 }]],
  ['regression unsafe previous', [{ kind: 'drop_counter_regression', reason: 'queue_full', previous: Number.MAX_SAFE_INTEGER + 1, incoming: 9 }]],
  ['regression non-decreasing counts', [{ kind: 'drop_counter_regression', reason: 'queue_full', previous: 9, incoming: 9 }]],
  ['regression wrong reported count', [{ kind: 'drop_counter_regression', reason: 'queue_full', previous: 9, incoming: 1 }]],
  ['regression wrong maximum', [{ kind: 'drop_counter_regression', reason: 'queue_full', previous: 10, incoming: 9 }]],
  ['regression unknown field', [{ kind: 'drop_counter_regression', reason: 'queue_full', previous: 10, incoming: 9, total: 10 }]],
  ['duplicate historical issue', [{ kind: 'out_of_order_batch', previousHigh: 2, incoming: 1 }, { kind: 'out_of_order_batch', previousHigh: 2, incoming: 1 }]],
  ['conflicting historical issues', [{ kind: 'out_of_order_batch', previousHigh: 2, incoming: 1 }, { kind: 'out_of_order_batch', previousHigh: 3, incoming: 1 }]],
  ['oversized issue collection', Array.from({ length: 143 }, () => ({ kind: 'out_of_order_batch', previousHigh: 2, incoming: 1 }))],
];
for (const [name, issues] of invalidIssues) {
  test(`spool rejects receipt ${name}`, async t => rejectsReceipt(t, { issues }));
}

test('spool rejects a historical event gap containing an event in the captured batch', async t => {
  await rejectsReceipt(t, { issues: [{ kind: 'event_sequence_gap_observed', from: 1, to: 4 }] },
    bytes(batch([event(3), event(5)], { dropped: { queue_full: 9 } })));
});

test('spool rejects a regression on an out-of-order batch receipt', async t => {
  await rejectsReceipt(t, { maxReportedDrops: { queue_full: 10 }, issues: [
    { kind: 'out_of_order_batch', previousHigh: 2, incoming: 1 },
    { kind: 'drop_counter_regression', reason: 'queue_full', previous: 10, incoming: 9 },
  ] });
});

const allDrops = Object.fromEntries(DROP_REASONS.map((reason, index) => [reason, index + 1]));
for (const reason of DROP_REASONS) {
  test(`spool requires maximum dominance for ${reason}`, async t => {
    await rejectsReceipt(t, { maxReportedDrops: { ...allDrops, [reason]: allDrops[reason]! - 1 } },
      bytes(batch([event()], { dropped: allDrops })));
  });
}

test('spool rejects an omitted explicit zero maximum', async t => {
  await rejectsReceipt(t, { maxReportedDrops: {} }, bytes(batch([event()], { dropped: { queue_full: 0 } })));
});

const forwarded = errorEvent(1, { source: 'server.OnClientLuaError', realm: 'client',
  payload: { stack: [], stack_empty: true, stack_truncated: false, message_truncated: false, reported_realm: 'client' } });
for (const [name, raw] of [
  ['unverified declaration', bytes(batch([event(1, { source_revision: 'raw-source' })]))],
  ['missing forwarded actor', bytes(batch([forwarded]))],
] as const) {
  test(`spool requires batch-local issue for ${name}`, async t => rejectsReceipt(t, { issues: [] }, raw));
}

test('spool rejects a changed declared value in a real unverified-context issue', async t => {
  await rejectsReceipt(t, { issues: [{ kind: 'unverified_context', eventId: event().id,
    field: 'source_revision', declared: 'wrong-source' }] }, bytes(batch([event(1, { source_revision: 'raw-source' })])));
});

test('spool accepts normalized empty Lua counters and explicit zeroes with duplicate replay', async t => {
  const { spool, database } = workspace(t);
  const { store } = connect(t, database);
  const empty = bytes({ ...batch(), dropped: [] });
  const zeroes = bytes(batch([event(2)], { batch_seq: 2, dropped: { queue_full: 0 } }));
  const file = (seq: number) => path.join(spool, `batch-1796590000-12345-1-${String(seq).padStart(8, '0')}.json`);
  writeFileSync(file(1), empty);
  writeFileSync(file(2), zeroes);
  for (const status of ['accepted', 'duplicate']) {
    const report = await importReadySpool({ root: spool, context, ingest: (input, trusted) => store.ingest(input, trusted) });
    assert.equal(report.files.length, 2);
    assert.ok(report.files.every(item => item.status === 'accepted_preserved' && item.result?.status === status
      && item.acknowledgement === 'not_attempted'));
    const receipts = report.files.map(item => item.result!.receipt).sort((a, b) => a.batchSeq - b.batchSeq);
    assert.deepEqual(receipts[0]?.reportedDrops, {});
    assert.deepEqual(receipts[1]?.reportedDrops, { queue_full: 0 });
    assert.deepEqual(receipts[1]?.maxReportedDrops, { queue_full: 0 });
  }
  assert.deepEqual(readFileSync(file(1)), empty);
  assert.deepEqual(readFileSync(file(2)), zeroes);
});

test('spool accepts original duplicate issues when source revision expectations change', async t => {
  const { spool, database } = workspace(t);
  const { store } = connect(t, database);
  const raw = bytes(batch([event(1, { source_revision: 'raw-source' })]));
  writeFileSync(path.join(spool, 'batch-1796590000-12345-1-00000001.json'), raw);
  const original = store.ingest(raw, context);
  const report = await importReadySpool({ root: spool,
    context: { ...context, expectedBridgeContext: { source_revision: 'raw-source' } },
    ingest: (input, trusted) => store.ingest(input, trusted) });
  assert.equal(report.files[0]?.status, 'accepted_preserved');
  assert.equal(report.files[0]?.result?.status, 'duplicate');
  assert.deepEqual(report.files[0]?.result?.receipt, original.receipt);
  assert.equal(report.files[0]?.acknowledgement, 'not_attempted');
  assert.deepEqual(readFileSync(path.join(spool, 'batch-1796590000-12345-1-00000001.json')), raw);
});

test('spool accepts original duplicate without newly unverified context issues', async t => {
  const { spool, database } = workspace(t);
  const { store } = connect(t, database);
  const raw = bytes(batch([event(1, { source_revision: 'raw-source' })]));
  writeFileSync(path.join(spool, 'batch-1796590000-12345-1-00000001.json'), raw);
  const original = store.ingest(raw, { ...context, expectedBridgeContext: { source_revision: 'raw-source' } });
  const report = await importReadySpool({ root: spool, context, ingest: (input, trusted) => store.ingest(input, trusted) });
  assert.equal(report.files[0]?.status, 'accepted_preserved');
  assert.equal(report.files[0]?.result?.status, 'duplicate');
  assert.deepEqual(report.files[0]?.result?.receipt, original.receipt);
  assert.equal(report.files[0]?.acknowledgement, 'not_attempted');
});

test('spool preserves real-store historical issues and original duplicate receipts after stream advances', async t => {
  const { spool, database } = workspace(t);
  const { store } = connect(t, database);
  const rawContext = { projectId: context.projectId, targetId: context.targetId, instanceId: context.instanceId };
  const raw = bytes(batch([event(3, { task_id: 'raw-task', run_id: 'raw-run', source_revision: 'raw-source' }),
    { ...forwarded, id: event(5).id, seq: 5 }], { batch_seq: 3, dropped: { queue_full: 9, net_schema: 2 } }));
  const file = path.join(spool, 'batch-1796590000-12345-1-00000003.json');
  writeFileSync(file, raw);
  const accepted = await importReadySpool({ root: spool, context: rawContext, ingest: (input, trusted) => store.ingest(input, trusted) });
  const original = accepted.files[0]?.result?.receipt;
  assert.equal(accepted.files[0]?.status, 'accepted_preserved');
  assert.ok(original);
  assert.deepEqual(original.issues, [
    { kind: 'unverified_context', eventId: event(3).id, field: 'task_id', declared: 'raw-task' },
    { kind: 'unverified_context', eventId: event(3).id, field: 'run_id', declared: 'raw-run' },
    { kind: 'unverified_context', eventId: event(3).id, field: 'source_revision', declared: 'raw-source' },
    { kind: 'missing_actor', eventId: event(5).id },
    { kind: 'batch_sequence_gap_observed', from: 1, to: 2 },
    { kind: 'event_sequence_gap_observed', from: 1, to: 2 },
    { kind: 'event_sequence_gap_observed', from: 4, to: 4 },
  ]);
  const late = bytes(batch([event()], { dropped: { queue_full: 2 } }));
  const fourth = bytes(batch([event(7)], { batch_seq: 4, dropped: { queue_full: 1 } }));
  const fifth = bytes(batch([event(8)], { batch_seq: 5, dropped: { queue_full: 20, net_schema: 2 } }));
  const lateReceipt = store.ingest(late, rawContext).receipt;
  const regressed = store.ingest(fourth, rawContext).receipt;
  store.ingest(fifth, rawContext);
  assert.deepEqual(lateReceipt.issues, [{ kind: 'out_of_order_batch', previousHigh: 3, incoming: 1 }]);
  assert.deepEqual(regressed.issues, [
    { kind: 'drop_counter_regression', reason: 'queue_full', previous: 9, incoming: 1 },
    { kind: 'drop_counter_regression', reason: 'net_schema', previous: 2, incoming: 0 },
    { kind: 'event_sequence_gap_observed', from: 6, to: 6 },
  ]);
  for (const [seq, input, receipt] of [[1, late, lateReceipt], [3, raw, original], [4, fourth, regressed]] as const) {
    const candidate = path.join(spool, `batch-1796590000-12345-1-${String(seq).padStart(8, '0')}.json`);
    writeFileSync(candidate, input);
    const report = await importReadySpool({ root: spool, context: rawContext, ingest: (data, trusted) => store.ingest(data, trusted) });
    const item = report.files.find(entry => entry.result?.receipt.batchSeq === seq);
    assert.equal(item?.status, 'accepted_preserved');
    assert.equal(item?.result?.status, 'duplicate');
    assert.deepEqual(item?.result?.receipt, receipt);
    assert.equal(item?.acknowledgement, 'not_attempted');
    assert.deepEqual(readFileSync(candidate), input);
  }
});
