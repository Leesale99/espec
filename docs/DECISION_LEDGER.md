# Decision ledger — the settled and designed-but-unbuilt decisions

The forward-looking half of the v2 design record: every decision this project has settled, with its rationale and
status. The architectural contract is `AGENTS.md`; the target design is `DESIGN_FROM_ZERO.md` (which defers the
out-of-scope rows to this file); the completed build order is `history/PLAN_FROM_ZERO.md` (archived). D7–D21 are not
built and are not part of the local MVP; D22's TLA+ mechanism specs are MVP scope, built with Phases 2 and 6 and
TLC-verified; D23's port and its host backend are MVP scope (they amend the workspace model of Phases 3–6), while
D23's sandbox backends, D24, D25, and D26 are post-MVP, designed and unbuilt; D27 records two composition validation
windows accepted for the MVP; D28 records the freeze-digest hardening the Phase 10 R-10.9 drill forced.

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

**Amendment (December 2026): the job is a background anchor.** `commitPlan` creates the `JobTask` with
`background: true`. Engine facts: background is legal only for conversation-owned tasks (children are engine-forced
non-background) and removes the task from the root conversation's abort traversal and idle waits — while
`harness.abortTask(jobTaskId)`, which is exactly what `abortJob`/`cancelPlan` call, still reaches the job and
cascades through its whole ordinary subtree (job → phase → conversation → checks, rule 5/11). The effect: the main
conversation's lifecycle never kills a job; the verbs remain the only way to end one, and
`Conversation.abort({ background: true })` stays the deliberate host-side kill-everything escape hatch. Guard rule 11
reshapes to: `background: true` appears exactly once in the system — the controller's `commitPlan` `createTask` of
`espec.job` — and nowhere else.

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

**Amendment (December 2026): the client seam is a named contract.** The verbs stay the only interface a client
needs, but the surface a client is handed should be explicit rather than implicitly the composition barrel, which
also exports `openEspec`, the live-settings holder, and the host handle. Two shapes are recorded and neither is
chosen — a thin gateway facade in `composition/` serializing onto the existing command queue, or a port interface
typed in `state/` vocabulary with the implementation injected at composition (the `JobBackend` pattern, D23).
Deferred with the remote tier (D18); design doc §9 carries the paragraph, and the decision point is the first
non-process client.

### D6 — Two-tier checks: evidence checks are child tasks; progress checks are capability calls (settled)

Rule: **a check is a child task iff its result is gate evidence; otherwise it is a capability call inside the phase body.** A check whose result is gate evidence must be journaled before the gate can read it — the receipt, not a recomputation, is the fact.

- RED's "tests must fail appropriately" is evidence — it is what the human approves at the spec gate. Therefore: a child check task per RED attempt (owned by RedTask, keyed by attempt), typed outcome `{ failures, outputRef, matchedSpec }`. The crash case is the clincher: a host crash between "tests ran" and "report committed" must not make the human approve recomputed evidence — the child task's terminal outcome is durable the moment the check finishes.
- PROVE is all evidence → all child check tasks: `failFast` where checks short-circuit, `allSettled` where independent evidence accumulates.
- GREEN's self-verification loop uses progress checks freely (the agent iterating against `run_tests`, `replay: "safe"`) — GREEN's authoritative gate is PROVE, not its own loop.
- Progress checks: idempotent, keyed by attempt, safe to re-run on resume.
- Mechanics: check tasks attach to the phase conversation (`TaskOptions.conversationId` = the GREEN conversation) so `runtime.env()` resolves the job's worktree via the SandboxDoc env callback — checks run in the sandbox, never on the host.

**Amendment (December 2026, with D23): PROVE owns its conversation.** The two-worktree job model splits RED's `/spec`
from GREEN's `/src`, so PROVE must verify the union. `ProveTask` therefore creates its own task-owned conversation
whose `SandboxDoc` references the backend's union workspace, and its checks are conversation-owned in PROVE's
conversation — replacing the earlier "checks attach to the GREEN conversation" mechanics, which assumed one shared
worktree. The abort cascade is unchanged in shape: job → PROVE → its conversation → its checks.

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

