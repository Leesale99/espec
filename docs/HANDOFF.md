# HANDOFF — orientation for a fresh session on espec v2

Read this first. It assumes you know nothing about this project's history.

## What this project is

**espec** is an executable-specification harness on pi-durable — the RED/GREEN/PROVE loop as durable engine code; humans steer through typed signals, agents get context as sections over committed documents. The product story and goal live in `docs/DESIGN_RECORD.md` §1.

```
commitPlan → start → RED (agent) → approve (spec gate) → GREEN (agent)
           → PROVE (no agent; mechanical) → Proof → promote (promotion gate)
```

## What just happened (sessions 1–4)

The v2 scaffold is **complete**. Sessions 1–2 produced the design; session 3 built and proved the tree.

1. Session 1 produced `docs/archive/DIP_ENGINE_NATIVE.md`: go engine-native (platform vs. machine split).
2. Session 2 researched pi-durable in depth (blog, package sources, all 31 test examples, the durable coding-agent experiment, the 1.0.0→1.8.0 API delta) and settled six architecture decisions, D1–D6, recorded in `docs/DESIGN_RECORD.md` §4, plus the design inventory in its §5. The old `src/` and `tests/` were removed; `AGENTS.md` was rewritten as the v2 contract.
3. Session 3 scaffolded all five zones in the planned order — state → supervisor → phase tasks/role packs/capture check → composition → UI → guards — and proved them: **32/32 tests**, the full loop end-to-end on a real git repository, a memo-idempotent promote across a real crash window, the abort cascade, close/reopen durability, and text-proxy guards over the zone boundaries (they are tripwires, not an AST pass: the alias evasions each rule documents are real limits, and AST enforcement is deferred). `prompts/` was deleted in the same session: `src/context/sections.ts` plus the role packs are the context builder that replaced it.
4. Fix wave P1 added the missing park exit (`controller.intervene`), gave the Harness and the controller one injected clock, made the spec gate read the plan inside the freezing commit, and pinned `run_tests` to the plan's declared capture command (no model-chosen command). **40/40 tests**.
5. Fix wave P4+P5 hardened the suite and the record: the UI's no-verb check now uses a controller that records *and refuses* every call; transient task waits attach their observation before the triggering signal and fail with a bounded diagnostic instead of hanging; the vacuous per-call-clock stamp assertion is gone; and new tests pin a diverged `main`, `cancelPlan` on the backlog, RED's unanswered attempt, admission/validation refusals, and duplicate same-gate signals. **52/52 tests**; the design-level amendments between the design prose and what shipped are folded into the design record (§3/§4/§5).
6. Retry/intervention routing replaced the `needs-human` sink. `needs-human` now routes a `retry` back into its scope and a human instruction back to the park's recorded `from` (a phase with `feedback`, a re-opened spec gate, or a re-checked promote handler); park rounds derive from the committed receipts inside the parking commit (the old literal round 0 re-slept on a dead key after one wake); gate receipts carry `entry`, so a re-opened gate sleeps on an entry-scoped key both the sleep and the verb derive; supervisor-level re-entries fork the phase's previous run (`forkOf`), seed the attempt counter (`startAttempt`), and grant a fresh internal budget. `JobTask`/`RedTask`/`GreenTask` are version 2 with real migrations; `JobDoc` gained only optional fields (`entry`, `from`, `retry`), so it stays version 1. **56/56 tests in 10 files**; the routing semantics, entry-scoped keys, and D2 feedback flow are folded into the design record (§3/§4/§5).
7. Session 4 (December 2026) was a design-only session: it settled the project-side half and recorded it as decisions D7–D21 in `docs/DESIGN_RECORD.md` §6 — the executable-specification integration (the `/spec` boundary, the CTRF evidence contract, the F2P/P2P baseline), the tiered workspace contract (T0/T1 core, sandbox backends behind one port, per-plan local/remote selection), and the remote tier (Durable Object control plane, git-branch work boundary, eager teardown). Nothing is built; the pinned facts the decisions rest on are §7.

Amendments the real 1.8.0 runtime forced are design record content now: conversation-owned checks and `PromoteTask`, the manual `failFast` sequencing, and the intent-entry abort pair in §3; D3's abort-pair shape and D6's fail-fast constraint in §4; the RED role-pack write/`edit` amendment, the `espec.check.command` task, and `PromoteTask`'s first-write-wins effect key in §5. The ownership-rule ones are in `AGENTS.md` rules 3 and 5. The audit-wrap `onYield` self-verification continuation is **deferred** (see "Deliberately deferred" below).

## What exists

### Zones (the contract's map, now real)

