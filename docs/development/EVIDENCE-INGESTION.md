# Bridge evidence ingestion v1

Status: implemented source package and synthetic Node/SQLite/filesystem checks, 2026-12-06 UTC. This is the host-side portion of T-06. **GMod/server/client E2E NOT RUN.** No game, Steam, Docker, HTTP collector, auth route, runtime worker or control application was started or connected by this change. Acceptance of evidence never establishes game readiness, an assertion pass or delivery completeness.

The contract was read from [GLUA-BRIDGE.md](GLUA-BRIDGE.md) and the actual [server emitter](../../bridge/vibemod_dev/lua/vibemod_dev/sv_bridge.lua), [shared protocol](../../bridge/vibemod_dev/lua/vibemod_dev/sh_protocol.lua) and [client sender](../../bridge/vibemod_dev/lua/vibemod_dev/cl_bridge.lua) at base `bf70c3ecbc06f3c03d877a01ac6d8f42d80a236c`. Runtime behavior of the GLua filesystem and error hooks remains unverified here.

## Package and ownership

[`@vibemod/evidence`](../../packages/evidence/package.json) is private ESM TypeScript, Node **>=24.12.0**, with Node builtins only in its runtime JavaScript, including `node:sqlite`. It declares `@vibemod/contracts` as a workspace dependency for canonical shared types and emitted declarations, used through type-only imports/reexports; it does not depend on control, runtime, an HTTP library or a second database. Development pins are TypeScript 5.9.3, tsx 4.23.15 and `@types/node` 26.6.11. Root manifests and the root lockfile were unchanged by the original standalone evidence implementation; the later shared evidence contract adds the contracts dependency to the root lockfile's evidence importer.

Exports from [the package entry](../../packages/evidence/src/index.ts):

| Interface | Caller-visible behavior |
| --- | --- |
| `validateBridgeBatch(bytes)` | UTF-8 bytes → normalized batch, canonical body, SHA-256 and original byte length; rejects malformed/ambiguous/unsupported input |
| `createEvidenceStore(db, { now? })` | Takes a caller-owned `DatabaseSync`; initializes only the package's prefixed schema; never opens or closes the connection |
| `store.ingest(bytes, trustedContext)` | Validates before writing, commits one receipt, events and stream counters in one transaction, returns `accepted` or `duplicate` |
| `store.getReceipt(namespace, receiptId)` | Exact project/target/instance-scoped receipt lookup |
| `store.queryReceipts(query)` / `store.queryEvents(query)` | Project required; optional target, instance, task, run, snapshot and bridge session; ordered bounded cursor queries |
| `importReadySpool({ root, context, ingest, ...bounds })` | One bounded Linux read-only pass, calls a trusted durable callback, returns per-file receipts and preservation/identity diagnostics |

**Only control owns the product database and its write scheduling.** `createEvidenceStore` belongs inside control. The future worker supplies the spool root and a callback to control; it does not open the product DB or construct trusted identities from a file. The callback may be asynchronous, but must resolve only after durable acceptance. The adapter cannot prove a remote callback has actually committed.

The store requires an idle connection and owns `BEGIN IMMEDIATE`/`COMMIT` for initialization and each ingestion. An existing caller transaction is explicitly rejected; this avoids returning a receipt for a transaction which its caller can still roll back. The caller controls WAL/journal mode, synchronous policy, busy timeout, serialization, backup and connection lifetime. Durability inherits the caller's SQLite and local-filesystem configuration; tests use a file-backed DB, WAL and `synchronous=FULL`. An in-memory or non-durable caller connection cannot provide disk durability.

All tables and indexes use `vibemod_evidence_`: `meta`, `batches`, `events`, `streams` and query indexes. Schema version 1 lives in the prefixed meta table; global `PRAGMA user_version` is neither read as a package version nor changed. Unsupported package versions roll back initialization. No retention/delete API or background timers are included.

## Trusted attribution and raw observations

`TrustedContext` requires `projectId`, `targetId`, `instanceId`; optional `taskId`, `runId`, `sourceSnapshotId` bind the observation to product records. IDs are nonempty ASCII letters/digits/underscore/dot/hyphen, at most 128 bytes. Each stored event and receipt carries a separate trusted namespace and attribution object.

