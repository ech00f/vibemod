import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { importReadySpool, type IngestResult } from '../src/index.js';
import { batch, bytes, code, context, event } from './fixtures.js';
import { connect, workspace } from './filesystem.js';

function ready(root: string, seq = 1): string {
  return path.join(root, `batch-1796590000-12345-1-${String(seq).padStart(8, '0')}.json`);
}

test('ready spool accepts only complete emitted filenames and preserves all files on success and retry', async t => {
  const { spool, database } = workspace(t);
  const { store } = connect(t, database);
  const raw = bytes(batch());
  writeFileSync(ready(spool), raw);
  writeFileSync(path.join(spool, 'pending.txt'), '{');
  writeFileSync(path.join(spool, 'other.json'), raw);
  writeFileSync(path.join(spool, 'batch-foreign.json'), raw);
  const report = await importReadySpool({ root: spool, context, ingest: (input, trusted) => store.ingest(input, trusted) });
  assert.equal(report.files.length, 1);
  assert.equal(report.files[0]?.status, 'accepted_preserved');
  assert.equal(report.files[0]?.acknowledgement, 'not_attempted');
  assert.equal(report.files[0]?.identityAfter, 'unchanged');
  assert.equal(report.files[0]?.snapshot?.bytes, raw.length);
  assert.equal(report.readBytes, raw.length);
  assert.equal(readdirSync(spool).length, 4);
  assert.deepEqual(readFileSync(ready(spool)), raw);
  const repeated = await importReadySpool({ root: spool, context, ingest: (input, trusted) => store.ingest(input, trusted) });
  assert.equal(repeated.files[0]?.result?.status, 'duplicate');
  assert.equal(store.queryEvents({ projectId: context.projectId }).length, 1);
});

test('malformed, incomplete, oversized and filename-mismatched ready files are never accepted or deleted', async t => {
  const { spool, database } = workspace(t);
  const { store } = connect(t, database);
  const cases = [Buffer.from('{'), Buffer.alloc(0), Buffer.alloc(65_537, 32), bytes(batch([event()], { batch_seq: 99 }))];
  cases.forEach((value, index) => writeFileSync(ready(spool, index + 1), value));
  const report = await importReadySpool({ root: spool, context, ingest: (input, trusted) => store.ingest(input, trusted) });
  assert.equal(report.files.length, 4);
  assert.deepEqual(report.files.map(item => item.reason).sort(), ['filename', 'json', 'size', 'size']);
  assert.ok(report.files.every(item => item.status === 'rejected_preserved'));
  assert.equal(store.queryReceipts({ projectId: context.projectId }).length, 0);
  assert.equal(readdirSync(spool).length, 4);
});

test('ready symlinks and directory candidates do not escape the explicit root', async t => {
  const { root, spool, database } = workspace(t);
  const { store } = connect(t, database);
  const outside = path.join(root, 'outside.json');
  const raw = bytes(batch());
  writeFileSync(outside, raw);
  symlinkSync(outside, ready(spool));
  mkdirSync(ready(spool, 2));
  const report = await importReadySpool({ root: spool, context, ingest: (input, trusted) => store.ingest(input, trusted) });
  assert.deepEqual(report.files.map(item => item.reason).sort(), ['not_regular', 'symlink']);
  assert.equal(store.queryEvents({ projectId: context.projectId }).length, 0);
  assert.equal(lstatSync(ready(spool)).isSymbolicLink(), true);
  assert.deepEqual(readFileSync(outside), raw);
});

test('root traversal, relative roots, symlink roots and symlink ancestors are rejected before ingestion', async t => {
  const { root, spool, database } = workspace(t);
  const { store } = connect(t, database);
  const link = path.join(root, 'link');
  symlinkSync(spool, link, 'dir');
  mkdirSync(path.join(spool, 'nested'));
  for (const candidate of ['.', '/', `${root}/../escape`, link, path.join(link, 'nested')]) {
    await assert.rejects(importReadySpool({ root: candidate, context, ingest: (input, trusted) => store.ingest(input, trusted) }), code('configuration'));
  }
  assert.equal(store.queryReceipts({ projectId: context.projectId }).length, 0);
});

