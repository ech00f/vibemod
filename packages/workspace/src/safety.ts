import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import type { BigIntStats } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { WorkspaceError } from './types.js';
import type { Limits, OperationOptions } from './types.js';

export const defaults: Readonly<Limits> = Object.freeze({
  maxFileBytes: 1024 * 1024, maxFiles: 2000, maxEntries: 10000,
  maxSnapshotBytes: 16 * 1024 * 1024, maxSearchBytes: 8 * 1024 * 1024,
  maxResults: 100, maxDiffBytes: 2 * 1024 * 1024,
  maxGitOutputBytes: 4 * 1024 * 1024, gitTimeoutMs: 5000,
});
export function limitsFrom(input: Partial<Limits> = {}): Readonly<Limits> {
  const result = { ...defaults };
  for (const [key, value] of Object.entries(input)) {
    if (!Object.hasOwn(defaults, key) || !Number.isSafeInteger(value) || value < 1 || value > defaults[key as keyof Limits]) {
      throw new WorkspaceError('INVALID_REQUEST', 'Limits must be positive integers no larger than the hard ceilings');
    }
    result[key as keyof Limits] = value;
  }
  return Object.freeze(result);
}
export function checkAbort(options?: OperationOptions): void {
  if (options?.signal?.aborted) throw new WorkspaceError('ABORTED', 'Operation cancelled');
}
export function request(value: unknown, allowed: readonly string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new WorkspaceError('INVALID_REQUEST', 'Expected a plain request object');
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !allowed.includes(key) || !('value' in Object.getOwnPropertyDescriptor(value, key)!)) {
      throw new WorkspaceError('INVALID_REQUEST', 'Unknown request field or accessor');
    }
  }
}
export function literalPath(value: unknown, allowRoot = false): string {
  if (allowRoot && value === '.') return '.';
  if (typeof value !== 'string' || value.length === 0 || Buffer.byteLength(value) > 4096 ||
      isAbsolute(value) || /^[A-Za-z]:/.test(value) || /[\\\x00-\x1f\x7f]/.test(value) ||
      value.split('/').some((part) => part === '' || part === '.' || part === '..') || value.split('/').length > 64) {
    throw new WorkspaceError('UNSAFE_PATH', 'Expected a literal relative source path without traversal');
  }
  return value;
}
const excludedNames = new Set([
  '.git', 'node_modules', '.vibemod', '.ssh', '.aws', '.azure', '.gnupg', '.config', '.npmrc', '.pypirc', '.netrc', '.git-credentials',
  'credentials', 'credentials.json', 'secrets', 'secrets.json', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519',
  'data', 'runtime', 'artifacts', 'storage', 'steam', '.steam', 'steamapps', 'userdata', 'sessions',
  'gmodds', 'garrysmod', 'install', 'installs', 'installation', 'installations', 'logs', 'cache', 'downloads',
]);
export const exclusionRules = Object.freeze([
  ...[...excludedNames].sort().map((name) => `**/${name}`), '**/.env*', '**/.vibemod-*',
  '**/*.pem', '**/*.key', '**/*.p12', '**/*.pfx', '**/ssfn*', '**/loginusers.vdf', '**/config.vdf',
]);
export function excluded(path: string, extra: readonly string[]): boolean {
  return extra.some((prefix) => under(path, prefix)) || path.split('/').some((part) => {
    const name = part.toLowerCase();
    return excludedNames.has(name) || name.startsWith('.env') || name.startsWith('.vibemod-') ||
      /\.(pem|key|p12|pfx)$/.test(name) || /^ssfn/.test(name) || name === 'loginusers.vdf' || name === 'config.vdf';
  });
}
export function under(path: string, scope: string): boolean { return scope === '.' || path === scope || path.startsWith(`${scope}/`); }
export function relevant(path: string, scope: readonly string[]): boolean {
  return scope.some((prefix) => under(path, prefix) || under(prefix, path));
}
export function grantScope(input: unknown, extra: readonly string[]): readonly string[] {
  if (!Array.isArray(input) || !input.length || input.length > 100) throw new WorkspaceError('INVALID_REQUEST', 'A nonempty bounded scope is required');
  const values: string[] = input.map((path: unknown) => literalPath(path, true));
  if (values.some((path) => excluded(path, extra))) throw new WorkspaceError('DENIED', 'Grant includes an excluded path');
  return Object.freeze([...new Set(values)].sort().filter((value, index, all) => !all.some((other, n) => n !== index && under(value, other))));
}
export function authorize(path: string, scope: readonly string[], extra: readonly string[], ancestor = false): void {
  if (excluded(path, extra) || !(ancestor ? relevant(path, scope) : scope.some((prefix) => under(path, prefix)))) {
    throw new WorkspaceError('DENIED', 'Path is outside the granted source scope');
  }
}
export function sha(bytes: Uint8Array | string): string { return createHash('sha256').update(bytes).digest('hex'); }
export function jsonDigest(value: unknown): string { return sha(JSON.stringify(value)); }
export function commitSha(value: unknown): string {
  if (typeof value !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)) {
    throw new WorkspaceError('INVALID_REQUEST', 'An exact lowercase Git commit SHA is required');
  }
  return value;
}
export function contained(root: string, target: string): void {
  const rel = relative(root, target);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new WorkspaceError('UNSAFE_PATH', 'Path escapes its configured root');
}
export interface Root { path: string; dev: bigint; ino: bigint }
export function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.mode === b.mode;
}
export async function checkedPath(root: Root, path: string, missingLeaf = false): Promise<string> {
  await checkRoot(root);
  const target = path === '.' ? root.path : resolve(root.path, literalPath(path));
  contained(root.path, target);
  let current = root.path;
  const parts = path === '.' ? [] : path.split('/');
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    let stat;
    try { stat = await lstat(current, { bigint: true }); }
    catch (error) {
      if (isErrno(error, 'ENOENT') && missingLeaf && index === parts.length - 1) return target;
      if (isErrno(error, 'ENOENT')) throw new WorkspaceError('NOT_FOUND', 'Source path does not exist');
      throw error;
    }
    if (stat.isSymbolicLink()) throw new WorkspaceError('UNSAFE_PATH', 'Symbolic links are not source paths');
    if (index !== parts.length - 1 && !stat.isDirectory()) throw new WorkspaceError('UNSAFE_PATH', 'Source parent is not a directory');
  }
  return target;
}
export async function trustedRoot(value: string): Promise<Root> {
  if (typeof value !== 'string' || !isAbsolute(value)) throw new WorkspaceError('INVALID_REQUEST', 'Trusted roots must be absolute existing directories');
  const path = resolve(value);
  if (await realpath(path) !== path) throw new WorkspaceError('UNSAFE_PATH', 'Configured roots cannot contain symbolic links');
  const stat = await lstat(path, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new WorkspaceError('UNSAFE_PATH', 'Configured root must be a directory');
  return { path, dev: stat.dev, ino: stat.ino };
}
export async function checkRoot(root: Root): Promise<void> {
  const stat = await lstat(root.path, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.dev !== root.dev || stat.ino !== root.ino || await realpath(root.path) !== root.path) {
    throw new WorkspaceError('UNSAFE_PATH', 'Configured root identity changed');
  }
}
export function isErrno(error: unknown, code: string): boolean { return !!error && typeof error === 'object' && 'code' in error && error.code === code; }
export interface CapturedFile { path: string; bytes: Buffer; digest: string; version: string; mode: '100644' | '100755'; size: number }
export async function capture(root: Root, path: string, maxBytes: number, options?: OperationOptions): Promise<CapturedFile> {
  checkAbort(options);
  const absolute = await checkedPath(root, path);
  const handle = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile()) throw new WorkspaceError('UNSAFE_PATH', 'Only regular source files are supported');
    if (before.size > BigInt(maxBytes)) throw new WorkspaceError('LIMIT', 'File exceeds the byte limit');
    const bytes = Buffer.alloc(Number(before.size));
    let offset = 0;
    while (offset < bytes.length) {
      checkAbort(options);
      const result = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (result.bytesRead === 0) throw new WorkspaceError('CONFLICT', 'File changed during read');
      offset += result.bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    const named = await lstat(await checkedPath(root, path), { bigint: true });
    if (!sameFile(before, after) || !sameFile(after, named)) throw new WorkspaceError('CONFLICT', 'File changed during read');
    const digest = sha(bytes);
    const version = jsonDigest([digest, String(after.dev), String(after.ino), String(after.size), String(after.mtimeNs), String(after.ctimeNs), String(after.mode)]);
    return { path, bytes, digest, version, mode: (after.mode & 0o111n) !== 0n ? '100755' : '100644', size: bytes.length };
  } finally { await handle.close(); }
}
const queues = new Map<string, Promise<unknown>>();
export async function serialized<T>(root: string, operation: () => Promise<T>): Promise<T> {
  const previous = queues.get(root) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(operation);
  queues.set(root, next);
  try { return await next; } finally { if (queues.get(root) === next) queues.delete(root); }
}
