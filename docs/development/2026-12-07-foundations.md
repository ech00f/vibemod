# Runtime foundations: final combined-source packaging evidence

Measured **2026-12-07 UTC** in the existing `.worktrees/foundations`, branch `feat/runtime-foundations`. This continues the preserved root-integration work; no new worktree, reset, author-package edit or replacement implementation was made. **T-03/T-06 and Task execution are not complete.** These are root/build/package/Node/SQLite/isolated HTTP measurements, not game acceptance.

## Source identity and scope

The resumed clean source baseline was `1ca5d9be02d411a65f8ec1182a9547659b7f2e09`. The only preserved uncommitted file was `scripts/smoke-docker.mjs`, adding `nodev` to its private tmpfs, an explicit no-swap memory limit, and bounded local Docker logs. This continuation retained those changes and added `compress=false` for the single-file local log configuration. The only additional tracked file is this report. No AGENTS, README, control, web, contracts, runtime, author-package code/tests/configuration or author documentation was changed.

The baseline already includes the root integration and subsequent author fixes. It includes main's runtime-plan documentation at `b10862c11956bf1c21c5b6b80db8d90476ed231d` through merge `2bdf61c8ad0c14e4993ed8d3929f6054fd83bbad`. Exact directory/document comparison passed:

| Unchanged author boundary | Author commit | Integrated directory tree |
| --- | --- | --- |
| `packages/jobs` and [DURABLE-JOBS.md](DURABLE-JOBS.md) | `17b064ad4a51a2e0407cbeecf67212115550f478` | `cf47cc4fc7285172076bf0c5afefe2bf01bfd8be` |
| `packages/evidence` and [EVIDENCE-INGESTION.md](EVIDENCE-INGESTION.md) | `d12b6610075e2a10b91d177d315b67490c65ea9e` | `c6a7fb74997f9cddcf025b451014a415b9eb02ad` |

The executable-source identity is the SHA-256 of `JSON.stringify(files)`, where `files` maps sorted tracked paths to their SHA-256 values. It covers **77** non-Markdown files selected by `git ls-files` under `scripts`, `apps`, `packages`, plus the root Docker/manifests/lock/workspace/TypeScript configuration paths. Its aggregate is **`50ec5148296a58b751aaddb21f33460da023c5bc1ef20d6ca8414cdf8dcee114`**. Every selected file in the new build-stage image matched the final working-tree file. The exact selection and individual hashes are retained in `executable-source-manifest.json`.

This report was written after the measurements. It is **not** asserted to be embedded in either image, and the pre-report baseline SHA is not presented as the final integration commit. The local commit containing this report contains the final executable source described by the manifest; its full SHA and clean status are recorded after commit in `final-status.log`. This avoids a self-referential commit/image claim. Generated artifacts and logs remain ignored local evidence.

## Reused completed checks

The replacement implementer read the preserved logs in full before reuse. The source packages, root manifests/lockfile and build configuration remained unchanged throughout this continuation. Only the Docker smoke harness and this report differ from the baseline, so the passed source suites were not rerun for activity alone.

Host tools: Node **v26.11.1**, pnpm **12.13.0**; jobs/evidence retain TypeScript **5.9.3**, tsx **4.23.15** and Node types **26.6.11**. The saved `root-checks.log` proves these commands passed:

```sh
pnpm install --frozen-lockfile --offline
pnpm build
pnpm typecheck
pnpm test
node scripts/smoke-foundations.mjs
```

The four pnpm commands were each bounded by `timeout --signal=TERM --kill-after=10s 300s`. Root totals are **264 passed, 0 failed, 0 skipped**:

| Package | Passed |
| --- | ---: |
| contracts | 1 |
| runtime | 13 |
| web | 13 |
| control | 11 |
| jobs | 29 |
| evidence | 197 |
| Total | **264 = 38 + 29 + 197** |

The saved exact-minimum run used the already-present executable read-only, with its directory first in PATH so spawned `node` processes also use the minimum version:

```sh
export PATH=/home/king/.dsh-workspaces/gmod-agent-platform/.worktrees/evidence/packages/evidence/.validation/node-v24.12.0-linux-x64/bin:$PATH
node --version
node --import tsx --test --test-concurrency=1 packages/jobs/test/*.test.ts
node --import tsx --test --test-concurrency=1 packages/evidence/test/*.test.ts
node scripts/smoke-foundations.mjs
```

