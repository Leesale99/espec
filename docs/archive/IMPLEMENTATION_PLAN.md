# Implementation plan

> **Archived — v1-era material.** This document describes the pre-v2 tree that was removed and no longer exists. It is superseded by [`AGENTS.md`](../../AGENTS.md) (the architecture contract) and [`docs/DESIGN_RECORD.md`](../DESIGN_RECORD.md) (the v2 design record). Keep it for history only; do not use it as a contract or as an API reference.

> **Status:** plan, not design. [`MVP.md`](MVP.md) is the design authority and [`DISTRIBUTION.md`](DISTRIBUTION.md) is the shipping decision; this document only decomposes them into ordered, demoable phases. Where this plan and `MVP.md` disagree — names, phases, error codes, module boundaries, milestone IDs — `MVP.md` wins and this plan is the thing that is wrong. No new abstractions are introduced here; every file named below is from `MVP.md` §11.

Phases expand the four milestones of `MVP.md` §12 (`M0`–`M3`) plus the pre-milestone scaffolding needed to demo `M0`, and the release plumbing of `DISTRIBUTION.md` §10. Each phase is independently demoable and lands complete: no phase leaves the loop half-wired.

## Phase overview

| Phase | Milestone | Demo |
|---|---|---|
| 0 — Scaffolding | pre-`M0` | `espec` boots and loads `espec.json`; bad config → `CONFIG_INVALID` |
| 1 — Dashboard over store + lock | `M0` | dashboard rows over a fake job, second instance → `ESPEC_RUNNING`, close/reopen resumes, `status` beside the writer |
| 2 — Plan gate → RED → spec gate | `M1` | `/commit plan` → `/start` → RED agent → checks.red → capture → `awaiting_spec` → `/approve` wakes it |
| 3 — GREEN → PROVE | `M2` | GREEN without specs on disk → capture → PROVE → `Proof` → `export` bundle |
| 4 — Promote, history, robustness | `M3` | `/promote` keyed by `proofId` → CAS with `PROMOTE_STALE`; terminal jobs from `scanTasks` + `Proof`; three crash tests |
| 5 — Release plumbing | none (`DISTRIBUTION.md` §10) | `npm i -g espec` installs and runs; `npm pack --dry-run` lists only `dist` + `prompts` |

## Conventions that hold across all phases

Stated once; never restated per phase.

**Architecture rule (`MVP.md` §1).** The workflow owns the lifecycle and the plan commit. `workflow/job/` is the only writer of the `Job` checkpoint and the only place that decides the next phase; `workflow/plan.ts` is the only writer of the `Plan` doc family. Stages, operations, Git helpers, check execution, and UI perform narrower work and never advance a job, and no client writes a plan. Every phase's work items are checked against this rule before merge.

**Dependency rules (`MVP.md` §11), four, enforced by import structure.**

1. `domain` imports nothing effectful.
2. `git` imports no `workflow`, `operations`, or `app` module.
3. `app` never bypasses workflow authority — only `workflow/job/` writes phase.
4. Only `operations/prove.ts` writes `Proof`; only `git/promote.ts` moves a ref, invoked via `operations/promote.ts`.

**Error taxonomy (`MVP.md` §5).** One `EspecError` with a free-string `code`; the whole vocabulary is `ESPEC_RUNNING · SLOT_BUSY · CONFIG_INVALID · CAPTURE_FAILED · CHECK_FAILED · SPEC_MISMATCH · PROMOTE_STALE · PROMOTE_ALREADY · NOT_FOUND`. No new codes, no refusal matrices, no per-code rows. CLI prints and exits non-zero.

**Trust rules (`MVP.md` §1, §6).** Repo, operator, host trusted; agents run unsandboxed. Model output is untrusted for correctness only. `src/app/` owns the only path text reaches a model; `/start`, `/approve`, `/promote`, `/retry`, `/abort` are host-side and return before `conversation.submit()`.

---

## Phase 0 — Scaffolding

**Goal.** Stand up the repo so that the module map of `MVP.md` §11 exists, the domain shapes and error type are in place, and the CLI boots with a loaded, loosely validated config. No store, no lock, no view.

**Demo / acceptance.** `espec` (dev build) starts, loads `espec.json`, and exits 0; a malformed config exits non-zero with `CONFIG_INVALID`. Pre-`M0`: `M0`'s demo row is Phase 1.

**Work items** — walking-skeleton order.

