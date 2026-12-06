import assert from 'node:assert/strict';
import { watch } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { openWorkspace, WorkspaceError } from '@vibemod/workspace';
import { git as boundedGit } from '../dist/git.js';
import { defaults } from '../dist/safety.js';
import type { WorkspaceConfig, WorkspaceReader, WorkspaceWriter } from '@vibemod/workspace';

const verification = resolve(dirname(fileURLToPath(import.meta.url)), '../.validation');
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
async function fixture(t: test.TestContext, extraFiles: Record<string, string> = {}) {
  await mkdir(verification, { recursive: true });
  const root = await mkdtemp(join(verification, 'verify-'));
  const identity = await lstat(root, { bigint: true });
  const repositoryRoot = join(root, 'repo'); const worktreeRoot = join(root, 'trees'); const artifactRoot = join(root, 'artifacts');
  await Promise.all([repositoryRoot, worktreeRoot, artifactRoot].map((path) => mkdir(path)));
  git(repositoryRoot, 'init', '-q');
  git(repositoryRoot, 'config', 'user.name', 'Workspace Fixture');
  git(repositoryRoot, 'config', 'user.email', 'workspace@example.invalid');
  const files = { 'lua/alpha.lua': 'print("alpha")\n', 'lua/beta.lua': 'print("beta")\n', 'docs/readme.md': 'source docs\n', ...extraFiles };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(repositoryRoot, path)), { recursive: true });
    await writeFile(join(repositoryRoot, path), content);
  }
  git(repositoryRoot, 'add', '--all'); git(repositoryRoot, 'commit', '-qm', 'fixture baseline');
  const baseSha = git(repositoryRoot, 'rev-parse', 'HEAD');
  t.after(async () => {
    const actual = await realpath(root);
    const stat = await lstat(actual, { bigint: true });
    assert.equal(actual, root); assert.equal(dirname(actual), verification);
    assert.equal(stat.ino, identity.ino); assert.equal(stat.dev, identity.dev);
    // Entire fixture is owned disposable test data, including the isolated test Git repository.
    await rm(actual, { recursive: true });
  });
  const config: WorkspaceConfig = { repositoryRoot, worktreeRoot, artifactRoot };
  const host = await openWorkspace(config);
  return { root, repositoryRoot, worktreeRoot, artifactRoot, config, host, baseSha, pathOf: (id: string) => join(worktreeRoot, id) };
}
function errorCode(code: string) {
  return (error: unknown): boolean => error instanceof WorkspaceError && error.code === code;
}
function text(file: { bytes: Uint8Array }): string { return Buffer.from(file.bytes).toString('utf8'); }

test('read capability has no mutator, forged requests and ownership are rejected, scopes are independent', async (t) => {
  const f = await fixture(t);
  const owned = await f.host.createWorktree({ baseSha: f.baseSha });
  const scope = ['lua/alpha.lua'];
  const alpha = f.host.reader({ worktree: owned, scope });
  scope.push('docs'); // The host takes a defensive copy of the grant.
  const beta = f.host.reader({ worktree: owned, scope: ['lua/beta.lua'] });
  const writeAlpha = f.host.writer(owned, { scope: ['lua/alpha.lua'] });
  const writeBeta = f.host.writer(owned, { scope: ['lua/beta.lua'] });
  assert.deepEqual(Object.keys(alpha).sort(), ['diff', 'list', 'read', 'search']);
  assert.equal(Reflect.get(alpha, 'edit'), undefined);
  assert.throws(() => (alpha as unknown as WorkspaceWriter).edit({ path: 'lua/alpha.lua', expectedVersion: null, content: 'forged' }), TypeError);
  await assert.rejects(alpha.read({ path: 'lua/alpha.lua', operation: 'edit', content: 'forged' } as never), errorCode('INVALID_REQUEST'));
  await assert.rejects(alpha.read({ path: 'docs/readme.md' }), errorCode('DENIED'));
  await assert.rejects(beta.read({ path: 'lua/alpha.lua' }), errorCode('DENIED'));
  await assert.rejects(writeAlpha.edit({ path: 'lua/beta.lua', expectedVersion: null, content: 'forged' }), errorCode('DENIED'));
  await assert.rejects(writeBeta.edit({ path: 'lua/alpha.lua', expectedVersion: null, content: 'forged' }), errorCode('DENIED'));
  assert.throws(() => f.host.writer({ ...owned }, { scope: ['.'] }), errorCode('DENIED'));
  assert.throws(() => f.host.writer(alpha as never, { scope: ['.'] }), errorCode('DENIED'));
  assert.throws(() => f.host.reader({ scope: ['.env'] }), errorCode('DENIED'));
  const a = await alpha.read({ path: 'lua/alpha.lua' });
  await writeAlpha.edit({ path: a.path, expectedVersion: a.version, content: 'changed\n' });
  assert.equal(text(await alpha.read({ path: a.path })), 'changed\n');
  assert.equal(await readFile(join(f.repositoryRoot, a.path), 'utf8'), 'print("alpha")\n');
  assert.equal(git(f.repositoryRoot, 'rev-parse', 'HEAD'), f.baseSha);
});

