# Runtime manager driver: source contract

Status: isolated phase B source implementation, 2026-12-07 UTC. Baseline `f72f5a9c19a54e00531a365c1e892b4a11afb16b`; no private control transport, deployment, or native runtime acceptance. This document describes the deep module in [manager](../../infra/runtime/manager/), following [NEXT-RUNTIME-SLICE](NEXT-RUNTIME-SLICE.md), [runtime readiness](../RUNTIME-AND-DEBUGGING.md), and the reviewed [SRCDS recipe](SRCDS-BOOTSTRAP.md). Python stdlib matches the reviewed helpers and needs no package installation or root dependency changes.

## Interface

Callers and tests use `RuntimeDriver` with either `DockerAdapter` or `DeterministicAdapter`. Construction takes 1–8 trusted profiles, one adapter, a protected persistent lock directory, a synchronous control authorization callback, and `Limits`. Importing the package performs no external operation. Construction creates only the configured private lock directory; lifecycle calls may create its target lock file.

The driver methods are:

```python
inspect(profile_id, claim, identity=None) -> Observation
reconcile(profile_id, claim, identity=None) -> Observation
start(profile_id, claim, identity=None) -> Observation
stop(profile_id, claim, identity=None, *, retire=False) -> Observation
```

`inspect` and `reconcile` observe the same external state and may close a proven interlock. Neither changes Docker objects. `start` admits one concrete generation, creates at most once while its outcome is known, then starts the exact returned ID. A running generation is idempotent; an exited generation is not restarted. A fresh session/instance claim is required after exit. If a supplied or recovered known exact identity is observed absent, `start` returns that absence with the old identity and does not create or start a replacement. `stop` stops only the verified exact ID and retains its stopped container by default. `retire=True` separately requests necessary owned retirement, described below. No method accepts paths, images, mount arguments, console text, RCON, arbitrary Docker flags, or browser metadata.

Input types and invariants:

| Type | Meaning |
| --- | --- |
| `TrustedProfile` | Configured profile/target IDs, `dev` or `staging`, exact `sha256:` image ID, one shared install volume, distinct profile DATA volume, preexisting internal network, read-only bridge path, observed Git revision, reviewed map and fixed `sandbox`, CPU/RAM/pids caps, stop and session deadlines. |
| `OwnershipClaim` | Canonical nonzero UUID `job_id`, positive integer `attempt`, opaque bounded label-safe `fencing_token`, UUID `session_id`, and UUID `instance_id`. `instance_id` is this driver's concrete process generation, mapped explicitly by the future transport adapter. |
| `ContainerIdentity` | Profile/target, complete claim, full 64-hex container ID, and digest of the entire trusted launch configuration. Control persists it; a caller must resupply every known identity after restart. |
| `AuthorizationRequest` | Action, phase, profile/target, complete claim, and known exact identity. Phases are `admission`, `create`, `start`, `stop`, `retire`. |
| `Observation` | Structured `state`, stable reason, verified owned identity when available, bounded observed collision ID, `resource_clear`, optional uncertainty, and explicit coverage/attribution fields. |

Malformed direct inputs raise `ValueError` before Docker effects. External failure, malformed Docker state, permission/daemon failure, deadline/output exhaustion, or invalid lock state returns `unknown` with `resource_clear=False`. Admission or fresh-grant refusal returns `denied`; an occupied target lock returns `busy`; identity/name/generation conflicts return `conflict`. No untrusted stderr or game payload becomes a trusted identity or reason string.

`absent` means exact target absence was observed without an unresolved mutation; `created`, `running`, and `stopped` are process lifecycle observations. Paused, restarting, removing, and dead Docker states stay `unknown`. `ready` is always `None`: process state cannot prove a loaded map, bridge heartbeat, Lua assertion, client realm, or successful delivery. Coverage is `server-only`; source attribution is `incomplete`. Reported `session_deadline_seconds` is a controller policy input, not an implemented background watchdog.

## Trust and control responsibilities

Trusted local configuration is separate from browser/model requests. Profile IDs and target IDs are ASCII slugs; resource names, UUIDs, labels, paths, counts, memory, pids, maps, and deadlines are validated. Images must be exact IDs. Paths must be absolute without traversal, control characters, commas, or symlink ancestors when accessed. Profile DATA names are distinct; every profile uses the same installation. Mounts are fixed in implementation; the existing install is reused, never copied per session or implementer.

The callback must return the literal `True`. Exceptions and other values deny. It is called under the target lock at command admission and immediately before every external mutation, including between create and start. It must check the authoritative control lease/attempt/fence/session/instance, desired state, allowed profile/target, and its deadline. Old-generation cleanup needs an explicit control reconciliation/cleanup grant; a revoked start grant cannot serve as a cleanup grant automatically. Stop and retirement get separate fresh checks. Browser cookies are insufficient. The callback is trusted, synchronous, and must use bounded I/O with a timeout within the remaining operation budget; arbitrary blocking Python cannot be preempted by this module. Docker calls check the operation budget again after authorization.

