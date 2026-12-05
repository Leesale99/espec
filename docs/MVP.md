# espec — lean design

> Status: accepted design (consolidated — supersedes the earlier MVP and MVP-v2 drafts); nothing is implemented yet. This document is intentionally short: the loop is the product, everything else is a client of it.

## 1. Stance

A local, single-process, single-operator, single-writer app that hosts an executable-specification proof loop: a plan is written in a conversation, RED writes specs and failing tests, the host validates and captures the commit, the human approves it, GREEN implements without the specs on disk, PROVE runs the project's checks on a fresh materialization of candidate plus approved specs, and a compare-and-swap moves the target ref.

Three human gates (plan, spec, promote), three host authorities (capture, prove, promote), one phase field, one error type. Everything pi-durable already provides — task input immutability, single-use signal keys, `allSettled` child waits, `resume()`, terminal task records — is used directly; nothing is mirrored, wrapped, or re-derived.

Trust model: the repo, the operator, and the host are trusted. Agents run on the host with no sandbox; model output is untrusted for correctness claims only. The RED verify agent's output follows the same rule — it may only route the job toward a human (`needs_human`), never toward the next phase, and its positive claims are advisory to the operator at the spec gate. Spec *absence* in the GREEN workspace is an affordance, not a boundary — the agent could read the real repo with its shell; sandboxing is the lane that changes that, not prose.

**Architecture rule: the workflow owns the lifecycle.** The workflow decides which stage or operation happens next, when a human decision is required, and which phase to persist. Stages, operations, Git helpers, check execution, and UI code perform narrower responsibilities on its behalf. They do not independently advance the job.

## 2. The loop

```text
/commit plan (plan view)          writes the Plan record
/start <planId>                   plan gate: creates the job task; input {planId, rev, baselineOid} is immutable
  RED child task (agent)          materialize baseline → run agent → settle
  Validate RED                    one step, two sub-parts in order; either fails → needs_human, nothing captured
    checks.red in the RED dir     host authority: any exit ≠ 0 → needs_human
    RED verify child (agent)      fresh context reads the stage dir: coverage map (requirement → scenario → step → test) + failing-for-the-right-reason; verdict is untrusted — negative → needs_human (veto only), positive buys nothing; report persisted on the attempt
  host capture                    tree → commit, retention ref; RED must change only specPaths; → phase awaiting_spec; sleep on the spec signal
/approve                          spec gate: one signal (key = attempt taskId, payload {specCommitOid})
  GREEN child task (agent)        materialize baseline minus specPaths → run agent → settle
  Validate GREEN                  post-mvp: not in the MVP loop — capture follows directly
    checks.green in the GREEN dir would run here (checks.green), same shape as RED's host sub-part
  host capture                    candidate commit
  PROVE (host code, no agent)     fresh dir = candidate + approved spec overlay; checks.prove; spec verify
  Proof written                    passed → phase proved; failed → needs_human
/promote                          promotion gate: one single-use signal, keyed by proofId, payload {candidateOid}
  host promotion operation        workflow validates the signal against the passed proof → one CAS update-ref → phase done
```

**Phases** — one string on the job checkpoint, written by the workflow only:

```text
red → awaiting_spec → green → proving → proved → done
side exits: needs_human (retry via /retry red|green [--note]) · aborted
```

That line is the whole state machine. There is no second state machine, no derived/stored duality, no phase table in a document that code must mirror.

- One job slot: `/start` refuses `SLOT_BUSY` if any `espec.job` task is non-terminal.
- The baseline is resolved once at `/start` and fixed for the job's life. A moved branch after that means `/abort` and a new job — no re-baselining, no recovery loop.
- RED capture fails (`CAPTURE_FAILED`) unless every changed path is under `specPaths`: the approval subject is exactly the approved spec bytes, so the full approved commit can be overlaid in PROVE without discarding anything.
- The RED verify report is part of the approval subject: the operator reads it at the `awaiting_spec` gate before `/approve`. A negative verdict is a veto that escalates to `needs_human`; a positive verdict is never sufficient to advance.
- A retry creates a new stage task (new attempt), a new directory, and — after a failed proof — a new PROVE run and a new `proofId`. Attempts are add-only. The operator is the retry limit; there is no `maxAttempts`.
- `/promote` sends a single-use signal to the job task, keyed by `proofId`, with payload `{ candidateOid }`. A retry's new `proofId` gives a fresh single-use key for free — the same pattern as spec approval, where the retry's new attempt task id is a fresh key. The workflow validates the signal against the current passed proof before invoking promotion. The workflow, not the command handler, performs the transition to `done`. A stale or mismatched proof is rejected; it must never authorize a different candidate.
- pi-durable keeps a signal value that arrives before the task sleeps on its key, and the sleep wakes at once: an operator may type `/promote` while PROVE is still running; the value persists and is validated against the proof when the workflow sleeps on it. Pre-authorization is accepted behavior, not a bug.