test('callback failure and a failure after durable commit leave recoverable ready files', async t => {
  const { spool, database } = workspace(t);
  const { store } = connect(t, database);
  writeFileSync(ready(spool), bytes(batch()));
  const failed = await importReadySpool({ root: spool, context, ingest: () => { throw new Error('control unavailable'); } });
  assert.equal(failed.files[0]?.reason, 'callback');
  assert.equal(store.queryReceipts({ projectId: context.projectId }).length, 0);
  const committed = await importReadySpool({ root: spool, context, ingest: (input, trusted) => {
    store.ingest(input, trusted);
    throw new Error('connection lost after COMMIT');
  } });
  assert.equal(committed.files[0]?.reason, 'callback');
  assert.equal(store.queryReceipts({ projectId: context.projectId }).length, 1);
  assert.equal(existsSync(ready(spool)), true);
  const retry = await importReadySpool({ root: spool, context, ingest: (input, trusted) => store.ingest(input, trusted) });
  assert.equal(retry.files[0]?.result?.status, 'duplicate');
});

test('invalid or mismatched callback receipts cannot claim acceptance', async t => {
  const { spool, database } = workspace(t);
  const { store } = connect(t, database);
  const raw = bytes(batch());
  writeFileSync(ready(spool), raw);
  const good = store.ingest(raw, context);
  const malformed = [undefined, {}, { status: 'accepted', receipt: {} },
    { ...good, receipt: { ...good.receipt, namespace: undefined } },
    { ...good, receipt: { ...good.receipt, receiptId: 0 } },
    { ...good, receipt: { ...good.receipt, bodySha256: 'wrong' } },
    { ...good, receipt: { ...good.receipt, attribution: { taskId: 'foreign' } } }];
  for (const value of malformed) {
    const report = await importReadySpool({ root: spool, context, ingest: () => value as IngestResult });
    assert.equal(report.files[0]?.status, 'rejected_preserved');
    assert.equal(report.files[0]?.reason, 'receipt');
    assert.equal(existsSync(ready(spool)), true);
  }
});

test('declared identity mismatch is reported before invoking the trusted callback', async t => {
  const { spool } = workspace(t);
  writeFileSync(ready(spool), bytes(batch([event(1, { project_id: 'foreign' })])));
  let invoked = false;
  const report = await importReadySpool({ root: spool, context, ingest: () => {
    invoked = true;
    throw new Error('should not reach durable boundary');
  } });
  assert.equal(invoked, false);
  assert.equal(report.files[0]?.reason, 'context');
  assert.equal(existsSync(ready(spool)), true);
});

test('a ready filename replaced during durable acceptance preserves the replacement and captured file', async t => {
  const { spool, database } = workspace(t);
  const { store } = connect(t, database);
  const file = ready(spool);
  const archived = path.join(spool, 'claimed-by-owner.txt');
  const original = bytes(batch());
  const replacement = bytes(batch([event(2)], { batch_seq: 2 }));
  writeFileSync(file, original);
  const report = await importReadySpool({ root: spool, context, ingest: (input, trusted) => {
    const result = store.ingest(input, trusted);
    assert.equal(path.resolve(file), path.join(spool, 'batch-1796590000-12345-1-00000001.json'));
    assert.equal(path.resolve(archived), path.join(spool, 'claimed-by-owner.txt'));
    renameSync(file, archived);
    writeFileSync(file, replacement);
    return result;
  } });
  assert.equal(report.files[0]?.status, 'accepted_preserved');
  assert.equal(report.files[0]?.identityAfter, 'changed');
  assert.equal(report.files[0]?.acknowledgement, 'not_attempted');
  assert.deepEqual(readFileSync(file), replacement);
  assert.deepEqual(readFileSync(archived), original);
  assert.deepEqual(store.queryEvents({ projectId: context.projectId }).map(value => value.event.seq), [1]);
});

test('an opened root stays pinned when its path is replaced during acceptance', async t => {
  const { root, spool, database } = workspace(t);
  const { store } = connect(t, database);
  writeFileSync(ready(spool), bytes(batch()));
  const captured = path.join(root, 'captured');
  const report = await importReadySpool({ root: spool, context, ingest: (input, trusted) => {
    const result = store.ingest(input, trusted);
    assert.equal(path.resolve(spool), path.join(root, 'spool'));
    assert.equal(path.resolve(captured), path.join(root, 'captured'));
    renameSync(spool, captured);
    mkdirSync(spool);
    writeFileSync(ready(spool), 'replacement must survive');
    return result;
  } });
  assert.equal(report.files[0]?.identityAfter, 'changed');
  assert.equal(report.files[0]?.status, 'accepted_preserved');
  assert.equal(readFileSync(ready(spool), 'utf8'), 'replacement must survive');
  assert.equal(existsSync(ready(captured)), true);
});

