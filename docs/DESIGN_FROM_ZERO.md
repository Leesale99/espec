# espec — from-zero design for the local MVP

The target design for a clean-room rebuild of the pure harness half. The v2 tree this replaces (`src/` at the time
of the rebuild) survives as git tag `v2-final`; its settled decisions live in `docs/DECISION_LEDGER.md`. This file
is what a fresh build should produce, hardened by the December 2026 research session. The v2 tree was tagged
`v2-final` before removal; it is history, not a reference to copy from.

## 1. What this is

A local, single-machine executable-specification harness: the RED/GREEN/PROVE loop written as durable engine code
on `@earendil-works/pi-durable@1.8.0`. Humans steer only through typed signals delivered by controller verbs;
agents get context only as sections rendering committed documents; verification runs outside the implementing
agent's reach.

**Relationship to the v2 record.** The v2 architecture was re-validated point-for-point against the creators'
intent in December 2026: the "effect sandwich" is creator doctrine, ownership is structural and not an ACL,
external effects never run inside commit callbacks, signals are unauthenticated by design (the host authenticates),
and there is **no built-in approval primitive** — gates are assembled from signals, parks, and documents. The
validation found no wrong turns, so this is a **restatement from zero plus seven hardening deltas**, not a
redesign; constructs that were argued from the blog now cite a first-party example by number.

**Evidence basis.** `docs/research/pi-durable/`: the 1.8.0 delta (file `06`), the canonical examples 00–47 verified
at tag `v1.8.0` (commit `867444aa`, 2026-12-03) in files `07`–`09`, and the corpus README's Upstream status. The
upstream durable coding-agent experiment is deleted; examples 00–47 are the living reference and nothing here rests
on 1.0.0.

**Decision ledger.** Carried unchanged (restated in the body, cited by their old ids): D1 fresh task-owned phase
conversations, forks for intra-phase branching; D2 supervisor + phase tasks; D3 admission and the verb set; D4
session doc families with explicit gate receipts; D5 local-first single-owner host; D6 evidence checks are child
tasks, progress checks are capability calls. New here: **Z1** exact version pins, **Z2** gate/park deadlines,
**Z3** plan-content digest on every decision, **Z4** promotion reconciliation observer, **Z5** fault drills as
product tests, **Z6** telemetry seam, **Z7** task versions from zero, **Z8** the per-job backend port (D23).

## 2. Scope

| In (this document, the local MVP) | Out (deferred, §13) |
|---|---|
| RED/GREEN/PROVE as durable tasks, gates, parks, checks | `/spec` kit boundary, CTRF, F2P/P2P baseline (D7–D17) |
| session doc families + typed signal vocabulary | sandbox tiers, `WorkspaceBackend` (D13 T2) |
| controller verbs, live settings, telemetry seam, env callback | remote tier / Durable Objects (D18–D21) |
| watch-based dashboard projection | TUI/CLI client, plan-drafting assistance |
| architecture guards + fault drills | abandoned-plan expiry, compaction policy, `onYield`, live-phase steering, maintenance holds, Laminar, read-only viewers |
| the eight deltas Z1–Z8 | subagent tool (recipe = example 43) |

Out of scope by construction, not deferral: multi-writer storage, peer-to-peer or offline approvals, model-mediated
workflow verbs, and any gate whose decision is prose rather than a typed payload.

## 3. Engine facts the design depends on

Pinned once here so no later section re-derives them. Corpus references are to file `09` unless noted; its
constraints (a)–(f) are the ones the v2 build learned the hard way.

- **Effect sandwich, and idempotency by replay flag.** Intent → effect → outcome, each committed separately; an
external effect never runs inside a commit callback (rule 8, creator doctrine). A `replay: "safe"` tool call
interrupted by a crash reruns from committed intent without re-running `beforeTool`; an unsafe one is reported to the
model as interrupted with partial output. Example 40 is the canonical shape: memoize the effect key, then effect,
then park. Git-mutating tools stay unsafe.
- **ReadAfterWrite ordering.** `tx.signal()` and `admit(tx, draft)` read the task table, so both precede the commit's
  **first** table write; a document read and a document write may flank them (constraint (d), example 34, `spec.md`
  §6/§5.7). Gate commits order `tx.signal` → `tx.appendEntry`.
- **A child task always lives in its owner's conversation** (constraint (b), `spec.md` §5.5): a foreign
  `conversationId` is rejected at creation, and `TaskOptions.conversationId` is documented for conversation-owned
  tasks created by a Session commit not bound to a conversation (example 37). Hence phase-workspace checks are
  **conversation-owned**, not phase-task children pointed at someone else's conversation.
