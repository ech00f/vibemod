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
async function fixture(t: test.TestContext, extraFiles: Record<string, string | Uint8Array> = {}, executablePaths: readonly string[] = []) {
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
  for (const path of executablePaths) await chmod(join(repositoryRoot, path), 0o755);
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

interface PatchFile { content: string | Uint8Array; mode: '100644' | '100755' }
async function assertPatchTree(t: test.TestContext, before: Record<string, PatchFile>, after: Record<string, PatchFile>): Promise<void> {
  const f = await fixture(t, Object.fromEntries(Object.entries(before).map(([path, file]) => [path, file.content])), Object.keys(before).filter((path) => before[path]!.mode === '100755'));
  const owned = await f.host.createWorktree({ baseSha: f.baseSha });
  const reader = f.host.reader({ worktree: owned, scope: ['.'] });
  const writer = f.host.writer(owned, { scope: ['.'] });
  for (const [path, file] of Object.entries(before)) {
    const captured = await reader.read({ path });
    assert.deepEqual(Buffer.from(captured.bytes), Buffer.from(file.content));
    assert.equal(captured.mode, file.mode);
  }
  assert.deepEqual((await reader.diff()).changes, []);
  for (const path of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const previous = before[path]; const next = after[path];
    if (!previous || !next || !Buffer.from(previous.content).equals(Buffer.from(next.content))) {
      const expectedVersion = previous ? (await reader.read({ path })).version : null;
      await writer.edit({ path, expectedVersion, content: next?.content ?? null });
    }
    // Modes are a trusted filesystem fixture input; the writer intentionally has no chmod request.
    if (next) await chmod(join(f.pathOf(owned.id), path), next.mode === '100755' ? 0o755 : 0o644);
  }
  const diff = await reader.diff();
  const changedPaths = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((path) => {
    const previous = before[path]; const next = after[path];
    return !previous || !next || previous.mode !== next.mode || !Buffer.from(previous.content).equals(Buffer.from(next.content));
  }).sort();
  assert.deepEqual(diff.changes.map((change) => [change.path, change.kind]), changedPaths.map((path) => [path, !before[path] ? 'add' : !after[path] ? 'delete' : 'modify']));
  const target = join(f.root, 'patch-target');
  git(f.repositoryRoot, 'worktree', 'add', '--detach', target, f.baseSha);
  for (const args of [['apply', '--check', '--whitespace=nowarn', '-'], ['apply', '--whitespace=nowarn', '-']]) {
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: target, env, input: diff.patch, stdio: ['pipe', 'pipe', 'pipe'] });
  }
  async function filesAt(root: string): Promise<{ path: string; bytes: Buffer; mode: number }[]> {
    const files: { path: string; bytes: Buffer; mode: number }[] = [];
    async function visit(directory: string): Promise<void> {
      for (const name of await readdir(join(root, directory))) {
        if (directory === '' && name === '.git') continue;
        const path = directory ? `${directory}/${name}` : name;
        const stat = await lstat(join(root, path));
        if (stat.isDirectory()) await visit(path);
        else {
          assert.equal(stat.isFile(), true);
          files.push({ path, bytes: await readFile(join(root, path)), mode: stat.mode & 0o777 });
        }
      }
    }
    await visit('');
    return files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  }
  const expected: Record<string, PatchFile> = {
    'lua/alpha.lua': { content: 'print("alpha")\n', mode: '100644' },
    'lua/beta.lua': { content: 'print("beta")\n', mode: '100644' },
    'docs/readme.md': { content: 'source docs\n', mode: '100644' },
    ...after,
  };
  const expectedFiles = Object.keys(expected).sort().map((path) => ({ path, bytes: Buffer.from(expected[path]!.content), mode: expected[path]!.mode === '100755' ? 0o755 : 0o644 }));
  assert.deepEqual(await filesAt(target), expectedFiles);
  assert.deepEqual(await filesAt(f.pathOf(owned.id)), expectedFiles);
  assert.deepEqual((await reader.list()).entries.map((entry) => entry.path), Object.keys(expected).sort());
  const snapshot = await f.host.snapshot(reader);
  assert.equal(snapshot.changeDigest, diff.changeDigest);
  for (const path of Object.keys(after)) {
    const captured = await reader.read({ path });
    assert.deepEqual(Buffer.from(captured.bytes), Buffer.from(after[path]!.content));
    assert.equal(captured.mode, after[path]!.mode);
    assert.deepEqual(Buffer.from(await f.host.readSnapshotFile(snapshot.id, path)), Buffer.from(after[path]!.content));
  }
  assert.equal(git(f.repositoryRoot, 'status', '--porcelain'), '');
  assert.equal(git(f.repositoryRoot, 'rev-parse', 'HEAD'), f.baseSha);
  assert.equal(git(f.pathOf(owned.id), 'rev-parse', 'HEAD'), f.baseSha);
}

