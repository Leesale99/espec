# espec — build plan from zero (local MVP)

> **Archived build record.** The build this plan describes is complete — P0–P10 all landed. It is kept for history
> and is no longer a status document; see `docs/OVERVIEW.md` for where the build stands.

This plan operationalizes `docs/DESIGN_FROM_ZERO.md` into eleven phases a builder can execute and a reviewer can
tick off. It builds the **local MVP only**: the RED/GREEN/PROVE loop as durable engine code on
`@earendil-works/pi-durable@1.8.0`, the session doc families and signal vocabulary, the controller verbs, the
watch-based dashboard, the architecture guards, and the fault drills. Spec kits, sandbox tiers, and the remote tier
are not here (see Out of scope).

**Precedence.** `docs/DESIGN_FROM_ZERO.md` is authoritative. Where this plan and the design doc could drift — names,
signal keys, commit contents, zone boundaries, park routing, digest, reconciliation — the design doc wins and this file
is corrected in the same change. `AGENTS.md` is authoritative on ownership and file shape. The v2 coverage bar is
the table at the end of this file (the v2 suite survives at tag `v2-final`, which a builder should consult only if a
row of that table needs more detail than this plan and `docs/DESIGN_FROM_ZERO.md` already give — not as a source to
reach for while building, since the rebuild is clean-room and v2 is history, not a pattern to copy), and
`docs/research/pi-durable/09-examples-32-47.md` is the recipe source.

## How to read a phase

- Every phase ends with a green `pnpm test` (`node --test`) **and** `pnpm typecheck`; no phase starts before its
  dependencies are green. Each phase is independently verifiable: its acceptance lists named tests that must pass
  without the next phase's code.
- Tests follow the v2 convention: `tests/*.test.ts`, a header comment stating what/why/depends-on, `node:test` and
  `node:assert/strict`, `BACKGROUND_CONTEXT`, a scripted faux model, and observation through the Harness
  (`observeTaskGraph`, `snapshot`, `entries`) rather than sleeps. Helpers live in `tests/helpers/` and are
  deliberately reachable by tests only.
- The TLA+ mechanism specs (D22) change in the same change as the mechanism they model; TLC (`pnpm tla`, Java 11+)
  is not part of a phase's exit bar — it is the spec's own verification, run where a JDK exists.
- **Guard timing (deviates from a single Phase-9 guard drop; forced by AGENTS.md).** AGENTS.md requires the guard
  for a boundary in the same change as the first code that crosses it. So each phase adds its assertion(s) to
  `tests/guards/architecture.test.ts`; Phase 9 completes the suite (import allowlists, comments, line ceiling,
  one-heading proxy, the new rules, two of them AST-based) and settles the contract text. Sequencing only; the design
  is unchanged.
- **Task-version sequencing.** Phases 2–6 refine the bodies of the v1 phase tasks (an immediately-terminal stub in
  Phase 2, the real phase later). No store predates the release, so no released checkpoint is reinterpreted; the
  version discipline is exercised for real by the seeded-store upgrade drill in Phase 10. After release, the AGENTS
  rule applies: a bump is a contract change for every parked checkpoint.
- Dependency order: `P0 → P1 → P2 → P3 → P4 → P5 → P6 → P7 → P8 → P9 → P10`. P6 builds `reconcile.ts` against a
  hand-made Harness and real git; P7 wires it into the open order and the abort verbs.

---

## Phase 0 — scaffold and pins

**Goal.** Stand up the repository skeleton and the shared test primitives so every later phase is verifiable on the
real 1.8.0 surfaces. No production behavior: five empty zone barrels with intent comments, exact dependency pins,
and one durable smoke test that proves a session opens, answers, and closes.

**Files** (all scaffold; no production code yet).
- `src/state/index.ts`, `src/workflow/index.ts`, `src/context/index.ts`, `src/composition/index.ts`, `src/ui/index.ts` — empty barrels, each with the zone intent comment AGENTS.md requires.
- `package.json` — five exact pins, `test`/`typecheck` scripts.
- `tsconfig.json` — the v2 compiler contract.
- `tests/helpers/faux.ts`, `tests/helpers/harness.ts`, `tests/helpers/clock.ts`, `tests/helpers/graph.ts` — test primitives.
- `tests/smoke.test.ts`, `tests/pins.test.ts` — the two exit tests.

