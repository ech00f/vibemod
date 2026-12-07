import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { openWorkspace } from '@vibemod/workspace';

const temporaryParent = await realpath(tmpdir());
const root = await mkdtemp(join(temporaryParent, 'vibemod-workspace-smoke-'));
const identity = await lstat(root, { bigint: true });
const repositoryRoot = join(root, 'repository');
const worktreeRoot = join(root, 'owned-worktrees');
const artifactRoot = join(root, 'source-artifacts');
const config = { repositoryRoot, worktreeRoot, artifactRoot };
const options = { signal: AbortSignal.timeout(30_000) };
const deadline = setTimeout(() => {
  console.error(`FAIL workspace smoke exceeded 45s; disposable fixture preserved at ${root}`);
  process.exit(1);
}, 45_000);
const gitEnvironment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
Object.assign(gitEnvironment, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '' });
function git(cwd, args, input) {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.autocrlf=false', '-c', 'commit.gpgSign=false', ...args], {
    cwd, env: gitEnvironment, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 5_000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024,
  }).trimEnd();
}
const text = bytes => Buffer.from(bytes).toString('utf8');
let passed = false;

try {
  await Promise.all([repositoryRoot, worktreeRoot, artifactRoot].map(path => mkdir(path)));
  await mkdir(join(repositoryRoot, 'src'));
  git(repositoryRoot, ['init', '--quiet', '--initial-branch=smoke', '--object-format=sha1', '--template=']);
  git(repositoryRoot, ['config', 'user.name', 'VibeMod Workspace Smoke']);
  git(repositoryRoot, ['config', 'user.email', 'workspace-smoke@example.invalid']);
  const original = 'isolated source fixture\n';
  const updated = 'edited isolated source fixture\n';
  await writeFile(join(repositoryRoot, 'src/message.txt'), original);
  await writeFile(join(repositoryRoot, 'src/old.txt'), 'nonempty removal fixture\n');
  git(repositoryRoot, ['add', '--', 'src']);
  git(repositoryRoot, ['commit', '--quiet', '--message', 'isolated smoke baseline']);
  const baseSha = git(repositoryRoot, ['rev-parse', 'HEAD']);

  const host = await openWorkspace(config);
  const owned = await host.createWorktree({ baseSha }, options);
  const reader = host.reader({ worktree: owned, scope: ['src'] });
  const writer = host.writer(owned, { scope: ['src'] });
  const ownedPath = join(worktreeRoot, owned.id);
  assert.equal(git(ownedPath, ['rev-parse', 'HEAD']), baseSha);
  assert.equal(git(ownedPath, ['branch', '--show-current']), '');
  assert.equal(git(ownedPath, ['status', '--porcelain']), '');
  assert.equal(text((await reader.read({ path: 'src/message.txt' }, options)).bytes), original);
  assert.deepEqual((await reader.list({}, options)).entries.map(file => file.path), ['src/message.txt', 'src/old.txt']);
  assert.equal((await reader.search({ query: 'isolated' }, options)).matches[0].path, 'src/message.txt');
  const initial = await host.snapshot(reader, options);
  assert.deepEqual(initial.changes, []);

  const file = await reader.read({ path: 'src/message.txt' }, options);
  const edit = await writer.edit({ path: file.path, expectedVersion: file.version, content: updated }, options);
  const changed = await reader.read({ path: file.path }, options);
  assert.equal(changed.version, edit.version);
  assert.notEqual(changed.version, file.version);
  assert.equal(text(changed.bytes), updated);
  await writer.edit({ path: 'src/new.txt', expectedVersion: null, content: 'nonempty addition fixture\n' }, options);
  const removed = await reader.read({ path: 'src/old.txt' }, options);
  await writer.edit({ path: removed.path, expectedVersion: removed.version, content: null }, options);

  const snapshot = await host.snapshot(reader, options);
  const diff = await reader.diff({ baseSha }, options);
  assert.equal(snapshot.baseSha, baseSha);
  assert.equal(diff.treeDigest, snapshot.treeDigest);
  assert.equal(diff.changeDigest, snapshot.changeDigest);
  assert.deepEqual(diff.changes.map(change => [change.path, change.kind]), [
    ['src/message.txt', 'modify'], ['src/new.txt', 'add'], ['src/old.txt', 'delete'],
  ]);
  assert.equal((await host.snapshot(reader, options)).id, snapshot.id);
  assert.equal(text(await host.readSnapshotFile(initial.id, file.path, options)), original);
  assert.equal(text(await host.readSnapshotFile(snapshot.id, file.path, options)), updated);
  assert.deepEqual(await host.readSnapshot(snapshot.id, options), snapshot);
  assert.match(snapshot.id, /^sha256:[a-f0-9]{64}$/);

  // Verify the generated patch against another real, isolated Git worktree.
  const materialized = await host.createWorktree({ baseSha }, options);
  const materializedPath = join(worktreeRoot, materialized.id);
  git(materializedPath, ['apply', '--check', '-'], diff.patch);
  git(materializedPath, ['apply', '-'], diff.patch);
  const appliedReader = host.reader({ worktree: materialized, scope: ['src'] });
  const applied = await host.snapshot(appliedReader, options);
  assert.equal(applied.treeDigest, snapshot.treeDigest);
  assert.equal(applied.changeDigest, snapshot.changeDigest);
  assert.equal(applied.id, snapshot.id);

  await writer.edit({ path: file.path, expectedVersion: changed.version, content: 'later live edit\n' }, options);
  assert.equal(text(await host.readSnapshotFile(snapshot.id, file.path, options)), updated);
  const reopened = await openWorkspace(config);
  assert.deepEqual(await reopened.readSnapshot(snapshot.id, options), snapshot);
  assert.equal(text(await reopened.readSnapshotFile(snapshot.id, file.path, options)), updated);
  assert.equal(text((await host.reader({ scope: ['src'] }).read({ path: file.path }, options)).bytes), original);
  assert.equal(await readFile(join(repositoryRoot, file.path), 'utf8'), original);
  assert.equal(git(repositoryRoot, ['rev-parse', 'HEAD']), baseSha);
  assert.equal(git(repositoryRoot, ['status', '--porcelain']), '');

  const clean = await host.createWorktree({ baseSha }, options);
  await host.removeWorktree(clean, options);
  passed = true;
  console.log(`PASS workspace ${process.version}: public compiled ESM; isolated Git/worktree/CAS; scoped source read/list/search, expectedVersion edit, immutable/reopened snapshots and Git patch materialization; normal fixture paths only; edge regressions are checked by the package suite; runtime delivery remains unverified`);
} finally {
  clearTimeout(deadline);
  if (passed) {
    const target = await realpath(root);
    const current = await lstat(target, { bigint: true });
    assert.equal(target, resolve(root));
    assert.equal(dirname(target), temporaryParent);
    assert.ok(basename(target).startsWith('vibemod-workspace-smoke-'));
    assert.equal(current.dev, identity.dev);
    assert.equal(current.ino, identity.ino);
    // This entire disposable repository, its worktrees and CAS were created by this run.
    await rm(target, { recursive: true });
  } else {
    console.error(`Workspace smoke failed; disposable fixture preserved at ${root}`);
  }
}