```
src/state/        Vocabulary — the durable shapes; imports only the pi-durable DSL and pi-schema
  plan.ts         PlanDoc + PlanSeed (validated content, planId → jobTaskId)
  job.ts          JobDoc (phase, gate receipts incl. entry and frozen approvedPlan, human/retry park receipts, runs, attempts, proof/promotion)
  proof.ts        ProofDoc (per-check outcomes, verdict)
  sandbox.ts      SandboxDoc (workspace ref, fork: "current")
  signals.ts      StartRequest / SpecApproval / PromoteRequest / RetryRequest / HumanIntervention + key derivation
  entries.ts      GateDecision / PlanEvent / ProofEvent / ToolAudit
  index.ts        zone barrel

src/workflow/     The durable task tree; imports state, context, the pi-durable DSL
  job.ts          JobTask supervisor: plan-gate → red → spec-gate → green → prove → promote-gate → promote
  phase-runs.ts   spawn/join helpers + PhaseRun bookkeeping, the fork point, and the failed-run conversation
  needs-human.ts  the park, round- and entry-scoped keys, parkForHuman, and the wake router
  red.ts          RedTask (v2): seeded/forked phase conversation, fresh-budget attempt loop, capture check
  green.ts        GreenTask (v2): seeded/forked phase conversation, audited coding, run_tests self-verification
  prove.ts        ProveTask (no agent): plan-declared command checks → ProofDoc verdict
  promote.ts      PromoteTask: the one external effect, memo-keyed across replay
  checks/         skeleton.ts (intent → effect → outcome), capture.ts (RED evidence), command.ts (PROVE evidence)
  index.ts        zone barrel

src/context/      Agent shape; imports state and the pi-durable DSL
  sections.ts     `espec-context`: `espec-plan` + `espec-job` rendered from committed docs by planId
  role-pack-red.ts / role-pack-green.ts   capability sets + audit wraps + the beforeTool boundary
  run-tests.ts    replay-safe progress check: always the plan's declared capture command, never a model argument
  audit.ts        wrapTool journaling + the beforeTool boundary hook
  index.ts        zone barrel

src/composition/  Admission & machine; the only importer of storage and the only `Harness.open`
  main.ts         openEspec: lock → SQLite → registry → Harness → root → controller
  session.ts      one directory, one exclusive lock, one storage
  registry.ts     task/extension registry; reinstalls every admitted plan's context on reopen
  controller.ts   the verb set (each one commit; the abort pair is the documented exception)
  environment.ts  SandboxDoc → ExecutionEnv, fail closed
  settings.ts     live-settings holder read at each use
  dashboard-source.ts   turns watches into the UI zone's plain snapshot/source
  index.ts        zone barrel

src/ui/           Projection only; never names the engine
  boundary.ts     plain snapshot/source types + the controller verb names
  dashboard.ts    pure deterministic renderer
  main.ts         currentDashboard / followDashboard
  index.ts        zone barrel
```

### Test suite map (`pnpm test`, 56 tests in 10 files)

