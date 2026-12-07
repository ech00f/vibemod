import { constants, closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { MANUAL_SESSION_LIMITS as L, parseManualProfile, parseUuid, sessionObject } from '@vibemod/contracts';
import type { ManualSessionsOptions } from './manual-sessions.js';
import type { ManualSessionManagerOptions } from './manual-session-manager.js';
function privateFile(path: string, maximum: number): string {
  if (!isAbsolute(path) || !process.getuid) throw new Error('Private config files require absolute paths on Unix');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o600 || stat.nlink !== 1 || stat.size > maximum) throw new Error('Private configuration must be an owned bounded single-link mode-0600 regular file without group/world access');
    const bytes = readFileSync(fd);
    if (bytes.length > maximum) throw new Error('Private configuration exceeds bounds');
    return bytes.toString('utf8');
  } finally { closeSync(fd); }
}
/** Only executable startup reads this trusted local configuration, never browser input. */
export function loadManualSessionsConfig(path: string): { manualSessions: ManualSessionsOptions; manager: ManualSessionManagerOptions } {
  const input = sessionObject(JSON.parse(privateFile(path, 32_768)), ['profiles', 'manager_id', 'socket_path', 'grant_file']);
  if (!Array.isArray(input.profiles) || input.profiles.length < 1 || input.profiles.length > L.profiles) throw new Error('Configure 1..64 manual profiles');
  if (typeof input.socket_path !== 'string' || typeof input.grant_file !== 'string') throw new Error('Configure manager socket_path and grant_file');
  const grant = privateFile(input.grant_file, 65).trimEnd();
  if (!/^[a-f0-9]{64}$/u.test(grant)) throw new Error('Manager grant file must contain 64 lowercase hex characters');
  return { manualSessions: { profiles: input.profiles.map(parseManualProfile) },
    manager: { socketPath: input.socket_path, managerId: parseUuid(input.manager_id, 'manager_id'), grant } };
}
