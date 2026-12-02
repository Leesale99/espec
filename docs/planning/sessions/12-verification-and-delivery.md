# Session 12 — Verification fixture and delivery roadmap

**Status:** Not started  
**Planning output:** `docs/planning/plans/12-verification-and-delivery.md`  
**Read first:** All session 01–11 outputs/ADRs; sketch §§14–16; all research handoff acceptance/risk tables.

## Goal

Consolidate the architecture into an executable, traceable delivery plan. Prove the security, durability, and proof invariants with a small deterministic fixture before onboarding a real project.

## Decisions to make

- Final fixture layout and behaviors for same-repo and/or separate-package specs, two workers, two FeatureJobs, red-for-right-reason, sabotage, failed proof, and infrastructure failure.
- Exact runtime/package versions, supported host OS/architectures, toolchain image digest policy, lockfiles, and upgrade contract tests.
- Test pyramid: pure domain/property tests, Pi Durable integration, fake-model conversations, `sbx` integration, failure injection, protocol tests, and TUI/operator acceptance.
- Which tests run per change, locally on demand, and in CI; how privileged/destructive sandbox tests are isolated and cleaned.
- Implementation milestone order and vertical demo gates, including when the minimal service is introduced so the TUI never becomes the runtime owner.
- Real-project onboarding checklist and minimum supported adapter/toolchain/network requirements.
- Documentation/package layout, operational runbooks, backup/export/upgrade/recovery, telemetry/log redaction, and release criteria.
- Deferred features and explicit post-MVP backlog; no silent weakening of acceptance criteria.

## Required design outputs

- Traceability matrix covering every sketch invariant and acceptance criterion 1–32, with test/demo evidence and owning implementation phase.
- Fixture repository specification, expected commits/candidates/proofs/artifacts, deterministic commands, and negative/fault fixtures.
- Consolidated dependency-ordered implementation backlog assembled from sessions 01–11. Each phase remains deliverable in one implementor session and includes files, steps, tests, acceptance, and handoff.
- Milestone/demo sequence with entry/exit gates; resolve overlaps and avoid a big-bang final integration.
- Host crash/restart matrix at every external side effect: sandbox create, bridge exec, Git commit/candidate, hook invocation, reservation grant, proof write, signal, promotion, export, and cleanup.
- Security acceptance suite covering spec leakage, host fallback, approval spoofing, socket/export access, network/secrets, stale proof, and untrusted hook output.
- `VERSIONS.md`/compatibility and upgrade validation plan plus real-project readiness checklist.

## Suggested milestones to validate (not a substitute for detailed phases)

1. Contracts + durable fake-model FeatureJob, approvals, history, and restart.
2. Sandbox bridge + isolated workspace + deterministic host capture.
3. Project hooks + RED/GREEN vertical slice.
4. Admission + integration + exact proof/promotion with parallel jobs.
5. Single-writer service + headless client + reconnect/recovery.
6. TUI + full operator acceptance and cleanup.
7. Real-project adapter hardening and release documentation.

## Planning completion checklist

- No contradictory schemas/state names/writers remain across plans.
- Every implementation phase has a testable definition of done and a bounded scope.
- Every unresolved choice is either decided or explicitly deferred with no hidden MVP dependency.
- Security/proof/recovery criteria are release gates, not optional polish.
- Update `docs/planning/README.md` statuses and link all final plans/ADRs; summarize accepted changes to `SKETCH_DESIGN.md` without rewriting its historical sketch status.
