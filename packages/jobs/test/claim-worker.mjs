import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';

const { DurableJobs } = await import(workerData.module_url);
const db = new DatabaseSync(workerData.path);
db.exec('PRAGMA busy_timeout = 5000');
const jobs = new DurableJobs(db, {
  kinds: ['runtime.start', 'observe'], clock: () => 1_000,
});
parentPort.postMessage({ ready: true });
Atomics.wait(new Int32Array(workerData.gate), 0, 0, 10_000);
try {
  const job = jobs.claim({ owner: workerData.owner, lease_ms: 100 });
  parentPort.postMessage({ job });
} finally {
  db.close();
}