test('text patches preserve UTF-8 BOM bytes in additions, modifications and deletions', async (t) => {
  const bom = (...bytes: number[]) => Buffer.from([0xef, 0xbb, 0xbf, ...bytes]);
  await t.test('new BOM content retains every byte', async (t) => {
    await assertPatchTree(t, {}, { 'new-bom.lua': { content: bom(0x6e, 0x0a), mode: '100755' } });
  });
  await t.test('existing BOM content and paths retain every byte', async (t) => {
    await assertPatchTree(t, {
      'keep-bom.lua': { content: bom(0x61, 0x0a), mode: '100644' },
      'add-bom.lua': { content: 'a\n', mode: '100644' },
      'remove-bom.lua': { content: bom(0x61, 0x0a), mode: '100644' },
      'delete-bom.lua': { content: bom(0x61), mode: '100755' },
      'bom-only.lua': { content: bom(), mode: '100644' },
      '\uFEFFbase.lua': { content: 'before\n', mode: '100644' },
      '\uFEFFfolder/\uFEFFcafé-\uFFFD.lua': { content: bom(0x61), mode: '100755' },
    }, {
      'keep-bom.lua': { content: bom(0x62), mode: '100644' },
      'add-bom.lua': { content: bom(0x61, 0x0a), mode: '100644' },
      'remove-bom.lua': { content: 'a\n', mode: '100644' },
      'new-bom-only.lua': { content: bom(), mode: '100644' },
      '\uFEFFbase.lua': { content: 'after', mode: '100644' },
      '\uFEFFfolder/\uFEFFcafé-\uFFFD.lua': { content: bom(0x62), mode: '100644' },
    });
  });
});

test('text patch creates an empty regular file with exact bytes and mode', async (t) => {
  await assertPatchTree(t, {}, { 'empty.lua': { content: '', mode: '100644' } });
});

test('text patches apply every empty-file addition, deletion, content and executable-mode transition', async (t) => {
  const states: { name: string; file?: PatchFile }[] = [{ name: 'absent' }];
  for (const mode of ['100644', '100755'] as const) {
    for (const [name, content] of [['empty', ''], ['line', 'body\n'], ['unterminated', 'body']] as const) {
      states.push({ name: `${name} ${mode}`, file: { content, mode } });
    }
  }
  for (const before of states) for (const after of states) {
    if (before === after || before.file?.content !== '' && after.file?.content !== '') continue;
    await t.test(`${before.name} -> ${after.name}`, async (t) => {
      await assertPatchTree(t, before.file ? { 'transition.lua': before.file } : {}, after.file ? { 'transition.lua': after.file } : {});
    });
  }
});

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

