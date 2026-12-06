import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { createControlServer } from '../src/server.js';
import { collect_diagnostics } from '@vibemod/runtime';
import type { ControlServerOptions } from '../src/server.js';
import type { Project, RuntimeDiagnostics, Task } from '@vibemod/contracts';
import { temporaryDirectory } from './helpers.js';
const host = '127.0.0.1:4310';
const origin = `http://${host}`;
async function fixture(options: ControlServerOptions = {}) {
  const app = await createControlServer({ databasePath: ':memory:', ...options });
  await app.ready();
  const response = await app.inject({ url: '/api/session', headers: { host } });
  const cookie = String(response.headers['set-cookie']).split(';')[0]!;
  return { app, headers: { host, origin, cookie } };
}

test('health and bootstrap enforce Host, Origin and session without permissive CORS', { timeout: 10000 }, async () => {
  const { app, headers } = await fixture();
  try {
    const health = await app.inject({ url: '/api/health', headers: { host } });
    assert.deepEqual(health.json(), { status: 'ok', version: '0.1.0' });
    assert.equal((await app.inject({ url: '/api/projects', headers: { host } })).statusCode, 401);
    const session = await app.inject({ url: '/api/session', headers: { host } });
    assert.match(String(session.headers['set-cookie']), /HttpOnly; SameSite=Strict/);
    assert.equal(session.headers['access-control-allow-origin'], undefined);
    assert.equal((await app.inject({ url: '/api/session', headers: { host: 'evil.test:4310' } })).statusCode, 403);
    assert.equal((await app.inject({ url: '/api/session', headers: { host, origin: 'https://evil.test' } })).statusCode, 403);
    assert.equal((await app.inject({ url: '/api/session', headers: { host, 'sec-fetch-site': 'cross-site' } })).statusCode, 403);
    assert.equal((await app.inject({ method: 'POST', url: '/api/projects', headers: { host, cookie: headers.cookie }, payload: { name: 'No Origin' } })).statusCode, 403);
    assert.equal((await app.inject({ method: 'POST', url: '/api/projects', headers: { ...headers, origin: 'null' }, payload: { name: 'Bad' } })).statusCode, 403);
    assert.equal((await app.inject({ method: 'POST', url: '/api/projects', headers: { ...headers, origin: 'http://localhost:4311' }, payload: { name: 'Dev forbidden' } })).statusCode, 403);
    const unauthorized = await app.inject({ url: '/api/projects', headers: { host, cookie: 'vibemod_session=' + 'a'.repeat(64) } });
    assert.equal(unauthorized.statusCode, 401);
    assert.equal(unauthorized.json().error.code, 'SESSION_REQUIRED');
    const options = await app.inject({ method: 'OPTIONS', url: '/api/projects', headers: { host, origin: 'https://evil.test' } });
    assert.equal(options.statusCode, 403);
    assert.equal(options.headers['access-control-allow-origin'], undefined);
  } finally { await app.close(); }
});