- **`background: true` is sanctioned exactly once: the job anchor (D23).** A background task is excluded from
  ordinary abort cascades and conversation aborts (`types.d.ts`: "excluded from ordinary idle waits, conversation
  aborts, and cascades"; `scheduler.js` ~958, ~477–482), so a stray flag would silently break the job → phase →
  conversation → checks cascade that ownership rule 5 depends on. `commitPlan`'s `espec.job` is the one task that
  wants exactly that detachment; every other task and conversation-owned check stays foreground, and the guard
  asserts the single occurrence (§10.1).
- **`failFast` requires ownership** (constraint (a), `spec.md` §5.5): a waiter joins `failFast` only over tasks it
  owns, otherwise `allSettled` or `any`. Example 32 pins **failure as evidence**: a failing run is `{ status:
  "completed", result: false }` — the engine has no "check failed" outcome.
- **Hooks and task phases rerun** on every wake and every registry publication, so side effects are idempotent by a
  memoized key and **deadlines are memoized** (constraint (e), example 44); `memo()` is first-write-wins.
- **Restart limit → supervisor split.** A task cut off `settings.restartLimit` (default 5) times in a row ends
  `faulted`/`restart_limit` and stops parking; with one monolith that moment would hold every gate (D2).
- **Signals are unauthenticated** (constraint (f)): `harness.signal()` checks nothing about the caller and answers
  only `delivered | duplicate | invalid | closed | not_found`. The in-process controller is the only sender.
- **Parks hold no invocation.** A sleeping task or parked tool has no process; `harness.wake()` is `active: false`
  and, on a signals-only sleep, has no `at` (examples 38, 39, 43) — which is what makes indefinite human gates safe.
- **Deferred persistence.** Partial answers and streaming output reach storage within `progress.persistWithinMs`
  (~1 s, file 06 §3), so a crash can lose progress text — never a gate receipt or a committed check outcome.
- **SQLite migrations are roll-forward only.** 1.8.0 stores indexed strings as plain text and runs schema v3; an
  engine migrates a store when it opens it and an earlier engine refuses a migrated store (corpus README, Upstream
  status). The pin discipline (Z1) follows.
- **Watches, not snapshots.** `watchDoc` / `Conversation.watch` / `watchTaskGraph` / `observeDoc` /
  `observeConversation` / `observeTaskGraph` / `observeCommits` are the whole read surface (1.5.0 removed
  `viewState`/`documentState`/`taskGraph`/`watchEvents`; example 36).
- **One clock.** `HarnessOptions.now` is the engine clock and sleeping deadlines are stored on it, so every process
  opening the storage uses the same one; controller and Harness share the composition's injected clock (example 39).
- **Background tasks.** Legal only for conversation-owned tasks (children are engine-forced non-background);
  excluded from the owning conversation's abort traversal and idle waits; still reachable by a direct
  `harness.abortTask`, which cascades through their ordinary subtree; durable across restart like any task.

## 4. The loop and the architecture

```
commitPlan(planId, plan)   one commit — validate (pi-schema), PlanDoc[planId] + jobTaskId, plan entry,
                           JobTask created parked in plan-gate, sleeping on StartRequest.key(planId)
start <planId>             one commit — GateDecision entry (planDigest) + tx.signal
  RED   (RedTask)          fresh owned conversation, role pack, attempt loop; capture check task
approve                    SpecApproval signal (carries planDigest) → spec-gate wakes;
                           JobDoc.approvedPlan + planDigest frozen inside the freezing commit
  GREEN (GreenTask)        fresh owned conversation, coding tools + audit wraps
  PROVE (ProveTask)        conversation-owned evidence check tasks in the worktree → ProofDoc
proof written              passed → promote-gate; failed → needs-human park (reason "failed")
promote                    PromoteRequest → PromoteTask (landing effect via the job backend, memo-keyed — D23) → terminal
```

**Zones and import direction** (downward only):

| Zone | Directory | Owns | May import |
|---|---|---|---|
| Admission & machine | `src/composition/` | lock + storage + `Harness.open`, registry, verb set, env callback, live settings, reconciliation, dashboard source | pi-durable (incl. storage), pi-schema, `node:*`, `proper-lockfile`, state/workflow/context/ui barrels |
| Vocabulary | `src/state/` | doc families, signal tokens, entry tokens | pi-durable DSL, pi-schema, own files |
| Workflow | `src/workflow/` | the durable task tree | state barrel, context barrel, pi-durable, pi-schema |
| Agent shape | `src/context/` | extensions, sections, tools, hooks | state barrel, pi-durable (+ `/tools`), pi-schema |
| Projection | `src/ui/` | watches rendered as plain values | state + composition barrels, own files |

Nothing outside `composition/` imports `pi-durable/storage/*`, opens a `Harness`, delivers a signal, or takes the
session lock. No Harness, storage, watch handle, or controller method crosses into `ui/`.

**Target file tree** (one intent per file, 500-line ceiling, barrels as the only cross-module surface):

```
src/state/          vocabulary
  plan.ts           PlanDoc family + PlanSeed + the uncommitted-plan sentinel
  job.ts            JobDoc: phase, gate receipts (entry, planDigest, frozen approvedPlan),
                    park receipt (reason, from, round), runs, attempts, proof + promotion receipts
  proof.ts          ProofDoc: per-check outcomes and the verdict
  sandbox.ts        SandboxDoc: workspace ref, latest, fork: "current"
  signals.ts        the five signals + plan/attempt key derivation
  entries.ts        GateDecision, PlanEvent, ProofEvent, ToolAudit, ReconciliationEvent
  backend.ts        the JobBackend port interface (D23) — pure vocabulary
src/workflow/      the durable task tree
  job.ts            JobTask supervisor: gates, spawn/join, park routing, sole JobDoc writer
  phase-runs.ts     spawn/join helpers, PhaseRun bookkeeping, the fork point
  needs-human.ts    the park: round/entry keys, the deadline memo, the wake router (retry | human | expired)
  red.ts            RedTask: owned conversation, attempt loop, capture check
  green.ts          GreenTask: owned conversation, audited coding, progress checks
  prove.ts          ProveTask: own conversation over the union view, evidence checks → ProofDoc
  promote.ts        PromoteTask: the one external effect, via backend.land, memo-keyed; abort verifies read-only
  checks/           skeleton.ts (intent → effect → outcome), capture.ts, command.ts
src/context/       agent shape
  sections.ts       `espec-plan` + `espec-job` sections rendered from committed docs by planId
  role-pack-red.ts  RED: audited write/edit/read + run_tests
  role-pack-green.ts GREEN: coding tools + audit wraps
  run-tests.ts      replay-safe progress check, plan's declared capture command only
  audit.ts          wrapTool journaling + the beforeTool boundary hook
src/composition/   machine + admission
  main.ts           openEspec: lock → SQLite → registry → Harness → root → reconcile → controller
  session.ts        one directory, one exclusive lock, one storage
  registry.ts       task/extension registry; reinstalls each admitted plan's context on reopen
  controller.ts     the nine verbs (each one commit; the abort pair is the documented exception)
  plan-digest.ts    canonical-JSON sha-256 of plan content (the one digest implementation)
  reconcile.ts      promotion reconciliation observer: read-only git probes → one entry + onReport
  backend-git.ts    the host backend: the only git in the tree (D23)
  environment.ts    SandboxDoc → ExecutionEnv, fail closed
  settings.ts       live harness settings (exposed as `machine.settings`) + the host gate policy (Z2)
  dashboard-source.ts  watches → the UI zone's plain snapshot/source
src/ui/            projection
  boundary.ts       plain snapshot/source types (incl. divergence) + verb names
  dashboard.ts      pure deterministic renderer
  main.ts           currentDashboard / followDashboard
```

Every zone directory also has an `index.ts` barrel, the only surface another zone may import.

## 5. State: doc families, signals, entries

| Doc | Kind / scope / key | Sole writer | Contents |
|---|---|---|---|
| `PlanDoc` | `espec.plan`, session family, key `planId` | `commitPlan` / `amendPlan` verbs | plan content (pi-schema typed), `jobTaskId`, `createdAt`, `amendedAt` |
| `JobDoc` | `espec.job`, session family, key `planId` | `workflow/job.ts` and its in-zone helpers | `phase`; gate receipts (`key`, `entry`, `at`, and for the spec gate `approved` + `approvedPlan.planDigest`); the park receipt (`round`, `from`, `reason`); `runs` (conversation/requestId registry); `attempts`; proof and promotion receipts; the aborted-promotion divergence record |
| `ProofDoc` | `espec.proof`, session family, key `planId` | `workflow/prove.ts` | per-check outcomes per attempt, verdict, `at` |
| `SandboxDoc` | `espec.sandbox`, conversation scope, `latest`, `fork: "current"` | the task that creates the conversation (a phase task or PROVE, D23) | workspace ref per phase conversation (worktree, sandbox, or union view — the backend's ref, D23) |

Session docs have no fork policy: nothing inherits them, they are read deliberately by key. `SandboxDoc.fork:
"current"` follows from D1's retry rule — attempt N+1 forks attempt N's conversation and must land in the same
worktree — and there is **no reconciliation document**: Z4 appends an entry, and the promotion abort path adds one
`JobDoc` receipt — never a new doc family.

| Signal | Payload | Key |
|---|---|---|
| `StartRequest` | `{ by, at }` | `planSignalKey(planId)` |
| `SpecApproval` | `{ approved, note?, planDigest }` | plan key on entry 1, `attemptSignalKey(planId, entry)` after a re-opened gate |
| `PromoteRequest` | `{ by }` | same entry rule as the spec gate |
| `RetryRequest` | `{ scope: "red" \| "green" \| "prove" }` | `attemptSignalKey(planId, round + 1)` |
| `HumanIntervention` | `{ instruction }` | plan key on round 0, then `attemptSignalKey(planId, round)` |
| `SubmissionSettled` (built-in) | the settled record | `SubmissionDraft.notify.key` = `attemptSignalKey(planId, attempt)` |

Keys are **derived, never coordinated**: the suffix comes from the committed receipt both sides read (§6), and a
consumed signal memo cannot wake a second sleep — which is why a re-park moves one key outward.

| Entry token | Where | Contents |
|---|---|---|
| `GateDecision` | root, one per verb | `planId`, `verb`, `key`, `payload`, **`planDigest`** (Z3) |
| `PlanEvent` | root | `planId`, `committed \| amended`, `at` |
| `ProofEvent` | root | `planId`, verdict, attempt, `at` |
| `ToolAudit` | phase conversation | tool name, arguments, outcome, `at` (the arguments are verbatim in the MVP; collapsing them to `{ path, sha, size }` is DECISION_LEDGER D12, deferred) |
| `ReconciliationEvent` | root | `planId`, `kind`, `targetHead`, `receiptTip?`, `sourceTip?`, `at` (Z4) |

## 6. Workflow

| Task | Version | Phases / shape | Writes |
|---|---|---|---|
| `espec.job` | 1 | `plan-gate` (sleep, `StartRequest`) → `red` (spawn, wait) → `spec-gate` (sleep, `SpecApproval`) → `green` (spawn, wait) → `prove` (spawn, wait) → `promote-gate` (sleep, `PromoteRequest`) → `promote` (spawn, wait) → `terminal` \| `needs-human` | `JobDoc` |
| `espec.red` | 1 | one phase + attempt loop: create/fork owned conversation, admit prompt (`requestId` + `notify`), sleep on `SubmissionSettled`, spawn capture check, join `allSettled` | its checkpoint only |
| `espec.green` | 1 | same shape, coding pack, progress checks as capability calls | its checkpoint only |
| `espec.prove` | 1 | no agent: own task-owned conversation over the union workspace (D23), create conversation-owned checks in it, join fail-fast group one `allSettled` wait at a time, independent evidence as one wait | `ProofDoc` |
| `espec.promote` | 1 | one phase: memo key → backend `land` → receipt; on resume, `backend.verify` instead of re-running; abort handler the same, settles `aborted` with `effectStatus` | its memo only |
| `espec.check.command` | 1 | one phase: `runtime.env()` → command → typed outcome `{ passed, exit, outputRef }` | its outcome only |
| `espec.check.capture` | 1 | RED's evidence: same shape, asserts the capture failed appropriately | its outcome only |

Versions start at 1 with **identity `migrate`** stubs (Z7): a clean build has no legacy checkpoints, and the seam
exists so the first real bump is a normal change. Bumping a version stays a contract change for every parked
checkpoint of that task.

**Z2 — deadlines on every human gate and park.** `gateTimeoutMs` (host policy, §8) is snapshotted into the
`JobTask` input at admission. When set, each gate sleep and each `needs-human` park commits:

```
const until = await runtime.memo(`gate.until.${key}`, runtime.now() + gateTimeoutMs, ctx);
return { status: "sleeping", checkpoint, signals: [token.key(key)], until };
```

The memo is first-write-wins, so a rerun (wake, registry publication, crash) cannot slide the deadline — example
44's `approvals.until` pattern, per park. A wake with reason `expired` (or `readSignal` returning `{ kind:
"expired" }`) routes into `needs-human` with park receipt `reason: "expired"`, distinct from `"failed"`,
`"budget"`, `"disapproved"`, and `"promote-unsatisfied"`, so an intervention can re-open the gate and a retry can
re-run the phase. When unset, no `until` is committed: the park is signals-only, `harness.wake()` is inactive with
no `at`, and the job sleeps indefinitely (example 38's hibernation-compatible shape). Clock: `runtime.now()`, the
one the controller stamps receipts with (example 39).

**Z3 — the decision binds to plan content.** Every gate verb's commit writes `planDigest = sha256(canonicalJson(
PlanDoc content read in that commit))` into its `GateDecision` entry. `SpecApproval` carries the same digest, and
the spec-gate handler records it in `JobDoc.approvedPlan.planDigest` **inside the freezing commit**, beside the
plan it froze. The chain — entry, signal, receipt, frozen content — is evidence, not a gate: no verb refuses on a
mismatch, because `amendPlan`-before-`approve` is already resolved by re-reading the plan inside the freeze commit.
What it closes is example 44's footgun at plan level ("an approval binds only to the arguments the gate saw"): an
audit can prove which plan content a decision acted on, and the dashboard may show decision-digest vs
current-plan-digest for free.

**Promote + reconciliation contract (Z4).** `PromoteTask` is conversation-owned in the GREEN conversation (so
`runtime.env()` resolves the worktree), memoizes its effect key first-write-wins before running `backend.land`, and
on resume verifies with `backend.verify` (reads only: worktree tip, `merge-base --is-ancestor` against the target)
instead of re-merging. Its receipt records `{ branch, target, tip, preEffectTip, at }`. `JobDoc.runs` — `phase`,
`attempt`, `conversationId`, `requestId`, `startedAt` — is **the** canonical conversation-discovery mechanism:
deterministic, already committed, no inference from commit details (D1); `observeCommits` is a tick source for
projections, never a way to find a conversation. Only a *completed* `PromoteTask` mints a promotion receipt — a
landed merge is never read as proof.

**Z4 completed at the source: the abort handler.** `PromoteTask` declares a real `abort` handler, so the one window
Z4 could previously only observe is journaled at the moment it opens. The engine facts that make this the right
stamp: an abort handler runs in a fresh invocation *after* the abort mark, once the task's ordinary owned work
drains; it may commit, read, and run effects — the durable-abort-mark write block applies only to run-mode
invocations (`scheduler.js` `#gated`, ~2825–2848); it cannot commit a waiting or sleeping state (`validateSleep`,
~3018–3025); and returning without a terminal outcome faults the task (~2280–2300). So the handler performs the
same read-only verification resume already does — worktree tip against `merge-base --is-ancestor` of the declared
target, reads only, never a git effect — and commits `{ status: "aborted", result: { effectStatus: "landed" |
"not-landed" | "unknown" } }`. The task's own outcome is durable and is exactly what `JobTask` reads when it joins
the child. `JobTask`, when a joined promote outcome is `aborted` with `effectStatus` `landed` or `unknown`, commits
the divergence record on `JobDoc` in the same commit that settles the job — the same verdict shape
`ReconciliationEvent` carries (`{ kind, targetHead, receiptTip?, sourceTip?, at }`, §5); a `not-landed` abort records
none, and
an aborted promote still mints no receipt. This is example 40's `cancel()` analog (corpus file 07: `cancel` reads
the checkpoint or the memo and cancels by the durable key) and Hearth-Pi's unknown-outcome receipt doctrine applied
*at the source*. Honest limit: a crash between the effect and the abort handler still leaves only the host-open
reconciliation pass as the backstop — the handler closes the abort path, not the crash path.

