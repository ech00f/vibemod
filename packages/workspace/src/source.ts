import { lstat, opendir } from 'node:fs/promises';
import { git } from './git.js';
import { WorkspaceError } from './types.js';
import type { FileEntry, Limits, OperationOptions, SourceChange, SourceFile } from './types.js';
import { authorize, capture, checkAbort, checkedPath, checkRoot, commitSha, excluded, jsonDigest, literalPath, relevant, sha, under } from './safety.js';
import type { CapturedFile, Root } from './safety.js';

export interface Context { root: Root; baseSha: string; scope: readonly string[]; extra: readonly string[]; limits: Readonly<Limits>; observedExclusions?: Set<string> }
export async function walk(context: Context, path = '.', options?: OperationOptions, all = false): Promise<FileEntry[]> {
  const { root, scope, extra, limits } = context;
  authorize(path, scope, extra, true);
  let visited = 0;
  const entries: FileEntry[] = [];
  async function visit(path: string): Promise<void> {
    checkAbort(options);
    if (++visited > limits.maxEntries) throw new WorkspaceError('LIMIT', 'Directory scan exceeds the entry limit');
    if (path !== '.') {
      if (all && path === '.git' || !all && !relevant(path, scope)) return;
      if (!all && excluded(path, extra)) { context.observedExclusions?.add(path); return; }
      literalPath(path);
    }
    const absolute = await checkedPath(root, path);
    const stat = await lstat(absolute, { bigint: true });
    if (stat.isSymbolicLink()) throw new WorkspaceError('UNSAFE_PATH', 'Symbolic links are not source paths');
    if (stat.isDirectory()) {
      // Latin-1 preserves entry bytes until strict UTF-8 validation, avoiding replacement-name aliases.
      const directory = await opendir(absolute, { encoding: 'latin1' });
      for await (const entry of directory) {
        let name: string;
        try { name = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.from(entry.name, 'latin1')); }
        catch { throw new WorkspaceError('UNSUPPORTED', 'Source directory entry names must be UTF-8'); }
        await visit(path === '.' ? name : `${path}/${name}`);
      }
    } else {
      if (!stat.isFile()) throw new WorkspaceError('UNSAFE_PATH', 'Only regular source files are supported');
      if (!all && !scope.some((prefix) => under(path, prefix))) return;
      if (entries.length >= limits.maxFiles || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new WorkspaceError('LIMIT', 'Source file count or size exceeds the limit');
      entries.push({ path, size: Number(stat.size), mode: (stat.mode & 0o111n) !== 0n ? '100755' : '100644' });
    }
  }
  await visit(path);
  return entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}
