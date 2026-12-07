# Workspace final integration candidate — 2026-12-07

Status: **implementation checks complete; independent combined-tree Standards/Spec review pending**. This is implementer evidence on the assembled candidate, not an independent review verdict, runtime delivery proof, publication, or acceptance.

## Frozen inputs and conflict ownership

A new `.worktrees/workspace-final-integration`, branch `feat/workspace-final-integration`, was created from exact clean published main `44b4b7acc41f0347e4f10f30f4f9cf64a9d664f9` (tree `9ba74b7b664e37c3e70349060043660d1d670896`) after verifying that both path and branch were absent. Root/main and the original worktrees remain unchanged. Applicable AGENTS, [architecture](../ARCHITECTURE.md), [orchestration](../AGENT-ORCHESTRATION.md), [evaluation](../EVALUATION.md), the complete [workspace contract](SOURCE-WORKSPACE.md), coordinator handoff and both separate independent package reports were read before assembly.

Explicit cherry-picks, in order:

| Input | Candidate commit | Purpose |
| --- | --- | --- |
| `9a2c5eda259ea550fed50998bf952a8420c87c31` | `927052c` | Original package; scoped bytes equal author `1143be97885168ea5eaaf84b03723940f7482f6b` |
| `82505423ffb5b113cfb6e80fb1f8d454b6bf16b7` | `a700961` | Prior root preparation: serial scripts, lock importer, Docker dist, compiled smoke |
| `7b48d0d9cd9450d522d351f6ed97f9b99e2e150e` | `0126af3` | Reviewed source-byte/raw-path repair and regressions |

The integration implementer resolved the sole conflict in root [package.json](../../package.json): retain current `test:runtime-helpers` verbatim and include the prior preparation's serial recursive build/test/typecheck phases and workspace smoke. No current driver, infrastructure, runtime, jobs, evidence, contracts or application implementation was replaced. The later documentation commit identity and final complete tree are recorded after commit in the ignored coordinator handoff, avoiding a self-referential commit claim.

Every tracked byte and Git executable mode under `packages/workspace/**`, plus [SOURCE-WORKSPACE.md](SOURCE-WORKSPACE.md), equals reviewed repair `7b48d0d`; package subtree `f9a11c06c77dee8db0c140ce630c3aede3e8a3cb`. Its full original review tree is `d1361746f105e26b89145c4ea702b83cf950ffe3`. Separate independent package Standards review found **0 hard breaches, 1 optional nonblocking P3** (repeated strict BOM-preserving TextDecoder options); Spec found **0 findings**, supporting closure of all three P2s. Both were static/evidence audits and did not rerun tests. No optional refactor or package edit was made here. Those package verdicts do not certify this combined tree.

Authored root scope is [package.json](../../package.json), [pnpm-lock.yaml](../../pnpm-lock.yaml), [Dockerfile](../../Dockerfile), [smoke-workspace.mjs](../../scripts/smoke-workspace.mjs), focused [README](../../README.md) additions and this report. Dockerfile/lock bytes equal prior prep `8250542`. The smoke's only subsequent change updates its success message so it no longer calls the closed package findings open; its operations are unchanged. No manual-session-control, clock, evidence-export or native-context branch was imported.

## Root package and production closure

The existing `packages/*` workspace glob discovers `@vibemod/workspace`. Root adds only a **development dependency** for its standalone public-export smoke; no production caller depends on it. Its lock importer reuses the pinned TypeScript 5.9.3, tsx 4.23.15 and Node types 26.6.11. No external dependency version changed. Recursive build/test/typecheck phases use `--workspace-concurrency=1`; runtime prerequisite ordering is retained. `test:smoke` appends the new workspace smoke, and `test:smoke:workspace` builds that package and runs it separately.

Production policy remains **include the dormant package with a complete compiled export**. The existing production-dependencies COPY provides package metadata/source; the added build-stage COPY supplies workspace `dist`. All existing contracts/runtime/jobs/evidence/control/web dist COPY targets remain present. The unchanged [.dockerignore](../../.dockerignore) excludes worktrees, dependencies, generated dist, validation and local evidence from the source context. Neither a new runtime caller nor a capability/grant/service is activated, and Git is not added to the control image.

Static checks verified the complete seven-target Docker COPY closure against fresh generated outputs, public JavaScript/type export paths, production dependency declarations, the exact workspace lock importer, and absence of a workspace production dependency in control/runtime/jobs/evidence. The compiled import graph uses only existing relative dist modules, Node builtins and declared production dependencies; workspace has no third-party runtime imports or dependencies.

