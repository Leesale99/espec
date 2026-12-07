# espec — v2 design record (engine-native on pi-durable)

The design record that `AGENTS.md` enforces; current progress lives in `docs/HANDOFF.md`.

## 1. What this project is

**espec** is an "Executable Specification" harness: mechanical boundaries around an agent loop that make the output predictable, deterministic, and provable. The move is from "enhance the agent with capabilities" to "build a system outside the agent loop and mechanically prove the output matches requirements." Rules are code, not markdown suggestions; tests run outside the implementer agent's reach.

The system has two parts: the workflow harness (this repo) and specifications in code. The loop:

```
commitPlan → start → RED (agent) → approve (spec gate) → GREEN (agent)
           → PROVE (no agent; mechanical) → Proof → promote (promotion gate)
```

The harness is built **natively on pi-durable** (`@earendil-works/pi-durable@1.8.0`): the workflow *is* durable task code — a supervisor `JobTask` holding gates and spawn/join decisions, phase tasks owning agent conversations, evidence check tasks, session doc families, and typed signals for every human gate. Humans steer only through signals; agents get context only as sections over committed documents.

## 2. Design lineage and basis

**Lineage.** Supersedes the *wrapper orchestrator* sketch in `docs/archive/DIP_ENGINE_NATIVE.md`: we no longer wrap the engine from `core/`; the workflow is expressed **as** pi-durable primitives — tasks, documents, signals, forks, conversations, extensions, tools, hooks. The platform/machine split from `docs/archive/DIP_ENGINE_NATIVE.md` §3 survives unchanged: the durable *programming model* is platform; storage, `Harness.open`, and resume stay behind the composition root.

**Research basis.** `docs/research/pi-durable/` — blog post, v1.0.0 package sources, all 31 test examples, the durable coding-agent experiment, and the full 1.0.0→1.8.0 API delta. The design targets the **installed 1.8.0** vocabulary, not the blog's 1.0.0 vocabulary; `docs/research/pi-durable/06-version-delta-v1-to-v1.8.md` is the API reference — non-negotiable before writing code or trusting any example or blog snippet.

**Semantics the decisions rely on.** Tool idempotency is `replay: "safe"` (default `unsafe`): a safe call interrupted by a crash reruns from committed intent without re-running `beforeTool`, while an unsafe call is reported to the model as interrupted with its partial output. Values that must survive a retry go in `memo()` (first write wins).

## 3. The loop as engine code

```
composition root (per experimental/durable/runtime.ts)
  session dir + lock → openNodeSqliteStorage → createRegistry()
    → install: coding tools, operator/subagent extensions, Job + phase + check tasks
  Harness.open(storage, { models, registry, settings (live getters), env (sandbox lookup), onReport })
  root = harness.root(ctx, { agent })            // main conversation, id 1

commitPlan (controller verb): one atomic commit — validate plan (pi-schema seed),
                              PlanDoc[planId] incl. jobTaskId, plan entry,
                              tx.createTask(Job, { planId }) parked in plan-gate
                              sleeping on StartRequest.key(planId)
start <planId> (any client): one commit — GateDecision entry on root +
                              tx.signal(PlanDoc[planId].jobTaskId, StartRequest, planId, ...)

JobTask (the loop; gates, spawn/join, and park routing):
  plan-gate   → sleeping on StartRequest signal
  red         → create RedTask (owns the RED conversation), waiting on it
  spec-gate   → sleeping on SpecApproval signal (entry 1 = plan key,
                a re-opened gate = its entry-scoped key)
  green       → create GreenTask (owns the GREEN conversation), waiting on it
  prove       → create ProveTask → plan-declared command checks over the one
                `espec.check.command` task; failFast joined one allSettled wait
                at a time, independent evidence as one allSettled wait
  promote-gate → sleeping on PromoteRequest signal (same entry rule)
  promote     → create PromoteTask (git effect, memo-keyed idempotency,
                conversation-owned), waiting
  needs-human → router: RetryRequest{scope} commits gates.retry and re-runs
                that scope; HumanIntervention commits gates.human and routes
                to the park's recorded `from` (a phase with feedback,
                "spec-gate" re-opened, or "promote" re-checked)
  terminal    → job proved | aborted

Phase conversations (RED/GREEN): task-owned; context built by sections rendering
committed PlanDoc/JobDoc (proof reaches a phase by reference through the JobDoc
receipt); capabilities via configure() (tools/extensions/instructions/cwd);
worktree via SandboxDoc (fork: "current", resolved per tool call by the env
callback — no sandbox → no environment → tools fail closed).
Submissions from workflow code always carry deterministic requestIds and
notify { taskId, key } so the owning task sleeps on SubmissionSettled.
Human gates are typed signals with deterministic keys — never prompt strings.

Clients (TUI/CLI/dashboard/remote): projections only — Conversation.watch(root) +
ConversationTranscript, watchDoc(Job/Plan/Proof), watchTaskGraph(), observeCommits
for conversation discovery. One writer process owns the storage; clients attach
through it (Cloudflare Durable Object shape for remote).
```

