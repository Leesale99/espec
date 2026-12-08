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

## 6. Decisions — design session 4: executable-spec integration and the workspace contract (designed, unbuilt)

Sessions 1–3 (§4) built the engine-native loop. Session 4 (December 2026) settled the project-side half: how per-repository executable-specification infrastructure integrates with the pure harness, how phase execution is isolated in tiers, and the remote/on-demand architecture. Nothing in `src/` changes yet. When implementation begins, the AGENTS.md ownership rules and the guards must be amended in the same change as the first code that crosses the new boundaries — scoped env, sandbox backends, the reaper, the audit shape.

### D7 — Spec content is plan vocabulary; rules are GREEN's contract (settled — designed, unbuilt)

`PlanSeed` gains a `spec` section: rules `{id, statement, category, authority}` — `category` names what kind of rule it is (invariant, policy, orchestration, interface, boundary) and `authority` names the single decision owner where it is enforced — plus business-language scenarios. `steps` is demoted to optional change-surface hints; a plan without `spec` keeps today's generic RED.

Rationale: the AgentTrust reruns (November 2026) measured the difference. With a detailed spec, zero false greens in 180 runs and the automated gate fired zero times in 210 guarded runs; with a vague spec, 41% of runs admitted "another valid reading". Spec precision is the highest-leverage artifact in the system; test tooling is secondary to it. The plan conversation — the future drafting client of `commitPlan` (§4 D3) — translates the domain-expert document into this vocabulary.

### D8 — Plan-assigned rule ids; the kit's structural check guards collisions and format (settled — designed, unbuilt)

Ids must exist at admission time because they are the traceability key across plan → RED artifacts → evidence → gate, and must stay stable through the job. The kit's structural check validates format and asserts no duplicate ids; it cannot mint them, because an id is a contract fact the plan commits, not a property of the tree.

### D9 — GREEN is strictly out of `/spec`; RED is strictly in; catalog status is derived, never hand-maintained (settled — designed, unbuilt)

All verification infrastructure — BDD features, rule catalog, step bindings, unit/e2e/UI tests, fitness functions, check adapters — lives in one project directory `/spec`, a sibling of the source tree. GREEN never writes it; RED never writes outside it. The rule catalog's `status`/`enforcement` lifecycle is *derived* by the project's check command (mechanical pointer resolution), not maintained by any agent. The hand-maintained lifecycle corners of the exemplar project (lt-api) dissolve under the physical boundary.

### D10 — One capture command per plan, composed by the kit (settled — designed, unbuilt)

The kit composes structural validation → Gherkin dry-run (undefined or ambiguous steps become "unknown" evidence) → suite → evidence emission into the single declared command. The harness never parses Gherkin. LLM-authored Gherkin is a draft, not a commit: in the 2026 benchmark 98.6% parsed, roughly 78% were runner-loadable, and models invent novel step phrasing instead of reusing the vocabulary — so the dry-run must run before a human sees the gate.

### D11 — The spec-gate handoff is the frozen plan plus journaled per-rule evidence (settled — designed, unbuilt)

The gate renders per-rule evidence summaries with quoted scenario names and bounded failure messages, from the journaled check outcomes — durable already, so the receipt does not duplicate them. Full `.feature` review happens through worktree diffs with ordinary git tooling outside espec.

### D12 — `ToolAudit.arguments` collapse to `{path, sha, size}` (settled — designed, unbuilt)

This resolves the known evidence-size follow-up. The human-review surface becomes git-diffable files plus bounded evidence summaries, so the audit's job is boundary detection and replay forensics, not content storage.

### D13 — Boundary tiers behind one workspace port; project default plus per-plan override (settled — designed, unbuilt)

T0 — tool-level path scoping via a `ScopedExecutionEnv`, a delegating `ExecutionEnv` that fails writes outside the declared scope with `permission_denied` — and T1 — the approval-time `/spec` hash freeze PROVE verifies before running — are core. T2 backends sit behind a `WorkspaceBackend` port in `composition/sandboxes/` (one file per backend): local Docker Sandboxes microVMs (`sbx`), Docker cloud sandboxes, Cloudflare containers later. The port is `openWorkspace` (idempotent by a deterministic workspace key; reattach by name plus spec-hash check, fail closed on mismatch), `exportWorkspace`, `closeWorkspace`. `SandboxDoc` v2 carries the workspace spec (backend, source, `/spec` layout, writable scope); `fork: "current"` is unchanged.

Backend selection is a project-level default (kit-installed) with a **per-plan override** `{ mode: "local" | "remote", backend?, source?, layout? }` validated at `commitPlan`; remote mode requires a resolvable git source and fails closed at admission otherwise. Local and cloud backends have asymmetric mechanics (create-time mounts vs. clone/cp/git), which is exactly why the harness speaks a backend-neutral contract and never sees the row it runs in. Require `sbx ≥ 0.55` (breaking env-var → `sbx settings` migration; CVE-2026-136998 fix).

