import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createControlServer } from './server.js';

const repositoryRoot = fileURLToPath(new URL('../../..', import.meta.url));
const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? '4310');
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer between 1 and 65535');
const app = await createControlServer({
  port,
  databasePath: resolve(process.env.VIBEMOD_DATA_DIR ?? resolve(repositoryRoot, '.vibemod'), 'control.sqlite'),
  dev: process.argv.includes('--dev'),
});
async function stop() { await app.close(); }
process.once('SIGINT', () => { void stop(); });
process.once('SIGTERM', () => { void stop(); });
try { await app.listen({ host, port }); console.log(`VibeMod control: http://${host.includes(':') ? `[${host}]` : host}:${port}`); }
catch (error) { console.error(error instanceof Error ? error.message : 'Control startup failed'); await app.close(); process.exitCode = 1; }