**Checks and `PromoteTask` are conversation-owned.** 1.8.0 requires a child task to live in its owner's conversation, so a check that has to run in the phase workspace (and `PromoteTask`) is created with `ownership: { kind: "conversation" }` on the phase conversation rather than as an ownership-tree child of the phase task. Its aborts still cascade (job → phase task → its conversation → its checks), and `runtime.env()` resolves the phase's `SandboxDoc` because the check runs there.

**The abort pair is the one two-commit verb.** `abortJob`/`cancelPlan` commit a typed intent `GateDecision` entry, then call `harness.abortTask` (1.8.0 has no `tx.abortTask`); the engine's atomic abort cascade is the outcome.

**Parks route back into the loop.** `needs-human` is not a sink. On a `RetryRequest { scope }` the supervisor commits `gates.retry { key, scope, at, round+1 }`, sets `phase = scope`, and re-enters that phase; on a `HumanIntervention { instruction }` it commits `gates.human { key, instruction, at, round+1, from }` and routes to the park's own recorded `from`: a phase re-runs with the instruction as feedback, `"spec-gate"` re-opens the gate at its next entry (the human decides again), and `"promote"` re-enters the promote handler, which fails closed into another park when its prerequisites are still missing. The round is derived from the two receipts inside the parking commit, so repeated failures advance monotonically instead of re-sleeping on a consumed key. A supervisor-level re-entry forks the phase's latest registered conversation and seeds its attempt at `attempts[phase] + 1`, which grants a fresh internal budget: the budget bounds one unattended run, and a human-sanctioned re-run starts a new one.

**Gates are entry-scoped.** A gate receipt records the `entry` it answered (absent means 1). The first entry keeps the plan key, so every pre-existing parked gate and every first visit is untouched; a gate a human re-opened sleeps on `attemptSignalKey(planId, entry)`. The sleeping gate and the `approve`/`promote` verb derive the entry from the same committed receipt, so they cannot disagree.

**`failFast` is sequenced manually.** 1.8.0 refuses `policy: "failFast"` for tasks the waiter does not own, and a check exiting nonzero settles `completed` with `passed: false` — its failure IS the evidence, not a task fault. So the fail-fast group is joined one `allSettled` wait at a time with the rest skipped on first failure, while independent evidence runs as one `allSettled` wait.

## 4. Decisions

### D1 — Phase conversations are fresh and task-owned; forks are for intra-phase branching (settled)

RED/GREEN (and any future phase role) are created as fresh conversations owned by their phase task, with context built exclusively by sections rendering committed documents. They never inherit transcript history from the root.