## 3. Domain model — four shapes

```ts
interface Plan {
  planId;
  rev;
  goal;
  body;
  createdAt;
}

interface Attempt {
  taskId;
  stage: "red" | "green";
  dir;
  note?;
  verifyReport?; // RED verify agent output: coverage map + right-reason analysis; persisted before capture so it rides with the approval subject
  capturedOid?;
  captureAt?; // fixed before capture so recovery can reproduce commit metadata
}

interface Job {                     // checkpoint doc on the job task
  jobId;
  planId;
  rev;
  baselineOid;
  phase: Phase;
  attempts: Attempt[];
  reason?;        // why needs_human, one free-text line
  note?;          // last operator note, detail pane only
}

interface Proof {                   // session doc family — survives job termination
  proofId;
  jobId;
  specCommitOid;
  candidateOid;
  baselineOid;
  checks: { argv: string[]; exitCode: number; logPath: string }[];
  verdict: "passed" | "failed";
}
```

Storage:

| Record | Lives in | Lifetime |
|---|---|---|
| `Plan` | session doc family | project |
| `Job` (checkpoint) | task-scoped doc on the job task | active job; task docs retire at terminal |
| `Proof` | session doc family | project — must NOT live on the job task, which retires at terminal |

The active `Job` checkpoint is authoritative while the workflow is running. Task-scoped documents are retired in the same commit that makes the task terminal, so the checkpoint is gone the moment the job ends; nothing needs to be written in its place.

Terminal jobs stay queryable without a summary. `scanTasks` returns terminal job records that retain `input` (`planId`, `rev`, `baselineOid`), `outcome.status` (`completed | failed | aborted | faulted | orphaned`), `owner` links, and `startedAt/endedAt`; attempt child tasks are equally scan-able through their `owner`, and `Proof` is a session doc keyed by `jobId`. The accepted trade, stated honestly: checkpoint contents — attempt detail, `note`, `reason` — are not retained past terminal. So the dashboard lists terminal jobs from `scanTasks` + `Proof`, and `dir` is only meaningful while a job is live.

`.espec/state.sqlite` is the only non-regenerable file (gitignored on purpose — say so once, here). Everything else under `.espec/` — work dirs, check logs, export bundles, the lock directory — is disposable or regenerable.

## 4. Configuration

One flat file, loosely validated (types checked, unknown keys ignored):

```json
{
  "version": 1,
  "specPaths": ["spec/"],
  "branch": "main",
  "model": "anthropic/claude-sonnet-4-5",
  "prompts": { "red": "prompts/red.md", "redVerify": "prompts/red-verify.md", "green": "prompts/green.md", "plan": "prompts/plan.md" },
  "checks": {
    "red":   [["pnpm", "install"], ["pnpm", "test:red"]],
    "prove": [["pnpm", "install", "--frozen-lockfile"], ["pnpm", "test"], ["pnpm", "build"]]
  }
}
```

- `checks.red` in one sentence: commands must exit 0; `test:red` is a project script that succeeds iff the new spec tests fail. The harness is framework-blind: it spawns argv, records exit codes, parses nothing.
- `checks.prove` runs in the PROVE dir, in order, stop at first failure.
- `checks.green` is **post-mvp**: it would run in the GREEN stage dir *before* capture, with the same semantics as `checks.red` (argv arrays, exit 0, stop at first failure). It is deliberately absent from the MVP config above.
- `prompts.redVerify` directs a fresh-context child, run in the RED stage dir after `checks.red`, to produce two artifacts: a coverage map (requirement → scenario → step → test) and a failing-for-the-right-reason analysis. Its verdict is advisory and veto-only per the trust rule (§1): negative → `needs_human`, positive advances nothing.
- Env is inherited in full. Checks run with `cwd` = the stage dir. Argv arrays only, no shell.
- Capture skips `.git`, `.espec`, and `node_modules`. No symlink detection, no env allowlist, no limits, no `ignore` config.

