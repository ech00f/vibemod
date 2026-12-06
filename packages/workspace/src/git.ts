import { spawn } from 'node:child_process';
import { WorkspaceError } from './types.js';
import type { Limits, OperationOptions } from './types.js';
import { checkAbort } from './safety.js';

// No caller-supplied argv, executable, environment, shell, revision expression, or pathspec options.
const safeConfig = [
  '--no-pager', '--no-optional-locks',
  '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
  '-c', 'core.untrackedCache=false', '-c', 'core.attributesFile=/dev/null',
  '-c', 'diff.external=', '-c', 'diff.trustExitCode=false',
  '-c', 'submodule.recurse=false', '-c', 'protocol.allow=never',
  '-c', 'core.pager=cat', '-c', 'maintenance.auto=false', '-c', 'gc.auto=0',
];
type Command =
  | { kind: 'root' } | { kind: 'head' } | { kind: 'branch' } | { kind: 'verify'; sha: string }
  | { kind: 'tree'; sha: string } | { kind: 'blob'; sha: string }
  | { kind: 'add'; sha: string; path: string } | { kind: 'index'; sha: string }
  | { kind: 'skip'; paths: readonly string[] } | { kind: 'remove'; path: string }
  | { kind: 'filters' };
function argv(command: Command): string[] {
  switch (command.kind) {
    case 'root': return ['rev-parse', '--show-toplevel'];
    case 'head': return ['rev-parse', '--verify', 'HEAD^{commit}'];
    case 'branch': return ['symbolic-ref', '--quiet', 'HEAD'];
    case 'verify': return ['rev-parse', '--verify', `${command.sha}^{commit}`];
    case 'tree': return ['ls-tree', '-r', '-z', '--full-tree', command.sha, '--'];
    case 'blob': return ['cat-file', 'blob', command.sha];
    case 'add': return ['worktree', 'add', '--no-checkout', '--detach', '--', command.path, command.sha];
    case 'index': return ['read-tree', command.sha];
    case 'skip': return ['update-index', '--skip-worktree', '--', ...command.paths];
    case 'remove': return ['worktree', 'remove', '--', command.path];
    case 'filters': return ['config', '--null', '--get-regexp', '^filter\\..*\\.(clean|smudge|process|required)$'];
  }
}
export async function git(cwd: string, command: Command, limits: Readonly<Limits>, options?: OperationOptions): Promise<Buffer> {
  checkAbort(options);
  return new Promise((resolve, reject) => {
    const child = spawn('git', [...safeConfig, ...argv(command)], {
      cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C',
        GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ATTR_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1', GIT_NO_REPLACE_OBJECTS: '1',
        GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0',
      },
    });
    let failure: WorkspaceError | undefined;
    let size = 0;
    const stdout: Buffer[] = [];
    const fail = (error: WorkspaceError): void => { failure ??= error; child.kill('SIGKILL'); };
    const consume = (chunks: Buffer[] | undefined) => (chunk: Buffer): void => {
      size += chunk.length;
      if (size > limits.maxGitOutputBytes) { fail(new WorkspaceError('LIMIT', 'Git output exceeds the byte limit')); return; }
      if (!failure) chunks?.push(chunk);
    };
    child.stdout.on('data', consume(stdout));
    child.stderr.on('data', consume(undefined));
    const onAbort = (): void => fail(new WorkspaceError('ABORTED', 'Git operation cancelled'));
    options?.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => fail(new WorkspaceError('TIMEOUT', 'Git exceeded its deadline')), limits.gitTimeoutMs);
    child.on('error', () => { failure ??= new WorkspaceError('GIT', 'Could not execute the configured host Git'); });
    child.on('close', (code) => {
      clearTimeout(timer);
      options?.signal?.removeEventListener('abort', onAbort);
      if (failure) reject(failure);
      else if (code !== 0 && !(['filters', 'branch'].includes(command.kind) && code === 1)) reject(new WorkspaceError('GIT', `Git ${command.kind} failed (exit ${String(code)})`));
      else resolve(Buffer.concat(stdout));
    });
    if (options?.signal?.aborted) onAbort();
  });
}
