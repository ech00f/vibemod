# Manual sessions control: frozen interface v1

Status: source implementation and synthetic HTTP/Linux/SQLite checks, 2026-12-07 UTC. Recovery baseline `c13b31bcdf9e9aeae666f3d56cfdd123e2224220`, branch `feat/manual-session-control`. The inherited uncommitted implementation and tests were retained and repaired. This document freezes the control wire for follow-on UI and runner work. Independent source review, combined-tree review, packaging/deployment, and native SRCDS acceptance remain separate gates.

The scope follows [NEXT-RUNTIME-SLICE](NEXT-RUNTIME-SLICE.md), [control storage ownership](../adr/0003-control-and-storage.md), [DurableJobs](DURABLE-JOBS.md), and [evidence ingestion](EVIDENCE-INGESTION.md). The driver counterpart is `infra/runtime/manager/driver.py` at `6b24bb7`; its independent follow-up fix does not change this wire. No runner was added, and the driver executable remains disabled in its own source slice.

## Module and persisted state

[TaskStore](../../apps/control/src/store.ts) opens, configures and closes the only product `DatabaseSync`. Manual sessions use its file-backed WAL handle; `DurableJobs` and `createEvidenceStore` receive that same handle. Manager, browser and source/game containers never receive a database handle or path through the wire. A configured in-memory database is rejected by Jobs; the unconfigured first slice still supports its existing memory-store behavior.

A session is a distinct record from Task, Job, Run and Intent. Creation atomically commits the session, one Job, the Task version increment, `manual_session.created` Task event, and replay receipt in one short `BEGIN IMMEDIATE` transaction. Jobs' savepoints participate in that transaction. An event/write failure or SIGKILL before commit rolls all of them back. The session's Job has kind `manual.server-session`, resource `host/game`, one global slot and `max_attempts: 1`. Starting a server never calls `finish`.

Stop changes the existing session's desired state and cancels its existing Job. Task cancellation updates all its nonterminal manual sessions in the Task cancellation transaction. A queued session cancels immediately. A leased session remains `cancelling`; expiry changes it to `reconciling`. Both states retain the slot. Only a fresh exact-old-claim stopped/absent attestation can release it through live `finish(cancelled)` or expired `reconcile(resource_clear: true)`. No second stop Job is enqueued, and no new attempt is retried automatically.

Creation increments Task version only; it preserves Task status. Subsequent session changes have their own session version and append Task events without fabricating Task execution. Runs, Intents and Reviews remain empty. No manual observation marks a Task `running`, `completed`, or `accepted`.

Tables are `manual_sessions_meta` (schema version 1, monotonic time watermark), `manual_sessions` (saved public session, configured profile snapshot, manager UUID, exact identity, possible-effect/retirement flags), and `manual_session_receipts`. Jobs/evidence retain their own prefixed schemas. TaskStore's existing global `user_version = 1` remains its own marker. Sessions/receipts are retained; no pruning or configuration migration is included.

## Shared field rules and bounds

The exported [types](../../packages/contracts/src/manual-sessions.ts) and [validators](../../packages/contracts/src/manual-session-validation.ts) are authoritative. Required fields must be present; unknown fields fail validation. JSON objects must be plain data objects; direct callers cannot supply getters, symbols, nonenumerable fields, arrays or custom prototypes as request objects. HTTP bodies are parsed by Fastify's JSON parser; no duplicate-key detection beyond that parser is claimed.

| Field or limit | Exact rule |
| --- | --- |
| UUIDs | Standard hyphenated UUID, version nibble 1..8 and RFC variant 8/9/a/b; accepted case normalizes to lowercase. All saved Task/project/session/Job/instance/manager/request IDs use this form. |
| `profile_id`, `target_id` | ASCII driver slugs, `[a-z][a-z0-9-]{0,47}`. Target is a configured slug, not a product UUID. No ID remapping is required at the driver seam. |
| Session/Task `expected_version` | Integer 1..9,007,199,254,740,990. No coercion from strings. |
| `attempt` in a claim | Exactly integer 1; this module enqueues single-attempt Jobs. Browser sessions may show attempt 0 before claim. |
| `fencing_token` | Opaque string, `[A-Za-z0-9_.-]{1,128}`. Control emits the Jobs token as a decimal string and compares the complete saved claim exactly. Callers preserve it verbatim and never parse/order it. Numeric wire tokens are rejected. |
| `container_id`, `launch_digest` | Exactly 64 lowercase hexadecimal characters each; no abbreviated ID or `sha256:` prefix. |
| UTC | Exactly `YYYY-MM-DDTHH:mm:ss.sssZ`, valid round-tripping calendar time. No offsets, missing milliseconds or impossible dates. |
| Profile `label` | Nonempty trimmed text, at most 120 UTF-16 code units; C0/DEL controls rejected. |
| Map | `[a-zA-Z0-9_][a-zA-Z0-9_-]*`, at most 64 characters. Browser cannot choose it in an action. |
| `max_duration_ms` | Integer 1,000..3,600,000. Deadline begins at session creation, including queue wait. |
| Configuration | 1..64 profiles, unique `profile_id`; project/target mapping is trusted local configuration. |
| Retained capacity | 10,000 sessions/Jobs total; 100 sessions per Task; 100,000 create/stop/report/stopped operation receipts. |
| Page sizes | Default/max 100, minimum 1. Sessions order lexically by UUID; evidence orders by durable insertion ID. |
| Lease | 60,000 ms; each newly accepted report renews a live leased Job. Poll/claim replay does not renew it. |
| Fresh attestation/capacity | 5,000 ms; stop proof cannot be in the future. |
| Ready spool capacity | Integer 0..32. A report of 32 files or any cumulative dropped event requests stop. |
| Dropped count | Nonnegative integer through 9,007,199,254,740,990; session reports retain the maximum, never reset it downward. |
| Browser body | 65,536 bytes; request/connection timeout 10 s. |
| Private body | 98,304 bytes; request/connection timeout 5 s. |
| Evidence batch | 65,536 decoded bytes; canonical base64 only, at most 87,384 characters. The underlying bridge validator adds its own 1..16-event/depth/schema limits. |