test('per-pass file, byte and scan budgets bound work without removing deferred files', async t => {
  const { spool, database } = workspace(t);
  const { store } = connect(t, database);
  const raw = bytes(batch());
  writeFileSync(ready(spool), raw);
  writeFileSync(ready(spool, 2), bytes(batch([event(2)], { batch_seq: 2 })));
  const files = await importReadySpool({ root: spool, context, maxFiles: 1, ingest: (input, trusted) => store.ingest(input, trusted) });
  assert.equal(files.attemptedFiles, 1);
  assert.equal(files.scanLimited, true);
  const bytesReport = await importReadySpool({ root: spool, context, maxBytes: raw.length, ingest: (input, trusted) => store.ingest(input, trusted) });
  assert.equal(bytesReport.readBytes, raw.length);
  assert.equal(bytesReport.files.filter(item => item.status === 'deferred_preserved').length, 1);
  assert.equal(bytesReport.scanLimited, true);
  const entries = await importReadySpool({ root: spool, context, maxEntries: 1, ingest: (input, trusted) => store.ingest(input, trusted) });
  assert.equal(entries.scannedEntries, 1);
  assert.equal(entries.scanLimited, true);
  assert.equal(readdirSync(spool).length, 2);
});

test('default pass consumes at most 32 ready files and 2 MiB even when more files exist', async t => {
  const { spool, database } = workspace(t);
  const { store } = connect(t, database);
  for (let seq = 1; seq <= 33; seq++) {
    const raw = bytes(batch([event(seq)], { batch_seq: seq }));
    writeFileSync(ready(spool, seq), Buffer.concat([raw, Buffer.alloc(65_536 - raw.length, 32)]));
  }
  const report = await importReadySpool({ root: spool, context, ingest: (input, trusted) => store.ingest(input, trusted) });
  assert.equal(report.attemptedFiles, 32);
  assert.equal(report.readBytes, 2_097_152);
  assert.equal(report.scanLimited, true);
  assert.equal(store.queryReceipts({ projectId: context.projectId }).length, 32);
  assert.equal(readdirSync(spool).length, 33);
});

test('foreign entries count toward the finite directory scan budget', async t => {
  const { spool, database } = workspace(t);
  const { store } = connect(t, database);
  for (let index = 0; index < 140; index++) writeFileSync(path.join(spool, `foreign-${index}.txt`), 'foreign');
  const report = await importReadySpool({ root: spool, context, ingest: (input, trusted) => store.ingest(input, trusted) });
  assert.equal(report.scannedEntries, 128);
  assert.equal(report.attemptedFiles, 0);
  assert.equal(report.scanLimited, true);
  assert.equal(readdirSync(spool).length, 140);
});

test('configuration cannot exceed hard scan, byte or file limits', async t => {
  const { spool, database } = workspace(t);
  const { store } = connect(t, database);
  for (const patch of [{ maxFiles: 33 }, { maxFiles: 0 }, { maxFiles: 0.5 },
    { maxBytes: 2_097_153 }, { maxEntries: 129 }, { maxFiles: null as never }]) {
    await assert.rejects(importReadySpool({ root: spool, context, ...patch,
      ingest: (input, trusted) => store.ingest(input, trusted) }), code('configuration'));
  }
});

test('hard process crash after SQLite COMMIT before ACK recovers as a duplicate', async t => {
  const { spool, database } = workspace(t);
  writeFileSync(ready(spool), bytes(batch()));
  const worker = fileURLToPath(new URL('./crash-writer.ts', import.meta.url));
  const child = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), worker, spool, database], {
    encoding: 'utf8', timeout: 15_000,
  });
  assert.equal(child.error, undefined, child.stderr);
  assert.equal(child.signal, 'SIGKILL', child.stderr);
  assert.equal(existsSync(ready(spool)), true);
  const { store } = connect(t, database);
  assert.equal(store.queryReceipts({ projectId: context.projectId }).length, 1);
  const recovered = await importReadySpool({ root: spool, context, ingest: (input, trusted) => store.ingest(input, trusted) });
  assert.equal(recovered.files[0]?.status, 'accepted_preserved');
  assert.equal(recovered.files[0]?.result?.status, 'duplicate');
  assert.equal(store.queryEvents({ projectId: context.projectId }).length, 1);
  assert.equal(recovered.files[0]?.acknowledgement, 'not_attempted');
});