## The verification decisions (D22, settled — MVP scope, built and TLC-verified)

### D22 — TLA+ mechanism specs for the gate machine and promote; lockstep and mutation discipline (settled — MVP scope, built and TLC-verified)

Two crash-critical mechanisms carry plain-TLA+ specs, exhaustively model-checked with TLC. Adopted from the
pi-durable-bot ("Pots") precedent, where a spec of exactly this shape found a real bug before shipping: a crash
between taking a wake and journaling its decision produced a different wake ID on restart, and the engine admitted a
second submission — an interleaving the drill suite sampled but did not prove. espec's equivalent hazards — gate
receipts under verb/crash interleavings, and the promote effect sandwich — are drill-tested (design doc §10.2) and,
until these two specs landed, only sampled; the specs now prove the machine's interleavings exhaustively, while the
drills remain the end-to-end acceptance bar.

- **`spec/Gates.tla`** (landed with Phase 2, alongside the mechanism): the gate machine — gate sleep on derived
  keys, duplicate delivery, the re-opened gate's entry counting, the needs-human park, and `CrashAndRestart`.
  Invariants in the Pots shape: one receipt per key, the entry counter never regresses, a consumed signal cannot
  wake a second sleep; liveness: an admitted decision eventually routes. (D26 removed the deadline dimension; the
  broken-variant mutation now bites on the disapproval park instead.)
- **`spec/Promote.tla`** (landed with Phase 6): the promote effect sandwich in the Pots `Outbox.tla` shape — the
  memo → effect → receipt program counter, `CrashAndRestart` in every window, and read-only verification
  (`merge-base --is-ancestor`) as the `findSent` analog. Invariants: no second merge after a landed effect, a
  receipt only after a completed effect, divergence fails closed.
- **Lockstep** (the `AGENTS.md` amendment, same change): a change to a modeled mechanism — the wake router, the
  park helpers, gate key derivation, promote recovery — changes its spec in the same change, and the TLC run is part
  of that change's verification. The spec lands with the first code, not after — the same timing rule as the guards.
- **Mutation validation on introduction**: a spec is not trusted until it has been deliberately broken and TLC has
  failed on the break — the same discipline the guard suite applies to its negative samples. The mutations are the
  ones each header records: `Gates.tla`'s `RouteRetryBroken` re-opens the answered gate entry instead of one outward
  (`EntryMonotonic` and `NoSecondWake` fail on the disapproval-park trace); `Promote.tla` ships three broken bodies —
  `RecoverLandedBroken`, `LandBroken`, and `RecoverDivergedBroken` — each failing under the shipped config. The broken
  bodies stay commented in their module (`Next` never names them); the verification paragraph below records the
  observed failures.
- **Honest boundaries in each spec header**, in the Pots convention (their Outbox header names exactly which
  platforms cannot be exactly-once): `Gates.tla` does not model the agents or conversation mechanics;
  `Promote.tla` does not model git's own failures, only our windows around it.
- **Tooling**: `scripts/tlc.ts` in the Pots shape — Java 11+ (the discovery probe rejects an older runtime instead of
  letting TLC fail on it), `tla2tools.jar` at `$TLA2TOOLS` or `.tla/`, one TLC run per `spec/*.cfg` with
  `-workers auto`, wired as `pnpm tla`. TLC is **not** part of `pnpm test`: no phase exit bar changes; CI runs it
  where a JDK exists. State spaces stay small by construction (bounded constants, `CHECK_DEADLOCK FALSE`) — the Pots
  range is hundreds to low millions of states.
- **Property-test mirror**: where a spec invariant is a pure function of committed facts (key derivation, digest
  determinism), the ordinary `node --test` suite asserts it. Adopt
  `fast-check` as an exact-pinned devDependency only when the first such property test lands, never as a standing
  requirement.