The optional addon fields `project_id`, `target_id`, `instance_generation`, `task_id`, `run_id`, `source_revision` remain inside the raw validated event. Their presence cannot assign product attribution. Project/target/instance and any supplied task/run are compared to trusted expectations; a declared mismatch rejects the entire batch with `EvidenceError.code === 'context'`. Missing addon IDs are allowed. A declaration with no trusted expectation is preserved with `unverified_context`, rather than turned into a product link. In particular a declared source revision is not a `SourceSnapshot` ID or proof of execution.

Control may explicitly supply `expectedBridgeContext` aliases, including an expected `source_revision`, when product IDs differ from configured addon tokens. Those expectations never come from the spool. Absent declarations are not reported as observed matches, even when an expectation exists. Optional actor omission on `server.OnClientLuaError` is retained as `missing_actor` because the server helper can return nil for an invalid Player. Every other actor rule follows the emitter matrix below.

The worker acceptance timestamp is separate from the server's top-level timestamps and client payload time. Stored provenance is `server_observation`, `server_forwarded_client_error` or `client_reported`; this denotes where a record was reported, not cryptographic authenticity. Marker intent, revision, heartbeat and client-reported metadata never become trusted error/assertion proof or readiness.

## Exact wire validation and bounds

| Source | Realm | Kinds | Actor |
| --- | --- | --- | --- |
| `server.bridge` | `server` | `revision`, `heartbeat`, `marker_intent` | absent |
| `server.bridge` | `server` | `client_request` | required |
| `server.OnLuaError` | `server` | `lua_error` | absent |
| `server.OnClientLuaError` | `client` | `lua_error` | optional; missing is explicit |
| `client_reported.net` | `client` | `hello`, `heartbeat`, `marker_intent` | required |

Every event requires schema 1, matching batch session, `id === bridge_session + ':' + seq`, positive safe integer sequence, nonnegative safe integer server timestamps, a bridge revision token and a kind-specific payload. Batch event sequences strictly increase; gaps are accepted. Batch requires schema 1, positive safe integer batch sequence and `delivery: 'best_effort'`. Sessions are tokens of at most 96 bytes; bridge revisions and optional addon context tokens are at most 128. Unknown fields, source/kind/realm pairs, forged readiness/pass fields and provenance injection are rejected.

| Boundary | Hard limit / behavior |
| --- | --- |
| Complete batch | **65,536 UTF-8 bytes**, including whitespace; nonempty input |
| Events per batch | **1–16**, all validated before any DB mutation |
| Parser | Fatal UTF-8; JSON duplicate keys rejected including escaped aliases; depth ≤10, object keys ≤32 |
| Error message | Optional text ≤2,048 bytes; truncation boolean required |
| Error stack | ≤8 frames, required empty/truncated booleans; `stack_empty` must agree with frame count |
| Frame fields | Optional file ≤256 bytes, function ≤128 bytes, finite numeric line; empty fieldless frames allowed |
| Error addon fields | Optional addon ≤128 bytes, addon ID ≤32, reported realm ≤16; forwarded errors require literal `client` and no addon ID |
| Server heartbeat | Matching bridge revision, string map (bounded by whole batch), drop counters |
| Server marker/request | Fixed `VIBEMOD_DEV_SERVER_MARKER`; request op `heartbeat` or `test_error`, operation token ≤96 |
| Client payload | Exact shared-protocol fields, version/session/kind match; client instance ≤96, revision ≤128, operation ≤96 |
| Client numeric fields | Sequence 1..2,147,483,647; dropped 0..2,147,483,647; observed time 0..4,102,444,800; marker requires operation ID |
| Client payload size | Canonical payload ≤2,048 bytes; original GMod wire length cannot be reconstructed from a spool record |
| Actor | Digit string SteamID64 (1–20 digits, includes bot `0`), nonnegative 32-bit user ID; no extra fields |
| Cumulative server drops | Known v1 reasons only; nonnegative safe integers; snapshots preserved |
| Queries | Default 100, maximum **500**; ascending durable insertion ID, exclusive nonnegative `afterId` cursor |

The recognized drop reasons are `event_rate`, `queue_full`, `spool_full`, `serialization`, `write_failed`, `unauthorized`, `client_rate`, `net_size`, `net_schema`, `stale_session`, `missing_hello`, `client_sequence`.