**Z8 — the job backend (D23).** One backend per job, selected at `commitPlan` (default `host`) and frozen into the
`JobTask` input; the backend owns workspace provisioning, env resolution, landing, read-only verification, and
teardown. `prepareJob` provisions a feature branch (deterministic from `planId`) and two worktrees detached at the
job's base commit — RED scoped to `/spec`, GREEN to `/src` (T0 path scoping on host, real mounts on sandboxes) —
plus the union view PROVE's own conversation references. Landing applies each worktree's diff to the branch in
`/spec`-then-`/src` order, then merges to the target: conflict-free by construction. The `JobBackend` interface is
state vocabulary; git lives only in `composition/backend-git.ts`; `workflow/promote.ts` keeps the sandwich and calls
`land`/`verify`; `reconcile.ts` calls `verify` and remains the sole `ReconciliationEvent` writer. Recovery mode is
declared by the backend and follows agent placement: host and `sbx` are host-driven (clean recovery); `sbx-detached`
and `remote` are detached runners (D24, post-MVP). The remote tier's durable boundary is the branch: the runner
pushes, espec awaits the push, and the sandbox is never load-bearing.

## 7. Agent shape (context zone)

- **Sections.** `espec-plan` and `espec-job` render committed `PlanDoc`/`JobDoc` by `planId` into every phase
  request: same document → same render → same prompt, reproducible and prompt-cache friendly (D1). Proof reaches a
  phase by reference through the `JobDoc` receipt, never by transcript; no section renders conversation history.
