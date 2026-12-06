import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const testRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../.vibemod');
export function temporaryDirectory() {
  mkdirSync(testRoot, { recursive: true });
  const path = mkdtempSync(join(testRoot, 'test-'));
  return { path, cleanup() {
    assert.ok(isAbsolute(path) && dirname(path) === testRoot && basename(path).startsWith('test-'));
    rmSync(path, { recursive: true, force: true });
  } };
}
