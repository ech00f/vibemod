import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir, type FileHandle } from 'node:fs/promises';
import type { BigIntStats } from 'node:fs';
import path from 'node:path';
import { BRIDGE_LIMITS, DROP_REASONS, EvidenceError, type IngestResult, type TrustedContext, type ValidatedBatch } from './types.js';
import { canonicalJson, contextIssues, validateBridgeBatch, validateTrustedContext } from './validation.js';

export interface ReadySpoolOptions {
  /** Explicit absolute Linux directory. Every ancestor must be a real directory. */
  root: string;
  context: TrustedContext;
  /** Resolves only after control has durably committed; worker never opens the product DB. */
  ingest: (bytes: Uint8Array, context: TrustedContext) => IngestResult | Promise<IngestResult>;
  maxFiles?: number;
  maxBytes?: number;
  maxEntries?: number;
}
export interface SpoolFileResult {
  filename: string;
  status: 'accepted_preserved' | 'rejected_preserved' | 'deferred_preserved';
  reason?: 'symlink' | 'not_regular' | 'size' | 'changed' | 'filename' | 'io'
    | 'json' | 'schema' | 'context' | 'conflict' | 'callback' | 'receipt';
  result?: IngestResult;
  snapshot?: { device: string; inode: string; bytes: number; rawSha256: string };
  identityAfter?: 'unchanged' | 'changed' | 'missing';
  /** No filesystem ACK/delete is issued, even when the path still matches at this instant. */
  acknowledgement: 'not_attempted';
}
export interface SpoolImportReport {
  scannedEntries: number;
  attemptedFiles: number;
  readBytes: number;
  scanLimited: boolean;
  files: SpoolFileResult[];
}

const candidate = /^batch-([A-Za-z0-9_.-]{1,96})-([0-9]{8,16})\.json$/;
function bound(value: number | undefined, fallback: number, label: string): number {
  const result = value === undefined ? fallback : value;
  if (!Number.isSafeInteger(result) || result < 1 || result > fallback) {
    throw new EvidenceError('configuration', `${label} must be an integer in 1..${fallback}`);
  }
  return result;
}
function sameInode(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}
function sameSnapshot(a: BigIntStats, b: BigIntStats): boolean {
  return b.isFile() && sameInode(a, b) && a.size === b.size
    && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.nlink === b.nlink;
}
async function openRoot(root: string): Promise<FileHandle> {
  if (process.platform !== 'linux') throw new EvidenceError('configuration', 'Spool adapter requires Linux directory-fd anchoring');
  if (typeof root !== 'string' || root.includes('\0') || !path.isAbsolute(root)
      || root.split('/').includes('..') || path.normalize(root) === '/') {
    throw new EvidenceError('configuration', 'Explicit absolute spool directory without traversal is required');
  }
  const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  let handle = await open('/', flags);
  try {
    for (const segment of root.split('/').filter(Boolean)) {
      const component = `/proc/self/fd/${handle.fd}/${segment}`;
      const expected = await lstat(component, { bigint: true });
      if (!expected.isDirectory() || expected.isSymbolicLink()) {
        throw new EvidenceError('configuration', 'Spool ancestors must be real directories');
      }
      const next = await open(component, flags);
      try {
        const actual = await next.stat({ bigint: true });
        if (!actual.isDirectory() || !sameInode(expected, actual)) {
          throw new EvidenceError('configuration', 'Spool directory changed while opening');
        }
        await handle.close();
      } catch (error) { await next.close(); throw error; }
      handle = next;
    }
    return handle;
  } catch (error) { await handle.close(); throw error; }
}
async function identityAfter(file: string, handle: FileHandle, original: BigIntStats,
  root: string, rootStat: BigIntStats): Promise<'unchanged' | 'changed' | 'missing'> {
  try {
    const [current, opened, currentRoot] = await Promise.all([
      lstat(file, { bigint: true }), handle.stat({ bigint: true }), lstat(root, { bigint: true }),
    ]);
    return sameSnapshot(original, current) && sameSnapshot(original, opened)
      && currentRoot.isDirectory() && sameInode(rootStat, currentRoot) ? 'unchanged' : 'changed';
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'changed';
  }
}

