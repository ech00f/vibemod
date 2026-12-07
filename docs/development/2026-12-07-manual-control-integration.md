# Manual-control integration evidence — 2026-12-07

Status: **source-only locally committed candidate; not deployed; fresh independent combined Standards + Spec review pending**. This record describes implementer verification, not independent acceptance. No runner, session UI, native producer patch117, private early-stop extension or game launch is included. Historical workspace327 and clock/evidence author counts remain historical.

## Exact source identities

- Published base: `03e6c61f1859a516d8adafd063195f4b89492583`, tree `bbb421cec87b6df68806677b596f8976a1175761`.
- New isolated branch: `feat/manual-control-final-integration`, worktree `.worktrees/manual-control-final-integration`. Root main and the frozen author checkouts were not source execution/write targets.
- Assembled source: `687ce9f2f047f6bfce4012ff408ff4d1ed0478a1`, tree `8e34a5d4b05e86c383c37bc5ce5cfe9b9db800ae`.
- Validated implementation commit: `7cd3e999014dbcaa903eb37d6da3f7d2d9dced14`, tree `55b8dcd606cf04d96f553b65a17e6e408e521b4e`. The subsequent README/evidence documentation append changes no tested implementation, manifests, tests or build outputs. The final documentation-inclusive HEAD/tree and clean status are recorded in the root coordination handoff `manual-control-final-integration-handoff.md` and own ignored `final-identity.json`.

All five history-preserving `cherry-pick -x` operations succeeded without conflicts, in this exact order:

| Original | Integrated commit |
| --- | --- |
| `913774e15c20815d903dba8e0e902f4db0baae19` | `1bfbf5180d2805d084408fbd8e281921b94aab45` |
| `27325410fd275bb8f6900b0945932cffe0dd33dd` | `ac0441a0ba11a27ad4e6a0d6c5245a94796f33ab` |
| `ca054dbae374ca592bc27cd02d6d7d38add757bc` | `3804bad2569fd12f4d0900dcdee959ae065b4f37` |
| `01c3d5027474b67c51fa48602830ff2f0f2ed6cd` | `548ace4fb2ec42d1e09669799420389b715435ea` |
| `2c326a61859ec63d4bd3645ff2fa281c60f6c1c3` | `687ce9f2f047f6bfce4012ff408ff4d1ed0478a1` |

## Integration delta and parity

The integration append adds explicit serial contracts/jobs/evidence/runtime prerequisites before the existing dev/test/typecheck phases and a separate serial `test:smoke:manual-control` build closure. Existing dev watch selectors, recursive phases, root workspace dev dependency/importer, both YAML lock documents and the exact `test:runtime-helpers` command are preserved. Control retains production dependencies contracts/jobs/evidence/runtime/Fastify5.12.8/static11.0.0; evidence retains its contracts declaration dependency. Every manifest dependency matches its lock importer.

[The new smoke](../../apps/control/scripts/smoke-manual-control.mjs) imports the package self-reference `@vibemod/control`, using real exported `TaskStore`, `createControlServer` and `listenManualSessionManager`. It runs two scenarios: optional404/default-memory Tasks, and configured public HTTP injection plus actual private HTTP-over-UDS. It checks create/CAS/idempotency, exact claims/identity/authorization, held uncertainty, numeric insertion evidence pages and exact `{events}`, ingestion/duplicate receipts, WAL reopen, stop/exact cleanup before replacement, fresh old-operation denial versus historical replay, and browser/grant/field/phase negatives. It creates a short private0700 directory, temporary WAL and random in-memory grant, uses bounded requests, never logs the grant, and makes zero diagnostics calls. No public TCP listener is opened by this smoke.

[Byte audit](../../.vibemod/verification/manual-control-final-integration/wiring-and-parity.json) proves:

- Final `manual-sessions.ts` is finalca plus exactly the evidence type import and `evidence()` return annotation; SHA256 `2557f400c6333cecc47df77063aa6ede64678c4da989bf94aa86e3e8f7d269c1`.
- The final 221-line clock test remains byte-identical to ca; SHA256 `429bca3bcf21d5b65f3368e735e62309b901a553ba46e7c3f73b8474f196da58`.
- The manual guide is finalca plus exactly the canonical evidence paragraph. Cleanup, deadlines, outer-rollback boundary and follow-up evidence remain intact. The evidence guide equals final2c bytes.
- Other original control and canonical evidence sources/tests are unchanged from their assigned commits. Base workspace/runtime/infra/runtime/web subtrees, Dockerfile and legacy smokes are unchanged. Docker retains all seven dist copies and its workspace completeness comment. Native117 is not an ancestor.

