# Engine-native DIP — architecture design record

> **Archived — v1-era material.** This document describes the pre-v2 tree that was removed and no longer exists. It is superseded by [`AGENTS.md`](../../AGENTS.md) (the architecture contract) and [`docs/DESIGN_RECORD.md`](../DESIGN_RECORD.md) (the v2 design record). Keep it for history only; do not use it as a contract or as an API reference. Its own `Status: proposed. Not implemented.` line below is now false: the v2 design in [`DESIGN_RECORD.md`](../DESIGN_RECORD.md) was implemented instead, carrying forward only this document's platform/machine split (§3).

**Status:** proposed. Not implemented. The current tree does not follow this design
yet; `AGENTS.md` remains the arbiter until this design is adopted and the
contract is rewritten in the same change as the code and guards.

**Purpose:** the durable outcome of an architecture brainstorm. A fresh session
should be able to work from this file alone: the decision, the alternatives that
were rejected and why, the invariants, the guards, the future requirements it
must hold for, and the open questions still to settle.

**Trigger:** DIP applied fully — high-level policy must not depend on low-level
detail. The question that produced this design: *if pi-durable is treated as the
core and the domain orchestrator is a wrapper over it, can we have full DIP with
no state mirroring — all durable state stays the engine's sole responsibility?*

---

## 0. The decision in one paragraph

Adopt **engine-native DIP**: the durable engine's *programming model* (tasks,
documents, signals, parks, child tasks, commits) is treated as **platform** —
as stable as the language runtime, imported by the core freely — while the
engine's *machine* (storage, `Harness.open`, resume, registry installation) is
treated as a swappable **detail** behind a composition root. The domain
orchestrator is a thin wrapper over the platform, living in core. The only
state in the system is the engine's documents; domain types are projections
over them, never a second store. The genuinely volatile mechanisms — LLM
transport, git mechanics, argv checks, sandboxes/worktrees — remain classic
ports with adapters.

## 1. The problem being solved

The current central idea — *the workflow owns the lifecycle; everything else
performs one operation on behalf of the workflow* — is behaviorally half-right:
operations return results and the workflow interprets them (all phase writes
live in the workflow layer). But its source-code dependencies contradict DIP:

- The workflow imports concrete `operations/`, `git/`, `execution/` modules:
  control flow and source dependency both point downward.
- The workflow's contracts are declared by the low layers (`AgentRunner` and
  friends live in the execution module; the workflow imports its own port from
  its implementation).
- There is no composition root, so infrastructure became one by accident
  (`runtime/store/open.ts` wires the task registry and the agent runner — the
  known sanctioned cycle).
- Dependencies reach running code through an ambient process-global because
  durable task definitions are static.

DIP separates two things that are easy to confuse:

- **Runtime control flow** — the workflow calls an operation because it needs
  the work done. Unavoidable, fine.
- **Source-code dependency** — which module must be recompiled/read/understood
  when another changes. This is what must point inward, toward policy.

## 2. Alternatives considered and rejected

**A. Ports-per-module (classic hexagonal everywhere).** One port per operation,
one adapter each. Rejected: contracts with exactly one implementation and one
caller are ceremony — two files that change in lockstep plus a wiring site. DIP
is not about making import arrows pretty; it is about volatility and ownership.
(Also explicitly banned by the project's own anti-ceremony rules, which any
future contract should preserve in spirit.)

**B. Pure decide/effect fold (functional core, imperative shell).** The
lifecycle as a pure function `decide(state, event) → {state', effects,
suspend}`, with an interpreter executing effects and journaling results.
Engine-agnostic, deterministic, exhaustively testable over plain values — but
it **builds a second durable engine beside the durable engine**: an event
vocabulary, a transition fold, an interpreter, a journal, a replay function,
idempotency keys — all ours to write and test forever. That machinery is the
indirection we wanted to remove.

**C. Engine-native (chosen).** Merge the interpreter into the platform: write
the orchestrator as engine code. Replay is bought, not built. The two-state
worry dissolves at the root: the checkpoint documents are the only state.

## 3. The core move: platform vs. machine

DIP's real criterion is **volatility and ownership**, not literal purity. We
already accept platform dependencies (`Promise`, the event loop) without
guilt. Split pi-durable along that line:

| Half | Contents | Treated as |
|---|---|---|
| The durable **programming model** | `defineTask`, documents/checkpointing, signals, parks/sleeps, child tasks, `outcomes`, commits | **Platform.** The core imports it freely, like a stdlib. |
| The durable **machine** | `Harness.open`, storage adapters, SQLite, resume machinery, registry install | **Detail.** One adapter behind the composition root. The core may never name it. |