test('traversal, symlinks, excluded and sibling scope reads are rejected', async (t) => {
  const f = await fixture(t);
  const owned = await f.host.createWorktree({ baseSha: f.baseSha });
  const reader = f.host.reader({ worktree: owned, scope: ['.'] });
  const writer = f.host.writer(owned, { scope: ['.'] });
  for (const path of ['../repo/lua/alpha.lua', '/etc/passwd', 'lua/../docs/readme.md', 'lua//alpha.lua', 'C:/secret', 'lua\\alpha.lua', 'lua/./alpha.lua', 'lua/alpha.lua\0']) {
    await assert.rejects(reader.read({ path }), errorCode('UNSAFE_PATH'));
    await assert.rejects(writer.edit({ path, expectedVersion: null, content: 'bad' }), errorCode('UNSAFE_PATH'));
  }
  for (const path of ['.git/config', '.env', '.env.example', '.ssh/id_rsa', 'data/save.txt', 'steam/config/config.vdf', 'node_modules/pkg/index.js']) {
    await assert.rejects(reader.read({ path }), errorCode('DENIED'));
    await assert.rejects(writer.edit({ path, expectedVersion: null, content: 'bad' }), errorCode('DENIED'));
  }
  await symlink(f.repositoryRoot, join(f.pathOf(owned.id), 'linked'));
  await assert.rejects(reader.read({ path: 'linked/lua/alpha.lua' }), errorCode('UNSAFE_PATH'));
  await assert.rejects(writer.edit({ path: 'linked/lua/alpha.lua', expectedVersion: null, content: 'bad' }), errorCode('UNSAFE_PATH'));
  await assert.rejects(reader.list(), errorCode('UNSAFE_PATH'));
  assert.equal(await readFile(join(f.repositoryRoot, 'lua/alpha.lua'), 'utf8'), 'print("alpha")\n');
});

test('actual content/inode versions fence stale edits, failed/cancelled edits preserve bytes, writers serialize', async (t) => {
  const f = await fixture(t);
  const owned = await f.host.createWorktree({ baseSha: f.baseSha });
  const reader = f.host.reader({ worktree: owned, scope: ['lua'] });
  const writer = f.host.writer(owned, { scope: ['lua'] });
  const original = await reader.read({ path: 'lua/alpha.lua' });
  await writeFile(join(f.pathOf(owned.id), original.path), 'external edit\n');
  await assert.rejects(writer.edit({ path: original.path, expectedVersion: original.version, content: 'overwrite' }), errorCode('CONFLICT'));
  assert.equal(text(await reader.read({ path: original.path })), 'external edit\n');
  const current = await reader.read({ path: original.path });
  const results = await Promise.allSettled([
    writer.edit({ path: current.path, expectedVersion: current.version, content: 'first\n' }),
    writer.edit({ path: current.path, expectedVersion: current.version, content: 'second\n' }),
  ]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter((result) => result.status === 'rejected' && errorCode('CONFLICT')(result.reason)).length, 1);
  const latest = await reader.read({ path: current.path });
  const aborted = AbortSignal.abort();
  await assert.rejects(writer.edit({ path: latest.path, expectedVersion: latest.version, content: 'cancelled' }, { signal: aborted }), errorCode('ABORTED'));
  await assert.rejects(writer.edit({ path: 'lua/missing/new.lua', expectedVersion: null, content: 'missing parent' }), errorCode('NOT_FOUND'));
  assert.equal(text(await reader.read({ path: current.path })), text(latest));
  assert.equal((await readdir(join(f.pathOf(owned.id), 'lua'))).some((name) => name.startsWith('.vibemod-edit-')), false);
  const newFile = await writer.edit({ path: 'lua/new.lua', expectedVersion: null, content: 'new\n' });
  await assert.rejects(writer.edit({ path: 'lua/new.lua', expectedVersion: null, content: 'replace' }), errorCode('CONFLICT'));
  await writer.edit({ path: 'lua/new.lua', expectedVersion: newFile.version, content: null });
  await assert.rejects(reader.read({ path: 'lua/new.lua' }), errorCode('NOT_FOUND'));
});

