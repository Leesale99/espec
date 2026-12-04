# Planning roadmap — executable-spec harness

> **Status: Design archive — frozen 2026-12-04.** This corpus is a re-entry guide, not a build order.
> **Active plan:** [`../MVP.md`](../MVP.md). Approved decisions D1–D3 are recorded in its §15.
> **What is here:** accepted designs for capabilities the MVP defers — `sbx` sandboxing (plan 04), parallel GREEN and the integration lane (05/07/09), admission and reservations (08), service/RPC/auth (10), TUI (11), artifact store and hook protocol (06), and retention/export (04/05). Session briefs 07–12 and their handoffs are retained unchanged as the design record; they are not a queue of work.
> **Rule:** re-add a deferred mechanism only together with the test that motivated it in the plan below. A mechanism that arrives without its test is a mechanism nobody can justify.
> **Links:** relative links between `plans/`, `sessions/`, and `handoffs/` still resolve. Paths written as plain text (e.g. `docs/SKETCH_DESIGN.md`) are historical and were never links.

> **Status:** Proposed roadmap from planning session 00; session briefs are ready for review.
> **Source material:** [`../SKETCH_DESIGN.md`](../SKETCH_DESIGN.md) and [`../research/07-planning-handoff.md`](../research/07-planning-handoff.md).
> **Rule:** Research and sketch recommendations are hypotheses until accepted in the relevant session.

## 1. Product understanding

We are building a **local-first, project-agnostic control plane** for agentic software changes. A human plans with a Main conversation; approved work becomes durable FeatureJobs. RED authors executable specifications and requires human approval. GREEN implements without access to protected specifications or gate internals. A deterministic integration/proof path verifies an immutable candidate, and only the host can record proof and promote that exact revision.

The initial product is one host-side Pi Durable harness per project, Docker SBX execution, Git-backed workspaces, a small versioned project-hook contract, a long-lived application service, and a dashboard-first TUI client. It is not a queue, CI replacement, general workflow DSL, distributed system, or web application.

### Invariants to preserve throughout planning

1. Pi Durable owns workflow state; no second scheduler or queue.
2. Closing a TUI/tmux client cannot stop jobs; there is exactly one storage writer.
3. Agents never receive unrestricted host execution, and sandbox failure never falls back to the host.
4. GREEN cannot read protected specifications, mutants, credentials, Git history that reveals them, or gate internals.
5. Worker/GREEN output is a claim, never proof. Only trusted host gate code writes a proof record.
6. Proof binds the exact candidate, approved specification, gate configuration, environment, checks, and artifacts.
7. Any candidate rewrite or target advancement that changes the promoted revision requires a new candidate and proof.
8. Human approvals are authenticated, deliberate, auditable, and bound to immutable plan/spec identities.
9. External side effects are replay-safe and recoverable; cleanup cannot discard unexported work or evidence.
10. Conversation context and compaction summaries are continuation aids, not authoritative application state.

## 2. Ways the sketch should be challenged

- **Build the service boundary before the TUI, and design it before implementation silos form.** A TUI-owned harness cannot satisfy the lifecycle invariant.
- **Prefer host-side integration over an LLM/integration sandbox.** Trusted host Git code should be the only merge/candidate/promotion authority.
- **Treat hook output as evidence, not self-issued proof.** The host validates schemas, recomputes hashes, classifies failures, and writes proof records.
- **Do not add a job catalog prematurely.** `scanTasks` is canonical history; a document may hold display metadata only.
- **Do not use task-scoped documents for historical plans/proofs.** They retire at task termination; use session documents and immutable audit entries.
- **A read-only Main mount is not necessarily safe.** Main may need a sanitized project view, not the main checkout with specs, `.env`, and `.git`.
- **Same-repo sparse checkout is a compatibility mode, not automatically the hardened default.** Decide whether both layouts are implemented in MVP or only represented in configuration.
- **“Pause,” “retry,” and “resume” are not free-form flags.** Define their exact Pi Durable abort/checkpoint semantics and fresh attempt/task side-effect fencing.
- **Resource claims cannot guarantee semantic independence.** They are conservative coordination metadata; integration and proof remain mandatory.
- **Automatic promotion is separate from fast-forward mechanics.** Even with fast-forward-only promotion, decide whether a human must authorize the final ref update.

## 3. Session sequence

Sessions are intentionally small. Complete them in order unless a brief explicitly says it can run in parallel; later sessions consume earlier plans and ADRs rather than reopening settled decisions.