- **Role packs.** `espec-red` (audited `read`/`write`/`edit` + `run_tests`) and `espec-green` (coding tools + audit
  wraps), applied per conversation with `configure()`. RED writes its suite: its product *is* the failing-tests
  evidence the spec gate approves, so a read-only RED would invert who authors the spec.
- **`run_tests`.** The only `replay: "safe"` tool: it runs the plan's declared capture command, takes **no** command
  argument, prefers the frozen approved plan over a later amendment, and fails closed without a command or plan
  context. A model-chosen command would be unforced suggestion wearing a tool's clothes.
- **No `afterRun` tests hook.** Example 32's `afterRun` `RunTests` hook task is the pi-native tests-after-edits
  primitive, considered and rejected: GREEN's self-verification is a progress check and PROVE is the authoritative
  evidence gate (D6), so an afterRun tests-task would duplicate the gate.
- **Audit wraps.** `wrapTool` journals a `ToolAudit` in the phase conversation; a `beforeTool` hook enforces the tool
  boundary (example 44's gate shape, no human in the MVP path). Unaudited mutating tools do not exist in a pack.
- `onYield` continuations stay out (§13): the stopping rule is the phase attempt budget, which lives in
  `workflow/` and may not be imported by `context/`.

## 8. Composition

**Open order** (load-bearing): lock and storage → registry (coding tools, sections, tools, all tasks) → reinstall
every admitted plan's context by scanning `PlanDoc` (the registry is process state, plans are durable, so a reopen
must resolve parked jobs' definitions before scheduling resumes) → `Harness.open(storage, { models, registry,
settings, env, now, telemetry?, onReport })` → `harness.root()` → reconciliation pass → `controller`. Nothing in the
open path runs workflow code; scheduling is enabled by the first call that needs it.

**One storage file; host tables only by exception.** The session is one SQLite file under one exclusive lock,
forever: engine state — docs, entries, tasks, signals, memos — *is* the journal, and there is no separate
application database beside it. If host tables ever become necessary, the trigger is machinery pi-durable's task
vocabulary cannot express — a prose-steering inbox of raw events needing classification; notification delivery state
for the remote tier (push receipts, retries) — never convenience and never duplicated truth. Host tables then carry
an `espec_` prefix on the same connection, are opened only by `composition/` (the sole zone that may touch storage,
rule 3), and never model state the engine already owns; anything a host table must make true for the engine is
committed by a normal engine commit carrying a deterministic `requestId`. This is pi-durable-bot's shared-file
`gw_`/`bot_`/`pi_` namespace split and its "what the engine keeps is stored only there" rule, carried to one SQLite
file.

**Pin discipline (Z1).** All five `@earendil-works/*` packages are pinned at exact `1.8.0`. A bump is a coordinated
five-package change plus the seeded-store upgrade drill (§10.2): the packages are mutual transitive dependencies in
pnpm, so nothing moves alone, and SQLite migrations roll forward only (§3) — a store touched by a later engine is
refused by an earlier one.

**Verbs** — each is one atomic commit; the abort pair is the sanctioned exception:

| Verb | The commit's contents | Key |
|---|---|---|
| `commitPlan(planId, plan)` | validate seed; `PlanDoc` (content + fresh `jobTaskId` + `gateTimeoutMs` snapshot on the task input); `PlanEvent`; `tx.createTask(JobTask)` parked in `plan-gate` | `planSignalKey(planId)` |
| `amendPlan(planId, plan)` | rewrite `PlanDoc` content; `PlanEvent` | — |
| `start(planId)` | `tx.signal(StartRequest)` → `tx.appendEntry(GateDecision{planDigest})` | plan key |
| `approve(planId, {approved, note?})` | `tx.signal(SpecApproval, …, planDigest)` → `GateDecision` | last receipt's `entry` |
| `promote(planId)` | `tx.signal(PromoteRequest)` → `GateDecision` | last receipt's `entry` |
| `retry(planId, scope)` | `tx.signal(RetryRequest)` → `GateDecision` | park round |
| `intervene(planId, instruction)` | `tx.signal(HumanIntervention)` → `GateDecision` | park round |
| `abortJob(planId)` | `GateDecision` (intent) **then** `harness.abortTask` (cascade is the outcome) | — |
| `cancelPlan(planId)` | same shape on a parked/backlog job → `aborted` | — |

Each gate verb first validates, **outside** the commit, that the job is parked in the phase it addresses (reading
`JobDoc` with `harness.snapshot()` — composition must never `tx.doc()` a `JobDoc` member, rule 2). A signal to a
non-sleeping task is latched by the engine, so an early `approve` would otherwise authorise a gate nobody saw.
Wrong phase ⇒ typed refusal, zero writes. Commands serialize through a promise queue; aborts jump it, wait for the
in-flight command, then wait for the terminal receipt.

**Settings.** Two live holders in `src/composition/settings.ts`: `createLiveSettings()` wraps `HarnessSettings` and
is passed to `Harness.open` as a getter (retry, compaction, progress, restartLimit); `createHostPolicy()` holds
`{ gateTimeoutMs?: number }`. The live holder is part of the machine: `openEspec` returns
`machine.settings.update(next)` — the same holder whose `current` getter went to `Harness.open` (a host may pass
its own; absent, the composition creates one) — so retry, compaction, progress, and `restartLimit` tune
mid-session without a reopen, because the engine reads settings at each use. The operational reason is concrete:
tuning `restartLimit` during a flaky long run should not require closing the machine. The division is deliberate:
harness policy fields tune live; `gateTimeoutMs` remains a per-job fact snapshotted at admission (Z2, below).
**Deviation from the brief, forced by the typings:** `gateTimeoutMs` cannot ride `HarnessSettings` — the type is
closed and `resolveSettings()` copies a fixed field list, so a host field would be silently dropped and
`runtime.settings` would never see it. The workflow cannot read `composition/` either, so the controller snapshots
`gateTimeoutMs` into the `JobTask` input at `commitPlan` and the task memoizes `until` per park from it. Accepted
consequence: the deadline is a durable per-job fact, so changing the holder affects jobs admitted afterwards;
re-arming a parked job's deadline would be a new verb (deferred).

**Telemetry (Z6).** `openEspec` accepts an optional `telemetry` of `HarnessOptions["telemetry"]` and passes it
straight through; the default is none. The engine's own admission and phase instrumentation is content-free and
needs no adapter, so tracing is a host decision, not a design constraint (§13).

**Environment.** `env(target)` resolves the conversation's committed `SandboxDoc` and builds an `ExecutionEnv`, or
returns `undefined`: no sandbox doc ⇒ no environment ⇒ every tool and check fails closed. Checks run in the phase
workspace because the check task is conversation-owned there (§3); the callback never runs on the Session line and
never invents a workspace. Under D23 the build goes through the job backend: the callback resolves the committed ref
with `backend.envFor(ref)`, so host scoping, microVM bridges, and mounts are one seam.

**Job backend (D23).** `composition/backend-git.ts` is the host backend: `prepareJob` (feature branch + two
detached worktrees + union view), `envFor` (a scoped `ExecutionEnv` per ref), `land` (apply both diffs to the
branch, merge to target), `verify` (read-only probes), `close`. It is the only file in the tree that invokes git;
`reconcile.ts` and `workflow/promote.ts` reach it through the `JobBackend` port. The sandbox backends behind the
same port are post-MVP.

**Reconciliation observer (Z4).** `src/composition/reconcile.ts` is one intent: after the host opens and after each
abort verb settles, compare the promote target against the promotion receipts and surface any divergence. The
target resolves from `PlanDoc.workspace` → worktree → repository checkout, and the probes are **read-only** git
(`rev-parse`, `merge-base --is-ancestor`), never a write. Outcomes: `consistent` (target head is the receipt tip or
descends from it), `landed-unreceipted` (the worktree tip is an ancestor of the target head but no completed
promotion receipt exists — the abort-past-mutation window), `target-diverged` (the receipt tip is not an ancestor:
somebody else moved the target), `unknown` (missing worktree, dirty repository, git unavailable). On any divergence
it appends one `ReconciliationEvent` on the root conversation and reports through `onReport`, first reading the
root's existing reconciliation entries **and** the job's committed divergence record (§6), so the same
`{ planId, targetHead }` is recorded once whichever path journaled it — the abort handler at abort time, or this
pass as the crash backstop. It never mutates `JobDoc`/`ProofDoc`, never auto-fixes, never blocks the loop. This is
the one sanctioned **read-only** external probe outside `workflow/`, and its guard lands with the file.

**Dashboard source.** `dashboard-source.ts` turns watches into the UI zone's plain source: `observeDoc` for
plan/job/proof, one `observeTaskGraph` inspection per frame, `observeCommits` as a tick source only (a frame
trigger, never a way to find conversations), and the latest reconciliation verdict. Phase conversations come from
`JobDoc.runs` (§6) — deterministic, already committed, no inference from commit `details.conversationId`. It
returns plain values and verb *names* — no Harness, storage, or watch handle.

## 9. UI projection and boundary

`src/ui/` renders; it never writes and never names the engine (rule 7). `boundary.ts` carries plain snapshot types
(plan summary, phase, gate receipts, park reason, phase runs, attempts, proof verdict, task facts, verb names, and
the optional `divergence` field); `dashboard.ts` is a deterministic pure renderer; `main.ts` exposes
`currentDashboard` / `followDashboard`. The no-verb property is tested with a controller that records **and refuses**
every method, so a projection that quietly gained a capability fails the suite instead of passing through dead code.
Because verbs are single commits, no client ever needs anything but a verb: a CLI, a `pi-tui` renderer, an HTTP
endpoint, or a remote adapter is an adapter over the same nine verbs (D5; transports deferred, §13).

The verbs are the whole interface; the client-facing *surface* should nevertheless be a named, narrow contract
rather than implicitly the whole composition barrel, which also exports `openEspec`, the live-settings handle, and
the host handle. Two candidate shapes are recorded, neither chosen: a thin gateway facade module in `composition/`
that serializes client calls onto the existing command queue, or a port interface typed in `state/` vocabulary with
the implementation injected at composition — the `JobBackend` port pattern (D23) applied to admission. The decision
belongs with the remote tier (D18) and lands when the first non-process client is built; until then a client is a
local adapter over the nine verbs and D5's rule holds unchanged.

## 10. Guards and the test bar

**10.1 Architecture guards** (`tests/guards/architecture.test.ts`, run by `node --test` alone). Two things a text
proxy cannot be trusted with run as an AST pass over the TypeScript compiler API (`typescript` is already a
devDependency): the sole-writer/`tx.doc` receiver detection (rule 2) and the import allowlist (the import half of
rule 10); every other rule stays a named text assertion. The AST pass makes aliases detectable:
`const j = job; j.park = …` and `const t = tx; t.doc(JobDoc, …)` are now violations, not review notes. Each rule is
a named assertion; the guards land in the same change as the first code that can cross a boundary.

1. Only `workflow/` defines tasks; every name is `espec.`-prefixed; every definition declares `version` and
   `migrate`, and a bumped version's migrate is not a bare cast.
2. Each doc family is materialized and written only by its sanctioned files (`PlanDoc` ← controller verbs, `JobDoc`
   ← `workflow/job.ts` + `phase-runs.ts` + `needs-human.ts`, `ProofDoc` ← `workflow/prove.ts`, `SandboxDoc` ← the
   phase task creating the conversation). **One sanctioned cross-family read:** `workflow/job.ts` reads `PlanDoc`
   with `tx.doc(...)` inside the commit that freezes `approvedPlan`, so the plan it freezes is the plan that commit
   saw. It is the fourth sanctioned read in the tree and the only one inside a commit; the guard allows it, and
   `AGENTS.md` rule 2 must name it in the same change.
3. Only `composition/` imports storage, takes the session lock, or calls `Harness.open`.
4. Only `composition/controller.ts` delivers signals (`harness.signal` / `tx.signal`).
5. Only `workflow/checks/` runs external verification commands, with two sanctioned exceptions:
   `context/run-tests.ts` (replay-safe, plan-declared command), and `workflow/promote.ts`, which calls the
   host-injected job backend's landing (`git` appears only in `composition/backend-git.ts`, D23).
6. **New:** git's probes live only in the job backend; `composition/reconcile.ts` calls `backend.verify` and is the
   sole `ReconciliationEvent` writer.
7. **New:** `sha-256` appears only in `composition/plan-digest.ts`, and every `GateDecision` write carries a digest.
8. **New:** no `??=`-style partial document writes: the guard asserts the token `??=` appears in no `src/` file —
   crude, implemented, and deliberately stronger than the doc-writing set the rule needs (risk #12508).
9. **New:** every `workflow/` sleeping state carrying `signals` comes from one of the two park helpers
   (`gate-sleep`, `parkForHuman`), so the deadline memo cannot be bypassed.
10. Per-zone import allowlists; within-zone imports only through barrels; every file opens with a ≥2-line intent
    comment; 500-line ceiling; one heading per file; UI files import only their own files plus two barrels.
11. **New:** `background: true` appears exactly once in the system — the controller's `commitPlan` `createTask` of
    `espec.job`, the one sanctioned anchor detaching the job tree from the root conversation's lifecycle (engine:
    background is legal only for conversation-owned tasks and excluded from ordinary abort traversal;
    `harness.abortTask` still reaches it and cascades). Nowhere else is any task creation background; the cascade
    below the anchor is load-bearing (§3).

**Where the proxies stop, and where they no longer do.** The two holes the v2 guards documented are closed: the
import allowlist and the sole-writer/`tx.doc` receiver detection are the AST pass, so `const t = tx;
t.doc(JobDoc, …)` and `const j = job; j.park = …` are now violations rather than review notes. Everything else stays
a text assertion, and each remaining limit is documented at its rule — a receiver bound through a call
(`pick().park = …`) or a dynamically built specifier is still invisible, and review owns what a proxy cannot see.
**Coding rule complementing the proxies (risk #12508):** document writes assign whole fields — `job.runs.push(x)`,
`job.park = receipt` — never `(doc.x ??= {})[k] = v`, whose write the engine can silently drop; the guard now
asserts the token `??=` appears nowhere in `src/`. Amending any rule is an `AGENTS.md` change first: contract,
guard, and the crossing code ship together.

**10.2 Fault drills as product tests (Z5).** Failure-path drills are acceptance tests, not extras; each names the
window it proves.

| Drill | Asserts |
|---|---|
| Crash between a check's effect and its outcome commit | rerun reruns the command with no duplicate journaling; evidence appears once |
| Crash between the promotion effect and its outcome commit | resume verifies instead of re-merging; no second merge |
| Abort mid-promotion | the abort handler settles `aborted` with `effectStatus` `landed` / `not-landed` / `unknown`; a landed or unknown effect leaves a divergence record on the job, and a crash before the handler still leaves reconciliation as the backstop, reporting `landed-unreceipted` once |
| Duplicate-signal storm (same key N times) | one `delivered`, rest `duplicate`, exactly one receipt and one advance |
| Restart/reopen with a live run | `restartLimit` accounting charges the crash; work resumes from committed intent |
| Restart/reopen with a parked gate | receipts intact; a delivered signal wakes the same sleep; the deadline did not slide |
| Deadline expiry | fake clock at `until` ⇒ wake `expired` ⇒ park `reason: "expired"` ⇒ intervention re-opens the gate |
| Seeded-store upgrade drill | a store written by the pinned version opens under it and reads identically; a store migrated forward is refused by the earlier pin (pin discipline, Z1) |
| Reconciliation idempotency | two passes over one divergence append one entry |

Plus the loop tests the v2 build established and this design keeps: the end-to-end loop on a real git repository,
the frozen approved plan (an amendment landing at commit time wins; a stale out-of-commit read cannot), `run_tests`
pinning, admission and validation refusals, durably parked gates across close/reopen, and the fail-closed env.

**10.3 Mechanism specs (D22).** The two crash-critical mechanisms carry plain-TLA+ specs in `spec/`,
model-checked with TLC (`scripts/tlc.ts`, wired as `pnpm tla`; Java 11+, excluded from `pnpm test`):
`Gates.tla` — gate sleep on derived keys, duplicate delivery, re-opened-gate entry counting, the park and its
deadline expiry, `CrashAndRestart` — lands with Phase 2; `Promote.tla` — the effect sandwich as a program counter,
every crash window, read-only verification as the recovery probe — lands with Phase 6. The drills (§10.2) stay the
acceptance bar; the specs prove the interleavings the drills sample. A spec changes in the same change as the
mechanism it models and was mutation-validated on introduction (deliberately broken, TLC failed). Precedent: the
pi-durable-bot wake bug — a crash between taking a wake and journaling its decision produced a different wake ID on
restart and a duplicate submission; TLC found it before shipping did. The specs model the machine only; the
model-in-the-loop phases and the human spec gate are untouched by them.

## 11. Risk register

| Upstream issue (2026-12-08) | Effect if hit | How the design routes around it |
|---|---|---|
| #11846 in-memory awaits across restarts hit `restartLimit` | a waiting phase dies instead of resuming | every cross-task wait is a **sleeping park** on a committed signal (`SubmissionSettled`, gates) — no phase holds an in-memory await across a restart (examples 38/43) |
| #12508 `(doc.x ??= {})[k] = v` drops writes silently | lost receipts | the whole-field coding rule and its implemented `??=` text assertion (§10.1) |
| #12181 a restart mid-answer can leave a progress delta that makes `pi.live` unreadable | a projection throws | the dashboard reads committed docs and task-graph facts, never `pi.live`; outcomes come from submission records and entries |
| #12414 a truncated tool call settles `done` with no text and no result | a phase "answers" with nothing | phases validate the answer entry (non-empty assistant text); an empty answer is `unanswered` and counts as a failed attempt, not evidence |
| #12914 compaction deadlock past the context window (closed not_planned) | a long conversation stalls | each phase gets a **fresh** bounded-attempt conversation; compaction thresholds stay an explicit deferral (§13) |
| #12828 `StoreStorage.open` UNIQUE collision (SQLite unaffected) | n/a here | the MVP is SQLite-only |
| Discussion #12906 Chord `PathError` under concurrent dispatch; `SqliteStorage.checkGlobalIds` on aborted-stream replay | flaky commits under concurrency | one owning process, verbs serialized on a promise queue, aborts jumping it; no concurrent writers by construction |
| Six breaking releases Oct–Dec 2026; issues auto-closed untriaged | a `latest` install breaks the build | Z1 exact pins on all five `@earendil-works/*`; the upgrade drill is a coordinated five-package change |

Not upstream, still on the register: the read-only git probe in `reconcile.ts` is a heuristic over a working tree a
human may be using (dirty index, detached HEAD, missing worktree), hence `unknown` as a first-class outcome and
never an automatic fix.

## 12. Honest annotations

Carried forward unchanged; the design must not overclaim.

- **RED/GREEN separation is an architectural bet, not an established result.** No published ablation isolates a
  dedicated test-authoring agent as the win; HarnessTax (December 2026) moves cost more than success and Pi's
  four-tool set sits on the Pareto frontier. Plan the single-conversation ablation — one conversation does both —
  judged by the same PROVE evidence.
- **Gates make the verdict deterministic, not the model's output.** Keep the claim that precise.
- **Our claim is enforcement, not artifact presence.** ESEM 2026 found spec artifacts in PRs did not reduce defects;
  artifacts plus mechanical gates plus a human gate is a different claim.
- **Passing tests ≠ intent.** NIST CAISI recorded an agent passing by commenting out an in-code assertion; the human
  spec gate stays load-bearing forever.
- **Failure-as-evidence is our convention** (example 32): a failed check is a completed task with `result: false`, and
  the supervisor decides what that means. No engine semantics hide in that sentence.
- **Text-proxy guards are tripwires**, not proofs (§10.1): their evasions are documented and review owns the rest.
- **The two-worktree landing is conflict-free by construction (D23)** — that is a property of mount/path
  separation, and a backend that violated the separation would forfeit the guarantee; PROVE's union view is the
  evidence, and D24's detached tiers inherit it.

## 12a. Investigated and rejected — December 2026

Alternatives that look attractive in isolation and were rejected against the engine, recorded with their citations
so nobody re-litigates them from a blog post.

- **Signal-driven abort (dissolving the abort pair).** Rejected: a task that is `waiting` on children cannot also
  sleep on signals, so an `AbortJob` signal delivered during a live phase is latched but inert until the phase
  settles on its own; `harness.abortTask` interrupts live work immediately — the mark ends the parked state, the wait
  redefines to live-owned-work-only, and the abort handler runs (`scheduler.js` ~3030–3058, ~1961–1969). The abort
  pair is therefore engine-forced and correctly read as the effect sandwich (intent commit → abort effect → cascade
  outcome), not as debt.
- **`ProveTask` owning the checks (unlocking native `policy: "failFast"`).** Rejected: making `ProveTask`
  conversation-owned in GREEN's conversation so its check children become task-owned would satisfy the
  owner-conversation rule and pass the strict ownership check (`member.owner === waiter.id`, `scheduler.js`
  ~2437–2443), but it buys nothing for the case that matters: the engine's `failFast` triggers on task **faults**
  (non-completed outcomes), while a check exiting nonzero settles `completed` with `passed: false`, so domain
  fail-fast still requires manual sequencing. It would only add fault-level short-circuiting at the cost of a
  supervisor waiting on a non-owned task and an ownership graph that no longer mirrors the workflow. The engine's
  `failFast` is fault-scoped; espec's is evidence-scoped.
- **Steering for live-phase intervention (`SubmissionDraft.whenBusy: "steer"`).** Rejected for the MVP: a steer
  queues in `pi.inbox` and lands at a post-tools/final boundary, but the phase task parks on `SubmissionSettled` of
  the **original** submission; a steered follow-up run settles with nobody waiting on it, so the phase would advance
  on run 1 while run 2 is still live. Making it safe needs a second settled-wait per steer; fork-based intervention
  (D1) stays. Engine fact verified here: admission checks `pi.live.run`, not the owner task's park state, so a steer
  can be admitted while the owner is parked.

## 13. Deferred

| Deferred | Why / where the recipe lives |
|---|---|
| Spec kits, `/spec` boundary, CTRF envelope, F2P/P2P baseline | DECISION_LEDGER D7–D17; unchanged by this document |
| Sandbox tiers, `WorkspaceBackend` port, T0/T1 scoping | DECISION_LEDGER D13; the MVP env callback is its seam |
| Remote tier: Durable Object per job, branch as work boundary, push notifications | DECISION_LEDGER D18–D21; the nine verbs are the whole wire protocol |
| Detached-runner phases (D24) | a detached phase memoizes its launch id, parks on a `PhaseReported` signal, and recovers by probing the runner instead of relaunching; post-MVP, after the sandbox backends (Z8) |
| TUI/CLI client | `src/ui/` is the read side; a `pi-tui` renderer over `boundary.ts` needs no engine access |
| Plan-drafting assistance | a future client of `commitPlan` (D3), never a replacement |
| Abandoned-plan expiry; re-arming a parked job's deadline | a new verb (`expireJob`/`armDeadline`) writing a `JobDoc` field — needs a writer decision |
| Compaction threshold values | unset in the MVP: fresh phase conversations keep the working set small (#12914) |
| Subagent tool | example 43: foreground, replay-safe, task-owned child conversation, `requestId` + `notify` dedupe |
| `onYield` self-verification continuations | the stopping rule is the phase budget in `workflow/`, which `context/` may not import |
| Live-phase steering (`SubmissionDraft.whenBusy: "steer"`) | the phase parks on the **original** submission's `SubmissionSettled`, so a steered run settles with nobody waiting — a race, not a policy (§12a); fork-based intervention (D1) stays |
| Maintenance holds (a drain/resume verb pair) | after the `pi-durable-subagents` pattern; a hold admits no new phase without mutating a running job, which is a new verb family, not a controller tweak |
| Laminar tracing | `telemetry` is a pass-through seam today; `lmnr` ships an extension recipe, and the pitfall to record is that explicit per-conversation extension selection bypasses `instrumentModules` |
| Read-only `Harness` viewers (`readOnly: true`) | a second Harness over a synced copy is the documented shape; the MVP keeps one owning process |
| Version bumps | Z1: a coordinated change across all five `@earendil-works/*` plus the seeded-store upgrade drill; the packages are mutual transitive dependencies (pnpm), so nothing moves alone |
