import { DatabaseSync } from 'node:sqlite';
import { createEvidenceStore, importReadySpool } from '../src/index.js';
import { context } from './fixtures.js';

const [root, database] = process.argv.slice(2);
if (!root || !database) throw new Error('Expected test spool and database paths');
const db = new DatabaseSync(database);
db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL');
const store = createEvidenceStore(db);
await importReadySpool({ root, context, ingest: (input, trusted) => {
  store.ingest(input, trusted);
  process.kill(process.pid, 'SIGKILL');
  throw new Error('SIGKILL unexpectedly returned');
} });
throw new Error('Crash fixture did not reach durable ingestion');
