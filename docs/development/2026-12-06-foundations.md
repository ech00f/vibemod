# Runtime foundations: source integration evidence

Measured **2026-12-06 UTC** in `/home/king/.dsh-workspaces/gmod-agent-platform/.worktrees/foundations`, branch `feat/runtime-foundations`. This report covers root workspace integration, isolated Node/SQLite/filesystem foundations and production packaging. **T-03 and T-06 are not complete.** No HTTP/job/worker connection, scheduler, runtime manager or game acceptance is implied.

## Source identity and scope

The worktree started clean at `06de981a332139fa8461c4d9a9dccb89d29436d8`. The author commits were cherry-picked sequentially, without conflicts:

| Foundation | Author commit | Local cherry-pick |
| --- | --- | --- |
| Durable jobs | `2f68bb4dcc2e74430656cb52cca33b4bd18cdc80` | `5b1c544b6df89ea37aded65ed1dfe4d9fab878f4` |
| Bridge evidence | `9492ab31d81910becc938e1bc4babc7b234a5224` | `15d560269302caa8d4c966a3821f0b6f3e431b49` |

Author documentation remains [DURABLE-JOBS.md](DURABLE-JOBS.md) and [EVIDENCE-INGESTION.md](EVIDENCE-INGESTION.md). Neither package implementation, tests, package configuration nor author document was changed during integration. Exact directory tree IDs match their author commits: jobs `0a0f0c3ee8ea72f26b8c1f984c13a15fb7421b42`, evidence `fed603b5f9865f956d83afc40aa60a9e6f06a6e6`.

The integration delta is limited to root [package.json](../../package.json), [pnpm-lock.yaml](../../pnpm-lock.yaml), [Dockerfile](../../Dockerfile), [scripts/smoke-docker.mjs](../../scripts/smoke-docker.mjs), new [scripts/smoke-foundations.mjs](../../scripts/smoke-foundations.mjs), and this document. The existing workspace wildcard already includes both packages; [pnpm-workspace.yaml](../../pnpm-workspace.yaml) did not need changes. No AGENTS, control, contracts, web, runtime or other author-scope edits were made.

The local integration commit follows the two cherry-picks and contains this report. Author reviews and the final combined-tree verdict remain coordinator-owned; these measurements are implementer evidence, not an independent verdict. Nothing was pushed, merged, rebased, deployed or published from this worktree.

## Integration changes and observed failures

- Root recursive build/test/typecheck discover both new packages. The lockfile adds `packages/jobs` and `packages/evidence` importers with their existing pinned dev dependencies; it does not alter dependency versions.
- Production Docker copies both new `dist` directories explicitly. Root and package dependency trees still come exclusively from `production-dependencies`; the build stage supplies only individual built artifact directories. Development `node_modules` are not copied over production dependencies.
- Root `test:smoke` adds a built-foundations smoke after the existing control smoke. It opens its own file-backed WAL SQLite database and checks both packages on one caller-owned handle, schema isolation, restart persistence, immutable finish/evidence receipts, dedupe and namespace separation. Its events and job payload are explicitly synthetic, with no external execution or product wiring.
- Docker smoke accepts `VIBEMOD_SMOKE_IMAGE`, allocates an ephemeral loopback port, and sets the same `PORT` inside the container and in the published mapping. It retains unique names, a labelled private volume, resource limits, and labelled cleanup. The first attempt mapped an external random port to internal 4310 and correctly failed the existing Host/Origin guard; the corrected harness passed on **127.0.0.1:40811**. No control change or guard bypass was needed.
- Isolated CLI smoke exposed an existing root integration defect: `pnpm --filter @vibemod/runtime run doctor` normalizes the runtime's exit **2** to **1**. In the same container, direct compiled doctor returned 2 and both old wrappers returned 1, despite reporting `execution_context: container`. A direct non-recursive root script preserved 2. Root `doctor` now invokes the unchanged runtime source CLI with `node --import tsx packages/runtime/src/doctor.ts`, preserving its pre-build behavior. The existing CLI smoke's exit assertion reproduced the defect before the fix and passed afterwards. Runtime implementation and package scripts remain unchanged.
- The first offline lockfile-only run lacked cached registry metadata for `glob` and failed. The retry with `--prefer-offline` completed policy validation; the subsequent host frozen install reused all **102** packages and downloaded **0**. The final frozen offline install also passed. Fresh Docker stages downloaded their small npm dependency sets (73 production / 102 development); base image layers were cached.

