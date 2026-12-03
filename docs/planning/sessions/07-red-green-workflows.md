# Session 07 — RED and GREEN workflows

**Status:** Ready
**Planning output:** `docs/planning/plans/07-red-green-workflows.md`
**Prior handoff:** `docs/planning/handoffs/06-to-07.md`
**Read first:** Sessions 02–06 outputs, especially accepted Plan 06 hook/evidence/claim contracts and Plan 05 capture; sketch §6; `docs/research/06-executable-specifications.md` §§2–5.

## Goal

Turn the conceptual RED → GREEN flow into exact durable state machines, tying conversations, approvals, workspaces, hooks, claims, capture, retries, and human decisions together.

## Decisions to make

- RED entry prerequisites, exploration/delegation, implementation/spec access, capture order, and when `author_red` runs relative to human review.
- Minimum review package: spec diff/hash, baseline evidence, unexpected passes, artifacts, risks, gate/config changes, and approval attempt ID.
- Approval/rejection/request-changes signal payloads, single-use keys, exact-hash validation, duplicate/stale decisions, timeout/no-deadline policy, and audit provenance.
- Whether protected gate-policy/config edits require separate approval and how they invalidate prior approval.
- GREEN decomposition, worker task ownership, maximum attempts, stable baselines, worker capture timing, and orchestrator review flow.
- Claim completeness and acceptance; orchestrator cannot edit specs, self-approve, or produce proof.
- `claim_green` rejection/rework loop, late worker output, discarded attempts, and branch/capture identity.
- RED/GREEN behavior on model failure, infrastructure failure, cancellation, sandbox loss, malformed claims, and service restart.
- Operator pause/resume/retry semantics as applied to a live stage, consistent with session 02.

## Required design outputs

- Detailed RED and GREEN state diagrams plus phase tables: durable writes, external effects, waits/signals, outcomes, and recovery for every transition.
- `RedStageResult`, `RedReviewPackage`, `RedDecision`, `GreenStageResult`, `GreenHandoff`, and attempt/generation contracts aligned with earlier schemas.
- Human approval sequence proving the approved immutable spec is the one later consumed by integration/PROVE.
- Worker lifecycle from brief → isolated writes → claims → host capture → accepted/rejected result, including two concurrent workers.
- Bounded retry/rework policy and explicit `NeedsHuman` exits; no silent spec edits after failed proof.
- Redaction rules for hook/check output returned to GREEN and transcript/artifact links returned to Main/TUI.

## Implementation phases to plan

1. RED workflow with fake workspaces/hooks and durable approval/rejection/restart tests.
2. RED real workspace/hook integration and exact-spec review/approval tests.
3. GREEN single-worker workflow with fake model, capture, claims, and restart tests.
4. Two-worker parallel GREEN with isolated workspaces and deterministic result joining.
5. `claim_green` acceptance/rejection/rework and protected-output redaction tests.
6. Cancellation, infrastructure loss, stale approval, duplicate/late result, and cleanup tests.
7. Vertical RED approval → GREEN claimed fixture slice before admission/integration.

## Explicitly defer

Cross-job admission internals, integration/PROVE/promotion, service transport, and rendering. Use narrow ports defined in prior sessions and explicit placeholders for the next stage request.