test('HTTP project/task/message/actions preserve JSON contract and return validation, 404 and stale409 errors', { timeout: 10000 }, async () => {
  const { app, headers } = await fixture();
  try {
    const projectResponse = await app.inject({ method: 'POST', url: '/api/projects', headers, payload: { name: 'Sandbox' } });
    assert.equal(projectResponse.statusCode, 201);
    const project = projectResponse.json<{ project: Project }>().project;
    const created = await app.inject({ method: 'POST', url: '/api/tasks', headers, payload: { project_id: project.id, title: 'HUD', request: 'Bar', acceptance_criteria: ['Visible'] } });
    assert.equal(created.statusCode, 201);
    const task = created.json<{ task: Task }>().task;
    assert.equal(task.status, 'draft'); assert.equal(task.version, 1);
    assert.deepEqual(task.budget, { token_limit: 100000, wall_time_seconds: 3600, max_parallel_agents: 1 });
    const base = `/api/tasks/${task.id}`;
    const spoof = await app.inject({ method: 'POST', url: `${base}/messages`, headers, payload: { content: 'System', role: 'system', expected_version: 1 } });
    assert.equal(spoof.statusCode, 400);
    const message = await app.inject({ method: 'POST', url: `${base}/messages`, headers, payload: { content: 'Blue', expected_version: 1 } });
    assert.equal(message.statusCode, 201); assert.equal(message.json().message.role, 'user');
    const stale = await app.inject({ method: 'POST', url: `${base}/actions`, headers, payload: { action: 'queue', expected_version: 1 } });
    assert.equal(stale.statusCode, 409); assert.equal(stale.json().error.code, 'VERSION_CONFLICT');
    const queued = await app.inject({ method: 'POST', url: `${base}/actions`, headers, payload: { action: 'queue', expected_version: 2 } });
    assert.equal(queued.json().task.status, 'queued');
    assert.equal((await app.inject({ method: 'POST', url: `${base}/actions`, headers, payload: { action: 'completed', expected_version: 3 } })).statusCode, 400);
    assert.equal((await app.inject({ method: 'POST', url: `${base}/actions`, headers, payload: { action: 'resume', expected_version: 3 } })).statusCode, 409);
    const detail = (await app.inject({ url: base, headers })).json();
    assert.equal(detail.messages.length, 1); assert.deepEqual(detail.runs, []); assert.deepEqual(detail.reviews, []); assert.deepEqual(detail.intents, []);
    const events = (await app.inject({ url: `${base}/events?after=0&limit=1`, headers })).json().events;
    assert.equal(events.length, 1); assert.equal(events[0].task_id, task.id);
    assert.equal((await app.inject({ url: `/api/tasks?project_id=${project.id}&limit=101`, headers })).statusCode, 400);
    assert.equal((await app.inject({ url: `/api/tasks/${randomUUID()}`, headers })).statusCode, 404);
    assert.equal((await app.inject({ url: '/api/tasks/not-a-uuid', headers })).statusCode, 400);
    assert.equal((await app.inject({ url: '/api/unknown', headers })).statusCode, 404);
    const malformed = await app.inject({ method: 'POST', url: '/api/projects', headers: { ...headers, 'content-type': 'application/json' }, payload: '{' });
    assert.equal(malformed.statusCode, 400); assert.equal(typeof malformed.json().error.message, 'string');
    const oversized = await app.inject({ method: 'POST', url: '/api/projects', headers, payload: { name: 'x'.repeat(70000) } });
    assert.equal(oversized.statusCode, 413); assert.equal(oversized.json().error.code, 'BODY_TOO_LARGE');
    const type = await app.inject({ method: 'POST', url: '/api/projects', headers: { ...headers, 'content-type': 'text/plain' }, payload: 'hello' });
    assert.equal(type.statusCode, 400);
  } finally { await app.close(); }
});

test('dev Origin is explicit; diagnostics cache coalesces and retries after failure', { timeout: 10000 }, async () => {
  let count = 0;
  const report: RuntimeDiagnostics = { collected_at: new Date().toISOString(), execution_context: 'host', system: { platform: 'linux', arch: 'x64', cpu_count: 1, memory_total_bytes: 1 }, checks: [{ id: 'game', status: 'unknown', summary: 'No live game check' }] };
  const { app, headers } = await fixture({ dev: true, collectDiagnostics: async () => { count += 1; if (count === 1) throw new Error('Fixture failure'); return report; } });
  try {
    const project = await app.inject({ method: 'POST', url: '/api/projects', headers: { ...headers, origin: 'http://localhost:4311' }, payload: { name: 'Dev' } });
    assert.equal(project.statusCode, 201);
    assert.equal((await app.inject({ url: '/api/runtime/diagnostics', headers })).statusCode, 500);
    const responses = await Promise.all(Array.from({ length: 3 }, () => app.inject({ url: '/api/runtime/diagnostics', headers })));
    assert.ok(responses.every(response => response.statusCode === 200));
    assert.deepEqual(responses[0]!.json(), report); assert.equal(count, 2);
  } finally { await app.close(); }
});

