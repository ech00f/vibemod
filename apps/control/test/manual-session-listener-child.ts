import { TaskStore } from '../src/store.js';
import { createControlServer } from '../src/server.js';
import { loadManualSessionsConfig } from '../src/manual-session-config.js';

const [databasePath, configPath, taskId, requestId] = process.argv.slice(2) as [string, string, string, string];
const configured = loadManualSessionsConfig(configPath);
const store = new TaskStore(databasePath, { manualSessions: configured.manualSessions });
const app = await createControlServer({ store, manager: configured.manager });
await app.listen({ host: '127.0.0.1', port: 0 });
const created = store.manualSessions!.create(taskId, { request_id: requestId, profile_id: configured.manualSessions.profiles[0]!.profile_id, expected_version: 1 });
process.send?.({ ready: true, created, port: (app.server.address() as { port: number }).port });
// The parent kills the configured control, its HTTP/UDS listeners, and WAL handle together.
