import { constants } from 'node:fs';
import { lstat, mkdir, open, opendir, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join, relative } from 'node:path';
import { Artifacts, freeze } from './artifacts.js';
import { git } from './git.js';
import { baseTree, changesBetween, identities, inventory, patchFor, sourceFile, stableInventory, walk } from './source.js';
import type { Context } from './source.js';
import { WorkspaceError } from './types.js';
import type { FileEntry, OperationOptions, OwnedWorktree, ScopeGrant, SourceSnapshot, WorkspaceConfig, WorkspaceHost, WorkspaceReader, WorkspaceWriter } from './types.js';
import { authorize, capture, checkAbort, checkedPath, checkRoot, commitSha, contained, exclusionRules, grantScope, isErrno, limitsFrom, literalPath, request, serialized, sha, trustedRoot } from './safety.js';
import type { CapturedFile, Root } from './safety.js';
export * from './types.js';

interface Owned {
  handle: OwnedWorktree;
  root: Root;
  baseSha: string;
  metadata: string;
  initial: readonly CapturedFile[];
  removed: boolean;
}
function resultLimit(value: unknown, ceiling: number): number {
  if (value === undefined) return ceiling;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > ceiling) throw new WorkspaceError('INVALID_REQUEST', 'Result limit is outside the configured bounds');
  return value;
}
async function maybeCapture(context: Context, path: string, options?: OperationOptions): Promise<CapturedFile | null> {
  try { return await capture(context.root, path, context.limits.maxFileBytes, options); }
  catch (error) { if (error instanceof WorkspaceError && error.code === 'NOT_FOUND') return null; throw error; }
}
function fileEntry(file: CapturedFile): FileEntry { return { path: file.path, size: file.size, mode: file.mode }; }