## 5. Errors

One type; the codes are free strings, detail rides in `message`:

```ts
class EspecError extends Error { code: string }  // CLI: print, exit non-zero
```

`ESPEC_RUNNING · SLOT_BUSY · CONFIG_INVALID · CAPTURE_FAILED · CHECK_FAILED · SPEC_MISMATCH · PROMOTE_STALE · PROMOTE_ALREADY · NOT_FOUND`

That is the whole taxonomy. No refusal matrices, no per-code dashboard rows.

## 6. Human authority

`src/app/` owns the editor's submit callback — the **only** path text reaches a model. `/start`, `/approve`, `/promote`, `/retry`, `/abort` are handled host-side and return before `conversation.submit()`.

- `/approve` sends one signal with the attempt's `taskId` as key and `{ specCommitOid }` as payload. The signal commit is the approval, and a retry's new task id gives a fresh single-use key for free.
- `/approve`'s approval subject includes the `verifyReport` persisted on the attempt: the operator, not the verify agent, is the authority on coverage and right-reason.
- `/promote` sends one signal to the job task, keyed by `proofId`, with `{ candidateOid }`. The workflow validates it against the current passed proof before promotion.
- Commands express operator intent. They do not write job phases, run Git operations, construct proofs, or move refs.
- The workflow is the only writer of job lifecycle state. Operations return results; the workflow decides what those results mean for the phase.

One test asserts the structural property: no registry entry can approve, prove, or promote, and no other code path submits user text to a model. No prompt is a trust boundary; nothing substitutes for structure.

## 7. Git surface

Git helpers know Git mechanics. They do not know about jobs, phases, human approval, or workflow transitions.

- `materialize(oid, dir, { minus?: specPaths })` — `git archive | tar -x`, optional spec-path deletion. No worktrees, no `.git` in stage dirs.
- `capture(dir, baselineOid, metadata, { restrictTo? })` — index build → `write-tree` → `commit-tree`. Host-only; agents never run capture, and it runs after the stage task settles.
  - `restrictTo` is a plain path constraint (RED passes `specPaths`): the helper enforces the mechanism and fails `CAPTURE_FAILED` on a diff outside it, but it does not know what a job is.
  - Every capture writes a retention ref `refs/espec/<taskId>` so `git gc` cannot prune a captured commit.
  - Git commit OIDs include author and committer metadata, including timestamps. Therefore, the same tree, parent, and message are **not** sufficient to guarantee the same OID.
  - To make capture reproducible, the workflow persists a stable `captureAt` on the attempt before capture. The Git helper sets author/committer identity and date explicitly from stable inputs, and uses a stable commit message. Given the same tree, parent, message, identities, and dates, recovery can recreate the same commit OID.
  - If the process dies after creating the commit object but before writing the retention ref, recovery recomputes the same commit and writes the ref. The commit is not considered retained until the ref exists.
- `verifySpecs(dir, specCommitOid, specPaths)` — run once, after the checks: compare `ls-tree` pairs vs `hash-object` over the PROVE dir. Catches candidate code that mutates spec files mid-run. Mismatch → `SPEC_MISMATCH`, verdict failed.
- `promote(branch, candidateOid, baselineOid)` — `git update-ref refs/heads/<branch> <candidateOid> <baselineOid>`. One atomic CAS; a stale refusal is `PROMOTE_STALE` with git's own message; already-at-target is `PROMOTE_ALREADY`.

## 8. PROVE

Host code only — no agent, no prompt, the only writer of `Proof` (no constructor outside `src/operations/prove.ts`):

1. Materialize `candidateOid` into a fresh dir.
2. Overlay spec paths from `specCommitOid` (`git archive <oid> -- <path>` per spec path).
3. Run `checks.prove`; a check passes iff it exits 0.
4. `verifySpecs` after the checks; mismatch → verdict failed.
5. All checks exit 0 and specs verify → verdict `passed`, phase `proved`; anything else → `needs_human` with a one-line reason.

`operations/prove.ts` performs this complete host-controlled procedure and returns a result. It does not choose the next workflow phase. The workflow persists the phase and reason.

## 9. Process, views, verbs

One process, one writer, one lock: a `proper-lockfile` mkdir lock taken before `Harness.open`, released in `finally`, defaults (30 s stale). Second instance → `ESPEC_RUNNING`. One recorded caveat: keep the lock's `update` heartbeat alive by keeping long work (archiving, hashing) async.

