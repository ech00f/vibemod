# Native runtime preparation: integration and independent review

Coordinator record, **2026-12-07 UTC**. This update integrates the standalone [client preparation](CLIENT-BOOTSTRAP.md) and [SRCDS bootstrap/spike](SRCDS-BOOTSTRAP.md) helpers. It does not add a Task runtime manager or declare native-client/M0 acceptance.

## Source integration

The isolated integration worktree started at foundations revision `c13b31bcdf9e9aeae666f3d56cfdd123e2224220`. The coordinator mechanically cherry-picked the unchanged author commits sequentially:

| Scope | Author commit | Integrated commit |
| --- | --- | --- |
| Client preparation | `c8b539c56a633f7f881def7b3279211bc323434c` | `2dd9ba6` |
| Client guard fixes | `682e8af84c68c9caf0e48c7659a5a4c36133c976` | `f654a34` |
| SRCDS bootstrap/spike | `97cd18c94d9b06be2054fa349d1af3c22d62641e` | `74c2801` |
| SRCDS guard fixes | `c18085a8b32408edaff1e2893341f4b968a6e1c2` | `f72f5a9` |

The reviewed combined HEAD is **`f72f5a9c19a54e00531a365c1e892b4a11afb16b`**, fixed point `c13b31bcdf9e9aeae666f3d56cfdd123e2224220`, exact three-dot diff **19 added files / 3105 lines**. Both helper directories and their module documents matched the supplied final author commits byte-for-byte at review. No root lock/build/production configuration or TypeScript product module changed.

After review the coordinator corrected only the two relative source links in SRCDS-BOOTSTRAP.md, added this report and updated README navigation/status. Helper source remains unchanged; the links were checked against actual repository paths. These later documentation changes are not asserted to be embedded in any earlier image.

## Standards

Original module Standards reviews and the fixed-source review passed. Fixed-source reviewer `3a948139-5082-4b3d-b2ba-8e91438519a6` reported client **READY0**, SRCDS **READY0**, with one nonblocking P3 heuristic advisory about repeated manifest parsing.

Final combined reviewer `debe22e4-f433-4d35-99f1-365d5b9f1c6c` reported **READY0: 0 blocking documented-standard violations** at `f72f5a9`. It independently reconfirmed author parity, all 53 fixture tests, nine Python AST checks, wizard Bash syntax, whitespace and documented source/recipe hashes. It assessed the twelve smell heuristics separately from hard rules and found no combined names/state/build-context issue.

Two nonblocking P3 advisories were retained separately:

- Possible Duplicated Code: `infra/runtime/srcds/entrypoint.py` repeats the manifest parser at the readiness and import paths. Current effective-appid behavior agrees; a future parser refactor must preserve both paths. No source refactor was mixed into this reviewed runtime-preparation release.
- Two broken relative source links in SRCDS-BOOTSTRAP.md: corrected from `../../../infra/...` to `../../infra/...` after review. This was a documentation defect, not a runtime failure.

## Spec

Original Spec reviews found five actionable defects: client remote-builder inheritance, parent-directory replacement into excluded content, source growth escaping the copy budget; SRCDS inherited remote Docker routing and dereferenced manifest links. Implementers fixed them with before-fix failing regressions and bounded public-interface guards.

Fixed-source reviewer `2888a3ad-0b5c-4337-9afe-273ed1d01733` reported **READY0, zero findings for each module**, independently checking private Docker config/default local builder/prefix scrubbing, excluded-content directory replacement, admitted-size copy growth, manifest links/ancestor replacement and exact 65536-byte admission. Its public synthetic positive cases also passed. The source and recorded image identities matched; no game or Steam actions were performed during review.

Final combined reviewer `75b1bc3d-866d-4ae3-9895-d8a60733bc4b` reported **READY0, 0 findings** at `f72f5a9`. It independently read all changed files against requirements, runtime support/S-02 and evaluation documents, reconfirmed author parity and all 53 fixtures/static/hash checks, and found no combined interaction regression or unsupported evidence promotion. Standards and Spec verdicts were obtained separately; neither substitutes for the other.

## Verification and exact evidence limits

The coordinator reran in the combined tree:

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s infra/runtime/client -p 'test_*.py'
python3 -B infra/runtime/srcds/test_guards.py
bash -n infra/runtime/client/owner-login.sh
git diff --check
```

Client **31/31** and SRCDS **22/22** passed; AST parsing passed all **9** Python files. These tests use synthetic temporary filesystems and mocked external Docker process seams; printed `local_command` examples are not executed Docker calls. Reviewers did not install dependencies or access Docker, host Steam/account/session, game, GPU, real exports or volumes.

Actual runtime evidence is the earlier implementer evidence, with its scope preserved:

| Artifact | What was actually measured |
| --- | --- |
| Client image `sha256:9027b1c0bfba7ccfcff54ea99aea6c4720358e8ec18e96b9b46e1457a3d3bcbc`, recipe `1a1141af9c2fa02d5a35caa74bb973d0b42ccffd6e6b330e35a191d18511614e` | Cached final-source build, no-login identity, amd64/i386 hardware EGL readback and private nested GLX. No Steam UI/login/game. EGL reached its 256 MiB memory cap with reclaim pressure, without OOM/kill; this is not a game budget. |
| Historical SRCDS image `sha256:0b287a4398e41db83ab310654a0cc6257b87584cbd745155078ebda5084084c2` | Three actual bounded native app4020 server runs: map, bridge revision/heartbeat, marker intent and separate real `server.OnLuaError`; stopped without OOM. Old image is no longer independently resolvable after retagging; historical receipts and the stopped server retain its identity. |
| Guarded SRCDS image `sha256:d31b576ee466666bdf4406506e4c826cd51ea212ae1e23164d8db9e22b6c50f0` | Cached entrypoint-only overlay, help/nonroot/hash checks and read-only existing-install metadata/libraries inspection. No game process or full dependency rebuild on this image. |

Native client readiness remains **unverified**. Native launch/entitlement/install, client realm, server connection, capture/input/audio, immutable source delivery, full runtime resource budget and S-02 are not closed. The owner-login wizard is a prepared manual step, not a completed action or an implicit game-start request. No passwords/Guard/account values belong in the model conversation.

The shared anonymous4020 install and historical dev/staging DATA are preserved. No spool ACK/deletion, volume reset, prune, storage repair or host Steam modification occurred in integration/review. Protected `vibemod-control-1` and `artex-pg` retained their IDs/start times/restart count 0; loopback4310 health returned HTTP 200. The running control remains image `b7d93c…`; publication of helper source does not deploy new control behavior.

The next deliverable remains the [manual server-session slice](NEXT-RUNTIME-SLICE.md): control-authorized sessions, a separate manager grant, resource ownership for the full effect lifetime, generation reconciliation and honest Task-linked observations.