Control alone owns product desired/observed records, Job slot, heartbeat/lease state, durable reports, and resource-clear ACKs. The driver never opens product SQLite. Control must retain the old attempt/token and its `host/game` slot while uncertainty or effects remain; a start result never finishes the Job. A current grant must serialize all users of the shared installation across dev/staging, including any separately configured target. The future controller must enforce session/idle deadlines, reconcile on restart before new admission, and persist returned exact identities and launch configuration before reporting completion. Keep the original trusted configuration available until its old generation is retired: changing the profile's image/path/caps changes its launch digest and deliberately rejects old proofs.

All managers for a target must use the **same persistent local lock directory**, fixed Docker endpoint, and stable target naming convention. This is a trusted-host interface, not a sandbox against a hostile Docker administrator or a process that forges canonical labels, bypasses the locks, renames controlled objects, or deletes the lock directory. The directory must survive manager restarts/replacements and must never be shared with source agents or the game. Its owner is the manager UID, mode `0700`; lock files are regular, single-link, mode `0600`, opened with descriptor-relative `O_NOFOLLOW`, and locked with nonblocking exclusive `flock`. Never delete, replace, or rotate lock inodes during operation. A removed lock directory or changed Docker daemon invalidates this proof domain and requires external reconciliation before control can release a slot.

## External fencing and uncertain effects

The stable name is `vibemod-runtime-<target_id>` across profiles and generations. It is a collision barrier, including after manager crash. Every owned container has canonical `io.vibemod.*` labels: owner `runtime-session-driver-v1`, driver version, profile, target, Job, attempt, fence, session, instance, and launch digest. Image, entrypoint command, name, ID (when known), and every canonical label must match. Foreign or incomplete labels are not adopted, stopped, or removed. Inspecting an old ID never falls back to a new container at its reused name.

Before a mutation, a bounded intent is written and `fsync`ed on the target's locked inode. This is a crash interlock, not desired-state persistence or a replacement for control's database. It contains only version, effect, profile/target, claim, and known container ID. The lock directory is synced before effects. A normal confirmed operation clears its intent. Corrupt/oversize/nonplain state fails closed. Crash at any ambiguous point retains a bounded unresolved effect for the next driver instance.

| Interrupted effect | Reconciliation rule |
| --- | --- |
| Create without a returned ID | Absence is insufficient: a late create can still appear. Retain uncertainty and the old claim. A matching created object at the stable name proves its identity; any other object is conflict. No timeout-based automatic clearing is provided. |
| Create observed with complete matching identity | The create interlock closes; a fresh control authorization is still required before starting its exact ID. An old late create cannot run on its own. |
| Start with uncertain completion | Retain uncertainty even if currently running or stopped. Ordinary stop alone cannot exclude a delayed start. Do not repeat start or admit another generation. |
| Stop with uncertain completion | Only a later exact stopped/created observation or exact-ID destruction, plus no collision, can close it. Stop cannot start a replacement. |
| Retirement with uncertain completion | Reconcile the full ID and the stable name. Destruction of the exact ID prevents a queued start/stop from touching a replacement. |

Necessary own retirement is explicit `stop(..., retire=True)`, with a fresh `retire` grant. The driver first proves the exact owned container is created/stopped, then issues `container rm <full-ID>` without `--force`. It rechecks exact absence and the stable name before clearing uncertainty or returning resource-clear. This is needed to release the stable name for the next generation and to destroy an ID with a potentially queued stale start. No volume, image, network, spool, or foreign object is removed. Ordinary stopped containers remain for inspection. If a late create has not yet materialized, the slot deliberately remains held: elapsed time or repeated absent inspection cannot prove it safe. Recovery beyond these proofs requires independent daemon/host evidence and a separately reviewed administrative procedure; there is no reset/override method.

Serialization, durable mutation intent, fresh authorization, exact IDs, and the stable name work together. A suspended old manager holds the target lock; a killed manager leaves the interlock. A delayed old Docker start is addressed to the old ID, which cannot become a new ID through name reuse. Removing that exact old ID prevents it from starting a replacement. A database token alone provides none of these external guarantees.

## Docker adapter

Every call invokes one trusted executable with global `--host unix:///var/run/docker.sock` and a fresh temporary config directory (`0700`) containing only empty-object `config.json` (`0600`). All inherited `DOCKER_*`, `BUILDKIT_*`, and `BUILDX_*` variables are scrubbed. `HOME` is that fresh directory, locale is fixed, and config is cleaned after the child is reaped. No personal Docker contexts/accounts/credentials are read, no remote fallback exists, and there are no build commands or nondefault builders.

Before create, bounded read-only Docker metadata checks require the exact image, reviewed Python entrypoint and UID/GID, owned preexisting plain local install/DATA volumes (no driver options), correct DATA environment label, and owned internal bridge network. Bridge autorun and its ancestors must be plain files/directories. Provision ownership defaults to the reviewed `srcds-m0`; configuration must point to resources actually provisioned and independently accepted. Missing prerequisites are not auto-created or downloaded.