- **Explicitly not adopted from Pots**: `background: true` children (their child agents are deliberately outside
  abort cascades; ours is load-bearing — rule 11, reshaped by the D3 amendment so the job itself is the one
  background anchor and nothing below it is background); the absence of `migrate` functions (their hand-coded
  old-checkpoint compatibility is the trap Z7 exists to avoid); the built-ins-only durable surface (two tasks and
  one doc family cannot express a spec-gated loop); the long-lived root conversation (D1 rules).
- **Relation to D17**: D17's "formal methods (TLA+/Kani) are opt-in for protocol invariants" governs what the kit
  recommends to *user projects*; D22 is about espec's own mechanisms and changes nothing in D17.

**Verification (both specs landed and model-checked).** `pnpm tla` runs both configs clean on tla2tools.jar v1.8.0 /
TLC2 Version 2026.12.06.053005 under OpenJDK 21.0.13.1: `Gates.cfg` explores 6465 generated / 1536 distinct states at
depth 16, `Promote.cfg` 26 / 20 at depth 7, and the runner reports `all 2 specification(s) ok`. Mutation validation on
introduction, as each header records it: `Gates.tla`'s broken `RouteRetry` — re-opening the answered gate entry
instead of one outward — violates `EntryMonotonic` and `NoSecondWake` on the disapproval-park trace, and
`Promote.tla`'s three variants each fail under the shipped config, with the broken bodies left commented in the
module.

