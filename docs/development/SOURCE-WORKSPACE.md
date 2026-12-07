# T-09 source workspace module

Implemented in `packages/workspace`, independently of the Tasks/control/UI slice. Starting revision: `2490c16f33ebbfb2261197bcee5b14d2e4ef444b`, branch `feat/source-workspace`. Production code uses Node builtins and fixed-argument local Git processes; no package runtime dependencies, hosted service, shell evaluation, Git commit, push, or acceptance receipt. Node engine: `>=24.12.0`; supported filesystem assumptions below are Linux/POSIX.

## Interface and ownership

`openWorkspace(config)` is a trusted host factory. Its configuration supplies existing, absolute, canonical, pairwise disjoint **repository**, **owned worktree parent**, and **artifact** directories, optional additional literal exclusions, and limits. This configuration is infrastructure, never model request text. The repository must be a Git top level with an existing HEAD commit. The host verifies root device/inode identities and rejects symlinked roots.

The returned host issues capabilities:

- `reader({ scope, worktree? })` exposes exactly `read`, `list`, `search`, and `diff`. Omitting `worktree` selects the configured repository. These operations never change source or write artifacts. Scope entries are exact file paths or recursive directory prefixes; `.` explicitly grants all permitted source. Grants are copied and frozen.
- `createWorktree({ baseSha })` chooses its own UUID directory beneath the configured owned parent and returns an opaque, process-local `OwnedWorktree`. Only exact lowercase 40/64-character commit SHAs are accepted. Branches, revision expressions, destination paths, and command text are not request parameters.
- `writer(ownedWorktree, { scope })` issues a separate handle exposing `edit({ path, expectedVersion, content })`. A read handle, a repository reader, or a cloned/forged worktree object cannot obtain owned-worktree authority. Each execution rechecks scope, exclusions, root identity, worktree metadata, and file version inside the serialized write operation.
- `snapshot(reader)` is a **trusted host artifact operation**, deliberately absent from the reader interface. `readSnapshot(id)` and `readSnapshotFile(id, path)` open verified immutable artifacts; file reads return copies of captured bytes.
- `removeWorktree(ownedWorktree)` only removes a tree created by this host, still matching its complete initial source content, with no unexpected files or directories, and with unchanged ownership metadata, detached HEAD and base SHA. Dirty trees remain available for integration. There is no reset, clean, force removal, adoption of arbitrary directories, or source write on the configured repository.

```ts
import { openWorkspace } from '@vibemod/workspace';

// Trusted application startup; all directories already exist.
const host = await openWorkspace({
  repositoryRoot: '/source/project',
  worktreeRoot: '/source/owned-worktrees',
  artifactRoot: '/artifacts/source-workspace',
  excludedPaths: ['private-build-inputs'],
});
const worktree = await host.createWorktree({ baseSha: trustedBaseCommitSha });
const read = host.reader({ worktree, scope: ['lua'] });
const write = host.writer(worktree, { scope: ['lua/stamina.lua'] });
const file = await read.read({ path: 'lua/stamina.lua' });
await write.edit({ path: file.path, expectedVersion: file.version, content: nextContent });
const snapshot = await host.snapshot(read);
```

This module is not the coordinator's complete tool registry. Integration must keep the host factory/host and writer capabilities out of coordinator reach, derive grants from authenticated executor roles, route current Task permissions on every tool execution, serialize/fence access across processes, and prevent arbitrary source scripts or shell from bypassing these capabilities. The tests establish that the **exported read handle itself** has no mutation method, rejects forged operation fields, and cannot be used as an owned-worktree grant. They do not establish end-to-end coordinator permission enforcement in the currently shipped application.

Ownership receipts are intentionally process-local. A fresh host can read snapshots after restart, but cannot adopt or remove an earlier host's worktrees by presenting their IDs. Failed/cancelled creation returns a `WorkspaceError.recoveryWorktreeId` when a directory may already exist; the incomplete tree and Git registration are preserved for trusted reconciliation. There is no automatic partial-tree deletion.

## Source paths and bounded operations

Every source path is a literal relative POSIX path, never a host path, glob, command, or Git revision. Absolute paths, backslashes, drive prefixes, NUL/control characters, empty/`.`/`..` components, excessive depth/length, symbolic links, non-regular files, and selected Git symlinks/submodules are rejected. Ancestor directories and device/inode identities are checked; file reads use `O_NOFOLLOW`, bounded reads, and before/after descriptor/pathname stats. Excluded paths are pruned before opening their bytes.