Create uses `--pull never`, exact image ID, UID/GID `10000:10000`, init, no capabilities, no-new-privileges, explicit CPU/RAM/no-swap/pids limits, no restart policy, read-only root, bounded `/tmp`, and local logs `2 × 5 MB`. It mounts only the shared writable installation, distinct writable DATA, and read-only configured bridge. Volume copy-up is disabled. No Docker socket, product DB, control grant, source agent directory, client/GPU device, game port publication, Workshop, or desktop capability is mounted or requested. No attach/exec/shell/eval/RCON/console operation exists.

The command is copied from the reviewed entrypoint interface: `start --profile <dev|staging> --generation <instance UUID> --source-revision <observed revision> --map <reviewed map> --bridge-smoke`. That opt-in currently writes the entrypoint's original M0 bridge context into its dedicated DATA. Those addon-declared project/task/target/run fields remain raw observations; future control ingestion must namespace them with its own trusted context. They must not be treated as driver ownership or immutable delivery proof. No new argv was guessed for gamemode, bridge context, or a native binary. The entrypoint chooses/validates the actual installed native launcher.

Defaults: each CLI call ≤20 s, operation ≤90 s, stdout ≤128 KiB, stderr ≤8 KiB; configured maxima are 30 s / 120 s / 256 KiB / 32 KiB. Each start uses at most 11 Docker calls and stop+retirement at most 8, with no polling/unbounded lists. JSON requires UTF-8, one inspected object, depth ≤16, ≤4096 nodes, no duplicate keys or nonfinite numbers; container labels ≤64, keys ≤128 bytes, values ≤256 bytes, command ≤24 bounded strings. Output is drained incrementally before decoding. Time/output exhaustion kills the CLI process group and reaps it with an additional ≤1 s cleanup budget; daemon effects remain uncertain. Only exit 1 and the exact kind/selector-specific Docker not-found message, with empty/`[]` output, mean absence. Permission, daemon, malformed JSON, case-altered/extra diagnostics, and timeouts never mean missing.

## Deferred integration and evidence

`python3 -B -m manager` deliberately exits 2 with a disabled-runner diagnostic. No listener, private Unix HTTP schema, secret provisioning, manager packaging, or heartbeat/report/finish transport is present. The independently owned control transport must be frozen before that adapter is written; this module makes no claims about peer credential verification. An integrator must map control wire fields into these Python values, provide bounded authoritative callbacks, and preserve the shared lock directory through container replacement.

No spool reader is included in this lifecycle slice. It does not read, ACK, rename, unlink, or reset DATA. The historical dev/staging spools are untouched. Before an actual bridge session, the controller/integrator must provide bounded read-only spool observations, measure remaining capacity, enforce a session policy for the 32-ready-file producer limit, and expose drops/incomplete evidence. Lifecycle `running` alone cannot support a session-ready or error-free result.

A read-only bridge mount and launch digest do not establish `SourceSnapshot`, `RuntimeFingerprint`, or `DeploymentReceipt`. No immutable project materialization/delivery has been implemented. The driver reports incomplete source attribution explicitly. Native SRCDS, full M0, client realm, GPU/capture, gameplay automation/model input, paid app4000, S-02, Steam/account/session/export access, host doctor, builds, network/bootstrap, and actual Docker/volume operations were **not run** in this source phase.

Run source checks serially from the worktree root:

```sh
python3 -B -m unittest discover -s infra/runtime/manager/tests -p 'test_*.py' -v
python3 -B infra/runtime/srcds/test_guards.py
```

The P2 exact-identity replay repair was checked from clean source `6b24bb7cb922ca7864ee634ca405831c706532ac`: **51/51 baseline driver tests** passed (12.807 s), then the four new public replay cases failed on both adapters before the fix and passed after it (**4/4 green**, 1.302 s). The current serial source verification completed **55/55 driver tests** (14.408 s) and **22/22 unchanged SRCDS guards** (0.056 s). `ast.parse` passed for all seven manager Python files plus the three reviewed SRCDS helpers, with `-B` and no bytecode writes. The new cases resupply retired/destroyed known identities through fresh drivers sharing the persistent locks, retain exact absence/resource-clear without replacement effects, and admit a fresh session/instance after retirement. These are synthetic/static results; no native runtime result is inferred. The native operations listed above remain **not run**.

The public-interface suite uses both adapters and a disposable Python executable acting as a synthetic Docker daemon over real temporary files; it never calls actual Docker. Shared lifecycle cases cover idempotent reconciliation/manager restart, overlaps, separate retirement authorization, stale grants between create/start, exact-ID stops, all canonical labels, foreign collisions, reused names, and unknown process states. Fault cases cover actual bounded subprocess output/timeouts and reaping, private config/environment cleanup, JSON/label bounds, before-effect simulated manager crashes, a real cross-process lock, uncertain/late create/start/stop/retire, retained claims, and an unstarted replacement protected from an old queued start. Fixture controls arrange external conditions; assertions cross `RuntimeDriver` only. Synthetic checks are source evidence, never native runtime acceptance. Independent source review and later combined/native review remain required before integration/publication.