test('direct project lookup restores selections beyond the first bounded page and validates IDs', { timeout: 10000 }, async () => {
  const { app, headers } = await fixture();
  try {
    const projects: Project[] = [];
    for (let index = 0; index < 101; index++) {
      const response = await app.inject({ method: 'POST', url: '/api/projects', headers, payload: { name: `Project ${index}` } });
      projects.push(response.json<{ project: Project }>().project);
    }
    projects.sort((a, b) => a.id.localeCompare(b.id));
    const selected = projects.at(-1)!;
    const page = (await app.inject({ url: '/api/projects?limit=100', headers })).json<{ projects: Project[] }>().projects;
    assert.equal(page.length, 100);
    assert.ok(!page.some(project => project.id === selected.id));
    const response = await app.inject({ url: `/api/projects/${selected.id}`, headers });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().project, selected);
    const next = (await app.inject({ url: `/api/projects?limit=100&cursor=${page.at(-1)!.id}`, headers })).json().projects;
    assert.deepEqual(next, [selected]);
    assert.equal((await app.inject({ url: '/api/projects/not-a-uuid', headers })).statusCode, 400);
    assert.equal((await app.inject({ url: `/api/projects/${randomUUID()}`, headers })).statusCode, 404);
  } finally { await app.close(); }
});

test('integrated runtime collector reaches HTTP without promoting container prerequisites to game readiness', { timeout: 10000 }, async () => {
  const missing = async (): Promise<never> => { throw Object.assign(new Error('Absent fixture'), { code: 'ENOENT' }); };
  const report = await collect_diagnostics({
    env: { VIBEMOD_EXECUTION_CONTEXT: 'container' }, home: '/fixture',
    now: () => new Date('2026-12-06T22:00:00.000Z'),
    system: { platform: 'linux', arch: 'x64', cpu_count: 1, memory_total_bytes: 1024 },
    fs: { stat: missing, realpath: missing, read: missing, list: missing, disk: async () => ({ available_bytes: 2 ** 31, total_bytes: 2 ** 32 }) },
    runner: async () => ({ exit_code: null, stdout: '', stderr: '', error_code: 'ENOENT' }),
  });
  const { app, headers } = await fixture({ collectDiagnostics: async () => report });
  try {
    const response = await app.inject({ url: '/api/runtime/diagnostics', headers });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), report);
    const diagnostics = response.json<RuntimeDiagnostics>();
    assert.equal(diagnostics.execution_context, 'container');
    assert.equal(diagnostics.checks.find(check => check.id === 'docker_cli')?.status, 'missing');
    for (const id of ['docker_daemon', 'graphics_context', 'game_readiness']) assert.equal(diagnostics.checks.find(check => check.id === id)?.status, 'unknown');
  } finally { await app.close(); }
});

test('built web is served with SPA navigation fallback while unknown API and assets stay errors', { timeout: 10000 }, async () => {
  const temp = temporaryDirectory();
  writeFileSync(join(temp.path, 'index.html'), '<!doctype html><div>VibeMod fixture</div>');
  writeFileSync(join(temp.path, 'app.js'), 'console.log("fixture")');
  const { app, headers } = await fixture({ webRoot: temp.path });
  try {
    const page = await app.inject({ url: '/projects/one', headers: { host, accept: 'text/html' } });
    assert.equal(page.statusCode, 200); assert.match(page.body, /VibeMod fixture/);
    const asset = await app.inject({ url: '/app.js', headers: { host } });
    assert.equal(asset.statusCode, 200); assert.match(String(asset.headers['content-type']), /javascript/);
    const api = await app.inject({ url: '/api/not-real', headers: { ...headers, accept: 'text/html' } });
    assert.equal(api.statusCode, 404); assert.equal(api.json().error.code, 'NOT_FOUND');
    assert.equal((await app.inject({ url: '/missing.js', headers: { host, accept: 'text/html' } })).statusCode, 404);
  } finally { await app.close(); temp.cleanup(); }
});