test('invalid UTF-8 entries cannot alias valid replacement-character files or directories', async (t) => {
  for (const kind of ['file', 'directory'] as const) await t.test(kind, async (t) => {
    const validPath = kind === 'file' ? 'lua/\uFFFD.lua' : 'lua/\uFFFD/inside.lua';
    const f = await fixture(t, { [validPath]: 'valid replacement name\n' });
    const owned = await f.host.createWorktree({ baseSha: f.baseSha });
    const root = f.pathOf(owned.id);
    const reader = f.host.reader({ worktree: owned, scope: ['lua'] });
    assert.equal((await reader.list()).entries.filter((entry) => entry.path === validPath).length, 1);
    assert.equal((await reader.search({ query: 'valid replacement' })).matches[0]!.path, validPath);
    assert.deepEqual((await reader.diff()).changes, []);
    const initial = await f.host.snapshot(reader);
    assert.equal(text({ bytes: await f.host.readSnapshotFile(initial.id, validPath) }), 'valid replacement name\n');
    const rawPath = Buffer.concat([Buffer.from(`${root}/lua/`), Buffer.from([0xff]), Buffer.from(kind === 'file' ? '.lua' : '')]);
    const rawFile = kind === 'file' ? rawPath : Buffer.concat([rawPath, Buffer.from('/inside.lua')]);
    if (kind === 'directory') await mkdir(rawPath);
    await writeFile(rawFile, 'hostile raw name\n', { mode: 0o755 });
    const rawIdentity = await lstat(rawFile, { bigint: true });
    const status = git(root, 'status', '--porcelain');
    const marker = await readFile(join(root, '.git'));
    const manifests = await readdir(join(f.artifactRoot, 'snapshots'));
    const blobs = await readdir(join(f.artifactRoot, 'blobs'));
    const operations = {
      list: () => reader.list(),
      search: () => reader.search({ query: 'valid replacement' }),
      diff: () => reader.diff(),
      snapshot: () => f.host.snapshot(reader),
    };
    for (const [name, operation] of Object.entries(operations)) await t.test(name, async () => {
      await assert.rejects(operation(), errorCode('UNSUPPORTED'));
    });
    assert.deepEqual(await readdir(join(f.artifactRoot, 'snapshots')), manifests);
    assert.deepEqual(await readdir(join(f.artifactRoot, 'blobs')), blobs);
    assert.equal(text(await reader.read({ path: validPath })), 'valid replacement name\n');
    assert.deepEqual(await readFile(rawFile), Buffer.from('hostile raw name\n'));
    const preserved = await lstat(rawFile, { bigint: true });
    assert.equal(preserved.ino, rawIdentity.ino); assert.equal(preserved.dev, rawIdentity.dev);
    assert.equal(preserved.mode, rawIdentity.mode);
    assert.equal(git(root, 'status', '--porcelain'), status);
    assert.equal(git(root, 'rev-parse', 'HEAD'), f.baseSha);
    assert.deepEqual(await readFile(join(root, '.git')), marker);
    assert.equal(git(f.repositoryRoot, 'status', '--porcelain'), '');
    assert.equal(git(f.repositoryRoot, 'rev-parse', 'HEAD'), f.baseSha);
  });
});

test('invalid UTF-8 names without aliases fail closed, including empty directories and narrow scopes', async (t) => {
  for (const kind of ['file', 'empty directory'] as const) await t.test(kind, async (t) => {
    const f = await fixture(t);
    const owned = await f.host.createWorktree({ baseSha: f.baseSha });
    const root = f.pathOf(owned.id);
    const rawPath = Buffer.concat([Buffer.from(`${root}/lua/`), Buffer.from([0xc0, 0xaf])]);
    if (kind === 'file') await writeFile(rawPath, 'must not disappear\n');
    else await mkdir(rawPath);
    const reader = f.host.reader({ worktree: owned, scope: ['lua/alpha.lua'] });
    for (const operation of [() => reader.list(), () => reader.search({ query: 'alpha' }), () => reader.diff(), () => f.host.snapshot(reader)]) {
      await assert.rejects(operation(), errorCode('UNSUPPORTED'));
    }
    assert.equal(text(await reader.read({ path: 'lua/alpha.lua' })), 'print("alpha")\n');
    assert.deepEqual(await readdir(join(f.artifactRoot, 'snapshots')), []);
    assert.deepEqual(await readdir(join(f.artifactRoot, 'blobs')), []);
    assert.equal((await lstat(rawPath)).isDirectory(), kind === 'empty directory');
  });
});

test('UTF-8 source paths retain BOM and replacement characters while excluded and sibling directories are pruned', async (t) => {
  const path = 'lua/\uFEFFcafé-\uFFFD.lua';
  const f = await fixture(t, { [path]: 'needle\n', 'docs/sibling.txt': 'outside scope\n' });
  const owned = await f.host.createWorktree({ baseSha: f.baseSha });
  const root = f.pathOf(owned.id);
  await mkdir(join(root, 'node_modules'));
  for (const directory of ['node_modules', 'docs']) {
    await writeFile(Buffer.concat([Buffer.from(`${root}/${directory}/`), Buffer.from([0xff])]), 'pruned bytes\n');
  }
  const reader = f.host.reader({ worktree: owned, scope: ['lua'] });
  assert.deepEqual((await reader.list()).entries.map((entry) => entry.path), ['lua/alpha.lua', 'lua/beta.lua', path].sort());
  assert.deepEqual((await reader.search({ query: 'needle' })).matches.map((match) => match.path), [path]);
  assert.deepEqual((await reader.diff()).changes, []);
  const snapshot = await f.host.snapshot(reader);
  assert.equal(text({ bytes: await f.host.readSnapshotFile(snapshot.id, path) }), 'needle\n');
  await assert.rejects(reader.read({ path: 'docs/sibling.txt' }), errorCode('DENIED'));
});