- `tests/workflow-loop.test.ts` (3) — the supervisor loop on durable mechanics alone (parked sleeps, typed signal wakes, spawned children joined on journaled outcomes); a disapproved spec parking the job for a human; a duplicate same-gate signal settling as an idempotent no-op with one receipt and one advance.
- `tests/red-slice.test.ts` (4) — a fresh phase conversation rendered from the committed plan with its capture evidence journaled before the spec gate; an unanswered attempt terminating immediately instead of retrying; a wrong capture retrying in a fork of the phase's own conversation; an exhausted attempt budget parking.
- `tests/green-slice.test.ts` (3) — GREEN working from the frozen approved plan with audited coding tools into PROVE; an unanswered attempt retrying in a fork that keeps the same `SandboxDoc` workspace; an exhausted budget parking.
- `tests/prove-promote.test.ts` (7, real git and real commands) — proving with real commands in the worktree and promoting the branch into main; a diverged `main` failing promotion closed instead of force-merging; a failed proof parking with the journaled check outcomes; a crash between the promotion effect and its outcome commit never merging twice; an abort mid-effect leaving main unpromoted and the job aborted; `failFast` short-circuiting while `allSettled` evidence accumulates; a failed proof retried into a second PROVE attempt and promoted through the re-entered gate.
- `tests/composition.test.ts` (15) — the real controller and locked SQLite session: admission → RED → frozen approved plan; the env callback failing closed without a `SandboxDoc` ref; early/wrong-gate verbs refused; `cancelPlan` aborting an unstarted backlog job while the plan stays readable; an invalid plan rejected with no document or task; a duplicate `planId` and an unknown-plan gate verb refused cleanly; a retry routing into RED and re-entering the spec gate at entry two; an intervention routing a GREEN park back with `feedback`, forking the failed conversation, and the next park advancing one round; an intervention re-opening a spec gate and the second `approve` delivering on the entry-2 key; a retried RED spending a fresh budget, forking its failed run, and re-entering the spec gate at entry two; one injected clock stamping both the controller's decisions and the engine's receipts; a parked gate and its receipts surviving close/reopen; concurrent verbs serializing with an abort jumping the queue.
- `tests/spec-gate-freeze.test.ts` (2) — the real `spec-gate` handler freezes the plan its freezing commit read (an amendment landing at commit time wins, a stale out-of-commit read cannot), and refuses to freeze an uncommitted plan.
- `tests/run-tests.test.ts` (4) — `run_tests` has no `command` parameter, runs the plan's capture command, prefers the frozen approved plan over an amendment, and fails closed without a command, a plan, or a plan context.
- `tests/ui.test.ts` (2) — the dashboard rendering the whole loop while holding a controller that records and refuses every verb; follow re-rendering on a committed plan amendment.
- `tests/migration.test.ts` (1) — a real SQLite session seeded with a version-1 `espec.job` (a test-only stand-in that parks exactly as v1 did), reopened under v2: a legacy `needs-human` park routes through `retry`, a legacy `spec-gate` park still sleeps on the plan key (`entry` absent ⇒ 1) and `approve` delivers; both task records end at version 2.
- `tests/guards/architecture.test.ts` (15) — the AGENTS.md boundaries as named text assertions over `src/`: task definitions and names, migrate/version, doc-family writers, signal delivery, storage/Harness imports, per-zone import allowlists, file comments, the 500-line cap, and the one-heading rule.

### Driving a loop by hand

The verbs are the whole human interface; each is one atomic commit except the abort pair (intent entry + engine abort). A host opens the machine and calls them. **Verbs deliver, they do not settle**: a verb commits its signal (or admission/abort) and returns, so a driver waits for the supervisor to park at the next gate before delivering the next verb, and for the terminal receipt after the last one.

```ts
import { openEspec } from "./src/composition/index.ts";

const machine = await openEspec({ sessionDir, models, context, agent: { model } });
const { controller } = machine;

const jobId = await controller.commitPlan(planId, {
  summary: "Add a greeting helper and cover it with a test.",
  steps: [{ action: "Add greet(name) to src/greet.ts", files: ["src/greet.ts"] }],
  capture: { command: "pnpm test" },                                  // RED's evidence; omitted ⇒ RED fails closed
  prove: [{ name: "tests", command: "pnpm test", mode: "failFast" }], // PROVE's evidence; omitted ⇒ re-runs capture
  workspace: "/path/to/worktree",                                     // where the phase conversations run
});                                                                     // returns parked in plan-gate
await controller.start(planId);                                          // wake plan-gate; RED runs
await parked(machine, jobId, "spec-gate");                               // RED settled; the spec gate is waiting
await controller.approve(planId, { approved: true });                    // spec gate: freeze plan, spawn GREEN
await parked(machine, jobId, "promote-gate");                            // GREEN and PROVE settled
await controller.promote(planId);                                        // promote gate: fast-forward the checkout
await machine.harness.waitForTask(jobId, context);                       // terminal receipt; the verb only delivered

// Failure paths: controller.retry(planId, "red" | "green" | "prove") routes that phase back into the loop;
// controller.intervene(planId, instruction) routes the park's recorded phase (a phase re-runs with the
// instruction as feedback, a spec-gate park re-opens the gate, a promote park re-checks its prerequisites);
// controller.abortJob(planId) / controller.cancelPlan(planId) abort the job tree.
await machine.close();
```

`parked(machine, jobId, phase)` observes `machine.harness.observeTaskGraph(...)` until the supervisor sleeps in that phase; it is the tests' `parkedIn` helper, not a public API (a real host would use a watch).

A read-only client uses `createDashboardSource(machine)` with the `src/ui/` renderer (`currentDashboard` / `followDashboard`); it receives plain snapshots and verb *names*, never the Harness.

## Reading order

1. `AGENTS.md` — the v2 contract (zones, ownership rules, file rules).
2. `docs/DESIGN_RECORD.md` — the design record: what the project is (§1), decisions D1–D6 with rationale (§4), the design inventory (§5), the session-4 decisions D7–D21 (§6), and the December 2026 research basis (§7).
3. `docs/research/pi-durable/README.md` — the research index.
4. `docs/research/pi-durable/06-version-delta-v1-to-v1.8.md` — **the 1.8.0 API vocabulary. Non-negotiable before writing code.**
5. When stuck on a mechanism, consult the test examples at `/Users/aleksrdvn/Projects/durable-code-agent/packages/durable/test/examples/` (a local clone of the pi repo pinned at v1.0.0 — see the vocabulary traps below before copying anything) and the durable coding-agent at `packages/coding-agent/src/experimental/durable/` in the same clone.