Node **v24.12.0**: **29 jobs + 197 evidence passed**, zero failures/skips, plus compiled shared-handle WAL/restart smoke. Test commands had 300-second outer bounds; the built smoke had 60 seconds. Binary SHA-256 `16143bdaa79716e871d3d9b2f50ce680bca293eba7f0c3fc1d004ed2258fc839` equals the member streamed from the existing archive. Archive SHA-256 is `bdebee276e58d0ef5448f3d5ac12c67daa963dd5e0a9bb621a53d1cefbc852fd`. No Node download or write to the author worktree occurred. The ordinary SQLite experimental notice on this minimum runtime was retained.

Additional scoped checks:

```sh
git diff --exit-code 17b064ad4a51a2e0407cbeecf67212115550f478 -- packages/jobs docs/development/DURABLE-JOBS.md
git diff --exit-code d12b6610075e2a10b91d177d315b67490c65ea9e -- packages/evidence docs/development/EVIDENCE-INGESTION.md
node --check scripts/smoke-docker.mjs
git diff --check
```

## Final builds and immutable artifact identities

The Docker socket was explicitly selected as `unix:///var/run/docker.sock`. Before builds/checks, memory, disk, running container names/status and active probe/process state were sampled. Initial continuation preflight had about **1,629 MiB available RAM**, full 4,095 MiB swap, **5.3 GiB** free on the home filesystem and **29 GiB** on the existing storage filesystem. Packaging preflight had **2,175 MiB available** and 5.3 GiB home free. No game/client probes or concurrent Docker build/test processes were present. Stages were built sequentially, with **768 MiB RAM / 1 CPU per RUN**:

```sh
docker --host unix:///var/run/docker.sock build \
  --resource memory=768m --resource cpu-quota=100000 --resource cpu-period=100000 \
  --progress plain --target build --tag vibemod-foundations:final-build-1ca5d9b \
  --iidfile artifacts/foundations-final-20261207/docker-build-stage-id.txt .
docker --host unix:///var/run/docker.sock build \
  --resource memory=768m --resource cpu-quota=100000 --resource cpu-period=100000 \
  --progress plain --target control --tag vibemod-control:foundations-final-1ca5d9b \
  --iidfile artifacts/foundations-final-20261207/docker-image-id.txt .
```

The official Node base was cached. The changed build context invalidated prior dependency layers: the build stage fetched its **102** pinned development/build packages, and production dependencies fetched **73** packages, with frozen lockfile/supply-chain validation passing. Both stages fetched the existing pinned pnpm 12.13.0 tooling. No version/lockfile update was made; no game/Steam data was downloaded. The second build reused the completed build stage.

| Artifact | Exact measured identity |
| --- | --- |
| Official base | `node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f` |
| New production image/index | `sha256:86afd860bd595fa14b03717fda4dcb6a9149bf2ff6fcd9c712536d8421360388`, **370485105 bytes** |
| Production platform manifest / config | `sha256:a1ef93efa87d538921d1ad1f626168b333f76dca617f814b397ec1043c367b9a` / `sha256:caefe086b5431d134f817fbda4448f7a99071b12cb5a678686b04ffe7606237f` |
| New build-stage image/index | `sha256:5c106379191e2de17e17eefb365d38976a3905f7d2bcdcb4dd45b047cf5439e3`, **668812423 bytes** |
| Build-stage platform manifest / config | `sha256:c923351c387030c13ca22a863f4d22b495ac2b512da5ab3a037114930c8b1656` / `sha256:2815c6ebf031eb49f43631c1776de72ced4b3e72e2c93e3634459a623b0647a7` |
| Actual Node in both new images | **v24.23.0** |
| Jobs built entry SHA-256 | `e5ae0b6c6f65ec91b50010eca5ea2706c30b6b1e687f228231b6196d2507979f` |
| Jobs built validation SHA-256 | `01429bd8ad1cf0a3afa81e6434b8f32cb6d51e92c3895100620a68d063ccec43` |
| Evidence built entry SHA-256 | `55d2bc90411bea96caaeb43709cf94ce2531b0d9fd7e72909291b1973eb94b23` |
| Evidence built spool SHA-256 | `df5c33874267be5605cd50e6195f026583ed2d207911ab71e00f6fdee3c678be` |
| Web bundle | `index-CA7ihXc0.js`, SHA-256 `d4101e866fe1378442f3ae394e12b43acd6abe602f7abd507b65312a9d4efd60` |
| Final Docker smoke harness SHA-256 | `94568a8926b54dec2b774ac8ae5af15309964dbdf702f422322beb548a0c4c56` |