Directory enumeration preserves raw entry bytes until strict UTF-8 decoding. A malformed name in a visited directory rejects `list`, `search`, `diff`, and `snapshot` with `UNSUPPORTED`, including empty directories and names outside a narrower file grant in that visited directory. It cannot alias a valid U+FFFD filename or silently disappear. Excluded and unrelated directories are still pruned before enumerating their children. Git base-tree names are strictly decoded before scope filtering; unsupported tracked names reject diff/snapshot and worktree creation before source materialization or snapshot publication. Valid UTF-8 names, including literal U+FFFD and leading U+FEFF (BOM) characters in file/directory components, retain their identity. An exact `read` of a valid path does not enumerate sibling names.

Mandatory exclusions are case-insensitive path components: `.git`, `node_modules`, `.vibemod`, `.ssh`, `.aws`, `.azure`, `.gnupg`, `.config`, credential files/directories, private key/certificate extensions, `.env*` (including examples), internal `.vibemod-*` temporaries, Steam/session data and known runtime/data/install/storage/artifact roots. The complete stable rule list is recorded in every snapshot. Trusted additional exclusions only narrow access. Custom secrets and installations with other names must be configured by the caller; this package does not identify secrets from their contents and never scans outside the configured source roots.

Default values are also hard ceilings; trusted configuration can only lower them:

| Limit | Ceiling |
| --- | --- |
| One source file / edit | 1 MiB |
| Selected source files | 2,000 |
| Visited source/tree entries | 10,000 |
| Aggregate selected snapshot bytes | 16 MiB per side |
| Aggregate search bytes | 8 MiB |
| List entries / search matches | 100 |
| Literal search query | 256 UTF-8 bytes, single line |
| Search preview | At most 320 UTF-16 code units per match |
| Generated text patch | 2 MiB |
| Git stdout plus stderr / manifest bytes | 4 MiB |
| One Git subprocess deadline | 5 seconds |
| Path | 4,096 UTF-8 bytes and 64 components |
| Scope / extra exclusion entries | 100 |

`list` returns source files with size and Git executable mode, plus `truncated`. `search` performs literal text matching, skips large/binary/invalid-UTF-8 files, and reports match truncation, scanned bytes, and large-file skips. Search line/column values start at 1. `read` returns bytes, digest, mode, and an actual content/stat version. No operation can raise limits through request text.

`diff` compares the selected current files with raw blobs at its exact base SHA. It returns structured additions/modifications/deletions, source/change digests, and a valid whole-file replacement unified text patch, including executable modes and missing final newlines. UTF-8 BOM bytes are preserved as content, including BOM-only files and BOM insertion/removal. Empty regular/executable file additions, deletions, and mode-only transitions use Git metadata without an invalid zero-line hunk; text patches pass `git apply --check` and apply to reproduce exact bytes and modes. Binary or invalid-UTF-8 content changes have digest descriptors and a `Binary files differ` marker; the text patch is not a binary application format. Unchanged bytes with a changed executable mode need only mode metadata, including binary files. A rename is losslessly represented as deletion plus addition rather than inferred similarity. Excluded files never enter the diff.

## Version guards and atomic edits

`expectedVersion` is the digest of the actual file content plus device, inode, size, mode, nanosecond mtime, and ctime. It is not a process counter. `null` means the file must be absent. Text or byte content replaces/creates one regular file; `null` content deletes an existing file. New files need an existing parent directory; this interface does not expose arbitrary directory creation. Git executable permission is retained; source files are materialized/edited with mode 0644 or 0755.

Writes on an owned root are serialized inside this module instance (including handles from the same loaded module). Snapshot/diff capture shares this queue. An edit writes an exclusive temporary in the same directory, syncs bytes, rechecks current version/parents/ownership, then atomically renames. Failures/cancellation before publication remove only the proven owned temporary and preserve the previous source file. Deletes recheck the version and use atomic unlink. Two edits from one version cannot both succeed. Abort after successful publication is treated as an applied edit, not rolled back.

**External concurrency limitation:** POSIX path-based rename/unlink provides no compare-and-swap against an arbitrary uncooperative process. There is a gap between the final version/path check and publication; directory/symlink swaps have the same general filesystem limitation without an OS sandbox/dirfd operations. The guards detect stale versions and observable concurrent changes, but do not promise an impossible conditional rename. Roots, repository metadata/configuration, artifact directories, and parent namespaces must remain under trusted control; other writers must use the same executor serialization/lease or stop during edit, capture, and cleanup. Multi-process fencing, crash recovery, hostile namespace isolation, and durability of parent directory entries after power loss belong to integration. The implementation syncs file bytes, not a full transactional filesystem journal.