function fields(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}
function nonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function dropSnapshot(value: unknown): boolean {
  const snapshot = fields(value);
  return snapshot !== undefined && Object.entries(snapshot).every(([key, count]) =>
    (DROP_REASONS as readonly string[]).includes(key) && nonnegativeInteger(count));
}
function maximaDominate(value: unknown, incoming: ValidatedBatch['batch']['dropped']): boolean {
  const maxima = fields(value);
  return dropSnapshot(value) && maxima !== undefined && Object.entries(incoming).every(([reason, count]) =>
    nonnegativeInteger(maxima[reason]) && maxima[reason] >= count);
}
function exactFields(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function positiveInteger(value: unknown): value is number {
  return nonnegativeInteger(value) && value > 0;
}
function receiptIssues(value: unknown, validated: ValidatedBatch, context: TrustedContext,
  maxima: unknown, insertedEvents: number, duplicate: boolean): boolean {
  const batch = validated.batch;
  // At most six context declarations, one missing actor and one gap per event,
  // one regression per counter, and batch ordering observations.
  if (!Array.isArray(value) || value.length > batch.events.length * 8 + DROP_REASONS.length + 2) return false;
  const local = contextIssues(batch, context);
  const maxDrops = fields(maxima)!;
  const seen = new Set<string>();
  let eventGaps = 0;
  let outOfOrder = false;
  let regressions = 0;
  for (const item of value) {
    const issue = fields(item);
    if (!issue) return false;
    let key: string;
    switch (issue.kind) {
      case 'unverified_context': {
        if (!exactFields(issue, ['kind', 'eventId', 'field', 'declared']) || typeof issue.declared !== 'string'
            || !(issue.field === 'source_revision' || (issue.field === 'task_id' && context.taskId === undefined)
              || (issue.field === 'run_id' && context.runId === undefined))) return false;
        const event = batch.events.find(event => event.id === issue.eventId);
        if (!event || event[issue.field] !== issue.declared) return false;
        key = canonicalJson(issue);
        if (!duplicate && !local.some(expected => canonicalJson(expected) === key)) return false;
        break;
      }
      case 'missing_actor': {
        const expected = local.find(candidate => exactFields(issue, Object.keys(candidate))
          && Object.entries(candidate).every(([field, expectedValue]) => issue[field] === expectedValue));
        if (!expected) return false;
        key = canonicalJson(expected);
        break;
      }
      case 'event_sequence_gap_observed':
      case 'batch_sequence_gap_observed':
        if (!exactFields(issue, ['kind', 'from', 'to']) || !positiveInteger(issue.from)
            || !positiveInteger(issue.to) || issue.from > issue.to) return false;
        if (issue.kind === 'event_sequence_gap_observed') {
          if (!batch.events.some(event => event.seq - 1 === issue.to)
              || batch.events.some(event => event.seq >= (issue.from as number) && event.seq <= (issue.to as number))
              || ++eventGaps > insertedEvents) return false;
          key = `event_gap:${issue.to}`;
        } else {
          if (issue.to !== batch.batch_seq - 1) return false;
          key = 'batch_order';
        }
        break;
      case 'out_of_order_batch':
        if (!exactFields(issue, ['kind', 'previousHigh', 'incoming']) || !positiveInteger(issue.previousHigh)
            || issue.incoming !== batch.batch_seq || issue.previousHigh <= issue.incoming) return false;
        outOfOrder = true;
        key = 'batch_order';
        break;
      case 'drop_counter_regression':
        if (!exactFields(issue, ['kind', 'reason', 'previous', 'incoming'])
            || typeof issue.reason !== 'string' || !(DROP_REASONS as readonly string[]).includes(issue.reason)
            || !nonnegativeInteger(issue.previous) || !nonnegativeInteger(issue.incoming)
            || issue.previous <= issue.incoming || issue.previous !== maxDrops[issue.reason]
            || issue.incoming !== (batch.dropped[issue.reason as keyof typeof batch.dropped] ?? 0)) return false;
        regressions++;
        key = `regression:${issue.reason}`;
        break;
      default: return false;
    }
    if (seen.has(key)) return false;
    seen.add(key);
  }
  if (outOfOrder && regressions > 0) return false;
  // Duplicate receipts retain the expectations used at original acceptance.
  return local.every(issue => (duplicate && issue.kind === 'unverified_context') || seen.has(canonicalJson(issue)));
}
function receiptMatches(value: unknown, validated: ValidatedBatch, context: TrustedContext): value is IngestResult {
  const result = fields(value);
  const receipt = fields(result?.receipt);
  const ns = fields(receipt?.namespace);
  const attr = fields(receipt?.attribution);
  return result !== undefined && receipt !== undefined && ns !== undefined && attr !== undefined
    && (result.status === 'accepted' || result.status === 'duplicate')
    && nonnegativeInteger(receipt.receiptId) && receipt.receiptId > 0
    && nonnegativeInteger(receipt.acceptedAt)
    && receipt.eventCount === validated.batch.events.length
    && nonnegativeInteger(receipt.insertedEvents) && nonnegativeInteger(receipt.duplicateEvents)
    && receipt.insertedEvents + receipt.duplicateEvents === receipt.eventCount
    && receipt.delivery === 'best_effort' && receipt.completeness === 'not_asserted'
    && dropSnapshot(receipt.reportedDrops) && maximaDominate(receipt.maxReportedDrops, validated.batch.dropped)
    && canonicalJson(receipt.reportedDrops) === canonicalJson(validated.batch.dropped)
    && receiptIssues(receipt.issues, validated, context, receipt.maxReportedDrops, receipt.insertedEvents, result.status === 'duplicate')
    && receipt.bodySha256 === validated.bodySha256 && receipt.bridgeSession === validated.batch.bridge_session
    && receipt.batchSeq === validated.batch.batch_seq && ns.projectId === context.projectId
    && ns.targetId === context.targetId && ns.instanceId === context.instanceId
    && attr.taskId === context.taskId && attr.runId === context.runId
    && attr.sourceSnapshotId === context.sourceSnapshotId;
}

/** Snapshot claims are read-only. Every ready file is preserved for a future controlled handoff. */
export async function importReadySpool(options: ReadySpoolOptions): Promise<SpoolImportReport> {
  const context = validateTrustedContext(options.context);
  if (typeof options.ingest !== 'function') throw new EvidenceError('configuration', 'Trusted durable ingestion callback is required');
  const maxFiles = bound(options.maxFiles, BRIDGE_LIMITS.spoolFiles, 'maxFiles');
  const maxBytes = bound(options.maxBytes, BRIDGE_LIMITS.spoolBytes, 'maxBytes');
  const maxEntries = bound(options.maxEntries, BRIDGE_LIMITS.spoolEntries, 'maxEntries');
  const report: SpoolImportReport = { scannedEntries: 0, attemptedFiles: 0, readBytes: 0, scanLimited: false, files: [] };
  const rootHandle = await openRoot(options.root);
  try {
    const rootStat = await rootHandle.stat({ bigint: true });
    // The only symlink traversed is the kernel-owned reference to this verified directory fd.
    const anchor = `/proc/self/fd/${rootHandle.fd}`;
    const directory = await opendir(anchor);
    try {
      while (report.scannedEntries < maxEntries && report.attemptedFiles < maxFiles) {
        const entry = await directory.read();
        if (!entry) return report;
        report.scannedEntries++;
        if (!candidate.test(entry.name)) continue;
        report.attemptedFiles++;
        const file = path.join(anchor, entry.name);
        const item: SpoolFileResult = { filename: entry.name, status: 'rejected_preserved', acknowledgement: 'not_attempted' };
        report.files.push(item);
        let handle: FileHandle | undefined;
        try {
          const before = await lstat(file, { bigint: true });
          if (before.isSymbolicLink()) { item.reason = 'symlink'; continue; }
          if (!before.isFile()) { item.reason = 'not_regular'; continue; }
          if (before.size <= 0n || before.size > BigInt(BRIDGE_LIMITS.batchBytes)) { item.reason = 'size'; continue; }
          if (report.readBytes + Number(before.size) > maxBytes) {
            item.status = 'deferred_preserved'; item.reason = 'size'; report.scanLimited = true;
            return report;
          }
          handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
          const opened = await handle.stat({ bigint: true });
          if (!sameSnapshot(before, opened)) { item.reason = 'changed'; continue; }
          const bytes = Buffer.alloc(Number(opened.size));
          let offset = 0;
          while (offset < bytes.length) {
            const read = await handle.read(bytes, offset, bytes.length - offset, offset);
            report.readBytes += read.bytesRead;
            if (read.bytesRead === 0) break;
            offset += read.bytesRead;
          }
          if (offset !== bytes.length || !sameSnapshot(opened, await handle.stat({ bigint: true }))) { item.reason = 'changed'; continue; }
          item.snapshot = { device: opened.dev.toString(), inode: opened.ino.toString(), bytes: bytes.length,
            rawSha256: createHash('sha256').update(bytes).digest('hex') };
          const validated = validateBridgeBatch(bytes);
          const expectedName = `batch-${validated.batch.bridge_session}-${String(validated.batch.batch_seq).padStart(8, '0')}.json`;
          if (entry.name !== expectedName) { item.reason = 'filename'; continue; }
          contextIssues(validated.batch, context);
          let result: IngestResult;
          try {
            // Copies isolate the captured snapshot and configured attribution from callback mutation.
            result = await options.ingest(Buffer.from(bytes), structuredClone(context));
          } catch (error) {
            item.reason = error instanceof EvidenceError && ['context', 'conflict'].includes(error.code)
              ? error.code as 'context' | 'conflict' : 'callback';
            continue;
          }
          if (!receiptMatches(result, validated, context)) {
            item.reason = 'receipt'; continue;
          }
          item.identityAfter = await identityAfter(file, handle, opened, options.root, rootStat);
          item.status = 'accepted_preserved';
          item.result = result;
          if (item.identityAfter !== 'unchanged') item.reason = 'changed';
        } catch (error) {
          item.reason = error instanceof EvidenceError && ['json', 'size', 'schema', 'context'].includes(error.code)
            ? error.code as 'json' | 'size' | 'schema' | 'context' : 'io';
        } finally { await handle?.close(); }
      }
      report.scanLimited = true;
      return report;
    } finally { await directory.close(); }
  } finally { await rootHandle.close(); }
}