test('snapshots retain immutable bytes, untracked additions, rename/delete changes and exclusion policy', async (t) => {
  const f = await fixture(t, { '.env': 'BASE_SECRET', 'data/save.txt': 'BASE_DATA', 'private/credentials.txt': 'CUSTOM_SECRET', '--literal.lua': 'literal\n', ':(glob)*.lua': 'glob is a filename\n' });
  const host = await openWorkspace({ ...f.config, excludedPaths: ['private'] });
  const owned = await host.createWorktree({ baseSha: f.baseSha });
  const root = f.pathOf(owned.id);
  assert.equal((await readdir(root)).includes('.env'), false);
  const reader = host.reader({ worktree: owned, scope: ['.'] });
  const writer = host.writer(owned, { scope: ['.'] });
  const initial = await host.snapshot(reader);
  assert.equal((await host.snapshot(reader)).id, initial.id);
  const alpha = await reader.read({ path: 'lua/alpha.lua' });
  await writer.edit({ path: 'lua/alpha.lua', expectedVersion: alpha.version, content: null });
  await writer.edit({ path: 'lua/moved.lua', expectedVersion: null, content: alpha.bytes });
  await writer.edit({ path: 'lua/untracked.lua', expectedVersion: null, content: 'fresh\n' });
  await writeFile(join(root, '.env.local'), 'LIVE_SECRET');
  await mkdir(join(root, 'data')); await writeFile(join(root, 'data/save.txt'), 'LIVE_DATA');
  const current = await host.snapshot(reader);
  assert.notEqual(current.id, initial.id);
  assert.notEqual(current.treeDigest, initial.treeDigest);
  assert.notEqual(current.changeDigest, initial.changeDigest);
  assert.equal(current.baseSha, f.baseSha);
  assert.deepEqual(current.changes.map((change) => [change.path, change.kind]), [['lua/alpha.lua', 'delete'], ['lua/moved.lua', 'add'], ['lua/untracked.lua', 'add']]);
  assert.equal(text({ bytes: await host.readSnapshotFile(initial.id, 'lua/alpha.lua') }), text(alpha));
  assert.equal(text({ bytes: await host.readSnapshotFile(current.id, 'lua/moved.lua') }), text(alpha));
  assert.equal(current.files.some((file) => /\.env|^data\/|^private\//.test(file.path)), false);
  assert.equal(current.excludedPaths.includes('private'), true);
  assert.equal(current.excludedPaths.includes('**/.env*'), true);
  assert.equal(Object.isFrozen(current.files), true);
  assert.deepEqual(await host.readSnapshot(current.id), current);
  assert.equal(text(await reader.read({ path: '--literal.lua' })), 'literal\n');
  assert.equal(text(await reader.read({ path: ':(glob)*.lua' })), 'glob is a filename\n');
  const diff = await reader.diff();
  assert.equal(diff.changeDigest, current.changeDigest);
  assert.match(diff.patch, /deleted file mode/); assert.match(diff.patch, /new file mode/);
  assert.equal(diff.patch.includes('SECRET'), false);
  const matches = await reader.search({ query: 'print', limit: 1 });
  assert.equal(matches.matches.length, 1); assert.equal(matches.truncated, true);
  assert.equal(matches.matches[0]!.path, 'lua/beta.lua');
  const reopened = await openWorkspace({ ...f.config, excludedPaths: ['private'] });
  assert.deepEqual(await reopened.readSnapshot(current.id), current);
  await assert.rejects(host.readSnapshotFile(current.id, '../repo/.env'), errorCode('UNSAFE_PATH'));
  await assert.rejects(host.removeWorktree(owned), errorCode('CONFLICT'));
  assert.equal(await readFile(join(root, 'lua/moved.lua'), 'utf8'), text(alpha));
});

test('real worktree is detached and isolated; all project hooks are disabled for add/index/removal', async (t) => {
  const f = await fixture(t, { '.env': 'secret', 'data/state.bin': 'runtime data' });
  const hookDir = join(f.root, 'hostile-hooks'); await mkdir(hookDir);
  const marker = join(f.root, 'HOOK_EXECUTED');
  for (const name of ['post-checkout', 'reference-transaction', 'post-index-change']) {
    const path = join(hookDir, name); await writeFile(path, `#!/bin/sh\nprintf hook > '${marker}'\n`); await chmod(path, 0o755);
  }
  git(f.repositoryRoot, 'config', 'core.hooksPath', hookDir);
  const owned = await f.host.createWorktree({ baseSha: f.baseSha });
  assert.equal(git(f.pathOf(owned.id), 'rev-parse', 'HEAD'), f.baseSha);
  assert.equal(git(f.pathOf(owned.id), 'status', '--porcelain'), '');
  assert.match(git(f.repositoryRoot, 'worktree', 'list', '--porcelain'), new RegExp(owned.id));
  const read = f.host.reader({ worktree: owned, scope: ['.'] });
  await assert.rejects(read.diff({ baseSha: '--help' }), errorCode('INVALID_REQUEST'));
  await f.host.removeWorktree(owned);
  await assert.rejects(lstat(f.pathOf(owned.id)), { code: 'ENOENT' });
  await assert.rejects(lstat(marker), { code: 'ENOENT' });
  assert.throws(() => f.host.writer(owned, { scope: ['.'] }), errorCode('DENIED'));
  assert.equal(git(f.repositoryRoot, 'status', '--porcelain'), '');
});

test('hostile filters never run during materialization or diff; unsupported removal preserves the tree', async (t) => {
  const f = await fixture(t, { '.gitattributes': '*.lua filter=hostile diff=hostile\n' });
  const marker = join(f.root, 'FILTER_EXECUTED');
  const command = `sh -c 'printf ran > "${marker}"; cat'`;
  git(f.repositoryRoot, 'config', 'filter.hostile.clean', command);
  git(f.repositoryRoot, 'config', 'filter.hostile.smudge', command);
  git(f.repositoryRoot, 'config', 'filter.hostile.required', 'true');
  git(f.repositoryRoot, 'config', 'diff.hostile.textconv', command);
  git(f.repositoryRoot, 'config', 'diff.external', command);
  const owned = await f.host.createWorktree({ baseSha: f.baseSha });
  const reader = f.host.reader({ worktree: owned, scope: ['.'] });
  assert.equal(text(await reader.read({ path: 'lua/alpha.lua' })), 'print("alpha")\n');
  assert.equal((await reader.diff()).changes.length, 0);
  await f.host.snapshot(reader);
  await assert.rejects(f.host.removeWorktree(owned), errorCode('UNSUPPORTED'));
  await assert.rejects(lstat(marker), { code: 'ENOENT' });
  assert.equal((await lstat(f.pathOf(owned.id))).isDirectory(), true);
});

test('bounded reads/results/search/diff/Git output and cancellation reject without touching the source', async (t) => {
  const f = await fixture(t);
  const host = await openWorkspace({ ...f.config, limits: { maxFileBytes: 20, maxResults: 1, maxSearchBytes: 20, maxDiffBytes: 30 } });
  const reader = host.reader({ scope: ['.'] });
  assert.equal((await reader.list()).entries.length, 1);
  assert.equal((await reader.list()).truncated, true);
  assert.equal((await reader.search({ query: 'print' })).truncated, true);
  await writeFile(join(f.repositoryRoot, 'large.txt'), 'x'.repeat(21));
  await assert.rejects(reader.read({ path: 'large.txt' }), errorCode('LIMIT'));
  await assert.rejects(reader.diff(), errorCode('LIMIT'));
  await assert.rejects(host.createWorktree({ baseSha: f.baseSha }, { signal: AbortSignal.abort() }), errorCode('ABORTED'));
  assert.deepEqual(await readdir(f.worktreeRoot), []);
  await assert.rejects(reader.read({ path: 'lua/alpha.lua' }, { signal: AbortSignal.abort() }), errorCode('ABORTED'));
  await assert.rejects(openWorkspace({ ...f.config, limits: { maxGitOutputBytes: 1 } }), errorCode('LIMIT'));
  await assert.rejects(reader.search({ query: 'x', limit: 10000 }), errorCode('INVALID_REQUEST'));
  await assert.rejects(reader.read({ path: 'lua/alpha.lua' }, { signal: AbortSignal.abort() }), errorCode('ABORTED'));
});

// These declarations are checked by tsc but never executed. Source writes cannot be expressed on a reader.
function readOnlyTypeSurface(reader: WorkspaceReader): void {
  // @ts-expect-error A read grant has no edit operation.
  void reader.edit({ path: 'lua/alpha.lua', expectedVersion: null, content: 'forged' });
}
void readOnlyTypeSurface;


test('cancellation after temporary creation leaves the old file complete and removes its owned temporary', async (t) => {
  const f = await fixture(t);
  const owned = await f.host.createWorktree({ baseSha: f.baseSha });
  const reader = f.host.reader({ worktree: owned, scope: ['lua'] });
  const writer = f.host.writer(owned, { scope: ['lua'] });
  const original = await reader.read({ path: 'lua/alpha.lua' });
  const controller = new AbortController();
  let sawTemporary = false;
  const watcher = watch(join(f.pathOf(owned.id), 'lua'), (_event, filename) => {
    if (filename?.startsWith('.vibemod-edit-')) { sawTemporary = true; controller.abort(); }
  });
  try {
    await assert.rejects(writer.edit({ path: original.path, expectedVersion: original.version, content: 'x'.repeat(512 * 1024) }, { signal: controller.signal }), errorCode('ABORTED'));
  } finally { watcher.close(); }
  assert.equal(sawTemporary, true);
  assert.equal(text(await reader.read({ path: original.path })), text(original));
  assert.equal((await readdir(join(f.pathOf(owned.id), 'lua'))).some((name) => name.startsWith('.vibemod-edit-')), false);
});

test('CAS corruption is detected and excluded content never enters blobs', async (t) => {
  const f = await fixture(t, { '.env': 'EXCLUDED_CREDENTIAL_MUST_NEVER_BE_STORED' });
  const reader = f.host.reader({ scope: ['.'] });
  const snapshot = await f.host.snapshot(reader);
  for (const digest of await readdir(join(f.artifactRoot, 'blobs'))) {
    const bytes = await readFile(join(f.artifactRoot, 'blobs', digest));
    assert.equal(bytes.includes('EXCLUDED_CREDENTIAL'), false);
  }
  const file = snapshot.files.find((file) => file.path === 'lua/alpha.lua')!;
  const blob = join(f.artifactRoot, 'blobs', file.digest);
  assert.equal((await lstat(blob)).mode & 0o222, 0);
  await chmod(blob, 0o600); await writeFile(blob, 'x'.repeat(file.size));
  await assert.rejects(f.host.readSnapshotFile(snapshot.id, file.path), errorCode('INTEGRITY'));
  const manifest = join(f.artifactRoot, 'snapshots', snapshot.id.slice(7));
  await chmod(manifest, 0o600); await writeFile(manifest, '{}');
  await assert.rejects(f.host.readSnapshot(snapshot.id), errorCode('INTEGRITY'));
});

test('unexpected empty directories prevent cleanup; forged handles cannot delete paths', async (t) => {
  const f = await fixture(t);
  const owned = await f.host.createWorktree({ baseSha: f.baseSha });
  const path = f.pathOf(owned.id);
  await mkdir(join(path, 'unexpected-empty'));
  await assert.rejects(f.host.removeWorktree(owned), errorCode('CONFLICT'));
  assert.equal((await lstat(join(path, 'unexpected-empty'))).isDirectory(), true);
  await assert.rejects(f.host.removeWorktree({ ...owned }), errorCode('DENIED'));
  const hidden = await f.host.createWorktree({ baseSha: f.baseSha });
  await writeFile(join(f.pathOf(hidden.id), '.env.local'), 'preserve excluded file');
  await assert.rejects(f.host.removeWorktree(hidden), errorCode('CONFLICT'));
  assert.equal(await readFile(join(f.pathOf(hidden.id), '.env.local'), 'utf8'), 'preserve excluded file');
  assert.equal(git(f.repositoryRoot, 'status', '--porcelain'), '');
});

test('Git runner bounds streaming output, deadlines and in-flight cancellation and reaps the direct process', async (t) => {
  const f = await fixture(t);
  const bin = join(f.root, 'bin'); await mkdir(bin);
  const fakeGit = join(bin, 'git');
  const pidFile = join(f.root, 'fake-git.pid');
  const previous = process.env.PATH;
  t.after(() => { process.env.PATH = previous; });
  const install = async (body: string) => {
    await writeFile(fakeGit, `#!${process.execPath}\nimport fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\n${body}\n`);
    await chmod(fakeGit, 0o755);
    process.env.PATH = bin;
  };
  await install("process.stdout.write('x'.repeat(100000)); setInterval(() => {}, 1000);");
  await assert.rejects(boundedGit(f.repositoryRoot, { kind: 'head' }, { ...defaults, maxGitOutputBytes: 100 }), errorCode('LIMIT'));
  let pid = Number(await readFile(pidFile, 'utf8'));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  await install('setInterval(() => {}, 1000);');
  await assert.rejects(boundedGit(f.repositoryRoot, { kind: 'head' }, { ...defaults, gitTimeoutMs: 100 }), errorCode('TIMEOUT'));
  pid = Number(await readFile(pidFile, 'utf8'));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 100);
  try { await assert.rejects(boundedGit(f.repositoryRoot, { kind: 'head' }, defaults, { signal: controller.signal }), errorCode('ABORTED')); }
  finally { clearTimeout(timer); }
  pid = Number(await readFile(pidFile, 'utf8'));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});


test('text diff is a real applicable patch, including untracked files, deletion and missing final newline', async (t) => {
  const f = await fixture(t);
  const owned = await f.host.createWorktree({ baseSha: f.baseSha });
  const reader = f.host.reader({ worktree: owned, scope: ['.'] });
  const writer = f.host.writer(owned, { scope: ['.'] });
  const alpha = await reader.read({ path: 'lua/alpha.lua' });
  const beta = await reader.read({ path: 'lua/beta.lua' });
  await writer.edit({ path: alpha.path, expectedVersion: alpha.version, content: 'first line\nsecond line' });
  await writer.edit({ path: beta.path, expectedVersion: beta.version, content: null });
  await writer.edit({ path: 'lua/new.lua', expectedVersion: null, content: 'new file\n' });
  const patch = (await reader.diff()).patch;
  const target = join(f.root, 'patch-target');
  git(f.repositoryRoot, 'worktree', 'add', '--detach', target, f.baseSha);
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'apply', '--check', '--whitespace=nowarn', '-'], { cwd: target, env, input: patch, stdio: ['pipe', 'pipe', 'pipe'] });
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'apply', '--whitespace=nowarn', '-'], { cwd: target, env, input: patch, stdio: ['pipe', 'pipe', 'pipe'] });
  assert.equal(await readFile(join(target, alpha.path), 'utf8'), 'first line\nsecond line');
  assert.equal(await readFile(join(target, 'lua/new.lua'), 'utf8'), 'new file\n');
  await assert.rejects(lstat(join(target, beta.path)), { code: 'ENOENT' });
  assert.equal(git(f.repositoryRoot, 'status', '--porcelain'), '');
});

