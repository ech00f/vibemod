import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { API_VERSION, ValidationError, parseAfter, parseLimit, parseQuery, parseUuid } from '@vibemod/contracts';
import type { RuntimeDiagnostics } from '@vibemod/contracts';
import { StoreError, TaskStore } from './store.js';
import { JobsError } from '@vibemod/jobs';
import type { ManualSessionsOptions } from './manual-sessions.js';
import { listenManualSessionManager } from './manual-session-manager.js';
import type { ManualSessionManagerOptions } from './manual-session-manager.js';

export interface ControlServerOptions {
  databasePath?: string;
  store?: TaskStore;
  dev?: boolean;
  port?: number;
  webRoot?: string;
  collectDiagnostics?: () => Promise<RuntimeDiagnostics>;
  diagnosticsCacheMs?: number;
  manualSessions?: ManualSessionsOptions;
  manager?: ManualSessionManagerOptions;
}
export async function loadRuntimeDiagnostics(): Promise<RuntimeDiagnostics> {
  let runtime: typeof import('@vibemod/runtime');
  try { runtime = await import('@vibemod/runtime'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_MODULE_NOT_FOUND') throw new StoreError(503, 'RUNTIME_UNAVAILABLE', 'Runtime diagnostics module is not installed or built');
    throw error;
  }
  return runtime.collect_diagnostics();
}
export async function createControlServer(options: ControlServerOptions = {}) {
  if (options.store && options.manualSessions) throw new Error('Configure manual sessions on the supplied TaskStore');
  const store = options.store ?? new TaskStore(options.databasePath ?? resolve(process.cwd(), '.vibemod/control.sqlite'),
    options.manualSessions ? { manualSessions: options.manualSessions } : {});
  const app = Fastify({ logger: false, bodyLimit: 65_536, requestTimeout: 10_000, connectionTimeout: 10_000, trustProxy: false });
  const port = options.port ?? 4310;
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
  const origins = new Set([...hosts].map(host => `http://${host}`));
  if (options.dev) { origins.add('http://localhost:4311'); origins.add('http://127.0.0.1:4311'); }
  const sessions = new Map<string, number>();
  const cookieName = 'vibemod_session';
  const ttl = 12 * 60 * 60 * 1000;
  const isApi = (url: string) => url === '/api' || url.startsWith('/api/');
  function session(cookie: string | undefined): string | undefined {
    const token = cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return undefined;
    const expires = sessions.get(token);
    if (expires === undefined || expires <= Date.now()) { sessions.delete(token); return undefined; }
    return token;
  }
  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'");
    if (!request.headers.host || !hosts.has(request.headers.host.toLowerCase())) throw new StoreError(403, 'UNTRUSTED_HOST', 'Host is not allowed');
    const origin = request.headers.origin;
    if (origin !== undefined && !origins.has(origin)) throw new StoreError(403, 'UNTRUSTED_ORIGIN', 'Origin is not allowed');
    if (request.headers['sec-fetch-site'] === 'cross-site') throw new StoreError(403, 'UNTRUSTED_ORIGIN', 'Cross-site requests are not allowed');
    const path = request.url.split('?')[0] ?? '';
    if (!isApi(path)) return;
    reply.header('Cache-Control', 'no-store');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && !origin) throw new StoreError(403, 'ORIGIN_REQUIRED', 'Unsafe API requests require a trusted Origin');
    if ((path === '/api/health' || path === '/api/session') && request.method === 'GET') return;
    if (!session(request.headers.cookie)) throw new StoreError(401, 'SESSION_REQUIRED', 'Bootstrap a local session with GET /api/session');
  });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof StoreError) return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
    if (error instanceof ValidationError) return reply.code(400).send({ error: { code: error.code, message: error.message } });
    if (error instanceof JobsError) return reply.code(error.code === 'invalid_input' ? 400 : 409).send({ error: { code: error.code.toUpperCase(), message: error.message } });
    const status = typeof error === 'object' && error !== null && 'statusCode' in error ? Number(error.statusCode) : 500;
    if (status === 413) return reply.code(413).send({ error: { code: 'BODY_TOO_LARGE', message: 'Request body exceeds 65536 bytes' } });
    if (status === 400 || status === 415) return reply.code(status).send({ error: { code: 'INVALID_REQUEST', message: status === 415 ? 'Expected application/json' : 'Malformed request body or URL' } });
    return reply.code(500).send({ error: { code: 'INTERNAL_ERROR', message: 'An internal error occurred' } });
  });
  app.get('/api/health', async () => ({ status: 'ok', version: API_VERSION }));
  app.get('/api/session', async (request, reply) => {
    let token = session(request.headers.cookie);
    if (!token) {
      for (const [key, expiry] of sessions) if (expiry <= Date.now()) sessions.delete(key);
      if (sessions.size >= 1024) sessions.delete(sessions.keys().next().value!);
      token = randomBytes(32).toString('hex'); sessions.set(token, Date.now() + ttl);
    }
    reply.header('Set-Cookie', `${cookieName}=${token}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${ttl / 1000}`);
    return { authenticated: true };
  });
  app.get('/api/projects', async request => {
    const query = parseQuery(request.query, ['limit', 'cursor']);
    return { projects: store.listProjects({ limit: parseLimit(query.limit), ...(query.cursor === undefined ? {} : { cursor: parseUuid(query.cursor, 'cursor') }) }) };
  });
  app.post('/api/projects', async (request, reply) => reply.code(201).send({ project: store.createProject(request.body) }));
  app.get<{ Params: { id: string } }>('/api/projects/:id', async request => ({ project: store.getProject(parseUuid(request.params.id)) }));
  app.get('/api/tasks', async request => {
    const query = parseQuery(request.query, ['project_id', 'limit', 'cursor']);
    return { tasks: store.listTasks(parseUuid(query.project_id, 'project_id'), { limit: parseLimit(query.limit), ...(query.cursor === undefined ? {} : { cursor: parseUuid(query.cursor, 'cursor') }) }) };
  });
  app.post('/api/tasks', async (request, reply) => reply.code(201).send({ task: store.createTask(request.body) }));
  app.get<{ Params: { id: string } }>('/api/tasks/:id', async request => store.getDetail(parseUuid(request.params.id)));
  app.post<{ Params: { id: string } }>('/api/tasks/:id/messages', async (request, reply) => reply.code(201).send(store.appendMessage(parseUuid(request.params.id), request.body)));
  app.post<{ Params: { id: string } }>('/api/tasks/:id/actions', async request => ({ task: store.act(parseUuid(request.params.id), request.body) }));
  app.get<{ Params: { id: string } }>('/api/tasks/:id/events', async request => {
    const query = parseQuery(request.query, ['after', 'limit']);
    return { events: store.listEvents(parseUuid(request.params.id), parseAfter(query.after), parseLimit(query.limit)) };
  });
  const manual = store.manualSessions;
  if (manual) {
    app.get('/api/manual-session-profiles', async request => {
      const query = parseQuery(request.query, ['project_id']);
      const id = parseUuid(query.project_id, 'project_id'); store.getProject(id);
      return { profiles: manual.profiles(id) };
    });
    app.get<{ Params: { id: string } }>('/api/tasks/:id/manual-sessions', async request => {
      const query = parseQuery(request.query, ['limit', 'cursor']);
      return { sessions: manual.list(request.params.id, { limit: parseLimit(query.limit), ...(query.cursor === undefined ? {} : { cursor: parseUuid(query.cursor, 'cursor') }) }) };
    });
    app.post<{ Params: { id: string } }>('/api/tasks/:id/manual-sessions', async (request, reply) => {
      parseQuery(request.query, []); return reply.code(201).send(manual.create(request.params.id, request.body));
    });
    app.get<{ Params: { id: string } }>('/api/manual-sessions/:id', async request => {
      parseQuery(request.query, []); return { session: manual.get(request.params.id) };
    });
    app.post<{ Params: { id: string } }>('/api/manual-sessions/:id/stop', async request => {
      parseQuery(request.query, []); return manual.stop(request.params.id, request.body);
    });
    app.get<{ Params: { id: string } }>('/api/manual-sessions/:id/evidence', async request => {
      const query = parseQuery(request.query, ['after', 'limit']);
      return manual.evidence(request.params.id, parseAfter(query.after), parseLimit(query.limit));
    });
  }
  let manager: Awaited<ReturnType<typeof listenManualSessionManager>> | undefined;
  if (options.manager) app.addHook('onReady', async () => { manager = await listenManualSessionManager(store, options.manager!); });
  const collect = options.collectDiagnostics ?? loadRuntimeDiagnostics;
  let cached: { until: number; value: RuntimeDiagnostics } | undefined;
  let collecting: Promise<RuntimeDiagnostics> | undefined;
  app.get('/api/runtime/diagnostics', async () => {
    if (cached && cached.until > Date.now()) return cached.value;
    collecting ??= Promise.resolve().then(collect).then(value => {
      cached = { until: Date.now() + (options.diagnosticsCacheMs ?? 60_000), value }; return value;
    }).finally(() => { collecting = undefined; });
    return collecting;
  });
  const webRoot = resolve(options.webRoot ?? fileURLToPath(new URL('../../web/dist', import.meta.url)));
  const hasWeb = existsSync(resolve(webRoot, 'index.html'));
  if (hasWeb) await app.register(fastifyStatic, { root: webRoot, wildcard: false, index: false });
  app.setNotFoundHandler((request, reply) => {
    const path = request.url.split('?')[0] ?? '';
    if (!isApi(path) && hasWeb && request.method === 'GET' && !path.split('/').at(-1)?.includes('.') && request.headers.accept?.includes('text/html')) return reply.sendFile('index.html');
    return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Resource not found' } });
  });
  app.addHook('onClose', async () => { sessions.clear(); await manager?.close(); if (!options.store) store.close(); });
  return app;
}