Rationale:
- A fork hands the phase agent the plan as prose discussion — the "unforced suggestion" regime this project exists to leave. A section rendering the committed PlanDoc is the mechanical regime: same doc → same render → same prompt, reproducible and prompt-cache friendly.
- Fork context is neither bounded nor reproducible: it grows with the main conversation and varies with its content.
- The thing forks uniquely give — conversation-history branching — belongs *inside* a phase: a retry or alternate-strategy attempt forks its own phase conversation at a chosen entry, inheriting prior investigation cheaply with an auditable branch point.

Rules that follow:
- Rule 7 is confirmed as decided: phase context is a projection of committed documents, never inherited conversation history.
- Fork = branch an agent's own work (retries, alternates). Fresh owned conversation = instantiate a phase role.
- Phase conversations are linked to the workflow via the ownership tree plus the JobDoc `{ conversationId, requestId }` registry; UIs discover them via `observeCommits` + `details.conversationId` (the durable coding-agent TUI pattern), not via ancestry.
- Narrative context a phase genuinely needs (e.g. the plan text the human saw) is passed as deterministic structured input extracted by the workflow, never as ambient history.

### D2 — Supervisor + phase tasks; JobTask holds gates and spawn/join only (settled)

The loop is a supervisor state machine plus per-phase child tasks: `JobTask` phases are gate phases (sleeping on typed signals) and spawn/join phases (create child, park `waiting`, read `outcome`); `RedTask`/`GreenTask` own their phase conversations and internal retry loops; `ProveTask` spawns conversation-owned check tasks; `PromoteTask` wraps the git effect with memo-keyed idempotency.

Rationale:
- Typed outcomes make the old "operations return results; the workflow interprets" contract mechanical: a phase task settles with a typed receipt; JobTask reads `runtime.outcomes()` and decides. Policy stays in one place.
- Crash-loop isolation: since 1.4.0 a task faulted `restartLimit` (default 5) times is blocked `restart_limit`. A monolith lets one buggy phase block the entire job machine mid-flight, holding every gate. With split tasks the phase ends `failed` and the supervisor is awake, holding policy: retry, park for a human, or abort.
- One writer per doc family maps cleanly: retry state (`attempt`, `feedback`, `budget`) is the phase task's checkpoint, not fields on a global job checkpoint.
- Versioning granularity: the loop changes rarely; phase mechanics and checks change often — separate `version`/`migrate` per task.
- The loop stays legible: JobTask's phase list still reads as the spec (`plan-gate → red → spec-gate → green → prove → promote-gate → promote`); each phase task is one intent per file.

Mechanics that follow:
- A phase task awaits its conversation by parking on the built-in `SubmissionSettled` signal (`SubmissionDraft.notify: { taskId, key }`), then reading the answer via the submission's `requestId` — no held invocation, crash-safe by construction.
- Abort cascades through ownership: abort job → abort phase task → abort its conversation.
- The intra-phase retry-fork rule from D1 lives inside the phase task, which forks its own conversation per attempt.
- A **supervisor-level re-entry** (a retry, or an intervention routed to a phase) is the same fork rule one level up: the supervisor hands the phase task the previous run's registered conversation as `forkOf`, seeds `startAttempt` from `attempts[phase] + 1`, and passes a human instruction as `feedback`; the phase task folds the instruction into the prompt it composes. Retry state (`attempt`, `feedback`, budget) therefore stays in the phase task's checkpoint, and a re-entry starts a fresh budget.

### D3 — Job admission: JobTask created atomically at `commitPlan`; the plan gate is JobTask phase 0 (settled)

No model mediates any workflow verb. The composition root owns exactly two mechanical acts: opening the machine and admitting plans. Everything after admission is task code.

