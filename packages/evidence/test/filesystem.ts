import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import { createEvidenceStore } from '../src/index.js';

export function workspace(t: TestContext): { root: string; spool: string; database: string } {
  const prefix = path.join(tmpdir(), 'vibemod-evidence-');
  const root = mkdtempSync(prefix);
  const spool = path.join(root, 'spool');
  mkdirSync(spool);
  t.after(() => {
    const resolved = path.resolve(root);
    assert.equal(path.dirname(resolved), path.resolve(tmpdir()));
    assert.ok(path.basename(resolved).startsWith('vibemod-evidence-'));
    assert.equal(resolved, root);
    rmSync(resolved, { recursive: true, force: true });
  });
  return { root, spool, database: path.join(root, 'evidence.sqlite') };
}
export function connect(t: TestContext, filename: string) {
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL');
  t.after(() => { if (db.isOpen) db.close(); });
  return { db, store: createEvidenceStore(db, { now: () => 1_796_590_001_000 }) };
}