The complete final changed-path set is the following 31 paths; README and this evidence record are the documentation append:

```text
README.md
apps/control/package.json
apps/control/scripts/smoke-manual-control.mjs
apps/control/src/index.ts
apps/control/src/main.ts
apps/control/src/manual-session-config.ts
apps/control/src/manual-session-manager.ts
apps/control/src/manual-session-socket.ts
apps/control/src/manual-sessions.ts
apps/control/src/server.ts
apps/control/src/store.ts
apps/control/test/manual-session-clock.test.ts
apps/control/test/manual-session-crash-child.ts
apps/control/test/manual-session-crash.test.ts
apps/control/test/manual-session-fixture.ts
apps/control/test/manual-session-listener-child.ts
apps/control/test/manual-session-socket.test.ts
apps/control/test/manual-sessions.test.ts
docs/development/2026-12-07-manual-control-integration.md
docs/development/EVIDENCE-INGESTION.md
docs/development/MANUAL-SESSIONS-CONTROL.md
package.json
packages/contracts/src/evidence.ts
packages/contracts/src/index.ts
packages/contracts/src/manual-session-validation.ts
packages/contracts/src/manual-sessions.ts
packages/contracts/test/manual-sessions.test.ts
packages/evidence/package.json
packages/evidence/src/types.ts
packages/evidence/test/shared-contract.test.ts
pnpm-lock.yaml
```

## Fresh checks and exact evidence

Host `/usr/bin/node` is **26.11.1**; minimum is the exact read-only binary `/home/king/.dsh-workspaces/gmod-agent-platform/.worktrees/evidence/packages/evidence/.validation/node-v24.12.0-linux-x64/bin/node`, **24.12.0**. Tools are existing TypeScript5.9.3, web TypeScript7.0.2, tsx4.23.15 and esbuild0.28.2. Third-party dependencies are individual read-only links; workspace links resolve only into this checkout or its own production copy. No blanket/shared-root node_modules link is used.

Every heavy command used the common root lock with `flock -w 30 -E 75`, `timeout --kill-after=3s 55s`, `NODE_OPTIONS=--max-old-space-size=768`, `GOMAXPROCS=1`, and serial tests `--test-concurrency=1`. Short owned temporary directories avoid Unix socket path overflow. [summary.json](../../.vibemod/verification/manual-control-final-integration/summary.json) indexes **90 command records: 88 exits0 and two repaired harness failures**. Each exclusive per-command JSON/log records actual argv/cwd/exit/duration, measured TAP or unittest totals, resources and SHA256. All required final checks pass; previous failed attempts remain visible, and no lock or timeout failed.

| Fresh check | Node26.11.1 | Node24.12.0 |
| --- | --- | --- |
| All seven production builds from absent dist | 7 exit0 | 7 exit0 |
| All seven source/test typechecks | 7 exit0 | 7 exit0 |
| Full source contracts/jobs/evidence/runtime/control/workspace/web | 4/29/198/13/40/63/13 = **360 pass** | 4/29/198/13/40/63/13 = **360 pass** |
| Full compiled contracts/control | 4/40 = **44 pass** | 4/40 = **44 pass** |
| Focused clock source / compiled | 11 / 11 pass | 11 / 11 pass |
| Focused actual crash/socket recovery source / compiled | 4 / 4 pass | 4 / 4 pass |
| Compiled manual smoke after missing-dist closure | 2 pass | 2 pass |
| Source-free production-copy manual smoke | 2 pass | 2 pass |
| Six public compiled roots; public declarations; browser consumer/bundle | exit0 | exit0 |
| Original clock probe: source / production JS | both exit0 | both exit0 |
| Existing compiled foundations / workspace smokes | both exit0 | both exit0 |

All successful TAP suites have zero failed, cancelled, skipped and todo tests. Focused and compiled counts overlap the full source scenarios and are reported separately. Python helper commands ran once, serially: **31 client +22 SRCDS +55 manager =108 tests**, all pass, exits0; they are independent of Node version and use only existing fixture adapters.