- `commitPlan(planId, plan)` — controller verb, one atomic commit: validate the plan against its pi-schema seed (plans in code, typed at admission); write `PlanDoc[planId]` including the fresh `jobTaskId`; `tx.createTask(Job, { planId }, { ownership: conversation })` with initial checkpoint `{ phase: "plan-gate" }`, committed sleeping on `StartRequest.key(planId)`.
- Every other workflow verb (`start`, `approve`, `promote`, `retry`) is the same fixed mechanical shape: one atomic commit containing a typed data-only evidence entry plus `tx.signal(PlanDoc[planId].jobTaskId, <token>, key, value)`. The abort pair is the one exception: `abortJob`/`cancelPlan` commit their typed intent `GateDecision` entry and then call `harness.abortTask` (no `tx.abortTask` exists), whose atomic abort cascade supplies the outcome. Controller verbs contain no workflow policy; all interpretation lives in task phases reading signals.
- Signal resolution: `planId → jobTaskId` via `PlanDoc` (the plan registry doubles as the signal index); keys are derivable from `planId` alone.
- The parked `plan-gate` phase *is* the plan gate: no work exists before `start`; the task graph shows the committed-but-unstarted plan backlog as a side effect. Abandoned plans exit via `cancelPlan` (intent entry + `harness.abortTask` → `aborted`) and optionally an expiry policy.
- One `planId` = one job lifecycle. Re-runs go through the `retry` signal on the existing JobTask (a journaled gate decision); a genuinely changed plan is a new `planId`. `PlanDoc[planId].jobTaskId` stays a stable index with no uniqueness bookkeeping.
- Plan-*drafting* assistance (a plan-mode conversation) is a future client of `commitPlan`, never a replacement for it.

### D4 — State: session-scoped doc families + explicit gate receipts (settled)

| Doc | Scope | Key | Sole writer | Contains |
|---|---|---|---|---|
| `PlanDoc` | session family | `planId` | `commitPlan`/`amendPlan` verbs | plan content (pi-schema typed), `jobTaskId`, createdAt/amendedAt |
| `JobDoc` | session family | `planId` | JobTask phases | phase, gate receipts — `approvedPlan` frozen verbatim at spec-approval, conversation/requestId registry, attempts |
| `ProofDoc` | session family | `planId` | ProveTask | check outcomes per attempt, proof verdict |
| `SandboxDoc` | conversation, `latest`, `fork: "current"` | — | phase task at conversation creation | worktree/container per phase conversation |

Rationale: Plan/Job/Proof are session-global facts, not conversation-local state — phase-conversation sections read them by key alone (no conversation id, no ancestry, no `ROOT_ID` constant). Session docs have no fork policy: nothing inherits them; they are read deliberately. As-of reconstruction (`rewindable`/`fork: "asOf"` over the root) is replaced by explicit receipts: the spec-gate commit freezes the approved plan into `JobDoc.approvedPlan`, making the approved job immune to `amendPlan` mid-flight (before approval, `PlanDoc` is still the phase source); the next job under a new `planId` starts from the new content. The receipt is self-contained evidence in the audit trail — better for this system than derived state. `SandboxDoc.fork: "current"` is a direct consequence of D1's retry-fork rule: attempt N+1 forks attempt N's conversation and must land in the same worktree. No `rewindable` docs are needed; keep the option in reserve for diffable plan history.

### D5 — Gate channel: local-first single-owner host; verbs are the only gate interface (settled)

Every workflow verb is one atomic commit (typed evidence entry + `tx.signal`) — D3 — which makes the gate channel transport-free. Deployment follows:

- The MVP host is the single owning process (CLI/TUI, the `experimental/durable` shape): it opens the machine, serves the verb set, renders the dashboard, and is the only process that calls `tx.signal`. One process owns a storage at a time; clients attach to it.
- "Any client" means: any surface that reaches the owning process's verb set. A `--server` mode (HTTP endpoint → one commit) and the Cloudflare Durable Object shape are pure adapters over the same verbs — deferred, not designed out.
- No multi-writer, peer-to-peer, or offline approvals: a decision made while the host is down is delivered on reconnect.
- Controller commands serialize through a promise queue; `abort` jumps the queue and waits for idle (the durable coding-agent pattern).
- Rule: **no gate verb ever does anything but one commit — therefore no client ever needs anything but a verb.**

### D6 — Two-tier checks: evidence checks are child tasks; progress checks are capability calls (settled)

