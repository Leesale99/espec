# Session 01 — MVP boundary and domain contracts

**Status:** Complete  
**Planning output:** `docs/planning/plans/01-mvp-and-domain.md`  
**Next handoff:** `docs/planning/handoffs/01-to-02.md`  
**Read first:** `docs/SKETCH_DESIGN.md` §§1–3, 10, 13–15; `docs/research/07-planning-handoff.md`; `docs/planning/README.md`.

## Goal

Establish the smallest coherent product and a shared language/type foundation before mapping it to libraries. Prevent later sessions from inventing incompatible IDs, statuses, configuration shapes, or sources of truth.

## Decisions to make

- What exactly is in MVP: one project per harness, spec layouts, automatic admission/promotion, worker parallelism, cleanup, and operator actions.
- Canonical terms and ID formats for project, plan, job, task, stage, attempt/generation, conversation, worker, claim, candidate, proof, artifact, workspace, sandbox, reservation, and operation.
- Job domain status versus Pi Durable task state; avoid one overloaded `status` field.
- Required failure/verdict vocabulary: validation failure, infrastructure failure, cancellation, inconclusive, and needs-human.
- Source of truth and retention owner for every important datum; which documents are mutable and which events are immutable.
- Project configuration boundaries: repository/target ref, protected paths, spec layout, toolchain image, hooks, resource policy, network, credentials, retention, and model policy.
- Configuration versioning/snapshotting so running jobs are unaffected by later edits.
- Human decisions that are mandatory versus policy-configurable.

## Required design outputs

- Explicit MVP/non-goals list and a fixture-to-real-project boundary.
- Glossary plus source-of-truth/lifetime matrix.
- Versioned TypeScript domain contracts and representative JSON examples for `ProjectConfig`, `FeaturePlan`, `FeatureJobMetadata`, `StageRef`, `ArtifactRef`, `Failure`, `ApprovalDecision`, and branded IDs.
- Conceptual FeatureJob state machine, distinguishing domain state from task/checkpoint state.
- Config validation rules, unknown-field/version migration policy, and secret-reference rules (no secret values in durable documents).
- Initial decision log answering handoff D2/D4–D6 scope aspects and open questions 1, 3–5, 7–9 only where they affect MVP.

## Implementation phases to plan

1. Workspace/package scaffold, exact dependency/version manifest, and contract-test tooling.
2. Shared schemas/types, validators, ID generation/parsing, and serialization compatibility tests.
3. Project config loading, validation, immutable config snapshots, and example configs.
4. Minimal fixture repository skeleton and domain-level acceptance tests.

## Explicitly defer

Concrete Pi Durable checkpoint shapes, sandbox CLI details, hook payloads, RPC, and visual design. Record interfaces they will need, but do not design them here.
