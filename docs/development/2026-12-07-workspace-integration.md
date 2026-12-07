# Workspace root integration preparation — 2026-12-07

Status: **provisional integration preparation; publication blocked**. The imported workspace source has three open P2 findings. Passing normal-path checks in this report do not approve that source, close those findings, or replace independent review of the eventual combined tree.

## Source identity and ownership

The integration worktree is `.worktrees/workspace-integration`, branch `feat/workspace-integration`, created from clean published main **`6c499e34b5d4fd581b1120f7b55b049428f2a84c`** after checking that both branch and path were unused. Author commit **`1143be97885168ea5eaaf84b03723940f7482f6b`** was mechanically cherry-picked as **`9a2c5eda259ea550fed50998bf952a8420c87c31`**. The unchanged package tree is **`9e3c112f1030235d2f544c25fe12a9304ba90895`**. The root-only commit identity is recorded in the local handoff after commit, avoiding a self-referential commit claim. These identities are distinct from package approval.

The imported [workspace package](../../packages/workspace/package.json) and [author report](SOURCE-WORKSPACE.md) are unchanged. No authored edits were made under `packages/workspace/**` or to the author report, and the current fixer's `.worktrees/workspace` was not modified. The implementer loaded `codebase-design` and read the applicable AGENTS, [architecture](../ARCHITECTURE.md), [orchestration](../AGENT-ORCHESTRATION.md), [evaluation](../EVALUATION.md), and author workspace contracts before integration.

Authored scope: root [package.json](../../package.json), [pnpm-lock.yaml](../../pnpm-lock.yaml), [Dockerfile](../../Dockerfile), new [smoke-workspace.mjs](../../scripts/smoke-workspace.mjs), and this report. The existing [.dockerignore](../../.dockerignore) needs no change: it already excludes worktrees, dependencies, distributions, validation directories, runtime data and local verification artifacts from the build context.

## Root package and production policy

The existing `packages/*` workspace glob already discovers `@vibemod/workspace`. The lockfile now contains its importer using the same pinned TypeScript 5.9.3, tsx 4.23.15 and Node types 26.6.11 already present in the lock. The root has a **development-only** workspace dependency so the standalone smoke resolves the actual public `@vibemod/workspace` export. It is not a dependency of control or another production caller. No external dependency version or package implementation changed.

Root recursive `build`, `test` and `typecheck` include the discovered package and now specify `--workspace-concurrency=1` for the recursive phase. Existing runtime prebuild ordering remains intact. `test:smoke` appends the workspace smoke after the existing checks. `test:smoke:workspace` builds only the workspace module and runs its standalone compiled-ESM smoke; after a root build it can also be invoked directly with `node scripts/smoke-workspace.mjs`.

Production policy: **deliberately include the unused module**. The production-dependencies stage already copies the workspace package metadata/source with the other packages. The Dockerfile now also copies its compiled `dist` from the build stage, avoiding an intentionally incomplete package whose export points at absent JavaScript. This preserves consistent packaging for future authorized integration; inclusion does not register a role, grant capabilities, create a workspace host, or activate a production caller. There is no fake control/runtime usage. The root development link is omitted by the production-only install. Activating the module later still needs an explicitly supplied trusted Git executable/PATH and the caller constraints below; this change does not add Git to the control image.

**No Docker image build or container run was performed.** The copy policy and source/build outputs are checked statically; actual final-image content, production import behavior and execution are unverified in this preparation.

## Standalone normal-path smoke

The smoke imports only `openWorkspace` through the public package export, resolving compiled ESM without a TypeScript loader. It creates a real disposable Git repository with a commit and three pre-existing, canonical, pairwise disjoint source/worktree/artifact roots. The trusted fixture uses synthetic plain-text files under `src`; it contains no game source or delivered addon.

