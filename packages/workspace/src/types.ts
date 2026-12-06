export type ErrorCode = 'INVALID_REQUEST' | 'DENIED' | 'UNSAFE_PATH' | 'NOT_FOUND' | 'CONFLICT' | 'LIMIT' | 'ABORTED' | 'TIMEOUT' | 'GIT' | 'UNSUPPORTED' | 'INTEGRITY';

export class WorkspaceError extends Error {
  constructor(readonly code: ErrorCode, message: string, readonly recoveryWorktreeId?: string) {
    super(message);
    this.name = 'WorkspaceError';
  }
}

export interface Limits {
  maxFileBytes: number;
  maxFiles: number;
  maxEntries: number;
  maxSnapshotBytes: number;
  maxSearchBytes: number;
  maxResults: number;
  maxDiffBytes: number;
  maxGitOutputBytes: number;
  gitTimeoutMs: number;
}
export interface WorkspaceConfig {
  /** Trusted host configuration, never forwarded from model text. All three roots must exist. */
  repositoryRoot: string;
  worktreeRoot: string;
  artifactRoot: string;
  /** Literal repository-relative subtrees in addition to mandatory exclusions. */
  excludedPaths?: readonly string[];
  limits?: Partial<Limits>;
}
export interface OperationOptions { signal?: AbortSignal }
export interface ScopeGrant { scope: readonly string[] }
export interface OwnedWorktree { readonly id: string; readonly baseSha: string }
export interface FileEntry { readonly path: string; readonly size: number; readonly mode: '100644' | '100755' }
export interface ReadFile extends FileEntry { readonly bytes: Uint8Array; readonly digest: string; readonly version: string }
export interface SearchMatch { readonly path: string; readonly line: number; readonly column: number; readonly preview: string }
export interface SourceChange {
  readonly path: string;
  readonly kind: 'add' | 'modify' | 'delete';
  readonly before: SourceFile | null;
  readonly after: SourceFile | null;
}
export interface SourceFile extends FileEntry { readonly digest: string }
export interface SourceSnapshot {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly baseSha: string;
  readonly sourcePaths: readonly string[];
  readonly treeDigest: string;
  readonly changeDigest: string;
  readonly excludedPaths: readonly string[];
  readonly files: readonly SourceFile[];
  /** A rename is represented losslessly as a delete and an add, without heuristic pairing. */
  readonly changes: readonly SourceChange[];
}
export interface WorkspaceReader {
  read(request: { path: string }, options?: OperationOptions): Promise<ReadFile>;
  list(request?: { path?: string; limit?: number }, options?: OperationOptions): Promise<{ entries: readonly FileEntry[]; truncated: boolean }>;
  search(request: { query: string; path?: string; limit?: number; caseSensitive?: boolean }, options?: OperationOptions): Promise<{ matches: readonly SearchMatch[]; truncated: boolean; scannedBytes: number; skippedLargeFiles: number }>;
  diff(request?: { baseSha?: string }, options?: OperationOptions): Promise<{ baseSha: string; treeDigest: string; changeDigest: string; changes: readonly SourceChange[]; patch: string }>;
}
export interface WorkspaceWriter {
  /** null expectedVersion means the file must be absent. null content deletes an existing file. */
  edit(request: { path: string; expectedVersion: string | null; content: string | Uint8Array | null }, options?: OperationOptions): Promise<{ version: string | null; digest: string | null }>;
}
export interface WorkspaceHost {
  reader(grant: ScopeGrant & { worktree?: OwnedWorktree }): WorkspaceReader;
  writer(worktree: OwnedWorktree, grant: ScopeGrant): WorkspaceWriter;
  createWorktree(request: { baseSha: string }, options?: OperationOptions): Promise<OwnedWorktree>;
  removeWorktree(worktree: OwnedWorktree, options?: OperationOptions): Promise<void>;
  snapshot(reader: WorkspaceReader, options?: OperationOptions): Promise<SourceSnapshot>;
  readSnapshot(id: string, options?: OperationOptions): Promise<SourceSnapshot>;
  readSnapshotFile(id: string, path: string, options?: OperationOptions): Promise<Uint8Array>;
}
