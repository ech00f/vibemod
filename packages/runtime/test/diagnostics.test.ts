import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collect_diagnostics, collectDiagnostics, doctor_exit_code, parse_keyvalues, run_command } from '../src/index.js';
import type { CommandRunner, CommandSpec, DiagnosticsOptions, FileSystem } from '../src/index.js';

const missing = () => Object.assign(new Error('missing'), { code: 'ENOENT' });
function fixture() {
  const files = new Map<string, string>([['/proc/1/cgroup', '0::/user.slice']]);
  const dirs = new Map<string, string[]>([['/dev/dri', ['renderD128']], ['/h/.local/share/Steam', []], ['/h/.local/share/Steam/steamapps/common/GarrysMod', ['gmod.exe']], ['/h/.local/share/Steam/steamapps/common/GarrysModDS', []]]);
  const sockets = new Set(['/var/run/docker.sock', '/tmp/.X11-unix/X1']);
  const devices = new Set(['/dev/dri/renderD128']);
  const reads: string[] = [];
  const calls: CommandSpec[] = [];
  const io: FileSystem = {
    async stat(p) { if (files.has(p)) return { kind: 'file' }; if (dirs.has(p)) return { kind: 'directory' }; if (sockets.has(p)) return { kind: 'socket' }; if (devices.has(p)) return { kind: 'device' }; throw missing(); },
    async realpath(p) { return p; },
    async read(p, max) { reads.push(p); const text = files.get(p); if (text === undefined) throw missing(); const bytes = new TextEncoder().encode(text); assert.ok(bytes.byteLength <= max); return bytes; },
    async list(p, limit) { const value = dirs.get(p); if (!value) throw missing(); return value.slice(0, limit); },
    async disk() { return { available_bytes: 10 * 1024 ** 3, total_bytes: 100 * 1024 ** 3 }; },
  };
  let runner: CommandRunner = async (spec) => { calls.push(spec); return { exit_code: 0, stdout: spec.argv[0] === '--version' ? 'Docker version 29.9.0' : '5.1.1', stderr: '' }; };
  const options = (): DiagnosticsOptions => ({ fs: io, runner, home: '/h', env: { DISPLAY: ':1' }, system: { platform: 'linux', arch: 'x64', cpu_count: 12, memory_total_bytes: 16 * 1024 ** 3 }, now: () => new Date('2026-12-06T22:00:00Z') });
  return { files, dirs, sockets, devices, reads, calls, io, options, set_runner(value: CommandRunner) { runner = value; } };
}
const check = (result: Awaited<ReturnType<typeof collect_diagnostics>>, id: string) => { const item = result.checks.find((item) => item.id === id); assert.ok(item, id); return item; };

test('frozen shape, fixed argv, bounded deadlines, and alias', async () => {
  const f = fixture();
  const result = await collect_diagnostics(f.options());
  assert.equal(collectDiagnostics, collect_diagnostics);
  assert.deepEqual(Object.keys(result).sort(), ['checks', 'collected_at', 'execution_context', 'system']);
  assert.equal(result.collected_at, '2026-12-06T22:00:00.000Z');
  assert.equal(result.execution_context, 'host');
  assert.deepEqual(f.calls.map((call) => call.argv), [['--version'], ['compose', 'version', '--short'], ['--host', 'unix:///var/run/docker.sock', 'version', '--format', '{{.Server.Version}}']]);
  for (const call of f.calls) { assert.equal(call.executable, 'docker'); assert.ok(call.timeout_ms <= 1500); assert.equal(call.max_output_bytes, 4096); }
  assert.equal(check(result, 'graphics_context').status, 'unknown');
  assert.equal(check(result, 'game_readiness').status, 'unknown');
  assert.equal(doctor_exit_code(result), 1);
});

test('missing docker is missing and does not query a daemon', async () => {
  const f = fixture();
  const calls: CommandSpec[] = [];
  f.set_runner(async (spec) => { calls.push(spec); return { exit_code: null, stdout: '', stderr: '', error_code: 'ENOENT' }; });
  const result = await collect_diagnostics(f.options());
  assert.equal(check(result, 'docker_cli').status, 'missing');
  assert.equal(check(result, 'docker_compose').status, 'missing');
  assert.equal(check(result, 'docker_daemon').status, 'missing');
  assert.equal(calls.length, 2);
});

test('daemon timeout is an error and sensitive command stderr is never returned', async () => {
  const f = fixture();
  f.set_runner(async (spec) => spec.argv[0] === '--host' ? { exit_code: null, stdout: '', stderr: 'secret-session-token', timed_out: true } : { exit_code: 0, stdout: '29.9.0', stderr: '' });
  const result = await collect_diagnostics(f.options());
  assert.equal(check(result, 'docker_daemon').status, 'error');
  assert.match(check(result, 'docker_daemon').details?.[0] ?? '', /Deadline/);
  assert.ok(!JSON.stringify(result).includes('secret-session-token'));
});

test('control container has unknown host daemon without socket and no fake graphics', async () => {
  const f = fixture();
  f.files.set('/.dockerenv', ''); f.sockets.clear(); f.devices.clear();
  const result = await collect_diagnostics({ ...f.options(), env: { DISPLAY: ':1', WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR: '/run/user/1000' } });
  assert.equal(result.execution_context, 'container');
  assert.equal(check(result, 'docker_socket').status, 'missing');
  assert.equal(check(result, 'docker_daemon').status, 'unknown');
  assert.equal(check(result, 'drm').status, 'missing');
  assert.equal(check(result, 'display').status, 'unknown');
  assert.equal(doctor_exit_code(result), 2);
  assert.equal(f.calls.length, 2);
});