test('excluded directories prune malformed child names with an all-source grant', async (t) => {
  const f = await fixture(t, { 'lua/\uFFFD.lua': 'visible source\n' });
  const host = await openWorkspace({ ...f.config, excludedPaths: ['private-source'] });
  const owned = await host.createWorktree({ baseSha: f.baseSha });
  const root = f.pathOf(owned.id);
  const rawFiles: Buffer[] = [];
  for (const directory of ['node_modules', 'private-source']) {
    await mkdir(join(root, directory));
    const rawPath = Buffer.concat([Buffer.from(`${root}/${directory}/`), Buffer.from([0xff])]);
    await writeFile(rawPath, 'excluded bytes\n');
    rawFiles.push(rawPath);
  }
  const reader = host.reader({ worktree: owned, scope: ['.'] });
  assert.deepEqual((await reader.list()).entries.map((entry) => entry.path), ['docs/readme.md', 'lua/alpha.lua', 'lua/beta.lua', 'lua/\uFFFD.lua']);
  assert.deepEqual((await reader.search({ query: 'excluded bytes' })).matches, []);
  assert.deepEqual((await reader.diff()).changes, []);
  const snapshot = await host.snapshot(reader);
  assert.equal(snapshot.excludedPaths.includes('node_modules'), true);
  assert.equal(snapshot.excludedPaths.includes('private-source'), true);
  assert.equal(snapshot.files.some((file) => file.path.startsWith('node_modules/') || file.path.startsWith('private-source/')), false);
  for (const rawPath of rawFiles) assert.deepEqual(await readFile(rawPath), Buffer.from('excluded bytes\n'));
  assert.equal(git(f.repositoryRoot, 'status', '--porcelain'), '');
});

test('invalid UTF-8 base paths are refused before materialization or snapshot publication', async (t) => {
  const f = await fixture(t, { 'lua/\uFFFD.lua': 'valid replacement name\n' });
  const rawPath = Buffer.concat([Buffer.from(`${f.repositoryRoot}/lua/`), Buffer.from([0xff]), Buffer.from('.lua')]);
  await writeFile(rawPath, 'hostile raw name\n');
  git(f.repositoryRoot, 'add', '--all'); git(f.repositoryRoot, 'commit', '-qm', 'unsupported raw path fixture');
  const baseSha = git(f.repositoryRoot, 'rev-parse', 'HEAD');
  const host = await openWorkspace(f.config);
  const reader = host.reader({ scope: ['lua'] });
  await assert.rejects(reader.diff(), errorCode('UNSUPPORTED'));
  await assert.rejects(host.snapshot(reader), errorCode('UNSUPPORTED'));
  await assert.rejects(host.createWorktree({ baseSha }), errorCode('UNSUPPORTED'));
  assert.deepEqual(await readdir(f.worktreeRoot), []);
  assert.deepEqual(await readdir(join(f.artifactRoot, 'snapshots')), []);
  assert.deepEqual(await readdir(join(f.artifactRoot, 'blobs')), []);
  assert.equal(git(f.repositoryRoot, 'status', '--porcelain'), '');
  assert.equal(git(f.repositoryRoot, 'rev-parse', 'HEAD'), baseSha);
  assert.deepEqual(await readFile(rawPath), Buffer.from('hostile raw name\n'));
  assert.equal(await readFile(join(f.repositoryRoot, 'lua/\uFFFD.lua'), 'utf8'), 'valid replacement name\n');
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

test('BOM base bytes survive public reads, materialization and retained snapshots', async (t) => {
  const path = '\uFEFFfolder/\uFEFFbase-\uFFFD.lua';
  const original = Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0x0a]);
  const f = await fixture(t, { [path]: original }, [path]);
  const repositoryReader = f.host.reader({ scope: ['\uFEFFfolder'] });
  assert.deepEqual(Buffer.from((await repositoryReader.read({ path })).bytes), original);
  assert.deepEqual((await repositoryReader.diff()).changes, []);
  const owned = await f.host.createWorktree({ baseSha: f.baseSha });
  const reader = f.host.reader({ worktree: owned, scope: ['\uFEFFfolder'] });
  const writer = f.host.writer(owned, { scope: [path] });
  const initial = await reader.read({ path });
  assert.deepEqual(Buffer.from(initial.bytes), original);
  assert.equal(initial.mode, '100755');
  assert.deepEqual((await reader.diff()).changes, []);
  const base = await f.host.snapshot(reader);
  assert.deepEqual(Buffer.from(await f.host.readSnapshotFile(base.id, path)), original);
  await writer.edit({ path, expectedVersion: initial.version, content: Buffer.from([0xef, 0xbb, 0xbf]) });
  const changed = await reader.diff();
  assert.equal(changed.changes[0]!.before!.digest, initial.digest);
  assert.equal(changed.changes[0]!.before!.size, original.length);
  const current = await f.host.snapshot(reader);
  assert.deepEqual(Buffer.from(await f.host.readSnapshotFile(current.id, path)), Buffer.from([0xef, 0xbb, 0xbf]));
  assert.deepEqual(Buffer.from(await f.host.readSnapshotFile(base.id, path)), original);
  assert.equal(git(f.repositoryRoot, 'status', '--porcelain'), '');
});

