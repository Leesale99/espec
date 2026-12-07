# espec — architecture contract for agents (v2)

Read this before changing `src/`. This file is the contract; `docs/DIP_ENGINE_NATIVE_V2.md` is the design record that produced it (decisions D1–D6 + the canonical inventory in its §6); `docs/research/pi-durable/` is the API reference — the design targets the **pi-durable 1.8.0 vocabulary**, not the blog's 1.0.0 vocabulary (see `docs/research/pi-durable/06-version-delta-v1-to-v1.8.md` before trusting any example or blog snippet). `docs/HANDOFF.md` orients a fresh session.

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
  RED  (RedTask)                 fresh conversation, role pack, attempt loop; capture check child task
approve                          SpecApproval signal → spec-gate wakes; JobDoc.approvedPlan receipt frozen
  GREEN (GreenTask)              fresh conversation, coding tools + audit wraps
  PROVE (ProveTask, no agent)    evidence check grandchildren in the worktree sandbox → ProofDoc
  Proof written                  passed → promote-gate; failed → needs-human park
promote                          PromoteRequest signal → PromoteTask (git effect, memo-keyed) → terminal
```

Every workflow verb is one atomic commit — except the recorded abort pair (`abortJob`/`cancelPlan`), which commits its intent entry and then calls `harness.abortTask` because 1.8.0 has no `tx.abortTask`; the engine's abort cascade is the outcome (design record §7(e), rule 8's effect sandwich). Every workflow-made submission carries a deterministic `requestId`. Every gate is a typed signal with a deterministic key.

## Zones

| Zone | Directory | Owns | May import |
|---|---|---|---|
| Admission & machine | `src/composition/` | session lock + storage open, registry assembly, `Harness.open`, the fixed verb set (controller), env callback, live settings | pi-durable (incl. storage and its `env` types), pi-schema, `node:*` builtins, `proper-lockfile`, state, workflow, context, ui boundary types |
| Vocabulary | `src/state/` | doc families, signal tokens, entry tokens — the typed truth | pi-durable DSL, pi-schema |
| Workflow | `src/workflow/` | the durable task tree: job, red, green, prove, checks/, promote | state, context, pi-durable DSL |
| Agent shape | `src/context/` | extensions, sections, role packs, audit wraps | state, pi-durable DSL |
| Projection | `src/ui/` | watches only: view source, dashboard | state types + composition boundary; never the engine |

Import direction is downward only: `composition` → {state, workflow, context, ui-boundary}; `workflow` → {state, context}; `context` → {state}. Nothing outside `composition` imports `pi-durable/storage/*` or calls `Harness.open`. No Harness objects cross into `ui` — plain values and controller methods only.

## Ownership rules the guards enforce

1. Only `composition/` opens storage, locks the session, and delivers signals or admits plans (`harness.signal`/`tx.signal`/`createTask` at admission appear nowhere else).
2. **Sole writer per doc family.** `PlanDoc` ← the commitPlan/amendPlan verbs; `JobDoc` ← `workflow/job.ts` and its in-zone helpers (`phase-runs.ts`, `needs-human.ts`); `ProofDoc` ← `workflow/prove.ts`; `SandboxDoc` ← the phase task creating the conversation.
3. Only `workflow/` defines tasks (names prefixed `espec.`); only `workflow/checks/` runs external verification commands. Two exceptions are sanctioned, and neither is verification authority: the `run_tests` tool (`context/run-tests.ts`) runs the plan's declared capture command as a `replay: "safe"` capability call (rule 4), and `PromoteTask` (`workflow/promote.ts`) runs its git command as the one sanctioned non-check external effect, memo-keyed against replay because it must execute in the worktree the phase conversation resolves (the effect key is written first-write-wins before the command, so a crash between effect and outcome cannot re-run the merge). All other external effects run between commits, never inside a commit callback.
4. Only `context/` defines tools, sections, and hooks. A tool declares `replay: "safe"` only if re-running is harmless; git-mutating and otherwise non-idempotent tools stay unsafe (default). Values that must survive a retry go in `memo()`.
5. **Evidence checks are child tasks; progress checks are capability calls** (design record D6). A check whose result is gate evidence must be journaled before the gate reads it. One engine constraint follows from 1.8.0: a child task must live in its owner's conversation, so a check that has to run in the phase workspace is journaled **in the phase conversation** (`ownership: { kind: "conversation" }`, `conversationId` = the phase conversation) rather than as an ownership-tree child of the phase task — its aborts still cascade (job → phase task → its conversation → its checks) and `runtime.env()` resolves the phase's `SandboxDoc` because the check runs there.
6. Phase context is a projection of committed documents, never inherited conversation history. Fresh owned conversation = instantiate a phase role; fork = branch an agent's own work (retries, alternates) — and `SandboxDoc.fork: "current"` keeps the workspace across such forks.
7. UIs are projections (watches/observers only), and gate actions are verbs; verbs are single commits — therefore no client ever needs anything but a verb.
8. Writes only inside commits; the effect sandwich is intent → effect → outcome, committed at each step.

## Files

- One file = one intent, responsibility, or use case. If the file needs a second heading, or its top comment needs an "and", it is two files.
- Every file starts with a top-level comment stating what it does, why it exists, and who depends on it. Write it for a reviewer who reads structure and intent, not lines.
- 500 lines is a hard ceiling the guards enforce — not a target. Split when coherence breaks, never merely for length, and never finer than one intent per file.
- A module needing several files becomes a directory with a barrel `index.ts` exporting exactly its public surface. Inside `src/`, import another module only through its barrel; module internals are private. (Tests may reach internals deliberately.)
- Naming: lowercase kebab-case noun phrases naming the use case (`workflow/red.ts`, `state/signals.ts`, `composition/controller.ts`), not the mechanism.

## Making changes

- Moving logic out of the workflow task tree (an operation deciding phases, a UI writing docs, context code creating tasks) is an architecture change, not a refactor. If a change must break a boundary, update this contract and the guards in the same change.
- A reviewer must be able to draw the flowchart of your change from the directory tree and the file comments alone. If it cannot be explained that way, the shape is wrong — reshape it before asking anyone to read the diff.
- Task definitions are versioned (`defineTask` version + `migrate`); bumping a task version is a contract change for every parked checkpoint of that task — account for parked jobs in the same change.

## Status

`src/` is scaffolded fresh from the v2 design record; the pre-v2 tree was discontinued and removed. Historical context: `docs/DIP_ENGINE_NATIVE.md` (the superseded v1 decision record — its platform/machine split survives in §3 of the v2 record) and `docs/MVP.md` (the original product spec).