### D14 — Approval freezes an F2P/P2P baseline; PROVE is a two-set contract (settled — designed, unbuilt)

Following SWE-bench's grading protocol: the spec gate freezes the plan, the `/spec` tree hash, and the baseline of which checks fail (fail-to-pass — the spec's new requirements GREEN must make pass) and which already pass (pass-to-pass — regression protection). PROVE requires exactly the F2P set to pass, the P2P set to still pass, and fails closed on "suite never ran" (the test command's own exit code recorded separately, empty output rejected). The exemplar project's `make prove` — scenarios against the intact tree — is the P2P precedent.

### D15 — CTRF plus a typed envelope; our doc families stay canonical (settled — designed, unbuilt)

The project-side evidence artifact is CTRF (spec 0.3.0, still pre-1.0) with `extra.espec { jobId, planId, ruleId, workspaceDigest, gate }`. The harness validates the schema and reads a small typed envelope — rule id, status, summary, locator, command, exit, report hash, seed — uniform across every check category. `ProofDoc` and `JobDoc` stay canonical: CTRF is what the project's check command emits, not what the harness stores. CTRF ships reporters for Jest, Playwright, Go, and JUnit, so the kit's adapter work collapses to piping an existing reporter.

### D16 — The check command is fully self-contained in `/spec`; the kit owns all root wiring (settled — designed, unbuilt)

`/spec/bin/check` invokes the runner with its own config, so no root-file wiring exists for GREEN to sabotage; the kit installs root-level wiring at kit-install time. Kits follow the living-dependency model — pinned version, manifest of managed files with hashes, kit-owned migrations; `update` refuses locally-modified managed files and never touches host-owned spec content or `/src`. That is the pattern that survived in Angular schematics, Nx, and pre-commit; ejected templates (CRA) are the cautionary tale.

### D17 — Kit composition, ranked by mechanical strength over integration cost (settled — designed, unbuilt)

The default gate is typecheck + lint/semgrep custom rules + architecture fitness functions + unit/BDD suite + property-based tests for invariants, plus contracts when interfaces exist — all cheap, deterministic, every commit. Mutation testing, the strongest anti-sycophancy signal, is opt-in, changed-scope or nightly. Coverage is sanity-only: suites exist with 100% coverage and a 4% mutation score. Formal methods (TLA+/Kani) are opt-in for protocol invariants. A test-smell linter ships as a cheap adjunct — 31–37% of generated tests lack real assertions.

### D18 — The remote tier: a Durable Object per job; the git branch is the work boundary; notifications are projections (settled — designed, unbuilt)

Control plane: one Cloudflare Durable Object per job over `openDurableObjectSqliteStorage` — pi-durable's own documented Cloudflare pattern; the Cloudflare `agents` SDK 0.35.0 peer-depends on `@earendil-works/pi-durable ~1.8.0`, so the engine is the platform's own substrate. The controller verbs are the whole wire protocol: each verb is one commit and maps to an HTTP endpoint delivering the typed signal. `duplicate` is final, which the existing duplicate-signal test pins and which is what makes DO at-least-once alarms and webhook retries safe.

Execution: disposable per-phase sandboxes through the D13 port; parked jobs hold no live VM. Human plane: gate-pending state drives Web Push / Slack cards / email, deep-linking to a gate whose buttons call the same verbs; a PWA-first client supports approve/reject/request-change/assign plus an evidence card, never long diffs. This matches the market-converged pattern (Claude Code cloud sessions, Codex Cloud, Cursor/Grok Build, Devin, Copilot cloud agent, Factory): nobody syncs the local checkout; work lands on a branch. Cost: ~1,000 parked jobs with one daily alarm ≈ the $5/mo plan floor; container cold starts ~650 ms–3 s; model tokens dominate everything.

### D19 — `/spec`'s canonical home is the job's git branch (settled — designed, unbuilt)

The phase-boundary pipeline: RED settles → the composition reaper exports `/spec` from the sandbox into the session-owned evidence store, then deletes the sandbox; the human approves → the observer performs the git effect (commit the session-held `/spec` to the job branch) and freezes the branch SHA, the `/spec` tree hash, and the F2P/P2P baseline; GREEN clones from the branch and verifies the clone's `/spec` tree hash equals the frozen one — mismatch fails closed. A crash between approval and push is recovered by the observer re-running the idempotent push on open.

### D20 — `pi-env` is the sandbox bridge dependency, gated (settled — designed, unbuilt)

`RemoteExecutionEnv` lives in `@earendil-works/pi-env`, not pi-durable, and speaks a framed stdio protocol over a launched command — one connection per sandbox (`Connection({ command: ["sbx", "exec", "-i", name, daemonPath] })`), one env per conversation sharing its `id` — so the microVM's filesystem and shell become the phase's `ExecutionEnv` with zero changes to workflow, context, or checks. Host mode requires nothing; the dependency is only loaded for the sbx/cloud tiers.

### D21 — Eager teardown: the composition reaper plus a TTL backstop (settled — designed, unbuilt)

A composition-owned observer over committed phase receipts: when a phase settles (including a needs-human park), it exports evidence and closes the workspace — between commits, idempotent by workspace key, keyed by phase so intra-phase retries keep the workspace. It replays committed docs on host open/recovery, reaping anything whose phase settled while the host was down; the cloud TTL (`15s–24h`, `on-timeout: delete`) is the unconditional backstop. It is an observer rather than a workflow task because a teardown task would be a third sanctioned external-effect exception; the intent (phase settled) is already committed by the workflow, and the effect is machine-level, like env provisioning.

**Honest annotations the design must carry.**

- RED/GREEN separation is an architectural bet, not an established result. No published ablation isolates a dedicated test-authoring agent as the win; HarnessTax (December 2026: harness choice moves cost more than success; Pi's four-tool set sits on the Pareto frontier; subagents cost 3× with no gain) supports the shape without proving it. Plan an ablation: a job mode where one conversation does both, measured by the same PROVE evidence.
- Gates make the *verdict* deterministic, not the model's output. Keep the claim precise.
- ESEM 2026 found spec artifacts present in PRs did not reduce defects. Our claim is *enforcement* — artifacts plus mechanical gates plus a human gate — never artifact presence.
- Held-out/hidden tests gave only minimal improvement in adversarial benchmarks (EvilGenie). We deliberately choose TDD transparency plus the frozen baseline plus the human gate over GREEN-invisible tests.
- NIST CAISI: passing tests ≠ intent — an agent passed by commenting out an in-code assertion. The human spec gate stays load-bearing forever.
- Docker's cloud API is explicitly experimental: no completion webhooks (polling plus idempotency keys), no published regions, default quotas (10 concurrent); GitHub's gh-aw retired the docker-sbx runtime. The cloud adapter must stay swappable behind the port (E2B and Daytona are drop-in alternatives).
- Cloudflare containers are GA but `durable_object` scheduling and snapshots are public beta; the legacy `Container`/`Sandbox` classes end 2026-12-31 (use `ctx.container`); DO alarms are at-least-once, made safe by keyed idempotent signals.

## 7. Research basis (December 7 2026, current-state verification)

The pinned facts §6 rests on, recorded so a future session does not re-derive them.

- **Engine.** `@earendil-works/pi-durable` latest is still 1.8.0 (re-published 2026-12-03); `FileSystem.flushDir` is required; `RemoteExecutionEnv` lives in `pi-env`; `ExecutionEnv = FileSystem + Shell` is the engine's complete execution seam, resolved per use from the committed sandbox doc; `createEnvConformance()` is the ready-made backend conformance suite; the Cloudflare adapter `openDurableObjectSqliteStorage` is shipped.
- **Docker Sandboxes.** Latest stable v0.55.1 (2026-12-01); v0.55 is breaking (env vars → `sbx settings`, HTTPS-only credential injection, CVE-2026-136998). Local is a microVM with create-time mounts, five isolation layers, deny-by-default network, credential proxy. Cloud is the same microVM model on Docker-managed compute, second-metered ($0.07–$1.12/hr by size), TTL 15s–24h, stopped sandboxes cost $0, and **no host mounts in cloud mode** (clone/cp/files-API/git only — hence the backend-neutral contract). The Sandboxes API v1 is experimental, with official TS/Go/Python SDKs and no webhooks.
- **Cloudflare** (docs checked November–December 2026). DO SQLite storage 10 GB/object, alarms at-least-once, hibernating WebSockets free while asleep, idle DOs ≈ $0 beyond the $5/mo plan floor and storage; Containers GA 2026-04-13, ~650 ms–3 s cold start; Sandbox SDK 1.x (0.x ends 2026-12-31); Web Push and Email Sending in beta; no native APNs/FCM integration (use a push provider or direct fetch).
- **Evidence formats.** CTRF spec 0.3.0 (provenance, assertionFailures; 1.0 still pending). Cucumber Messages v35 is breaking, godog is pinned at v0.16.0/Messages v34 — pin via godog, do not track Messages HEAD.
- **Test-integrity literature** (2025–2026). SWE-bench's restore-graded-tests pattern (issue #600 closed as handled; #620 catches fake-pass logs by exit-code comparison); SplitBench (November 2026) trusted-oracle separation blocks 75% of worst-case attacks; Probe to Generate (ASE 2026) found 77% of SWE-bench Verified instances admit surviving variants, and re-grading drops resolve rates 4.2–9.0pp; SpecBench's compositional holdout gap grows ~28pp per 10× code size; SWE-Bench Pro V2 (September 2026) regrades in a network-restricted fresh sandbox.
- **Market convergence for remote agents** (verified December 2026). No product syncs the local checkout; the converged shape is a durable control plane, disposable per-phase compute, branch/PR as the handoff boundary, and push-on-input notifications. Devin VM time is "a small fraction" of usage; on-demand beats long-running VMs for gate-heavy workflows.