**Promote record (Phase 6, landed).** `spec/Promote.tla` + `spec/Promote.cfg` model the effect sandwich as a durable
journal (effect memo, receipt memo, target/branch heads, merge count, terminal outcome) plus an ephemeral program
counter a crash resets. Actions: `Intent`, `Land`, `RefuseLanding`, `Receipt`, `Settle`, `MoveTarget`,
`MoveTargetAfterMerge`, `CrashAndRestart`, and the four recovery actions (`RecoverReceipt`, `RecoverLanded`,
`RecoverNotLanded`, `RecoverDiverged`) that read the journal instead of trusting the lost invocation. `MoveTarget` and
`MoveTargetAfterMerge` are two separate windows because the resume path classifies them differently
(`workflow/promote.ts:203-227`): a target that moved before the effect has no readable landing, and a target that moved
off the merge while the receipt was lost is neither the recorded pre-effect tip nor a reachable landing — both settle
`unsatisfied`, so no receipt is minted and no second landing happens. Invariants: `NoSecondMerge`, `ReceiptAfterEffect`,
`LandedFromBase` (a landed outcome carries the job's base and a target that still contains the merge),
`DivergenceFailsClosed` (an `unsatisfied` outcome mints no receipt and never renames a target that moved off the merge
as anything but diverged), and `TypeOK`; liveness is deliberately not claimed because a crash loop can always starve the
settle action. `DivergenceFailsClosed` holds on a reachable `merged = 1` state by `RecoverDiverged`'s guard, not by an
absent transition. Honest boundary: git's own failures are not modelled, only our windows around the effect; an
unreadable target, a target that advances past the merge while still containing it, and a target that moves after the
receipt settled (reconciliation's receipt-tip classification) are named in the header's unmodelled list, as is the
abort handler, which performs no effect and cannot merge, so it adds no interleaving to these invariants. The correct
spec explores 26 generated / 20 distinct states at depth 7 clean. Mutation validation on introduction, with the broken
bodies left commented in the module and the exact edits plus traces in its header — under the shipped
`spec/Promote.cfg` each variant fails, and the variant-specific invariants are shown with only that invariant in the
config (TLC reports one violated invariant per run):

- (1) `Land` + `RecoverLanded` replaced by their broken bodies (re-merge without verification) violates
  `LandedFromBase` (42 generated / 33 distinct, depth 8), `NoSecondMerge` alone (45 / 35, trace
  `merges = 0 → 1 → crash → intended → 2`), and `ReceiptAfterEffect` alone (49 / 37).
- (2) `Land` alone replaced by its broken body (drops the `merged = 0` / `pre = Base` / `targetHead = Base` guards)
  violates `LandedFromBase` (34 / 27, depth 8, trace `MoveTarget → pre = Elsewhere → land → landed`); every other
  invariant holds.
- (3) `RecoverDiverged` alone replaced by its broken body (a target that lost the merge settles `landed-unreceipted`)
  violates `LandedFromBase` (24 / 19, depth 8, trace `Land → crash → MoveTargetAfterMerge → landed`), which is what
  makes the post-merge window load-bearing rather than unreachable.

All three must fail on any change to the promote recovery mechanism, together with the rest of `pnpm tla`. The
broken `Land` keeps the module's `merges < 2` bound so each mutant's state space stays finite and every run above
terminates; the depth and counts were re-measured under TLC 2.0 (rev ee917f6, TLA+ Tools 2.0 2026-12-06) on
OpenJDK 21.0.13.1.

Rationale:
- The duplicate-signal storm drill samples one interleaving out of many; TLC exhausts all of them at this state
  machine's size. The Pots wake bug is the existence proof that this hazard class hides in interleavings drills miss.
- Promote is the one external effect where "crash-safe by first-write-wins memo" is a claim about every crash
  window — exactly what a program-counter spec states, and what R-10.2's real-kill drill samples.

## The workspace and landing decisions (D23–D24, settled — the port and host backend are MVP scope; the sandbox backends and runner-mode are designed, unbuilt)

### D23 — The job backend port: one per-job backend for workspaces, landing, and recovery mode (settled — port and host backend are MVP scope)

One backend per job, selected at `commitPlan` (default `host`) and frozen into the `JobTask` input with the derived
branch and declared target — never re-chosen mid-job. The backend owns every job-level external effect except
checks: workspace provisioning, env resolution, the landing, read-only verification, teardown. Git appears in exactly
one file: `composition/backend-git.ts`, the host backend's implementation. The `JobBackend` interface is state
vocabulary (`state/backend.ts`); workflow task definitions are factories parameterized by it, assembled by the
composition registry (a downward import); `workflow/promote.ts` keeps only the durable sandwich — memo key →
`backend.land(spec)` → receipt, verify-by-read on resume, `effectStatus` in the abort handler — and `reconcile.ts`
calls `backend.verify` and stays the sole `ReconciliationEvent` writer. Guard rules 5 and 6 reshape accordingly. The
D22 `Promote.tla` spec is unchanged: it models the sandwich and the crash windows, which are backend-agnostic by
construction.

The job workspace model: `prepareJob` provisions a fresh feature branch (name deterministic from `planId`) and two
worktrees at the job's base commit — git refuses two worktrees on one branch, so both sit detached at the base; RED
is scoped to the project's `/spec`, GREEN to its `/src` — plus the union view PROVE's checks run against (the host
backend materializes a third checkout with both diffs applied). On the host backend the "mounts" are D13's T0
tool-level path scoping (`ScopedExecutionEnv`); on sandbox backends they are real mounts. Landing applies each
worktree's diff to the feature branch in `/spec`-then-`/src` order, then merges the branch to the declared target —
conflict-free by construction, which is the point of the separation: D9's `/spec` boundary and D13's T0 scoping made
physical, and the landing trivially safe.

The backend contract (D13's semantics lifted to job level): `prepareJob(spec)` idempotent by job workspace key,
reattach by name plus content check, fail closed on mismatch; `envFor(ref)`; `land(spec)`; `verify(spec)`, read-only;
`close(ref)`. Recovery mode is **declared by the backend** and follows agent placement, not file placement:

| backend | execution env | agent placement | recovery | status |
|---|---|---|---|---|
| `host` | host worktrees, path-scoped (T0) | host-driven | clean (R-3.5 rules: attempt charged, park, fork + reattach) | **MVP** |
| `sbx` | local microVM, `/spec` + `/src` mounts | host-driven via `pi-env` (D20) | clean — the sandbox persists across host death; fork + reattach by name | designed, unbuilt |
| `sbx-detached` | local microVM, mounts | detached runner | runner-mode (D24) | designed, unbuilt |
| `remote` | cloud microVM, `sbx --cloud cp` in/out | detached runner | runner-mode (D24) + branch-as-boundary | designed, unbuilt |

`sbx-detached` deserves its honest note: it buys no local capability the host-driven `sbx` shape lacks; its value is
**parity** — the runner-mode recovery path exercised locally, before the remote tier depends on it.

Remote durability: the branch is the work boundary (D18/D19) — the detached runner pushes its worktree to the job
branch and espec awaits the push; the sandbox and its copy-out are never load-bearing for durability, which turns
the D21 TTL into hygiene rather than a correctness hazard. The runner needs model credentials inside the sandbox
(`sbx settings` is the seam; the pi-durable-bot precedent recorded a similar secret-masking gap — carry the
annotation).

Rationale:
- Two worktrees make the RED/GREEN boundary physical and the landing conflict-free by construction — the boundary
  stops being a convention GREEN could blur and becomes something the backend enforces.
- The port is the env-callback pattern applied to the last remaining effect in a generic zone; D13 already promised
  "the harness speaks a backend-neutral contract and never sees the row it runs in" — D23 is that contract's concrete
  shape, and D18's remote tier needs it anyway.
- One recovery rule (agent placement) replaces per-backend ad-hoc reasoning, and it kills a tempting future mistake:
  a local detached runner for CPU isolation buys runner-mode complexity and gains nothing the host shape does not
  already provide — except deliberate parity.

### D24 — Runner-mode phase admission for detached agents (settled — designed, unbuilt, post-MVP)

Applies when the backend's agent placement is detached (`sbx-detached`, `remote`). The phase admission changes shape:
the `brief` commit memoizes a launch id (first-write-wins) and launches the detached runner instead of admitting a
submission; the phase parks on a typed `PhaseReported` signal keyed by `(planId, phase, attempt)`; the runner
reports to the owning host's inbound edge — signals are the engine's only inbound edge, the pi-durable webhook-wait
pattern — and the host handler delivers the signal. A parked sleep is durable: a host death while the runner works is
recovered by the park resuming, still sleeping on the same key, and the runner's (retrying) report waking it.

Recovery by probe, not relaunch: a rerun finds the memoized launch id and probes read-only — is the runner alive, did
it write its result, did it push the branch? — before any relaunch. This is the promote pattern verbatim (memo →
effect → receipt) with the probe as the `findSent` analog from the pi-durable-bot outbox. The runner pushes its
worktree to the job branch (branch as the durable boundary), so copy-out and sandbox deletion are hygiene, not
correctness.

Honest limits to carry:
- An abort of the phase cannot kill the detached process — the cascade aborts the task, not the OS process; a backend
  `stop()` is D21 reaper territory.
- A crash between the runner's report and the signal commit is recovered by the runner's report retry or the probe on
  rerun — the same `landed-unreceipted` window promote already carries.
- The MVP is unchanged: host-driven phases never create the orphan. But the phase admission goes through one helper
  (never inline submission code), so runner-mode is a later admission mode, not a rewrite.

## The gate-delegation decision (D25, settled — designed, unbuilt, post-MVP)

### D25 — LLM gate judgment: delegated gates, human by default (settled — designed, unbuilt, post-MVP)

A human may delegate gate decisions to an LLM judge, per job — the whole run or named gates — and the human remains
the default. Delegation is explicit and journaled, and the human always keeps race rights: first writer wins. The
human's signal and the judge's completion race the same sleep; the gate advances once, and the loser's decision has
no effect — the engine's key discipline (a key names one wait, and a consumed key cannot wake a second sleep)
supplies the typed refusal instead of a workflow-level lock. There is no exclusive handover and no revoke path:
delegation changes who may answer a gate, never who owns the job.

Mechanics reuse the park machinery rather than adding shapes. A delegated gate is `gateSleep` sleeping on two signal
keys — the human's gate key plus the judge conversation's built-in `SubmissionSettled` key, the
`SubmissionDraft.notify` pattern D2 already uses for phase conversations. The judge is a conversation-owned child
task in `workflow/` with a judge role pack in `context/`: a fresh conversation seeded only from committed documents
(rule 6), reading exactly the evidence sections a human would read, with no coding tools. Its verdict is journaled
as gate evidence before the gate reads it (D6), carrying the `planDigest` the delegation was authorised against —
the same binding every `GateDecision` commits (Z3), so audit can prove which plan content the judge acted on.

D3 is preserved in letter: no model mediates any workflow *verb*; a model satisfies a *gate* only after a human verb
sanctioned the delegation. PROVE is untouched — mechanical evidence is never delegated, and a judge reads evidence
but never produces it. Promote-gate delegation is possible but flagged: it hands the model the decision that
releases the one landing effect (D23), making it the riskiest delegation and a likely human-keep default.

The surface is explicitly not settled: a tenth verb (`delegate`) versus a delegation/policy field settable through
`commitPlan`/`amendPlan`. A new verb is a lockstep contract change — the nine-verb list, `GateDecision.verb` values,
the guards, and D22's `Gates.tla`.

Obligations when built: `Gates.tla` changes in the same change (the wake router gains a second producer) and re-runs
its broken-variant mutation check; the OVERVIEW gate guarantee sentence and the "human gate stays load-bearing
forever" language are amended in the same change, never ahead of it.

Zone impact: none. Every new shape is additive inside existing zones — a `workflow/judge` task, a `context/` judge
role pack, `state/` verdict and delegation types. Steering remains a separate lane: gate judgment composes with
existing park machinery, while prose steering is an input-side problem (raw events needing an inbox and a
classification layer, the pi-durable-bot waker problem) and stays out of scope.

## The gate-deadline deferral (D26, settled — designed, unbuilt, post-MVP)

### D26 — Gate and park deadlines leave the MVP; expiry returns as an explicit verb (settled — designed, unbuilt, post-MVP)

Z2 — ambient gate and park deadlines, `gateTimeoutMs` snapshotted into the job and a first-write-wins `until` memoized
per wait — is removed from the MVP after review exposed its fault class. The trigger was concrete, not a taste for
less machinery: an expired gate re-opens onto the engine-expired key and faults (`checkSleep` refuses a sleep on a
consumed or expired key, and `sleepWake` marks a listed key expired only when `until <= now`). Receipt-based entry
derivation is sound only while keys are consumed by real answers; with signals-only parks that holds by construction,
because no `until` is ever committed and `harness.wake()` is always inactive. Patching the expiry path would have kept
the fault class and the clock race; removing the ambient deadline removes both.

Parks are now the engine's hibernation-blessed shape — a signals-only sleep on the addresses the committed receipts
name (examples 38/39/43), which the remote tier's hosting notes prefer exactly (D18's DO alarm re-arms from
`harness.wake()`, so an inactive wake is the desired resting state). Staleness becomes a projection concern, not
durable machinery: a dashboard shows park age from the receipt timestamps (`JobDoc.park` plus the gate receipt's
`at`), and no clock thread needs to reach into the task tree.

Expiry returns post-MVP as an explicit `expireJob` verb delivering a typed signal — a decision a human or a policy
host makes through the same one-commit verb shape as every other, which fits "humans steer only through typed
signals" better than an ambient clock race. Abandoned-plan expiry stays deferred beside it, on the same verb.

Rationale:
- The expired-key re-open is the decisive evidence: removing `until` makes the expired state unreachable, which turns
  "a gate must never re-sleep on an engine-expired key" from a handled path into a proof obligation the guards can
  assert (no sleeping state in `src/` carries `until`).
- A consumed key therefore names a real answer on both sides, which is what makes "entry = receipt + 1" sound for the
  sleeping task and the answering verb alike (R-2.2/R-7.5).
- An ambient deadline also loses the routing race it was meant to resolve: with no clock wake, the park's first-listed
  key is the human's, so a retry and an intervention delivered before one wake cannot drop the human's instruction
  when the router routes by the wake's own signal (the B2 fix).
- Fewer durable shapes: no memo name, no `until` on any checkpoint, no `expired` park reason, and no second clock
  consumer — the same reduction steadies the model (D22) and the code.

Obligations carried with the deferral:
- `DESIGN_FROM_ZERO.md` marks **Z2 deferred (D26)** in place, keeping the Z-numbering stable; §8's host gate policy,
  the `commitPlan` snapshot, the deadline fault row, and the modelled action all go with it in the same change.
- `spec/Gates.tla` loses the deadline dimension (`until`/`deadline`/`deadlineKey`/`Tick`/`ExpireGate`/`ExpirePark`/
  `RerunCommit`/`DeadlineIsMemoized`), and its broken-variant mutation moves to the disapproval park: a reachable
  state where a `RouteRetry` that forgets to move the entry outward leaves the re-opened gate sleeping on the
  consumed key (`NoSecondWake` and `EntryMonotonic` fail). Validated under TLC 2.0 (tla2tools.jar v1.8.0, JDK 21):
  the shipped spec is clean (6465 states generated, 1536 distinct, depth 16), and the broken `RouteRetry` violates
  both invariants on the disapproval-park trace.
  - The same first run found the spec had never been parsed: the header comment's `*)` closed the comment early,
    `decision = "none"` compared a tuple to a string (TLC 2.0 errors rather than answering FALSE), and the cfg
    lacked the `CHECK_DEADLOCK FALSE` its own comment documents. All three fixed in the same change;
    `NoDecision = <<"none", 0>>` keeps `decision` type-homogeneous.
- `AGENTS.md` is untouched: it never named deadlines, and the change crosses none of its boundaries.
- The honest limit worth naming: a crash between a park's wake and the routing commit can consume an intervention
  whose instruction text is not journaled; the route is re-derivable only from `park.from` (the gate re-opens, the
  text is lost). This is a pre-existing narrow window opened by the engine's consume-on-wake semantics, not by this
  removal, and it is recorded for the post-MVP `expireJob`/prose-steering work rather than repaired in the MVP.

## The composition validation window (D27, settled — accepted for the MVP)

### D27 — Gate verbs validate outside the commit; two accepted windows (settled)

The workflow verbs validate the park they address **outside** their commit, reading `JobDoc` with
`harness.snapshot()` because composition must never `tx.doc()` a `JobDoc` member (R-7.3, rule 2). That is the design's
own mandate, not an implementation shortcut: a verb must refuse a wrong gate with zero writes, and the supervisor alone
owns the job document.

The command queue serializes verbs, but it does not serialize a verb against the job's concurrent wake-and-routing
commit. Two human decisions issued back-to-back can therefore both validate against the same park and the second can
deliver on a key the first wake has already consumed — for example `intervene` followed immediately by `retry` on the
same round. The engine latches the signal, the caller observes `delivered`, and the memo is stranded; the routing
commit has already chosen the wake it saw. Hosts observe the park (as the composition and spec-gate suites do) before
deciding; a client that fires decisions without observing the committed park is outside the MVP's supported shape.

The companion window is documented in `src/workflow/needs-human.ts`: if the process dies between a park's signal
consumption and the routing commit, an intervention's instruction text is not journaled and is lost — the route is
re-derivable only from `park.from`, so the gate re-opens without the human's words. This comes from the engine's
consume-on-wake semantics and is accepted for the signals-only MVP, consistent with Z2's deferral discipline (D26) and
the post-MVP prose-steering work.

Both windows are settled and accepted, not open: the MVP adds no durable retry of a typed signal and journals no
instruction twice. A future fix would need a park check inside the signalling commit — which the rule against
composition `tx.doc()`ing a `JobDoc` forbids — or a supervisor-side inbox the routing commit reads.

## The freeze-digest hardening (D28, settled)

### D28 — The spec-gate freeze records the frozen document's own digest (settled)

The spec gate stores `JobDoc.approvedPlan.planDigest = PlanDoc.planDigest` — the digest carried by the very document
read in the freezing commit — and no longer copies the `SpecApproval` signal's digest. `PlanDoc` therefore gains a
required `planDigest` member, written by `commitPlan`/`amendPlan` in the same commit as the content it hashes (the
controller already computes it for its `GateDecision`, so the tree still has one hasher and one set of callers,
rule 3). The invariant the shape buys: `approvedPlan.planDigest === planDigest(approvedPlan.plan)` for every freeze,
always.

Forcing evidence: the Phase 10 R-10.9 drill (`tests/drills.test.ts`, the test-only held `spec-gate` handler). In the
old shape the freeze read the plan with `tx.doc` inside its commit but took the digest from the signal, so an
`amendPlan` landing between the approve commit and the freezing commit was stored as content under a digest naming the
bytes the human approved — a receipt naming bytes the freeze never froze. The drill now asserts the frozen digest
equals `planDigest(frozen.plan)` and `planDigest(PlanDoc.plan)`, and that the approval's `GateDecision` still names
the pre-amendment content.

Rationale:
- A receipt's digest must name the receipt's content, or the audit chain proves nothing about what was frozen. Reading
  the digest off the document makes the agreement a property of every committed `PlanDoc` member rather than of one
  signal's timing.
- The workflow zone may not hash (rule 3: sha-256 only in `composition/plan-digest.ts`), so the choice was a digest on
  the document or a second hash implementation in `workflow/`; the member keeps the zone rule intact.
- Z3's posture is unchanged: the approve decision still carries the digest of the bytes the *approve* commit saw, so a
  window amendment surfaces as a decision-vs-frozen digest mismatch — evidence, not a gate. No verb refuses on a
  mismatch, and the freeze's own in-commit `tx.doc` re-read (R-7.6, rule 2) remains the only resolution.

Obligations carried with it: `DESIGN_FROM_ZERO.md` §5's `PlanDoc` row and §6's Z3 paragraph, and
`history/PLAN_FROM_ZERO.md` R-7.2/R-7.6/R-10.9 with their acceptance rows, state the document-digest semantics in the
same change. `AGENTS.md` is untouched: rule 3 still holds verbatim (the controller verbs are the only `plan-digest.ts`
callers, and every `GateDecision` names the plan read in that commit) and rule 2 already names the freeze's in-commit
`PlanDoc` read.
The guards are untouched too: the digest is an ordinary document member, not a new family, task, tool, or effect.

**Honest annotations the design must carry.**

- RED/GREEN separation is an architectural bet, not an established result. No published ablation isolates a dedicated test-authoring agent as the win; HarnessTax (December 2026: harness choice moves cost more than success; Pi's four-tool set sits on the Pareto frontier; subagents cost 3× with no gain) supports the shape without proving it. Plan an ablation: a job mode where one conversation does both, measured by the same PROVE evidence.
- Gates make the *verdict* deterministic, not the model's output. Keep the claim precise.
- ESEM 2026 found spec artifacts present in PRs did not reduce defects. Our claim is *enforcement* — artifacts plus mechanical gates plus a human gate — never artifact presence.
- Held-out/hidden tests gave only minimal improvement in adversarial benchmarks (EvilGenie). We deliberately choose TDD transparency plus the frozen baseline plus the human gate over GREEN-invisible tests.
- NIST CAISI: passing tests ≠ intent — an agent passed by commenting out an in-code assertion. The human spec gate stays load-bearing forever.
- Docker's cloud API is explicitly experimental: no completion webhooks (polling plus idempotency keys), no published regions, default quotas (10 concurrent); GitHub's gh-aw retired the docker-sbx runtime. The cloud adapter must stay swappable behind the port (E2B and Daytona are drop-in alternatives).
- Cloudflare containers are GA but `durable_object` scheduling and snapshots are public beta; the legacy `Container`/`Sandbox` classes end 2026-12-31 (use `ctx.container`); DO alarms are at-least-once, made safe by keyed idempotent signals.
- **The mechanism specs (D22) prove the machine's interleavings, never the agents' behavior.** `Gates.tla` and `Promote.tla` say nothing about RED/GREEN output quality; the human spec gate stays load-bearing, and the drills remain the acceptance bar.
- **Recovery mode follows agent placement, not file placement (D23).** Host-driven agents over remote-looking sandboxes still recover cleanly; only detached runners need D24's await machinery — and `sbx-detached` exists for parity with the remote tier, not for any local need.
