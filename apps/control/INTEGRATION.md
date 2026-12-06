# Control integration notes

This package implements the frozen first Tasks slice. It has no model calls, executor, game bridge, reviews, acceptance receipts or Git delivery. `queued` remains queued until a future executor claims it.

## Commands and layout

Use Node >=24.12 and pnpm 12.13.0 from the repository root:

- `pnpm install --frozen-lockfile`
- `pnpm build`, `pnpm typecheck`, `pnpm test`
- `pnpm start` runs the built control at `http://127.0.0.1:4310`.
- `pnpm dev` builds contracts/runtime then watches contracts, control and the integrated web package. Vite must use port 4311 and proxy `/api` to 4310 with `changeOrigin: true`.
- `pnpm run doctor` delegates to `@vibemod/runtime`'s `doctor` script. With pnpm 12, `run` is required because `pnpm doctor` is a built-in package-manager self-check.

The CLI uses repository `.vibemod/control.sqlite`; `VIBEMOD_DATA_DIR` overrides only the data directory. It binds `HOST`/`PORT` (default `127.0.0.1:4310`; Docker can explicitly set `HOST=0.0.0.0`), validates the port and passes it to the Host/Origin guards. Incoming request/body sizes are bounded and SQLite closes on SIGTERM/SIGINT. Built web is read from `apps/web/dist`. SPA fallback accepts HTML navigation outside `/api`; missing assets and unknown API routes stay 404 JSON.

## Public imports

`@vibemod/contracts` publishes browser-compatible ESM plus declarations from `dist` (build it before a direct package typecheck). It exports `Project`, `Task`, `TaskStatus`, `TaskAction`, `TaskBudget`, `Message`, `TaskEvent`, `TaskDetail`, request/response interfaces, `RuntimeDiagnostics`, `DiagnosticCheck`, `DiagnosticStatus`, `TASK_STATUSES`, `TASK_ACTIONS`, `DEFAULT_TASK_BUDGET`, `API_VERSION`, `INPUT_LIMITS`, strict `parse*` functions and `ValidationError`.

`@vibemod/control` exports `TaskStore`, `StoreError`, `createControlServer` and `ControlServerOptions`. The server accepts `databasePath` or an injected `store`; an externally supplied store remains owned by its caller. `collectDiagnostics: () => Promise<RuntimeDiagnostics>` is the runtime seam. Without injection it dynamically imports its declared workspace dependency `@vibemod/runtime`, checked against the real shared diagnostics type. Missing or unbuilt runtime returns 503 `RUNTIME_UNAVAILABLE`; other import/collector errors remain errors and never produce fabricated checks. Successful diagnostics are cached for 60 seconds and concurrent requests share a collection; failures are not cached.

## HTTP invariants

Bootstrap `GET /api/session` before API use. The random session cookie is HttpOnly, SameSite=Strict, scoped to `/api`, expires after 12 hours and is held only in bounded server memory. Restart needs another bootstrap; persistent projects/tasks do not depend on the session. Host must be `localhost`, `127.0.0.1` or `[::1]` at control's port. Unsafe API calls require a matching trusted Origin. Only explicit `--dev` adds localhost/127.0.0.1:4311 Origins. Cross-site fetch metadata and foreign Origins are rejected; no CORS grant is installed.

Project/task names, request/content, criteria and positive integer budgets are validated before writes. Unknown JSON fields are rejected, including caller-supplied message roles/statuses. IDs are UUIDs, dates ISO UTC. Errors always use `{error:{code,message}}`; known validation/not-found/conflict cases are 400/404/409. Request bodies are limited to 65536 bytes.

SQLite uses WAL, foreign keys, a busy timeout and immediate write transactions. Message append and legal action each perform expected-version CAS, increment version and append an event in the same transaction. On failure nothing is partly saved. Pause stores its previous state durably. Resume of a future paused running task returns it to queued for an executor, never directly to running. This interface cannot set accepted/completed.

Lists default to and are capped at 100. Projects/tasks accept `limit` and an exclusive UUID `cursor`, ordered by UUID. `GET /api/projects/:id` provides one bounded project lookup; task detail already supports the equivalent lookup. Web uses explicit load-more pages and pins URL-selected records outside the loaded page without moving its continuation cursor. Partial counts/search are labelled until all pages are loaded. Detail returns the latest 100 messages and events, oldest first within that window. Older events are available through the bounded ascending `events?after=<id>&limit=<n>` endpoint. Older message pagination and criteria editing are outside this frozen interface; history stays in SQLite. A Task with no criteria cannot be queued until a future revision interface exists (create with criteria in this slice).

Reachable actions: draft→clarifying; draft/clarifying→queued with nonblank request and criterion; draft/clarifying/queued→paused; paused→saved prior state; active/paused→cancelled; cancelled→archived. Failed/completed tasks, when produced by a future engine, can also archive; accepted cannot. Repeated and out-of-order actions return 409. There are no fake runs/intents/reviews.

## Verification and remaining integration

Tests use `node:test` via tsx and local temporary data. They cover reopen/WAL, separate projects/tasks, independent-connection stale CAS, rollback on event failure, lifecycle/criteria, bounded pages, JSON validation, bootstrap/session/Host/Origin, malformed and excessive bodies, API 404/409, diagnostics cache/error recovery and actual static plugin fallback. A built CLI smoke also exercised real loopback HTTP and SIGTERM shutdown on the current Node 26 host.

The combined package install/build/typecheck/tests, production CLI/Docker restart smoke, dev proxy, pagination/404/mobile Chromium regression and remaining gaps are recorded in [integrated verification](../../docs/development/2026-12-06-integration.md). Independent final review belongs to the lead. This first slice does not claim game readiness or an agent execution result.