Justification: the ontology of a durable engine — *task, checkpoint, signal,
park, child* — is not an implementation detail of this product. espec **is** "a
durable, resumable, signal-driven hierarchy of work with human gates." When
platform semantics and domain semantics coincide 1:1, abstracting the platform
buys nothing and costs an interpreter.

## 4. The wrapper, precisely

The domain orchestrator wraps the engine and contains **exactly**:

1. **Typed documents** — doc families whose shapes are the domain (`Job`,
   `Plan`, `Proof`). Engine generics (`JsonValue`) stay at the edge; domain
   code reads domain types.
2. **Typed signal keys** — `specApproval`, `promoteRequest`, `stageRetry` as
   named, payload-typed keys, never free strings.
3. **The task tree** — the supervising job task, the RED/GREEN orchestrator
   child tasks, the agent-turn grandchildren. Supervision logic, phase
   transitions, parks: all here.
4. **The capability-call discipline** — task bodies may call only (a) the
   platform and (b) injected capability ports. Nothing else exists to call.

The wrapper must **not** contain a second state. Three invariants enforce that:

- **Single source of truth.** Engine documents are the only state. Domain
  types are *projections* — pure functions `doc → domain view` — never an
  independently stored aggregate. A domain type that cannot be traced to a doc
  family does not get to exist.
- **Writes only inside task commits.** The engine's atomicity is the domain's
  atomicity; there is no second persistence path to keep consistent.
- **The rehydration contract.** Anything outside documents is a *capability
  resource* (worktree, conversation, subprocess, sandbox). Checkpoints hold
  **ids, not handles**. Every resource must be recomputable or recoverable by
  its adapter; when it is not, the adapter raises a typed event (e.g.
  `SandboxLost`) and **the policy decides** — rebuild, retry, or park for a
  human. Resources belong to adapters; decisions about resources belong to the
  wrapper.

## 5. The zones

```
                 composition/   ── the only place concrete meets concrete:
                    │             engine machine, capability adapters, clients' entry
        ┌───────────┼─────────────┐
        ▼           ▼             ▼
   adapters/      core/          ui/
 (git, checks,  (the wrapper:   (projections
  agent-turn,    typed docs,     over documents;
  sandbox,       signals, task   TUI, CLI, main
  worktree +     tree, phase     conversation view)
  engine         transitions)
  machine)        │
        ▲         │ imports: own files + the durable
        └implements──  programming model (platform)
             ports/ ── capability contracts declared by core:
                       AgentTurnPort, ChecksPort, GitPort,
                       WorktreePort, SandboxPort
```

What happened to the port list (this is the payoff): in alternative B the
design needed `CheckpointPort`, `SignalPort`, `SpawnPort`, `ClockPort` —
**all four dissolve into the platform**. What remains are the genuinely
external, volatile, synchronous mechanisms. One deliberate exception:
**deadlines are data, not a port** — a park's deadline is a checkpoint field;
time enters the core only as events (`ParkExpired`).

Sketch of the shape (illustrative, not literal):

```ts
// core: the orchestrator IS engine code — no fold, no Effect algebra, no journal
export const RedConversation = defineTask({
  name: "espec.red-conv",
  // checkpoint: { phase: "plan"|"run"|"verify", conversationId, attempt, feedback[], budget }
  run: async (runtime, input) => {
    const worktree = await capabilities.worktree.acquire(input.sandboxId); // resource, by id
    let budget = input.maxTurns;
    while (budget-- > 0) {
      const turn = await runtime.child(AgentTurn, buildPrompt(input, state)); // durable child
      const report = await capabilities.checks.red(worktree);                 // capability
      if (report.passed) return { status: "settled", result: { oid: report.oid } };
      state.feedback.push(report.failures);                                  // journaled by commit
    }
    return { status: "failed", result: { reason: "budget exhausted" } };
  },
});
```

Engine-native is not the abandonment of DIP — it is DIP applied with a correct
inventory of what is volatile. LLM transport, git mechanics, and sandbox
implementations remain swappable behind ports; only the platform is taken as
given, and the platform is taken as given because its semantics are the
domain's own.

## 6. Future requirements this shape must hold for

- **Sandboxes / git worktrees.** A `WorktreePort`/`SandboxPort` capability
  pair. The orchestrator checkpoints a worktree *id*; the adapter owns paths,
  branches, cleanup, and the `SandboxLost` recovery path. Adding sandboxes
  touches one adapter and zero orchestrator-state design.