The documented Lua encoder ambiguity is accepted only where an empty Lua table can actually occur: dropped counters, error stack collection and fieldless stack frames. Empty `{}`/`[]` counters normalize to `{}`, empty stacks to `[]`, fieldless frames to `{}`. Nonempty object-as-array or array-as-object substitutions are rejected. Fixed payload objects and the nonempty event list cannot use empty array substitutes. Optional engine error strings may be omitted as in the emitter's `P.text` helper; numeric strings/nulls are not accepted in their place.

## Dedupe, receipts and loss observations

Occurrence identity is trusted project/target/instance + bridge session + event ID. Batch identity uses the same namespace/session + batch sequence. The trusted task/run/snapshot tuple is immutable attribution for an existing occurrence or batch. Reusing an identity with different canonical content **or** different trusted attribution raises `conflict`; it never moves an existing event into another task/run/snapshot. The same addon IDs may exist independently in different trusted projects, targets or instances.

Canonicalization sorts object keys, ignores wire whitespace and normalizes the documented empty-table forms. A same-identity retry returns the original durable receipt and performs no record/counter insertion. A later batch containing an already accepted identical event gets its own receipt and `duplicateEvents` count without creating a second occurrence. Matching error text with different event IDs remains separate occurrences, and different sources remain distinct observations. No content-hash merge substitutes for occurrence identity.

A receipt includes trusted context, session/batch identity, canonical body hash, worker acceptance time, event/insert/duplicate counts, the batch's reported drop snapshot, cumulative maxima, and historical issues. Batch, new events, receipt and stream state commit together. Any late event conflict rolls back the complete transaction, including earlier new events, drop maxima and the pending receipt. `getReceipt` and queries return detached decoded values.

`event_sequence_gap_observed`, `batch_sequence_gap_observed`, `out_of_order_batch` and `drop_counter_regression` are historical ingestion observations. Late batches may fill gaps; receipts do not claim a permanent missing range. Cumulative drop snapshots are tracked by maxima, never summed. Client counters and sequence remain client payload values. Sequences do not order different sessions/clocks. Every receipt says `delivery: 'best_effort'`, `completeness: 'not_asserted'`; absence of events or zero reported drops never means the game had no error.

## Spool handoff and ACK limitation

The future caller must select an explicit absolute **Linux** root for one server DATA spool. Linux `/proc/self/fd` is required. Each root component is checked with `lstat` and opened relative to a pinned parent directory descriptor using `O_DIRECTORY | O_NOFOLLOW`; symlink ancestors, root symlinks, `/`, NUL and `..` traversal are rejected. Candidate files are likewise checked by `lstat`, opened using `O_NOFOLLOW | O_NONBLOCK`, and verified as unchanged regular-file snapshots by inode/device/size/mtime/ctime/link count before callback acceptance. Open descriptors are closed on all normal/error paths.

Only names matching `batch-<token session>-<8..16 digit sequence>.json` are candidates, and after validation the name must exactly match its batch session and zero-padded sequence. `pending.txt`, staging and foreign names are ignored. Scanning includes foreign entries in its finite budget. Per pass hard maxima are **32 candidate attempts, 2,097,152 bytes read and 128 directory entries**; callers may lower them. Over-budget candidates are deferred/preserved. Empty, oversized, partial, schema-invalid, mismatched, symlink and nonregular ready files remain untouched. Rejected candidates still consume the candidate-attempt budget.

After validation, including declared identity checks, the adapter sends copied bytes and copied trusted context to the durable callback. A returned receipt must match the captured canonical hash, batch, namespace and attribution, have a valid receipt ID/counts/time and preserve best-effort semantics. `reportedDrops` must exactly equal the normalized validated batch snapshot (including explicitly reported zero keys); `maxReportedDrops` may retain historical counters but must include and dominate every reported counter. Both snapshots allow only the 12 supported nonnegative safe-integer counters. Callback failures and malformed/mismatched receipts preserve files, never an ACK; ordinary callback failures use reason `callback`, callback `EvidenceError` context/conflict failures retain those reasons, and receipt validation failures use `rejected_preserved` with reason `receipt`. A callback that commits and then fails is recovered by retrying; canonical dedupe returns its original receipt.

