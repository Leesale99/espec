# Espec v2 — engine-native architecture on pi-durable (design record)

**Status:** implemented — build session 3; design settled in brainstorm session 2. Supersedes the *wrapper orchestrator* sketch in `docs/DIP_ENGINE_NATIVE.md`: we no longer wrap the engine from `core/`; the workflow is expressed **as** pi-durable primitives — tasks, documents, signals, forks, conversations, extensions, tools, hooks. The platform/machine split from `DIP_ENGINE_NATIVE.md` §3 survives unchanged: the durable *programming model* is platform; storage, `Harness.open`, and resume stay behind the composition root.

**Research basis:** `docs/research/pi-durable/` (blog post, v1.0.0 package sources, all 31 test examples, the durable coding-agent experiment, and the full 1.0.0→1.8.0 API delta). Design targets the **installed 1.8.0** vocabulary, not the blog's 1.0.0 vocabulary: signals, parks, `Conversation.watch()`, `admit`, pi-schema, required `checkpointWhen`, required `FileSystem.flushDir`.

## 1. API vocabulary corrections

- Tool idempotency is `replay: "safe"` (default `unsafe`), not `reply`. A `"safe"` tool call interrupted by a crash reruns from committed intent without re-running `beforeTool`; an `"unsafe"` call is reported to the model as interrupted with its partial output. Values that must survive a retry go in `memo()` (first write wins).
- `watchEvents()` was removed (1.5.0); observation is `Conversation.watch(ctx, window?)` + `ConversationTranscript`, `watchDoc()`, `watchTaskGraph()`, and synchronous `observeConversation/observeTaskGraph/observeDoc/observeCommits`. There is no `Thread` type — the blog's `thread` is a `Conversation` handle.
- Signals (1.6.0): `defineSignal({ name, version, schema })`, `harness.signal(taskId, token, key, value)` / `tx.signal()`, tasks park with committed `{ status: "sleeping", signals: [...] }` and read `runtime.readSignal()` on wake. `SubmissionDraft.notify: { taskId, key }` delivers the built-in `SubmissionSettled` signal to a task when its submission settles. These fill the v1.0.0 gap that had no human-gate primitive.
- Tools can park (`ToolPark`: `{ kind: "sleep", until?, signals? }` / `{ kind: "wait", on, policy }`); `beforeTool` may return `{ sleep: { until?, signals? } }`; hooks can request durable tasks via `hookTask()` from `onYield`/`afterTools`/`afterRun`.

## 2. The loop as engine code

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

JobTask (the loop; gates and spawn/join only):
  plan-gate   → sleeping on StartRequest signal
  red         → create RedTask (owns the RED conversation), waiting on it
  spec-gate   → sleeping on SpecApproval signal
  green       → create GreenTask (owns the GREEN conversation), waiting on it
  prove       → create ProveTask → check grandchildren (Build/Test/Lint/Diff), failFast/allSettled
  promote-gate → sleeping on PromoteRequest signal
  promote     → create PromoteTask (git effect, memo-keyed idempotency), waiting
  terminal    → job proved | needs_human (parks on HumanIntervention signal)

Phase conversations (RED/GREEN): task-owned; context built by sections rendering
committed PlanDoc/JobDoc/ProofDoc; capabilities via configure() (tools/extensions/
instructions/cwd); worktree via SandboxDoc (fork: "initial", resolved per tool call
by the env callback — no sandbox → no environment → tools fail closed).
Submissions from workflow code always carry deterministic requestIds and
notify { taskId, key } so the owning task sleeps on SubmissionSettled.
Human gates are typed signals with deterministic keys — never prompt strings.