- **RED/GREEN orchestrator conversations with subagents and self-verification.**
  The requirement that most rewards engine-native: a conversation that must
  survive crashes, iterate turns, call checks, and accumulate feedback is
  *itself a durable task*, not a port call. Each orchestrator is a child task
  holding `conversationId`, `attempt`, `feedback[]`, `budget` in **its own**
  checkpoint document (one writer per doc family — no mirroring across
  levels); agent turns are grandchildren; the verification loop is the task's
  own `while` body calling `ChecksPort`. The hierarchy of durable tasks is the
  domain's own recursion.
- **Verification as a progress gate.** Cheap checks re-run on resume
  (idempotent, keyed by attempt); expensive verification can be promoted to a
  durable child task — a knob turned per step, not a redesign.
- **Main conversation, multiple clients.** Conversations and jobs are engine
  documents; clients are processes that submit typed signals and read
  projections. One writer process, many read-only viewers. Every future client
  (GUI, main conversation) is a new `ui/` surface over the same documents and
  keys; no client ever names the engine.

## 7. Guards — mechanical, source-scannable

1. `core/` may import `@earendil-works/pi-durable` (the DSL) but **never**
   `pi-durable/storage/*`, and never calls `Harness.open`. Platform yes,
   machine no — one allowlist rule.
2. Capability adapters import `core/` (to implement its ports) and their own
   externals — nothing else.
3. `composition/` is the sole importer of adapters and the sole opener of the
   machine.
4. **Sole writer per doc family.** This rule survived every design considered
   (workflow-imports-everything, selective ports, decide/effect fold,
   engine-native) — which is how we know it is load-bearing.
5. **The anti-mirror rule.** No domain aggregate type without a doc family
   behind it; domain types are declared as projections.

## 8. Costs and the exit condition (decision record)

**Accepted cost:** the orchestrator is written in the engine's idiom. Swapping
engines means re-expressing the task tree — bounded, because every durable
engine shares the same ontology (tasks, checkpoints, signals, children), so
the migration is mechanical re-expression, not domain redesign.

**The discipline that keeps the cost small:** the wrapper stays **thin**. If
the core finds itself using a wide slice of the engine's API surface, that is
the smell that platform and domain semantics are diverging.

**Exit trigger:** we treat the durable programming model as platform because
its semantics match the domain's semantics 1:1. If a future requirement forces
domain semantics the engine cannot express (speculative parallel branches with
partial commit; cross-engine portability), extract the decide/effect fold at
that boundary. The wrapper's thinness is what keeps that option open.

## 9. Relationship to the current tree (migration note)

The engine-native target is closer to the current codebase than alternatives
A or B: espec already discovered, empirically, that an agent turn must be a
durable child task, that the checkpoint document is the state, and that typed
signals are the human interface. A migration is a **tightening pass, not a
rebuild**:

- Make the platform/machine split a guard (today `runtime/store/open.ts` is
  the only opener — correct in spirit; move it behind a composition root and
  the sanctioned store↔job cycle dies).
- Declare domain types as explicit projections of doc families.
- Give the volatile mechanisms (git, checks, agent transport) capability ports
  owned by core, and move the ambient process-global's writing to the
  composition root (a closure-captured `createJobTasks(deps)` factory kills
  the service locator).
- Keep: sole-writer-per-doc-family, one-writer-many-viewers, results-not-
  phases from operations.

## 10. Open questions to settle in the working session

1. Prompt template placement: domain data in `core/` (they encode the method)
   vs. configuration (changeable without touching policy). Decide by who may
   change them without a code review.
2. Default granularity for verification: capability call (cheap, re-runs on
   resume) vs. durable child task (expensive, journaled). Set the default and
   the promotion rule.
3. Capability delivery inside durable tasks: closure-captured factory vs.
   context-carried values, given pi-durable's actual Context API.
4. Where read projections live (`ui/` importing only core model types) and how
   the read-only viewer opens beside the writer.
5. Whether the single-writer-process assumption survives multi-client (it
   should for now — signals + viewers cover the planned clients).
6. Zone naming: `core/`, `adapters/`, `ports/`, `ui/`, `composition/` vs.
   keeping workflow-flavored names.
7. How tests fake the engine: a test transport for the programming model, so
   core tests run without the machine.
8. Contract rewrite: `AGENTS.md` must move in the same change as the first
   code that crosses these new boundaries, with the guards of §7.