Unknown cursors in session lists are permitted as lexical exclusive UUID bounds; a cursor need not name an existing session. `limit` query text is canonical decimal 1..100. Evidence `after` is 1..16 decimal digits, a nonnegative safe integer, default 0; use returned `recordId` as the next exclusive cursor. Responses have no extra next-page marker: a full page can have a following page.

## Frozen browser wire

Existing public protections apply: allowed loopback Host, trusted Origin on every unsafe `/api` request, rejection of cross-site fetch metadata, and a local browser session bootstrapped with `GET /api/session`. Session cookies are HttpOnly/SameSite=Strict with 12-hour process-local lifetime; control restart requires rebootstrap. All manual routes are registered only when manual sessions are configured. An authenticated request then gets 404 for absent optional routes, while a configured project with no matching profiles returns `profiles: []`.

| Method and route | Request | Successful JSON |
| --- | --- | --- |
| `GET /api/manual-session-profiles?project_id=UUID` | Required existing project UUID; no other query fields. | `{ profiles: Profile[] }` |
| `GET /api/tasks/:task_id/manual-sessions?limit&cursor` | Existing Task UUID; optional bounded `limit`, exclusive UUID `cursor`; no other query fields. | `{ sessions: Session[] }` |
| `POST /api/tasks/:task_id/manual-sessions` | `{ request_id: UUID, profile_id: slug, expected_version: TaskVersion }`; no query fields. | HTTP 201, `{ session: Session, task: Task }` |
| `GET /api/manual-sessions/:session_id` | UUID; no query fields. | `{ session: Session }` |
| `POST /api/manual-sessions/:session_id/stop` | `{ request_id: UUID, expected_version: SessionVersion }`; no query fields. | `{ session: Session }` |
| `GET /api/manual-sessions/:session_id/evidence?after&limit` | UUID; optional bounded insertion `after` and `limit`; no other query fields. | `{ events: StoredEvent[] }` |

`Profile` has exactly `profile_id`, `project_id`, `target_id`, `label`, `map`, `max_duration_ms`. Browser action payloads select the configured profile ID only. Docker/image/path/mount/command/console input, a token/grant, target/project/run/snapshot assignment and trusted attribution are rejected as unknown fields.

`Session` has the following exact fields. Nullable fields are present with JSON `null`.

| Fields | Value |
| --- | --- |
| `id`, `project_id`, `task_id`, `job_id`, `instance_generation` | UUIDs; `instance_generation` is the driver's `claim.instance_id`. |
| `version` | Positive session CAS version, initially 1. |
| `target_id`, `profile_id` | Configured driver slugs. |
| `desired_state` | `running` or `stopped`. |
| `observed_state` | `queued`, `starting`, `running`, `stopping`, `unknown`, `conflict`, `stopped`. |
| `job_status` | `queued`, `leased`, `cancelling`, `reconciling`, `succeeded`, `failed`, `cancelled`; this module's normal terminal path is cancelled. |
| `attempt` | 0 before claim, 1 afterward. |
| `launch_digest`, `container_id` | Null until an exact reported identity is saved; afterward immutable 64-hex values. |
| `created_at`, `updated_at`, `deadline_at` | UTC strings. |
| `lease_deadline`, `stopped_at` | UTC string or null. |
| `stop_reason` | Null, `requested`, `deadline`, `capacity`, `task_cancelled`, `lease_expired`; first stop reason is retained. |
| `observation` | Null or `{ state, map, server_heartbeat_at, ready_files, dropped_events, reported_at }`; `state` is `starting/running/unknown/conflict`, map and heartbeat may be null, report time is control-assigned UTC. |
| `coverage`, `source_attribution`, `delivery`, `completeness` | Always `server_only`, `incomplete`, `best_effort`, `not_asserted`. |

