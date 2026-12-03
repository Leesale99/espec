# Session 06 — Project hooks, checks, and artifacts

**Status:** Complete — plan accepted
**Planning output:** `docs/planning/plans/06-hooks-checks-and-artifacts.md` (accepted, including A04-1/A05-2)
**Prior handoff:** `docs/planning/handoffs/05-to-06.md`
**Next handoff:** `docs/planning/handoffs/06-to-07.md`
**Read first:** Sessions 01–05 outputs, especially accepted Plan 05 capture/workspace contracts; `docs/research/06-executable-specifications.md`; sketch §§7 and 12.

## Goal

Specify the project-agnostic boundary for `author_red`, `claim_green`, and `full_prove`, including machine-readable checks, evidence classification, artifact retention, and replay-safe invocation. Project code supplies checks; trusted host code owns verdict/proof authority.

## Decisions to make

- Hook packaging/execution: versioned executable commands with JSON stdin/stdout and declared artifacts, versus a Node adapter; explicitly reject MCP for MVP unless justified.
- Which workspace/sandbox and credentials each hook receives; what output is visible to RED/GREEN versus host-only.
- Check manifest schema, IDs/kinds/commands/cwd/env/timeouts/required/fail-fast/retries/artifacts, and configuration hashing.
- RED evidence requirements: intended failure, expected assertion reason, unexpected pass, regression checks, and sabotage/mutation classification.
- Worker/GREEN claim content and `claim_green` rejection semantics without exposing protected specs to GREEN.
- `full_prove` verdict rules, check execution policy, empty/skipped/timeout/flaky behavior, and candidate mutation invalidation.
- Infrastructure error versus assertion failure versus invalid hook contract versus inconclusive/needs-human.
- Content-addressed host artifact store, hashes, paths, size limits, log spill export, redaction, retention, and bundle format.
- Invocation IDs/memo records and crash semantics: safe retries, unknown outcomes, idempotency keys, and non-idempotent external side effects.

## Required design outputs

- Versioned request/response JSON Schemas and TypeScript types for all three hooks, `CheckSpec`, `CheckResult`, `RedEvidence`, `WorkerClaim`, `GreenHandoff`, `GateReport`, and `HookInvocation`.
- `ProofRecord` evidence schema (final lifecycle/promotion linkage in session 09) and `ArtifactManifest`/hash rules.
- Host validation pipeline: schema validation, exit/result reconciliation, artifact hash recomputation, source identity checks, and normalized outcome.
- Example success, assertion failure, infrastructure failure, malformed output, timeout, partial artifact, and replay responses.
- Fixture hook protocol and a redaction/data-flow diagram proving GREEN cannot receive protected content indirectly.
- Clear statement that a hook report is evidence; only the trusted host gate path creates authoritative proof.

## Implementation phases to plan

1. Schemas, validators, fixtures, and backward/unknown-version compatibility tests.
2. Content-addressed artifact store, log/spill export, manifests, limits, and retention primitives.
3. Hook runner over `ExecutionEnv` with timeout/abort/output validation and invocation journaling.
4. `author_red` adapter and baseline-evidence classification tests.
5. `claim_green` adapter, claim validation, redaction, and rejection tests.
6. `full_prove` runner and verdict normalization, including flaky/skipped/empty/malformed/infra cases.
7. End-to-end fixture hooks with no network and reproducible artifact hashes.

## Explicitly defer

When stages call hooks and how humans review them (session 07), candidate construction/proof persistence/promotion policy (session 09), and presentation (session 11).
