import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import path from 'node:path';
import type { RuntimeDiagnostics } from '@vibemod/contracts';

export type { RuntimeDiagnostics } from '@vibemod/contracts';
export type RuntimeCheck = RuntimeDiagnostics['checks'][number];
export interface FileInfo { kind: 'file' | 'directory' | 'socket' | 'device' | 'other' }
export interface FileSystem {
  stat(file: string): Promise<FileInfo>;
  realpath(file: string): Promise<string>;
  read(file: string, max_bytes: number): Promise<Uint8Array>;
  list(directory: string, limit: number): Promise<string[]>;
  disk(directory: string): Promise<{ available_bytes: number; total_bytes: number }>;
}
export interface CommandResult {
  exit_code: number | null;
  stdout: string;
  stderr: string;
  timed_out?: boolean;
  truncated?: boolean;
  error_code?: string;
}
export interface CommandSpec { executable: string; argv: readonly string[]; timeout_ms: number; max_output_bytes: number }
export type CommandRunner = (spec: CommandSpec) => Promise<CommandResult>;
export interface DiagnosticsOptions {
  fs?: FileSystem;
  runner?: CommandRunner;
  env?: Readonly<Record<string, string | undefined>>;
  home?: string;
  system?: RuntimeDiagnostics['system'];
  now?: () => Date;
}
const OUTPUT_LIMIT = 4096;
const FILE_LIMIT = 256 * 1024;
const DIRECTORY_LIMIT = 128;
const PROBE_TIMEOUT = 1500;
const decoder = new TextDecoder();
const clean = (value: string) => value.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 500);
const code = (error: unknown): string => typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : 'UNKNOWN';
const absent = (error: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes(code(error));

export const node_filesystem: FileSystem = {
  async stat(file) {
    const s = await fs.stat(file);
    return { kind: s.isDirectory() ? 'directory' : s.isFile() ? 'file' : s.isSocket() ? 'socket' : s.isCharacterDevice() ? 'device' : 'other' };
  },
  realpath: fs.realpath,
  async read(file, max_bytes) {
    const handle = await fs.open(file, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      if (!(await handle.stat()).isFile()) throw Object.assign(new Error('Not a regular file'), { code: 'EINVAL' });
      const buffer = Buffer.alloc(max_bytes + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead > max_bytes) throw Object.assign(new Error('File exceeds diagnostic limit'), { code: 'E2BIG' });
      return buffer.subarray(0, bytesRead);
    } finally { await handle.close(); }
  },
  async list(directory, limit) {
    const handle = await fs.opendir(directory);
    const entries: string[] = [];
    try {
      while (entries.length < limit) {
        const entry = await handle.read();
        if (!entry) break;
        entries.push(entry.name);
      }
    } finally { await handle.close(); }
    return entries;
  },
  async disk(directory) {
    const s = await fs.statfs(directory, { bigint: true });
    return { available_bytes: Number(s.bavail * s.bsize), total_bytes: Number(s.blocks * s.bsize) };
  },
};

// No shell, inherited stdin or command text; one shared output budget and a hard kill deadline.
export const run_command: CommandRunner = (spec) => new Promise((resolve) => {
  const chunks: { stdout: Buffer[]; stderr: Buffer[] } = { stdout: [], stderr: [] };
  let used = 0;
  let timed_out = false;
  let truncated = false;
  let settled = false;
  let error_code: string | undefined;
  const child = spawn(spec.executable, [...spec.argv], {
    shell: false, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'C', LC_ALL: 'C' },
  });
  const finish = (exit_code: number | null) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    const result: CommandResult = { exit_code, stdout: Buffer.concat(chunks.stdout).toString('utf8'), stderr: Buffer.concat(chunks.stderr).toString('utf8'), timed_out, truncated };
    if (error_code) result.error_code = error_code;
    resolve(result);
  };
  const timer = setTimeout(() => { timed_out = true; child.kill('SIGKILL'); finish(null); }, spec.timeout_ms);
  for (const stream of ['stdout', 'stderr'] as const) {
    child[stream]?.on('data', (data: Buffer) => {
      const remaining = Math.max(0, spec.max_output_bytes - used);
      if (remaining) chunks[stream].push(data.subarray(0, remaining));
      used += Math.min(data.length, remaining);
      if (data.length > remaining) { truncated = true; child.kill('SIGKILL'); finish(null); }
    });
  }
  child.on('error', (error) => { error_code = code(error); finish(null); });
  child.on('close', finish);
});