Docker's inspected image ID and `--iidfile` refer to the image/index digest in this environment; platform-manifest and configuration digests are recorded separately above rather than conflated with that ID.

The [2026-12-06 report](2026-12-06-foundations.md) describes a historical **178-test** tree and production image `sha256:0cb127a0a78af3b725643d174a5ee0835fcbec4deb56e2543d9f1fb6cffac098`. Neither is current final evidence. This run built new images with the final package versions and actual root doctor script; it did not mount a corrected root manifest over an older image. The web bundle remains identical; the changed jobs validation and evidence spool artifacts are included and individually hashed.

## Packaging, CLI/API and HTTP restart results

All one-shot packaging/CLI/source-audit containers used `--rm`, private names and verification labels, read-only rootfs, dropped capabilities, no-new-privileges, **no swap**, CPU/pid limits and local logs bounded by `max-size=1m,max-file=1,compress=false`. `/tmp` was `rw,noexec,nosuid,nodev`. No Docker socket, host home, product DB, Steam, account, auth or game directory was mounted.

1. **Production packaging/WAL: PASS.** Container `vibemod-foundations-final-pkg-1ca5d9b`, label `foundations-final-packaging`, `--network none`, UID/GID `1000:1000`, 384 MiB RAM/swap ceiling, 1 CPU, 128 pids, 64 MiB tmpfs. Two read-only file mounts supplied only the local verification script and unchanged `scripts/smoke-foundations.mjs`. Self-imports of `@vibemod/jobs` and `@vibemod/evidence` from their own ESM package directories passed. No TypeScript/tsx/Node-types/Vite/esbuild/rolldown development entries were present in the production virtual store. All **50** generated distribution files across control/web/contracts/runtime/jobs/evidence match the final host build byte-for-byte; this includes all **24** jobs/evidence JavaScript, declaration and source-map files. Shared caller-owned file-backed WAL SQLite, global-schema isolation, reopen, immutable job/evidence receipts, dedupe and trusted namespace separation passed using synthetic bytes.
2. **Actual built CLI/API: PASS.** Container `vibemod-foundations-final-cli-1ca5d9b`, label `foundations-final-cli`, new build-stage image, `--network none`, UID/GID `0:0`, the same 384 MiB/1 CPU/128 pid/64 MiB limits, `VIBEMOD_EXECUTION_CONTEXT=container`, no file mounts. Command: `node --version && node scripts/smoke-control.mjs && node scripts/smoke-foundations.mjs`. It passed the real control listener, built HTML/JS and missing-asset behavior, session/project/task/message/CAS, draft/queued pause/resume, SQLite persistence across clean stop/start, expired session and fresh bootstrap, linked runtime diagnostics, **root doctor JSON and exit 2**, and clean SIGTERM. Root doctor uses `node --import tsx packages/runtime/src/doctor.ts` in the build stage; production has no tsx and does not require the development root-doctor command.
3. **Production HTTP/volume restart: PASS.** `DOCKER_HOST=unix:///var/run/docker.sock VIBEMOD_SMOKE_IMAGE=vibemod-control:foundations-final-1ca5d9b node scripts/smoke-docker.mjs`. Container `vibemod-integration-smoke-9f103397`, private volume `vibemod-integration-smoke-9f103397-data`, both labelled `vibemod.verification=control-integration`, actual origin **`http://127.0.0.1:40457`**. The same ephemeral `PORT` is used internally and in the loopback mapping, preserving Host/Origin validation. This HTTP harness uses Docker's default bridge plus the loopback-only published port, rather than `--network none`; no external service request is part of the check. Limits: 512 MiB RAM and memory-swap ceiling (no swap), 1 CPU, 128 pids, 64 MiB tmpfs, init, read-only, dropped capabilities and no-new-privileges. Passed UID 1000, web/control/linked runtime, container-only diagnostics, persistent Task/message/pause history, volume restart, invalid old session and successful new-session resume. Its guarded finally path removed its own labelled container and volume.
4. **Build-stage source parity: PASS.** A 128 MiB/no-swap/1 CPU/64 pid/16 MiB-tmpfs, network-none, read-only one-shot audit compared all 77 executable-source manifest files. The first UID 1000 audit failed with `EACCES` reading the existing root-owned build-stage `scripts/smoke-foundations.mjs`; the build stage intentionally runs as root, unlike production. The read-only audit was repeated as UID 0 and passed, with no chmod or source change. This limitation and both raw results are preserved, rather than treating the initial audit as passed.

