import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { doctor_exit_code } from '../packages/runtime/dist/index.js';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dataRoot = await mkdtemp(join(tmpdir(), 'vibemod-control-smoke-'));
const listener = createServer();
listener.listen(0, '127.0.0.1');
await once(listener, 'listening');
const port = listener.address().port;
await new Promise((done, reject) => listener.close(error => error ? reject(error) : done()));
const origin = `http://127.0.0.1:${port}`;
let child;
let output = '';
let cookie = '';

async function start() {
  output = '';
  child = spawn(process.execPath, ['apps/control/dist/main.js'], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), VIBEMOD_DATA_DIR: dataRoot, NODE_ENV: 'production' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', chunk => { output = (output + chunk).slice(-8192); });
  child.stderr.on('data', chunk => { output = (output + chunk).slice(-8192); });
  await new Promise((done, reject) => {
    const deadline = setTimeout(() => finish(new Error('Control CLI startup deadline exceeded')), 10000);
    const onData = () => { if (output.includes(`VibeMod control: ${origin}`)) finish(); };
    const onExit = code => finish(new Error(`Control CLI exited before listening (${code}): ${output}`));
    const finish = error => {
      clearTimeout(deadline);
      child.stdout.off('data', onData);
      child.off('exit', onExit);
      child.off('error', finish);
      error ? reject(error) : done();
    };
    child.stdout.on('data', onData);
    child.once('exit', onExit);
    child.once('error', finish);
  });
}

async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  const deadline = setTimeout(() => child.kill('SIGKILL'), 5000);
  child.kill('SIGTERM');
  try { assert.equal((await exited)[0], 0, 'Control must close cleanly on SIGTERM'); }
  finally { clearTimeout(deadline); }
}

async function request(path, body, status = 200) {
  const response = await fetch(`${origin}/api${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { origin, ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const result = await response.json();
  assert.equal(response.status, status, `${path}: ${JSON.stringify(result)}`);
  if (path === '/session') cookie = response.headers.get('set-cookie').split(';')[0];
  return result;
}

try {
  await start();
  assert.equal((await request('/health')).status, 'ok');
  const page = await fetch(origin, { headers: { accept: 'text/html' }, signal: AbortSignal.timeout(10000) });
  assert.equal(page.status, 200);
  const html = await page.text();
  const assetPath = html.match(/<script[^>]+src="([^"]+)"/)?.[1];
  assert.ok(assetPath?.startsWith('/assets/'), 'Built Vite asset must be served');
  const asset = await fetch(`${origin}${assetPath}`, { signal: AbortSignal.timeout(10000) });
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('content-type'), /javascript/);
  assert.equal((await fetch(`${origin}/missing.js`, { signal: AbortSignal.timeout(10000) })).status, 404);

  await request('/session');
  const { project } = await request('/projects', { name: 'Integration smoke' }, 201);
  let { task } = await request('/tasks', { project_id: project.id, title: 'Durable task', request: 'Verify integrated HTTP lifecycle', acceptance_criteria: ['Persists after restart'] }, 201);
  ({ task } = await request(`/tasks/${task.id}/messages`, { content: 'Persist this message', expected_version: task.version }, 201));
  const stale = await request(`/tasks/${task.id}/actions`, { action: 'queue', expected_version: 1 }, 409);
  assert.equal(stale.error.code, 'VERSION_CONFLICT');
  const act = async (action, expectedStatus) => {
    ({ task } = await request(`/tasks/${task.id}/actions`, { action, expected_version: task.version }));
    assert.equal(task.status, expectedStatus);
  };
  await act('pause', 'paused');
  await act('resume', 'draft');
  await act('clarify', 'clarifying');
  await act('queue', 'queued');
  await act('pause', 'paused');
  const version = task.version;
  await stop();
  await start();
  await request(`/tasks/${task.id}`, undefined, 401);
  await request('/session');
  const detail = await request(`/tasks/${task.id}`);
  assert.equal(detail.task.version, version);
  assert.equal(detail.task.status, 'paused');
  assert.equal(detail.messages[0].content, 'Persist this message');
  for (const key of ['intents', 'runs', 'reviews']) assert.deepEqual(detail[key], []);
  await act('resume', 'queued');
  assert.equal((await request(`/tasks/${task.id}`)).task.status, 'queued');
  const diagnostics = await request('/runtime/diagnostics');
  assert.ok(['host', 'container'].includes(diagnostics.execution_context));
  assert.equal(diagnostics.checks.find(check => check.id === 'game_readiness')?.status, 'unknown');
  assert.equal(diagnostics.checks.find(check => check.id === 'graphics_context')?.status, 'unknown');
  const doctor = spawnSync('pnpm', ['--silent', 'run', 'doctor'], { cwd: root, encoding: 'utf8', timeout: 15000, maxBuffer: 65536 });
  assert.equal(doctor.error, undefined);
  const report = JSON.parse(doctor.stdout);
  assert.deepEqual(Object.keys(report).sort(), ['checks', 'collected_at', 'execution_context', 'system']);
  assert.equal(report.checks.find(check => check.id === 'game_readiness')?.status, 'unknown');
  assert.equal(doctor.status, doctor_exit_code(report));
  console.log(`PASS built control/static assets; project/task/message/CAS; pause/resume/restart persistence; linked runtime (${diagnostics.execution_context}); root doctor JSON/exit ${doctor.status}; clean SIGTERM`);
} finally {
  try { await stop(); }
  finally {
    const target = resolve(dataRoot);
    assert.equal(dirname(target), resolve(tmpdir()));
    assert.ok(basename(target).startsWith('vibemod-control-smoke-'));
    await rm(target, { recursive: true, force: true });
  }
}