export async function inventory(context: Context, options?: OperationOptions): Promise<CapturedFile[]> {
  const entries = await walk(context, '.', options);
  let total = 0;
  const files: CapturedFile[] = [];
  for (const entry of entries) {
    if (entry.size > context.limits.maxSnapshotBytes - total) throw new WorkspaceError('LIMIT', 'Selected source exceeds the snapshot byte limit');
    const file = await capture(context.root, entry.path, Math.min(context.limits.maxFileBytes, context.limits.maxSnapshotBytes - total), options);
    total += file.size;
    files.push(file);
  }
  return files;
}
export async function stableInventory(context: Context, options?: OperationOptions): Promise<CapturedFile[]> {
  const first = await inventory(context, options);
  const second = await inventory(context, options);
  if (JSON.stringify(first.map((file) => [file.path, file.version])) !== JSON.stringify(second.map((file) => [file.path, file.version]))) {
    throw new WorkspaceError('CONFLICT', 'Selected source changed while capturing it');
  }
  return first;
}
export interface BaseTree { files: CapturedFile[]; excluded: string[] }
export async function baseTree(context: Context, baseSha: string, options?: OperationOptions): Promise<BaseTree> {
  commitSha(baseSha);
  await checkRoot(context.root);
  const output = await git(context.root.path, { kind: 'tree', sha: baseSha }, context.limits, options);
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(output); }
  catch { throw new WorkspaceError('UNSUPPORTED', 'Git source paths must be UTF-8'); }
  const files: CapturedFile[] = [];
  const omitted: string[] = [];
  let total = 0;
  let entries = 0;
  for (const entry of text.split('\0')) {
    checkAbort(options);
    if (!entry) continue;
    if (++entries > context.limits.maxEntries) throw new WorkspaceError('LIMIT', 'Git source tree exceeds the entry limit');
    const match = /^(\d{6}) (blob|commit) ([a-f0-9]{40}|[a-f0-9]{64})\t(.+)$/s.exec(entry);
    if (!match) throw new WorkspaceError('UNSUPPORTED', 'Unsupported Git tree entry');
    const [, mode, type, oid, path] = match as unknown as [string, string, string, string, string];
    if (!context.scope.some((prefix) => under(path, prefix))) continue;
    if (excluded(path, context.extra)) { omitted.push(path); continue; }
    literalPath(path);
    if (type !== 'blob' || !['100644', '100755'].includes(mode)) throw new WorkspaceError('UNSUPPORTED', 'Symlinks and submodules cannot be materialized as source');
    if (files.length >= context.limits.maxFiles) throw new WorkspaceError('LIMIT', 'Git source tree exceeds the file limit');
    const bytes = await git(context.root.path, { kind: 'blob', sha: oid }, { ...context.limits, maxGitOutputBytes: Math.min(context.limits.maxGitOutputBytes, context.limits.maxFileBytes, context.limits.maxSnapshotBytes - total) }, options);
    total += bytes.length;
    if (total > context.limits.maxSnapshotBytes) throw new WorkspaceError('LIMIT', 'Git source tree exceeds the snapshot byte limit');
    files.push({ path, mode: mode as '100644' | '100755', bytes, size: bytes.length, digest: sha(bytes), version: '' });
  }
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { files, excluded: omitted };
}
export function sourceFile(file: CapturedFile): SourceFile {
  return { path: file.path, mode: file.mode, size: file.size, digest: file.digest };
}
export function changesBetween(before: readonly CapturedFile[], after: readonly CapturedFile[]): SourceChange[] {
  const old = new Map(before.map((file) => [file.path, sourceFile(file)]));
  const current = new Map(after.map((file) => [file.path, sourceFile(file)]));
  return [...new Set([...old.keys(), ...current.keys()])].sort().flatMap((path): SourceChange[] => {
    const a = old.get(path) ?? null;
    const b = current.get(path) ?? null;
    if (a?.digest === b?.digest && a?.mode === b?.mode) return [];
    return [{ path, kind: a === null ? 'add' : b === null ? 'delete' : 'modify', before: a, after: b }];
  });
}
export function identities(files: readonly CapturedFile[], changes: readonly SourceChange[]): { treeDigest: string; changeDigest: string } {
  return { treeDigest: jsonDigest(files.map(sourceFile)), changeDigest: jsonDigest(changes) };
}
function text(bytes: Buffer): string | undefined {
  if (bytes.includes(0)) return undefined;
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return undefined; }
}
function lines(content: string): string[] {
  if (!content) return [];
  const result = content.split('\n');
  if (content.endsWith('\n')) result.pop();
  return result;
}
export function patchFor(changes: readonly SourceChange[], before: readonly CapturedFile[], after: readonly CapturedFile[], maxBytes: number): string {
  const old = new Map(before.map((file) => [file.path, file.bytes]));
  const current = new Map(after.map((file) => [file.path, file.bytes]));
  const chunks: string[] = [];
  let count = 0;
  function append(value: string): void {
    count += Buffer.byteLength(value);
    if (count > maxBytes) throw new WorkspaceError('LIMIT', 'Diff exceeds the byte limit');
    chunks.push(value);
  }
  for (const change of changes) {
    const a = old.get(change.path) ?? Buffer.alloc(0);
    const b = current.get(change.path) ?? Buffer.alloc(0);
    const aPath = JSON.stringify(`a/${change.path}`);
    const bPath = JSON.stringify(`b/${change.path}`);
    append(`diff --git ${aPath} ${bPath}\n`);
    if (!change.before) append(`new file mode ${change.after!.mode}\n`);
    else if (!change.after) append(`deleted file mode ${change.before.mode}\n`);
    else if (change.before.mode !== change.after.mode) append(`old mode ${change.before.mode}\nnew mode ${change.after.mode}\n`);
    if (a.equals(b)) continue;
    const aText = text(a); const bText = text(b);
    if (aText === undefined || bText === undefined) { append('Binary files differ\n'); continue; }
    const aLines = lines(aText); const bLines = lines(bText);
    append(`--- ${change.before ? aPath : '/dev/null'}\n+++ ${change.after ? bPath : '/dev/null'}\n`);
    append(`@@ -${aLines.length ? 1 : 0},${aLines.length} +${bLines.length ? 1 : 0},${bLines.length} @@\n`);
    for (const [prefix, content, values] of [['-', aText, aLines], ['+', bText, bLines]] as const) {
      values.forEach((line) => append(`${prefix}${line}\n`));
      if (values.length && !content.endsWith('\n')) append('\\ No newline at end of file\n');
    }
  }
  return chunks.join('');
}
