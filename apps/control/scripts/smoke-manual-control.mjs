import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { basename, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { TaskStore, createControlServer, listenManualSessionManager } from '@vibemod/control';

// Consume the real production export map. No runtime discovery or TS loader is used.
assert.ok(import.meta.resolve('@vibemod/control').endsWith('/apps/control/dist/index.js'));
const host = '127.0.0.1:43899'; // Injection authority only; no public TCP listener.
let diagnosticCalls = 0;
const serverOptions = {
  port: 43899,
  collectDiagnostics: async () => { diagnosticCalls++; throw new Error('Diagnostics are outside this smoke'); },
};
async function browserClient(app) {
  const bootstrap = await app.inject({ url: '/api/session', headers: { host } });
  assert.equal(bootstrap.statusCode, 200);
  const cookie = String(bootstrap.headers['set-cookie']).split(';')[0];
  return async (url, method = 'GET', payload, extra = {}) => {
    const response = await app.inject({ url, method,
      headers: { host, origin: `http://${host}`, cookie, ...extra },
      ...(payload === undefined ? {} : { payload }) });
    return { status: response.statusCode, body: response.json() };
  };
}
function privateRequest(socketPath, grant, route, value = {}, headers = {}) {
  return new Promise((accept, reject) => {
    const body = JSON.stringify(value);
    const req = request({ socketPath, path: `/manager/v1/${route}`, method: 'POST', agent: false,
      headers: { host: 'vibemod-manager', authorization: `Bearer ${grant}`,
        'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...headers } }, response => {
      const chunks = []; let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 262_144) req.destroy(new Error('Private smoke response exceeded its bound'));
        else chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => {
        clearTimeout(timer);
        try { accept({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) }); }
        catch { reject(new Error('Private smoke response was not JSON')); }
      });
    });
    const timer = setTimeout(() => req.destroy(new Error('Private smoke request exceeded 3s')), 3_000);
    req.on('error', error => { clearTimeout(timer); reject(error); });
    req.end(body);
  });
}
function expect(response, status) {
  assert.equal(response.status, status);
  return response.body;
}
function publicSession(session, grant) {
  for (const key of ['fencing_token', 'manager_id', 'grant', 'socket_path', 'image', 'command']) {
    assert.equal(Object.hasOwn(session, key), false);
  }
  assert.equal(JSON.stringify(session).includes(grant), false);
  assert.equal(session.coverage, 'server_only');
  assert.equal(session.source_attribution, 'incomplete');
  assert.equal(session.delivery, 'best_effort');
  assert.equal(session.completeness, 'not_asserted');
}

await test('compiled public exports preserve unconfigured memory Tasks and absent optional routes', { timeout: 10_000 }, async () => {
  const app = await createControlServer({ ...serverOptions, databasePath: ':memory:' });
  try {
    const browser = await browserClient(app);
    const { project } = expect(await browser('/api/projects', 'POST', { name: 'Memory smoke' }), 201);
    const { task } = expect(await browser('/api/tasks', 'POST', {
      project_id: project.id, title: 'Memory Task', request: 'Keep first-slice behavior',
    }), 201);
    const detail = expect(await browser(`/api/tasks/${task.id}`), 200);
    assert.equal(detail.task.status, 'draft');
    assert.deepEqual(detail.runs, []); assert.deepEqual(detail.intents, []); assert.deepEqual(detail.reviews, []);
    for (const [url, method, body] of [
      [`/api/manual-session-profiles?project_id=${project.id}`, 'GET'],
      [`/api/tasks/${task.id}/manual-sessions`, 'GET'],
      [`/api/tasks/${task.id}/manual-sessions`, 'POST', {}],
      [`/api/manual-sessions/${randomUUID()}`, 'GET'],
      [`/api/manual-sessions/${randomUUID()}/stop`, 'POST', {}],
      [`/api/manual-sessions/${randomUUID()}/evidence`, 'GET'],
      ['/manager/v1/claim', 'POST', {}],
    ]) expect(await browser(url, method, body), 404);
  } finally { await app.close(); }
});

