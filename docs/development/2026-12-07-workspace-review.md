# Workspace: final independent source review — 2026-12-07

Status: **combined-source Standards READY; Spec READY**. This records independent reviews of the exact implementation snapshot below. Publication, actual production installation/image, runtime delivery and product human acceptance are separate outcomes. The earlier [integration report](2026-12-07-workspace-integration.md) is preserved as implementer evidence; its pending-review status describes the candidate before these reviews.

## Reviewed source identity

- Base / merge-base: `44b4b7acc41f0347e4f10f30f4f9cf64a9d664f9`.
- Reviewed HEAD: `0b1dfcca5e4999ae7ff0ba0a5cb653592937b37e`.
- Reviewed tree: `0b871b0b16e899a932ce0e0b936ea15211121b45`.
- Commits: `927052c` (original package), `a700961` (root preparation), `0126af3` (source-byte/path repair), `0b1dfcc` (final integration evidence).
- Full comparison: `git diff 44b4b7acc41f0347e4f10f30f4f9cf64a9d664f9...0b1dfcca5e4999ae7ff0ba0a5cb653592937b37e` — 18 paths, +1962/-8.
- Captured binary diff: 161,370 bytes / 2,141 lines; SHA-256 `70239cae7db72f615eb9e381934b633a844885b1f5cd9b4d95723cdf14022e5e`.

Coordinator verified the clean candidate, refs, diff/check and exact byte/mode/blob parity of all tracked workspace package files plus [SOURCE-WORKSPACE.md](SOURCE-WORKSPACE.md) with separately reviewed repair `7b48d0d9cd9450d522d351f6ed97f9b99e2e150e`. Package subtree: `f9a11c06c77dee8db0c140ce630c3aede3e8a3cb`. Existing application/contracts/runtime/jobs/evidence/infrastructure source remained identical to base. These Git/hash/parity checks are coordinator evidence, not reviewer command executions.

## Standards

Independent reviewer `88f31d22-f562-49fe-816e-65817fab9710`: **READY**. P0=0, P1=0, P2=0; one optional nonblocking P3, no documented-standard breach.

The retained observation is possible Duplicated Code: strict BOM-preserving `TextDecoder` options repeat at `packages/workspace/src/source.ts:30,70,114`. A shared helper is optional; the reviewer explicitly requires no change. All twelve requested smell heuristics were assessed with repository overrides and tooling-enforced trivia excluded.

The reviewer read every diff line, all six complete implementation files, the full 674-line tests and 123-line smoke, manifests/configuration/lock importers, Dockerfile/.dockerignore and documentation. Applicable repository instructions, architecture, ADR-0003, orchestration, evaluation, glossary and implementation contract were read. No repository-owned CODING_STANDARDS/CONTRIBUTING was found outside dependencies. Source inspection supports capability separation, version guards, immutable identity and bounded Git execution; existing helpers and production outputs are retained.

## Spec

Independent reviewer `8e28be96-e1c0-48cf-bdec-fd6b6338ec83`: **READY**. P0=0, P1=0, P2=0, P3=0. No missing/partial scoped requirement, incorrect implementation or scope creep found. Prior package verdicts were read as context, not inherited.

The reviewer independently read the full diff, current implementations/tests/smoke and originating specifications. Scoped reader/owned writer authority, actual-version edits, path/symlink/exclusion bounds and immutable/reopened CAS agree with the workspace contract. All three repaired defects remain covered: malformed raw UTF-8 names cannot alias valid names; BOM content is preserved; empty-file/add/delete/mode patches are valid. The public test helper checks `git apply --check`, actual application and complete expected file bytes/modes, including 22 empty-state transitions. Root scripts, lock importers, preserved runtime helper command and jobs/evidence Docker outputs are coherent.

## Execution and evidence limits

Both reviewers performed **read/glob/grep source and evidence audits only**. Neither ran commands/tests/builds, recomputed hashes, changed source/dependencies or accessed Docker/game/network/runtime. Child command/write schemas required permission metadata forbidden by this session, so the reviewers did not invoke those tools or request escalation. Complete returned reports were persisted by the coordinator in ignored local verification records; the summaries here preserve reviewer attribution and limits.

Both independently audited the implementer's 54 exit-zero command records and supporting logs: **327/327 tests on each of Node 26.11.1 and 24.12.0**, including 63 workspace tests; all seven fresh builds and strict typechecks passed per runtime. The suite totals are `1 contracts + 197 evidence + 29 jobs + 63 workspace + 13 runtime + 11 control + 13 web`. Python fixtures passed **108/108** (`31 client + 22 SRCDS + 55 driver`). Historical 278 tests and 14 extra driver probes were not relabeled as fresh checks.

The implementer also ran compiled public workspace and source-free production-copy export/smoke checks on both Nodes. After freeze, the coordinator separately executed the unchanged compiled public workspace smoke on both Nodes; both passed. Those are coordinator executions, not independent reviewer reruns. Local copy/import closure does not prove an actual image or frozen production installation. Full command and resource details remain in the [integration report](2026-12-07-workspace-integration.md).

Only this review record and its README link are subsequent documentation changes; implementation/package bytes remain the reviewed snapshot. Final documentation review and Git publication receipts are recorded separately and do not turn this source verdict into deployment or product acceptance.

## Remaining product work

Workspace is a trusted infrastructure package; it is not connected to Tasks, coordinator grants or runtime delivery. Process-local ownership does not provide durable worktree adoption/fencing. Cooperative serialization for external writers, role-derived permissions, artifact authorization/retention, Task mapping and actual delivery remain unfinished. No source write route for the coordinator was added.

Manual-session control/clock/evidence-contract/native-context branches are separate candidates and were not imported here. Runner, session UI and new native image/map/heartbeat/real Lua-error/cleanup acceptance remain later work. Existing control listener and other protected services were not redeployed by these checks.