## Pinned facts (do not re-derive)

- Build against the installed `@earendil-works/pi-durable@1.8.0`. **Vocabulary traps** (blog/examples are 1.0.0-era): tool idempotency is `replay: "safe"` (not `reply`), default `unsafe`; `watchEvents()` was removed — use `Conversation.watch(ctx, window?)` + `ConversationTranscript`; `viewState()`/`documentState()`/`taskGraph()` were removed — use `watchDoc()`/`watchTaskGraph()`/`observe*`; in-commit admission is `admit(tx, draft)`; tool schemas use pi-schema (`obj/str/num`), not TypeBox; `checkpointWhen` is required on every doc; `FileSystem.flushDir` is required; signals + parks are 1.6.0 (`defineSignal`, `harness.signal`, `tx.signal`, sleeping states, `SubmissionDraft.notify` → `SubmissionSettled`); `runtime.sleep()` was removed — commit `{ status: "sleeping", until?, signals? }` or `sleepUntil()`.
- Tests: faux provider ships in `@earendil-works/pi-ai` (`registerFauxProvider`); `MemoryStorage` in pi-durable's storage; examples 00–31 show the canonical patterns against MemoryStorage.
- Semantics that bite: external effects never run inside commit callbacks (intent → effect → outcome sandwich); hooks re-run after crashes, so hook decisions go in `memo()`; one process owns a storage at a time — clients attach to the owning process; a slow watch collapses to a full frame after 100 pending frames; `submit()` returns after durable admission, not settlement; a faulting task is blocked after `restartLimit` (5) restarts — this is why the supervisor/phase split exists (D2).

## Deliberately deferred (do not design now)

- Wire protocol / `--server` mode and the Cloudflare Durable Object shape — now *designed* but unbuilt: design record §6 D18 settles them as an HTTP adapter over the existing verb set, a Durable Object per job, and notifications as projections. D5's framing held — they are pure adapters over the verbs.
- Plan-drafting assistance (a plan-mode conversation as a future client of `commitPlan`).
- Abandoned-plan expiry.
- Compaction threshold policy values.
- Audit-wrap `onYield` self-verification continuations (new in session 3): `onYield` would let a `context/` hook keep a run going, but the stopping rule is the phase task's attempt budget — policy that lives in `workflow/`, which `context/` may not import. An unbudgeted continuation could outlive the phase budget; a budgeted one would cross the zone boundary. GREEN's loop stays the agent's own `run_tests` capability calls, bounded by the phase task, with PROVE as the authoritative gate.
- The `subagent` tool (design target in the design inventory §5: foreground, replay-safe, task-owned child, `requestId` dedupe) is not built.
- Per-stack infrastructure kits (`typescript-kit`, `go-kit`) are designed in design record §6 (D16/D17: living-dependency install model, composed check command, CTRF adapter) and unbuilt.

## Known follow-ups

- **ToolAudit full-body evidence — resolved by decision D12.** The audit entry's `arguments` collapse to `{path, sha, size}` (design record §6 D12), so evidence size stops growing with the suite RED writes. The implementation lands with the first milestone of the spec-infrastructure work.
- **Abort-past-mutation window.** An abort can land after PromoteTask's merge but before its outcome/receipt commit. A landed merge is never silently read as proof — only a *completed* PromoteTask mints a promotion receipt — but the target checkout can then be ahead of the job's durable outcome. A future human-check (or startup reconciliation) could surface that divergent state; today it is not surfaced.
- **TUI client on `pi-tui` not started.** `src/ui/` is the whole read-side surface (`currentDashboard` / `followDashboard`); `@earendil-works/pi-tui` is installed but nothing imports it. No CLI entrypoint exists either — the v1 `bin` field was removed with the old tree.

## Archive

The v1 tree is gone. What remains of it: `docs/archive/MVP.md` (original product spec — still the goal statement), `docs/archive/DIP_ENGINE_NATIVE.md` (superseded v1 decision record; its platform/machine split survives), and `docs/archive/IMPLEMENTATION_PLAN.md` / `docs/archive/DISTRIBUTION.md` (v1 planning artifacts, historical — their `prompts/` references describe a tree that no longer exists). `prompts/` (the v1 prompt templates: `red.md`, `green.md`, `plan.md`) was deleted in the v2 build session; `src/context/sections.ts` and the role packs are the context builder that replaced it.