The direct check entrypoints were own ignored `run-phase.py` with `host` and `minimum`, phases `build`, `typecheck`, `test`, `compiled`, `smoke`; host compiled fixture retry used `compiled-retry`, and host alone ran `python`. `validate.py` separately recorded `prepare-production`, `production-exports`, `production-copy-smoke`, `declarations-browser` and the final wiring audit. These helpers are under `.vibemod/verification/manual-control-final-integration/`; every exact expanded command vector is in its matching JSON. Production/test compilation uses the selected Node plus local `typescript/bin/tsc -p`; web uses its own TS7 and Vite. Source tests use `--import tsx`, web tests use `--experimental-strip-types`; all test commands explicitly request TAP and concurrency1.

Compiled test emission used the existing control/contracts test configs with `--noEmit false --declaration false --sourceMap false` into own ignored directories. All **13** emitted source JS files were replaced with, hashed against and rechecked against that runtime's fresh production JS. Source-free copies retain unchanged real manifests, all seven dist outputs, own package links and two individual third-party production dependency links. They contain no application source or TS loader. All **98** copied files are byte-identical between the two independently built runtime copies. Actual package roots load without invoking diagnostics. Strict declarations resolve all nine shared evidence names to the same contracts declaration symbols. The browser consumer uses DOM libraries and `types: []`, has four numeric/shape expected-error negatives, and bundles only four contracts runtime modules plus the consumer, with no Node/evidence runtime closure.

The original clock probe SHA256 stays `a2e1268ad8fb8424826952a355e7af2914e18c003747e92ba90458a911f95558`. Its own copy changes only the output directory, with inverse-byte-parity proof; the supported `SPEC_STORE_ENTRY` override selects this checkout's source or production store. Original author/reviewer scripts and evidence were not overwritten. Historical baseRED/fixedGREEN runs were not relabelled as current checks.

## Repaired attempts and process exception

The first root `pnpm run test:smoke:manual-control` unexpectedly auto-materialized **102 cached packages, downloaded0**, before passing both smoke scenarios. This violated the assignment's no-install constraint; this run is not claimed install-free. Its exact log/record/hash are preserved in `unexpected-install.json`. The unexpected own dependency/dist state was preserved under own ignored `unexpected-pnpm-state/`; original individual third-party and own workspace links were restored and rechecked. All replacement checks use direct installed tools. Further pnpm run/build/test/typecheck CLI wrappers were skipped to avoid another implicit install; the declared root script graph/importers were audited and the missing-dist closure executed with those local compilers. This is a validation boundary, not a claim that pnpm's auto-install behavior was fixed.

Two separate harness failures are retained: tsx's version CLI failed with EINVAL because a long TMPDIR exceeded the Unix socket path limit; a short owned TMPDIR fixed it. The first compiled control fixture lacked Fastify links (16 pass, four file-load failures); adding individual read-only Fastify/static links to that own fixture yielded the unchanged 40/40 suite and 11/11 +4/4 focused passes. Neither repair changed production control or frozen tests. No permission denial or escalation occurred.

Under-lock MemAvailable was **1,091,684–1,701,548 KiB**, disk free **5,406,707,712–5,414,862,848 bytes**; swap was already nearly full. Maximum command duration **14.783s**, maximum recorded child RSS **578,096 KiB**; zero lock/timeout failures. No overlapping heavy commands were run.

## Limits and next gate

Not run: aggregate `test:smoke`/legacy smoke-control (doctor), live diagnostics/doctor, interactive dev watchers, browser UI/Chromium, Docker/image/production installation or deployment, Steam/credentials, native game/server/client, network/model operations, runner/UI/native117 integration, or the historical additional Spec probes. Existing protected4310 control and artex-pg were untouched. There was no delegation/reviewer invocation, push, service provisioning, provider-overlay or profile change.

TaskStore still owns the single product DB; start never finishes a Job and stop changes the same Job. Unknown/conflict/denied/busy observations retain ownership. Cleanup reports on reconciling ownership do not heartbeat; fresh old operations reject after terminal replacement, while historical receipts replay without revival. Separate caller-owned cancellation rollback behavior is unchanged. Deadline handling remains traffic-driven: no autonomous idle watchdog or guaranteed wall-clock shutdown during outage. UDS recovery evidence remains limited to the same Linux PID/network namespaces, trusted UID, private path and unchanged grant. Synthetic bridge data and source markers establish no native map, heartbeat, Lua-error, source-delivery or human-acceptance proof.

The coordinator must obtain fresh independent combined Standards + Spec on the final clean candidate before publication. Earlier individual source reviews do not accept this combined tree.