## Worktree Git execution

Git is resolved from the **trusted host PATH**. Integration must provide a trusted Git executable/PATH and stable local Git configuration. Every production subprocess uses `shell: false`, fixed subcommands, separated arguments, strict SHA validation, literal path arguments after `--` where relevant, closed stdin, bounded stdout/stderr, and an individual deadline. Cancellation/deadline/output overflow kill and await the direct subprocess. The package never exposes arbitrary Git arguments or shell commands.

The environment discards inherited Git overrides, user/system Git configuration, pager/trace settings and credentials. It disables replacement objects, lazy fetch, prompts, optional locks, protocols/network transport, system attributes, hooks, fsmonitor, automatic maintenance, external diff, and recursive submodules as applicable. There is no fetch/push/shell route.

Creation uses `git worktree add --no-checkout --detach`, `read-tree` **without** `-u`, and writes the selected permitted raw blobs itself. It does not ask Git to check out or filter project files. Excluded tracked paths remain absent and are marked `skip-worktree` in the owned index. `.gitattributes` is ordinary captured source: its filters/textconv are not executed for read/diff/snapshot/materialization. This raw materialization deliberately bypasses EOL conversions, LFS smudge, encoding transforms, and other checkout transformations. Projects that require such transformations need a separate explicitly authorized adapter; this package does not download LFS objects or initialize submodules.

Normal `git worktree remove` can run clean filters while checking status. Therefore cleanup **refuses** any configured `filter.*.(clean|smudge|process|required)` in either repository or owned-worktree configuration, even if the source is clean. It preserves the tree and returns `UNSUPPORTED`. Other Git cleanliness failures also preserve it; no force fallback exists. Configuration must not change between this check and removal. Hostile hooks and filters are exercised in the fixture suite: none executes during supported operations, and filter cleanup is refused. Module removal also rejects unexpected empty directories and excluded untracked files from metadata alone, without opening excluded bytes.

## Immutable SourceSnapshot

The canonical JSON manifest identifies:

- schema version, exact base commit SHA, and selected source scope;
- `treeDigest`: SHA-256 of sorted `{ path, mode, size, digest }` records for selected current source;
- `changeDigest`: SHA-256 of sorted change records, each with kind and before/after file descriptors, including untracked additions, deletions, executable-mode changes, and rename-as-delete/add;
- mandatory/custom exclusion rules and observed excluded paths; source bytes from those paths are never captured;
- current source file descriptors and change records.

`id` is `sha256:<SHA-256 of canonical manifest bytes>`. It is deterministic for the same base, selected source, changes, and exclusion metadata and contains no creation timestamp or restart identity. Source capture performs two bounded inventories with content/stat version comparison, under the owned write queue. This detects observable concurrent edits; it is not a kernel point-in-time filesystem snapshot against arbitrary external writers.

Raw before/current source bytes are retained in `artifactRoot/blobs/<sha256>`, and manifests in `artifactRoot/snapshots/<sha256>`. A complete synced temporary is published using a no-overwrite hard link, then its proven owned temporary is removed. Existing identities are verified, never overwritten; published files have mode 0444. Artifact reads verify the manifest identity and file digest/size. Modifying live source later cannot modify earlier artifacts; modifying a returned byte array also cannot change stored source. Trusted filesystem administrators can still alter storage; hash checks detect corruption. The store requires same-filesystem hard-link support and has no garbage collection or retention policy yet.

A **SourceSnapshot** identifies own source bytes. It does not contain a **RuntimeFingerprint** (image/game/map/profile/content/bridge/test-data identity) or a **DeploymentReceipt** (target generation, source/runtime IDs, apply mode/readiness). No snapshot or successful file edit proves deployment, realm readiness, gameplay correctness, independent review, human acceptance, commit, or push.

## Verification and integration

Standalone validation keeps all dependencies and temporary repositories beneath ignored `packages/workspace/.validation`; no root manifest/lock installation is needed:

```sh
npm install --prefix packages/workspace/.validation/tooldeps --ignore-scripts --no-audit --no-fund --save-exact typescript@5.9.3 tsx@4.23.15 @types/node@26.6.11
# In a fresh worktree only, when packages/workspace/node_modules does not exist:
ln -s .validation/tooldeps/node_modules packages/workspace/node_modules
packages/workspace/node_modules/.bin/tsc -p packages/workspace/tsconfig.json
packages/workspace/node_modules/.bin/tsc -p packages/workspace/tsconfig.test.json
node --import ./packages/workspace/node_modules/tsx/dist/loader.mjs --test packages/workspace/test/*.test.ts
```