**Requirements.**
- **R-0.1** `package.json` declares `"@earendil-works/chord"`, `"@earendil-works/pi-ai"`, `"@earendil-works/pi-durable"`, `"@earendil-works/pi-schema"`, `"@earendil-works/pi-tui"` at exactly `"1.8.0"` (no `^`, `~`, `latest`), plus an exact `proper-lockfile` version; `test` is `node --test`; `typescript` and `@types/node` are devDependencies (`typescript` is also the compiler API the Phase-9 AST guard runs on).
- **R-0.2** `tsconfig.json` sets `module`/`moduleResolution` `NodeNext`, `target`/`lib` `ES2023`, `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `rewriteRelativeImportExtensions`, `rootDir: "src"`, `noEmitOnError`.
- **R-0.3** `tests/helpers/faux.ts` exports `fauxModel(steps)` built on `fauxProvider()` from the `@earendil-works/pi-ai` root (the 1.8.0 factory the v2 suites use; `registerFauxProvider` exists only on the compat entry and is not used) and returns `{ models, model, faux }` with the model ref `{ provider: "faux", modelId: "faux-1" }`.
- **R-0.4** `tests/helpers/harness.ts` exports `openMemory({ registry, env, now })` over `MemoryStorage` and `openSqlite(dir, opts)` over `openNodeSqliteStorage(join(dir, "session.sqlite"))` from `pi-durable/storage/*`; both `resume()` and return a `close()` that awaits `harness.close()`.
- **R-0.5** `tests/helpers/clock.ts` exports `createClock(start)` with `now()`, `advance(ms)`, `at(ms)`; the same instance is passed as `HarnessOptions.now` and to whatever stamps receipts, so one clock governs engine and host.
- **R-0.6** `tests/helpers/graph.ts` exports `parkedIn(harness, taskId, phase)` (observeTaskGraph, observation attached before any signal, bounded diagnostic timeout instead of a hang) and `settled(harness, taskId)`.
- **R-0.7** Every file created in this phase opens with a ≥2-line intent comment naming its dependents; no barrel exports a symbol its zone does not own.

**Acceptance.**
- `tests/pins.test.ts` — given `package.json` and `pnpm-lock.yaml`, when read, then the five `@earendil-works/*` deps equal `1.8.0` and the lockfile resolves one version each; a range char fails the test.
- `tests/smoke.test.ts` — given a MemoryStorage harness with an empty registry, when the root conversation is created and a one-line input is submitted, then the submission settles `done` with the faux text and `close()` leaves no pending task.
- `pnpm typecheck` passes.

**Exit.** `pnpm test` green; `pnpm typecheck` green. No guard assertion yet (no boundary crossed).
**Depends on.** Nothing.

---

## Phase 1 — state vocabulary

**Goal.** Express every durable shape before any task exists: four doc families, the plan seed schema, five signal
tokens with derived keys, and the five entry tokens. Pure vocabulary — no task, no writer, no clock.

**Files.**
- `src/state/plan.ts` — `PlanDoc` (`espec.plan`, session family, key `planId`) + `PlanSeed` (pi-schema) + the uncommitted-plan sentinel.
- `src/state/job.ts` — `JobDoc` (`espec.job`): phase, gate receipts, park receipt, runs, attempts, proof/promotion receipts.
- `src/state/proof.ts` — `ProofDoc` (`espec.proof`): per-check outcomes per attempt, verdict, `at`.
- `src/state/sandbox.ts` — `SandboxDoc` (`espec.sandbox`, conversation scope, `latest`, `fork: "current"`).
- `src/state/signals.ts` — `StartRequest`, `SpecApproval`, `PromoteRequest`, `RetryRequest`, `HumanIntervention`, `planSignalKey`, `attemptSignalKey`.
- `src/state/entries.ts` — `GateDecision`, `PlanEvent`, `ProofEvent`, `ToolAudit`, `ReconciliationEvent`.
- `src/state/index.ts` — the zone barrel.

**Requirements.**
- **R-1.1** The four families declare exactly the design doc §5 kind/scope/key: `PlanDoc`/`JobDoc`/`ProofDoc` are session families keyed by `planId`; `SandboxDoc` is conversation-scoped with `latest` and `fork: "current"`.
- **R-1.2** Every family declares `checkpointWhen`; the test asserts presence on all four and that each returns a boolean for a sample value (the predicate is pure — no reads, no clock).
- **R-1.3** `PlanSeed` validates `PlanContent`: required non-empty `summary`; ≥1 step, each with `action` (and optional `files`); optional `capture` whose `command` is non-empty when present (omitted ⇒ RED fails closed); optional `prove[]` entries with `name`, non-empty `command`, and `mode` ∈ `failFast` | `allSettled` (default `allSettled`; omitted suite ⇒ PROVE re-runs capture); optional `workspace { backend?: "host", target }` — the backend selection frozen into the `JobTask` input at admission (default `host`; the sandbox backends are post-MVP vocabulary the seed accepts but the MVP refuses), `target` names the landing target, and the job branch is derived deterministically from `planId`; omitted ⇒ the host backend fails closed at landing and the env callback resolves nothing; unknown fields rejected. `PlanContent` is exported from this module.
- **R-1.4** `planSignalKey(planId)` and `attemptSignalKey(planId, n)` are pure (same inputs ⇒ same key; no clock, no randomness), contain the planId, distinguish distinct planIds and distinct `n`, and satisfy `attemptSignalKey(planId, 1) === planSignalKey(planId)`. No other file in `src/` concatenates a gate key.
- **R-1.5** The five signals declare `espec.*` names, `version: 1`, and payloads exactly as §5: `StartRequest {by, at}`; `SpecApproval {approved, note?, planDigest}` (**`planDigest` required**); `PromoteRequest {by}`; `RetryRequest {scope: "red" | "green" | "prove"}`; `HumanIntervention {instruction}`.
- **R-1.6** Entries: `GateDecision` requires `planId`, `verb` (the nine verb names), `key`, `payload`, `planDigest`; `ReconciliationEvent` requires `planId`, `kind` ∈ `consistent | landed-unreceipted | target-diverged | unknown`, `targetHead`, optional `receiptTip`/`sourceTip`, `at`; `ToolAudit` carries tool name, verbatim arguments, outcome, `at`.
- **R-1.7** `JobDoc` types fixes the receipt shapes: gate receipt `{ key, entry, at, approved?, approvedPlan? }` with `approvedPlan.planDigest` required on a freeze; park receipt `{ round, from, reason }` with `reason` ∈ `failed | budget | disapproved | promote-unsatisfied`; `runs[]` entries carry `phase`, `attempt`, `conversationId?`, `requestId?`, `startedAt`; attempts are per phase.

**Acceptance** (`tests/state.test.ts`).
- given one planId, when `planSignalKey` is called twice, then equal; when `attemptSignalKey(p, 1)` then equals the plan key; `attemptSignalKey(p, 2)` differs; two planIds differ.
- given seeds missing `capture.command`, carrying an unknown key, or with empty `steps`, when validated, then each is rejected with the failing path; given `PLAN`, when validated and re-read, then it round-trips.
- given each family, when read, then `checkpointWhen` is present and boolean-valued.
- given `GateDecision`/`ReconciliationEvent` values missing their required fields (including `planDigest`, `kind`), when parsed, then rejected.
- given the state barrel, when scanned, then no file imports another zone or `pi-durable/storage`.

**Exit.** `pnpm test` green; guard rule 10's state import allowlist assertion lands here.
**Depends on.** Phase 0.

---

## Phase 2 — workflow skeleton, no model

**Goal.** The supervisor exists on durable mechanics alone: gates sleeping on typed signals, spawn/join with one
atomic create-and-wait commit, the `needs-human` park and its wake router, and the check skeleton.
Phase tasks are spawnable v1 stubs that settle immediately; tests drive signals directly because the controller does
not exist yet.

**Files.**
- `src/workflow/job.ts` — `JobTask` v1: `plan-gate → red → spec-gate → green → prove → promote-gate → promote → terminal | needs-human`; sole `JobDoc` writer.
- `src/workflow/phase-runs.ts` — `spawnPhase`/`joinPhase`, `PhaseRun` registration, the fork point, failed-run record.
- `src/workflow/needs-human.ts` — `gateSleep`, `parkForHuman`, `gateEntryKey`, `nextEntry`, `humanKey`, `retryKey`, the wake router.
- `src/workflow/red.ts`, `green.ts`, `prove.ts`, `promote.ts` — v1 definitions with typed, immediately-terminal stub bodies.
- `src/workflow/checks/skeleton.ts` — intent → effect → outcome sandwich, memoized effect key, streamed output counter.
- `src/workflow/checks/index.ts`, `src/workflow/index.ts` — barrels.
- `tests/helpers/plan.ts` — the test-local `commitPlan` commit the controller will own in Phase 7 (documented as test-only, mirrors v2).
- `spec/Gates.tla`, `spec/Gates.cfg` — the gate-machine mechanism spec (D22): gate sleep on derived keys,
  duplicate delivery, re-opened-gate entry counting, the needs-human park, `CrashAndRestart`.
- `scripts/tlc.ts` — `pnpm tla`: one TLC run per `spec/*.cfg` (Java 11+, `tla2tools.jar` at `$TLA2TOOLS` or
  `.tla/`); excluded from `pnpm test`.
  Toolchain: JDK 11+ (`brew install openjdk@21`, `export PATH="/opt/homebrew/opt/openjdk@21/bin:$PATH"` — needed only
  for invoking TLC by hand, since `scripts/tlc.ts` discovers the Homebrew and macOS system JDKs itself), then
  `mkdir -p .tla && curl -fL -o .tla/tla2tools.jar https://github.com/tlaplus/tlaplus/releases/latest/download/tla2tools.jar` (v1.8.0; `.tla/` gitignored).

**Requirements.**
- **R-2.1** `JobTask` declares `version: 1`, `initial: () => ({ phase: "plan-gate" })`, and exactly the eight checkpoint phases (`plan-gate`, `red`, `spec-gate`, `green`, `prove`, `promote-gate`, `promote`, `needs-human`); `terminal` is an outcome, not a phase. Every gate sleep and every park commits through `gateSleep`/`parkForHuman`; the one other sanctioned `signals`-carrying sleep is a phase task's answer wait on `SubmissionSettled` (RED's lands in Phase 3, GREEN's in Phase 4), and no other workflow sleeping state carries `signals` (guard rule 9).
- **R-2.2** Gate keys come from committed receipts: a first gate entry sleeps on `planSignalKey(planId)`; a re-opened gate sleeps on `attemptSignalKey(planId, entry)` with `entry = nextEntry(receipt)`; the sleep and the answering verb compute the key with the same helper (`gateEntryKey`), so they cannot disagree.
- **R-2.3** `spawnPhase` creates the child, registers the `PhaseRun`, and commits `{ status: "waiting", on: [child], policy: "allSettled" }` in **one** commit; `joinPhase` reads `runtime.outcomes()` and records the run's receipt and next phase in the advancing commit. A rerun after a crash cannot create a second child.
- **R-2.4** `parkForHuman(runtime, planId, from, ctx, receipt?)` derives `round` from the committed receipts inside the parking commit (never passed in), writes `job.park = { round, from, reason }` whole-field (never `??=`), and sleeps on `humanKey(planId, round)` and `retryKey(planId, round)`.
- **R-2.5** Parks and gates are signals-only: no `until` is ever committed (Z2 deferred, D26); a gate sleep or a park sleeps on its derived signal keys only, and `harness.wake(taskId)` reports inactive with no `at` for every parked task.
- **R-2.6** Wake routing routes by the wake's signal (`task.state.wake.signal`), never by re-reading both keys: a `RetryRequest` wake routes to `routedCheckpoint(scope)` and spends the next attempt; a `HumanIntervention` wake routes to the park's `from`; anything else at a park fails closed. A re-opened gate takes `entry + 1`.
- **R-2.7** The check skeleton exposes `commandCheck({ key, input, probe })`: the intent commit stores the effect key, the effect runs only after the intent commit returns, and the outcome commit stores `{ passed, exit, outputRef? }`; the key is a pure function of `(planId, checkName, attempt)`.
- **R-2.8** `JobDoc` is written only by `job.ts` and its in-zone helpers (`phase-runs.ts`, `needs-human.ts`) — guard rule 2's assertion for this family lands here.
- **R-2.9** `background: true` appears exactly once in the system — the controller's `commitPlan` `createTask` of `espec.job` (R-7.2), the sanctioned anchor detaching the job tree from the root conversation's lifecycle; no phase, check, or any other creation is background (the engine forbids background children outright, and conversation-owned checks must cascade). Guard rule 11 asserts exactly that shape.
- **R-2.10** `spec/Gates.tla` (D22) models the gate machine — committed receipts, the entry counter, the park
  round; delivery, the approved/disapproved gate advance, the disapproval park, retry/human routing, and
  `CrashAndRestart` as actions — with invariants one-receipt-per-key, entry monotonicity, no second wake from a
  consumed signal, no routing without evidence, and liveness for an admitted decision. The header names its
  unmodelled parts and the code methods it mirrors; the spec is mutation-validated on introduction (a broken
  variant must fail TLC). TLC is not part of `pnpm test`.

**Acceptance** (`tests/workflow-loop.test.ts`, `tests/parks.test.ts`, `tests/checks.test.ts`).
- given a hand-admitted plan, when `StartRequest` is delivered on the plan key, then RED is spawned and joined on its journaled outcome and the spec gate sleeps on the same key.
- given a job parked at the spec gate, when the same `SpecApproval` is delivered twice on the same key, then the first advances once and the second is an idempotent no-op with one receipt.
- given a disapproving `SpecApproval`, when the gate wakes, then no GREEN is spawned, `JobDoc.park.reason = "disapproved"`, and the job sleeps on `humanKey(planId, 0)`.
- given that park, when `RetryRequest { scope: "red" }` is delivered on `retryKey(planId, 0)`, then RED re-runs and the spec gate sleeps on `attemptSignalKey(planId, 2)`.
- given any parked gate or park, when observed, then its sleeping state carries `signals` and no `until`, and `harness.wake(taskId)` is inactive with no `at`.
- given both a retry and an intervention delivered on the park's two keys before a single wake, then the wake consumes the human key (first listed) and the router routes the intervention to `park.from` — the retry's scope does not route.
- given the skeleton key for one attempt, when derived twice, then equal; another attempt differs.
- given the Gates spec, when TLC runs (`pnpm tla`), then every `spec/*.cfg` reports ok; given the deliberately
  broken variant, then TLC fails.

**Exit.** `pnpm test` green. Guard assertions for rules 3 (task definitions, `espec.` names, `version` + `migrate`, and no external command outside `checks/` and the two sanctioned sites), 2 (JobDoc writers), 9 (park helpers), and 11 (exactly one `background: true`, the `espec.job` anchor) land in this phase. The Gates spec's TLC run reports ok (Java 11+; not part of `pnpm test`).
**Depends on.** Phase 1.

---

## Phase 3 — RED slice

**Goal.** RED becomes real: a fresh task-owned conversation configured with the plan sections and the RED role pack,
a deterministic `requestId` + `notify` admission that sleeps on `SubmissionSettled`, and the capture check spawned
conversation-owned in that conversation. The attempt budget and the fork-on-retry rule live in RED's own checkpoint.

**Files.**
- `src/context/sections.ts` — `espec-plan` + `espec-job` sections rendered from committed docs by planId; `activePlan()` (frozen plan wins) and `planIdOfAgent()`.
- `src/context/role-pack-red.ts` — audited `read`/`write`/`edit` + `run_tests`.
- `src/context/audit.ts` — `wrapTool` journalling `ToolAudit` in the phase conversation + the `beforeTool` boundary hook.
- `src/context/run-tests.ts` — `replay: "safe"` tool: no `command` argument, runs the plan's capture command, fails closed.
- `src/state/backend.ts` — the `JobBackend` port interface (D23): `prepareJob`/`envFor`/`land`/`verify`/`close` types; pure vocabulary.
- `src/composition/backend-git.ts` — the host backend (D23): `prepareJob` (feature branch + RED/GREEN worktrees detached at the base commit + union view), `envFor` (T0-scoped `ExecutionEnv` per ref); `land`/`verify` arrive in Phase 6. The only file that invokes git.
- `src/workflow/red.ts` — real v1 body (`brief → prepare → prompt → answer`), attempt budget, fork; assembled through the backend factory (D23).
- `src/workflow/checks/capture.ts` — `espec.check.capture`: RED's evidence judgement on the skeleton.
- `src/context/index.ts`, `src/workflow/checks/index.ts` — barrels updated.
- `tests/helpers/tool.ts` — a recording tool-call helper for the faux model.

**Requirements.**
- **R-3.1** RED's `brief` commit creates the attempt conversation (`tx.createConversation({ ownership: { kind: "task", taskId: redTaskId } })`), configures it with `createEspecContext(planId)` + `RedRolePack` + instructions, and writes `SandboxDoc` **only** when the conversation is fresh; a retry forks this task's own latest conversation at its latest entry and writes no `SandboxDoc` (`fork: "current"` keeps the workspace).
- **R-3.1a** RED's `brief` calls `backend.prepareJob` between commits (idempotent by job workspace key; a rerun reattaches by name plus content check and fails closed on mismatch) and writes the returned `/spec` worktree ref into its `SandboxDoc`; RED's tools operate through the backend's T0-scoped env, confined to `/spec`. The retry-fork rule (R-3.1) is unchanged: a fork keeps the same ref.
- **R-3.2** The prompt admission uses `requestId = espec.red:${planId}:${attempt}` and `notify: { taskId, key: attemptSignalKey(planId, attempt) }`, then commits `{ status: "sleeping", signals: [SubmissionSettled.key(key)] }` and holds no invocation.
- **R-3.3** The question is deterministic structured text built from `(planId, attempt, startAttempt, feedback)` and the sections; no conversation history is inherited into a fresh conversation, and the sections render byte-identically for the same committed documents.
- **R-3.4** On the settled answer, RED spawns `CaptureTask` with `{ ownership: { kind: "conversation" }, conversationId: <phase conversation> }` in the same commit as its checkpoint, then joins `allSettled`; the capture command is the plan's `capture.command`, never a model argument.
- **R-3.5** A wrong capture retries inside the attempt budget (2), each attempt forking the previous one; an unanswered run (empty assistant text, `SubmissionSettled` not `done`) counts as a failed attempt and does not retry on silence; an exhausted budget settles a typed failure the supervisor parks with reason `budget`.
- **R-3.6** `run_tests` takes no `command` parameter, is `replay: "safe"`, runs the plan's declared capture command, and fails closed (typed error result, no exec) without a plan, a plan context, or a declared command. Audit wraps journal one `ToolAudit` per call in the phase conversation; unaudited mutating tools are absent from the pack.

**Acceptance** (`tests/red-slice.test.ts`, `tests/run-tests.test.ts`).
- given an admitted plan, when RED runs, then the fresh conversation's prompt contains the committed plan summary and its first tool call is audited into that conversation, and the capture outcome is journaled before the job reaches `spec-gate`.
- given a fresh job, when RED's brief runs, then the branch and both worktrees exist at the job's base commit, RED's `SandboxDoc` names the `/spec` worktree, and a write outside `/spec` fails with `permission_denied`.
- given a settle with no assistant text, when RED wakes, then it does not retry and the job parks with reason `failed`.
- given a capture that reports a passing suite, when RED wakes, then attempt 2 runs in a fork of attempt 1's conversation, the fork's `SandboxDoc` resolves the same workspace, and exactly one `SandboxDoc` exists for the phase.
- given a budget-exhausting capture, when the budget is spent, then the job parks with reason `budget`.
- given `run_tests`, when invoked, then its schema rejects a `command` argument, it execs the plan's capture command, and it fails closed with no plan or no declared command.

**Exit.** `pnpm test` green. Guard assertions for rule 4 (tools/sections/hooks only in `context/`) and the `run_tests` exception in rule 3 land here.
**Depends on.** Phase 2.

---

## Phase 4 — GREEN slice

**Goal.** The mirror phase: GREEN works from the frozen approved plan with audited coding tools and `run_tests`
progress calls, hands its `/src` worktree to PROVE, retries in a fork that keeps the workspace, and parks on budget.

**Files.**
- `src/context/role-pack-green.ts` — coding tools + the same audit wraps.
- `src/workflow/green.ts` — real v1 body, same `brief → prompt → answer` shape as RED, progress checks as capability calls.
- `src/context/index.ts`, `src/workflow/index.ts` — barrels updated.

**Requirements.**
- **R-4.1** GREEN's `brief` uses the same fresh-conversation/fork rule as RED (writing `SandboxDoc` only on a fresh conversation), with `GreenRolePack`, and resolves its plan through `activePlan()` so a post-approval `amendPlan` cannot change a running job's instructions.
- **R-4.1a** GREEN's `brief` calls `backend.prepareJob` (idempotent — the same job workspace; reattach) and writes the returned `/src` worktree ref into its `SandboxDoc`; GREEN's tools are confined to `/src`. A supervisor re-entry (D2) passes GREEN its own worktree ref; a retry-fork keeps it.
- **R-4.2** GREEN's progress checks are `run_tests` capability calls inside its conversation (rule 5: progress checks are capability calls); no evidence check child is spawned.
- **R-4.3** The submission uses `requestId = espec.green:${planId}:${attempt}` + `notify` on `attemptSignalKey(planId, attempt)` and sleeps on `SubmissionSettled`.
- **R-4.4** The terminal receipt hands the supervisor the phase conversation id and requestId for `JobDoc.runs`; the supervisor closes the run in the advancing commit and spawns PROVE, which creates its own task-owned conversation over the union view (R-5.1a).
- **R-4.5** An unanswered attempt retries in a fork that keeps the same `SandboxDoc`; an exhausted budget parks the job with reason `budget`.

**Acceptance** (`tests/green-slice.test.ts`).
- given an approved job at GREEN, when GREEN runs, then its prompt renders the frozen plan (not an amendment committed before GREEN started) and its edits are audited.
- given an unanswered GREEN attempt, when it settles, then attempt 2 forks attempt 1 and the `SandboxDoc` ref is unchanged.
- given an exhausted budget, when the last attempt fails, then the job parks with reason `budget`.
- given a successful GREEN, when it settles, then the supervisor's next phase is `prove` and `JobDoc.runs` holds GREEN's conversation and requestId.

**Exit.** `pnpm test` green; no new guard rule (same boundaries as Phase 3).
**Depends on.** Phase 3.

---

## Phase 5 — PROVE

**Goal.** Mechanical verification: `ProveTask` creates its own task-owned conversation over the union view (so
`runtime.env()` resolves both worktrees), spawns conversation-owned command checks in it, sequences `failFast` one
`allSettled` wait at a time and independent evidence as one wait, writes the `ProofDoc` verdict, and parks a failed
proof with its evidence by reference.

**Files.**
- `src/workflow/prove.ts` — real v1 body: own task-owned conversation over the union view → suite → per-step composition → verdict; sole `ProofDoc` writer.
- `src/workflow/checks/command.ts` — `espec.check.command` v1: `runtime.env()` → command → `{ passed, exit, outputRef? }`.
- `tests/helpers/git.ts` — real repository fixture: repo, `main`, the job's base commit, RED `/spec` and GREEN `/src` worktrees (detached at base), and the union view (D23).
- `src/workflow/checks/index.ts`, `src/workflow/index.ts` — barrels updated.

**Requirements.**
- **R-5.1** Each evidence check is created with `ownership: { kind: "conversation" }` and `conversationId` = PROVE's own conversation (R-5.1a — the union view replaces the single-worktree env; amends ledger D6), in the same commit as the checkpoint that waits for it; a check's abort cascades job → PROVE → its conversation → its checks.
- **R-5.1a** `ProveTask` creates its own task-owned conversation, calls `backend.prepareJob` (idempotent; returns the union view), and writes its ref into that conversation's `SandboxDoc`; every evidence check is conversation-owned in PROVE's conversation, so `runtime.env()` resolves the union (both worktrees applied) — the checks verify exactly what the landing will produce. The abort cascade is job → PROVE → its conversation → its checks.
- **R-5.2** `failFast` groups run one `allSettled` wait at a time, in plan order, skipping the remaining checks on the first `passed: false`; the `allSettled` group runs as one wait and accumulates every outcome. `policy: "failFast"` is never used (ownership constraint (a)).
- **R-5.3** A failed check is a **completed** task with `passed: false` plus exit/output — never a failed task outcome (failure-as-evidence, example 32).
- **R-5.4** The `ProofDoc` (per-check outcomes for the attempt, `verdict`, `at`) is written in the commit that settles the attempt; the supervisor records the proof receipt in the advancing commit and parks a failed proof with reason `failed`, referencing the journaled outcomes.
- **R-5.5** A plan with no `prove[]` falls back to re-running `capture.command` as the single check; a plan with neither settles a typed failure instead of inventing a command.
- **R-5.6** A failed proof retried from the park re-enters PROVE as a new attempt (a new `ProofDoc` attempt, prior outcomes preserved), and a passing proof advances to `promote-gate`.

**Acceptance** (`tests/prove.test.ts`, real commands and real git).
- given a worktree where GREEN wrote code, when PROVE runs, then its checks execute in the union workspace (both worktrees applied), `ProofDoc.verdict = "passed"`, and the job sleeps at `promote-gate`.
- given a failing check, when PROVE settles, then the job parks with reason `failed` and the park receipt references the journaled `ProofDoc` outcomes.
- given a `failFast` group whose first check fails, when PROVE runs, then later group members are never created and the `allSettled` group still records every outcome.
- given a failed proof, when `RetryRequest { scope: "prove" }` is delivered, then attempt 2 writes a second attempt's outcomes and a passing verdict advances.

**Exit.** `pnpm test` green; guard rule 3 (only `workflow/checks/` runs external verification commands) asserted for `command.ts`.
**Depends on.** Phase 4.

---

## Phase 6 — PROMOTE and reconciliation

**Goal.** The one external effect: `PromoteTask` memoizes its effect key before calling `backend.land`, verifies
through `backend.verify` on resume instead of re-merging, verifies the same way in its abort handler (settling
`aborted` with `effectStatus`), fails closed on a diverged target, and mints a receipt only when it completes. Then
the Z4 observer: read-only `backend.verify` probes that surface divergence as one `ReconciliationEvent` and never
auto-fix.

**Files.**
- `src/workflow/promote.ts` — real v1 body: effect key → `backend.land` → receipt; conversation-owned in the GREEN
  conversation, per DESIGN_FROM_ZERO.md §6 — engine-verified; abort handler calls `backend.verify` and settles
  `{ effectStatus }` (the sandwich is workflow's, the git is composition's).
- `src/composition/backend-git.ts` — grows `land` (apply both worktree diffs to the branch in `/spec`-then-`/src` order, merge to the target) and `verify` (read-only probes: `rev-parse`, `merge-base --is-ancestor`); the only git in the tree (D23).
- `src/workflow/job.ts` — reads the joined promote outcome: a `landed`/`unknown` abort commits the divergence record with the job's terminal commit.
- `src/state/job.ts` — the `JobDoc` type gains the optional divergence record beside the promotion receipt (the family itself is Phase 1's).
- `src/composition/reconcile.ts` — reconciliation observer: read-only `backend.verify` probes → one entry + `onReport`.
- `src/composition/index.ts` — exports `reconcile` (not yet `openEspec`).
- `spec/Promote.tla`, `spec/Promote.cfg` — the promote effect sandwich (D22): memo → effect → receipt as a program
  counter, `CrashAndRestart` in every window, read-only verification as the recovery probe.
- `AGENTS.md` — rule 3 amended to sanction the host-injected job backend's landing as the one non-check external effect (git only in `composition/backend-git.ts`, D23) and `backend.verify` as the read-only reconcile probe.

**Requirements.**
- **R-6.1** Before calling `backend.land`, `PromoteTask` memoizes `espec.promote.effect` first-write-wins with `{ branch, red, green, target, base }`; the receipt memo `espec.promote.receipt` is written only after the effect completes. On resume, a present receipt settles from the memo with no effect; a present effect key verifies through `backend.verify` and re-applies only when the effect did not land. The abort handler runs the same verification — the same first-write-wins discipline, git now behind the port.
- **R-6.2** A diverged target (receipt tip not an ancestor, or the target checkout is not on the recorded branch) fails closed: no force-merge, no reset, a typed failure the supervisor parks with reason `promote-unsatisfied`.
- **R-6.3** Only a completed `PromoteTask` mints `JobDoc.promotion`; a landed merge with no receipt is never read as proof.
- **R-6.4** Git is invoked only by `composition/backend-git.ts` (D23); `reconcile.ts` calls `backend.verify` and never runs a probe itself; it runs no write and no shell.
- **R-6.5** The target is resolved from `PlanDoc.workspace` → worktree → repository checkout, and the verdict is classified `consistent` (target head is the receipt tip or descends from it), `landed-unreceipted` (worktree tip is an ancestor of the target head with no completed receipt), `target-diverged` (receipt tip is not an ancestor), `unknown` (missing worktree, dirty repository, git unavailable).
- **R-6.6** It appends exactly one `ReconciliationEvent` per `{ planId, targetHead }` by first reading the root's existing reconciliation entries **and** the job's committed divergence record, so the same divergence is reported once whichever path journaled it; a second pass is an idempotent no-op; it never mutates `JobDoc`/`ProofDoc` and never blocks the loop; `onReport` receives the verdict.
- **R-6.7** Guard rule 3 (`reconcile.ts` reads only through `backend.verify` + `ReconciliationEvent` sole writer) lands here with the file and the AGENTS.md amendment (P7 wires the caller).
- **R-6.8** `PromoteTask` declares an `abort` handler that runs the same verification as resume — `backend.verify` against the declared target, reads only, never an effect — and commits `{ status: "aborted", result: { effectStatus: "landed" | "not-landed" | "unknown" } }`. It commits no waiting or sleeping state (the engine refuses those in an abort handler) and always commits a terminal outcome (returning without one faults the task). It is rerun-safe: reads plus one terminal outcome, so a crash inside the handler repeats the verification with no effect.
- **R-6.9** `JobTask` reads the joined outcome's `effectStatus`; `landed` or `unknown` commits the divergence record on `JobDoc` — the `ReconciliationEvent` verdict shape `{ kind, targetHead, receiptTip?, sourceTip?, at }` — in the same commit that settles the job aborted. `not-landed` commits none, and an aborted promote never mints a promotion receipt.
- **R-6.10** `spec/Promote.tla` (D22) models the promote sandwich in the Pots `Outbox.tla` shape — no second
  merge after a landed effect, a receipt only after a completed effect, divergence fails closed — with the same
  lockstep, honest-header, and mutation rules as R-2.10. TLC is not part of `pnpm test`.
- **R-6.11** The landing applies RED's `/spec` diff then GREEN's `/src` diff to the feature branch and merges to the target — conflict-free by construction (D23); a divergence between the union view PROVE verified and the landed tree is a backend contract violation, not a workflow state.

**Acceptance** (`tests/promote.test.ts`, `tests/reconcile.test.ts`, real git).
- given clean RED/GREEN worktrees and a fast-forwardable `main`, when the promote gate receives `PromoteRequest`, then both diffs land on the feature branch in `/spec`-then-`/src` order, `main` advances to the branch merge, `JobDoc.promotion` records `{ branch, target, tip, preEffectTip, at }`, and the job is terminal.
- given a `main` advanced elsewhere, when PROMOTE runs, then it fails closed, `main` is untouched, and the job parks with reason `promote-unsatisfied`.
- given the crash window (effect key written, merge landed, outcome commit lost), when the task resumes, then it reads and settles without a second merge.
- given an abort after the merge but before the outcome commit, when the abort handler runs, then the child settles `aborted` with `effectStatus: "landed"`, the job's terminal state carries the divergence record, and no promotion receipt exists.
- given an abort before the effect, when the abort handler runs, then `effectStatus: "not-landed"`, `JobDoc.promotion` is unminted, and the job carries no divergence record.
- given a worktree whose git probes fail, when the abort handler runs, then `effectStatus: "unknown"` and the job carries the divergence record rather than a guess.
- given a divergence the abort already journaled on the job, when reconciliation runs the backstop, then it records `landed-unreceipted` once and a second pass adds no entry.
- given a target moved by someone else, when reconciliation runs, then it records `target-diverged` and leaves `main` and the `JobDoc` unchanged; `unknown` does the same for a missing worktree.
- given a failed proof retried and then promoted, when PROMOTE completes through the re-entered gate, then the receipt is the terminal one.
- given the Promote spec, when TLC runs, then every `spec/*.cfg` reports ok; the deliberately broken variant fails.

**Exit.** `pnpm test` green; `AGENTS.md` and guard rule 3 ship with the file; the Promote spec's TLC run reports ok
(not part of `pnpm test`). Git appears only in `composition/backend-git.ts`; guard rule 3 asserts the port (D23).
**Depends on.** Phase 5 (real git fixture, PROVE's conversation).

---

## Phase 7 — composition root

**Goal.** The host: session lock and SQLite, registry assembly with per-plan context reinstall on reopen, the open
order, the nine controller verbs (each one commit except the abort pair), the plan digest, the env callback, the
live settings, telemetry pass-through, the reconciliation pass, and command serialization.

**Files.**
- `src/composition/session.ts` — one directory, one exclusive `proper-lockfile` lock, one SQLite storage; typed `SessionLockedError`.
- `src/composition/registry.ts` — task/extension registry; after `harness.root()`, reinstalls each admitted plan's context from the root's `PlanEvent` entries before anything schedules.
- `src/composition/plan-digest.ts` — canonical-JSON sha-256 of plan content (the one digest implementation).
- `src/composition/settings.ts` — `createLiveSettings()` (`HarnessSettings` getter + `update(next)`).
- `src/composition/environment.ts` — `SandboxDoc` → `ExecutionEnv`, or `undefined` (fail closed).
- `src/composition/backend-git.ts` — registered per job at `commitPlan`: the backend choice from the plan's `workspace` is frozen into the `JobTask` input; the registry assembles every workflow task definition through factories parameterized by the backend (D23).
- `src/composition/controller.ts` — the nine verbs.
- `src/composition/main.ts` — `openEspec`: lock → SQLite → registry → `Harness.open` → root → reinstall contexts → reconcile → controller; the returned machine exposes the live `settings` holder.
- `src/composition/index.ts` — the barrel (the client surface; errors included).

**Requirements.**
- **R-7.1** `openEspec(options)` runs the design doc §8 order exactly: lock/storage → registry → `Harness.open` → `harness.root()` → reinstall every admitted plan's context from the root's `PlanEvent` entries (the engine exposes no cross-family key scan) → reconciliation → controller. Reinstall completes before anything schedules; nothing in the open path runs workflow code beyond installing definitions, and the first call that needs scheduling enables it.
- **R-7.2** `commitPlan` validates the seed **before** any write, then one commit: `tx.doc(PlanDoc, planId, seed)` materialized with content + its `planDigest` (the same `plan-digest.ts` hash the verb commits as its `GateDecision` digest) + fresh `jobTaskId` + `createdAt`/`amendedAt`, `PlanEvent { committed }`, and `tx.createTask(JobTask, { planId, capture?, prove?, workspace? }, { ownership: { kind: "conversation" }, background: true })` — the one sanctioned background anchor (R-2.9), its input carrying the backend selection and the target frozen from the validated plan. An invalid plan throws `PlanValidationError` with zero writes; a duplicate planId throws `PlanAlreadyCommittedError` with zero writes. `amendPlan(planId, plan)` validates the same seed and commits the rewritten `PlanDoc` content + its restamped `planDigest` + `PlanEvent { amended }` in one commit, and refuses an unknown planId.
- **R-7.3** Every gate verb validates outside the commit that the job sleeps in the phase it addresses (reading `JobDoc` with `harness.snapshot()`; composition never `tx.doc()`s a `JobDoc`) and refuses with `WrongGateError`, zero writes. `UnknownPlanError` for a planId with no `PlanDoc`.
- **R-7.4** Signal verbs commit `tx.signal(...)` **before** the first table write, then append `GateDecision { planId, verb, key, payload, planDigest }`; `planDigest` is `plan-digest.ts` over the `PlanDoc` content read in that commit, and no other file hashes.
- **R-7.5** Keys: `start` uses `planSignalKey(planId)`; `approve`/`promote` use `gateEntryKey(planId, nextEntry(JobDoc.gates.spec|promote))`; `retry`/`intervene` use the committed park round (`retryKey`, `humanKey`) read from the snapshot. Signal verbs return the engine's `SignalResult`, never a settlement; the abort pair returns the settled job's terminal outcome instead.
- **R-7.6** The spec gate's freezing commit re-reads `PlanDoc` with `tx.doc` and writes `JobDoc.approvedPlan = { plan: <content read in this commit>, planDigest: <that document's own `planDigest`, written by the verb in the same commit as the content>, frozenAt }` beside the gate receipt; `workflow/` never hashes. An `amendPlan` landing before the freeze wins in the frozen content and the frozen digest names exactly those bytes — never the approval signal's digest and never an earlier commit's (the receipt makes the decision-vs-frozen digest visible, never a refusal).
- **R-7.7** `abortJob`/`cancelPlan` commit the `GateDecision` intent first, then call `harness.abortTask` and wait for the terminal receipt, returning that receipt's outcome (an already-terminal job reports its existing outcome, e.g. `completed`, not a fabricated abort); `cancelPlan` on an unstarted backlog job ends `aborted` and leaves the plan readable. The reconciliation pass runs after each abort settles.
- **R-7.8** Commands serialize through a promise queue; aborts jump the queue, wait for the in-flight command, then wait for the job tree's terminal receipt.
- **R-7.9** `env(target)` resolves the conversation's committed `SandboxDoc` or returns `undefined`; no sandbox doc ⇒ no environment ⇒ tools and checks fail closed. The callback never runs on the Session line and never invents a workspace.
- **R-7.10** The live settings holder tunes harness policy fields mid-session (retry, compaction, progress, `restartLimit`); `telemetry` is passed straight through to `Harness.open`; default none. Controller and Harness share one injected clock.
- **R-7.11** The live holder is part of the machine: `openEspec` returns `machine.settings.update(next)` — the same holder whose `current` getter was passed to `Harness.open` (a host may pass its own; absent, the composition creates one) — so retry, compaction, progress, and `restartLimit` tune mid-session without a reopen, the operational need being `restartLimit` on a flaky long run.

**Acceptance** (`tests/composition.test.ts`, `tests/spec-gate-freeze.test.ts`, `tests/run-tests.test.ts` extension).
- given an admitted plan, when `commitPlan` returns, then `PlanDoc.jobTaskId` names the parked job and `JobDoc.phase = "plan-gate"`; `start` → RED → `spec-gate` freezes the approved plan.
- given the spec gate, when `approve` runs, then `GateDecision.planDigest` equals the digest of the `PlanDoc` content read in that commit and `JobDoc.approvedPlan.planDigest` equals `PlanDoc.planDigest` — the digest of the frozen content.
- given an `amendPlan` landing at commit time, when the spec gate freezes, then the frozen plan is the amended content read inside the freezing commit, not a stale out-of-commit read; an uncommitted plan is refused. (The sequential case disproves admission-time caching; the approve-commit → freeze-commit interleaving has no deterministic controller seam and is owned by Phase 10's R-10.9 drill.)
- given `run_tests` after an amendment, when invoked, then it runs the frozen approved plan's capture command.
- given `approve` at `plan-gate`, or `promote` at `spec-gate`, then `WrongGateError` and zero writes; given an unknown planId, then `UnknownPlanError`; given a duplicate `planId`, then `PlanAlreadyCommittedError`.
- given `cancelPlan` on a backlog job, when it returns, then the job is `aborted` and `PlanDoc` still reads.
- given a retry, when it routes into RED, then the spec gate re-enters at entry 2 and the second `approve` delivers on `attemptSignalKey(planId, 2)`; given an intervention at a GREEN park, then GREEN re-runs with `feedback`, forks the failed conversation, and the next park advances one round; given an intervention at a spec-gate park, then the gate re-opens.
- given one injected clock, when verbs stamp receipts, then the controller's decisions and the engine's receipts carry the same time.
- given a parked gate and its receipts, when the machine closes and reopens, then the gate still sleeps on the same key and an `approve` delivers.
- given concurrent verbs, when they are issued together, then they serialize; an abort issued mid-queue runs after the in-flight command.
- given `restartLimit: 5` at open, when `machine.settings.update({ restartLimit: 2 })` runs mid-session and the next task is cut off twice, then the task faults with `restart_limit` at the new limit and no reopen was needed.
- given no `SandboxDoc`, when a check runs, then the env callback returns `undefined` and the check fails closed; given a sandbox doc, then the env is built from its ref.

**Exit.** `pnpm test` green. Guard assertions for rules 1 (storage/Harness/lock only in `composition/`, `controller.ts` sole signal sender, and the `commitPlan`-only `createTask` at admission) and 3 (sha-256 only in `plan-digest.ts`) land here.
**Depends on.** Phases 2–6, and the `JobInput` contract from Phase 2.

---

## Phase 8 — UI projection

**Goal.** The read side: plain boundary types (including the reconciliation divergence), a pure deterministic
dashboard renderer over the whole loop, and a source that turns watches into those values while never exposing the
engine or calling a verb.

**Files.**
- `src/ui/boundary.ts` — plain snapshot/source types (plan summary, phase, gate receipts, park reason, runs, attempts, proof verdict, task facts, verb names, `divergence?`) — no pi-durable import.
- `src/ui/dashboard.ts` — pure deterministic renderer.
- `src/ui/main.ts` — `currentDashboard` / `followDashboard` (re-render + unsubscribe on close).
- `src/composition/dashboard-source.ts` — `observeDoc` for plan/job/proof, one `observeTaskGraph` per frame, `observeCommits` as a tick source only, latest reconciliation verdict; phase conversations from `JobDoc.runs`.
- `src/ui/index.ts`, `src/composition/index.ts` — barrels updated.

**Requirements.**
- **R-8.1** `boundary.ts` imports nothing from `pi-durable`, storage, or `workflow/`; a test asserts the source text has no such specifier.
- **R-8.2** `dashboard.ts` renders the whole loop from one snapshot and is pure: same input ⇒ same string; no clock, no random, no I/O.
- **R-8.3** `dashboard-source.ts` returns plain values and verb **names**; no Harness, storage, watch handle, or controller method crosses into `ui/`.
- **R-8.4** `followDashboard(source, render)` re-renders on a committed `amendPlan` and detaches every observation on close; no watcher leak.
- **R-8.5** The UI never calls a verb: the test drives it with a controller-like object whose every method records **and refuses**, so a projection that quietly gained a capability fails instead of passing through dead code.
- **R-8.6** Phase conversations are discovered from `JobDoc.runs` (`phase`, `attempt`, `conversationId`, `requestId`, `startedAt`) — deterministic and already committed, so there is nothing to infer. `observeCommits` is a frame trigger only; no client derives a phase conversation from commit `details.conversationId`.

**Acceptance** (`tests/ui.test.ts`).
- given a job whose phase runs are committed, when the source builds a frame, then every phase conversation comes from `JobDoc.runs` and `observeCommits` contributes only a tick.
- given a job snapshot at every phase, when rendered, then the plan summary, gate receipts, park reason, runs, attempts, proof verdict, task facts, and `divergence` appear when present.
- given an amendment committed while following, when the frame arrives, then the dashboard re-renders with the amended summary and the refusing controller recorded zero calls.

**Exit.** `pnpm test` green; guard rule 10's UI import restriction asserted.
**Depends on.** Phase 7.

---

## Phase 9 — guards and contract

**Goal.** Complete the architecture guard suite so every AGENTS.md boundary is a named, runnable assertion, and settle
the contract text for the new boundaries the design introduced (reconciliation, the job backend's git seam).
Rules 2 and the import half of rule 10 run as an AST pass on the TypeScript compiler API; every other rule stays a
named text assertion.

**Files.**
- `tests/guards/architecture.test.ts` — rules 1–11 as named `node:test` cases over `src/`; rules 2 and 10's import allowlist are an AST pass built on the `typescript` compiler API (already a devDependency), the rest are text assertions.
- `AGENTS.md` — the new boundary statements finalized (the `JobBackend` port as the only git; `reconcile.ts` reads only through `backend.verify`; `plan-digest.ts` as the one hasher; rule 2 names the spec-gate freeze's in-commit `PlanDoc` read).

**Requirements.**
- **R-9.1** Rule 3: task definitions only in `workflow/`, every name `espec.`-prefixed, every definition declares `version` and `migrate`, and a bumped version's `migrate` is not a bare cast.
- **R-9.2** Rule 2: each doc family materialized/written only by its sanctioned files (`PlanDoc` ← controller verbs, `JobDoc` ← `job.ts`/`phase-runs.ts`/`needs-human.ts`, `ProofDoc` ← `prove.ts`, `SandboxDoc` ← the phase task creating the conversation), and the one sanctioned cross-family read — `job.ts` reading `PlanDoc` with `tx.doc` inside the freeze commit — is allowed *because the contract names it*: `AGENTS.md` rule 2 states it in this same change (the v2 guard allowed it while the v2 contract stayed silent). The rule is an AST pass, so `const j = job; j.park = …` and `const t = tx; t.doc(JobDoc, …)` are violations.
- **R-9.3** Rule 1 and rule 3: storage/lock/`Harness.open` only in `composition/`; signals only from `controller.ts` (rule 1); external commands only in `checks/` plus `run_tests`, promote calling the host-injected backend; git only in `composition/backend-git.ts`; `reconcile.ts` calls `backend.verify` and is the sole `ReconciliationEvent` writer; sha-256 only in `plan-digest.ts` with every `GateDecision` write carrying a digest (rule 3).
- **R-9.4** Rule 8 (its `??=` proxy): the implemented text assertion that the token `??=` appears in no `src/` file (crude, and stronger than the doc-writing set the rule needs). Rule 9: every workflow sleeping state carrying `signals` comes from `gateSleep`, `parkForHuman`, or the sanctioned phase answer sleep (`workflow/red.ts` on `SubmissionSettled` now; `workflow/green.ts` joins in Phase 4), and no other workflow sleep lists a signal.
- **R-9.5** Rule 10: per-zone import allowlists (downward only, AST-based), within-zone imports only through barrels, every `src/` file opens with a ≥2-line intent comment, 500-line ceiling, one-heading-per-file proxy; UI imports only its own files plus two barrels.
- **R-9.6** The suite declares `RULES = [1..11]` and one test asserts every rule id has an assertion, so a deleted rule fails the run. Each remaining text-proxy rule's top comment documents its limits (a receiver bound through a call, a dynamically built specifier) and review owns what the proxy cannot see; the two AST rules no longer rely on review for aliases.
- **R-9.7** `AGENTS.md` names the new boundaries at the point they are enforced: `composition/backend-git.ts` is the only file that invokes git and `composition/reconcile.ts` reads only through `backend.verify`, its only effect one `ReconciliationEvent` append; and rule 2 names the freeze's in-commit `PlanDoc` read. If a future change needs a direct read, the import allowlists must name it first.
- **R-9.8** Rule 11: `background: true` appears exactly once in `src/` — the controller's `commitPlan` `createTask` of `espec.job` (R-7.2); every other creation site (`tx.createTask`, `harness.createTask`, hook tasks) is asserted background-free — the anchor is a property of admission, the cascade below it a property of the tree.

**Acceptance** (`tests/guards/architecture.test.ts`).
- given `src/`, when each rule runs, then it passes on the built tree; given a temporary fixture (or the rule's negative sample in a string), when the rule's matcher runs, then it reports the violation — each rule is exercised on both a conforming and a violating snippet; given `const j = job; j.park = …`, `const t = tx; t.doc(JobDoc, …)`, a `background: true` creation, or `(job.x ??= {})[k] = v`, when rules 2, 8, and 11 run, then each reports its violation.
- given the rule registry, when checked, then ids 1–11 are all present.

**Exit.** `pnpm test` green; `AGENTS.md` changes ship in the same change as the guard text.
**Depends on.** Phases 2–8 (every crossed boundary).

---

## Phase 10 — drills and hardening

**Goal.** Turn the design's failure paths into product tests and prove the release is durable across real process
death, duplicate storms, reopen, and a store written under a bumped definition.

**Files.**
- `tests/helpers/crash.ts`, `tests/helpers/crash-host.ts` — a subprocess host whose real env wrapper runs one real effect (a check command, a git merge) and then `SIGKILL`s the process before the outcome commit; the parent reopens the same SQLite file.
- `tests/drills.test.ts` — crash, storm, reopen drills.
- `tests/upgrade.test.ts` — the seeded-store upgrade drill (the v2 migration suite's shape).
- `tests/e2e.test.ts` — the full loop through `openEspec` on a real git repository.

**Requirements.**
- **R-10.1** Crash between a check's effect and its outcome commit: a rerun reruns the command with no duplicate journaling and exactly one outcome.
- **R-10.2** Crash between the promotion effect and its outcome commit (real `SIGKILL` where feasible, else the same injected-kill window): resume verifies with reads and no second merge.
- **R-10.3** Duplicate-signal storm: N same-key deliveries yield one `delivered`, N−1 `duplicate`, exactly one receipt, and one advance.
- **R-10.4** Reopen with one live run and one parked gate: both resume from committed facts; `restartLimit` charges the crash; the parked gate's receipts and sleep key are intact.
- **R-10.6** Seeded-store upgrade: a store seeded under a test-only **base-version** stand-in task parked exactly as v1 parks is reopened with a test-only **bumped** definition (same task name, `version` 2, a real `migrate`); the parked checkpoint converts, driving continues, and both task records end at the bumped version. The test also pins the store's schema version so a silent rollback is caught.
- **R-10.7** Full loop on a real git repository through `openEspec`: `commitPlan → start → approve → promote` reaches the terminal receipt, and a final read proves the chain `PlanDoc → JobDoc receipts (with digests) → ProofDoc → promotion receipt → ReconciliationEvent` is internally consistent, with both worktrees landed onto the feature branch and merged to the target.
- **R-10.8** Abort mid-promotion: an abort delivered after the merge settles the handler with `effectStatus` `landed` and the job carries the divergence record (Phase 6); an abort before the effect settles `not-landed` with none; a crash between the effect and the handler has no handler to lean on, so reconciliation's `landed-unreceipted` is the only record (the honest limit, design doc §6).
- **R-10.9** Approve→freeze interleaving: an `amendPlan` landing after the `approve` commit but before the spec gate's freezing commit is what the freeze stores, with the frozen digest naming exactly those bytes (the amendment's own decision digest agrees with it, while the approval's still names the bytes the human approved) and no cache of the admission-time plan. The window has no deterministic controller-level seam (the freeze is JobTask's handler and the controller resumes scheduling immediately), so the drill holds the freezing commit with a test-only seam; Phase 7's sequential case only disproves admission-time caching.

**Acceptance** (`tests/drills.test.ts`, `tests/upgrade.test.ts`, `tests/e2e.test.ts`).
- given a crash-killed check host, when the parent reopens, then the check outcome appears once and the effect ran twice (recorded in the command fixture).
- given a crash-killed promote host, when reopened, then `main` contains one merge and the job settles from verification.
- given 20 same-key signals, when all are delivered, then exactly one receipt exists and the job advanced once.
- given a live RED and a parked spec gate, when the machine reopens, then RED resumes and the gate still sleeps on its key.
- given the seeded stand-in store, when reopened under the bumped definition, then the migrated checkpoint routes correctly and both records report the bumped version.
- given an abort after the merge, when the handler runs, then the job carries the divergence record; given `SIGKILL` between the merge and the handler, when the host reopens, then only reconciliation reports `landed-unreceipted`.
- given an amendment committed between the approval and the freeze, when the gate freezes, then the frozen plan is the amended bytes, the frozen digest names those bytes, and the approval's `GateDecision` still names the pre-amendment content.
- given a real repository, when the full loop runs, then `main` is promoted and every document/receipt in the chain agrees.

**Exit.** `pnpm test` green with the v2 map's coverage re-established through the composition root plus the drills; any bug found by a drill is fixed with its regression test in the same change.
**Depends on.** Phases 6–9.

---

## Phase map to v2 coverage

The v2 tree met the bar below (56 tests, 10 files). Each row names where this plan re-establishes it.

| v2 item (tag `v2-final`) | Tests | Phase |
|---|---|---|
| `workflow-loop.test.ts` — parked sleeps, signal wakes, journaled joins, disapproval, duplicate signal | 3 | P2 (4 with the retry-entry case) |
| `red-slice.test.ts` — fresh conversation, capture journaled, unanswered, wrong capture fork, budget park | 4 | P3 |
| `green-slice.test.ts` — frozen plan, fork keeps workspace, budget park | 3 | P4 |
| `prove-promote.test.ts` — real commands/promote, diverged `main`, failed proof park, no double merge, abort mid-effect, failFast vs allSettled, proof retry | 7 | P5 (4) + P6 (3) |
| `composition.test.ts` — admission → RED → freeze, env fail-closed, wrong-gate/early refusals, `cancelPlan`, invalid/duplicate/unknown refusals, retry/intervention routing, entry-2 keys, fresh budget, one clock, close/reopen, serialization | 15 | P7 |
| `spec-gate-freeze.test.ts` — amendment at commit time wins; uncommitted plan refused | 2 | P7 |
| `run-tests.test.ts` — no `command`, plan capture, frozen plan wins, fail closed | 4 | P3 (3) + P7 (1) |
| `ui.test.ts` — whole loop, never a verb; follow re-renders on amendment | 2 | P8 |
| `migration.test.ts` — seeded store, legacy park routed, records end at v2 | 1 | P10 (R-10.6) |
| `guards/architecture.test.ts` — AGENTS.md boundaries as named assertions (rules 2 and 10's import allowlist AST-based) | 15 | P9 (11 rules, 20+ assertions) |

**Beyond the v2 bar (the design's deltas):** exact pins and the pin test (P0, Z1); derived key invariants,
`planDigest` on every `GateDecision`, and the freeze storing the frozen content's own digest (P1/P7, Z3); the
removal of the Z2 deadline mechanism and its signals-only parks, asserted by the guard suite (P2/P9, Z2 deferred,
D26); the reconciliation observer
and its idempotency (P6/P10, Z4); fault drills as acceptance tests, including real `SIGKILL` windows (P10, Z5);
`telemetry` pass-through (P7, Z6); identity `migrate` stubs plus the upgrade drill (P2/P10, Z7); the check-sandwich
key test (P2); and the new guard rules, two of them AST-based (P6/P7/P9); and the two TLA+ mechanism
specs with their lockstep and mutation rules (P2/P6, D22); the job backend port with the host backend and the
two-worktree workspace model (P3–P7, D23), and the one background anchor `espec.job` (P7, rule 11).

---

## Out of scope

Nothing in `docs/DESIGN_FROM_ZERO.md` §13 is part of this plan; a change that adds one needs its own design doc
first, not a phase here.

- Spec kits, the `/spec` boundary, the CTRF envelope, the F2P/P2P baseline (DECISION_LEDGER D7–D17).
- Sandbox tiers and the sandbox rows of the workspace port (the port seam itself is MVP vocabulary as `JobBackend`, host only — D23).
- The sandbox backends (`sbx`, `sbx-detached`, `remote`) and D24 runner-mode phase admission: the `JobBackend` port (D23) is MVP vocabulary with the host backend built; the sandbox rows of the D23 matrix are post-MVP (D13/D18/D19/D20/D21 remain the design home).
- Remote tier: Durable Object control plane, branch-as-work-boundary, push notifications.
- TUI/CLI client (a future renderer over `boundary.ts`), plan-drafting assistance.
- Expiry of a parked job (Z2 deferred, D26): an explicit `expireJob` verb delivering a typed signal; abandoned-plan expiry rides the same verb.
- Compaction threshold values; `onYield` self-verification continuations.
- Live-phase steering (`SubmissionDraft.whenBusy: "steer"`): the phase parks on the **original** submission's `SubmissionSettled`, so a steered run settles with nobody waiting — a race (design doc §12a), not a policy; fork-based intervention (D1) stays.
- Maintenance holds: a drain/resume verb pair, after the `pi-durable-subagents` pattern.
- The `subagent` tool; Laminar tracing; read-only `Harness` viewers.
- Version bumps of the five `@earendil-works/*` packages (a coordinated five-package change plus the upgrade drill).