Browser responses expose no fencing token, manager identity, grant, Docker arguments or filesystem path. A process `running` observation does not establish map readiness or a heartbeat. A future runner must extract map/heartbeat from actual bridge evidence and keep that provenance distinct from process lifecycle.

Creation uses Task CAS; stopping uses session CAS. New user actions get new request UUIDs. A retry of the same unresolved action must retain its request UUID and original body. Canonically identical create/stop/report/stopped requests return the immutable original response, even after restart or later state changes. The same UUID used for a different operation/body/session/manager returns 409 `IDEMPOTENCY_CONFLICT`. Replay is historical: refetch/poll for current state. A fresh stale-version request fails without consuming its request ID or mutating records.

## Frozen private HTTP-over-UDS wire

All operations are POST to the dedicated socket. Headers must include exactly the expected authority `Host: vibemod-manager` and `Authorization: Bearer <64 lowercase hex grant>`. Any Cookie, Origin or Sec-Fetch-Site header is rejected, even with the correct grant. Browser session bootstrap cannot mint this execution capability. No private route is mounted on the public listener. Any query string, unsupported method or unknown route yields 404 after grant validation. Request JSON and response JSON follow the field rules above.

The configured manager UUID is assigned by control; requests cannot choose an owner/manager ID. The `claim` object is exactly:

```json
{
  "job_id": "UUID",
  "attempt": 1,
  "fencing_token": "opaque string",
  "session_id": "UUID",
  "instance_id": "UUID"
}
```

An `identity` is JSON null or exactly `{ profile_id, target_id, claim, container_id, launch_digest }`. Control checks the complete claim, configured profile/target and any already saved identity. Once saved, supplying null, another full container ID, another launch digest or another generation is rejected. Stable names, a bare running Boolean and abbreviated IDs cannot serve as identity proofs.

`Execution` is exactly `{ protocol_version: 1, session: Session, profile: Profile, claim: Claim, identity: Identity|null, action, effect_deadline }`. Action is `start`, `observe`, `stop`, `reconcile`, or `none`. Effect deadline is a UTC string limited by the live lease/session deadline for start/observe, otherwise null. `reconcile` refers to the old held attempt, not a replacement grant.

| POST route | Exact body | HTTP 200 response and behavior |
| --- | --- | --- |
| `/manager/v1/claim` | `{}` | `{ execution: Execution|null }`. Claims one queued Job, or returns the same held execution for this manager; another live manager gets null. Reconciling work is returned for trusted cleanup. |
| `/manager/v1/poll` | `{ claim: Claim }` | `{ execution: Execution }`, current old-claim state; no heartbeat. |
| `/manager/v1/scan` | `{}` or `{ limit: integer 1..100 }` | `{ executions: Execution[] }`, bounded expired/reconciling scan; no resource release. |
| `/manager/v1/authorize` | `{ profile_id, target_id, claim, identity, action, phase }` | `{ authorized: true, effect_deadline: UTC }`. No false-success response; refusal is an error. |
| `/manager/v1/report` | `{ claim, expected_version: SessionVersion, request_id: UUID, identity, observation }` | `{ execution: Execution }`; observation is exactly `{ state: starting/running/unknown/conflict, map: string|null, server_heartbeat_at: UTC|null, ready_files: 0..32, dropped_events: nonnegative integer }`. Updates session CAS and renews only a live leased Job. Held reconciling ownership may report cleanup observations without renewing its expired lease; a future heartbeat is rejected. |
| `/manager/v1/stopped` | `{ claim, expected_version: SessionVersion, request_id: UUID, attestation: { state: stopped/absent, identity, checked_at: UTC, resource_clear: true, retired: boolean } }` | `{ session: Session }`; desired state must already be stopped. Only accepted exact fresh proof releases the Job. |
| `/manager/v1/ingest` | `{ claim, batch_base64: string }` | `{ status: accepted/duplicate, receipt: IngestReceipt }`; evidence receipt is independently committed. |

### Driver translation and effect fencing

The future runner passes `claim` fields unchanged into driver `OwnershipClaim`; `instance_id` is `session.instance_generation`. Profile/target are identical slugs in both modules. `Identity` maps field-for-field to driver `ContainerIdentity`. `AuthorizationRequest` maps field-for-field to `/authorize`; it includes profile/target even when identity is null. The runner callback returns Python literal `True` only for a successful current control reply whose `authorized` value is literal JSON true and whose deadline is still valid. Transport errors, timeouts, malformed replies and truthy strings/objects must deny. Use bounded callback I/O within the driver's remaining operation budget.

