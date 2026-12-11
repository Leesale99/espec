# Glossary

Every piece of jargon in this repo: one or two sentences, the exact code identifier, and the file it lives in.
Alphabetical within each section; `Not:` marks a lookalike a newcomer will confuse it with.

## Zones

- **Admission and machine zone** — `src/composition/`: session lock and storage open, registry assembly, `Harness.open`, the nine verbs, the job backends. Not: `src/workflow/`, which decides phases but never opens the machine.
- **Agent shape zone** — `src/context/`: prompt sections, role packs, tool audit wraps, and the `run_tests` tool.
- **Barrel** — a module directory's barrel (`src/state/index.ts`, `src/workflow/index.ts`), exporting exactly that module's public surface; another module imports only through it.
- **Downward-import rule** — imports flow `composition` → {state, workflow, context, ui boundary}, `workflow` → {state, context}, `context` → {state}. Not: an import between sibling zones or upward into `composition`.
- **Projection zone** — `src/ui/`: watches that render plain values from the zone's `boundary.ts`, holding no `Harness`, storage handle, watch, or controller method.
- **Vocabulary zone** — `src/state/`: the doc families, signals and key functions, entry tokens, and the `JobBackend` port.
- **Workflow zone** — `src/workflow/`: the durable task tree — supervisor, phase tasks, checks, promote.
- **Zone** — one of five layers with a fixed responsibility and a fixed set of allowed imports; the table and its guard live in `AGENTS.md` and `tests/guards/`.

## Documents

- **Committed document** — a doc-family member as a commit wrote it, read with `tx.doc` inside a commit or `harness.snapshot`/`runtime.snapshot` outside one.
- **Doc family** — a keyed, versioned, checkpointed document type declared with `defineDocFamily` (`PlanDoc`, `JobDoc`, `ProofDoc`) or `defineDoc` (`SandboxDoc`). `src/state/plan.ts`, `src/state/job.ts`, `src/state/proof.ts`, `src/state/sandbox.ts`
- **JobDoc** — kind `"espec.job"`, session-scoped family keyed by planId holding phase, gate receipts, frozen plan, park, runs, proof and promotion; sole writers `src/workflow/job.ts` with `src/workflow/phase-runs.ts` and `src/workflow/needs-human.ts`.
- **PlanDoc** — kind `"espec.plan"`, session-scoped family keyed by planId holding the validated plan, its `planDigest` and `jobTaskId`; sole writers the `commitPlan`/`amendPlan` verbs in `src/composition/controller.ts`.
- **Projection of committed documents** — the only form phase context takes: the `espec-plan` and `espec-job` sections rendering committed documents. `src/context/sections.ts`
- **ProofDoc** — kind `"espec.proof"`, session-scoped family keyed by planId holding per-check `CheckOutcome`s and the verdict; sole writer `src/workflow/prove.ts`.
- **SandboxDoc** — kind `"espec.sandbox"`, conversation-scoped, `history: "latest"`, `fork: "current"`, holding the `SandboxRef` a phase's tools may run in; written by the phase task that creates the conversation. `src/workflow/red.ts`, `src/workflow/green.ts`, `src/workflow/prove.ts`

## Verbs

The nine controller verbs (`src/composition/controller.ts`); `GATE_VERBS` (`src/state/entries.ts`) is the same list.

- **`abortJob`** — records the abort intent, cascade-aborts the job tree, waits for the settled task's outcome and runs one reconciliation pass; half of the abort pair.
- **Abort pair** — `abortJob` and `cancelPlan`: the one sanctioned intent-commit-then-effect sequence, because `harness.abortTask` cannot run inside a commit.
- **`amendPlan`** — re-validates and rewrites an admitted plan's content and restamps its digest in one commit; the next freeze reads what this wrote.
- **`approve`** — delivers `SpecApproval` on the spec gate's entry key carrying the digest of the plan read in that commit; the freeze itself commits in the supervisor's spec-gate handler.
- **`cancelPlan`** — the same abandonment as `abortJob`, for a backlog or parked plan, leaving `PlanDoc` readable.
- **`commitPlan`** — validates the plan, then in one commit writes `PlanDoc`, creates the `JobTask` (the one background anchor) and journals a `GateDecision`; resolves once the job sleeps in `plan-gate`.
- **Controller** — the `Controller` type: exactly the nine verbs, the whole client-facing surface of a machine. `src/composition/controller.ts`
- **`intervene`** — delivers `HumanIntervention` on the committed park round's human key.
- **`promote`** — delivers `PromoteRequest` on the promote gate's entry key.
- **`retry`** — delivers `RetryRequest` on the committed park round's retry key, re-running the named scope.
- **`start`** — delivers `StartRequest` on the plan key, waking the job out of `plan-gate`.

