# HANDOFF — orientation for a fresh session on espec v2

Read this first. It assumes you know nothing about this project's history.

## What this project is

**espec** is an "Executable Specification" harness: mechanical boundaries around an agent loop that make the output predictable, deterministic, and provable. The move is from "enhance the agent with capabilities" to "build a system outside the agent loop and mechanically prove the output matches requirements." Rules are code, not markdown suggestions; tests run outside the implementer agent's reach.

The system has two parts: the workflow harness (this repo) and specifications in code. The loop:

```
commitPlan → start → RED (agent) → approve (spec gate) → GREEN (agent)
           → PROVE (no agent; mechanical) → Proof → promote (promotion gate)
```

The harness is built **natively on pi-durable** (`@earendil-works/pi-durable`): the workflow *is* durable task code — a supervisor `JobTask` holding gates and spawn/join decisions, phase tasks owning agent conversations, evidence check tasks, session doc families, and typed signals for every human gate. Humans steer only through signals; agents get context only as sections over committed documents.

## What just happened (previous sessions)

1. The v1 codebase (`src/` layers: domain/execution/operations/workflow/runtime) shipped an MVP but its architecture was unsatisfying — a wrapper orchestrator over the engine, ambient process-globals, a sanctioned import cycle.
2. Session 1 produced `docs/DIP_ENGINE_NATIVE.md`: go engine-native (platform vs. machine split).
3. Session 2 (the one that wrote this file) researched pi-durable in depth (blog, package sources, all 31 test examples, the durable coding-agent experiment, the 1.0.0→1.8.0 API delta) and settled six architecture decisions, D1–D6, recorded with rationale in `docs/DIP_ENGINE_NATIVE_V2.md` §4, plus a canonical inventory in its §6. The old `src/` and `tests/` were removed; `AGENTS.md` was rewritten as the v2 contract.

**The decisions, in one breath:** phase conversations are fresh and task-owned, context is projected from committed docs, forks are only for intra-phase retries (D1); a supervisor JobTask plus phase tasks, gates and spawn/join only in the supervisor (D2); the JobTask is created atomically by the `commitPlan` verb and every gate verb is one commit of evidence entry + signal (D3); state is session-scoped doc families with explicit gate receipts instead of as-of reconstruction (D4); local-first single-owner host, verbs are the only gate interface, wire protocol deferred (D5); evidence checks are child tasks, progress checks are capability calls (D6).

## Reading order

1. `AGENTS.md` — the v2 contract (zones, ownership rules, file rules).
2. `docs/DIP_ENGINE_NATIVE_V2.md` — the design record: decisions D1–D6 with rationale, the loop diagram, §6 canonical inventory (this is the build list).
3. `docs/research/pi-durable/README.md` — the research index.
4. `docs/research/pi-durable/06-version-delta-v1-to-v1.8.md` — **the 1.8.0 API vocabulary. Non-negotiable before writing code.**
5. When stuck on a mechanism, consult the test examples at `/Users/aleksrdvn/Projects/durable-code-agent/packages/durable/test/examples/` (a local clone of the pi repo pinned at v1.0.0 — see the vocabulary traps below before copying anything) and the durable coding-agent at `packages/coding-agent/src/experimental/durable/` in the same clone.

## Pinned facts (do not re-derive)

- Build against the installed `@earendil-works/pi-durable@1.8.0`. **Vocabulary traps** (blog/examples are 1.0.0-era): tool idempotency is `replay: "safe"` (not `reply`), default `unsafe`; `watchEvents()` was removed — use `Conversation.watch(ctx, window?)` + `ConversationTranscript`; `viewState()`/`documentState()`/`taskGraph()` were removed — use `watchDoc()`/`watchTaskGraph()`/`observe*`; in-commit admission is `admit(tx, draft)`; tool schemas use pi-schema (`obj/str/num`), not TypeBox; `checkpointWhen` is required on every doc; `FileSystem.flushDir` is required; signals + parks are 1.6.0 (`defineSignal`, `harness.signal`, `tx.signal`, sleeping states, `SubmissionDraft.notify` → `SubmissionSettled`); `runtime.sleep()` was removed — commit `{ status: "sleeping", until?, signals? }` or `sleepUntil()`.
- Tests: faux provider ships in `@earendil-works/pi-ai` (`registerFauxProvider`); `MemoryStorage` in pi-durable's storage; examples 00–31 show the canonical patterns against MemoryStorage.
- Semantics that bite: external effects never run inside commit callbacks (intent → effect → outcome sandwich); hooks re-run after crashes, so hook decisions go in `memo()`; one process owns a storage at a time — clients attach to the owning process; a slow watch collapses to a full frame after 100 pending frames; `submit()` returns after durable admission, not settlement; a faulting task is blocked after `restartLimit` (5) restarts — this is why the supervisor/phase split exists (D2).
- `package.json`, `tsconfig.json`, and `pnpm-workspace.yaml` still reference the removed v1 `src/`/`tests/` — reconcile them in the first scaffolding change.

## Suggested scaffold order

1. `src/state/` — the vocabulary: PlanDoc/JobDoc/ProofDoc/SandboxDoc families, signal tokens, entry tokens (inventory §6 of the design record). Pure definitions; compile immediately.
2. `src/workflow/job.ts` — the supervisor skeleton against faux models + `MemoryStorage`: plan-gate → red → spec-gate phases with stub phase tasks; prove the signal/park/wake loop end-to-end in a test before anything else exists. This is the load-bearing seam of the whole design.
3. Phase tasks + role packs + the RED capture check (`src/context/`, `src/workflow/checks/`).
4. `src/composition/` — session lock, registry, controller verb set, env callback (SandboxDoc lookup → ExecutionEnv, fail closed when absent).
5. `src/ui/` — the projection dashboard (watches only).
6. The guards, as tests, in the same changes that introduce each boundary crossing.

## Deliberately deferred (do not design now)

Wire protocol / `--server` mode (D5: pure adapter over the verbs, later); plan-drafting assistance (a plan-mode conversation as a future client of `commitPlan`); compaction threshold policy values; abandoned-plan expiry; retry-scope semantics detail; Cloudflare DO deployment.

## Archive

The v1 tree is gone. What remains of it: `docs/MVP.md` (original product spec — still the goal statement), `docs/DIP_ENGINE_NATIVE.md` (superseded v1 decision record; its platform/machine split survives), `prompts/` (v1 prompt templates — superseded by sections; delete when the v2 context builder lands), and `docs/IMPLEMENTATION_PLAN.md`/`docs/DISTRIBUTION.md` (v1 planning artifacts, historical).