/** This factory and its host are trusted infrastructure. Give agents only the issued read/writer handles. */
export async function openWorkspace(config: WorkspaceConfig): Promise<WorkspaceHost> {
  const limits = limitsFrom(config.limits);
  if (config.excludedPaths !== undefined && (!Array.isArray(config.excludedPaths) || config.excludedPaths.length > 100)) throw new WorkspaceError('INVALID_REQUEST', 'Trusted exclusions must be a bounded array');
  const extra = Object.freeze([...new Set((config.excludedPaths ?? []).map((path) => literalPath(path)))].sort());
  const repository = await trustedRoot(config.repositoryRoot);
  const worktrees = await trustedRoot(config.worktreeRoot);
  const artifactRoot = await trustedRoot(config.artifactRoot);
  const roots = [repository, worktrees, artifactRoot];
  for (const [index, root] of roots.entries()) for (const other of roots.slice(index + 1)) {
    const a = relative(root.path, other.path); const b = relative(other.path, root.path);
    if (a === '' || (a !== '..' && !a.startsWith('../')) || (b !== '..' && !b.startsWith('../'))) {
      throw new WorkspaceError('INVALID_REQUEST', 'Source, worktree, and artifact roots must be disjoint');
    }
  }
  const actualRoot = (await git(repository.path, { kind: 'root' }, limits)).toString('utf8').trimEnd();
  if (actualRoot !== repository.path) throw new WorkspaceError('INVALID_REQUEST', 'Repository root must be the Git top level');
  const initialSha = commitSha((await git(repository.path, { kind: 'head' }, limits)).toString('utf8').trim());
  const owned = new WeakMap<OwnedWorktree, Owned>();
  const readers = new WeakMap<WorkspaceReader, Context>();
  const artifacts = new Artifacts(artifactRoot, limits);
  await artifacts.initialize();
  function getOwned(handle: OwnedWorktree): Owned {
    const result = handle && typeof handle === 'object' ? owned.get(handle) : undefined;
    if (!result || result.removed) throw new WorkspaceError('DENIED', 'Worktree capability was not created by this host or was removed');
    return result;
  }
  async function guardOwned(state: Owned): Promise<void> {
    if (state.removed) throw new WorkspaceError('DENIED', 'Owned worktree has been removed');
    await checkRoot(worktrees);
    contained(worktrees.path, state.root.path);
    await checkRoot(state.root);
    const marker = await capture(state.root, '.git', 4096);
    if (marker.digest !== state.metadata) throw new WorkspaceError('UNSAFE_PATH', 'Owned worktree metadata identity changed');
  }
  function contextFor(grant: ScopeGrant & { worktree?: OwnedWorktree }): Context {
    request(grant, ['scope', 'worktree']);
    const state = grant.worktree === undefined ? undefined : getOwned(grant.worktree);
    return { root: state?.root ?? repository, baseSha: state?.baseSha ?? initialSha, scope: grantScope(grant.scope, extra), extra, limits };
  }
  function reader(grant: ScopeGrant & { worktree?: OwnedWorktree }): WorkspaceReader {
    const context = contextFor(grant);
    const handle: WorkspaceReader = Object.freeze<WorkspaceReader>({
      async read(input, options) {
        request(input, ['path']);
        const path = literalPath(input.path);
        authorize(path, context.scope, extra);
        const file = await capture(context.root, path, limits.maxFileBytes, options);
        return Object.freeze({ ...fileEntry(file), bytes: file.bytes, digest: file.digest, version: file.version });
      },
      async list(input = {}, options) {
        request(input, ['path', 'limit']);
        const path = literalPath(input.path ?? '.', true);
        const limit = resultLimit(input.limit, limits.maxResults);
        const entries = await walk(context, path, options);
        return freeze({ entries: entries.slice(0, limit), truncated: entries.length > limit });
      },
      async search(input, options) {
        request(input, ['query', 'path', 'limit', 'caseSensitive']);
        if (typeof input.query !== 'string' || !input.query || Buffer.byteLength(input.query) > 256 || /[\r\n\0]/.test(input.query)) throw new WorkspaceError('INVALID_REQUEST', 'Search requires a bounded literal single-line query');
        if (input.caseSensitive !== undefined && typeof input.caseSensitive !== 'boolean') throw new WorkspaceError('INVALID_REQUEST', 'Invalid caseSensitive flag');
        const limit = resultLimit(input.limit, limits.maxResults);
        const entries = await walk(context, literalPath(input.path ?? '.', true), options);
        const query = input.caseSensitive === false ? input.query.toLowerCase() : input.query;
        const matches: { path: string; line: number; column: number; preview: string }[] = [];
        let scannedBytes = 0; let skippedLargeFiles = 0; let truncated = false;
        outer: for (const entry of entries) {
          checkAbort(options);
          if (entry.size > limits.maxFileBytes) { skippedLargeFiles++; continue; }
          if (scannedBytes + entry.size > limits.maxSearchBytes) { truncated = true; break; }
          const file = await capture(context.root, entry.path, Math.min(limits.maxFileBytes, limits.maxSearchBytes - scannedBytes), options);
          scannedBytes += file.size;
          if (file.bytes.includes(0)) continue;
          let text: string;
          try { text = new TextDecoder('utf-8', { fatal: true }).decode(file.bytes); } catch { continue; }
          let line = 0;
          for (const value of text.split('\n')) {
            line++;
            const searchable = input.caseSensitive === false ? value.toLowerCase() : value;
            let position = 0;
            while ((position = searchable.indexOf(query, position)) !== -1) {
              if (matches.length === limit) { truncated = true; break outer; }
              matches.push({ path: entry.path, line, column: position + 1, preview: value.slice(Math.max(0, position - 80), position + 240) });
              position += Math.max(1, query.length);
            }
          }
        }
        return freeze({ matches, truncated, scannedBytes, skippedLargeFiles });
      },
      async diff(input = {}, options) {
        request(input, ['baseSha']);
        return serialized(context.root.path, async () => {
          const baseSha = commitSha(input.baseSha ?? context.baseSha);
          const before = await baseTree(context, baseSha, options);
          const after = await stableInventory(context, options);
          const changes = changesBetween(before.files, after);
          return freeze({ baseSha, ...identities(after, changes), changes, patch: patchFor(changes, before.files, after, limits.maxDiffBytes) });
        });
      },
    });
    readers.set(handle, context);
    return handle;
  }
  function writer(handle: OwnedWorktree, grant: ScopeGrant): WorkspaceWriter {
    request(grant, ['scope']);
    const state = getOwned(handle);
    const context: Context = { root: state.root, baseSha: state.baseSha, scope: grantScope(grant.scope, extra), extra, limits };
    return Object.freeze<WorkspaceWriter>({
      async edit(input, options) {
        request(input, ['path', 'expectedVersion', 'content']);
        const path = literalPath(input.path);
        authorize(path, context.scope, extra);
        if (!(input.expectedVersion === null || typeof input.expectedVersion === 'string' && /^[a-f0-9]{64}$/.test(input.expectedVersion))) throw new WorkspaceError('INVALID_REQUEST', 'Expected an actual file version or null');
        if (!(input.content === null || typeof input.content === 'string' || input.content instanceof Uint8Array)) throw new WorkspaceError('INVALID_REQUEST', 'Content must be text, bytes, or null');
        const size = input.content === null ? 0 : typeof input.content === 'string' ? Buffer.byteLength(input.content) : input.content.byteLength;
        if (size > limits.maxFileBytes) throw new WorkspaceError('LIMIT', 'Edit exceeds the file byte limit');
        const bytes = input.content === null ? null : Buffer.from(input.content);
        const expected = input.expectedVersion;
        return serialized(state.root.path, async () => {
          checkAbort(options);
          await guardOwned(state);
          authorize(path, context.scope, extra);
          const original = await maybeCapture(context, path, options);
          if ((original?.version ?? null) !== expected) throw new WorkspaceError('CONFLICT', 'Source version is stale; external edits were preserved');
          if (bytes === null && original === null) throw new WorkspaceError('NOT_FOUND', 'Cannot delete an absent source file');
          const absolute = await checkedPath(state.root, path, true);
          if (bytes === null) {
            checkAbort(options);
            await guardOwned(state);
            const latest = await maybeCapture(context, path, options);
            if ((latest?.version ?? null) !== expected) throw new WorkspaceError('CONFLICT', 'Source changed before deletion');
            await checkedPath(state.root, path);
            contained(state.root.path, absolute);
            await unlink(absolute);
            return { version: null, digest: null };
          }
          const temp = join(dirname(absolute), `.vibemod-edit-${randomUUID()}`);
          const tempRelative = relative(state.root.path, temp).split('\\').join('/');
          const checkedTemp = await checkedPath(state.root, tempRelative, true);
          const tempHandle = await open(checkedTemp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
          const tempIdentity = await tempHandle.stat({ bigint: true });
          let published = false;
          try {
            await tempHandle.writeFile(bytes);
            await tempHandle.sync();
            await tempHandle.chmod(original?.mode === '100755' ? 0o755 : 0o644);
            checkAbort(options);
            await guardOwned(state);
            const latest = await maybeCapture(context, path, options);
            if ((latest?.version ?? null) !== expected) throw new WorkspaceError('CONFLICT', 'Source changed before atomic publication');
            await checkedPath(state.root, path, true);
            await checkedPath(state.root, tempRelative);
            contained(state.root.path, absolute);
            contained(state.root.path, checkedTemp);
            await rename(checkedTemp, absolute);
            published = true;
          } finally {
            await tempHandle.close();
            if (!published) {
              const resolved = await checkedPath(state.root, tempRelative);
              contained(state.root.path, resolved);
              const stat = await lstat(resolved, { bigint: true });
              if (stat.dev !== tempIdentity.dev || stat.ino !== tempIdentity.ino) throw new WorkspaceError('UNSAFE_PATH', 'Edit temporary file identity changed');
              await unlink(resolved);
            }
          }
          const current = await capture(state.root, path, limits.maxFileBytes);
          if (current.digest !== sha(bytes)) throw new WorkspaceError('CONFLICT', 'Source changed after publication; latest bytes preserved');
          return { version: current.version, digest: current.digest };
        });
      },
    });
  }
  async function createWorktree(input: { baseSha: string }, options?: OperationOptions): Promise<OwnedWorktree> {
    request(input, ['baseSha']);
    const baseSha = commitSha(input.baseSha);
    checkAbort(options);
    await checkRoot(repository); await checkRoot(worktrees);
    const verified = (await git(repository.path, { kind: 'verify', sha: baseSha }, limits, options)).toString('utf8').trim();
    if (verified !== baseSha) throw new WorkspaceError('INVALID_REQUEST', 'Base SHA must identify a commit directly');
    const base = await baseTree({ root: repository, baseSha, scope: ['.'], extra, limits }, baseSha, options);
    const id = randomUUID();
    const path = await checkedPath(worktrees, id, true);
    checkAbort(options);
    await mkdir(path, { mode: 0o700 });
    try {
      const root = await trustedRoot(path);
      await git(repository.path, { kind: 'add', sha: baseSha, path }, limits, options);
      await git(path, { kind: 'index', sha: baseSha }, limits, options);
      // Missing excluded files remain absent and do not appear as source deletions in Git's ordinary index view.
      for (let index = 0; index < base.excluded.length; index += 100) {
        await git(path, { kind: 'skip', paths: base.excluded.slice(index, index + 100) }, limits, options);
      }
      for (const file of base.files) {
        checkAbort(options);
        await checkRoot(root);
        const parent = dirname(file.path);
        if (parent !== '.') {
          let current = '';
          for (const part of parent.split('/')) {
            current = current ? `${current}/${part}` : part;
            const directory = await checkedPath(root, current, true);
            try { await mkdir(directory, { mode: 0o755 }); } catch (error) { if (!isErrno(error, 'EEXIST')) throw error; }
            if (!(await lstat(await checkedPath(root, current))).isDirectory()) throw new WorkspaceError('UNSAFE_PATH', 'Worktree source parent is not a directory');
          }
        }
        const target = await checkedPath(root, file.path, true);
        const handle = await open(target, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, file.mode === '100755' ? 0o755 : 0o644);
        try { await handle.writeFile(file.bytes); } finally { await handle.close(); }
      }
      const marker = await capture(root, '.git', 4096);
      const handle: OwnedWorktree = Object.freeze({ id, baseSha });
      owned.set(handle, { handle, root, baseSha, metadata: marker.digest, initial: base.files, removed: false });
      return handle;
    } catch (error) {
      // Never force-delete a partially created directory or worktree on a failed/cancelled Git operation.
      throw new WorkspaceError(error instanceof WorkspaceError ? error.code : 'GIT', `Owned worktree creation did not finish; preserve ${id} for trusted reconciliation`, id);
    }
  }
  async function removeWorktree(handle: OwnedWorktree, options?: OperationOptions): Promise<void> {
    const state = getOwned(handle);
    return serialized(state.root.path, async () => {
      checkAbort(options);
      await guardOwned(state);
      await checkRoot(repository);
      const currentHead = (await git(state.root.path, { kind: 'head' }, limits, options)).toString('utf8').trim();
      const branch = await git(state.root.path, { kind: 'branch' }, limits, options);
      if (currentHead !== state.baseSha || branch.length) throw new WorkspaceError('CONFLICT', 'Changed worktree Git identity preserved for integration');
      // Git removal runs its own cleanliness check. Refuse drivers that could execute while hashing files.
      const filters = await git(state.root.path, { kind: 'filters' }, limits, options);
      const repositoryFilters = await git(repository.path, { kind: 'filters' }, limits, options);
      if (filters.length || repositoryFilters.length) throw new WorkspaceError('UNSUPPORTED', 'Cleanup with configured Git filter drivers is unsupported; owned worktree preserved');
      const context: Context = { root: state.root, baseSha: state.baseSha, scope: ['.'], extra: [], limits };
      const expectedDirectories = new Set<string>();
      for (const file of state.initial) {
        let parent = dirname(file.path);
        while (parent !== '.') { expectedDirectories.add(parent); parent = dirname(parent); }
      }
      let visited = 0;
      async function verifyDirectories(path: string): Promise<void> {
        const absolute = await checkedPath(state.root, path);
        const directory = await opendir(absolute);
        for await (const entry of directory) {
          checkAbort(options);
          if (++visited > limits.maxEntries) throw new WorkspaceError('LIMIT', 'Cleanup scan exceeds the entry limit');
          const child = path === '.' ? entry.name : `${path}/${entry.name}`;
          if (child === '.git') continue;
          const checked = await checkedPath(state.root, child);
          if ((await lstat(checked)).isDirectory()) {
            if (!expectedDirectories.has(child)) throw new WorkspaceError('CONFLICT', 'Unexpected directory preserved in owned worktree');
            await verifyDirectories(child);
          }
        }
      }
      await verifyDirectories('.');
      const entries = await walk(context, '.', options, true);
      // Reject unexpected paths from metadata alone; excluded credentials/data are never opened even during cleanup.
      if (JSON.stringify(entries) !== JSON.stringify(state.initial.map(fileEntry))) throw new WorkspaceError('CONFLICT', 'Dirty owned worktree preserved for integration');
      const expected = state.initial.map(sourceFile);
      const actual: ReturnType<typeof sourceFile>[] = [];
      let bytes = 0;
      for (const entry of entries) {
        const file = await capture(state.root, entry.path, Math.min(limits.maxFileBytes, limits.maxSnapshotBytes - bytes), options);
        bytes += file.size;
        actual.push(sourceFile(file));
      }
      if (JSON.stringify(expected) !== JSON.stringify(actual)) throw new WorkspaceError('CONFLICT', 'Dirty owned worktree preserved for integration');
      // A second content scan fences cooperative writers; POSIX does not provide conditional directory removal.
      if (JSON.stringify((await inventory(context, options)).map(sourceFile)) !== JSON.stringify(actual)) throw new WorkspaceError('CONFLICT', 'Owned worktree changed during cleanup');
      await guardOwned(state);
      contained(worktrees.path, state.root.path);
      await checkRoot(repository);
      await git(repository.path, { kind: 'remove', path: state.root.path }, limits, options);
      state.removed = true;
    });
  }
  async function snapshot(handle: WorkspaceReader, options?: OperationOptions): Promise<SourceSnapshot> {
    const context = readers.get(handle);
    if (!context) throw new WorkspaceError('DENIED', 'Reader capability was not issued by this host');
    return serialized(context.root.path, async () => {
      const before = await baseTree(context, context.baseSha, options);
      const observedExclusions = new Set<string>();
      const files = await stableInventory({ ...context, observedExclusions }, options);
      const changes = changesBetween(before.files, files);
      const body: Omit<SourceSnapshot, 'id'> = {
        schemaVersion: 1, baseSha: context.baseSha, sourcePaths: [...context.scope], ...identities(files, changes),
        excludedPaths: [...new Set([...exclusionRules, ...extra, ...before.excluded, ...observedExclusions])].sort(), files: files.map(sourceFile), changes,
      };
      // Retain both sides so all content digests in change records refer to stored source blobs.
      return artifacts.store(body, [...before.files, ...files], options);
    });
  }
  return Object.freeze({ reader, writer, createWorktree, removeWorktree, snapshot,
    readSnapshot: (id: string, options?: OperationOptions) => artifacts.read(id, options),
    readSnapshotFile: (id: string, path: string, options?: OperationOptions) => artifacts.file(id, path, options),
  });
}