## Gates and parks

- **Gate** — a job checkpoint whose only exit is a typed signal delivered by a controller verb: `plan-gate`, `spec-gate`, `promote-gate`. `src/state/job.ts`
- **`gateAnswer`** — reads a woken gate's payload at the same address the sleep used; an absent or expired state throws, since a signals-only gate cannot expire. `src/workflow/needs-human.ts`
- **GateDecision** — the `espec.gate-decision` entry every verb appends: planId, verb, key, payload and the digest of the plan that commit saw. `src/state/entries.ts`
- **Gate key** — the address an entry sleeps on and a verb delivers under: `attemptSignalKey(planId, entry)` = `` `${planId}#${entry}` `` (`src/state/signals.ts`), with `planSignalKey(planId)` naming entry 1; `gateEntryKey` derives the next one from the committed receipt. `src/workflow/needs-human.ts`
- **Gate receipt** — `GateReceipt` (`{key, entry, at}`), noted by the phase that consumed the signal; `SpecApprovalReceipt` adds `approved`, `note` and the frozen plan. `src/state/job.ts`
- **`gateSleep`** — the one sanctioned gate sleep: commits `status: "sleeping"` with `signals: [token.key(key)]` and no `until`. `src/workflow/needs-human.ts` (the design doc's `gate-sleep` spelling is wrong; the code is camelCase)
- **`needs-human`** — the park phase in `JOB_PHASES`; a phase and not an outcome, because a park resumes a specific checkpoint. `src/state/job.ts`
- **Park** — a job waiting in `needs-human` for a human; as a verb, to enter that state. `src/workflow/needs-human.ts`
- **Parked checkpoint** — a sleeping task's `task.state.checkpoint`, `{phase, child?, feedback?}`, where a `child` means the phase already spawned its run. `src/workflow/job.ts`
- **`parkForHuman`** — the one sanctioned park: derives `round` inside the parking commit, writes `job.park` whole-field, and sleeps on `humanKey` and `retryKey`. `src/workflow/needs-human.ts`
- **Plan-gate** — the job's phase 0: sleeps on `StartRequest` at the plan key and advances to `red`. `src/workflow/job.ts`
- **Promote-gate** — sleeps on `PromoteRequest` and hands the job to the landing child in `promote`. `src/workflow/job.ts`
- **Signals-only** — the rule that a gate or park wakes only on a real typed signal; guard rule 9 enforces it.
- **Spec-gate** — sleeps on `SpecApproval`; approval freezes `JobDoc.approvedPlan` and advances to `green`, a disapproval parks with reason `disapproved`. `src/workflow/job.ts`
- **`until` prohibition** — no committed sleeping state carries a deadline and nothing schedules one (D26); a signals-carrying sleep exists only in `gateSleep`, `parkForHuman` and the phase answer waits.

## Signals

All five `espec.*` signals are `version: 1` in `src/state/signals.ts`; the two key functions there are the only place a gate key is built.

- **`humanKey`** — the intervention half of a park's address: `humanKey(planId, round)` derives from the plan key plus the round (the plan key at round 0, `attemptSignalKey(planId, round + 1)` after). `src/workflow/needs-human.ts`
- **`HumanIntervention`** — `espec.human-intervention`, payload `{instruction}`; the only way out of a `needs-human` park besides a retry.
- **`PromoteRequest`** — `espec.promote-request`, payload `{by}`; permission to run the one landing effect.
- **`retryKey`** — the retry half of a park's address: `retryKey(planId, round)` = `attemptSignalKey(planId, round + 1)`; the wake router tells the two halves apart by the signal a wake carries, not by the key. `src/workflow/needs-human.ts`
- **`RetryRequest`** — `espec.retry-request`, payload `{scope}` where scope ∈ `red | green | prove`; re-runs one phase.
- **`SpecApproval`** — `espec.spec-approval`, payload `{approved, note?, planDigest}`, the digest being required so a receipt names the bytes it froze.
- **`StartRequest`** — `espec.start-request`, payload `{by, at}`; opens the plan gate.
- **SubmissionSettled** — pi-durable's built-in signal a phase task's answer wait sleeps on, at `SubmissionSettled.key(attemptSignalKey(planId, attempt))`. `src/workflow/red.ts`, `src/workflow/green.ts`

## Tasks and phases

All seven task identifiers are `version: 1` with an identity `migrate`.

- **Attempt loop** — each phase task's `brief → prepare → prompt → answer` cycle: one attempt is one admitted prompt and the one answer it settles on.
- **Budget** — how many attempts a phase may spend before it settles `budget` and the supervisor parks: `RED_ATTEMPT_BUDGET = 2` (`src/workflow/red.ts`), `GREEN_ATTEMPT_BUDGET = 2` (`src/workflow/green.ts`).
- **CaptureTask** — `espec.check.capture`: RED's evidence check, for which the plan's capture command must fail. `src/workflow/checks/capture.ts`
- **CommandCheckTask** — `espec.check.command`: one plan-declared evidence command, passing on exit zero. `src/workflow/checks/command.ts`
- **Fork** — `tx.forkConversation` of the phase's own previous conversation at its latest entry, used for an intra-phase retry; `SandboxDoc.fork: "current"` keeps the workspace across it. Not: a fresh conversation.
- **Fresh owned conversation** — a phase attempt's new task-owned conversation created with `tx.createConversation`, then configured with the plan context extension and role pack. Not: a fork, and never the supervisor's history. `src/workflow/red.ts`, `src/workflow/green.ts`, `src/workflow/prove.ts`
- **GreenTask** — `espec.green`: implements the frozen approved plan in `/src`. `src/workflow/green.ts`
- **JobTask** — `espec.job`: the supervisor holding the gates, spawn/join decisions, parks and the terminal outcome. `src/workflow/job.ts`
- **Phase conversation** — the conversation one phase task owns and runs its attempts in; its id is recorded in `JobDoc.runs`. `src/state/job.ts`
- **Phase task** — a child of `JobTask` that owns a conversation and an attempt loop: `RedTask`, `GreenTask`, `ProveTask`.
- **PromoteTask** — `espec.promote`: the one external effect, memoized first-write-wins and verified read-only on every rerun. `src/workflow/promote.ts`
- **ProveTask** — `espec.prove`: no agent runs; it owns the check children and journals the verdict. `src/workflow/prove.ts`
- **RedTask** — `espec.red`: writes the failing tests that capture the plan in `/spec`. `src/workflow/red.ts`

## Checks and evidence

- **`allSettled`** — the join policy every waiting commit in `src/workflow/` uses; the engine's other policies are `failFast` and `any`, and neither is used for a wait here.
- **Audit wrap** — `auditWraps`/`auditTool`: wraps every role-pack tool so each call leaves exactly one `espec.tool-audit` entry. `src/context/audit.ts`
- **Capture command** — the plan's `capture.command`, run by RED's capture check; a plan without one fails closed. `src/state/plan.ts`
- **Conversation-owned check** — a check task created with `ownership: {kind: "conversation"}`, so its aborts cascade and its `runtime.env()` resolves the phase's `SandboxDoc`. `src/workflow/red.ts`, `src/workflow/prove.ts`
- **Evidence check** — a child task that runs an external command and journals a result a gate treats as evidence (D6); the definitions live in `src/workflow/checks/`.
- **`failFast`** — a plan-declared check mode that stops its group at the first failure; because the engine's `failFast` join is fault-scoped, PROVE short-circuits manually by journaling the rest of the group `skipped`. `src/workflow/prove.ts`
- **Journaled before gate read** — an evidence check's `CheckOutcome` commits to `ProofDoc` before the supervisor's join records `JobDoc.proof`, so no gate reads an unjournaled result.
- **Progress check** — a capability call a model may make for its own information, with nothing gated on it (D6); `src/context/run-tests.ts` is the only one.
- **`run_tests`** — the one progress-check tool: runs only the plan's capture command, takes no arguments, and declares `replay: "safe"`. `src/context/run-tests.ts`

## Durable mechanics

- **Commit** — one atomic engine transaction; every workflow write happens inside `runtime.commit(async (tx) => …)`, and external effects run between commits, never inside one.
- **Deterministic requestId** — the id a phase submission is admitted with, derived from plan and attempt (`espec.red:${planId}:${attempt}`, `espec.green:…`) and recorded in `JobDoc.runs`; the answer wait proves it before accepting a wake. `src/workflow/red.ts`, `src/workflow/green.ts`
- **Effect key** — the deterministic name an effect is memoized under: `checkKey(planId, check, attempt)` = `check:${planId}:${check}:${attempt}` (`src/workflow/checks/skeleton.ts`); PROMOTE uses the memo keys `promote.effect` and `promote.receipt` (`src/workflow/promote.ts`).
- **Effect sandwich** — intent commit → external effect → outcome commit, the shape every check and PROMOTE share. `src/workflow/checks/skeleton.ts`, `src/workflow/promote.ts`
- **`memo` / first-write-wins** — `runtime.memo(name, …)`: an absent read is `undefined`, and a write returns the durable winner, so a rerun sees the first write instead of overwriting it.
- **`migrate` / version bump** — `defineTask({version, migrate})`: every task starts at version 1 with an identity migration, and bumping a version is a contract change for every parked checkpoint of that task.
- **One background anchor** — `commitPlan`'s `tx.createTask(…, {background: true})` is the only `background: true` in `src/`; every other task creation is background-free. `src/composition/controller.ts`
- **Reconciliation** — `reconcile`: a read-only probe of each promoted plan's target that appends one entry per new divergence. Not: a repair — nothing is rewritten. `src/composition/reconcile.ts`
- **`ReconciliationEvent`** — the `espec.reconciliation-event` entry with `kind` ∈ `consistent | landed-unreceipted | target-diverged | unknown`, the observed heads, and `at`. `src/state/entries.ts`
- **`replay: "safe"`** — a tool declaration promising a re-run is harmless (`RunTests`); git-mutating tools stay unsafe by default. `src/context/run-tests.ts`

## Decisions and status

- **D-number** — `D1`–`D28` are the settled decisions in `docs/DECISION_LEDGER.md`; cite the number and its ledger entry, never a paraphrase.
- **R-number** — an acceptance-requirement id (`R-2.6`, `R-6.11`) inherited from the original P0–P10 build plan, which is no longer in the repo; the tests and `spec/` still cite the ids as stable labels.
- **Status** — D1–D6 are built; D22 (the TLA+ specs) and D23's port plus its git host backend are landed MVP scope; D27 and D28 are settled; D7–D21, D23's sandbox backends, D24, D25 and D26 are designed but unbuilt.

## Platform

- **Admission** — validating a plan and, in one commit, writing its `PlanDoc`, creating its `JobTask`, journaling `PlanEvent` and installing its registry context extension; a refused admission leaves zero writes.
- **`backend.verify`** — the read-only probe on the `JobBackend` port: worktree tip and `merge-base --is-ancestor` against the target, never a fix. `src/state/backend.ts`
- **Command queue** — `commandQueue`: one verb runs at a time in scheduling order, and the abort pair may `jump` the queue. `src/composition/command-queue.ts`
- **Env callback** — `sandboxEnv`: resolves a conversation's committed `SandboxDoc` through the backend, returning nothing so every tool and check fails closed when no workspace exists. `src/composition/environment.ts`
- **Git job backend** — the only `JobBackend` implementation and the only file in the tree that invokes git: git worktrees under the repository, `host` tier only. `src/composition/backend-git.ts`
- **`Harness`** — pi-durable's open machine: commits, tasks, signals, documents, watches, opened by `openEspec` in `src/composition/main.ts`.
- **`JobBackend`** — the port type (`prepareJob`, `envFor`, `land`, `verify`, `close`); `src/state/` owns the type, `src/composition/backend-git.ts` the git implementation. `src/state/backend.ts`
- **Live settings** — `createLiveSettings`: one mutable `HarnessSettings` value handed to `Harness.open` as a getter, so limits change without a reopen. `src/composition/settings.ts`
- **pi-durable** — `@earendil-works/pi-durable`, pinned at exact `1.8.0`: the durable engine this repo is written in.
- **pi-schema** — `@earendil-works/pi-schema`, pinned at exact `1.8.0`: the schema/validator library behind `PlanSeed`, the signal schemas and the entry validators.
- **Registry** — `createEspecRegistry`: process state — the seven task definitions, the two role packs and one context extension per admitted plan, rebuilt from root `PlanEvent` entries on open. `src/composition/registry.ts`
- **Root conversation** — the session conversation whose entries carry the `PlanEvent`s, gate decisions and reconciliation events; the transaction each verb's journal append commits in. `src/composition/main.ts`
- **Session lock** — the exclusive `proper-lockfile` lock on the session directory; a second opener gets `SessionLockedError`. `src/composition/session.ts`
- **TLA+ / `spec/`** — the two mechanism models checked by TLC via `pnpm tla`: `spec/Gates.tla`, `spec/Promote.tla`, `scripts/tlc.ts`. They model the machine, never the agents (D22).

## Not built (designed, post-MVP)

- **D7–D21 spec kits** — spec content as plan vocabulary, rule ids, the capture kit, boundary tiers, F2P/P2P baselines; designed in `docs/DECISION_LEDGER.md`, absent from `src/`.
- **D23 sandbox backends** — the `sbx`, `sbx-detached` and `remote` workspace tiers that `WORKSPACE_BACKENDS` (`src/state/plan.ts`) names and admission refuses.
- **D24 runner-mode / `PhaseReported`** — detached phase execution and the typed report signal it would park on.
- **D25 delegated (LLM) gates** — gate judgment by a model; every gate is human-only today.
- **D26 `expireJob`** — the post-MVP expiry verb; deadlines left the MVP, so `expireJob` does not exist in `src/`.
- **Z1–Z8 labels** — design-doc hardening-delta labels, not code identifiers; Z1 and Z3–Z8 are built and only Z2 (gate and park deadlines) is deferred (D26).