## Reproducible validation

Host tooling: Node **v26.11.1**, pnpm **12.13.0**, TypeScript **5.9.3** for jobs/evidence. The web package retains its existing pinned tooling. Root test totals are **178 passed, 0 failed, 0 skipped**:

| Package | Tests passed |
| --- | ---: |
| contracts | 1 |
| runtime | 13 |
| web | 13 |
| control | 11 |
| jobs | 13 |
| evidence | 127 |
| Total | **178** |

Commands were run from the foundations root unless noted:

```sh
pnpm install --lockfile-only --offline --ignore-scripts   # initial missing-metadata failure
pnpm install --lockfile-only --prefer-offline --ignore-scripts
pnpm install --frozen-lockfile --prefer-offline
pnpm build
pnpm typecheck
pnpm test
pnpm install --frozen-lockfile --offline                  # final root manifest
lua5.1 examples/bridge-smoke/protocol_checks.lua
luac5.1 -p bridge/vibemod_dev/lua/autorun/vibemod_dev.lua \
  bridge/vibemod_dev/lua/vibemod_dev/sh_protocol.lua \
  bridge/vibemod_dev/lua/vibemod_dev/sv_bridge.lua \
  bridge/vibemod_dev/lua/vibemod_dev/cl_bridge.lua \
  examples/bridge-smoke/protocol_checks.lua
git diff --check
git diff --exit-code 2f68bb4dcc2e74430656cb52cca33b4bd18cdc80 -- packages/jobs docs/development/DURABLE-JOBS.md
git diff --exit-code 9492ab31d81910becc938e1bc4babc7b234a5224 -- packages/evidence docs/development/EVIDENCE-INGESTION.md
```

All commands after the indicated initial metadata failure passed. Build/typecheck include both foundations and all existing modules. Pure Lua returned **170/170**, and standard Lua 5.1 parse passed; these are not GMod engine checks.

### Exact minimum Node 24.12.0

Reused, read-only, the existing binary at `/home/king/.dsh-workspaces/gmod-agent-platform/.worktrees/evidence/packages/evidence/.validation/node-v24.12.0-linux-x64/bin/node`. No duplicate download or author-worktree modification was performed.