Original branch evidence (2026-12-06 UTC) recorded 14/14 tests on Node 26.11.1. Recovery verification (2026-12-07 UTC) starts at `1143be97885168ea5eaaf84b03723940f7482f6b`, preserving all interrupted source/test/docs changes. Both **Node 26.11.1 and minimum Node 24.12.0 pass build, test typecheck, and the complete 63/63 tests** through the built public export (including nested tests; zero failed/skipped/cancelled), with TypeScript 5.9.3 / @types/node 26.6.11 / Git 2.56.0. An isolated direct-source public export also passes 63/63 on both runtimes. Every final validation held the shared manual-control lock, waited at most 30 seconds, used test concurrency 1, and had a 55-second execution timeout; no installation or root dependency changes were made.

Fresh recovery evidence is retained locally under ignored `packages/workspace/.validation/recovery-20261207-1754/`: exact inherited source/test/docs copies, hashes/status/diff, and `final/README.md`, frozen final source/test inputs, command/exit JSON, logs and TAP. Earlier `recovery-20261207/` evidence remains unchanged. RED uses an isolated package copy with the exact baseline version of `source.ts` and the final public tests, without reverting inherited source: **23 failed / 26 passed among 49 selected tests on each runtime**, with build and test typecheck passing first. The same selection passes **49/49** with the repaired implementation on each runtime. Original-source failures cover BOM byte loss, corrupt empty-file add/delete patches, malformed-name aliasing, and malformed names without aliases. Tracked-base rejection, valid UTF-8 path identity, raw reads, binary descriptors and exclusion guards already passed before repair; they are regression guards, not newly demonstrated RED.

The first copied-config attempt stopped before tests (`TS5083`) and is not counted as RED. An initial optional direct-source run passed 62 tests but failed its inherited internal Git test because compiled/source `WorkspaceError` constructors differed. The corrected isolated source harness aligns only the two internal Git/safety import paths with source; `final/source-test-adaptation.diff` records the exact adjustment. Production manifests and tracked tests are unchanged by this harness adaptation. Both failed harness attempts remain evidence, and neither is treated as a product regression or a GREEN result. Logs and copied fixtures are local evidence, not published build artifacts or an independent review verdict.

Fixtures use real temporary Git repositories and owned verification directories; all repository/source writes in tests are isolated from VibeMod main and feature worktrees. Whole disposable fixture roots are removed only after exact resolved-path/device/inode verification. Deterministic Git-runner fixtures separately test output caps, deadline, cancellation and direct-child reaping.

The regression suite exercises the built package through its `@vibemod/workspace` ESM export and covers two scopes, immutable grant copies, read handle forgery, TypeScript read-interface denial, traversal/symlinks, stale and serialized edits, cancellation after temporary creation, additions/deletions/rename identity, stable/reopened snapshots and retained bytes, default/custom exclusions, CAS corruption, detached-worktree isolation, hooks/filter suppression and refused filter cleanup, refused dirty/unknown cleanup, text patches applied in another isolated tree, root overlap, and artifact symlink rejection. The public reader/writer patch helper applies `diff().patch` using `git apply --check` then `git apply`, compares complete target and edited trees to expected bytes/modes, and verifies list/snapshot results. Cases include BOM addition/removal/deletion, BOM-only and unterminated content, public base reads/materialization and retained BOM snapshots, all 22 directed transitions involving empty regular/executable files among absent/empty/terminated/unterminated states, BOM-prefixed UTF-8 paths, raw malformed file/directory names with and without U+FFFD aliases, narrow scopes, mandatory/custom exclusion pruning under an all-source grant, unrelated directories, binary descriptors, and independently applicable binary mode-only patches in both directions. Independent Standards/Spec review and combined-tree integration review remain required.

Integration still needs root lockfile importer/installation integration (the existing workspace glob already discovers this package), shared contract mapping/versioning, coordinator/executor tool dispatch and grant lifecycle, durable owned-worktree recovery/fencing, artifact authorization/retention, Task source identity links, independent combined-tree review, and separate runtime delivery verification. None of those is claimed by this package. Docker, Steam, game sessions, `vibemod-control-1`, and `artex-pg` were not used or modified.
