# Session 09 — Integration, PROVE, and promotion

**Status:** Not started  
**Planning output:** `docs/planning/plans/09-integration-proof-and-promotion.md`  
**Read first:** Sessions 05–08 outputs; `docs/research/04-workspace-isolation-and-proof.md` §§5–10; handoff D5/D7.

## Goal

Define the trusted deterministic path from accepted GREEN revisions to an immutable candidate, independent verification, host-authored proof, and exact-revision promotion.

## Decisions to make

- Ordered GREEN inputs and deterministic candidate construction using host Git (`merge-tree`/`commit-tree` or a temporary worktree), parent order, metadata, refs, and conflict handling.
- Same-repo candidate inclusion of the exact approved spec tree; separate-package identity/hash binding.
- Integration lane serialization and whether independent PROVE runs may overlap; capacity/reservation scope and target-head assumptions.
- Candidate/proof config/environment identity, immutable tags/refs, retention, and garbage collection.
- PROVE fresh workspace, check execution/artifact export, candidate mutation detection, host schema/hash validation, and verdict-to-task outcome mapping.
- Proof failure/inconclusive/infrastructure/conflict routing: NeedsHuman default versus bounded automatic GREEN rework; no silent spec changes.
- Fast-forward-only compare-and-swap promotion, target advancement, stale proof/candidate detection, and rebuild/re-proof behavior.
- Manual versus automatic final promotion and required operator confirmation/audit.
- Cleanup only after candidate refs, worker commits, logs, reports, and artifacts are retained.

## Required design outputs

- Versioned `IntegrationRequest`, `IntegrationCandidate`, `ProveRequest`, `ProofRecord`, `PromotionRequest`, and `PromotionResult` contracts with complete identity fields.
- Sequence/state diagrams for candidate creation → proof → promotion, merge conflict, target moved before/during proof, and CAS failure.
- Exact Git command/validation strategy and deterministic/idempotent crash recovery; no LLM conflict resolution.
- Proof validity function defining every required check, spec/config/image/toolchain/network/artifact binding and all non-pass states.
- Trust/data-flow diagram: sandbox hook output is evidence, host gate writes proof, only promotion service updates target refs.
- Rework and retry state transitions linked to new attempt/candidate/proof IDs; old proofs are never reused for changed revisions.
- Artifact/proof query/export and cleanup retention contract for service/TUI sessions.

## Implementation phases to plan

1. Deterministic host candidate builder with single/multiple worker commits and conflict fixtures.
2. Approved-spec/candidate identity validation for selected spec layouts.
3. PROVE gate task with fresh workspace, hook runner, artifacts, source-mutation and verdict tests.
4. Host proof writer and immutable candidate-keyed queries; malformed/forged gate output rejection.
5. Fast-forward CAS promotion, target-race/stale-proof tests, and manual/auto policy enforcement.
6. Failure/rework/re-proof and crash-window/idempotency tests.
7. Full GREEN → candidate → proved/failed/inconclusive → promotion fixture paths.

## Explicitly defer

RPC commands and UI presentation. Session 09 exposes UI-independent application services and proof/artifact views consumed by sessions 10–11.
