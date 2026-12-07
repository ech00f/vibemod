import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, lstatSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { request } from 'node:http';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ManualSessionExecution as Execution, ManualSessionProfile } from '@vibemod/contracts';
import { TaskStore } from '../src/store.js';
import { listenManualSessionManager } from '../src/manual-session-manager.js';
import { browserHost, identity, privateRequest } from './manual-session-fixture.js';
import { temporaryDirectory } from './helpers.js';

const extension = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
const childPath = fileURLToPath(new URL(`./manual-session-listener-child${extension}`, import.meta.url));
async function killed(child: ChildProcess) {
  if (child.exitCode === null && child.signalCode === null) {
    const exit = once(child, 'exit'); assert.equal(child.kill('SIGKILL'), true); await exit;
  }
}
function publicRequest(port: number, path: string, value?: unknown, cookie = '') {
  return new Promise<{ status: number; body: any; cookie: string }>((resolve, reject) => {
    const body = value === undefined ? '' : JSON.stringify(value);
    const req = request({ hostname: '127.0.0.1', port, path, method: value === undefined ? 'GET' : 'POST', agent: false,
      headers: { host: browserHost, origin: `http://${browserHost}`, cookie, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, response => {
      const chunks: Buffer[] = []; response.on('data', (chunk: Buffer) => chunks.push(chunk)); response.once('error', reject);
      response.once('end', () => { try { resolve({ status: response.statusCode!, body: JSON.parse(Buffer.concat(chunks).toString()), cookie: response.headers['set-cookie']?.[0]?.split(';')[0] ?? '' }); } catch (error) { reject(error); } });
    });
    req.once('error', reject); req.end(body);
  });
}
function fixture() {
  const temp = temporaryDirectory(); const directory = mkdtempSync('/tmp/vm-owned-socket-');
  const path = join(temp.path, 'control.sqlite'); const socketPath = join(directory, 'manager.sock');
  const store = new TaskStore(path); const project = store.createProject({ name: 'Process restart' });
  const task = store.createTask({ project_id: project.id, title: 'Retain generation', request: 'Server-only' }); store.close();
  const profile: ManualSessionProfile = { profile_id: 'server-dev', target_id: 'target-dev', project_id: project.id, label: 'Server dev', map: 'gm_flatgrass', max_duration_ms: 300_000 };
  const grant = randomBytes(32).toString('hex'); const managerId = randomUUID(); const requestId = randomUUID();
  const grantPath = join(temp.path, 'grant'); const configPath = join(temp.path, 'config.json');
  writeFileSync(grantPath, `${grant}\n`, { mode: 0o600 });
  writeFileSync(configPath, JSON.stringify({ profiles: [profile], socket_path: socketPath, manager_id: managerId, grant_file: grantPath }), { mode: 0o600 });
  const children: ChildProcess[] = [];
  return { path, socketPath, directory, profile, task, grant, managerId,
    metadataPath: `${socketPath}.owner.json`,
    manager: (route: string, value: unknown = {}) => privateRequest(socketPath, grant, `/manager/v1/${route}`, value),
    async start() {
      const child = fork(childPath, [path, configPath, task.id, requestId], { execArgv: extension === '.ts' ? ['--import', 'tsx'] : [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      children.push(child); let diagnostic = '';
      child.stderr!.on('data', (chunk: Buffer) => { if (diagnostic.length < 8192) diagnostic += chunk.toString().slice(0, 8192 - diagnostic.length); });
      const ready = await new Promise<any>((resolve, reject) => {
        child.once('message', resolve); child.once('error', reject);
        child.once('exit', code => reject(new Error(`Configured control exited ${code}: ${diagnostic}`)));
      });
      assert.equal(ready.ready, true);
      const bootstrap = await publicRequest(ready.port, '/api/session');
      assert.equal(bootstrap.status, 200, JSON.stringify(bootstrap.body));
      const browser = (route: string, value: unknown) => publicRequest(ready.port, route, value, bootstrap.cookie);
      return { child, created: ready.created, browser };
    },
    async cleanup() {
      for (const child of children) await killed(child);
      assert.equal(dirname(directory), '/tmp'); assert.ok(basename(directory).startsWith('vm-owned-socket-'));
      rmSync(directory, { recursive: true, force: true }); temp.cleanup();
    },
  };
}

test('SIGKILL of configured HTTP/UDS/WAL control recovers its exact socket and claim with same-config restart', { timeout: 15_000 }, async () => {
  const f = fixture();
  try {
    const first = await f.start(); const claim = await f.manager('claim'); assert.equal(claim.status, 200);
    let execution = claim.body.execution as Execution; const owned = identity(execution);
    const report = { claim: execution.claim, request_id: randomUUID(), expected_version: execution.session.version, identity: owned,
      observation: { state: 'running', map: f.profile.map, server_heartbeat_at: null, ready_files: 0, dropped_events: 0 } };
    const reported = await f.manager('report', report); assert.equal(reported.status, 200); execution = reported.body.execution;
    const next = await first.browser(`/api/tasks/${f.task.id}/manual-sessions`, { request_id: randomUUID(), profile_id: f.profile.profile_id, expected_version: first.created.task.version }); assert.equal(next.status, 201);
    const before = lstatSync(f.socketPath); const metadata = JSON.parse(readFileSync(f.metadataPath, 'utf8'));
    assert.equal(metadata.owner.socket_ino, before.ino); assert.equal(metadata.owner.pid, first.child.pid);
    assert.equal(readFileSync(f.metadataPath, 'utf8').includes(f.grant), false);
    await killed(first.child); assert.equal(lstatSync(f.socketPath).ino, before.ino);
    const second = await f.start(); assert.deepEqual(second.created, first.created);
    const recovered = (await f.manager('claim')).body.execution as Execution;
    assert.deepEqual(recovered.claim, execution.claim); assert.deepEqual(recovered.identity, owned);
    assert.equal(recovered.session.job_status, 'leased'); assert.equal(recovered.session.id, first.created.session.id);
    const rebound = JSON.parse(readFileSync(f.metadataPath, 'utf8'));
    assert.equal(rebound.owner.pid, second.child.pid); assert.equal(rebound.owner.socket_ino, lstatSync(f.socketPath).ino);
    const stopped = await second.browser(`/api/manual-sessions/${recovered.session.id}/stop`, { request_id: randomUUID(), expected_version: recovered.session.version }); assert.equal(stopped.status, 200);
    const proof = { claim: recovered.claim, request_id: randomUUID(), expected_version: stopped.body.session.version,
      attestation: { state: 'stopped', identity: owned, checked_at: new Date().toISOString(), resource_clear: true, retired: false } };
    const foreign = { ...proof, attestation: { ...proof.attestation, identity: { ...owned, container_id: 'f'.repeat(64) } } };
    assert.equal((await f.manager('stopped', foreign)).status, 409);
    assert.equal((await f.manager('claim')).body.execution.session.id, recovered.session.id);
    assert.equal((await f.manager('stopped', proof)).status, 200);
    assert.equal((await f.manager('claim')).body.execution.session.id, next.body.session.id);
  } finally { await f.cleanup(); }
});

test('recovery rejects wrong grant, manager, tampered metadata, live owner and foreign replacement without releasing held Job', { timeout: 15_000 }, async () => {
  const f = fixture();
  try {
    const first = await f.start(); const execution = (await f.manager('claim')).body.execution as Execution;
    const options = { socketPath: f.socketPath, grant: f.grant, managerId: f.managerId };
    const store = new TaskStore(f.path, { manualSessions: { profiles: [f.profile] } });
    try {
      await assert.rejects(listenManualSessionManager(store, options));
      assert.equal(store.manualSessions!.get(execution.session.id).job_status, 'leased');
      await killed(first.child); const oldSocket = lstatSync(f.socketPath); const original = readFileSync(f.metadataPath);
      for (const variant of [{ ...options, grant: '0'.repeat(64) }, { ...options, managerId: randomUUID() }]) {
        await assert.rejects(listenManualSessionManager(store, variant)); assert.equal(lstatSync(f.socketPath).ino, oldSocket.ino);
      }
      const record = JSON.parse(original.toString()); record.owner.socket_ino++;
      writeFileSync(f.metadataPath, JSON.stringify(record)); await assert.rejects(listenManualSessionManager(store, options));
      assert.equal(lstatSync(f.socketPath).ino, oldSocket.ino); writeFileSync(f.metadataPath, original);
      const live = JSON.parse(original.toString()); live.owner.pid = process.pid;
      const processStat = readFileSync('/proc/self/stat', 'utf8'); live.owner.start_ticks = processStat.slice(processStat.lastIndexOf(')') + 2).split(' ')[19];
      live.mac = createHmac('sha256', f.grant).update(JSON.stringify(Object.values(live.owner))).digest('hex');
      writeFileSync(f.metadataPath, JSON.stringify(live)); await assert.rejects(listenManualSessionManager(store, options), /still alive/);
      assert.equal(lstatSync(f.socketPath).ino, oldSocket.ino); writeFileSync(f.metadataPath, original);
      const parkedMetadata = join(f.directory, 'parked-owner.json'); assert.equal(dirname(parkedMetadata), f.directory); assert.equal(dirname(f.metadataPath), f.directory); renameSync(f.metadataPath, parkedMetadata);
      await assert.rejects(listenManualSessionManager(store, options), /exact ownership proof/); assert.equal(lstatSync(f.socketPath).ino, oldSocket.ino);
      assert.equal(dirname(parkedMetadata), f.directory); renameSync(parkedMetadata, f.metadataPath);
      chmodSync(f.metadataPath, 0o644); await assert.rejects(listenManualSessionManager(store, options)); chmodSync(f.metadataPath, 0o600);
      // Preserve the exact old owned inode while testing foreign objects at its original name.
      const parked = join(f.directory, 'parked-owned.sock'); assert.equal(dirname(parked), f.directory); assert.equal(lstatSync(f.socketPath).ino, oldSocket.ino); renameSync(f.socketPath, parked);
      writeFileSync(f.socketPath, 'foreign-file', { mode: 0o600 }); const foreignFile = lstatSync(f.socketPath);
      await assert.rejects(listenManualSessionManager(store, options)); assert.equal(lstatSync(f.socketPath).ino, foreignFile.ino); assert.equal(readFileSync(f.socketPath, 'utf8'), 'foreign-file');
      assert.equal(dirname(f.socketPath), f.directory); assert.equal(lstatSync(f.socketPath).ino, foreignFile.ino); unlinkSync(f.socketPath);
      const foreign = createServer(); foreign.listen(f.socketPath); await once(foreign, 'listening'); chmodSync(f.socketPath, 0o600);
      try {
        const foreignSocket = lstatSync(f.socketPath); await assert.rejects(listenManualSessionManager(store, options));
        assert.equal(lstatSync(f.socketPath).ino, foreignSocket.ino); assert.equal(store.manualSessions!.get(execution.session.id).job_status, 'leased');
      } finally { await new Promise<void>(resolve => foreign.close(() => resolve())); }
      symlinkSync(parked, f.socketPath); await assert.rejects(listenManualSessionManager(store, options)); assert.equal(lstatSync(f.socketPath).isSymbolicLink(), true);
      assert.equal(dirname(f.socketPath), f.directory); assert.equal(lstatSync(f.socketPath).isSymbolicLink(), true); unlinkSync(f.socketPath);
      assert.equal(dirname(parked), f.directory); assert.equal(lstatSync(parked).ino, oldSocket.ino); renameSync(parked, f.socketPath);
      const listener = await listenManualSessionManager(store, options);
      try { assert.deepEqual((await f.manager('claim')).body.execution.claim, execution.claim); }
      finally { await listener.close(); }
    } finally { store.close(); }
  } finally { await f.cleanup(); }
});
