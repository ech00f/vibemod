import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { request } from 'node:http';
import { TaskStore } from '../src/store.js';
import { createControlServer } from '../src/server.js';
import type { ManualSessionExecution, ManualSessionProfile, ManualSessionContainerIdentity } from '@vibemod/contracts';
import { temporaryDirectory } from './helpers.js';
export const managerHost = 'vibemod-manager';
export const browserHost = '127.0.0.1:4310';
export function privateRequest(socketPath: string, grant: string | null, path: string, value: unknown = {}, headers: Record<string, string> = {}, method = 'POST'): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(value);
    const req = request({ socketPath, path, method, agent: false, headers: { host: managerHost,
      'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...(grant === null ? {} : { authorization: `Bearer ${grant}` }), ...headers } }, res => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => { try { resolve({ status: res.statusCode!, body: JSON.parse(Buffer.concat(chunks).toString()) }); } catch (error) { reject(error); } });
      res.on('error', reject);
    });
    req.on('error', reject); req.end(body);
  });
}
export function identity(execution: ManualSessionExecution): ManualSessionContainerIdentity {
  return { profile_id: execution.profile.profile_id, target_id: execution.profile.target_id, claim: execution.claim,
    container_id: 'a'.repeat(64), launch_digest: 'b'.repeat(64) };
}
export async function sessionFixture(duration = 300_000) {
  const temp = temporaryDirectory(); const socketDir = mkdtempSync('/tmp/vm-sessions-');
  const socketPath = join(socketDir, 'manager.sock'); const dbPath = join(temp.path, 'control.sqlite');
  const clock = { now: Date.parse('2026-12-07T12:00:00.000Z') };
  const initial = new TaskStore(dbPath);
  const project = initial.createProject({ name: 'Manual runtime' });
  const task = initial.createTask({ project_id: project.id, title: 'Server smoke', request: 'Observe server-only', acceptance_criteria: ['Human reviews evidence'] });
  initial.close();
  const profile: ManualSessionProfile = { profile_id: 'server-dev', project_id: project.id, target_id: 'server-dev-target', label: 'Server dev', map: 'gm_flatgrass', max_duration_ms: duration };
  const grant = randomBytes(32).toString('hex'); const managerId = randomUUID();
  const options = { manualSessions: { profiles: [profile], clock: () => clock.now } };
  let store = new TaskStore(dbPath, options);
  const makeApp = () => createControlServer({ store, manager: { socketPath, grant, managerId } });
  let app = await makeApp(); await app.ready();
  let cookie = String((await app.inject({ url: '/api/session', headers: { host: browserHost } })).headers['set-cookie']).split(';')[0]!;
  const browser = (path: string, method: 'GET' | 'POST' = 'GET', value?: any, extra: Record<string, string> = {}) => app.inject({ url: path, method,
    headers: { host: browserHost, origin: `http://${browserHost}`, cookie, ...extra }, ...(value === undefined ? {} : { payload: value }) });
  const manager = (route: string, value: unknown = {}, headers: Record<string, string> = {}, token: string | null = grant) => privateRequest(socketPath, token, `/manager/v1/${route}`, value, headers);
  async function create(expectedVersion = store.getTask(task.id).version) {
    const input = { request_id: randomUUID(), profile_id: profile.profile_id, expected_version: expectedVersion };
    const response = await browser(`/api/tasks/${task.id}/manual-sessions`, 'POST', input);
    assert.equal(response.statusCode, 201, response.body);
    return { input, ...response.json() };
  }
  async function claim(): Promise<ManualSessionExecution> {
    const response = await manager('claim'); assert.equal(response.status, 200); assert.ok(response.body.execution);
    return response.body.execution as ManualSessionExecution;
  }
  async function report(execution: ManualSessionExecution, patch: Record<string, unknown> = {}, owned: ManualSessionContainerIdentity | null = null): Promise<ManualSessionExecution> {
    const value = { claim: execution.claim, expected_version: execution.session.version, request_id: randomUUID(), identity: owned,
      observation: { state: 'starting', map: profile.map, server_heartbeat_at: null, ready_files: 0, dropped_events: 0, ...patch } };
    const response = await manager('report', value); assert.equal(response.status, 200, JSON.stringify(response.body)); return response.body.execution;
  }
  return { temp, dbPath, socketDir, socketPath, clock, project, task, profile, grant, managerId, options, browser, manager, create, claim, report,
    get store() { return store; }, get app() { return app; }, get cookie() { return cookie; },
    async reopen() { await app.close(); store.close(); store = new TaskStore(dbPath, options); app = await makeApp(); await app.ready();
      cookie = String((await app.inject({ url: '/api/session', headers: { host: browserHost } })).headers['set-cookie']).split(';')[0]!; },
    async close() { await app.close(); store.close(); temp.cleanup();
      assert.equal(dirname(socketDir), '/tmp'); assert.ok(basename(socketDir).startsWith('vm-sessions-')); rmSync(socketDir, { recursive: true, force: true }); },
  };
}
