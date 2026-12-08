# Decision ledger — the settled and designed-but-unbuilt decisions

The forward-looking half of the v2 design record: every decision this project has settled, with its rationale and
status. The architectural contract is `AGENTS.md`; the target design is `DESIGN_FROM_ZERO.md` (which defers the
out-of-scope rows to this file); the build order is `PLAN_FROM_ZERO.md`. D7–D21 are not built and are not part of
the local MVP.

## The loop decisions (D1–D6, settled and built in v2)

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

## The project-side decisions (D7–D21, settled — designed, unbuilt)

### D7 — Spec content is plan vocabulary; rules are GREEN's contract (settled — designed, unbuilt)

`PlanSeed` gains a `spec` section: rules `{id, statement, category, authority}` — `category` names what kind of rule it is (invariant, policy, orchestration, interface, boundary) and `authority` names the single decision owner where it is enforced — plus business-language scenarios. `steps` is demoted to optional change-surface hints; a plan without `spec` keeps today's generic RED.

Rationale: the AgentTrust reruns (November 2026) measured the difference. With a detailed spec, zero false greens in 180 runs and the automated gate fired zero times in 210 guarded runs; with a vague spec, 41% of runs admitted "another valid reading". Spec precision is the highest-leverage artifact in the system; test tooling is secondary to it. The plan conversation — the future drafting client of `commitPlan` (D3, above) — translates the domain-expert document into this vocabulary.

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