test('missing display env does not pass merely because an X socket exists', async () => {
  const f = fixture();
  assert.equal(check(await collect_diagnostics({ ...f.options(), env: {} }), 'display').status, 'missing');
});

test('libraryfolders discovers external app4000, omits credentials and distinguishes partial4020', async () => {
  const f = fixture();
  f.files.set('/h/.local/share/Steam/steamapps/libraryfolders.vdf', '"libraryfolders" { "0" { "path" "/h/.local/share/Steam" } "1" { "path" "/games" } }');
  f.files.set('/games/steamapps/appmanifest_4000.acf', '"AppState" { "appid" "4000" "installdir" "GarrysMod" "StateFlags" "4" "buildid" "27128702" "LastOwner" "not-for-output" }');
  f.dirs.set('/games/steamapps/common/GarrysMod', ['gmod.exe']);
  f.files.set('/games/steamapps/common/GarrysMod/gmod.exe', 'MZ');
  f.files.set('/h/.local/share/Steam/steamapps/appmanifest_4020.acf', '"AppState" { "appid" "4020" "installdir" "GarrysModDS" "StateFlags" "6" "buildid" "23150012" }');
  const result = await collect_diagnostics(f.options());
  assert.equal(check(result, 'steam_app_4000').status, 'ready');
  assert.equal(check(result, 'native_launcher_4000').status, 'missing');
  assert.equal(check(result, 'steam_app_4020').status, 'unknown');
  assert.ok(check(result, 'steam_app_4000').details?.some((line) => line.includes('/games/')));
  assert.ok(!JSON.stringify(result).includes('not-for-output'));
  assert.ok(f.reads.every((p) => p === '/proc/1/cgroup' || /\/(?:libraryfolders\.vdf|appmanifest_(?:4000|4020)\.acf)$/.test(p)));
});

test('untrusted manifest traversal and identity mismatch never inspect external directories', async () => {
  const f = fixture();
  f.files.set('/h/.local/share/Steam/steamapps/appmanifest_4000.acf', '"AppState" { "appid" "4000" "installdir" "../../config" "StateFlags" "4" }');
  const result = await collect_diagnostics(f.options());
  assert.equal(check(result, 'steam_app_4000').status, 'unknown');
  assert.ok(check(result, 'steam_app_4000').details?.some((line) => line.includes('Invalid')));
});

test('permission errors differ from absence, unreadable library metadata makes games unknown', async () => {
  const f = fixture();
  const original = f.io.read;
  f.io.read = async (p, max) => { if (p.endsWith('libraryfolders.vdf')) throw Object.assign(new Error('denied'), { code: 'EACCES' }); return original(p, max); };
  const original_stat = f.io.stat;
  f.io.stat = async (p) => { if (p === '/var/run/docker.sock') throw Object.assign(new Error('denied'), { code: 'EACCES' }); return original_stat(p); };
  const result = await collect_diagnostics(f.options());
  assert.equal(check(result, 'docker_socket').status, 'error');
  assert.equal(check(result, 'steam_app_4000').status, 'unknown');
});

test('cgroup and explicit container marker prevent host claims', async () => {
  const f = fixture(); f.files.set('/proc/1/cgroup', '0::/docker/abcdef');
  assert.equal((await collect_diagnostics(f.options())).execution_context, 'container');
  f.files.set('/proc/1/cgroup', '0::/');
  assert.equal((await collect_diagnostics({ ...f.options(), env: { VIBEMOD_EXECUTION_CONTEXT: 'container' } })).execution_context, 'container');
});

test('KeyValues handles escaped library paths and old format, rejects unclosed objects', () => {
  const parsed = parse_keyvalues('"libraryfolders" { "1" "C:\\\\Steam" "2" { "path" "/games with spaces" } }');
  assert.ok(parsed.libraryfolders);
  assert.throws(() => parse_keyvalues('"a" { "b" "c"'));
});

test('doctor cannot accept unknown launcher/context evidence as a pass', async () => {
  const f = fixture();
  const result = await collect_diagnostics(f.options());
  for (const item of result.checks) if (!['graphics_context', 'game_readiness'].includes(item.id)) item.status = 'ready';
  assert.equal(doctor_exit_code(result), 0);
  check(result, 'native_launcher_4000').status = 'unknown';
  assert.equal(doctor_exit_code(result), 2);
  check(result, 'native_launcher_4000').status = 'missing';
  assert.equal(doctor_exit_code(result), 1);
});

test('missing DRM directory and permission denial remain distinct', async () => {
  const f = fixture(); f.dirs.delete('/dev/dri');
  assert.equal(check(await collect_diagnostics(f.options()), 'drm').status, 'missing');
  const original = f.io.list;
  f.io.list = async (p, max) => { if (p === '/dev/dri') throw Object.assign(new Error('denied'), { code: 'EACCES' }); return original(p, max); };
  assert.equal(check(await collect_diagnostics(f.options()), 'drm').status, 'error');
});

test('real command adapter bounds combined output and kills a deadline process', async () => {
  const output = await run_command({ executable: process.execPath, argv: ['-e', 'process.stdout.write("x".repeat(65536))'], max_output_bytes: 128, timeout_ms: 1000 });
  assert.equal(output.truncated, true); assert.ok(Buffer.byteLength(output.stdout) + Buffer.byteLength(output.stderr) <= 128);
  const timeout = await run_command({ executable: process.execPath, argv: ['-e', 'setInterval(()=>{},10000)'], max_output_bytes: 128, timeout_ms: 50 });
  assert.equal(timeout.timed_out, true);
});
