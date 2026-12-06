import { constants } from 'node:fs';
import { link, lstat, mkdir, open, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { WorkspaceError } from './types.js';
import type { Limits, OperationOptions, SourceSnapshot } from './types.js';
import { capture, checkAbort, checkedPath, checkRoot, contained, isErrno, jsonDigest, literalPath, sha } from './safety.js';
import type { CapturedFile, Root } from './safety.js';

export function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
export class Artifacts {
  constructor(private readonly root: Root, private readonly limits: Readonly<Limits>) {}
  async initialize(): Promise<void> {
    for (const name of ['blobs', 'snapshots']) {
      await checkRoot(this.root);
      try { await mkdir(join(this.root.path, name), { mode: 0o700 }); }
      catch (error) { if (!isErrno(error, 'EEXIST')) throw error; }
      const path = await checkedPath(this.root, name);
      if (!(await lstat(path)).isDirectory()) throw new WorkspaceError('UNSAFE_PATH', 'Artifact namespace must be a directory');
    }
  }
  private async put(namespace: string, bytes: Buffer, options?: OperationOptions): Promise<string> {
    checkAbort(options);
    const digest = sha(bytes);
    const relative = `${namespace}/${digest}`;
    const target = await checkedPath(this.root, relative, true);
    try {
      const existing = await capture(this.root, relative, bytes.length, options);
      if (existing.digest !== digest) throw new WorkspaceError('INTEGRITY', 'Existing CAS bytes do not match their identity');
      return digest;
    } catch (error) { if (!(error instanceof WorkspaceError && error.code === 'NOT_FOUND')) throw error; }
    const tempRelative = `${namespace}/.vibemod-${randomUUID()}`;
    const temp = await checkedPath(this.root, tempRelative, true);
    const handle = await open(temp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
    const identity = await handle.stat({ bigint: true });
    try {
      await handle.writeFile(bytes);
      await handle.sync();
      await handle.chmod(0o444);
      checkAbort(options);
      await checkedPath(this.root, relative, true);
      await checkedPath(this.root, tempRelative);
      // A hard link publishes a complete immutable blob without ever replacing an existing identity.
      try { await link(temp, target); }
      catch (error) {
        if (!isErrno(error, 'EEXIST')) throw error;
        const existing = await capture(this.root, relative, bytes.length, options);
        if (existing.digest !== digest) throw new WorkspaceError('INTEGRITY', 'CAS collision or corruption');
      }
    } finally {
      await handle.close();
      const resolved = await checkedPath(this.root, tempRelative);
      contained(this.root.path, resolved);
      const stat = await lstat(resolved, { bigint: true });
      if (stat.dev !== identity.dev || stat.ino !== identity.ino) throw new WorkspaceError('UNSAFE_PATH', 'Artifact temporary file identity changed');
      await unlink(resolved);
    }
    return digest;
  }
  async store(body: Omit<SourceSnapshot, 'id'>, files: readonly CapturedFile[], options?: OperationOptions): Promise<SourceSnapshot> {
    for (const file of files) await this.put('blobs', file.bytes, options);
    const bytes = Buffer.from(JSON.stringify(body));
    if (bytes.length > this.limits.maxGitOutputBytes) throw new WorkspaceError('LIMIT', 'Snapshot manifest exceeds the byte limit');
    const id = `sha256:${await this.put('snapshots', bytes, options)}`;
    return freeze({ id, ...body });
  }
  async read(id: string, options?: OperationOptions): Promise<SourceSnapshot> {
    if (typeof id !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(id)) throw new WorkspaceError('INVALID_REQUEST', 'Invalid source snapshot identity');
    const manifest = await capture(this.root, `snapshots/${id.slice(7)}`, this.limits.maxGitOutputBytes, options);
    if (manifest.digest !== id.slice(7)) throw new WorkspaceError('INTEGRITY', 'Source snapshot manifest is corrupt');
    let body: Omit<SourceSnapshot, 'id'>;
    try {
      body = JSON.parse(manifest.bytes.toString('utf8')) as Omit<SourceSnapshot, 'id'>;
      if (body.schemaVersion !== 1 || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(body.baseSha) ||
          !Array.isArray(body.files) || body.files.length > this.limits.maxFiles ||
          !Array.isArray(body.changes) || body.changes.length > this.limits.maxFiles * 2 ||
          !Array.isArray(body.sourcePaths) || !Array.isArray(body.excludedPaths)) throw new Error();
      for (const file of body.files) {
        literalPath(file.path);
        if (!/^[a-f0-9]{64}$/.test(file.digest) || !['100644', '100755'].includes(file.mode) ||
            !Number.isSafeInteger(file.size) || file.size < 0 || file.size > this.limits.maxFileBytes) throw new Error();
      }
      if (body.treeDigest !== jsonDigest(body.files) || body.changeDigest !== jsonDigest(body.changes)) throw new Error();
    } catch { throw new WorkspaceError('INTEGRITY', 'Invalid source snapshot manifest'); }
    return freeze({ id, ...body });
  }
  async file(id: string, path: string, options?: OperationOptions): Promise<Uint8Array> {
    literalPath(path);
    const snapshot = await this.read(id, options);
    const file = snapshot.files.find((entry) => entry.path === path);
    if (!file) throw new WorkspaceError('NOT_FOUND', 'File is not present in this source snapshot');
    const result = await capture(this.root, `blobs/${file.digest}`, this.limits.maxFileBytes, options);
    if (result.digest !== file.digest || result.size !== file.size) throw new WorkspaceError('INTEGRITY', 'Source snapshot blob is corrupt');
    return result.bytes;
  }
}