The existing tar.xz archive SHA-256 is `bdebee276e58d0ef5448f3d5ac12c67daa963dd5e0a9bb621a53d1cefbc852fd`, matching the [official Node 24.12.0 checksum manifest](https://nodejs.org/dist/v24.12.0/SHASUMS256.txt). Streaming the archive's `bin/node` member and the existing extracted executable produced the same SHA-256, `16143bdaa79716e871d3d9b2f50ce680bca293eba7f0c3fc1d004ed2258fc839`. The binary reports `v24.12.0`.

```sh
export PATH=/home/king/.dsh-workspaces/gmod-agent-platform/.worktrees/evidence/packages/evidence/.validation/node-v24.12.0-linux-x64/bin:$PATH
node --version
node --import tsx --test packages/jobs/test/*.test.ts
node --import tsx --test packages/evidence/test/*.test.ts
node scripts/smoke-foundations.mjs
```

**13 jobs + 127 evidence tests passed**, with zero failures/skips, and the compiled ESM/WAL interoperability smoke passed. PATH was explicitly prefixed so evidence's spawned `node`/tsx crash test and jobs' child/worker paths also use the minimum runtime. The Node 24.12 SQLite experimental notice was emitted normally. These tests include actual file-backed SQLite, concurrent claim workers, abrupt-process/reopen cases, and the evidence commit-before-ACK crash case; they do not execute a game.

### Docker build and isolated smoke

Preflight available memory was approximately **3.8 GiB**, swap already full, and the visible filesystem had **5.4 GiB** free. A later sample retained approximately 3.6 GiB available / 5.4 GiB free. No Docker pruning, storage repair or game downloads were performed. Docker builds used **768 MiB / 1 CPU per RUN**; test containers used 384 or 512 MiB, 1 CPU, 128 pids, read-only rootfs, dropped capabilities, no-new-privileges and 64 MiB `/tmp`.

```sh
docker build --resource memory=768m --resource cpu-quota=100000 \
  --resource cpu-period=100000 --progress plain --target control \
  --tag vibemod-control:foundations-15d5602 \
  --iidfile artifacts/foundations-20261206/docker-image-id.txt .
docker build --resource memory=768m --resource cpu-quota=100000 \
  --resource cpu-period=100000 --progress plain --target build \
  --tag vibemod-foundations:build-15d5602 \
  --iidfile artifacts/foundations-20261206/docker-build-stage-id.txt .
VIBEMOD_SMOKE_IMAGE=vibemod-control:foundations-15d5602 node scripts/smoke-docker.mjs
```

| Artifact | Exact measured identity |
| --- | --- |
| Official Node base | `node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f` |
| Production image | `sha256:0cb127a0a78af3b725643d174a5ee0835fcbec4deb56e2543d9f1fb6cffac098`, 370426515 bytes, actual Node **v24.23.0** |
| Cached build-stage export | `sha256:88c67f58673948bb50747744ddcde1118af858e5d6ded90f7fd6e7ce6ab0c0c6`, 668048310 bytes |
| Jobs built entry | `packages/jobs/dist/index.js`, SHA-256 `ace38f6a75733cac3be754f48b6946e9d5e866a5738f9ccdcbeb0f0f62650fdf` |
| Evidence built entry | `packages/evidence/dist/index.js`, SHA-256 `55d2bc90411bea96caaeb43709cf94ce2531b0d9fd7e72909291b1973eb94b23` |
| Web bundle | `index-CA7ihXc0.js`, SHA-256 `d4101e866fe1378442f3ae394e12b43acd6abe602f7abd507b65312a9d4efd60` |

The production image passed package self-import from each package's ESM export boundary and the shared WAL/restart smoke at UID 1000 with `--network none`. Only the smoke script was mounted read-only; no dependency tree, host home, Steam files, Docker socket or product database was mounted. The production virtual store contained no TypeScript, tsx, Node type or Vite development package entries. All **24** generated jobs/evidence `.js`, declaration and source-map files match the host build byte-for-byte; full hashes are in the raw manifest.

The built CLI/API smoke was run inside the build-stage image with `--network none`, no host data mounts and a private tmpfs. The final root manifest was mounted read-only to validate the doctor fix without repeating compilation or changing the exported image. The final Docker smoke script's port correction is also root-only and is not copied into the production image. Thus the image records the prior build snapshot; its product modules and all foundation artifacts are identical to the final source build, while its unused root scripts are not asserted to be the final integration commit.

```sh
docker run --rm --name vibemod-foundations-cli-fixed-15d5602 \
  --label vibemod.verification=foundations-cli --network none --user 0:0 \
  --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  --memory 384m --cpus 1 --pids-limit 128 \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m \
  --mount type=bind,src=/home/king/.dsh-workspaces/gmod-agent-platform/.worktrees/foundations/package.json,dst=/app/package.json,readonly \
  --workdir /app --entrypoint sh vibemod-foundations:build-15d5602 \
  -c 'node --version && node scripts/smoke-control.mjs && node scripts/smoke-foundations.mjs'
```

PASS: actual built CLI listener, HTML/JS/404 assets, own synthetic application sessions, project/task/message/CAS, draft/queued pause/resume, SQLite restart, fresh session after restart, real linked runtime import, root doctor JSON/**exit 2**, clean SIGTERM. Production-image HTTP smoke independently passed nonroot/read-only web/control/runtime, container diagnostics, private-volume persistence and session renewal. It used `vibemod-integration-smoke-15a7013c` and its labelled `-data` volume at loopback40811; both were removed after the run. Earlier failed smoke containers/volumes were also cleaned up by their guarded finally paths.

## Live services and deliberate omissions

Protected services remained running with unchanged IDs, images, start times, restart counts and published ports:

- `vibemod-control-1`: container `9a7aced5e0b0de76d0181ff8be56f636bdd5d59f983e43afc5f4461c991b9a47`, image `sha256:b7d93c144597429bfdb75e2c8b84fc5aa0e95d2bdd9519eb81f597a7b7749428`, started `2026-12-06T22:23:26.914422165Z`, restart count 0, `127.0.0.1:4310`.
- `artex-pg`: container `c80ee9ff3cc7a4cdf7fc3c74ab7700ca727e97c0d601612d6482f42a01467ec8`, image `sha256:5660c2cbfea50c7a9127d17dc4e48543eedd3d7a41a595a2dfa572471e37e64c`, started `2026-12-06T09:11:26.462927676Z`, restart count 0, `127.0.0.1:5433`.

The original default4310 Docker smoke was never run unmodified. Host CLI diagnostics were deliberately omitted to avoid reading host Steam installation/auth/session data; the existing CLI/API smoke ran in the isolated container instead. Browser/Vite smoke was not repeated because no web/control implementation changed and the bundle digest is unchanged. No game launch, game/auth/session read, Steam installation, client/server probe, multiplayer/visual acceptance, worker transport, control database integration, job dispatch or queue-to-Task lifecycle change was performed. Other agents' probes were not used as this worktree's evidence or modified. No main/push/merge/rebase or changes to another worktree were performed.

T-03 still needs runtime manager/external generation fencing and reconciliation with actual side effects. T-06 still needs control's authorized sole-writer boundary, worker transport and scope, safe claimed-file ACK/cleanup design, and actual GLua/server/client ingestion evidence. Preserved spool files, isolated queue completion and synthetic receipts do not establish game readiness or successful delivery.

## Raw evidence

Raw files remain local and ignored under [artifacts/foundations-20261206](../../artifacts/foundations-20261206/); they are not source or publication artifacts:

- [Preflight and initial offline metadata failure](../../artifacts/foundations-20261206/preflight-lockfile.log), [successful lockfile generation](../../artifacts/foundations-20261206/lockfile.log), [frozen install](../../artifacts/foundations-20261206/frozen-install.log), [final frozen/scope check](../../artifacts/foundations-20261206/final-frozen-scope.log).
- [Root build/typecheck/178 tests](../../artifacts/foundations-20261206/root-checks.log), [Lua/source checks](../../artifacts/foundations-20261206/source-lua-checks.log), [immutable author identities](../../artifacts/foundations-20261206/author-identity.log).
- [Official binary checksum comparison](../../artifacts/foundations-20261206/node2412-checksum.log), [Node 24.12 suites and built smoke](../../artifacts/foundations-20261206/node2412-checks.log).
- [Production build](../../artifacts/foundations-20261206/docker-build.log), [cached build-stage export](../../artifacts/foundations-20261206/docker-build-stage.log), [production package exports/dev absence/hashes](../../artifacts/foundations-20261206/docker-packages.log), [24-file comparison](../../artifacts/foundations-20261206/artifact-comparison.log), [complete artifact manifest](../../artifacts/foundations-20261206/build-artifacts.json).
- [Initial Docker port mismatch](../../artifacts/foundations-20261206/docker-http-smoke.log), [passing ephemeral Docker smoke](../../artifacts/foundations-20261206/docker-http-smoke-retry.log).
- [Initial CLI exit mismatch](../../artifacts/foundations-20261206/cli-api-smoke.log), [minimized failing comparison](../../artifacts/foundations-20261206/doctor-exit-diagnosis-results.log), [direct-wrapper comparison](../../artifacts/foundations-20261206/doctor-wrapper-comparison.log), [passing existing CLI smoke](../../artifacts/foundations-20261206/cli-api-smoke-fixed.log).
- [Image/resource/protected-service sample](../../artifacts/foundations-20261206/packaging-status.log); final source/teardown/commit state is recorded in [final-status.log](../../artifacts/foundations-20261206/final-status.log) after the scoped local commit.