| # | Session | Primary output | Depends on |
|---|---|---|---|
| 01 | [MVP boundary and domain contracts](sessions/01-mvp-and-domain.md) | Product scope, source-of-truth map, shared types, project configuration | 00 |
| 02 | [Durable state and task architecture](sessions/02-durable-state-and-tasks.md) | Task/phase/ownership model, documents, signals, retries and recovery | 01 |
| 03 | [Agents, Main, delegation, and context](sessions/03-agents-main-and-context.md) | Role/tool model, briefs/results, compaction and handoff design | 01–02 |
| 04 | [Sandbox runtime and ExecutionEnv](sessions/04-sandbox-runtime.md) | `sbx` manager, `pi-env` bridge, identity, network/secrets, lifecycle | 01–02 |
| 05 | [Workspaces, isolation, and Git capture](sessions/05-workspaces-and-git.md) | Stage mount layouts, protected-spec boundary, host Git capture | 01, 04 |
| 06 | [Project hooks, checks, and artifacts](sessions/06-hooks-checks-and-artifacts.md) | Versioned adapter contracts, check/verdict taxonomy, artifact store | 01, 04–05 |
| 07 | [RED and GREEN workflows](sessions/07-red-green-workflows.md) | Exact stage state machines, approvals, worker claims, rework | 02–06 |
| 08 | [Admission, reservations, and scheduling](sessions/08-admission-and-reservations.md) | Claim grammar, atomic grants, wait/wake, limits, reconciliation | 01–02, 07 |
| 09 | [Integration, PROVE, and promotion](sessions/09-integration-proof-and-promotion.md) | Candidate construction, proof pipeline/identity, ref promotion | 05–08 |
| 10 | [Harness service, API, and local security](sessions/10-service-api-and-security.md) | Service modules, versioned RPC/events, authn/authz, supervision | 02–09 |
| 11 | [TUI and operator experience](sessions/11-tui-and-operations.md) | Views, interactions, commands, diagnostics, accessibility/keybindings | 10 |
| 12 | [Verification fixture and delivery roadmap](sessions/12-verification-and-delivery.md) | End-to-end test matrix, fixture, release pins, phased implementation backlog | 01–11 |

Sessions 04 and 06 contain external contracts and should verify contested facts against installed packages rather than rely on memory. Session 12 consolidates implementation phases; it must not introduce unreviewed architecture.

## 4. Standard output from every planning session

Each session produces `docs/planning/plans/NN-<area>.md` containing:

1. **Agreed decisions and rationale**, with rejected alternatives and short ADRs for consequential choices.
2. **Concrete contracts:** TypeScript interfaces and/or JSON Schemas, state machines, API signatures, error models, persistence ownership, versioning, and examples where useful.
3. **Security and recovery analysis:** trust boundaries, replay/idempotency behavior, crash windows, cancellation, and cleanup.
4. **A step-by-step implementation plan**, split into phases small enough for one implementor session each. Every phase names:
   - objective and dependencies;
   - modules/files to create or change;
   - ordered implementation steps;
   - unit/integration/contract tests and observable acceptance criteria;
   - fixtures and documentation to update;
   - explicit non-goals and handoff artifacts for the next phase.
5. **Traceability** to the sketch acceptance criteria and invariants, plus unresolved questions assigned to an owner/session.

Avoid phases such as “implement sandbox support.” Prefer vertical, testable phases such as “implement and test deterministic sandbox identity reconciliation, with no task integration.”

## 5. Cross-session recommendations requiring confirmation

These are starting recommendations, **not accepted decisions**:

- Pin Pi packages exactly (research used 1.7.0); verify and pin the host `sbx` version with contract tests.
- Use a long-lived host service as the sole Pi Durable writer; TUI is a Unix-socket client with push events.
- Use `@earendil-works/pi-env` over one persistent `sbx exec -i` bridge per sandbox, with the daemon baked into a pinned toolchain image.
- Use a conversation-owned background FeatureJob with child stage tasks and task-owned conversations.
- Start with one harness/storage per project.
- Design both same-repo and separate-package specification layouts; decide how much of each is implemented in MVP.
- Admit conflict-free approved work automatically, retain manual mode, and require human decisions for conflicts/uncertainty.
- Require fast-forward-only promotion for MVP; separately decide whether promotion is manual or automatic.
- Default proof/integration failures to `NeedsHuman`; add bounded automatic GREEN rework only as explicit policy.
- Use local OS-user authentication plus explicit confirmation and audit records initially; strengthen if the threat model requires it.

## 6. Roadmap completion criteria

Planning is complete when every brief has a corresponding approved plan, all sketch questions are either answered or consciously deferred, contracts use consistent names and versions, and session 12 produces a dependency-ordered backlog in which every phase has independently checkable acceptance criteria. No security or proof invariant may be deferred silently for convenience.
