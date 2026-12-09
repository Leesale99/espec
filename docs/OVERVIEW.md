# espec — product overview

A high-level, non-authoritative tour of the product: what it is, the architecture at a glance, the user flow, and
what it does and does not claim. [`DESIGN_FROM_ZERO.md`](DESIGN_FROM_ZERO.md) is authoritative where this file is
imprecise; [`../AGENTS.md`](../AGENTS.md) is authoritative on ownership and file shape. This document exists so a
newcomer (or a fresh agent session) can orient in five minutes before reading the design.

## What it is

A **local, single-machine executable-specification harness**. You hand it a plan; a durable engine runs a
RED → GREEN → PROVE loop where agents propose but only *mechanical evidence* plus *human gates* advance the work.

The core bet: **the workflow itself is engine code, not a prompt.** The loop is a tree of durable tasks on
`@earendil-works/pi-durable@1.8.0`. If the process dies mid-run, the job resumes exactly where it was — parked on
the same typed signal, with receipts intact.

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

**Each phase conversation is 100% reconstructible from committed state**: sections render `PlanDoc`/`JobDoc` by
`planId` → same doc ⇒ same prompt. No transcript ever reaches the next phase.

## The user flow

What a session feels like:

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

**Nobody can skip a gate.** Each verb first checks (outside any commit) that the job is actually parked in the
phase it addresses — an early `approve` is a typed refusal with zero writes, not a latched signal authorising a
gate nobody saw.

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
  tests mean intent (human gates are the default and load-bearing; a human may explicitly delegate gates to an LLM
  judge per job, journaled with digest, always keeping race rights — delegation is recorded, never silent); that text
  guards are proofs (they are tripwires).

## Where the build stands

- `src/` **does not exist yet** — the v2 tree was removed (`tag v2-final`). Only docs and pinned dependencies are present.
- Build order: **P0** scaffold → **P1** state vocabulary → **P2** supervisor skeleton (gates/parks/deadlines, no
  model) → **P3** RED → **P4** GREEN → **P5** PROVE → **P6** PROMOTE + reconcile → **P7** composition root
  (lock/SQLite/verbs) → **P8** UI → **P9** guards → **P10** fault drills. Guards land *with* each phase that crosses
  a boundary, not at P9.
- Deferred by design: sandbox tiers, remote tier, TUI/CLI client, spec kits (CTRF/F2P), steering, compaction tuning.
