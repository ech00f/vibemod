import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DurableJobs } from '../packages/jobs/dist/index.js';
import { createEvidenceStore } from '../packages/evidence/dist/index.js';

const root = await mkdtemp(join(tmpdir(), 'vibemod-foundations-smoke-'));
const path = join(root, 'foundations.sqlite');
const context = { projectId: 'integration-project', targetId: 'integration-target', instanceId: 'integration-instance' };
const bridgeSession = 'integration-synthetic-session';
const bytes = Buffer.from(JSON.stringify({
  schema_version: 1, bridge_session: bridgeSession, batch_seq: 1, delivery: 'best_effort', dropped: {},
  events: [{
    schema_version: 1, id: `${bridgeSession}:1`, bridge_session: bridgeSession, seq: 1,
    source: 'server.bridge', realm: 'server', kind: 'revision', observed_at: 1, received_at: 1,
    bridge_revision: 'integration-synthetic-revision', payload: { revision: 'integration-synthetic-revision' },
  }],
}));
let db;
function open() {
  db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 1000');
  return { jobs: new DurableJobs(db, { kinds: ['integration.observe'] }), evidence: createEvidenceStore(db) };
}

try {
  db = new DatabaseSync(path);
  db.exec('PRAGMA user_version = 73; CREATE TABLE integration_caller (id INTEGER PRIMARY KEY, value TEXT)');
  db.prepare('INSERT INTO integration_caller VALUES (?, ?)').run(1, 'caller-owned');
  db.close();
  let { jobs, evidence } = open();
  const queued = jobs.enqueue({ kind: 'integration.observe', idempotency_key: 'integration-observe', payload: { fixture: 'synthetic' } });
  const claimed = jobs.claim({ owner: 'integration-check', lease_ms: 10000 });
  assert.equal(claimed.id, queued.id);
  const finish = jobs.finish({ job_id: claimed.id, owner: 'integration-check', fencing_token: claimed.fencing_token, outcome: 'succeeded', result: { fixture: 'synthetic' } });
  const accepted = evidence.ingest(bytes, context);
  assert.equal(accepted.status, 'accepted');
  assert.equal(accepted.receipt.completeness, 'not_asserted');
  assert.equal(accepted.receipt.delivery, 'best_effort');
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 73);
  assert.equal(db.prepare('SELECT value FROM integration_caller WHERE id = 1').get().value, 'caller-owned');
  db.close();

  ({ jobs, evidence } = open());
  assert.equal(jobs.get({ job_id: queued.id }).status, 'succeeded');
  assert.deepEqual(jobs.finish({ job_id: claimed.id, owner: 'integration-check', fencing_token: claimed.fencing_token, outcome: 'succeeded', result: { fixture: 'synthetic' } }), finish);
  const duplicate = evidence.ingest(bytes, context);
  assert.equal(duplicate.status, 'duplicate');
  assert.deepEqual(duplicate.receipt, accepted.receipt);
  assert.equal(evidence.queryEvents(context).length, 1);
  assert.equal(evidence.queryEvents({ ...context, projectId: 'other-project' }).length, 0);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 73);
  console.log(`PASS foundations ${process.version}: built jobs/evidence coexist in caller-owned WAL SQLite; restart, immutable finish/evidence receipts, dedupe and namespace isolation; synthetic fixture only`);
} finally {
  if (db?.isOpen) db.close();
  const target = resolve(root);
  assert.equal(dirname(target), resolve(tmpdir()));
  assert.ok(basename(target).startsWith('vibemod-foundations-smoke-'));
  await rm(target, { recursive: true, force: true });
}