| # | File | Scope |
|---|---|---|
| 1 | `package.json` | Add `@earendil-works/pi-tui` at `^1.8.0` and `proper-lockfile` (`MVP.md` §14 Setup); add `build`, `typecheck`, `test` scripts. Leave `bin`/`files`/`engines`/pins for Phase 5 (`DISTRIBUTION.md` §3). |
| 2 | `tsconfig.json` | `"type": "module"`-compatible ESM output to `dist/`, strict, Node 24 target; `src/` only. |
| 3 | `src/domain/errors.ts` | `EspecError extends Error { code: string }`, `MVP.md` §5. |
| 4 | `src/domain/phase.ts` | `Phase` union from `MVP.md` §2 and small pure policy (is-attention, is-terminal). No I/O, no transitions. |
| 5 | `src/domain/models.ts` | `Plan`, `Attempt`, `Job`, `Proof` exactly as `MVP.md` §3. Types only. |
| 6 | `src/config.ts` | Load one config file, check types, ignore unknown keys (`MVP.md` §4). No defaults invented beyond the shape in §4. |
| 7 | `src/index.ts` | Package entry point; exports what later phases need, nothing speculative. |
| 8 | `src/cli.ts` | Entry point, argv dispatch skeleton, exit codes via `EspecError`. |
| 9 | `src/` skeleton | Create the `app/`, `workflow/`, `operations/`, `execution/`, `git/`, `runtime/` directories; files land with their phase, not as empty stubs. |

**Dependencies / prerequisites.** None. `pi-durable`, `pi-ai`, `chord` already installed at `^1.8.0`.

