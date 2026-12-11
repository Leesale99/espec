# espec — architecture contract for agents (v2)

Read this before changing `src/`. This file is the contract; `docs/DESIGN_FROM_ZERO.md` is the authoritative target design, `docs/DECISION_LEDGER.md` the settled decisions D1–D28 (D7–D21 are designed but unbuilt; D22 and D23 — the TLA+ specs and the job backend port with its host backend — are MVP scope and landed; D23's sandbox backends, D24, D25, and D26 (the Z2 deadline removal) are post-MVP, designed and unbuilt; D27 (composition validation windows) and D28 (freeze-digest hardening) are settled), and `docs/research/pi-durable/` the API reference — the design targets the **pi-durable 1.8.0 vocabulary**: read `06-version-delta-v1-to-v1.8.md` (the delta) and the example corpus `07`–`09` (all 48 canonical examples) before trusting any snippet; the examples are not in `node_modules`, read them at `/Users/aleksrdvn/Projects/pi-v1.8.0/packages/durable/test/examples`; every term below is defined with its code identifier in `docs/GLOSSARY.md`. `docs/history/PLAN_FROM_ZERO.md` is the archived build record; the build order and orientation for a fresh session are this file plus `docs/DESIGN_FROM_ZERO.md`.

The guards (in `tests/`) read the sources and fail on violations — extend them with new rules, never weaken one without updating this file first. The guards must be implemented in the same change as the first code that crosses the boundaries below.

## The central idea

**The workflow is engine code.** The RED/GREEN/PROVE loop is expressed natively as pi-durable primitives: one supervisor task (`JobTask`) holding gates and spawn/join decisions; phase tasks (`RedTask`, `GreenTask`) owning fresh conversations; evidence check tasks; session doc families with explicit gate receipts; typed signals for every human decision. Everything else in the tree is exactly one of four things: **vocabulary** (the durable shapes), **agent shape** (extensions, sections, tools), **admission** (the fixed controller verb set), or **projection** (watch-based UIs).

Humans steer the workflow only through typed signals delivered by controller verbs — never through prose a model may treat as unforced suggestion. Agents get their context as sections rendering committed documents, never as inherited conversation history.

## The loop

```
commitPlan(planId, plan)          controller verb: one atomic commit — validate plan (pi-schema seed),
                                 PlanDoc[planId] + jobTaskId, plan entry, create JobTask parked in
                                 plan-gate, sleeping on StartRequest.key(planId)
start <planId>                   GateDecision entry + tx.signal → JobTask wakes
  RED  (RedTask)                 fresh conversation, role pack, attempt loop; capture check task (conversation-owned)
approve                          SpecApproval signal → spec-gate wakes; JobDoc.approvedPlan receipt frozen
  GREEN (GreenTask)              fresh conversation, coding tools + audit wraps
  PROVE (ProveTask, no agent)    evidence check tasks (conversation-owned) in the worktree sandbox → ProofDoc
  Proof written                  passed → promote-gate; failed → needs-human park
promote                          PromoteRequest signal → PromoteTask (landing effect via the job backend, memo-keyed) → terminal
```

Every workflow verb is one atomic commit — except the recorded abort pair (`abortJob`/`cancelPlan`), the one sanctioned exception: it commits its intent entry and then calls `harness.abortTask` (design record §4, D3; rule 8's effect sandwich). Every workflow-made submission carries a deterministic `requestId`. Every gate is a typed signal with a deterministic key.

## Zones

| Zone | Directory | Owns | May import |
|---|---|---|---|
| Admission & machine | `src/composition/` | session lock + storage open, registry assembly, `Harness.open`, the fixed verb set (controller), env callback, live settings, the job backend implementations (git only in `composition/backend-git.ts`) | pi-durable (incl. storage and its `env` types), pi-schema, `node:*` builtins, `proper-lockfile`, state, workflow, context, ui boundary types |
| Vocabulary | `src/state/` | doc families, signal tokens, entry tokens — the typed truth, the `JobBackend` port interface | pi-durable DSL, pi-schema |
| Workflow | `src/workflow/` | the durable task tree: job, red, green, prove, checks/, promote | state, context, pi-durable DSL |
| Agent shape | `src/context/` | extensions, sections, role packs, audit wraps | state, pi-durable DSL |
| Projection | `src/ui/` | watches only: view source, dashboard | state types + composition boundary types (plain values only); never the engine, never a controller method |

Import direction is downward only: `composition` → {state, workflow, context, ui-boundary}; `workflow` → {state, context}; `context` → {state}. Nothing outside `composition` imports `pi-durable/storage/*` or calls `Harness.open`. Nothing but plain values crosses into `ui`: no Harness object, no storage or watch handle, and no controller method (rule 7) — controller methods cross to clients, never to projections.

## Ownership rules the guards enforce

1. Only `composition/` opens storage, locks the session, and delivers signals or admits plans (`harness.signal`/`tx.signal`/`createTask` at admission appear nowhere else; the one admission creation is the background anchor, rule 11).
2. **Sole writer per doc family.** `PlanDoc` ← the commitPlan/amendPlan verbs; `JobDoc` ← `workflow/job.ts` and its in-zone helpers (`phase-runs.ts`, `needs-human.ts`); `ProofDoc` ← `workflow/prove.ts`; `SandboxDoc` ← the phase task creating the conversation. One sanctioned cross-family read exists: `workflow/job.ts` may read `PlanDoc` with `tx.doc` inside the commit that freezes `approvedPlan`, so the plan it freezes is the plan that commit saw.
3. Only `workflow/` defines tasks (names prefixed `espec.`); only `workflow/checks/` runs external verification commands. Two exceptions are sanctioned, and neither is verification authority: the `run_tests` tool (`context/run-tests.ts`) runs the plan's declared capture command as a `replay: "safe"` capability call (rule 4), and `PromoteTask` (`workflow/promote.ts`) calls the host-injected job backend's landing as the one sanctioned non-check external effect, memo-keyed (crash-safe by first-write-wins effect key — see design record inventory §5); the `JobBackend` interface is state vocabulary and git appears only in `composition/backend-git.ts` (D23). The one sanctioned read-only external probe outside `workflow/` is `composition/reconcile.ts` calling `backend.verify`; it runs no shell, no write, and no fix, and it is the sole `ReconciliationEvent` writer (design doc §8/§10). All other external effects run between commits, never inside a commit callback. `composition/plan-digest.ts` is the tree's one sha-256 implementation: the controller verbs are its only callers, and every `GateDecision` they write carries the digest of the plan read in that commit.
4. Only `context/` defines tools, sections, and hooks. A tool declares `replay: "safe"` only if re-running is harmless; git-mutating and otherwise non-idempotent tools stay unsafe (default). Values that must survive a retry go in `memo()`.
5. **Evidence checks are child tasks; progress checks are capability calls** (design record D6: mechanics and the manual `failFast` constraint). A check whose result is gate evidence must be journaled before the gate reads it. A check that has to run in the phase workspace is journaled **in the phase conversation** (`ownership: { kind: "conversation" }`, `conversationId` = the phase conversation); its aborts still cascade (job → phase task → its conversation → its checks) and `runtime.env()` resolves the phase's `SandboxDoc` because the check runs there.
6. Phase context is a projection of committed documents, never inherited conversation history. Fresh owned conversation = instantiate a phase role; fork = branch an agent's own work (retries, alternates) — and `SandboxDoc.fork: "current"` keeps the workspace across such forks.
7. UIs are projections (watches/observers only), and gate actions are verbs; verbs are single commits — therefore no client ever needs anything but a verb.
8. Writes only inside commits; the effect sandwich is intent → effect → outcome, committed at each step.
9. **Gates and parks are signals-only.** No committed sleeping state carries a deadline (`until`) and nothing schedules one; the only sanctioned `signals`-carrying sleeps are the park helpers (`gateSleep`/`parkForHuman`) and the phase answer sleeps on `SubmissionSettled`.
10. **Import direction and file shape.** Imports flow downward only per the zone table; another module is imported only through its barrel; every non-barrel `src/` file opens with a 1–2 sentence intent comment stating what it does, barrels (`index.ts`) have none or one line (brevity is review-owned, no guard counts sentences); one heading per file; 500 lines is a hard ceiling.
11. **The one background anchor.** `commitPlan`'s `createTask` of the job task is the only `background: true` in `src/`; every other task creation is background-free; `harness.abortTask` from the abort verbs still reaches it and cascades through the job tree.

## Files

- One file = one intent, responsibility, or use case. If the file needs a second heading, it is two files.
- Every non-barrel file starts with a 1–2 sentence top-level comment saying what it does (and, only if essential, why); barrels may have none or a single line. No inventories of dependents, no rationale essays.
- 500 lines is a hard ceiling the guards enforce — not a target. Split when coherence breaks, never merely for length, and never finer than one intent per file.
- A module needing several files becomes a directory with a barrel `index.ts` exporting exactly its public surface. Inside `src/`, import another module only through its barrel; module internals are private. (Tests may reach internals deliberately.)
- Naming: lowercase kebab-case noun phrases naming the use case (`workflow/red.ts`, `state/signals.ts`, `composition/controller.ts`), not the mechanism.

## Making changes

- Moving logic out of the workflow task tree (a controller verb deciding phases, a UI writing docs, context code creating tasks) is an architecture change, not a refactor. If a change must break a boundary, update this contract and the guards in the same change.
- A reviewer must be able to draw the flowchart of your change from the directory tree and the file comments alone. If it cannot be explained that way, the shape is wrong — reshape it before asking anyone to read the diff.
- Task definitions are versioned (`defineTask` version + `migrate`); bumping a task version is a contract change for every parked checkpoint of that task — account for parked jobs in the same change.
- The TLA+ mechanism specs (`spec/Gates.tla`, `spec/Promote.tla`, per ledger D22) model the machine's
  crash-critical interleavings — never the agents. A change to a modeled mechanism (the wake router, the park
  helpers, gate key derivation, promote recovery) changes its spec in the same change and runs TLC (`pnpm tla`,
  Java 11+; excluded from `pnpm test`); each spec was mutation-validated on introduction and a changed spec
  re-runs its broken-variant check. No guard asserts the lockstep — review owns it, exactly as review owns what
  the text proxies cannot see (design doc §10).