Clients (TUI/CLI/dashboard/remote): projections only — Conversation.watch(root) +
ConversationTranscript, watchDoc(Job/Plan/Proof), watchTaskGraph(), observeCommits
for conversation discovery. One writer process owns the storage; clients attach
through it (Cloudflare Durable Object shape for remote).
```

## 3. Candidate rules (to harden into guards)

1. Writes only inside commits; external effects between commits (intent → effect → outcome sandwich). External effects never inside commit callbacks.
2. Every gate is a typed signal with a deterministic key — never a prompt string the agent interprets.
3. Every workflow-made submission carries a deterministic `requestId`.
4. Phase identity is agent configuration (tools/extensions/instructions/cwd) plus SandboxDoc — capabilities, not instructions.
5. Verification authority is `outcomes()` of check tasks; agent-visible check tools are `replay: "safe"` convenience mirrors, never the source of truth. Non-idempotent tools (git push, promote) omit `replay` (default unsafe).
6. UIs are projections: watches/observers only; no client names the machine.
7. A phase agent's context is a projection of committed documents, never inherited conversation history (intra-phase forks for retries/branching are decided — see D1).
8. Sole writer per doc family survives from v1, now over session-scoped families (see D4): PlanDoc (writer: the commitPlan/amendPlan verbs), JobDoc (writer: JobTask), ProofDoc (writer: ProveTask); SandboxDoc stays conversation-scoped with fork: "current" so intra-phase retry forks keep the workspace.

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

The loop is a supervisor state machine plus per-phase child tasks: `JobTask` phases are gate phases (sleeping on typed signals) and spawn/join phases (create child, park `waiting`, read `outcome`); `RedTask`/`GreenTask` own their phase conversations and internal retry loops; `ProveTask` spawns check grandchildren; `PromoteTask` wraps the git effect with memo-keyed idempotency.

Rationale:
- Typed outcomes make the old "operations return results; the workflow interprets" contract mechanical: a phase task settles with a typed receipt; JobTask reads `runtime.outcomes()` and decides. Policy stays in one place.
- Crash-loop isolation: since 1.4.0 a task faulted `restartLimit` (default 5) times is blocked `restart_limit`. A monolith lets one buggy phase block the entire job machine mid-flight, holding every gate. With split tasks the phase ends `failed` and the supervisor is awake, holding policy: retry, park for a human, or abort.
- One writer per doc family maps cleanly: retry state (`attempt`, `feedback[]`, `budget`) is the phase task's checkpoint, not fields on a global job checkpoint.
- Versioning granularity: the loop changes rarely; phase mechanics and checks change often — separate `version`/`migrate` per task.
- The loop stays legible: JobTask's phase list still reads as the spec (`plan-gate → red → spec-gate → green → prove → promote-gate → promote`); each phase task is one intent per file.

Mechanics that follow:
- A phase task awaits its conversation by parking on the built-in `SubmissionSettled` signal (`SubmissionDraft.notify: { taskId, key }`), then reading the answer via the submission's `requestId` — no held invocation, crash-safe by construction.
- Abort cascades through ownership: abort job → abort phase task → abort its conversation.
- The intra-phase retry-fork rule from D1 lives inside the phase task, which forks its own conversation per attempt.

### D3 — Job admission: JobTask created atomically at `commitPlan`; the plan gate is JobTask phase 0 (settled)

No model mediates any workflow verb. The composition root owns exactly two mechanical acts: opening the machine and admitting plans. Everything after admission is task code.

- `commitPlan(planId, plan)` — controller verb, one atomic commit: validate the plan against its pi-schema seed (plans in code, typed at admission); write `PlanDoc[planId]` including the fresh `jobTaskId`; `tx.createTask(Job, { planId }, { ownership: conversation })` with initial checkpoint `{ phase: "plan-gate" }`, committed sleeping on `StartRequest.key(planId)`.
- Every other workflow verb (`start`, `approve`, `promote`, `retry`, `abortJob`, `cancelPlan`) is the same fixed mechanical shape: one atomic commit containing a typed data-only evidence entry plus `tx.signal(PlanDoc[planId].jobTaskId, <token>, key, value)`. Controller verbs contain no workflow policy; all interpretation lives in task phases reading signals.
- Signal resolution: `planId → jobTaskId` via `PlanDoc` (the plan registry doubles as the signal index); keys are derivable from `planId` alone.
- The parked `plan-gate` phase *is* the plan gate: no work exists before `start`; the task graph shows the committed-but-unstarted plan backlog as a side effect. Abandoned plans exit via `cancelPlan` (`abortTask` → `aborted`) and optionally an expiry policy.
- One `planId` = one job lifecycle. Re-runs go through the `retry` signal on the existing JobTask (a journaled gate decision); a genuinely changed plan is a new `planId`. `PlanDoc[planId].jobTaskId` stays a stable index with no uniqueness bookkeeping.
- Plan-*drafting* assistance (a plan-mode conversation) is a future client of `commitPlan`, never a replacement for it.

### D4 — State: session-scoped doc families + explicit gate receipts (settled)

| Doc | Scope | Key | Sole writer | Contains |
|---|---|---|---|---|
| `PlanDoc` | session family | `planId` | `commitPlan`/`amendPlan` verbs | plan content (pi-schema typed), `jobTaskId`, createdAt/amendedAt |
| `JobDoc` | session family | `planId` | JobTask phases | phase, gate receipts — `approvedPlan` frozen verbatim at spec-approval, conversation/requestId registry, attempts |
| `ProofDoc` | session family | `planId` | ProveTask | check outcomes per attempt, proof verdict |
| `SandboxDoc` | conversation, `latest`, `fork: "current"` | — | phase task at conversation creation | worktree/container per phase conversation |

Rationale: Plan/Job/Proof are session-global facts, not conversation-local state — phase-conversation sections read them by key alone (no conversation id, no ancestry, no `ROOT_ID` constant). Session docs have no fork policy: nothing inherits them; they are read deliberately. As-of reconstruction (`rewindable`/`fork: "asOf"` over the root) is replaced by explicit receipts: the spec-gate commit freezes the approved plan into `JobDoc.approvedPlan`, making the running job immune to `amendPlan` mid-flight; the next job under a new `planId` starts from the new content. The receipt is self-contained evidence in the audit trail — better for this system than derived state. `SandboxDoc.fork: "current"` is a direct consequence of D1's retry-fork rule: attempt N+1 forks attempt N's conversation and must land in the same worktree. No `rewindable` docs are needed; keep the option in reserve for diffable plan history.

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

## 5. Open questions (this session)

1. ~~Phase conversations: fork vs fresh owned.~~ — settled, see D1.
2. ~~One JobTask monolith vs supervisor + phase tasks.~~ — settled, see D2.
3. ~~Who admits start <planId>.~~ — settled, see D3.
4. ~~Plan storage shape.~~ — settled, see D4.
5. ~~Human gate channel.~~ — settled, see D5 (local-first; wire deferred; verbs are the only interface).
6. ~~RED's "tests must fail" check granularity.~~ — settled, see D6 (evidence checks are child tasks).
7. Version pin: 1.8.0 vocabulary confirmed; blog/v1.0.0 examples are conceptual references only.

## 6. Canonical inventory (v2 target)

### Controller verbs (composition/controller.ts; each is one atomic commit)

- `commitPlan(planId, plan)` — validate against the pi-schema plan seed; write `PlanDoc[planId]` incl. the fresh `jobTaskId`; plan entry; `tx.createTask(Job, { planId })` parked in plan-gate.
- `amendPlan(planId, plan)` — rewrite `PlanDoc[planId]` content; running jobs are immune (their gates hold receipts).
- `start(planId)` / `approve(planId, payload)` / `promote(planId)` / `retry(planId, scope)` — typed `GateDecision` entry + `tx.signal` to `PlanDoc[planId].jobTaskId`.
- `abortJob(planId)` — abort the JobTask (cascades through ownership to phase conversations).
- `cancelPlan(planId)` — `abortTask` on the parked JobTask → `aborted`; backlog cleanup.

### Signals (state/signals.ts)

`StartRequest { by, at }` · `SpecApproval { approved, note? }` · `PromoteRequest { by }` · `RetryRequest { scope }` · `HumanIntervention { instruction }` — all keyed by `planId` (plus attempt where relevant).

### Doc families (state/)

`PlanDoc` (session, key planId, writer: commitPlan/amendPlan) · `JobDoc` (session, key planId, writer: JobTask — phase, gate receipts incl. frozen `approvedPlan`, conversation/requestId registry, attempts) · `ProofDoc` (session, key planId, writer: ProveTask) · `SandboxDoc` (conversation, `latest`, `fork: "current"`, writer: the phase task creating the conversation).

### Entry tokens (state/entries.ts, data-only audit entries on root)

`GateDecision` — one per verb invocation, referencing the signal key and payload · `PlanEvent` — plan committed/amended · `ProofEvent` — proof outcome announced to the main conversation.

### Tasks (workflow/; all names prefixed `espec.`)

- `JobTask` (`espec.job`) — supervisor: `plan-gate → red → spec-gate → green → prove → promote-gate → promote → terminal | needs-human`. Gates sleep on signals; spawn/join phases create children and park `waiting`. Sole writer of `JobDoc`.
- `RedTask` (`espec.red`) — owns the RED conversation; per attempt forks its own prior conversation (D1), admits the RED prompt (deterministic `requestId` + `notify` → parks on `SubmissionSettled`), spawns the RED capture check child (D6), loops on typed outcomes until capture passes or budget exhausts.
- `GreenTask` (`espec.green`) — same shape with the GREEN pack; GREEN's own loop checks are capability calls.
- `ProveTask` (`espec.prove`) — spawns check grandchildren attached to the phase conversation (so `env` resolves the worktree), composes `failFast`/`allSettled`, writes `ProofDoc`, settles with the proof verdict.
- Checks (`espec.check.build|tests|lint|diff`...) — evidence check tasks; external commands via `runtime.env()`; effects between commits.
- `PromoteTask` (`espec.promote`) — git effect against the main checkout, memo-keyed idempotency; settle → JobTask terminal.

### Agent shape (context/)

- `espec-context` extension — sections rendering `PlanDoc`/`JobDoc`/`ProofDoc` by key into every phase request.
- Role packs — `espec-red` (audited `read`/`write`/`edit` + `run_tests`), `espec-green` (coding tools + audit wraps), selected per conversation via `configure()`. **Build-session amendment (RED writes its suite):** RED's product IS the failing test suite — the evidence D6 has the human approve — so its pack adds `write`/`edit` under the same audit wrap and `beforeTool` boundary as GREEN, because a read-only RED would force the spec to pre-exist the loop and invert who writes it; the mutating tools stay default-unsafe and only `run_tests` is `replay: "safe"`.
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

## 7. Build-session record (session 3)

The scaffold landed as §6 describes, with these amendments forced by the installed 1.8.0 runtime. Each is a record of what shipped, not a redesign; `AGENTS.md` carries the ones that are ownership rules.

- **(a) Checks and promote are conversation-owned in the phase conversation.** 1.8.0 requires a child task to live in its owner's conversation, so a check (and `PromoteTask`) that must run in the phase workspace is created with `ownership: { kind: "conversation" }` on the phase conversation instead of as an ownership-tree child of the phase task; the abort cascade still reaches it and `runtime.env()` resolves the phase's `SandboxDoc` because the check runs there (AGENTS.md rule 5).
- **(b) `failFast` composition is sequenced manually.** 1.8.0 refuses `policy: "failFast"` for tasks the waiter does not own, and a check that exits nonzero settles `completed` with `passed: false` — its failure is the evidence, not a task fault — so the fail-fast group is joined one `allSettled` wait at a time with the rest skipped on first failure, while the independent group runs as one wait.
- **(c) `PromoteTask` is the sole sanctioned non-check external effect, memo-keyed.** It runs its git command in the phase conversation's worktree and writes the effect key first-write-wins before the command, so a crash between effect and outcome cannot re-run the merge (AGENTS.md rule 3).
- **(d) RED's role pack carries audited `write`/`edit`.** RED's product IS the failing test suite the spec gate approves, so a read-only RED would force the spec to pre-exist the loop and invert who writes it (already amended in §6).
- **(e) `abortJob`/`cancelPlan` are the one engine-forced two-commit verb.** There is no `tx.abortTask`, so the verb commits its intent `GateDecision` entry and then performs `harness.abortTask()`, whose atomic abort cascade supplies the outcome (AGENTS.md rule 8's intent → effect → outcome).

### Recorded text corrections (P4+P5)

§2 and §6 remain the brainstorm-era target as written; these are the deltas to what actually shipped, each one line, with where the truth lives:

- §2's `fork: "initial"` → shipped `fork: "current"`, per D4 (`src/state/sandbox.ts`).
- §6's sections line → shipped sections render `PlanDoc` and `JobDoc` only; the proof reaches a phase by reference through the `JobDoc` receipt (`src/context/sections.ts`, `src/workflow/job.ts`).
- §6's entry inventory omitted `ToolAudit` → it ships conversation-scoped, written in phase conversations (`src/state/entries.ts`, `src/context/audit.ts`).
- §6's "running jobs are immune to `amendPlan`" → precise only post-approval; before approval `PlanDoc` is still the phase source (`src/workflow/job.ts`'s spec-gate commit, `src/context/sections.ts`).
- §6's `espec.check.build|tests|lint|diff` names → generalized to plan-declared checks over the one `espec.check.command` task (`src/workflow/prove.ts`, `src/workflow/checks/command.ts`).
- §6's `subagent` tool and `onYield` continuations remain unbuilt → the latter is deferred with its zone-budget rationale (`docs/HANDOFF.md`, "Deliberately deferred"; `src/context/`).
