import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { constants, closeSync, fstatSync, fsyncSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { dirname, isAbsolute, resolve } from 'node:path';

interface Owner {
  version: 1; socket_path: string; manager_id: string; boot_id: string; pid: number; start_ticks: string;
  directory_dev: number; directory_ino: number; socket_dev: number; socket_ino: number;
}
const ownerKeys = ['version', 'socket_path', 'manager_id', 'boot_id', 'pid', 'start_ticks', 'directory_dev', 'directory_ino', 'socket_dev', 'socket_ino'];
function missing(error: unknown): boolean { return (error as NodeJS.ErrnoException).code === 'ENOENT'; }
function stat(path: string): Stats | undefined {
  try { return lstatSync(path); } catch (error) { if (missing(error)) return; throw error; }
}
function same(a: Stats, b: Stats): boolean { return a.dev === b.dev && a.ino === b.ino; }
function privateRegular(value: Stats): boolean {
  return value.isFile() && value.uid === process.getuid!() && (value.mode & 0o777) === 0o600 && value.nlink === 1 && value.size <= 4096;
}
function startTicks(pid: number): string | null {
  try {
    const value = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const ticks = value.slice(value.lastIndexOf(')') + 2).split(' ')[19];
    if (!ticks || !/^\d+$/u.test(ticks)) throw new Error('Cannot establish manager process incarnation');
    return ticks;
  } catch (error) { if (missing(error)) return null; throw error; }
}
function plain(value: unknown, keys: string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key));
}
function signature(owner: Owner, grant: string): Buffer {
  // Fixed key order makes the persisted proof independent of JSON property order.
  return createHmac('sha256', grant).update(JSON.stringify(ownerKeys.map(key => owner[key as keyof Owner]))).digest();
}
function readOwner(path: string, grant: string): { owner: Owner; stat: Stats } | undefined {
  const before = stat(path); if (!before) return;
  if (!privateRegular(before)) throw new Error('Manager recovery metadata must be an owned mode-0600 single-link regular file');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd);
    if (!same(before, opened) || !privateRegular(opened)) throw new Error('Manager recovery metadata changed');
    const bytes = readFileSync(fd);
    if (bytes.length > 4096) throw new Error('Manager recovery metadata exceeds bounds');
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    if (!plain(value, ['owner', 'mac']) || !plain(value.owner, ownerKeys) || typeof value.mac !== 'string' || !/^[a-f0-9]{64}$/u.test(value.mac)) throw new Error('Invalid manager recovery metadata');
    const owner = value.owner as unknown as Owner;
    if (owner.version !== 1 || !Number.isSafeInteger(owner.pid) || owner.pid < 1 || typeof owner.start_ticks !== 'string' || !/^\d{1,30}$/u.test(owner.start_ticks) ||
      !['directory_dev', 'directory_ino', 'socket_dev', 'socket_ino'].every(key => Number.isSafeInteger(owner[key as keyof Owner]) && Number(owner[key as keyof Owner]) >= 0) ||
      typeof owner.boot_id !== 'string' || !/^[a-f0-9-]{36}$/u.test(owner.boot_id) || typeof owner.socket_path !== 'string' || typeof owner.manager_id !== 'string' ||
      !timingSafeEqual(signature(owner, grant), Buffer.from(value.mac, 'hex'))) throw new Error('Manager recovery ownership proof does not match this grant');
    return { owner, stat: opened };
  } finally { closeSync(fd); }
}
async function refused(path: string): Promise<void> {
  await new Promise<void>((resolvePromise, reject) => {
    const probe = createConnection({ path });
    probe.setTimeout(250);
    probe.once('connect', () => { probe.destroy(); reject(new Error('Existing manager socket still has a listener')); });
    probe.once('timeout', () => { probe.destroy(); reject(new Error('Existing manager socket liveness is unknown')); });
    probe.once('error', error => { if ((error as NodeJS.ErrnoException).code === 'ECONNREFUSED') resolvePromise(); else reject(error); });
  });
}
/** Linux-only owned recovery. The protected directory and grant are a trusted-host seam. */
export async function prepareManagerSocket(socketPath: string, managerId: string, grant: string) {
  if (process.platform !== 'linux' || !process.getuid) throw new Error('Manager recovery requires Linux /proc process identity');
  if (!isAbsolute(socketPath) || resolve(socketPath) !== socketPath || Buffer.byteLength(socketPath) > 100 || /[\u0000-\u001f\u007f]/u.test(socketPath)) throw new Error('Configure a canonical absolute Unix socket path of at most 100 bytes');
  const directory = dirname(socketPath);
  if (!stat(directory)) mkdirSync(directory, { mode: 0o700 });
  const directoryStat = lstatSync(directory);
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink() || realpathSync(directory) !== directory || directoryStat.uid !== process.getuid() || (directoryStat.mode & 0o777) !== 0o700) throw new Error('Manager socket directory must be owned by control with mode 0700 and no symlink path');
  // A kernel-held abstract socket serializes bind/recovery across processes and vanishes on SIGKILL.
  const lock = createServer(connection => connection.destroy());
  const lockPath = `\0vibemod-manager-${createHash('sha256').update(socketPath).digest('hex')}`;
  await new Promise<void>((resolvePromise, reject) => { lock.once('error', reject); lock.listen(lockPath, resolvePromise); });
  const close = () => new Promise<void>((resolvePromise, reject) => lock.close(error => error ? reject(error) : resolvePromise()));
  try {
    const bootId = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
    const currentTicks = startTicks(process.pid);
    if (!currentTicks) throw new Error('Cannot establish current manager process incarnation');
    const metadataPath = `${socketPath}.owner.json`;
    const prior = readOwner(metadataPath, grant); const existing = stat(socketPath);
    if (prior && (prior.owner.socket_path !== socketPath || prior.owner.manager_id !== managerId || prior.owner.directory_dev !== directoryStat.dev || prior.owner.directory_ino !== directoryStat.ino)) throw new Error('Manager recovery configuration or directory differs');
    if (existing) {
      const owner = prior?.owner;
      if (!owner || !existing.isSocket() || existing.uid !== process.getuid() || (existing.mode & 0o777) !== 0o600 || existing.nlink !== 1 || existing.dev !== owner.socket_dev || existing.ino !== owner.socket_ino) throw new Error('Refusing to replace an existing manager socket path without exact ownership proof');
      if (owner.boot_id === bootId && startTicks(owner.pid) === owner.start_ticks) throw new Error('Existing manager socket owner is still alive');
      await refused(socketPath);
      const checked = lstatSync(socketPath);
      if (!same(existing, checked) || !checked.isSocket() || realpathSync(directory) !== directory || !same(directoryStat, lstatSync(directory))) throw new Error('Manager socket identity changed during recovery');
      unlinkSync(socketPath);
    } else if (prior && prior.owner.boot_id === bootId && startTicks(prior.owner.pid) === prior.owner.start_ticks && prior.owner.pid !== process.pid) {
      throw new Error('Manager recovery owner is still alive');
    }
    return { close, recordBoundSocket() {
      const socket = lstatSync(socketPath);
      if (!socket.isSocket() || socket.uid !== process.getuid!() || (socket.mode & 0o777) !== 0o600 || socket.nlink !== 1 || !same(directoryStat, lstatSync(directory))) throw new Error('Manager socket ownership differs from control');
      const owner: Owner = { version: 1, socket_path: socketPath, manager_id: managerId, boot_id: bootId, pid: process.pid, start_ticks: currentTicks,
        directory_dev: directoryStat.dev, directory_ino: directoryStat.ino, socket_dev: socket.dev, socket_ino: socket.ino };
      const fd = openSync(metadataPath, constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | (prior ? 0 : constants.O_CREAT | constants.O_EXCL), 0o600);
      try {
        const opened = fstatSync(fd);
        if (!privateRegular(opened) || (prior && !same(prior.stat, opened))) throw new Error('Manager recovery metadata changed before publication');
        ftruncateSync(fd, 0); writeFileSync(fd, JSON.stringify({ owner, mac: signature(owner, grant).toString('hex') })); fsyncSync(fd);
      } finally { closeSync(fd); }
      const directoryFd = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try { fsyncSync(directoryFd); } finally { closeSync(directoryFd); }
    } };
  } catch (error) { await close(); throw error; }
}
