# espec — product overview

A high-level, non-authoritative tour: what it is, the architecture at a glance, the user flow, and what it does and
does not claim. [`DESIGN_FROM_ZERO.md`](DESIGN_FROM_ZERO.md) is authoritative where this file is imprecise;
[`../AGENTS.md`](../AGENTS.md) is authoritative on ownership and file shape. Five-minute orientation, nothing more.

## What it is

A **local, single-machine executable-specification harness**. You hand it a plan; a durable engine runs a
RED → GREEN → PROVE loop where agents propose but only *mechanical evidence* plus *human gates* advance the work.

The core bet: **the workflow itself is engine code, not a prompt.** The loop is a tree of durable tasks on
`@earendil-works/pi-durable@1.8.0`. If the process dies mid-run, the job resumes parked on the same typed signal,
receipts intact.

## The three actors

| Actor | Power | Cannot |
|---|---|---|
| **Human** | Only sends typed signals via 9 controller verbs (`start`, `approve`, `promote`, `retry`, `intervene`, `abortJob`, …) | Write prose that a model might treat as a suggestion, or touch docs |
| **Agents** (RED/GREEN) | Work in a fresh conversation seeded only from committed documents | Inherit history, choose verification commands, or reach the gate |
| **Engine** | Owns state, gates, evidence checks, landing | Run any external effect inside a commit callback |

## Architecture

```
        ┌──────────────────────── HUMAN / CLIENT ─────────────────────────┐
        │            (CLI, pi-tui, HTTP — all adapters later)             │
        └───────────────────────────┬─────────────────────────────────────┘
                                    │  typed verb  (never prose)
┌───────────────────────────────────▼─────────────────────────────────────┐
│  src/composition/   ADMISSION & MACHINE                                 │
│  session lock + SQLite · registry · Harness.open · controller (9 verbs) │
│  env callback · live settings · plan-digest · reconcile · backend-git   │
└───────┬───────────────────────────────────────────────┬─────────────────┘
        │ creates tasks / delivers signals              │ plain values only
┌───────▼──────────────────────────────┐   ┌────────────▼─────────────────┐
│ src/workflow/   DURABLE TASK TREE    │   │ src/ui/   PROJECTION         │
│ JobTask (supervisor, sole JobDoc     │   │ watches → plain snapshot     │
│ writer) ─┬─ RedTask                  │   │ dashboard (pure renderer)    │
│          ├─ GreenTask                │   │ reads only, writes never     │
│          ├─ ProveTask → checks/      │   └──────────────────────────────┘
│          └─ PromoteTask              │
└───────┬──────────────────────────────┘
        │ sections: committed docs → prompt
┌───────▼──────────────────────────────┐        ┌──────────────────────────┐
│ src/context/   AGENT SHAPE           │        │ src/state/   VOCABULARY  │
│ sections · role packs · run_tests    │◄───────┤ PlanDoc JobDoc ProofDoc  │
│ audit wraps (wrapTool / beforeTool)  │        │ SandboxDoc · signals ·   │
└──────────────────────────────────────┘        │ entries · JobBackend port│
                                                └──────────────────────────┘
        Import direction is DOWNWARD ONLY. Each zone is a barrel.
```

**Each phase conversation is reconstructible from committed state**: sections render `PlanDoc`/`JobDoc` by
`planId`, so same doc ⇒ same prompt. No transcript ever reaches the next phase.

## The user flow

```
 you: commitPlan(planId, plan)      ← the plan is validated & committed with its job task
        │                             job parks in "plan-gate", sleeping on StartRequest
 you: start(planId)                  ─┐
                                     │
   RED  ── fresh agent writes failing tests ── must FAIL (that failure is the evidence)
        │
   ┌────▼──────────────────────────────────────────┐
   │ GATE 1: spec-gate                             │◄── you: approve(planId, {approved})
   │ human reads the failing spec                  │    frozen: approvedPlan.planDigest
   └────┬──────────────────────────────────────────┘
        │
   GREEN ── fresh agent, coding tools + audit wraps, progress checks (self-verify)
        │
   PROVE ── no agent at all: evidence check tasks in the worktree
        │
   ┌────▼──────────────────────────────────────────┐
   │ proof passed? → promote-gate   │  failed? → needs-human park (reason:"failed")
   └────┬──────────────────────────────────────────┘        └──► retry / intervene
        │
   │ PROMOTE ── the ONE external effect: land the branch (memo-keyed,
        │      crash-safe by design: resume verifies instead of re-merging)
   terminal
```

**Nobody can skip a gate.** Each verb first checks (outside any commit) that the job is parked in the phase it
addresses — an early `approve` is a typed refusal with zero writes, not a latched signal for a gate nobody saw.

## The five durable notions

| Concept | Purpose |
|---|---|
| **Doc families** (`PlanDoc`, `JobDoc`, `ProofDoc`, `SandboxDoc`) | Typed truth. One sanctioned writer each. Gate receipts live on `JobDoc`. |
| **Signals** (5 typed) | The only way a human influences anything. Keys are *derived* (`attemptSignalKey(planId, n)`), never negotiated. |
| **Entries** (`GateDecision` + digest, `ToolAudit`, `ReconciliationEvent`) | Journal: audit can prove *which plan content* a decision acted on. |
| **Parks** | A sleeping task holds no process. Human gates can wait indefinitely — hibernation-safe. |
| **Effect sandwich** | intent → effect → outcome, each committed. External effects never inside a commit. |

## The guarantees it actually claims

- ✅ **Enforcement**: agents cannot authorise themselves; evidence runs outside their reach; gates are typed payloads.
- ✅ **Crash durability**: restart reloads parked jobs from committed intent; duplicate signals are `duplicate`,
  exactly one receipt and one advance.
- ✅ **Conflict-free landing by construction**: RED works in a `/spec`-scoped worktree, GREEN in a `/src`-scoped one;
  the union view is what PROVE inspects.
- ⚠️ **Not claimed**: that a dedicated RED agent outperforms one conversation (open architectural bet); that passing
  tests mean intent (human gates are load-bearing; a human may delegate them to an LLM judge per job, journaled with
  digest, keeping race rights — recorded, never silent); that text guards are proofs (they are tripwires).

## Where the build stands

The MVP is built. All five zones (`composition`, `state`, `workflow`, `context`, `ui`) exist and the loop runs end to
end: 45 source files, 20 test files, and the TLA+ mechanism specs in `spec/`.

- **Landed in MVP scope**: the loop, gates and parks, guards, fault drills, plus D22 (the TLA+ specs) and D23 (the
  `JobBackend` port with its host backend).
- **Designed but unbuilt (post-MVP)**: D24, D25, D26's expiry verb, and D23's sandbox backends.
- **Settled and implemented**: D27 (composition validation windows) and D28 (freeze-digest hardening).

[`history/PLAN_FROM_ZERO.md`](history/PLAN_FROM_ZERO.md) is the archived P0–P10 build record — history, not status.