| Driver action | Allowed phase | Meaning |
| --- | --- | --- |
| `inspect`, `reconcile` | `admission` only | Observe the exact current or separately allowed old identity. No resource-clear inference from the grant itself. |
| `start` | `admission`, `create`, `start` | Requires current leased ownership, desired running, unexpired session and unchanged configured control profile snapshot. Each create/start phase persists possible external effects before granting. |
| `stop` | `admission`, `stop`, `retire` | Requires desired stopped. `retire` is a separate phase of stop, never an action called retire. Expired reconciling ownership can obtain scoped cleanup grants. |

Start additionally requires a report no older than 5 s with measured ready files below 32, zero retained drops and no unknown/conflict observation. An authorization reply deadline is at most 5 s away, also bounded by live lease/session for start. Database fencing cannot stop an already executing Docker request: the driver must retain its shared per-target lock, exact labels/ID checks, uncertain-effect interlock, and fresh authorization immediately before each mutation. Grants do not themselves promise a wall-clock kill.

After a terminal stopped ACK, only a saved exact nonnull old identity can obtain non-start cleanup authorization, including a separately checked stop/retire phase. The old claim cannot report, ingest, heartbeat, release a Job again, or start. This permits retirement of a retained stopped object at a stable name without reopening the old slot or affecting a replacement ID. Prefer completing necessary driver retirement before sending the resource-clear ACK.

Driver observations need explicit translation; no generic `bool(resource_clear)` coercion is valid:

| Driver observation | Control action |
| --- | --- |
| `created` | May report `starting` with exact identity; never finish. |
| `running` | Report `running` with exact identity; map/heartbeat still come from bridge evidence. |
| `unknown`, `busy`, `denied` | Preserve uncertainty; report `unknown` when reporting is permitted; never attest clear. |
| `conflict` | Report `conflict`; preserve foreign objects and held slot. |
| `stopped`, `absent` | Send `/stopped` only after desired stopped, fresh exact proof and literal driver `resource_clear=True`, with no unresolved interlock. A stopped proof requires nonnull identity. |

After a granted create/start with no saved identity, an absent observation alone is insufficient. A resource-clear ACK then requires `retired: true` and a separately persisted retire-phase authorization. That flag records authorization, not independent Docker proof: the trusted runner must not claim retirement if the driver still reports uncertainty. Known-ID cleanup likewise must use the driver to exclude delayed starts and preserve collisions. Control cannot inspect Docker/interlocks itself.

The saved configured profile is a control admission snapshot, not the full trusted Docker recipe. The runner still needs matching trusted driver configuration: reviewed map, exact image ID, profile/target, observed source marker, resource caps, shared installation, separate DATA, lock directory and deadlines. Driver v1 supports only its reviewed maps and bounded session policy; a control profile must be selected accordingly. Keep the original driver configuration available until its old generation is retired. A new control profile snapshot or a different saved launch digest cannot authorize an old start. No browser field can configure any of these launch details.

## Evidence attribution and exact browser records

Ingestion validates claim ownership in a short committed session transaction, derives trusted context from saved `project_id`, `task_id`, `target_id`, `instance_generation`, then invokes evidence at an idle same-handle point. There is no await between context derivation and the synchronous ingest. Evidence owns its own committed transaction and receipt; it is never nested in the session/Task transaction. No request may supply trusted project/task/run/snapshot context. This slice supplies no Run or SourceSnapshot attribution.

