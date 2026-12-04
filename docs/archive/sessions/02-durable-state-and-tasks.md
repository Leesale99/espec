# Session 02 — Durable state and task architecture

**Status:** Complete  
**Planning output:** `docs/planning/plans/02-durable-state-and-tasks.md` (accepted, including A02-1)  
**Prior handoff:** `docs/planning/handoffs/01-to-02.md`  
**Next handoff:** `docs/planning/handoffs/02-to-03.md`  
**Read first:** Session 01 output and handoff; `docs/research/01-pi-durable.md`; installed `pi-durable` README/types only for contested API details.

## Goal

Define the canonical Pi Durable mapping for jobs, stages, LLM work, persistence, waiting, retries, and restart recovery without building a parallel workflow engine.

## Decisions to make

- Main-owned background FeatureJob versus a dedicated ownerless jobs conversation; creation/approval transaction boundary.
- Child tasks for RED, GREEN, integration, PROVE, workers, and specialists; which work is only a conversation.
- Phase/checkpoint contents, task inputs/outcomes, and fresh retry attempt/task identity (amended by accepted A02-1).
- Session/conversation/task document selection; document keys and retention; immutable audit entry taxonomy.
- Typed signal definitions and single-use key derivation for plan approval, RED decisions, admission, operator decisions, and submission settlement.
- Pause/resume/cancel/retry semantics using actual Pi Durable capabilities, including owned-subtree behavior and late side effects.
- Task outcome versus domain verdict mapping; handling `completing`, `orphaned`, `faulted`, and scheduler-written terminal states.
- Startup resume/reconciliation order, registry/version compatibility, missing definitions, `onReport`, and storage failure behavior.
- Terminal history via `scanTasks`; whether any derived catalog projection is justified.

## Required design outputs

- Task ownership/tree diagram and detailed FeatureJob/stage phase tables.
- Exact task definitions: inputs, checkpoint unions, outcomes, wait policies, signals, and abort behavior.
- Document/entry schema map with scope, key, writer, readers, lifetime, and versioning.
- Idempotency/memo operation pattern for the crash window between an external effect and durable commit.
- Restart/crash/cancel sequence diagrams and authorization boundaries (agents cannot send approval signals).
- Query patterns for live graph, terminal history, and per-job reconstruction without duplicating live status.

## Implementation phases to plan

1. Registry/storage harness fixture and API contract tests pinned to installed Pi Durable.
2. Typed docs/entries/signals and transaction helpers with compatibility tests.
3. Background FeatureJob plus a fake stage: Main abort/reset, close/reopen, and terminal-history tests.
4. Task-owned conversation parking via `SubmissionSettled`, including restart mid-model-run with a fake model.
5. Cancellation/retry/reconciliation and idempotency crash-window tests.
6. Query/projection helpers for job history and live detail.

## Explicitly defer

Real stage business logic, sandbox creation, Git operations, hook execution, and service transport. Use fakes with strict interfaces so those sessions can plug in later.