Rule: **a check is a child task iff its result is gate evidence; otherwise it is a capability call inside the phase body.** A check whose result is gate evidence must be journaled before the gate can read it — the receipt, not a recomputation, is the fact.

- RED's "tests must fail appropriately" is evidence — it is what the human approves at the spec gate. Therefore: a child check task per RED attempt (owned by RedTask, keyed by attempt), typed outcome `{ failures, outputRef, matchedSpec }`. The crash case is the clincher: a host crash between "tests ran" and "report committed" must not make the human approve recomputed evidence — the child task's terminal outcome is durable the moment the check finishes.
- PROVE is all evidence → all child check tasks: `failFast` where checks short-circuit, `allSettled` where independent evidence accumulates.
- GREEN's self-verification loop uses progress checks freely (the agent iterating against `run_tests`, `replay: "safe"`) — GREEN's authoritative gate is PROVE, not its own loop.
- Progress checks: idempotent, keyed by attempt, safe to re-run on resume.
- Mechanics: check tasks attach to the phase conversation (`TaskOptions.conversationId` = the GREEN conversation) so `runtime.env()` resolves the job's worktree via the SandboxDoc env callback — checks run in the sandbox, never on the host.
- Engine constraint on the `failFast` tier: 1.8.0 refuses `policy: "failFast"` for tasks the waiter does not own, and a check exiting nonzero settles `completed` with `passed: false` (its failure is the evidence, not a task fault). The fail-fast group is therefore joined one `allSettled` wait at a time, skipping the rest on first failure; independent evidence runs as one `allSettled` wait.

## 5. The design inventory

The enforced subset of these rules lives in `AGENTS.md`; the guards in `tests/guards/architecture.test.ts` fail on violations.

### Controller verbs (composition/controller.ts; each is one atomic commit)

- `commitPlan(planId, plan)` — validate against the pi-schema plan seed; write `PlanDoc[planId]` incl. the fresh `jobTaskId`; plan entry; `tx.createTask(Job, { planId })` parked in plan-gate.
- `amendPlan(planId, plan)` — rewrite `PlanDoc[planId]` content; a job is immune only post-approval, when its spec-gate receipt freezes the plan — before approval `PlanDoc` is still the phase source.
- `start(planId)` / `approve(planId, payload)` / `promote(planId)` / `retry(planId, scope)` — typed `GateDecision` entry + `tx.signal` to `PlanDoc[planId].jobTaskId`. `approve`/`promote` derive their key from the last receipt's `entry` (`gateEntryKey`): first entry = plan key, a re-opened gate = its entry-scoped key. `retry`/`intervene` address the current park round (both new-park exits).
- `abortJob(planId)` — commit the typed intent `GateDecision` entry, then `harness.abortTask` on the JobTask (cascades through ownership to phase conversations); the one two-commit verb.
- `cancelPlan(planId)` — same intent-entry + `harness.abortTask` shape on the parked JobTask → `aborted`; backlog cleanup.

### Signals (state/signals.ts)

`StartRequest { by, at }` · `SpecApproval { approved, note? }` · `PromoteRequest { by }` · `RetryRequest { scope }` · `HumanIntervention { instruction }`. Keys are derived, never coordinated: plan-scoped keys for the first entry of every gate, `attemptSignalKey(planId, n)` for a gate's `n`-th entry, a park's round (`humanKey`/`retryKey`), and an attempt's `SubmissionSettled` notification.

### Doc families (state/)

`PlanDoc` (session, key planId, writer: commitPlan/amendPlan) · `JobDoc` (session, key planId, writer: JobTask — phase, gate receipts incl. each gate's `entry` and the frozen `approvedPlan`, the park's `human`/`retry` receipts with their `round` and `from`, conversation/requestId registry, attempts) · `ProofDoc` (session, key planId, writer: ProveTask) · `SandboxDoc` (conversation, `latest`, `fork: "current"`, writer: the phase task creating the conversation).

### Entry tokens (state/entries.ts, data-only audit entries on root)