Receipt issues must be exact supported union members with the required fields, batch-local event/declaration references, positive safe-integer ordered gap ranges, consistent incoming batch/drop values and decreasing regression counts matching receipt maxima. Event gaps must end immediately before a captured event, contain no captured event, and not exceed the receipt's inserted-event count. Duplicate/conflicting observations and oversized issue lists are rejected; the finite structural ceiling is eight issues per event plus 12 counter regressions and two batch-order observations (142 at the 16-event limit). New accepted receipts must include the batch-local unverified-context and missing-actor observations; missing-actor observations remain required on replays. Duplicate receipts keep historical unverified-context issues even if `expectedBridgeContext` later verifies a declaration, and are not required to add issues when an expectation is later removed. Those aliases are not part of immutable task/run/snapshot attribution.

These checks reject impossible or malformed metadata promised by the interface. They do **not** reconstruct historical stream high-water marks, establish the completeness of historical issue reporting, determine whether a well-formed historical maximum/range is true, or prove that the callback durably committed. The callback remains the trusted source of historical acceptance observations, including original duplicate receipts.

**This adapter intentionally never deletes or renames ready files.** Its accepted status is `accepted_preserved` and every report carries `acknowledgement: 'not_attempted'`. The snapshot includes inode/device, byte count and raw SHA-256. A post-callback identity observation (`unchanged`, `changed`, `missing`) is diagnostic only: it does not authorize deleting a path. Portable Node has no conditional unlink of a pathname only if it still names the captured inode. A check followed by `unlink(readyPath)` can delete a replacement, even after a durable commit, so it is not implemented.

An owner may later design an exclusive private claimed-file protocol under a stopped/exclusively owned writer, then remove only that private claim after matching durable acceptance. A directory descriptor, another identity check or a successful read alone does not provide such ownership. Until that protocol exists, retain the files and use receipts for reconciliation. Preserved accepted files still occupy the addon's 32-file spool and may repeatedly consume the next pass's budget; this package does not promise scan fairness, cleanup, automatic tailing or continued game delivery after the spool fills. This is an explicit integration gap, not a deletion guarantee.

A process crash after DB commit and before any handoff is replay-safe: the ready file survives and a retry returns the original receipt. The GLua emitter's own write/rename crash behavior and possible loss before the worker sees a valid batch remain best-effort and require actual runtime checks.

## Validation and remaining integration

Public-boundary tests in [validation](../../packages/evidence/test/validation.test.ts), [store](../../packages/evidence/test/store.test.ts) and [spool](../../packages/evidence/test/spool.test.ts) use synthetic bridge-shaped bytes, real temporary directories and file-backed `DatabaseSync`. They cover emitter source/kind/realm combinations, byte/type/field bounds and empty collections; reopen, canonical duplicate/no-op and late conflict rollback; caller-owned/global schema isolation, trusted namespace/attribution/query isolation; gap/drop semantics; symlink roots/files, ignored staging, incomplete files, budgets, callback/receipt failures, ready-path/root replacement; and a separate process killed with SIGKILL immediately after durable SQLite commit before ACK. Temp-directory cleanup checks absolute parent/prefix before removal; the crash child is synchronously reaped.