The local logging option includes `compress=false` because Docker 29 rejects the saved partial combination of local-log `max-file=1` with default compression. That saved configuration was corrected before the HTTP test; the final explicit option was exercised by every new smoke container. No fallback logging driver or unbounded log configuration was used.

## Protected services, review boundary and gaps

Protected service identities, image IDs, start times, restart counts and ports were compared before and after verification and remain unchanged:

- `vibemod-control-1`: `9a7aced5e0b0de76d0181ff8be56f636bdd5d59f983e43afc5f4461c991b9a47`; image `sha256:b7d93c144597429bfdb75e2c8b84fc5aa0e95d2bdd9519eb81f597a7b7749428`; started `2026-12-06T22:23:26.914422165Z`, restart count 0, `127.0.0.1:4310`.
- `artex-pg`: `c80ee9ff3cc7a4cdf7fc3c74ab7700ca727e97c0d601612d6482f42a01467ec8`; image `sha256:5660c2cbfea50c7a9127d17dc4e48543eedd3d7a41a595a2dfa572471e37e64c`; started `2026-12-06T09:11:26.462927676Z`, restart count 0, `127.0.0.1:5433`.

All verification processes exited and their container/volume names were checked absent. No deploy, protected-service stop/restart, prune, storage repair, main modification, push, rebase, additional worktree or subagent was performed by this continuation.

Independent combined Standards `e059a129` and Spec `7fec794f` reviews were coordinator-owned and pinned to `1ca5d9be02d411a65f8ec1182a9547659b7f2e09`; their eventual verdict must not be inferred from these implementer checks. The subsequent root harness/report delta requires the parent's explicit followup review. Evidence module author `d12b6610075e2a10b91d177d315b67490c65ea9e` had separate final Standards/Spec READY/zero-finding reports as supplied by the coordinator; that is not a review of the final root commit or proof of Task execution.

No host doctor/Steam discovery, game launch, client/server/GLua/multiplayer test or browser visual acceptance was performed here. Other agents' cached client/EGL/GLX/SRCDS experiments are not this report's evidence. There is no worker transport, runtime manager, queue scheduler, authorized control/Task/outbox product connection or queue-to-Task lifecycle transition. T-03 still needs external generation fencing and reconciliation of actual effects. T-06 still needs control's serialized sole-writer/authorization boundary, scoped worker transport/root, exclusive claimed-file ACK/cleanup, and actual GLua/server/client ingestion. Preserved spool files, isolated queue completion and synthetic receipt acceptance do not establish readiness, successful game execution or full delivery.

## Local raw evidence

All files are ignored under [artifacts/foundations-final-20261207](../../artifacts/foundations-final-20261207/), not committed source or published artifacts:

- Preserved baseline/reused checks: `baseline.log`, `root-checks.log`, `node2412-and-author-identity.log`, `node2412-checks.log`.
- Resource/source boundaries: `preflight-and-scope.log`, `pre-production-build.log`, `pre-smoke.log`, `pre-cli-smoke.log`, `pre-http-smoke.log`, `pre-source-parity.log`, `pre-source-parity-root.log`.
- Builds/identities: `docker-build-stage.log`, `docker-build-stage-id.txt`, `docker-build.log`, `docker-image-id.txt`.
- Complete SHA manifests: `host-artifacts.json`, `production-artifacts.json`, `executable-source-manifest.json`; comparisons: `artifact-comparison.log`, `build-stage-source-parity.log` (initial permission failure), `build-stage-source-parity-root.log` (passed).
- Actual smokes: `verify-production.mjs`, `production-packaging.log`, `cli-api-smoke.log`, `docker-http-smoke.log`.
- Final protected-service/teardown/source checks and scoped local commit identity: `final-verification.log`, `final-status.log`.