- **Dashboard (alt screen)**: one row per job (`jobId · phase · attempts`), a detail pane (plan, baseline, dir, note, proof), and a one-line attention banner for phases `awaiting_spec`, `needs_human`, `proved` — "phase needs a human" is one predicate, not a conditions table. Bell on an attention transition, debounced in memory only.
- **Job history**: active jobs are read from live job checkpoints. Terminal jobs are listed from `scanTasks` — job record `input` plus `outcome.status` and `startedAt/endedAt` — together with the `Proof` session docs keyed by `jobId`. The dashboard never depends on retired task documents, and `dir` is only meaningful while a job is live.
- **Plan view (main screen)**: the planning conversation; `/commit plan` writes the `Plan` record, `/start` binds `(planId, latest rev)`.
- **Read-only verbs beside the live writer** (`Harness.open(..., { readOnly: true })`, snapshot at open): `espec status [--json]`, `espec log <job>` (check logs, changed paths, proof), `espec export <job>` (renders `proof.json` + copies logs; derived, never read back).

## 10. Robustness — three facts

1. **No journal, postcondition only.** The only external effects are Git objects and refs, one CAS ref, disposable dirs, and idempotent file writes. Capture recovery recomputes from stable metadata; promotion recovery checks the ref postcondition. There is no separate operation journal.
2. **Authority survives repo hygiene.** Retention refs keep captured commits alive past `git gc`. `state.sqlite` is the one non-regenerable file, stated once in §3.
3. **A close is not a crash.** pi-durable resume handles pending and sleeping tasks; a killed agent turn never captured. A stage child that exhausts `restartLimit` (default 5) ends as `faulted` → `needs_human`. A *job* task that faults past `restartLimit` is terminal: it frees the job slot, its checkpoint retires, and `scanTasks` still lists it as `faulted` — no summary is written and none is needed.

The crash windows worth testing:

- Killed mid-agent (RED, verify, or GREEN): no capture has happened; resume re-runs the attempt.
- Killed during capture: stable metadata allows the same commit to be recomputed and the retention ref to be written.
- Killed during promotion: the CAS ref either still points at the baseline or has moved to the candidate; recovery checks the postcondition and does not promote a different candidate.
- Killed after `checks.red` but before capture: the checks ran idempotently on the stage dir, and capture is recomputed from stable metadata (`captureAt` is persisted before capture), so resume re-validates and re-captures safely.

## 11. Modules — workflow-centric responsibilities

```text
src/
  app/
    app.ts              open app, editor submit routing, view switching, bell
    commands.ts         parse/dispatch host commands; no lifecycle mutations
    views/
      dashboard.ts
      plan.ts

  workflow/
    job.ts              sole job lifecycle coordinator: phases, waits, retries, abort; only writer of the Job checkpoint
    signals.ts          signal definitions and payload types

  operations/
    red.ts              RED stage procedure: materialize, run agent, run verify child, settle
    green.ts            GREEN stage procedure
    prove.ts            complete host-only PROVE procedure; the only Proof writer
    promote.ts          validate promotion input, perform promotion procedure; the only ref mover

  execution/
    agent.ts            prompt assembly and agent conversation wiring
    checks.ts           spawn argv, one log file per check, exit codes

  git/
    materialize.ts
    capture.ts          Git index/tree/commit mechanics + retention ref; accepts an optional restrict-to-paths constraint for RED's specPaths policy
    verify.ts
    promote.ts          update-ref CAS mechanics

  domain/
    models.ts           Plan, Job, Attempt, Proof
    phase.ts            Phase type and small pure phase policy
    errors.ts           EspecError

  runtime/
    store.ts            Harness.open (rw | readOnly); only storage opener
    lock.ts             process lock

  config.ts             load + validate config
  export.ts             proof.json bundle
  index.ts              package entry point
  cli.ts                CLI entry point and exit codes
```

### Responsibility boundaries