await test('compiled configured control uses actual private UDS, WAL, exact ownership and evidence receipts', { timeout: 40_000 }, async () => {
  const root = await mkdtemp('/tmp/vm-mc-');
  await chmod(root, 0o700);
  const original = await lstat(root, { bigint: true });
  const socketDir = join(root, 'manager'); const socketPath = join(socketDir, 'control.sock');
  const databaseDir = join(root, 'db'); const databasePath = join(databaseDir, 'control.sqlite');
  await mkdir(databaseDir, { mode: 0o700 }); await mkdir(socketDir, { mode: 0o700 });
  const grant = randomBytes(32).toString('hex'); const managerId = randomUUID();
  let now = Date.parse('2026-12-07T12:00:00.000Z');
  let store; let app; let manager; let browser;
  const bootstrap = new TaskStore(databasePath);
  const project = bootstrap.createProject({ name: 'Compiled synthetic manual control' });
  const task = bootstrap.createTask({ project_id: project.id, title: 'Server-only observation', request: 'Synthetic wire fixture' });
  bootstrap.close();
  const profile = { profile_id: 'server-dev', project_id: project.id, target_id: 'server-dev-target',
    label: 'Synthetic server', map: 'gm_flatgrass', max_duration_ms: 300_000 };
  async function open() {
    store = new TaskStore(databasePath, { manualSessions: { profiles: [profile], clock: () => now } });
    app = await createControlServer({ ...serverOptions, store }); await app.ready();
    manager = await listenManualSessionManager(store, { socketPath, grant, managerId });
    browser = await browserClient(app);
  }
  async function close() {
    try { await manager?.close(); }
    finally { manager = undefined; try { await app?.close(); } finally { app = undefined; store?.close(); store = undefined; } }
  }
  const privateCall = (route, value, headers, token = grant) => privateRequest(socketPath, token, route, value, headers);
  const base = `/api/tasks/${task.id}/manual-sessions`;
  try {
    await open();
    assert.equal((await lstat(socketDir)).mode & 0o777, 0o700);
    assert.equal((await lstat(socketPath)).mode & 0o777, 0o600);
    expect(await privateCall('claim', {}, {}, '0'.repeat(64)), 403);
    for (const headers of [{ origin: `http://${host}` }, { cookie: 'browser=fixture' },
      { 'sec-fetch-site': 'same-origin' }, { host }]) expect(await privateCall('claim', {}, headers), 403);
    expect(await privateCall('claim', {}, { authorization: '' }), 403);
    expect(await privateCall('claim', { owner: 'untrusted' }), 400);
    expect(await privateCall('unknown'), 404); expect(await privateCall('claim?unexpected=1'), 404);
    for (const route of ['claim', 'poll', 'scan', 'authorize', 'report', 'stopped', 'ingest']) {
      expect(await browser(`/api/manager/v1/${route}`, 'POST', {}), 404);
    }
    assert.deepEqual(expect(await browser(`/api/manual-session-profiles?project_id=${project.id}`), 200), { profiles: [profile] });
    const createInput = { request_id: randomUUID(), profile_id: profile.profile_id, expected_version: task.version };
    expect(await browser(base, 'POST', createInput, { origin: 'http://untrusted.invalid' }), 403);
    expect(await browser(base, 'POST', createInput, { cookie: '' }), 401);
    expect(await browser(base, 'POST', createInput, { origin: '' }), 403);
    expect(await browser(base, 'POST', { ...createInput, command: 'untrusted' }), 400);
    const created = expect(await browser(base, 'POST', createInput), 201);
    assert.equal(created.task.status, 'draft'); assert.equal(created.task.version, task.version + 1);
    publicSession(created.session, grant);
    assert.deepEqual(expect(await browser(base, 'POST', createInput), 201), created);
    expect(await browser(base, 'POST', { ...createInput, request_id: randomUUID() }), 409);
    expect(await browser(base, 'POST', { ...createInput, expected_version: created.task.version }), 409);
    let execution = expect(await privateCall('claim'), 200).execution;
    assert.equal(execution.session.id, created.session.id); assert.equal(execution.claim.attempt, 1);
    assert.deepEqual(Object.keys(execution.claim).sort(), ['attempt', 'fencing_token', 'instance_id', 'job_id', 'session_id']);
    assert.deepEqual(expect(await privateCall('claim'), 200).execution, execution);
    const authorization = (action, phase, identity = execution.identity) => ({ profile_id: profile.profile_id,
      target_id: profile.target_id, claim: execution.claim, identity, action, phase });
    expect(await privateCall('authorize', authorization('start', 'create')), 409);
    const initialReport = { claim: execution.claim, expected_version: execution.session.version, request_id: randomUUID(), identity: null,
      observation: { state: 'starting', map: null, server_heartbeat_at: null, ready_files: 0, dropped_events: 0 } };
    const historicalReport = expect(await privateCall('report', initialReport), 200);
    execution = historicalReport.execution;
    for (const phase of ['admission', 'create', 'start']) {
      const result = expect(await privateCall('authorize', authorization('start', phase)), 200);
      assert.equal(result.authorized, true); assert.ok(Date.parse(result.effect_deadline) > now);
    }
    expect(await privateCall('authorize', { ...authorization('start', 'start'), target_id: 'foreign-target' }), 409);
    expect(await privateCall('authorize', { ...authorization('start', 'start'), claim: { ...execution.claim, fencing_token: 'foreign-token' } }), 409);
    expect(await privateCall('authorize', authorization('retire', 'retire')), 400);
    expect(await privateCall('authorize', authorization('inspect', 'start')), 409);
    expect(await privateCall('authorize', { ...authorization('start', 'start'), extra: true }), 400);
    const identity = { profile_id: profile.profile_id, target_id: profile.target_id, claim: execution.claim,
      container_id: 'a'.repeat(64), launch_digest: 'b'.repeat(64) };
    const report = (state, owned = identity) => ({ ...initialReport, request_id: randomUUID(),
      expected_version: execution.session.version, identity: owned, observation: { ...initialReport.observation, state } });
    execution = expect(await privateCall('report', report('running')), 200).execution;
    assert.equal(execution.session.job_status, 'leased'); assert.equal(execution.action, 'observe');
    expect(await privateCall('authorize', authorization('inspect', 'admission', { ...identity, container_id: 'c'.repeat(64) })), 409);
    expect(await privateCall('authorize', authorization('inspect', 'admission', null)), 409);
    expect(await privateCall('authorize', authorization('inspect', 'admission')), 200);
    const bridgeSession = 'compiled-synthetic';
    const raw = { schema_version: 1, bridge_session: bridgeSession, batch_seq: 1, delivery: 'best_effort', dropped: {},
      events: [1, 2].map(seq => ({ schema_version: 1, id: `${bridgeSession}:${seq}`, bridge_session: bridgeSession, seq,
        source: 'server.bridge', realm: 'server', kind: 'revision', observed_at: 1, received_at: 1,
        bridge_revision: 'synthetic-revision', payload: { revision: 'synthetic-revision' } })) };
    const ingest = { claim: execution.claim, batch_base64: Buffer.from(JSON.stringify(raw)).toString('base64') };
    const accepted = expect(await privateCall('ingest', ingest), 200);
    assert.equal(accepted.status, 'accepted'); assert.equal(accepted.receipt.insertedEvents, 2);
    assert.equal(accepted.receipt.delivery, 'best_effort'); assert.equal(accepted.receipt.completeness, 'not_asserted');
    assert.deepEqual(expect(await privateCall('ingest', ingest), 200), { status: 'duplicate', receipt: accepted.receipt });
    const evidenceUrl = `/api/manual-sessions/${created.session.id}/evidence`;
    const first = expect(await browser(`${evidenceUrl}?after=0&limit=1`), 200);
    assert.deepEqual(Object.keys(first), ['events']); assert.equal(first.events.length, 1);
    const record = first.events[0];
    assert.deepEqual(Object.keys(record).sort(), ['acceptedAt', 'attribution', 'event', 'namespace', 'provenance', 'receiptId', 'recordId']);
    assert.equal(typeof record.recordId, 'number'); assert.equal(typeof record.receiptId, 'number');
    assert.equal(record.acceptedAt, now); assert.equal(record.provenance, 'server_observation');
    assert.deepEqual(record.namespace, { projectId: project.id, targetId: profile.target_id, instanceId: execution.claim.instance_id });
    assert.deepEqual(record.attribution, { taskId: task.id }); assert.deepEqual(record.event, raw.events[0]);
    const secondPage = expect(await browser(`${evidenceUrl}?after=${record.recordId}&limit=1`), 200);
    assert.equal(secondPage.events.length, 1); assert.ok(secondPage.events[0].recordId > record.recordId);
    assert.deepEqual(secondPage.events[0].event, raw.events[1]);
    assert.deepEqual(expect(await browser(`${evidenceUrl}?after=${secondPage.events[0].recordId}&limit=1`), 200), { events: [] });
    const maximum = await browser(`${evidenceUrl}?after=9007199254740991&limit=1`);
    assert.equal(maximum.status, 200, 'maximum safe evidence cursor must return HTTP 200');
    assert.deepEqual(maximum.body, { events: [] });
    expect(await browser(`${evidenceUrl}?after=9007199254740992&limit=1`), 400);
    expect(await browser(`${evidenceUrl}?after=${randomUUID()}`), 400);
    const nextInput = { request_id: randomUUID(), profile_id: profile.profile_id, expected_version: created.task.version };
    const next = expect(await browser(base, 'POST', nextInput), 201);
    assert.notEqual(next.session.job_id, created.session.job_id);
    await close(); await open();
    assert.deepEqual(expect(await browser(base, 'POST', createInput), 201), created);
    assert.deepEqual(expect(await privateCall('report', initialReport), 200), historicalReport);
    assert.deepEqual(expect(await privateCall('ingest', ingest), 200), { status: 'duplicate', receipt: accepted.receipt });
    execution = expect(await privateCall('poll', { claim: execution.claim }), 200).execution;
    execution = expect(await privateCall('report', report('unknown')), 200).execution;
    assert.equal(expect(await privateCall('claim'), 200).execution.session.id, created.session.id);
    assert.equal(expect(await browser(`/api/manual-sessions/${next.session.id}`), 200).session.job_status, 'queued');
    expect(await privateCall('authorize', authorization('start', 'start')), 409);
    const proof = (version, owned = identity) => ({ claim: execution.claim, expected_version: version, request_id: randomUUID(),
      attestation: { state: 'stopped', identity: owned, checked_at: new Date(now).toISOString(), resource_clear: true, retired: false } });
    expect(await privateCall('stopped', proof(execution.session.version)), 409);
    const stopInput = { request_id: randomUUID(), expected_version: execution.session.version };
    const stopUrl = `/api/manual-sessions/${created.session.id}/stop`;
    const stopped = expect(await browser(stopUrl, 'POST', stopInput), 200);
    assert.equal(stopped.session.job_id, created.session.job_id); assert.equal(stopped.session.job_status, 'cancelling');
    assert.deepEqual(expect(await browser(stopUrl, 'POST', stopInput), 200), stopped);
    now += 60_001;
    execution = expect(await privateCall('poll', { claim: execution.claim }), 200).execution;
    assert.equal(execution.session.job_status, 'reconciling'); assert.equal(execution.effect_deadline, null);
    const expiredLease = execution.session.lease_deadline;
    execution = expect(await privateCall('report', report('unknown')), 200).execution;
    assert.equal(execution.session.lease_deadline, expiredLease); assert.equal(execution.session.job_status, 'reconciling');
    expect(await privateCall('ingest', ingest), 409); expect(await privateCall('authorize', authorization('start', 'start')), 409);
    assert.equal(expect(await privateCall('scan'), 200).executions[0].session.id, created.session.id);
    expect(await privateCall('stopped', proof(execution.session.version, { ...identity, launch_digest: 'd'.repeat(64) })), 409);
    const clearInput = proof(execution.session.version);
    expect(await privateCall('stopped', { ...clearInput, attestation: { ...clearInput.attestation, resource_clear: false } }), 400);
    expect(await privateCall('authorize', authorization('stop', 'retire')), 200);
    const cleared = expect(await privateCall('stopped', clearInput), 200);
    assert.equal(cleared.session.job_status, 'cancelled'); assert.equal(cleared.session.observed_state, 'stopped');
    const replacement = expect(await privateCall('claim'), 200).execution;
    assert.equal(replacement.session.id, next.session.id); assert.notEqual(replacement.claim.fencing_token, execution.claim.fencing_token);
    expect(await privateCall('report', { ...report('unknown'), expected_version: cleared.session.version }), 409);
    expect(await privateCall('ingest', ingest), 409); expect(await privateCall('authorize', authorization('start', 'start')), 409);
    expect(await privateCall('stopped', { ...proof(cleared.session.version), request_id: randomUUID() }), 409);
    assert.deepEqual(expect(await privateCall('report', initialReport), 200), historicalReport);
    assert.deepEqual(expect(await privateCall('stopped', clearInput), 200), cleared);
    assert.deepEqual(expect(await browser(stopUrl, 'POST', stopInput), 200), stopped);
    assert.deepEqual(expect(await privateCall('poll', { claim: replacement.claim }), 200).execution, replacement);
    const list = expect(await browser(`${base}?limit=100`), 200).sessions;
    assert.equal(list.length, 2); for (const session of list) publicSession(session, grant);
    const detail = expect(await browser(`/api/tasks/${task.id}`), 200);
    assert.equal(detail.task.status, 'draft');
    assert.deepEqual(detail.runs, []); assert.deepEqual(detail.intents, []); assert.deepEqual(detail.reviews, []);
    assert.equal(diagnosticCalls, 0);
  } finally {
    await close();
    const target = await realpath(root); const current = await lstat(target, { bigint: true });
    assert.equal(target, resolve(root)); assert.equal(dirname(target), '/tmp'); assert.ok(basename(target).startsWith('vm-mc-'));
    assert.equal(current.dev, original.dev); assert.equal(current.ino, original.ino);
    await rm(target, { recursive: true });
  }
});