`GateDecision` — one per verb invocation, referencing the signal key and payload · `PlanEvent` — plan committed/amended · `ProofEvent` — proof outcome announced to the main conversation · `ToolAudit` — conversation-scoped, written in phase conversations by the audit wraps.

### Tasks (workflow/; all names prefixed `espec.`)

- `JobTask` (`espec.job`, version 2) — supervisor: `plan-gate → red → spec-gate → green → prove → promote-gate → promote → terminal | needs-human`. Gates sleep on signals (first entry plan-keyed, re-entries entry-scoped); spawn/join phases create children and park `waiting`; `needs-human` routes a retry or a human instruction back to the park's recorded `from`. Sole writer of `JobDoc`; the v2 migration normalizes a parked v1 checkpoint so old parks route (a v1 park has no `from`, which re-opens the spec gate).
- `RedTask` (`espec.red`, version 2) — owns the RED conversation; per attempt forks its own prior conversation (D1), admits the RED prompt (deterministic `requestId` + `notify` → parks on `SubmissionSettled`), spawns the RED capture check (D6, conversation-owned), loops on typed outcomes until capture passes or budget exhausts. A supervisor-level re-entry supplies `forkOf` (the failed run's registered conversation), `startAttempt` (the supervisor's counter seed, which also bounds a fresh budget), and `feedback` (a routed human instruction, folded into the prompt).
- `GreenTask` (`espec.green`, version 2) — same shape, seed fields, and fresh-budget rule with the GREEN pack; GREEN's own loop checks are capability calls.
- `ProveTask` (`espec.prove`) — plan-declared command checks over the one `espec.check.command` task, attached to the phase conversation (so `env` resolves the worktree); joins the fail-fast group one `allSettled` wait at a time (skipping the rest on first failure) and independent evidence as one wait; writes `ProofDoc`, settles with the proof verdict.
- Checks (`espec.check.command`) — evidence check tasks running the plan-declared commands; external commands via `runtime.env()`; effects between commits.
- `PromoteTask` (`espec.promote`) — git effect against the main checkout, conversation-owned, memo-keyed idempotency; writes its effect key first-write-wins before the git command, so a crash between effect and outcome cannot re-run the merge; settle → JobTask terminal.

### Agent shape (context/)

- `espec-context` extension — sections rendering `PlanDoc` and `JobDoc` by key into every phase request; proof reaches a phase by reference through the `JobDoc` receipt.
- Role packs — `espec-red` (audited `read`/`write`/`edit` + `run_tests`), `espec-green` (coding tools + audit wraps), selected per conversation via `configure()`. **RED writes its suite:** RED's product IS the failing test suite — the evidence D6 has the human approve — so its pack adds `write`/`edit` under the same audit wrap and `beforeTool` boundary as GREEN, because a read-only RED would force the spec to pre-exist the loop and invert who writes it; the mutating tools stay default-unsafe and only `run_tests` is `replay: "safe"`.
- `subagent` tool — foreground, replay-safe, task-owned child, `requestId` dedupe (example 22 pattern).
- Audit wraps (`wrapTool`) — evidence journaling; `beforeTool` boundary enforcement; `onYield` self-verification continuations.

### Zones (src/)

```
src/
  composition/   # machine + admission: main, session(lock+storage), registry, controller(verbs),
                # settings (live getters), environment (SandboxDoc → ExecutionEnv, fail closed)
  state/         # durable vocabulary: plan, job, proof, sandbox, signals, entries (barrel index)
  workflow/     # the task tree: job, red, green, prove, checks/, promote
  context/       # agent shape: sections, role packs, subagent, audit
  ui/            # projections: view source (watches only), dashboard
```

Import direction: `composition` → {`state`, `workflow`, `context`, `ui`-boundary}; `workflow` → {`state`, `context`}; `context` → {`state`}; `ui` → {`state` types + composition boundary}. Nothing imports `pi-durable/storage/*` except `composition`. No Harness objects cross into `ui`.
