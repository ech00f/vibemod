import Fastify from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { prepareManagerSocket } from './manual-session-socket.js';
import { JobsError } from '@vibemod/jobs';
import { EvidenceError } from '@vibemod/evidence';
import { MANUAL_SESSION_LIMITS as L, ValidationError, parseUuid, sessionObject, sessionInteger } from '@vibemod/contracts';
import { StoreError } from './store.js';
import type { TaskStore } from './store.js';

export interface ManualSessionManagerOptions { socketPath: string; grant: string; managerId: string }
/** Listen on a private Linux socket; recover only its proven dead owner and exact inode. */
export async function listenManualSessionManager(store: TaskStore, options: ManualSessionManagerOptions) {
  const sessions = store.manualSessions;
  if (!sessions) throw new Error('Manual sessions must be configured before manager transport');
  const managerId = parseUuid(options.managerId, 'manager_id');
  if (!/^[a-f0-9]{64}$/u.test(options.grant)) throw new Error('Manager grant must be 32 random bytes encoded as lowercase hex');
  const socketPath = options.socketPath;
  const socket = await prepareManagerSocket(socketPath, managerId, options.grant);
  const app = Fastify({ logger: false, bodyLimit: L.privateBodyBytes, requestTimeout: 5_000, connectionTimeout: 5_000, trustProxy: false });
  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store'); reply.header('X-Content-Type-Options', 'nosniff');
    if (request.headers.origin !== undefined || request.headers.cookie !== undefined || request.headers['sec-fetch-site'] !== undefined || request.headers.host !== 'vibemod-manager') throw new StoreError(403, 'MANAGER_GRANT_REQUIRED', 'Private manager transport required');
    const header = request.headers.authorization;
    const expected = Buffer.from(`Bearer ${options.grant}`);
    const incoming = Buffer.from(typeof header === 'string' && header.length <= 128 ? header : '');
    if (incoming.length !== expected.length || !timingSafeEqual(incoming, expected)) throw new StoreError(403, 'MANAGER_GRANT_REQUIRED', 'Private manager grant required');
    if (request.method !== 'POST' || request.url.includes('?')) throw new StoreError(404, 'NOT_FOUND', 'Manager route not found');
  });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof StoreError) return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
    if (error instanceof ValidationError) return reply.code(400).send({ error: { code: error.code, message: error.message } });
    if (error instanceof JobsError) return reply.code(error.code === 'invalid_input' ? 400 : 409).send({ error: { code: error.code.toUpperCase(), message: error.message } });
    if (error instanceof EvidenceError) return reply.code(error.code === 'conflict' ? 409 : 400).send({ error: { code: `EVIDENCE_${error.code.toUpperCase()}`, message: error.message } });
    const status = Number((error as { statusCode?: number }).statusCode);
    if ([400, 413, 415].includes(status)) return reply.code(status).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid or oversized manager request' } });
    return reply.code(500).send({ error: { code: 'INTERNAL_ERROR', message: 'Manager request failed' } });
  });
  app.post('/manager/v1/claim', async request => {
    sessionObject(request.body, []); return { execution: sessions.claim(managerId) };
  });
  app.post('/manager/v1/poll', async request => {
    const v = sessionObject(request.body, ['claim']); return { execution: sessions.poll(managerId, v.claim) };
  });
  app.post('/manager/v1/scan', async request => {
    const v = sessionObject(request.body, ['limit']);
    return { executions: sessions.scan(managerId, v.limit === undefined ? L.page : sessionInteger(v.limit, 'limit', 1, L.page)) };
  });
  app.post('/manager/v1/authorize', async request => sessions.authorize(managerId, request.body));
  app.post('/manager/v1/report', async request => ({ execution: sessions.report(managerId, request.body) }));
  app.post('/manager/v1/stopped', async request => sessions.stopped(managerId, request.body));
  app.post('/manager/v1/ingest', async request => sessions.ingest(managerId, request.body));
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Manager route not found' } }));
  app.addHook('onClose', () => socket.close());
  try {
    await app.listen({ path: socketPath });
    chmodSync(socketPath, 0o600);
    socket.recordBoundSocket();
  } catch (error) { await app.close(); throw error; }
  return { socketPath, close: () => app.close() };
}