`StoredEvent` is exactly `{ recordId, receiptId, namespace: { projectId, targetId, instanceId }, attribution: { taskId }, acceptedAt, provenance, event }`. IDs are positive durable insertion numbers; `acceptedAt` is control Unix milliseconds. Provenance is `server_observation`, `server_forwarded_client_error`, or `client_reported`. The raw validated bridge `event` retains `{ schema_version: 1, id, bridge_session, seq, source, realm, kind, observed_at, received_at, bridge_revision, payload }` plus optional addon `project_id/target_id/task_id/run_id/instance_generation/source_revision` and optional actor `{ steam_id64, user_id }`. Source/kind/payload/actor pairs are exactly the [bridge evidence schema](EVIDENCE-INGESTION.md#exact-wire-validation-and-bounds), not arbitrary metadata.

The browser imports `ManualSessionEvidenceResponse` (`{ events: StoredEvent[] }`) and the canonical `StoredEvent`, `BridgeEvent`, `BridgeSource`, `BridgeKind`, `BridgeContext`, `BridgeActor`, `Json`, `EvidenceNamespace`, and `EvidenceAttribution` types from the root of `@vibemod/contracts`. Their pure [record definitions](../../packages/contracts/src/evidence.ts) are shared with evidence through type-only imports/reexports, so browser callers need no dependency on the server evidence implementation. `IngestReceipt.attribution` and `TrustedContext` reuse `EvidenceAttribution`; validation, constants, receipts/issues/drops, storage and ingestion remain in evidence. Evidence declares the contracts workspace dependency for its emitted declarations. This changes type ownership only: the response remains exactly `{ events }`, preserves raw events and provenance, and continues to use numeric `recordId` as the exclusive cursor. This manual-session slice still supplies only `taskId` attribution; shared optional run/snapshot fields do not assign them.

`IngestReceipt` is exactly `{ receiptId, namespace, attribution, bridgeSession, batchSeq, bodySha256, acceptedAt, eventCount, insertedEvents, duplicateEvents, delivery: best_effort, completeness: not_asserted, reportedDrops, maxReportedDrops, issues }`. Drop keys and issue variants follow [the evidence contract](EVIDENCE-INGESTION.md#dedupe-receipts-and-loss-observations). Canonically identical retries return the original receipt and no duplicate occurrence. A conflicting batch/event identity or changed immutable attribution returns 409. Ingestion never upgrades best-effort delivery to an assertion pass.

Addon declarations are raw observations, but declarations that conflict with derived expectations reject the batch. Missing declarations are allowed. An unbound source/run declaration stays unverified. In particular the existing reviewed SRCDS smoke entrypoint's historical `srcds-m0` project/task/target declarations do not equal arbitrary saved product UUIDs/slugs and are rejected here. A future separately reviewed trusted alias/entrypoint alignment is required before native ingestion; browser data cannot repair that mismatch.

The existing spool importer preserves ready files, never deletes/renames or ACKs them. A runner must measure its configured DATA root, preserve historical spools, bound reads/time, and stop/refuse when capacity policy is exhausted. Repeated accepted files can occupy all 32 slots. Neither this module nor its report endpoint implements continuous collection, exclusive-file cleanup, or source delivery.

## Private startup configuration and owned socket recovery

[main](../../apps/control/src/main.ts) loads optional `VIBEMOD_MANUAL_SESSIONS_CONFIG` only at startup. Without it, current first-slice routes/behavior remain available and no manager listener is created. With it, the JSON file is exactly:

```json
{
  "profiles": [
    {
      "profile_id": "server-dev",
      "project_id": "11111111-1111-4111-8111-111111111111",
      "target_id": "server-dev-target",
      "label": "Server dev",
      "map": "gm_flatgrass",
      "max_duration_ms": 120000
    }
  ],
  "manager_id": "22222222-2222-4222-8222-222222222222",
  "socket_path": "/run/vibemod-manager/control.sock",
  "grant_file": "/run/vibemod-secrets/manager-grant"
}
```

These are schema examples, not provisioned IDs/paths. Profile projects must already exist for session creation. Config path and grant path must be absolute owned single-link mode-0600 regular files; final symlinks and nonregular files are rejected, reads use `O_NOFOLLOW|O_NONBLOCK`. Config is bounded at 32,768 bytes; grant file at 65 bytes. Grant contains 64 lowercase hex characters (32 random bytes), with optional trailing whitespace within the byte bound. The module never generates/logs/returns the grant. The in-process `createControlServer` equivalent takes `manualSessions` and `manager`; callers supplying a TaskStore configure sessions on that store instead of passing a second session configuration.

The socket path must be canonical absolute text, at most 100 UTF-8 bytes, with no C0/DEL characters. Its directory is created without recursive parent creation if absent, and must be owned mode 0700 with no symlink path. Socket mode is 0600. Use a separate private socket/grant share, never expose the product DB directory to the manager. UID mapping and mounts must be explicitly configured by the later packaging slice.

[Socket recovery](../../apps/control/src/manual-session-socket.ts) retains `<socket_path>.owner.json`, an owned mode-0600 single-link regular file bounded at 4 KiB. It stores schema version, canonical path, manager UUID, directory/socket device+inode, Linux boot ID, owner PID and `/proc` start ticks, plus an HMAC-SHA256 under the execution grant. The grant itself is absent. File and directory are fsynced before readiness. A kernel-held abstract Unix listener derived from the canonical path serializes recovery/bind; it is released automatically by process death.

An existing socket is unlinked only when the metadata authenticates under the same grant/configuration, the exact owned directory/socket inode and mode still match, the recorded process incarnation is gone, a bounded 250 ms probe returns `ECONNREFUSED`, and the socket/directory identities still match immediately before removal. PID reuse is distinguished by start ticks; boot change also distinguishes incarnations. A live owner, a successful/unknown probe, a file/symlink/foreign socket, missing/corrupt/replayed metadata, changed grant/manager/path/directory or ownership/mode mismatch is preserved and startup refuses. No refusal cancels, finishes or reconciles a Job to clear. Normal close releases both listeners and leaves recovery metadata for the next owned startup.

Trust assumptions are deliberately narrow: all competing control instances use the same canonical socket path and Linux PID/network namespace, visible `/proc`, protected persistent directory, unchanged grant and trusted UID. The abstract interlock is namespace-local. This is not peer-credential verification or protection against a hostile same-UID/root process replacing directory entries, forging access to the grant, duplicating/inheriting listener FDs, or bypassing the interlock. Container replacement with changed PID/network namespaces, cross-host recovery and grant rotation require separately verified packaging/reconciliation; they are not proven by the same-namespace process tests. A crash before complete recovery metadata publication fails closed; no blind stale-socket repair or override exists.

## Errors, deadlines and recovery obligations

Errors use `{ error: { code: string, message: string } }`. Clients branch on status/code, not message text. Successful private operations are HTTP 200; only public create uses 201, including its replay. Unexpected server failures expose only a generic message.

| HTTP | Codes and cases |
| --- | --- |
| 400 | `VALIDATION_ERROR`, `INVALID_INPUT` from Jobs; public malformed request/URL `INVALID_REQUEST`; private malformed/oversized-parser errors use `INVALID_REQUEST`; evidence `EVIDENCE_SIZE/JSON/SCHEMA/CONTEXT/TRANSACTION/DATABASE_VERSION/CONFIGURATION`. |
| 401 | Public `SESSION_REQUIRED`. |
| 403 | Public `UNTRUSTED_HOST`, `UNTRUSTED_ORIGIN`, `ORIGIN_REQUIRED`; private `MANAGER_GRANT_REQUIRED` for transport/header/grant rejection. |
| 404 | `NOT_FOUND`, configured `PROFILE_NOT_FOUND`; missing optional routes, unknown private route/method/query. |
| 409 | `VERSION_CONFLICT`, `INVALID_TRANSITION`, `IDEMPOTENCY_CONFLICT`, `SESSION_CAPACITY`, `RECEIPT_CAPACITY`, `OWNERSHIP_CONFLICT`; Jobs domain codes uppercase (including `CAPACITY`, `LEASE_LOST`, `INVALID_STATE`, `RECEIPT_CONFLICT`, `CONFIGURATION_MISMATCH`, `SCHEMA_MISMATCH`); evidence conflict is `EVIDENCE_CONFLICT`. |
| 413 | Public `BODY_TOO_LARGE`; private `INVALID_REQUEST`. |
| 415 | `INVALID_REQUEST` for unsupported content type. |
| 500 | `INTERNAL_ERROR`; no raw database/transport exception is returned. |

Deadline/expiry/capacity processing is synchronous on session get/list, claim/poll/scan, authorize/report/stopped/ingest. There is no timer, runner, idle watchdog or autonomous shutdown here. When control/manager is unavailable, effects can persist beyond the deadline; Jobs retain ownership, and subsequent access demands old-attempt cleanup before replacement. A cancelled Task and a browser Stop request are durable intent, not proof that Docker has stopped. Removing configuration does not stop existing effects.

Manual-session operations and every nested Jobs clock read validate the supplied integer Unix milliseconds before applying the saved watermark. The highest validated time observed during a manual-session transaction survives nested savepoint rollback; after a rejected operation, only that high-water is committed again, while session/Task/Job/receipt changes remain rolled back. Refresh and start admission use the latest observed time, including a later Jobs sample. Consequently an observed lease or session deadline cannot revive after backward clock and WAL reopen. Invalid samples reject the operation without being clamped into a valid grant or recorded as time. This guarantee covers samples actually read by these operations; it does not claim observation of elapsed wall time while control is idle, or persistence before the rejection/high-water write has completed. This recovery belongs to the manual-session transaction/rejection boundary. TaskStore cancellation owns a separate outer transaction; its rollback still rolls back provisional session/Jobs watermarks.

A fresh report may update cleanup observations on held reconciling ownership at the current session version. It does not heartbeat, extend or revive that expired lease, authorize start/ingest, or release `host/game`. Poll/scan and exact stopped/absent attestation remain available for old-attempt cleanup. After terminal clear/replacement, fresh old report/ingest/start/release requests reject; already-accepted report replay still returns only its immutable historical receipt.

On lost report/stop/stopped responses, retry the same UUID/body to recover its immutable receipt, then poll current state. On restart, recover saved claim+identity and reconcile the driver before start. Retain unknown/conflict/busy/denied states and the old resource slot. No `/finish`, force-clear, arbitrary Docker proxy, grant bootstrap, administrative unlink/reset, or new-generation adoption endpoint exists.

## Validation evidence

The inherited baseline passed 26 control tests before repairs, recorded in `apps/control/.vibemod/manual-sessions-validation/inherited-host.log`. Current source checks cover real WAL persistence/independent connections, creation/event/Job receipt rollback, SIGKILL during transaction and after committed claim, exact old token/generation rejection after restart/time rollback, Task/session CAS, immutable create/stop/report/stopped replay receipts, deadline/cancellation/capacity semantics, saved attribution and committed evidence receipts, private-grant/browser/header/body negatives, and configured HTTP/UDS/WAL owner SIGKILL with same-config socket recovery.

Socket regressions additionally prove exact HMAC/inode/process-incarnation ownership, refusal for live/missing/tampered/insecure metadata or changed grant/manager, foreign file/socket/symlink preservation, and unchanged held Job on listen failure. Children use ephemeral local ports/directories, are SIGKILLed and reaped; protected product services are untouched.

Historical frozen `913774e` serial validation passed on host Node **26.11.1** and exact minimum Node **24.12.0**, using the existing worktree-local TypeScript **5.9.3**, tsx **4.23.15**, pnpm **12.13.0**, and the read-only minimum binary from the evidence worktree. No installation or shared-root symlink was added.

| Check | Node 26.11.1 | Node 24.12.0 |
| --- | --- | --- |
| Fresh contracts/jobs/evidence/runtime/control production builds | passed, exit 0 | passed, exit 0 |
| Strict contracts/control source+test typecheck | passed, exit 0 | passed, exit 0 |
| Source suites: 29 control + 4 contracts | **33 passed, 0 failed, 0 skipped** | **33 passed, 0 failed, 0 skipped** |
| Emitted suites with every emitted control/contracts source JS replaced by and byte-compared to production `dist` | **33 passed, 0 failed, 0 skipped** | **33 passed, 0 failed, 0 skipped** |

The actual configured-control socket SIGKILL/restart and ownership-negative cases ran in all four source/compiled suites. Source durations were 5.515 s / 6.255 s; compiled durations 4.204 s / 4.164 s for host/minimum respectively. The preceding new-case run initially failed two tests because the fixture's Fetch request did not deliver its explicit configured Host; switching that fixture to raw Node HTTP resolved it. No product Host protection was relaxed.

Local ignored evidence is under `apps/control/.vibemod/manual-sessions-validation/`: `toolchain.log`, `final-host-build.log`, `final-minimum-build.log`, `final-host-source.log`, `final-minimum-source.log`, `final-host-compiled.log`, `final-minimum-compiled.log`, and `validate.mjs`. Build logs contain every command/exit code; compiled logs contain each production-byte identity check. The local script runs all checks serially with a 60-second timeout per command:

```sh
node apps/control/.vibemod/manual-sessions-validation/validate.mjs
```

The equivalent source/build sequence from the worktree root, with the already installed local toolchain, is:

```sh
CONTROL_NODE24=/home/king/.dsh-workspaces/gmod-agent-platform/.worktrees/evidence/packages/evidence/.validation/node-v24.12.0-linux-x64/bin/node
for CONTROL_NODE in node "$CONTROL_NODE24"; do
  "$CONTROL_NODE" --version
  for CONTROL_PACKAGE in packages/contracts packages/jobs packages/evidence packages/runtime apps/control; do
    "$CONTROL_NODE" node_modules/typescript/bin/tsc -p "$CONTROL_PACKAGE/tsconfig.json"
  done
  "$CONTROL_NODE" node_modules/typescript/bin/tsc -p packages/contracts/tsconfig.test.json
  "$CONTROL_NODE" node_modules/typescript/bin/tsc -p apps/control/tsconfig.test.json
  "$CONTROL_NODE" --import tsx --test --test-reporter=tap --test-concurrency=1 apps/control/test/*.test.ts packages/contracts/test/*.test.ts
done
```

For compiled checks, emit each source+test tree with `--noEmit false --declaration false --sourceMap false` into an ignored control-local directory, copy the freshly built module's production JS over emitted `src`, byte-compare every copied file, then run emitted `test/*.test.js` with the same selected Node and serial test flag. Both crash helpers choose `.ts`/tsx for source and `.js` without a loader for compiled tests.

Logs and generated code remain local ignored evidence, not independent review or native runtime proof. No Docker daemon/game/Steam/account/doctor/image-build/runtime probe or paid model/client operation was performed. Product control port 4310 and artex-pg were untouched. Follow-on work still needs independent source/combined-tree review, prerequisite-build/production packaging, a bounded runner with durable driver locks and evidence/context alignment, same-namespace or separately proven container UDS recovery, and an explicitly accepted native server-only run.

### Clock rollback follow-up, 2026-12-07 UTC

An independent `[T, lease_deadline + 1]` probe reproduced rejected authorization followed by a same-old-claim start grant after backward clock and WAL reopen on base `913774e15c20815d903dba8e0e902f4db0baae19`. The preceding constant-clock checks did not cover that later nested Jobs sample. The fix was implemented in a separate `feat/manual-session-clock-fix` worktree; the original control worktree stayed clean and frozen at that base.

The previous clock author recorded **0 passed, 11 failed**, exit 1 against base `913774e`, then **44 source / 44 compiled tests passed** at `27325410fd275bb8f6900b0945932cffe0dd33dd` on Node **26.11.1** and **24.12.0**. Those historical expectations included an out-of-scope denial of fresh reconciling reports. The [prior validation runner](../../.vibemod/verification/manual-session-clock-fix/validate-clock.mjs), [host manifest](../../.vibemod/verification/manual-session-clock-fix/validation-host.json), [minimum manifest](../../.vibemod/verification/manual-session-clock-fix/validation-minimum.json), and [prior RED evidence](../../.vibemod/verification/manual-session-clock-fix/all-regressions-red.json) are preserved and were not rerun or overwritten by the scope finisher. Their counts are historical evidence for that suite, not final-suite RED counts.

The final implementation restores the existing reconciling report match. All other clock implementation bytes, including later-Jobs high-water preservation and session-deadline admission, remain identical to `2732541`. The final 11 public TaskStore/manual-session regressions retain rejected authorize/report/heartbeat/ingest/poll/get/stopped paths, exact recovered watermark timestamps, lease/session deadline crossings, backward clock plus WAL reopen, and invalid-clock coverage. The replacement report case proves that fresh cleanup observations on reconciling ownership preserve the expired lease and held slot, keep start/ingest denied after reopen, admit a successor only after exact cleanup, reject fresh old report/ingest/start/release even at the terminal version after replacement, and preserve historical receipts.

The replacement case first failed on the inherited `2732541` guard on both runtimes (**0 passed, 1 failed**, exit 1). The final 11-case suite was then recomputed against an owned ignored snapshot of exact `913774e` implementation/TaskStore/helper/package bytes with the final test unchanged: **1 passed, 10 failed, 0 skipped**, exit 1 on each runtime. The passing case is the existing cleanup-report behavior preserved by this repair. The tracked final implementation was never replaced for this comparison. [Baseline identities](../../.vibemod/verification/manual-session-clock-scope-finish/baseline-identities.json), [host RED manifest](../../.vibemod/verification/manual-session-clock-scope-finish/validation-baseline-host.json), and [minimum RED manifest](../../.vibemod/verification/manual-session-clock-scope-finish/validation-baseline-minimum.json) record the exact source/test identities, commands and results.

Fresh final validation passed on host Node **26.11.1** and exact minimum **24.12.0**, using existing TypeScript **5.9.3** and tsx **4.23.15**:

| Final check | Node 26.11.1 | Node 24.12.0 |
| --- | --- | --- |
| Fresh contracts/jobs/evidence/runtime/control production builds | all exit 0 | all exit 0 |
| Strict contracts/control source+test typechecks | both exit 0 | both exit 0 |
| Focused clock source / compiled suites | 11 / 11 passed; 0 failed/skipped; exit 0 | 11 / 11 passed; 0 failed/skipped; exit 0 |
| Full source suites: 40 control + 4 contracts | 44 passed, 0 failed/skipped; exit 0 | 44 passed, 0 failed/skipped; exit 0 |
| Full compiled suites | 44 passed, 0 failed/skipped; exit 0 | 44 passed, 0 failed/skipped; exit 0 |
| Original independent clock probe against source / fresh production JS | both exit 0 | both exit 0 |

Full source durations were 8.594 s / 10.989 s and compiled durations 10.244 s / 10.177 s for host/minimum. All **12** emitted control/contracts source JS files were replaced with and byte-compared against each runtime's fresh production JS before compiled tests. Probe changes are limited to owned import/output paths; its original SHA256 remains `a2e1268ad8fb8424826952a355e7af2914e18c003747e92ba90458a911f95558`.

Own ignored evidence is under `.vibemod/verification/manual-session-clock-scope-finish/`. The [finisher runner](../../.vibemod/verification/manual-session-clock-scope-finish/validate-finish.py) was invoked separately with `baseline`, `host`, and `minimum`; exact lock-wrapped commands, exits, counts and production-probe import overrides are in the [host manifest](../../.vibemod/verification/manual-session-clock-scope-finish/validation-host.json) and [minimum manifest](../../.vibemod/verification/manual-session-clock-scope-finish/validation-minimum.json). [Host byte identities](../../.vibemod/verification/manual-session-clock-scope-finish/production-identities-host.json) and [minimum byte identities](../../.vibemod/verification/manual-session-clock-scope-finish/production-identities-minimum.json) record every compared file. Every heavy subprocess used shared `flock -w 30 -E 75`, `timeout 60s` and test concurrency 1; no lock/timeout failed. RAM/disk were sampled before builds and suites (about 1.35–2.54 GiB available RAM, 5.2 GiB free disk; swap already full). Existing worktree dependencies were reused without install or dependency-link changes. No other worktree/source/runtime was mutated; independent Standards and Spec review of the final frozen repair and later combined-tree/native acceptance remain separate gates.