Original validation executed 2026-12-06 UTC: TypeScript 5.9.3 build and source/test typecheck passed; **127 tests passed, 0 failed, 0 skipped** on Node **24.12.0** and host Node **26.11.1**. Compiled ESM exports were also loaded on Node 24.12.0. The isolated minimum-version binary came from the [official Node distribution](https://nodejs.org/dist/v24.12.0/) and its archive was checked against the [official SHA-256 manifest](https://nodejs.org/dist/v24.12.0/SHASUMS256.txt) (`bdebee276e58d0ef5448f3d5ac12c67daa963dd5e0a9bb621a53d1cefbc852fd`, Linux x64 tar.xz). Node 24.12 reports the builtin SQLite experimental notice; tests use its real implementation.

Receipt fix validation executed 2026-12-07 UTC from clean original `9492ab31d81910becc938e1bc4babc7b234a5224`, addressing the remaining P2 receipt-metadata finding of independent Spec review `ad6f8cb3`. The original **127/127** tests were rerun unchanged on minimum Node before edits. The new [public spool receipt suite](../../packages/evidence/test/spool-receipt.test.ts) adds **70 cases**: independent single-field real-store receipt corruptions, all 12 maximum counters, supported issue fields/types/ranges/bounds and impossible combinations, preserved bytes/no ACK, durable receipt lookup and successful real-store duplicate recovery. Positive cases include normalized Lua empty counters, explicit zeroes, unverified declarations, missing actors, historical gaps/out-of-order/regressions after later stream advances, and duplicate replay after expectations change.

Before each relevant implementation slice, the three reported-snapshot corruptions failed **3/3**, the two maxima corruptions failed **2/2**, and the independent `issues: [null]` repro failed **1/1** because the adapter returned `accepted_preserved`. The remaining issue-union slice captured **42 failures** among 48 cases; the six already-covered cases passed. Additional positive historical-expectation replay tests first exposed two overstrict rejections in the new validator and were corrected. Two impossible-history combinations also failed before tightening their checks. Final results:

| Check | Node 24.12.0 | Node 26.11.1 |
| --- | --- | --- |
| Original 127 + 70 new public-boundary cases | **197 passed, 0 failed, 0 skipped** | **197 passed, 0 failed, 0 skipped** |
| Source/test typecheck, TypeScript 5.9.3 | passed | passed |
| Source build, TypeScript 5.9.3 | passed | passed |
| Compiled ESM smoke using real SQLite/spool | passed | passed |

The compiled smoke loads the built public entry, independently corrupts `reportedDrops`, `maxReportedDrops` and `issues` on actual store results, observes `rejected_preserved`/`receipt`/no ACK, and accepts the original real-store duplicate on retry. The existing official Node archive hash was rechecked against the recorded manifest hash; no tools, dependencies or binaries were downloaded for this fix. All checks use existing ignored pins (tsx 4.23.15 and `@types/node` 26.6.11 unchanged).

Exact final commands, from the package directory:

```sh
.validation/node-v24.12.0-linux-x64/bin/node --import tsx --test test/*.test.ts
node --import tsx --test test/*.test.ts
.validation/node-v24.12.0-linux-x64/bin/node .validation/node_modules/typescript/bin/tsc -p tsconfig.test.json
.validation/node-v24.12.0-linux-x64/bin/node .validation/node_modules/typescript/bin/tsc -p tsconfig.json
node .validation/node_modules/typescript/bin/tsc -p tsconfig.test.json
node .validation/node_modules/typescript/bin/tsc -p tsconfig.json
.validation/node-v24.12.0-linux-x64/bin/node .validation/compiled-esm-smoke.mjs
node .validation/compiled-esm-smoke.mjs
sha256sum .validation/node-v24.12.0-linux-x64.tar.xz
```

Red/green logs, final test logs and the compiled smoke script are local ignored evidence under [the package's validation directory](../../packages/evidence/.validation/), not committed artifacts or an independent reviewer verdict. This fix was not integrated into control or the foundation worktree. Another verifier's original-module/captured-server-batch checks remain separate; no actual runtime proof or GMod acceptance is claimed here.

From the repository root with package development dependencies available:

```sh
npm --prefix packages/evidence run build
npm --prefix packages/evidence run typecheck
npm --prefix packages/evidence test
```

This worktree uses ignored `packages/evidence/.validation` pins and an ignored local `node_modules` symlink; neither installed dependencies nor generated `dist` are committed. Test and toolchain results are reported with the source commit by the implementer. These checks are Node/SQLite/filesystem integration checks, **never GMod E2E** and never an independent reviewer verdict.

Remaining work: wire the package into control's sole database writer and serialized command boundary; define authorized project/target/instance/task/run/snapshot lookup and worker callback transport; grant the worker the correct scoped DATA volume root; implement an exclusive claimed-file ACK/reconciliation protocol if cleanup is required; decide retention and receipt/event pagination in control/UI; test actual GLua JSON/error-hook/volume/crash behavior with real server/client identities; verify deployed source/runtime fingerprints and scenario outcomes separately. No HTTP authentication/control hookup or root workspace dependency/lockfile integration is part of this scoped commit.