Through the public interface it checks detached owned worktree materialization at the exact base SHA; scoped source read/list/search; a successful edit carrying the version returned by `read`; nonempty addition and deletion; deterministic immutable snapshots and retained earlier bytes; diff/snapshot digest agreement; reopening stored snapshot bytes with a new host; and unchanged baseline source/HEAD. It applies the generated patch with Git in a second isolated owned worktree and compares the resulting snapshot identity. A separate clean owned worktree exercises ordinary removal. Snapshot reopen demonstrates artifact readability only: no worktree ownership is adopted by the new host.

Each fixture Git subprocess uses fixed argument arrays, no shell, isolated Git configuration, a 5-second kill deadline and a 256 KiB output cap. Workspace operations share a 30-second abort signal; a 45-second watchdog bounds the process. Root command wrappers add outer deadlines. On success, the smoke removes only the entire disposable fixture after checking its exact realpath, direct temporary parent, prefix and device/inode identity. On failure it preserves the fixture and prints its path. Local logs under `.vibemod/verification/workspace-integration` are retained; no historical evidence was removed.

The smoke intentionally covers normal paths. It has no BOM, empty-file patch or invalid-UTF-8 filename fixture and must not be cited as coverage of those known failures. It does not fabricate role-registry or durable-adoption tests.

## Caller contract retained

`openWorkspace(config)` and its host are trusted infrastructure. All three roots must already exist, be canonical and disjoint; the repository must have a real HEAD. Scoped readers expose only read/list/search/diff; only a writer issued from the original host's owned-worktree capability may edit, using actual `expectedVersion` tokens (`null` for an absent file). Snapshot creation remains a trusted host operation. No source write is added to the configured repository, coordinator, control routes, or model-visible registry.

Owned-worktree authority is process-local. Reopening the CAS does not adopt earlier trees. Trusted roots/Git configuration and cooperative serialization are required; POSIX path operations do not promise conditional rename against arbitrary external writers. Multi-process leases/fencing, durable recovery/adoption, authenticated role-derived grants, per-execution Task permissions, artifact authorization/retention, source contract mapping, and Task linkage remain future work. A SourceSnapshot identifies captured source; it is not a RuntimeFingerprint, DeploymentReceipt, delivered game source, acceptance receipt, or readiness proof.

## Validation evidence

Initial tools: host Node **v26.11.1**, pnpm **12.13.0**, Git **2.56.0**. The exact minimum executable is read-only at `/home/king/.dsh-workspaces/gmod-agent-platform/.worktrees/evidence/packages/evidence/.validation/node-v24.12.0-linux-x64/bin/node`; no download or tooling write to that worktree is needed. Before heavier commands, memory/disk were rechecked: about **2.7–3.0 GiB available RAM**, full **4 GiB swap**, **5.3 GiB home free**, **28 GiB storage free** during initial preparation. Dependencies are installed locally in this integration worktree; root `node_modules` is a real directory, never a symlink to another worktree.

Both `pnpm install --lockfile-only --offline --ignore-scripts` and `pnpm install --frozen-lockfile --offline` passed. The frozen install reused **102/102** cached packages, downloaded **0**, and created this worktree's own virtual store. **No offline metadata failure occurred in this run**; the historical failure mentioned in older foundations evidence is not a result of this run. No online fallback was attempted.

All root checks ran sequentially, each with `NODE_OPTIONS=--max-old-space-size=768` and an outer `timeout --signal=TERM --kill-after=10s 240s`. No heavy command overlapped another. The direct host smoke had a 60-second outer limit; the minimum-Node standalone script, including its workspace-only build, had a 90-second outer limit. The smoke itself retains its 45-second watchdog and per-operation limits.

| Check | Host Node v26.11.1 | Exact minimum Node v24.12.0 |
| --- | --- | --- |
| `pnpm build` | PASS | PASS |
| `pnpm typecheck` | PASS | PASS |
| `pnpm test` | PASS: 278/278, zero failures/skips | PASS: 278/278, zero failures/skips |
| Public compiled workspace smoke | PASS: direct `node scripts/smoke-workspace.mjs` | PASS: `pnpm run test:smoke:workspace` |

