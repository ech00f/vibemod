# Runtime foundations: independent review and publication boundary

Coordinator record, **2026-12-07 UTC**. Full combined Standards and Spec reviews, plus both final-delta followups, are complete with zero findings. This record distinguishes independent review from the implementer's [measured packaging evidence](2026-12-07-foundations.md). The separate [2026-12-06 report](2026-12-06-foundations.md) is historical evidence for an earlier 178-test tree.

## Reviewed revisions

- Full combined executable baseline: `1ca5d9be02d411a65f8ec1182a9547659b7f2e09`, fixed point `b10862c11956bf1c21c5b6b80db8d90476ed231d`, exact three-dot diff: 33 files, 3823 insertions, 5 deletions.
- Final harness/report delta: `c13b31bcdf9e9aeae666f3d56cfdd123e2224220`, fixed point `1ca5d9be02d411a65f8ec1182a9547659b7f2e09`: 2 files, 139 insertions, 2 deletions. Source packages did not change.
- Jobs author: `17b064ad4a51a2e0407cbeecf67212115550f478`; integrated package tree `cf47cc4fc7285172076bf0c5afefe2bf01bfd8be`.
- Evidence author: `d12b6610075e2a10b91d177d315b67490c65ea9e`; integrated package tree `c6a7fb74997f9cddcf025b451014a415b9eb02ad`.

Author implementations and their module documents were integrated unchanged. The later coordinator changes only README navigation/status and this review record; neither is asserted to be inside the previously built images. The final selected executable-source aggregate remains `50ec5148296a58b751aaddb21f33460da023c5bc1ef20d6ca8414cdf8dcee114` over the 77-file manifest described in the packaging report.

## Standards

Full combined reviewer `e059a129-2856-479f-b5aa-6c7f01caa8bb`: **READY, 0 documented-standard breaches, 0 actionable heuristic findings** at `1ca5d9b`. All eight commits and governing documents were read; the twelve smell heuristics were considered separately from hard rules. Independent exact Node 24.12 source and compiled suites passed jobs 29/evidence 197, with strict source/test typechecks, both builds, compiled shared-WAL/restart/receipt/dedupe smoke, lock/importer checks and unchanged source hashes. The reviewer did not establish a dynamic root-doctor result or rerun a production image.

Final-delta reviewer `136b1517-b951-4cf5-8de9-8224c50df589`: **READY0, 0 documented breaches, 0 heuristic findings** at `c13b31b`. It checked the bounded no-swap/log/tmpfs harness changes, ownership-checked cleanup and report against raw counts, manifests, image identities and limitations. This followup used read-only static/evidence checks, not another image run.

## Spec

Full combined recovery reviewer `6ef8a048-2930-4202-8a29-967d26b32d7a`: **READY, 0 Spec findings** at `1ca5d9b`. It independently compared all 115 tracked source and preserved mirror files with pinned Git blobs, read all eight commits, governing documents, frozen module contracts, implementations and public tests. It found no scoped gap across transaction ownership/rollback, expiry/cancel/resource gates, fencing, immutable receipts, JSON/Unicode, namespaces/provenance, ingestion bounds or root packaging. Verified exact-Node-24.12 build/typecheck and 264-test results were reused after source parity; fresh direct compiled-interface probes passed four additional groups covering lease/reconciliation/retry, late evidence-conflict rollback, six corrupt receipt rejections and historical replay. It independently checked all 77 final executable hashes and all 50 production distribution hashes against retained manifests.

Predecessor `7fec794f-5218-46d1-8011-5e2cae1e1ae4` failed before a verdict and is not counted as completed. Its preserved checks include all 65 Cc characters, 814 malformed-boundary rejections with exact SQLite-state equality and 13 positive identities on minimum/host runtimes. An initial too-long TMPDIR caused tsx Unix-socket EINVAL before test execution; the corrected minimum-runtime run passed all 264 tests. The replacement validated that evidence chain and supplied its own completed verdict.

Final-delta reviewer `f5ee186e-a0a0-4a13-8ee2-53e353892d66`: **READY0, 0 findings** at `c13b31b`. It independently rehashed all 77 selected source files, compared all 50 distribution hashes including 24 module artifacts, checked unchanged author boundaries and corroborated the 264/226 test counts, actual CLI/doctor exit 2 and isolated HTTP restart from preserved logs. The result covers only the final two-file delta.

The prior module reviews found concrete registry, Unicode identity/JSON-array and spool-receipt validation defects. Implementers fixed them with regression tests; the final combined tree includes the C1 control-character fix. Both final evidence-module review axes had zero findings. These module verdicts alone do not substitute for a combined-tree verdict.

## Verification tooling incident and recovery

The full Standards review used a copied source tree but initially symlinked shared ignored tooling. A pnpm invocation unexpectedly synchronized dependencies and broke the foundations root `tsx`/`typescript` links. No tracked source changed. That failed attempt did not prove doctor exit 2; a later unsuccessful fixture interception produced read-only host diagnostics/exit 1, which is not used as successful verification.

After the integrator's clean handoff, the coordinator restored the foundations worktree tooling with `CI=true pnpm install --frozen-lockfile --offline`. `import.meta.resolve` and link read-back confirmed local `.pnpm` targets. Root typecheck, **264/264 tests with zero failures/skips**, and the compiled shared-WAL smoke passed again. The tracked tree was unchanged; the local recovery log is `artifacts/foundations-final-20261207/tooling-recovery.log`. Independent reviewers were instructed not to reuse mutable shared dependency symlinks. Actual doctor JSON/exit 2 is supported by the integrator's new isolated build-stage run, not by the failed reviewer fixture.

## Delivered scope and remaining work

This update supplies standalone durable jobs and bridge-evidence libraries, root dependency/build/production packaging and bounded smoke verification. Control still does not dispatch these jobs, expose a manager grant, ingest game evidence into Tasks or execute agent roles. Database fencing and a committed receipt do not stop external processes or prove gameplay/source deployment. Preserve-only spool ingestion does not ACK or delete files.

The new tested production image is `sha256:86afd860bd595fa14b03717fda4dcb6a9149bf2ff6fcd9c712536d8421360388`. The running product at loopback4310 remains the earlier image `sha256:b7d93c144597429bfdb75e2c8b84fc5aa0e95d2bdd9519eb81f597a7b7749428`; source publication is not deployment. Protected `vibemod-control-1` and `artex-pg` retained their original IDs, start times and restart count 0, and the control health check returned HTTP 200 after integration checks.

T-03/T-06, native-client acceptance and full M0 remain incomplete. The [next manual runtime-session slice](NEXT-RUNTIME-SLICE.md) must connect control's sole writer, a separate manager capability, full-lifetime resource ownership and honest runtime provenance before a Task can start a real bounded server session.