test('binary mode-only patches apply exact unchanged bytes and executable modes', async (t) => {
  for (const [before, after] of [['100644', '100755'], ['100755', '100644']] as const) await t.test(`${before} -> ${after}`, async (t) => {
    const content = Buffer.from([0, 0xff, 7]);
    await assertPatchTree(t, { 'mode.bin': { content, mode: before } }, { 'mode.bin': { content, mode: after } });
  });
});

test('binary and invalid UTF-8 content keeps digest descriptors without claiming an applicable text patch', async (t) => {
  const f = await fixture(t, {
    'binary.bin': Buffer.from([0, 1]), 'invalid.txt': Buffer.from([0xff]),
    'deleted.bin': Buffer.from([0, 4]), 'mode.bin': Buffer.from([0, 7]),
  });
  const owned = await f.host.createWorktree({ baseSha: f.baseSha });
  const reader = f.host.reader({ worktree: owned, scope: ['.'] });
  const writer = f.host.writer(owned, { scope: ['.'] });
  const before = new Map(await Promise.all(['binary.bin', 'invalid.txt', 'deleted.bin', 'mode.bin'].map(async (path) => [path, await reader.read({ path })] as const)));
  for (const [path, content] of [
    ['binary.bin', Buffer.from([0, 2])], ['invalid.txt', Buffer.from([0xfe])],
    ['deleted.bin', null], ['added.bin', Buffer.from([0, 3])],
  ] as const) {
    await writer.edit({ path, expectedVersion: before.get(path)?.version ?? null, content });
  }
  await chmod(join(f.pathOf(owned.id), 'mode.bin'), 0o755);
  const diff = await reader.diff();
  assert.deepEqual(diff.changes.map((change) => [change.path, change.kind]), [
    ['added.bin', 'add'], ['binary.bin', 'modify'], ['deleted.bin', 'delete'], ['invalid.txt', 'modify'], ['mode.bin', 'modify'],
  ]);
  for (const change of diff.changes) {
    const previous = before.get(change.path);
    assert.equal(change.before?.digest ?? null, previous?.digest ?? null);
    if (change.after) {
      const current = await reader.read({ path: change.path });
      assert.equal(change.after.digest, current.digest);
      assert.equal(change.after.size, current.bytes.length);
      assert.equal(change.after.mode, current.mode);
    }
  }
  assert.equal(diff.patch.match(/Binary files differ\n/g)?.length, 4);
  assert.equal(diff.patch.includes('@@'), false);
  assert.match(diff.patch, /old mode 100644\nnew mode 100755\n/);
  const snapshot = await f.host.snapshot(reader);
  assert.equal(snapshot.changeDigest, diff.changeDigest);
  assert.deepEqual(Buffer.from(await f.host.readSnapshotFile(snapshot.id, 'added.bin')), Buffer.from([0, 3]));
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