An ignored production-copy fixture contains only the six server/package manifests and fresh dist, plus audit scripts and declared production links. It contains no copied source, tests or development tools. On **both Node versions**, actual public exports for contracts/runtime/jobs/evidence/workspace/control resolve to the fixture's compiled `dist/index.js` and import successfully; no server, collector or doctor is invoked. Workspace self-reference uses its real package exports with **no root development link**. The copied workspace smoke also passes there, exercising Git/worktree/CAS using the copied compiled export. Static graph checks rule out fallback to undeclared ancestor development dependencies. This verifies local copy/import closure, not the contents or behavior of an actual Docker image or a newly installed production dependency tree. **Docker build/run and pnpm installation were not performed.**

The standalone smoke creates a synthetic disposable repository and canonical disjoint repository/worktree/artifact roots. It checks detached worktree creation at the exact base SHA; scoped read/list/search; edits with actual expectedVersion; nonempty addition/deletion; deterministic and immutable reopened snapshots; diff/snapshot identity; Git apply/check in a second isolated tree; unchanged baseline bytes/HEAD; and clean owned-worktree removal. Each fixture Git command has fixed argv, a five-second deadline and a 256 KiB output cap; workspace operations have a 30-second abort signal and the smoke a 45-second watchdog. Success cleanup verifies the entire fixture's exact realpath, temporary parent, prefix and device/inode; failure preserves it. No existing source repository or runtime data serves as a fixture.

## Fresh validation method

Evidence lives only in this worktree's ignored `.vibemod/verification/workspace-final-integration/`: `dependency-links.json`, `run-checks.py`, per-command JSON/logs, `summary.json`, `parity-and-production-closure.json`, host output hashes/archived dist, production-copy fixture and final identity audit. JSON records contain exact argv/cwd, wrapper argv, selected PATH, timestamps, resource samples, exit, TAP counts, log hashes and child reaping. Earlier package/prior-integration evidence was not overwritten. The old **278-test** preparation run is historical; it is not this candidate's result.