- **`workflow/job.ts`** owns the lifecycle. It starts child tasks, waits for them, applies stage results, invokes PROVE and promotion, waits for human signals, handles retries and aborts, and writes the `Job` checkpoint. It is the only place that decides the next phase; operations, checks, Git, and app code perform narrower work on its behalf and never advance the job.
- **`operations/prove.ts`** performs the complete host-controlled PROVE procedure and returns a result; it does not choose the next phase. **`operations/promote.ts`** validates the requested proof/candidate pair and invokes the Git promotion helper; it does not decide the next phase either.
- **`operations/red.ts`** and **`operations/green.ts`** run one stage — materialize, invoke the agent, settle — and do not advance phases or perform capture. RED's stage additionally invokes the verify child between `checks.red` and capture; that child holds no signal key and cannot approve, prove, or promote, so the §6 structural test covers it like any other child. **`execution/*`** never decide lifecycle transitions: `checks.ts` spawns argv and records logs and exit codes, `agent.ts` assembles prompts and runs the conversation without knowing the state machine. **`git/*`** know Git mechanics only — no jobs, phases, approval, or workflow imports; the RED `specPaths` restriction is passed in as a constraint (e.g. a `restrictTo` option), not hard-wired knowledge of jobs.
- **`app/*`** handles operator interaction and presentation. It translates commands into workflow requests/signals; it never bypasses workflow authority.
- **`domain/*`** is plain types and small pure policy. No rich DDD aggregates, no service framework.

### Dependency rules

Four, enforced by import structure, not by audit:

1. `domain` imports nothing effectful — no app, workflow, execution, or git modules.
2. `git` imports no workflow, operations, or app modules.
3. `app` never bypasses workflow authority — only `workflow/job.ts` writes phase.
4. Only `operations/prove.ts` writes `Proof`, and only `git/promote.ts` moves a ref (invoked via `operations/promote.ts`).

No `services/`, `repositories/`, generic ports framework, generic factories, DI framework, event sourcing, CQRS, or generic command bus. Use ordinary functions and explicit dependencies.

Seams: `git/*`, `execution/checks.ts`, `execution/agent.ts`, and `app/views/*` are swappable implementations. The workflow, operations, and domain never import views or agent implementation modules.

## 12. Milestones — four, each demoable

| # | Demo |
|---|---|
| M0 | `espec` opens a dashboard over store + lock; a fake job via a test factory; second instance → `ESPEC_RUNNING`; close/reopen resumes; `status` reads beside the writer |
| M1 | plan → `/commit plan` → `/start` → RED agent → Validate RED (checks.red + verify agent, report at the gate) → capture → `awaiting_spec` → `/approve` wakes it |
| M2 | GREEN (specs absent) → capture → PROVE → `Proof` → `export` bundle |
| M3 | `/promote` signal keyed by `proofId` → workflow validates proof → CAS + `PROMOTE_STALE` on a moved branch; terminal job listed from `scanTasks` + `Proof`; the three crash tests |

## 13. Out of scope

Sandbox (agents run on host — §1 says so honestly) · daemon/notify · queue/parallel jobs · `git push` · chat assistant · config migration · plan markdown export (the record is in the app).

## 14. Verified facts this design rests on

Checked against the installed `@earendil-works/pi-durable` 1.8.0 README and types:

1. Task input is immutable after creation — `/start` is a durable plan approval.
2. Signals: "One wait per key: the wake that uses a key consumes it, and a second sleep on it is rejected" — hence promote is keyed by `proofId` and approve by the attempt `taskId`. "Early signals: a value that arrives before the task sleeps on its key is kept, and the sleep wakes at once."
3. Child tasks with `policy: "allSettled"` resume when children end; `runtime.outcomes()` adopts terminal results.
4. Task-scoped documents are retired in the same commit that makes the task terminal; retired docs return `undefined` from `snapshot()` — hence `Proof` lives in a session doc family, and terminal job history is read from `scanTasks` + `Proof`.
5. Terminal task records retain `input`, `outcome.status` (`completed | failed | aborted | faulted | orphaned`), `owner`, and `startedAt/endedAt`; child attempt tasks are reachable via `owner` links.
6. A document edit staged inside the same `runtime.commit()` that returns a terminal outcome is atomic with task settlement — the workflow's final checkpoint write and its terminal transition commit together.
7. `Harness.open(..., { readOnly: true })` opens beside a live writer; writes and `resume()` reject with `ReadOnlySession`.
8. "One process writes a storage at a time; there is no cross-process locking" — hence the host takes its own lock directory.
9. `restartLimit` (default 5) ends a repeatedly crashing task as `faulted`, reaching `onReport`.
10. The editor's `onSubmit` is host code that can simply not call the model — human-authority commands never reach `session.prompt()`.

Setup: `@earendil-works/pi-durable`, `pi-ai`, `chord` are installed at `^1.8.0`; `pi-tui` and `proper-lockfile` are not and must be added (`pi-tui` at the same `^1.8.0` line).