function command_status(result: CommandResult): RuntimeCheck['status'] {
  if (result.error_code === 'ENOENT') return 'missing';
  if (result.timed_out || result.truncated || result.error_code || result.exit_code !== 0) return 'error';
  return 'ready';
}
function command_details(result: CommandResult): string[] {
  // Do not return raw stderr: Docker errors may include endpoint credentials or configuration paths.
  if (result.timed_out) return ['Deadline exceeded; process killed.'];
  if (result.truncated) return ['Output limit exceeded; process killed.'];
  if (result.error_code) return [`Command error: ${clean(result.error_code)}`];
  if (result.exit_code !== 0) return [`Command exit code: ${result.exit_code}`];
  const version = result.stdout.match(/\b(?:v)?\d+\.\d+(?:\.\d+)?(?:[-+][\w.-]+)?\b/);
  return version ? [`Version: ${version[0]}`] : ['Command returned successfully.'];
}

// Minimal bounded KeyValues parser: braces preserve nesting, quoted strings support escaped paths.
export function parse_keyvalues(text: string): Record<string, unknown> {
  const tokens = text.match(/"(?:\\.|[^"\\])*"|[{}]|\/\/[^\n]*/g)?.filter((token) => !token.startsWith('//')) ?? [];
  let position = 0;
  const string = (token: string) => token.slice(1, -1).replace(/\\([\\"])/g, '$1');
  function object(depth: number): Record<string, unknown> {
    if (depth > 12) throw new Error('KeyValues depth limit');
    const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    while (position < tokens.length) {
      const key = tokens[position++];
      if (key === '}') return result;
      if (!key?.startsWith('"')) throw new Error('Invalid KeyValues key');
      const value = tokens[position++];
      if (value === '{') result[string(key)] = object(depth + 1);
      else if (value?.startsWith('"')) result[string(key)] = string(value);
      else throw new Error('Invalid KeyValues value');
    }
    if (depth) throw new Error('Unclosed KeyValues object');
    return result;
  }
  return object(0);
}
const object_value = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};

export async function collect_diagnostics(options: DiagnosticsOptions = {}): Promise<RuntimeDiagnostics> {
  const io = options.fs ?? node_filesystem;
  const runner = options.runner ?? run_command;
  const env = options.env ?? process.env;
  const home = options.home ?? os.homedir();
  const system = options.system ?? { platform: os.platform(), arch: os.arch(), cpu_count: os.cpus().length, memory_total_bytes: os.totalmem() };
  const checks: RuntimeCheck[] = [];
  const add = (id: string, status: RuntimeCheck['status'], summary: string, details?: string[]) => {
    const check: RuntimeCheck = { id, status, summary: clean(summary) };
    if (details?.length) check.details = details.slice(0, 32).map(clean);
    checks.push(check);
  };
  const stat = async (file: string) => { try { return await io.stat(file); } catch (error) { if (absent(error)) return undefined; throw error; } };
  const read_text = async (file: string) => decoder.decode(await io.read(file, FILE_LIMIT));
  let execution_context: RuntimeDiagnostics['execution_context'] = 'host';
  const context_evidence: string[] = [];
  for (const file of ['/.dockerenv', '/run/.containerenv']) {
    try { if (await stat(file)) { execution_context = 'container'; context_evidence.push(file); } }
    catch (error) { context_evidence.push(`Marker unreadable: ${code(error)}`); }
  }
  try { if (/(?:docker|kubepods|containerd|libpod|lxc)[/:-]/.test(await read_text('/proc/1/cgroup'))) { execution_context = 'container'; context_evidence.push('Container cgroup marker'); } } catch { /* Portable optional marker. */ }
  if (env.container || env.VIBEMOD_EXECUTION_CONTEXT === 'container') { execution_context = 'container'; context_evidence.push('Container environment marker'); }
  add('execution_context', context_evidence.some((item) => item.startsWith('Marker unreadable')) ? 'unknown' : 'ready', `Diagnostics observe this ${execution_context} only; host capability is not inferred.`, context_evidence);
  add('linux', system.platform === 'linux' ? 'ready' : 'missing', `Observed platform: ${system.platform}/${system.arch}`);
  add('architecture', system.arch === 'x64' ? 'ready' : 'missing', 'The initial Linux game route targets AMD64.');
  const [major, minor] = process.versions.node.split('.').map(Number);
  add('node', (major ?? 0) > 24 || (major === 24 && (minor ?? 0) >= 12) ? 'ready' : 'missing', `Node ${process.versions.node}; required >=24.12.`);
  const probe = async (id: string, argv: readonly string[], summary: string) => {
    let result: CommandResult;
    try { result = await runner({ executable: 'docker', argv, timeout_ms: PROBE_TIMEOUT, max_output_bytes: OUTPUT_LIMIT }); }
    catch (error) { result = { exit_code: null, stdout: '', stderr: '', error_code: code(error) }; }
    add(id, command_status(result), summary, command_details(result));
    return result;
  };
  const docker = await probe('docker_cli', ['--version'], 'Docker CLI prerequisite in the observed context.');
  await probe('docker_compose', ['compose', 'version', '--short'], 'Compose plugin prerequisite in the observed context.');
  let socket = false;
  try {
    socket = (await stat('/var/run/docker.sock'))?.kind === 'socket';
    add('docker_socket', socket ? 'ready' : 'missing', 'Local Docker socket /var/run/docker.sock; not mounted into control.');
  } catch (error) { add('docker_socket', 'error', `Docker socket cannot be inspected: ${code(error)}`); }
  if (socket && command_status(docker) === 'ready') await probe('docker_daemon', ['--host', 'unix:///var/run/docker.sock', 'version', '--format', '{{.Server.Version}}'], 'Local daemon response only; no game operation performed.');
  else add('docker_daemon', execution_context === 'container' ? 'unknown' : 'missing', 'Local daemon not probed without its CLI and socket; host daemon state is unknown from a container.');
  try {
    const devices = (await io.list('/dev/dri', DIRECTORY_LIMIT)).filter((entry) => /^(card\d+|renderD\d+)$/.test(entry));
    const actual: string[] = [];
    for (const name of devices) if ((await stat(`/dev/dri/${name}`))?.kind === 'device') actual.push(`/dev/dri/${name}`);
    add('drm', actual.length ? 'ready' : 'missing', 'DRM device nodes only; renderer and device permissions require a separate probe.', actual);
  } catch (error) { add('drm', absent(error) ? 'missing' : 'error', `DRM nodes unavailable: ${code(error)}`); }
  const display_details: string[] = [];
  let display_socket = false;
  if (env.DISPLAY) {
    display_details.push('DISPLAY is set (authentication and rendering unverified).');
    const match = /^:(\d+)(?:\.\d+)?$/.exec(env.DISPLAY);
    if (match) try { display_socket ||= (await stat(`/tmp/.X11-unix/X${match[1]}`))?.kind === 'socket'; } catch (error) { display_details.push(`X11 socket inspection: ${code(error)}`); }
  }
  if (env.WAYLAND_DISPLAY) {
    display_details.push('WAYLAND_DISPLAY is set (authentication and rendering unverified).');
    if (/^[\w.-]+$/.test(env.WAYLAND_DISPLAY) && env.XDG_RUNTIME_DIR?.startsWith('/')) {
      try { display_socket ||= (await stat(path.join(env.XDG_RUNTIME_DIR, env.WAYLAND_DISPLAY)))?.kind === 'socket'; } catch (error) { display_details.push(`Wayland socket inspection: ${code(error)}`); }
    }
  }
  add('display', display_socket ? 'ready' : display_details.length ? 'unknown' : 'missing', 'Local display markers only; no graphical context was created.', display_details);
  try {
    const disk = await io.disk(home);
    add('disk', disk.available_bytes >= 1024 ** 3 ? 'ready' : 'missing', 'Available disk is measured, without predicting game download requirements.', [`path=${home}`, `available_bytes=${disk.available_bytes}`, `total_bytes=${disk.total_bytes}`]);
  } catch (error) { add('disk', 'error', `Disk query failed: ${code(error)}`); }

  const libraries = new Set<string>();
  const roots: string[] = [];
  const steam_errors: string[] = [];
  for (const root of [path.join(home, '.steam/steam'), path.join(home, '.local/share/Steam'), path.join(home, '.steam/root')]) {
    try {
      if ((await stat(root))?.kind !== 'directory') continue;
      const canonical = await io.realpath(root);
      if (roots.includes(canonical)) continue;
      roots.push(canonical); libraries.add(canonical);
      try {
        const folders = object_value(parse_keyvalues(await read_text(path.join(canonical, 'steamapps/libraryfolders.vdf'))).libraryfolders);
        for (const [key, entry] of Object.entries(folders).slice(0, 32)) {
          if (!/^\d+$/.test(key)) continue;
          const location = typeof entry === 'string' ? entry : object_value(entry).path;
          if (typeof location === 'string' && path.isAbsolute(location)) libraries.add(path.normalize(location));
        }
      } catch (error) { if (!absent(error)) steam_errors.push(`libraryfolders: ${code(error)}`); }
    } catch (error) { steam_errors.push(`Steam root: ${code(error)}`); }
  }
  add('steam', roots.length ? 'ready' : steam_errors.length ? 'error' : 'missing', 'Steam root markers only; no credentials, login or ownership check.', [...roots, ...steam_errors]);
  const library_list = [...libraries].slice(0, 32);
  for (const appid of ['4000', '4020'] as const) {
    let manifests = 0;
    let complete = false;
    let native = false;
    const details: string[] = [];
    const errors: string[] = [];
    for (const library of library_list) {
      const manifest = path.join(library, `steamapps/appmanifest_${appid}.acf`);
      try {
        if (!(await stat(manifest))) continue;
        manifests++;
        const app = object_value(parse_keyvalues(await read_text(manifest)).AppState);
        if (app.appid !== appid || typeof app.installdir !== 'string' || !/^[^/\\.][^/\\]*$/.test(app.installdir) || app.installdir === '..') { errors.push('Invalid app manifest identity or install directory'); continue; }
        const install = path.join(library, 'steamapps/common', app.installdir);
        const entries = await io.list(install, DIRECTORY_LIMIT);
        const flags = typeof app.StateFlags === 'string' && /^\d+$/.test(app.StateFlags) ? Number(app.StateFlags) : NaN;
        const installed = Number.isSafeInteger(flags) && (flags & 4) !== 0 && (flags & ~4) === 0 && entries.length > 0;
        complete ||= installed;
        details.push(`manifest=${manifest}`, `install=${install}`, `buildid=${typeof app.buildid === 'string' && /^\d+$/.test(app.buildid) ? app.buildid : 'unknown'} StateFlags=${Number.isFinite(flags) ? flags : 'unknown'} entries=${entries.length}`);
        try { const disk = await io.disk(library); details.push(`library_available_bytes=${disk.available_bytes}`); } catch (error) { details.push(`library disk: ${code(error)}`); }
        for (const subdir of ['', 'bin', 'bin/linux64', 'bin/linux32']) {
          let files: string[];
          try { files = subdir ? await io.list(path.join(install, subdir), DIRECTORY_LIMIT) : entries; } catch { continue; }
          for (const name of files.filter((name) => /^(?:gmod[^/]*|hl2_linux|srcds[^/]*|.*\.sh)$/.test(name)).slice(0, 12)) {
            const candidate = path.join(install, subdir, name);
            if ((await stat(candidate))?.kind !== 'file') continue;
            const linux_candidate = !/\.(?:exe|dll|bat)$/i.test(name);
            native ||= linux_candidate;
            details.push(`candidate=${candidate}; ${linux_candidate ? 'Linux candidate, launch chain unverified' : 'Windows candidate, no native Linux evidence'}`);
          }
        }
      } catch (error) { errors.push(`Manifest/install inspection: ${code(error)}`); }
    }
    const status = complete ? 'ready' : manifests ? 'unknown' : errors.length ? 'error' : steam_errors.length ? 'unknown' : 'missing';
    add(`steam_app_${appid}`, status, `App ${appid}: installation markers only; manifest presence is not game readiness.`, [...details, ...errors]);
    add(`native_launcher_${appid}`, native ? 'unknown' : 'missing', native ? 'Candidate paths found; exact Linux launcher, architecture and dependencies remain unverified.' : 'No native Linux launcher candidate found in the bounded installation scan.');
  }
  add('graphics_context', 'unknown', 'No EGL/GLX/Vulkan context or frame has been tested.');
  add('game_readiness', 'unknown', 'No game launch, map, connection, realm heartbeat or revision receipt has been observed.');
  return { collected_at: (options.now ?? (() => new Date()))().toISOString(), execution_context, system, checks };
}

export const collectDiagnostics = collect_diagnostics;

export function doctor_exit_code(diagnostics: RuntimeDiagnostics): number {
  // Exit 0 is only a host prerequisite pass, never acceptance of a game runtime.
  if (diagnostics.execution_context !== 'host') return 2;
  const required = ['execution_context', 'linux', 'architecture', 'node', 'docker_cli', 'docker_compose', 'docker_socket', 'docker_daemon', 'drm', 'display', 'disk', 'steam', 'steam_app_4000', 'steam_app_4020', 'native_launcher_4000', 'native_launcher_4020'];
  const states = required.map((id) => diagnostics.checks.find((check) => check.id === id)?.status);
  if (states.some((status) => status === 'missing' || status === 'error')) return 1;
  if (states.some((status) => status !== 'ready')) return 2;
  return 0;
}