No package manager command or installation ran, including offline/lockfile-only installs. Each root/package `node_modules` created here is an owned real directory with per-dependency links to already available **read-only third-party package directories** in `.worktrees/workspace-integration`; all `@vibemod/*` links point into this new checkout. Root node_modules is not a symlink. Versions were checked against each manifest before linking. Tools: host Node **26.11.1**, exact minimum **24.12.0**, Git **2.56.0**, Python **3.14.7**, TypeScript **5.9.3** (web's existing **7.0.2**), tsx **4.23.15**. Minimum binary remains read-only at `.worktrees/evidence/packages/evidence/.validation/node-v24.12.0-linux-x64/bin/node`, SHA-256 `16143bdaa79716e871d3d9b2f50ce680bca293eba7f0c3fc1d004ed2258fc839`.

All seven dist directories were absent before the host build. After host checks, only this checkout's dist directories were moved into its ignored evidence after verifying exact canonical source/destination paths. All seven were absent again before the minimum-Node build. Both builds compile this checkout; no earlier worktree dist is linked or copied. Every generated output byte, including declarations/maps and web assets, is identical between the two builds.

Prerequisites were rebuilt serially in this order: contracts, evidence, jobs, workspace, runtime, control, web. Strict test/source typechecks then passed for every package. Commands directly invoke the pinned local compiler/Vite or Node rather than pnpm wrappers, avoiding implicit install. For each runtime, exact command forms from the recorded package cwd are:

```sh
# NODE is /usr/bin/node, then the exact minimum executable above.
# TSC is that package's node_modules/typescript/bin/tsc, falling back
# to this checkout's root compiler for packages without their own compiler.
"$NODE" "$TSC" -p tsconfig.json
# Web build uses its pinned Vite instead:
"$NODE" node_modules/vite/bin/vite.js build
"$NODE" "$TSC" -p tsconfig.test.json
# Web typecheck uses its pinned compiler:
"$NODE" node_modules/typescript/bin/tsc --noEmit
# All tests in contracts/evidence/jobs/workspace/runtime/control:
"$NODE" --import "$CHECKOUT/node_modules/tsx/dist/loader.mjs" --test --test-concurrency=1 --test-reporter=tap test/*.test.ts
# Web's complete test suite:
"$NODE" --experimental-strip-types --test --test-concurrency=1 --test-reporter=tap src/*.test.ts
# Checkout root, compiled public export with no source loader:
"$NODE" scripts/smoke-workspace.mjs
```

All **54 recorded check invocations exit 0**. Every heavier check holds the common root `.vibemod/verification/manual-control-validation.lock` via `flock -w 30`, then `timeout --signal=TERM --kill-after=3s 55s`; `NODE_OPTIONS=--max-old-space-size=768`, test concurrency **1**, selected Node first in PATH, TSX cache disabled. The launcher runs each disposable process group separately and acts as a child subreaper. **135 descendant exit records were reaped; zero process groups remained.** Maximum measured step wall time including lock acquisition was **14.488 seconds**. Fresh pre-command samples recorded **1,065,752–2,696,724 KiB MemAvailable**, **0–6,044 KiB free swap**, and **5,537,509,376–5,541,449,728 bytes free disk**; these are observations, not capacity claims.

## Actual results

| Check | Node 26.11.1 | Node 24.12.0 |
| --- | --- | --- |
| Fresh serial builds, all seven targets | PASS, all exits 0 | PASS, all exits 0 |
| Strict source/test typechecks, all seven | PASS, all exits 0 | PASS, all exits 0 |
| Contracts | 1/1 | 1/1 |
| Evidence | 197/197 | 197/197 |
| Jobs | 29/29 | 29/29 |
| Workspace built public-export suite | 63/63 | 63/63 |
| Runtime injected fixtures | 13/13 | 13/13 |
| Control in-process API/store fixtures | 11/11 | 11/11 |
| Web | 13/13 | 13/13 |
| **Complete TypeScript test total** | **327/327** | **327/327** |
| Direct compiled public workspace Git/worktree/CAS smoke | PASS, exit 0 | PASS, exit 0 |
| Source-free production-copy public exports + workspace smoke | PASS, both exits 0 | PASS, both exits 0 |

Both complete suites have **0 failed, skipped, cancelled or todo**. Counts include nested tests. The workspace suite imports its public compiled package export and covers BOM preservation, empty-file patch transitions, malformed raw filenames, exclusions and byte/mode comparisons using Git apply/check in distinct disposable trees. This integration did not rerun historical baseline RED or adapted direct-source harnesses; their package recovery records remain separate. The normal-path standalone smoke does not supply those edge cases by itself.

The unchanged `test:runtime-helpers` command's three Python invocations ran separately and serially under the same lock/deadline: `python3 -B -m unittest discover -s infra/runtime/client -p 'test_*.py'` (**31**), `python3 -B infra/runtime/srcds/test_guards.py` (**22**), `python3 -B -m unittest discover -s infra/runtime/manager/tests -p 'test_*.py'` (**55**). **108/108 passed**, all exits 0, using mocks/fake executables and disposable files only. The earlier 14 additional independent Spec probes were not rerun and are not added to this count.

## Caller limits and remaining gates

`openWorkspace(config)` and its host are trusted infrastructure requiring existing canonical, pairwise disjoint roots and trusted Git/PATH. Readers expose read/list/search/diff; writer authority comes from the original host's owned-worktree capability and actual version tokens. Snapshots are immutable artifact operations, not runtime/deployment receipts. Ownership is process-local; reopened CAS does not adopt worktrees. External writers still require cooperative serialization; durable recovery/fencing, authenticated role-derived grants, per-execution Task permissions, artifact authorization/retention, contract mapping and Task linkage remain future work. No coordinator/control source-write route was added.

[SOURCE-WORKSPACE.md](SOURCE-WORKSPACE.md) is the byte-frozen package report; its root-importer integration todo predates the root integration supplied here. Its caller/runtime limitations still apply. The full independent package reports remain local at `.worktrees/workspace/packages/workspace/.validation/recovery-20261207-1754/final/review-standards.md` and `review-spec.md`; the coordinator handoff binds their unchanged package identity.

Not run: pnpm CLI build/test/typecheck/install wrappers, aggregate `test:smoke` or existing `smoke-control` (it invokes doctor), foundations/browser/Docker smokes, actual image/production installation, real doctor/host discovery, native/game/client/server/Steam/login, network/model calls, runtime/deploy, or the active manual-control/clock/evidence/native-context work. Protected listener 4310, artex-pg, runtime data and history were not touched. No private configuration/grant edits, root merge or push occurred.

The coordinator must dispatch **fresh independent Standards and Spec review on the exact final frozen combined commit/tree**. This implementer neither dispatches those reviewers nor self-certifies combined-tree readiness. Final clean identity, scoped parity, exact command manifests and remaining limits are recorded in root `.vibemod/coordination/workspace-final-integration-handoff.md` after the local documentation commit.