**Tests to write.**
- Config: types checked, unknown keys ignored, absent file and malformed JSON both → `CONFIG_INVALID` and non-zero exit.
- Domain: `phase.ts` policy is pure — attention set is exactly `awaiting_spec`, `needs_human`, `proved` (`MVP.md` §9's single predicate).
- Import guard test that keeps `domain/` effect-free (dependency rule 1); extended in later phases.

**Risks / open questions.**
- Test runner is not named by `MVP.md` or `DISTRIBUTION.md`. Default: `node:test` via `pnpm test` — no new dependency, matches the Node ≥ 24.15.0 floor. Confirm before the suite grows.
- Phase 0 deliberately does not add `bin`; the dev loop runs the built `dist/cli.js`. The release `bin` target and its shebang are Phase 5 (`DISTRIBUTION.md` §3).

---

## Phase 1 — `M0`: dashboard over store + lock

**Goal.** One process, one writer, one lock: open the store, take the lock, render a dashboard, and let read-only readers open beside the writer.

**Demo / acceptance.** `MVP.md` §12 `M0` row, verbatim: `espec` opens a dashboard over store + lock; a fake job via a test factory; second instance → `ESPEC_RUNNING`; close/reopen resumes; `status` reads beside the writer.

**Work items.**

| # | File | Scope |
|---|---|---|
| 1 | `src/runtime/store.ts` | `Harness.open` in `rw` and `readOnly` modes; the only storage opener in the tree. |
| 2 | `src/runtime/lock.ts` | `proper-lockfile` mkdir lock taken before `Harness.open`, released in `finally`, defaults (30 s stale); second instance → `ESPEC_RUNNING` (`MVP.md` §9). |
| 3 | `src/app/app.ts` | Open app: lock → store → view loop → alt screen; editor submit hook stubbed to the plan view only; bell slot reserved. |
| 4 | `src/app/views/dashboard.ts` | One row per job (`jobId · phase · attempts`), detail pane (plan, baseline, dir, note, proof), one-line attention banner for the attention phases, debounced bell. |
| 5 | `src/cli.ts` | `espec` boots the app; `espec status [--json]` opens `readOnly` and prints a snapshot taken at open. |
| 6 | `tests/` (factory) | Fake job factory that writes a plain `Job` checkpoint — the only place a fake job is produced, and a test-only module. |

**Dependencies / prerequisites.** Phase 0 config, domain shapes, CLI.

**Tests to write.**
- Second instance on the same project exits non-zero with `ESPEC_RUNNING` (`MVP.md` §14 fact 8: no cross-process locking in the store, so the host takes its own lock).
- `status --json` opens beside a live writer, prints valid JSON, exits 0 (`MVP.md` §9's read-only verbs rely on this).
- Close/reopen resumes: a pending or sleeping task survives and the dashboard redraws from the checkpoint (`MVP.md` §14 facts 3, 6; §10 fact 3 — a close is not a crash).
- Lock released on every exit path, including a thrown `EspecError`; a subsequent start acquires it.
- `runtime/store/` is the only module group importing the harness's open function.

**Risks / open questions.**
- `MVP.md` §9 caveat, recorded once: keep the lock's `update` heartbeat alive by keeping long work async. Phase 1 has no long work; Phase 2 inherits the constraint.
- Lock identity metadata: `DISTRIBUTION.md` §4 wants `{ pid, startedAt, version }` reachable from the refusal, while `MVP.md` §9 specifies a `proper-lockfile` mkdir lock. Reconcile in Phase 5; nothing in Phase 1 depends on the payload.

---

## Phase 2 — `M1`: plan gate → RED → spec gate

**Goal.** The first half of the loop: a plan record, an immutable start, a RED stage validated by host checks, a reproducible capture restricted to `specPaths`, and a human spec gate keyed by the attempt.

**Demo / acceptance.** `MVP.md` §12 `M1` row, verbatim: plan → `/commit plan` → `/start` → RED agent → Validate RED (checks.red) → capture → `awaiting_spec` → `/approve` wakes it.

**Work items** — walking-skeleton order: the gate first, then the stage, then capture.

| # | File | Scope |
|---|---|---|
| 1 | `src/app/views/plan.ts` | Plan view (main screen): the planning conversation; renders the committed `Plan`. |
| 2 | `src/app/commands.ts` | Parse/dispatch `/commit plan`, `/start`, `/approve`; `/commit plan` requests the workflow's plan commit; no durable writes; return before `conversation.submit()`; no lifecycle mutation. |
| 3 | `src/workflow/signals.ts` | Signal definitions and payload types: spec approval keyed by attempt `taskId`, payload `{ specCommitOid }`. Promote's signal is added in Phase 4. |
| 4 | `src/workflow/plan.ts` | Plan-commit authority: ids, revisions, the durable write; only writer of the `Plan` doc family. Takes goal and body from the client; no knowledge of conversations, views, or turns (`MVP.md` §11). |
| 5 | `src/workflow/job.ts` | Sole lifecycle writer: `/start` creates the job task with immutable input `{planId, rev, baselineOid}`, baseline resolved once; one job slot → `SLOT_BUSY` when any `espec.job` task is non-terminal; writes phase; sleeps on the spec signal. |
| 6 | `src/git/materialize.ts` | `materialize(oid, dir, { minus?: specPaths })` — `git archive | tar -x`, no worktrees, no `.git` (`MVP.md` §7). |
| 7 | `src/execution/checks.ts` | Spawn argv arrays, one log file per check, record exit code; cwd = stage dir; env inherited; no shell, no parsing (`MVP.md` §4). |
| 8 | `src/execution/agent.ts` | Prompt assembly from `prompts.red` and conversation wiring for the RED child; no knowledge of phases. |
| 9 | `src/operations/red.ts` | RED stage procedure: materialize → run agent → settle → `checks.red`; no capture, no phase write. |
| 10 | `src/workflow/job.ts` | Validate RED as one step: `checks.red` non-zero → `needs_human`, nothing captured (`MVP.md` §2). |
| 11 | `src/git/capture.ts` | Index build → `write-tree` → `commit-tree`; stable `captureAt` supplied by the workflow, identities and dates set explicitly, stable message; retention ref `refs/espec/<taskId>`; `restrictTo` constraint → `CAPTURE_FAILED` on any path outside it; host-only, after the stage task settles. |
| 12 | `src/workflow/job.ts` | Capture call with `restrictTo: specPaths`; on success persist `capturedOid`, write phase `awaiting_spec`, sleep on the spec signal keyed by the attempt `taskId`. |
| 13 | `src/workflow/job.ts` | On `/approve`: consume the single-use signal, match `{ specCommitOid }` against the current attempt, write phase `green` and stop — the GREEN stage body is Phase 3. |

**Dependencies / prerequisites.** Phase 1 store, lock, checkpoint reads and dashboard rows; Phase 0 config supplies `specPaths`, `branch`, `model`, `checks.red`, `prompts.red`.

**Tests to write.**
- `/start` input immutability: a second `/start` while a job is live → `SLOT_BUSY`; the accepted job's `input` is unchanged for the job's life (`MVP.md` §14 fact 1; §2 — a moved branch means `/abort`, never re-baselining).
- `checks.red` non-zero → `needs_human`, no commit object created, no retention ref.
- `restrictTo`: a changed path outside `specPaths` → `CAPTURE_FAILED`, nothing captured; every changed path inside → capture succeeds.
- Capture reproducibility: identical tree, parent, message, identity and `captureAt` yield the same OID; a commit object that exists without its retention ref is recomputed and the ref written (`MVP.md` §7).
- One retention ref per capture, named `refs/espec/<taskId>`.
- `/approve` is single-use per key: a second sleep on the same `taskId` is rejected (`MVP.md` §14 fact 2).
- Crash window, killed mid-agent (RED): no capture has happened, resume re-runs the attempt (`MVP.md` §10).
- Crash window, killed after `checks.red` but before capture: checks are idempotent on the stage dir, `captureAt` is already persisted, resume re-validates and re-captures (`MVP.md` §10).

**Risks / open questions.**
- `MVP.md` §9 heartbeat caveat now bites: archiving and hashing must stay async so the lock's `update` heartbeat is not starved.
- OID stability depends on explicit author/committer identity and date inputs; any ambient `GIT_*` env or clock read inside `git/capture.ts` silently breaks recovery.
- Phase 2 writes phase `green` on `/approve` with no stage attached. Accepted: the phase is legitimate (`MVP.md` §2) and only `workflow/job.ts` writes it; Phase 3 fills the stage in.

**Amendment (post-implementation).** The plan write moved from the app to `src/workflow/plan.ts`: `/commit plan` now requests the workflow's plan-commit authority instead of constructing and saving the record itself. Work item 4 originally scoped `/commit plan` → `Plan` under `workflow/job.ts`, while `MVP.md` §2/§9 had the plan view writing the record; this resolves that disagreement in favor of the workflow. `MVP.md` §1, §2, §6, §9 and §11 are amended. Rationale: more than one client will commit plans — a GUI, the main conversation — and every client should share one plan-commit authority, so the UI stays a pure translator of operator intent.

**Amendment (post-implementation).** The RED verify child moved to post-mvp after implementation: the owner judged it not good enough, so it is deferred to be re-planned and delivered alongside `checks.green`. `MVP.md` §1/§2/§3/§4/§6/§10/§11/§12/§13 are amended and `verifyReport` is removed from `Attempt`. Validate RED is one host sub-part, `checks.red`, and capture follows directly.

---

## Phase 3 — `M2`: GREEN → PROVE

**Goal.** Close the loop's host half: GREEN implements without the specs on disk, PROVE materializes candidate plus the approved spec overlay, and a `Proof` document is written by host code alone.

**Demo / acceptance.** `MVP.md` §12 `M2` row, verbatim: GREEN (specs absent) → capture → PROVE → `Proof` → `export` bundle.

**Work items.**

| # | File | Scope |
|---|---|---|
| 1 | `src/operations/green.ts` | GREEN stage procedure: materialize baseline with `minus: specPaths` → agent → settle. No `checks.green` — deliberately absent, post-mvp (`MVP.md` §4). |
| 2 | `src/git/capture.ts` | Candidate capture after the GREEN task settles: same stable metadata, no `restrictTo`. |
| 3 | `src/workflow/job.ts` | Drive `green` → capture → phase `proving`; apply the stage result, never the stage itself. |
| 4 | `src/git/verify.ts` | `verifySpecs(dir, specCommitOid, specPaths)`: `ls-tree` pairs vs `hash-object` over the PROVE dir, run once after the checks; mismatch → `SPEC_MISMATCH`. |
| 5 | `src/operations/prove.ts` | Complete host-controlled PROVE (`MVP.md` §8): materialize `candidateOid` fresh → overlay spec paths from `specCommitOid` → `checks.prove` in order, stop at first failure → `verifySpecs` → return result. The only constructor of `Proof`. |
| 6 | `src/workflow/job.ts` | Persist `Proof` into the session doc family keyed by `jobId`; `passed` → phase `proved`; anything else → `needs_human` with a one-line reason. Workflow writes the phase, not the operation. |
| 7 | `src/export.ts` | `proof.json` bundle: render the `Proof`, copy check logs; derived output, never read back. |
| 8 | `src/cli.ts` | `espec export <job>` opens `readOnly`; `NOT_FOUND` for an unknown job. |

**Dependencies / prerequisites.** Phase 2 RED capture (the approved subject), the spec signal, `execution/checks.ts`, `git/materialize.ts`, the checkpoint.

**Tests to write.**
- GREEN stage dir contains none of `specPaths` — asserted on disk (an affordance, not a boundary; `MVP.md` §1).
- `checks.prove` stops at the first non-zero exit and the log per check is retained.
- A failing check → verdict `failed`, phase `needs_human`, reason is one line (`MVP.md` §8).
- `SPEC_MISMATCH`: candidate code mutating spec files mid-run → checks fail the verdict, `Proof.verdict` is `failed`.
- `Proof` lives in the session doc family: readable via its `jobId` after a task-scoped doc for the same task returns `undefined` from `snapshot()` (`MVP.md` §14 fact 4).
- `operations/prove.ts` is the only module constructing `Proof` (dependency rule 4).
- `export` bundle: `proof.json` matches the `Proof`, logs are copied, no read-back path exists; unknown job → `NOT_FOUND`.

**Risks / open questions.**
- Order inside PROVE is load-bearing: `verifySpecs` runs *after* `checks.prove` (`MVP.md` §8 step 4), otherwise mid-run mutation is invisible.
- `checks.green` must not leak in: it is post-mvp and absent from the config (`MVP.md` §4). Adding it is a design change, not a plan item.
- Overlay source is `specCommitOid`, never the working tree or the branch tip — anything else breaks the approval subject.

**Amendment (post-implementation).** The `Proof` write lives in `src/operations/prove.ts` as `writeProof(tx, proof)`, invoked by the workflow inside its own commit. Work item 6 said "the workflow persists the `Proof`"; that wording is corrected here because `MVP.md` §11 dependency rule 4 says only `operations/prove.ts` writes `Proof`. The workflow still owns the commit and the phase — it passes its transaction to the only writer.

The spec gate persists `specCommitOid` into the green/proving checkpoints (`JobWork`), so PROVE never re-derives the approval subject; `proofId` is `<jobId>-green-<n>`, and the `proving` work dir and log dir derive from the checkpoint, never a clock or a random id, so a resume recomputes the same PROVE run.

`tests/commands.test.ts`'s M1 demo assertion changed deliberately: after Phase 3, `/approve` launches GREEN, so the demo now waits for `proved` and expects `["red", "green"]`. One deviation from "no test edits outside `workflow.test.ts`", recorded so it is not mistaken for scope creep.

---

## Phase 4 — `M3`: promote, history, robustness

**Goal.** Move the ref once, under human signal, validated against the current passed proof; keep terminal history queryable without retired task docs; prove the crash windows and the structural property.

**Demo / acceptance.** `MVP.md` §12 `M3` row, verbatim: `/promote` signal keyed by `proofId` → workflow validates proof → CAS + `PROMOTE_STALE` on a moved branch; terminal job listed from `scanTasks` + `Proof`; the three crash tests.

**Work items.**

| # | File | Scope |
|---|---|---|
| 1 | `src/git/promote.ts` | `promote(branch, candidateOid, baselineOid)`: one `update-ref refs/heads/<branch> <candidateOid> <baselineOid>`; stale → `PROMOTE_STALE` carrying git's own message; already at target → `PROMOTE_ALREADY`. Git mechanics only. |
| 2 | `src/operations/promote.ts` | Validate the requested proof/candidate pair against the current passed `Proof`, then invoke the Git helper. Does not decide the phase. |
| 3 | `src/workflow/signals.ts` | Promote signal: keyed by `proofId`, payload `{ candidateOid }`. |
| 4 | `src/workflow/job.ts` | Sleep on the promote signal in `proved`; validate against the current passed proof before invoking promotion; write phase `done` itself. Stale or mismatched proof never authorizes a different candidate. |
| 5 | `src/workflow/job.ts` | `/retry red|green [--note]` creates a new stage task (new attempt, new dir, and after a failed proof a new PROVE run and new `proofId`); `/abort` ends the job `aborted`. Attempts are add-only, no `maxAttempts`. |
| 6 | `src/app/commands.ts` | Route `/retry`, `/abort` host-side, keyed and single-use where a signal is involved; still returns before `conversation.submit()`. |
| 7 | `src/app/views/dashboard.ts` | Terminal job history from `scanTasks` + `Proof` keyed by `jobId`; active rows from live checkpoints; `dir` shown only while live (`MVP.md` §3, §9). |
| 8 | `src/cli.ts` | `espec log <job>`: check logs, changed paths, proof — read-only beside the writer. |

**Dependencies / prerequisites.** Phase 3 `Proof` (the promotion subject) and `proved` phase; Phase 1 read-only open for `log`.

**Tests to write.**
- CAS happy path moves the target ref baseline → candidate, once; a moved branch → `PROMOTE_STALE`; already at target → `PROMOTE_ALREADY`.
- Promote signal is single-use per `proofId` (`MVP.md` §14 fact 2); a retry's new `proofId` yields a fresh key; a stale `proofId` is rejected and cannot authorize a different candidate.
- Pre-authorized signal: `/promote` typed while PROVE is still running is kept and validated at the sleep — accepted behavior, not a bug (`MVP.md` §2).
- Crash window, killed mid-agent: covered in Phase 2, re-asserted across retry.
- Crash window, killed during capture: the same commit is recomputed from stable metadata and the retention ref written; the commit is not retained until the ref exists (`MVP.md` §7, §10).
- Crash window, killed during promotion: the CAS ref points at baseline or candidate and nothing else; recovery checks the postcondition and does not promote a different candidate (`MVP.md` §10 fact 1).
- Terminal job faulting past `restartLimit` is terminal, frees the job slot, and is still listed `faulted` by `scanTasks` — no summary written (`MVP.md` §10 fact 3, §14 fact 9).
- Checkpoint contents are not retained past terminal: no dashboard read depends on a retired task doc (`MVP.md` §3).
- §6 structural test (`MVP.md` §6): no command registry entry can approve, prove, or promote; no other code path submits user text to a model — every host command returns before `conversation.submit()`.

**Risks / open questions.**
- Pre-authorization is a documented behavior, not a defect; do not "fix" it by rejecting early signals.
- No journal, postcondition only (`MVP.md` §10 fact 1): recovery must be derived from Git objects, the one CAS ref, and idempotent file writes. Any temptation to add an operation journal is out of scope.
- Retry keeps the baseline fixed for the job's life; a moved branch during a job is `/abort` plus a new job, never a re-baseline (`MVP.md` §2).

**Amendment (post-implementation).** `/promote`'s key is the `proofId`, exposed as the pure `proofIdFor(job)` so a pre-authorized `/promote` typed during `proving` can compute the key before a `Proof` exists; the command delivers the signal only, and the workflow names the same key from its checkpoint when it sleeps on it. A promotion the workflow refuses — `PROMOTE_STALE` from a proof mismatch or a moved branch, `PROMOTE_ALREADY` from a ref already at the candidate, or a proof the request does not match — parks the job in `needs_human` with a one-line reason rather than re-sleeping: the wake consumes the signal key, so the same `proofId` cannot be waited on twice. `/retry green` yields a fresh attempt, capture and `proofId`, hence a fresh key; a branch that moved between approval and promotion still means `/abort` and a new job, never a re-baseline. `/abort` uses pi-durable's `harness.abortTask()` because the job task is `background` and the conversation-level abort does not cross that boundary; `JobTask.abort` remains the only writer of phase `aborted`. `/retry` is keyed by the failed attempt's `taskId` (the same single-use pattern as spec approval), it is refused client-side unless the job is `needs_human`, and a retry never re-resolves the baseline.

A retry the workflow refuses itself — a hand-rolled signal naming a stage the loop cannot carry, such as `green` with no approved spec — parks without a key and can only be ended with `/abort`; that path is unreachable through the UI and is recorded here so it is not mistaken for a bug. `changedPaths()` landed in `src/git/materialize.ts` rather than a new `git/` module, because `MVP.md` §11's module map is the authority and names no diff module. The phase `done` written in the promotion commit retires with the task doc, so the durable evidence of a successful promotion is the terminal `completed` outcome plus the moved ref, and history is read from `scanTasks` + `Proof`, as `MVP.md` §3 already requires.

**Amendment (post-implementation).** A review corrected two claims above. The sentence that a workflow-refused retry is unreachable through the UI was wrong for the `/retry green` path: a RED retry drops the approved `specCommitOid` as well as superseding it, so `/retry green` now refuses client-side unless the *last* attempt is GREEN, naming the superseded approval and delivering no signal, and the retry key stays unspent so the operator can still `/retry red` the same attempt; a hand-rolled green-retry signal is still refused by the workflow and still dead-ends into a keyless park where only `/abort` exits, recorded here as accepted. Second, every park that lists a signal key now sleeps without an `until`: the 20-day deadline inherited from Phase 3's keyless parks let pi-durable mark a listed key `expired` whenever the deadline won, and an expired key can never be waited on again (`checkSleep` throws), which permanently disabled the promote and retry gates; the deadline was therefore removed from every sleep that lists a key, keyless parks (legacy `parked`, the plain `needs_human` park, a rejected retry, and the expired-key re-parks) keep it, and the spec gate's `expired` branch now parks `needs_human` keyless with `spec approval window expired` instead of re-listening on a key pi-durable has already expired.

---

## Phase 5 — Release plumbing

**Status (post-implementation).** Phase 5 is deferred out of the MVP: Phases 0–4 shipped, and the CLI is enabled locally only — a `bin` entry in `package.json`, a `#!/usr/bin/env node` shebang in `dist/cli.js`, and `pnpm setup` + `pnpm add -g .` to put the command on PATH. The release manifest items below (exact pins, `files`, `engines`, open guards) stay deferred until distribution work resumes (`DISTRIBUTION.md`).

**Goal.** Make `espec` installable with `npm i -g espec` on a clean macOS or Linux machine running Node ≥ 24.15.0. No milestone ID (`DISTRIBUTION.md` §10) — this blocks the first teammate install, not the proof loop.

**Demo / acceptance.** `npm i -g espec` with no flags, `espec --version` printing its three lines, `npm pack --dry-run` listing only `dist` and `prompts`, a simulated old Node exiting non-zero, a newer store refused with no writes, `espec doctor` identifying the tree, a non-TTY start failing typed instead of hanging, and a newcomer installing from the README without asking.

**Work items.**

| # | File | Scope |
|---|---|---|
| 1 | `package.json` | Release manifest per `DISTRIBUTION.md` §3: `name`, `type: module`, `bin { espec: ./dist/cli.js }`, `files ["dist","prompts"]`, `engines.node >=24.15.0`, exact pins, `main` dropped, `private` absent. `bundleDependencies` never committed — pack-time only, if a bundled asset is ever attached. |
| 2 | `src/cli.ts` | `ESPEC_NODE_TOO_OLD` before config or store open; `espec --version` prints espec, Node, store `schemaVersion`, `store: not initialised` outside a project. Shebang in the built entry. |
| 3 | `src/runtime/store.ts` | `schemaVersion` check on `Harness.open`: newer store → `STORE_TOO_NEW`, both versions plus the CLI's named; refuse, write nothing. |
| 4 | `src/cli.ts` | `espec doctor`: resolved versions of `pi-ai`, `pi-durable`, `chord`, `pi-tui`, plus Node and git. |
| 5 | `src/runtime/lock.ts` | `ESPEC_RUNNING` names the owner `{ pid, startedAt, version }` (`DISTRIBUTION.md` §4), reconciling `MVP.md` §9's mkdir lock with that metadata. |
| 6 | `src/cli.ts` | Non-TTY detection: typed `EspecError`, no hang (D5). |
| 7 | `prompts/` | Runtime assets, not documentation: `red.md`, `green.md`, `plan.md` (`MVP.md` §4). |
| 8 | `README.md` | `npm i -g espec`, one line, plus the git-dev-path notes (`--allow-git=all`, pnpm `approve-builds`) and the blocked `protobufjs` note (`--allow-scripts=protobufjs@7.6.6`). |
| 9 | release | First publish (`DISTRIBUTION.md` §6): bump, `pnpm build && pnpm test`, `npm pack --dry-run`, `npm publish` under 2FA, then `npm i -g espec@<version>` in a clean prefix. |
| 10 | optional | Attach the same tarball to a `v<version>` GitHub Release as the documented fallback. |

**Deferred with the CI workflow.** `install.sh`, `.github/workflows/release.yml`, `.github/check-pins.mjs`, `.github/smoke.sh`, `SHA256SUMS`, the bundled-asset job and the two-OS cold-cache matrix arrive together, when CI does: trusted publishing (OIDC, provenance, no token), the pin check and the smoke matrix are one change, and none of them alters a consumer's install. That cold-cache smoke was the old gate; it returns with CI, not before.

**Dependencies / prerequisites.** Phases 1–4 for the behaviour the guards wrap: `store.ts` open and schema, `lock.ts` refusal, `cli.ts` dispatch and non-TTY handling, `init`, `status --json`.

**Tests to write.**
- Simulated old Node → `ESPEC_NODE_TOO_OLD` with detected and required versions, non-zero, before config or store touch.
- Newer store → `STORE_TOO_NEW`, both versions named, zero writes.
- `espec --version` outside a project (`store: not initialised`) and inside one; `espec doctor` identifies the tree.
- `npm pack --dry-run` lists only `dist` and `prompts` plus npm's mandatory files; exact pins asserted locally against the packed `package.json`.
- README install line run by hand on macOS and Linux before the first publish.

**Risks / open questions.**
- Lean installs can drift: exact top-level pins do not pin transitive ranges (measured at 1.7.0, not re-measured at 1.8.0); `espec doctor` makes it observable.
- Bundled gzipped size is unmeasured and irrelevant until an asset is attached (`DISTRIBUTION.md` §9 assumption 2).
- Lock shape: `MVP.md` §9 specifies a `proper-lockfile` mkdir lock, `DISTRIBUTION.md` §4 wants `{ pid, startedAt, version }` in `.espec/app.lock`. One decision, made once, in work item 5.
- The first real `npm publish` is the only proof of the manifest (`DISTRIBUTION.md` §9 assumption 1); `npm pack --dry-run` proves the listing, not the install.
- `ESPEC_NODE_TOO_OLD` and `STORE_TOO_NEW` sit outside `MVP.md` §5's nine-code list, as `DISTRIBUTION.md` §4 records: they are install-time guards, not lifecycle refusals, and the design authority should absorb them rather than this plan inventing a second taxonomy.

---

## Amendment (post-implementation) — the MVP review-fix wave

The MVP concluded after Phase 4 (commit `ca2a4ba`); a review of that whole wave then produced a fix pass. No phase is reopened, no milestone changes, and the phase order above still describes how the loop was built — the findings and their fixes are recorded once here so this plan is not read as the current contract where it disagrees. `MVP.md` is amended in §2, §4, §5, §6, §7, §8, §9, §10, §11 and §14.

- **Deadlines.** `runChecks` gained `timeoutMs` and an `AbortSignal`; a check that times out or is aborted is killed (SIGTERM, then SIGKILL after five seconds) and recorded as a failed result with a one-line reason. An agent turn gained the same kind of deadline. Both read the new optional `timeouts: { checks?, agent? }` config and default to `CHECK_TIMEOUT_MS` (10 min) and `AGENT_TIMEOUT_MS` (30 min), exported from `src/config.ts`, so a hung check or model turn fails a stage instead of parking a live job forever.
- **Config load.** A branch name is validated at load (no leading `-`, no whitespace, no control characters), so a bad name is `CONFIG_INVALID` up front instead of a confusing Git failure in a child process; `timeouts` values must be positive integers.
- **Signals and shutdown.** SIGINT and SIGTERM take the same graceful path as ctrl+c/ctrl+d: finish the TUI, close the harness (which aborts every live task's signal, so stage operations and their git/tar/check children die), release the lock. A second signal exits hard — 130 for SIGINT, 143 for SIGTERM.
- **Editor serialization.** Editor submissions run through a queue: the TUI callback is synchronous, so two quick `/start` or `/approve` turns would otherwise race their slot check and their signal delivery.
- **`/approve`.** The gate requires phase `awaiting_spec` and keys the signal on the *latest RED attempt*, not the latest attempt overall — after a failed GREEN a later attempt exists, but only a RED capture is an approval subject. A mistyped OID is refused before it spends the single-use key.
- **Park recovery.** A gate mismatch, a refused promotion, and a failed proof write a recovery hint into the one-line `reason` (`recovery: /retry red`, `recovery: /retry green or /abort`); the plan view renders it, and a command refusal falls back to a phase-appropriate hint when the reason carries none.
- **Promote.** After the CAS, a checked-out worktree on that branch with a clean index and worktree is synced with `git read-tree -u --reset`; a detached HEAD, another branch, or operator edits make it a no-op, and the sync is best-effort because the ref move is the contract.
- **Read paths.** `export` validates the job id (simple identifier, contained under `.espec/export/`; anything else is `NOT_FOUND`), `verifySpecs` refuses a symlink, a symlink cycle, or an over-deep tree as `SPEC_MISMATCH`, and the read-only verbs open the SQLite file itself read-only instead of opening rw beside the writer.
- **Git hygiene.** Git helpers spawn with ambient `GIT_*` stripped (new `src/git/env.ts`), object ids are validated as full hex, and operand lists are `--`-delimited (the values `update-ref` takes positionally are validated instead).
- **Lock.** The project root is canonicalized with `realpath` before the lock path is built (an alias path could otherwise take a second lock), and `onCompromised` maps to `ESPEC_RUNNING`.
- **Typed host failures.** A malformed stored document is `STATE_INVALID` naming the document and the field, a baseline git spawn failure is `GIT_SPAWN_FAILED` (distinct from a branch that does not exist), and materialization failures are `MATERIALIZE_FAILED`; the error type stays one free-string class.
- **CLI and API.** `--help`/`-h`, `--version`/`-v`, job-id validation, and one-line `unknown argument`/`unknown command` errors; `main()` never rejects — it prints through the shared `formatEspecError`, returns the exit code, and hints at `.espec/state.sqlite` on driver failures. `src/index.ts` exports the complete intentional public API.
- **Dashboard and gate rendering.** `ctrl+n`/`ctrl+p` move the dashboard selection so every detail pane is reachable, and the plan gate renders the attempt task id that `/approve` will key on.
- **Structural tests.** The Phase 4 structural test is now described accurately in `MVP.md` §6: `tests/commands.test.ts` asserts routing (every host command reaches the dispatcher and never the plan submitter; signal-only commands deliver one signal or one abort and change no checkpoint, `Proof`, or ref) and `tests/imports.test.ts` asserts the source-import guards. There is no command registry, so there is none to test.

Unchanged on purpose: the phase set, the three gates plus the host authorities, the lifecycle error codes, the one-job-slot rule, and everything distribution-related, which stays deferred (`DISTRIBUTION.md`).
