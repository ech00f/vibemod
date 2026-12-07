import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

const image = process.env.VIBEMOD_SMOKE_IMAGE || 'vibemod-control:integration';
const name = `vibemod-integration-smoke-${randomUUID().slice(0, 8)}`;
const volume = `${name}-data`;
const label = 'vibemod.verification=control-integration';
const listener = createServer();
listener.listen(0, '127.0.0.1');
await once(listener, 'listening');
const port = listener.address().port;
await new Promise((done, reject) => listener.close(error => error ? reject(error) : done()));
const origin = `http://127.0.0.1:${port}`;
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024 }).trim();
let cookie = '';
let created = false;
let volumeCreated = false;

async function ready() {
  for (let attempt = 0; attempt < 50; attempt++) {
    try { if ((await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(1000) })).status === 200) return; } catch { /* Container is still booting. */ }
    await delay(100);
  }
  throw new Error(`Container did not become healthy: ${docker('logs', '--tail', '20', name)}`);
}
async function request(path, body, status = 200) {
  const response = await fetch(`${origin}/api${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { origin, ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000),
  });
  const result = await response.json();
  assert.equal(response.status, status, `${path}: ${JSON.stringify(result)}`);
  if (path === '/session') cookie = response.headers.get('set-cookie').split(';')[0];
  return result;
}
try {
  docker('volume', 'create', '--label', label, volume);
  volumeCreated = true;
  docker('create', '--name', name, '--label', label, '--init',
    '--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=64m', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges:true', '--pids-limit', '128', '--memory', '512m', '--memory-swap', '512m', '--cpus', '1',
    '--log-driver', 'local', '--log-opt', 'max-size=1m', '--log-opt', 'max-file=1', '--log-opt', 'compress=false',
    '--mount', `type=volume,source=${volume},target=/app/.vibemod`,
    '--env', `PORT=${port}`, '--publish', `127.0.0.1:${port}:${port}`, image);
  created = true;
  docker('start', name);
  const bindings = JSON.parse(docker('inspect', '--format', '{{json .NetworkSettings.Ports}}', name));
  const binding = bindings[`${port}/tcp`]?.[0];
  assert.equal(binding?.HostIp, '127.0.0.1');
  assert.equal(binding.HostPort, String(port));
  console.log(JSON.stringify({ image, imageId: docker('inspect', '--format', '{{.Image}}', name), name, volume, origin }));
  await ready();
  const nodeVersion = docker('exec', name, 'node', '--version');
  assert.match(nodeVersion, /^v24\./);
  assert.equal(docker('exec', name, 'id', '-u'), '1000');
  assert.equal(docker('inspect', '--format', '{{.HostConfig.ReadonlyRootfs}}', name), 'true');
  assert.equal((await fetch(origin, { headers: { accept: 'text/html' } })).status, 200);
  await request('/session');
  const { project } = await request('/projects', { name: 'Docker integration' }, 201);
  let { task } = await request('/tasks', { project_id: project.id, title: 'Persistent container Task', request: 'Verify SQLite volume', acceptance_criteria: ['Survives restart'] }, 201);
  ({ task } = await request(`/tasks/${task.id}/messages`, { content: 'Persistent Docker message', expected_version: task.version }, 201));
  ({ task } = await request(`/tasks/${task.id}/actions`, { action: 'pause', expected_version: task.version }));
  assert.equal(task.status, 'paused');
  const diagnostics = await request('/runtime/diagnostics');
  assert.equal(diagnostics.execution_context, 'container');
  for (const id of ['docker_cli', 'docker_socket', 'drm', 'display', 'steam']) assert.equal(diagnostics.checks.find(check => check.id === id)?.status, 'missing');
  for (const id of ['docker_daemon', 'graphics_context', 'game_readiness']) assert.equal(diagnostics.checks.find(check => check.id === id)?.status, 'unknown');
  docker('restart', name);
  await ready();
  await request(`/tasks/${task.id}`, undefined, 401);
  await request('/session');
  const detail = await request(`/tasks/${task.id}`);
  assert.equal(detail.task.version, task.version);
  assert.equal(detail.task.status, 'paused');
  assert.equal(detail.messages[0].content, 'Persistent Docker message');
  const resumed = await request(`/tasks/${task.id}/actions`, { action: 'resume', expected_version: task.version });
  assert.equal(resumed.task.status, 'draft');
  console.log(`PASS Docker ${nodeVersion}: nonroot/read-only control, web, runtime symlink/dist, container-only diagnostics, SQLite volume restart, new session and saved pause history`);
} finally {
  if (created) {
    assert.equal(docker('inspect', '--format', '{{index .Config.Labels "vibemod.verification"}}', name), 'control-integration');
    docker('rm', '--force', name);
  }
  if (volumeCreated) {
    assert.equal(docker('volume', 'inspect', '--format', '{{index .Labels "vibemod.verification"}}', volume), 'control-integration');
    docker('volume', 'rm', volume);
  }
}
