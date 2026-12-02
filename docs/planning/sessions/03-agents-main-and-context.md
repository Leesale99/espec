# Session 03 — Agents, Main, delegation, and context

**Status:** Complete — plan accepted
**Planning output:** `docs/planning/plans/03-agents-main-and-context.md` (accepted, including A03-1)
**Prior handoff:** `docs/planning/handoffs/02-to-03.md`  
**Read first:** Sessions 01–02 outputs; `docs/research/05-context-tui-and-app-services.md` §1; `docs/research/01-pi-durable.md` §§3–4; sketch §§5, 8, 10.

## Goal

Specify how humans and agents interact while keeping Main lightweight, delegations bounded, tools least-privilege, and all important state outside conversational context.

## Decisions to make

- Exact Main workflow from request → exploration → FeaturePlan → authenticated approval → FeatureJob creation.
- Role catalog and whether Scout/Researcher/Librarian/General are all MVP; persistent versus short-lived/task-owned conversations.
- Tool/model-tool/extension allowlists per role; host-side privileged tools and redacted results.
- Worker/specialist brief and structured-result contracts, including artifact references and bounded context inheritance.
- Who may invoke specialists and how nested delegation, concurrency, depth, spend, and turn limits work.
- Compaction settings strategy per model, summary schema, explicit reset/handoff boundaries, and transcript retrieval.
- Event-driven Main notifications: which events wake Main and which only update the dashboard.
- Knowledge-base ownership/scope, or explicit deferral if it is not needed for MVP.

## Required design outputs

- Role/capability matrix tying each tool to an ExecutionEnv/workspace policy; no implicit elevation.
- Versioned `AgentBrief`, `ChildResult`, `WorkerClaim` envelope, and Main continuation-summary contracts (claim internals finalized in session 06/07).
- Main planning/approval sequence, including rejection, stale plan/baseline, and duplicate submission handling.
- Conversation factory/configuration API and delegation result size/reference rules.
- Context budget measurement plan with representative transcripts and model-specific overrides, not copied defaults.
- Audit and provenance rules showing that Main cannot forge human plan approval.

## Implementation phases to plan

1. Agent registry, capability profiles, and prompt/tool configuration tests.
2. Brief/result schemas and conversation factory with bounded delegation tests.
3. Main FeaturePlan flow using fake specialists and a trusted approval stub.
4. Compaction/reset/handoff persistence tests and model-budget measurement harness.
5. Event-to-Main notification policy with no LLM status polling.

## Explicitly defer

Physical sandbox mounts, TUI rendering, executable check semantics, and actual RED/GREEN orchestration. Session 03 defines their conversational contracts only.