Each root test run includes contracts **1**, evidence **197**, jobs **29**, workspace **14**, web **13**, runtime **13**, and control **11** tests: **278 total**. These existing package suites do not cover or close the three supplied findings. SQLite's ordinary experimental notices on minimum Node were retained in the raw log.

For minimum-Node checks, the exact executable's directory was first in PATH; `pnpm exec node --version` also reported **v24.12.0**, and the smoke printed that version. pnpm 12.13.0 itself remains the same installed self-contained package-manager executable; child `node` commands and compiler shebangs use the selected PATH. The minimum Node binary's SHA-256 was **`16143bdaa79716e871d3d9b2f50ce680bca293eba7f0c3fc1d004ed2258fc839`**.

```sh
# Run from this integration worktree, one command at a time.
NODE_OPTIONS=--max-old-space-size=768 pnpm build
NODE_OPTIONS=--max-old-space-size=768 pnpm typecheck
NODE_OPTIONS=--max-old-space-size=768 pnpm test
NODE_OPTIONS=--max-old-space-size=768 node scripts/smoke-workspace.mjs

# Repeat the root commands with this PATH; exercise the standalone entry too.
export PATH="/home/king/.dsh-workspaces/gmod-agent-platform/.worktrees/evidence/packages/evidence/.validation/node-v24.12.0-linux-x64/bin:$PATH"
NODE_OPTIONS=--max-old-space-size=768 pnpm run test:smoke:workspace
```

The actual execution wrappers applied the outer deadlines described above. The aggregate `test:smoke`, its existing control/foundations smoke commands, browser checks and Docker checks were not executed; only the new workspace smoke and required root suites were run.

Retained ignored logs in `.vibemod/verification/workspace-integration`: `lockfile-offline.log`, `install-offline.log`, `host-build.log`, `host-typecheck.log`, `host-test.log`, `host-workspace-smoke.log`, `min-build.log`, `min-typecheck.log`, `min-test.log`, and `min-workspace-smoke.log`. The final local handoff additionally records source/tooling identities and clean Git status. The package/author-report comparison with the original author commit and `git diff --check` passed. All validation remains **provisional**, before package fixes and independent combined-tree reviews.

## Open blockers and next handoff

All three known package findings remain **open** on the mechanically imported source:

1. **P2 — UTF-8 BOM stripped in generated diff:** patch text loses source bytes, breaking lossless patch/materialization for BOM-bearing files.
2. **P2 — empty-file add/delete produces an invalid hunk:** Git cannot apply the generated unified patch for those cases.
3. **P2 — invalid-UTF-8 disk filename aliases valid U+FFFD:** lossy filename decoding can conflate distinct on-disk source identities.

The author/fixer owns these changes and their regression coverage. This report neither fixes nor reclassifies them. Their fixes must be mechanically brought into the integration tree by its owner, followed by root validation, the smoke, affected regression suites and **independent Standards/Spec review on the exact final combined tree**. Publication and merge remain blocked until those gates are satisfied.

Not performed: Docker image build/run, game/client/server/Steam/login/model calls, network runtime activity, live service changes, push or merge to main. Product role dispatch, durable owned-worktree recovery/adoption, external fencing, runtime delivery and game acceptance are not implemented or tested by this root preparation.

## Recovery handoff

The preceding workspace integration implementer (`f7daafe8-70de-4b95-8e95-991da935c76f`) explicitly failed at final evidence/commit handoff after completing the preserved validation run. That handoff failure is recorded separately from the checks: this recovery pass independently reran the workspace-only compiled public smoke and narrow packaging, script-bound, parity, local-link, and whitespace checks; those checks passed. The three package P2 findings above remain open, and publication remains blocked.

This recovery pass is limited to the five authored paths listed in this report. It does not modify `packages/workspace/**`, `docs/development/SOURCE-WORKSPACE.md`, the unresolved `.worktrees/workspace` fixer, other branches/worktrees, or protected runtime services. The final local commit identity and clean status are supplied in the parent handoff after commit so the commit claim is not self-referential.