test('trusted root overlap and symlinked artifact namespaces are refused before source access', async (t) => {
  const f = await fixture(t);
  const nested = join(f.repositoryRoot, '..nested'); await mkdir(nested);
  await assert.rejects(openWorkspace({ ...f.config, artifactRoot: nested }), errorCode('INVALID_REQUEST'));
  const linkedRoot = join(f.root, 'linked-root'); await symlink(f.worktreeRoot, linkedRoot);
  await assert.rejects(openWorkspace({ ...f.config, worktreeRoot: linkedRoot }), errorCode('UNSAFE_PATH'));
  const dangerous = join(f.root, 'dangerous-artifacts'); await mkdir(dangerous);
  await symlink(f.repositoryRoot, join(dangerous, 'blobs'));
  await assert.rejects(openWorkspace({ ...f.config, artifactRoot: dangerous }), errorCode('UNSAFE_PATH'));
  assert.equal(await readFile(join(f.repositoryRoot, 'lua/alpha.lua'), 'utf8'), 'print("alpha")\n');
});


test('cleanup refuses externally changed Git identity even when source bytes are unchanged', async (t) => {
  const f = await fixture(t);
  const owned = await f.host.createWorktree({ baseSha: f.baseSha });
  git(f.pathOf(owned.id), 'switch', '-c', 'fixture-external-branch');
  await assert.rejects(f.host.removeWorktree(owned), errorCode('CONFLICT'));
  assert.equal(git(f.pathOf(owned.id), 'branch', '--show-current'), 'fixture-external-branch');
  assert.equal(await readFile(join(f.pathOf(owned.id), 'lua/alpha.lua'), 'utf8'), 'print("alpha")\n');
});
