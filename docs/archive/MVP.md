# espec — lean design

> **Archived — v1-era material.** This document describes the pre-v2 tree that was removed and no longer exists. It is superseded by [`AGENTS.md`](../../AGENTS.md) (the architecture contract) and [`docs/DESIGN_RECORD.md`](../DESIGN_RECORD.md) (the v2 design record). Keep it for history only; do not use it as a contract or as an API reference.

> Status: accepted design (consolidated — supersedes the earlier MVP and MVP-v2 drafts). This document is intentionally short: the loop is the product, everything else is a client of it.
> Stage: the MVP is concluded — M0–M3 (plan Phases 0–4) are implemented and tested, and the CLI runs locally via `pnpm add -g .`. Packaging and registry distribution are deliberately deferred (`DISTRIBUTION.md`, plan Phase 5); this document remains the design authority.
> Amended: a post-review fix wave tightened the behaviour recorded here — check and agent deadlines with the optional `timeouts` config, branch validation at load, graceful SIGINT/SIGTERM shutdown, serialized editor submissions, the spec gate's RED-attempt key, promote's clean-worktree sync, job-id and spec-path hardening in export and verify, and `STATE_INVALID` for malformed stored documents. The sections below state the amended behaviour; `IMPLEMENTATION_PLAN.md` records the wave.

## 1. Stance

A local, single-process, single-operator, single-writer app that hosts an executable-specification proof loop: a plan is written in a conversation, RED writes specs and failing tests, the host validates and captures the commit, the human approves it, GREEN implements without the specs on disk, PROVE runs the project's checks on a fresh materialization of candidate plus approved specs, and a compare-and-swap moves the target ref.

Three human gates (plan, spec, promote), three host authorities (capture, prove, promote), one phase field, one error type. Everything pi-durable already provides — task input immutability, single-use signal keys, `allSettled` child waits, `resume()`, terminal task records — is used directly; nothing is mirrored, wrapped, or re-derived.

Trust model: the repo, the operator, and the host are trusted. Agents run on the host with no sandbox; model output is untrusted for correctness claims only. Spec *absence* in the GREEN workspace is an affordance, not a boundary — the agent could read the real repo with its shell; sandboxing is the lane that changes that, not prose.

**Architecture rule: the workflow owns the lifecycle and the plan commit.** The workflow decides which stage or operation happens next, when a human decision is required, which phase to persist, and when a plan becomes a durable record. Stages, operations, Git helpers, check execution, and UI code perform narrower responsibilities on its behalf. They do not independently advance the job, and no client writes a plan.

## 2. The loop

```text
/commit plan (any client)         workflow commits the Plan record
/start <planId>                   plan gate: creates the job task; input {planId, rev, baselineOid} is immutable
  RED child task (agent)          materialize baseline → run agent → settle
  Validate RED                    one step: checks.red in the RED dir; any exit ≠ 0 → needs_human, nothing captured
  host capture                    tree → commit, retention ref; RED must change only specPaths; → phase awaiting_spec; sleep on the spec signal
/approve                          spec gate: one signal (key = RED attempt taskId, payload {specCommitOid})
  GREEN child task (agent)        materialize baseline minus specPaths → run agent → settle
  Validate GREEN                  post-mvp: not in the MVP loop — capture follows directly
    checks.green in the GREEN dir would run here, same shape as `checks.red`
  host capture                    candidate commit
  PROVE (host code, no agent)     fresh dir = candidate + approved spec overlay; checks.prove; spec verify
  Proof written                    passed → phase proved; failed → needs_human
/promote                          promotion gate: one single-use signal, keyed by proofId, payload {candidateOid}
  host promotion operation        workflow validates the signal against the passed proof → one CAS update-ref → phase done
```

**post-mvp**: the RED verify child — a fresh-context agent producing a coverage map and a failing-for-the-right-reason analysis, advisory and veto-only, running between `checks.red` and capture — is deliberately absent from the MVP loop, alongside `checks.green`.

**Phases** — one string on the job checkpoint, written by the workflow only:

```text
red → awaiting_spec → green → proving → proved → done
side exits: needs_human (retry via /retry red|green [--note]) · aborted
```

That line is the whole state machine. There is no second state machine, no derived/stored duality, no phase table in a document that code must mirror.

- One job slot: `/start` refuses `SLOT_BUSY` if any `espec.job` task is non-terminal.
- The baseline is resolved once at `/start` and fixed for the job's life. A moved branch after that means `/abort` and a new job — no re-baselining, no recovery loop.
- RED capture fails (`CAPTURE_FAILED`) unless every changed path is under `specPaths`: the approval subject is exactly the approved spec bytes, so the full approved commit can be overlaid in PROVE without discarding anything.
- A retry creates a new stage task (new attempt), a new directory, and — after a failed proof — a new PROVE run and a new `proofId`. Attempts are add-only. The operator is the retry limit; there is no `maxAttempts`.
- `/promote` sends a single-use signal to the job task, keyed by `proofId`, with payload `{ candidateOid }`. A retry's new `proofId` gives a fresh single-use key for free — the same pattern as spec approval, where the retry's new attempt task id is a fresh key. The workflow validates the signal against the current passed proof before invoking promotion. The workflow, not the command handler, performs the transition to `done`. A stale or mismatched proof is rejected; it must never authorize a different candidate.
- Parks carry their own recovery where the workflow knows it: a gate mismatch, a refused promotion, and a failed proof end the one-line `reason` with the operator's next move (`recovery: /retry red`, `recovery: /retry green or /abort`), the plan view renders that line, and a command refusal adds a phase-appropriate hint (`/approve`, `/retry …`, `/promote`, or `/abort`) when the reason carries none.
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

One config file, loosely validated (types checked, unknown keys ignored):

```json
{
  "version": 1,
  "specPaths": ["spec/"],
  "branch": "main",
  "model": "anthropic/claude-sonnet-4-5",
  "prompts": { "red": "prompts/red.md", "green": "prompts/green.md", "plan": "prompts/plan.md" },
  "timeouts": { "checks": 600000, "agent": 1800000 },
  "checks": {
    "red":   [["pnpm", "install"], ["pnpm", "test:red"]],
    "prove": [["pnpm", "install", "--frozen-lockfile"], ["pnpm", "test"], ["pnpm", "build"]]
  }
}
```

- `checks.red` in one sentence: commands must exit 0; `test:red` is a project script that succeeds iff the new spec tests fail. The harness is framework-blind: it spawns argv, records exit codes, parses nothing.
- `checks.prove` runs in the PROVE dir, in order, stop at first failure.
- `checks.green` is **post-mvp**: it would run in the GREEN stage dir *before* capture, with the same semantics as `checks.red` (argv arrays, exit 0, stop at first failure). It is deliberately absent from the MVP config above.
- The RED verify child is **post-mvp**: it would run in the RED stage dir after `checks.red`, producing a coverage map (requirement → scenario → step → test) and a failing-for-the-right-reason analysis. Its verdict would be advisory and veto-only per the trust rule (§1) — negative → `needs_human`, positive advances nothing. It is deliberately absent from the MVP config above.
- `timeouts` is optional; when present, `checks` and `agent` are positive integers in milliseconds and any other key is ignored. They bound the two waits that could otherwise hang: one check argv (default `CHECK_TIMEOUT_MS`, 10 min) and one agent turn (default `AGENT_TIMEOUT_MS`, 30 min), both exported from `src/config.ts` so the caller resolves the deadline explicitly. A check deadline kills the child (SIGTERM, then SIGKILL five seconds later); an agent deadline fails the turn. Either way the stage fails instead of parking the job forever.
- `branch` is validated at load: a leading `-`, whitespace, or a control character is `CONFIG_INVALID` before any child process sees the name. `model` must be `provider/modelId` (validated when the agent is configured, same code).
- Env is inherited in full (the Git helpers strip ambient `GIT_*` for themselves, §7). Checks run with `cwd` = the stage dir. Argv arrays only, no shell.
- Capture skips `.git`, `.espec`, and `node_modules`. No symlink detection at capture, no env allowlist, no limits, no `ignore` config.

## 5. Errors

One type; the codes are free strings, detail rides in `message`:

```ts
class EspecError extends Error { code: string }  // CLI: print, exit non-zero
```

`ESPEC_RUNNING · SLOT_BUSY · CONFIG_INVALID · CAPTURE_FAILED · CHECK_FAILED · SPEC_MISMATCH · PROMOTE_STALE · PROMOTE_ALREADY · NOT_FOUND`

That is the whole lifecycle taxonomy — every refusal that decides a job's next move. Because the type is a free string, a few operational failures ride outside that list and are named where they occur: `STATE_INVALID` (a stored document that does not match its shape), `MATERIALIZE_FAILED` (a baseline could not be extracted), and `GIT_SPAWN_FAILED` (git itself could not be started, as distinct from a branch that does not exist). No refusal matrices, no per-code dashboard rows.

## 6. Human authority

`src/app/` owns the editor's submit callback — the **only** path text reaches a model. `/start`, `/approve`, `/promote`, `/retry`, `/abort` are handled host-side and return before `conversation.submit()`.

- `/approve` requires phase `awaiting_spec` and sends one signal with the **latest RED attempt's** `taskId` as key and `{ specCommitOid }` as payload. The signal commit is the approval, and a retry's new task id gives a fresh single-use key for free. A later GREEN attempt after a failed GREEN never becomes the key: only a RED capture is an approval subject. Every other phase is a refusal that names the phase and its recovery. A mistyped OID is refused before the key is spent, so the gate survives the typo.
- `/promote` sends one signal to the job task, keyed by `proofId`, with `{ candidateOid }`. The workflow validates it against the current passed proof before promotion; a candidate that is not the proven one is refused command-side so the single-use key survives, and a refusal from the workflow parks `needs_human` with its recovery hint.
- Editor submissions are serialized through one queue. The TUI callback is synchronous, so without it two quick `/start` or `/approve` turns could race their slot check and their signal delivery; every submission now waits for the previous one, including after a failure.
- Commands express operator intent. They do not write job phases, write durable records, run Git operations, construct proofs, or move refs. `/commit plan` requests the workflow's plan-commit authority. One authority serves every client — the TUI today, a GUI and the main conversation later — so a view stays a translator of operator intent, never a writer.
- The workflow is the only writer of job lifecycle state. Operations return results; the workflow decides what those results mean for the phase.

Two test files assert the structural property, and they check routing and imports rather than a registry. `tests/commands.test.ts` pushes every host command through `routeEditorText` and asserts that the dispatcher ran while the plan submitter was never called — plus, for the signal-only commands, that exactly one signal (or one `abortTask`) is delivered and the checkpoint, the `Proof`, and the branch are unchanged after the command returns. `tests/imports.test.ts` reads the sources and guards the call sites: `git/` and `execution/` import no `workflow/`, `operations/`, or `app/` module; `operations/` imports neither `app/` nor `workflow/` and assigns no phase; only `workflow/job/` assigns `phase`; only `workflow/plan.ts` writes the `Plan` doc family; only `operations/prove.ts` writes `Proof`; only `git/promote.ts` moves `refs/heads/`; `app/` imports no operation or Git module; and `runtime/store/` holds the only opener of the harness storage. That is the structure: the single `switch` in `dispatchCommand` is the only command routing, every branch returns before a submit, and a new path that broke the rule would have to break an import guard to exist. No prompt is a trust boundary; nothing substitutes for structure.

## 7. Git surface

Git helpers know Git mechanics. They do not know about jobs, phases, human approval, or workflow transitions.

- `materialize(oid, dir, { minus?: specPaths })` — `git archive | tar -x`, optional spec-path deletion. No worktrees, no `.git` in stage dirs. A failed extraction is `MATERIALIZE_FAILED`, and both children run with ambient `GIT_*` stripped (`git/env.ts`) so a repo or config already exported in the operator's shell cannot change what is extracted.
  - Argument hygiene is part of the mechanics: the OID is validated as full hexadecimal and the operand lists are `--`-delimited, so neither an object id nor a configured path can be read as an option. `capture.ts`, `verify.ts`, and `promote.ts` follow the same rule, with the values `update-ref` takes positionally validated instead.
- `capture(dir, baselineOid, metadata, { restrictTo? })` — index build → `write-tree` → `commit-tree`. Host-only; agents never run capture, and it runs after the stage task settles.
  - `restrictTo` is a plain path constraint (RED passes `specPaths`): the helper enforces the mechanism and fails `CAPTURE_FAILED` on a diff outside it, but it does not know what a job is.
  - Every capture writes a retention ref `refs/espec/<taskId>` so `git gc` cannot prune a captured commit.
  - Git commit OIDs include author and committer metadata, including timestamps. Therefore, the same tree, parent, and message are **not** sufficient to guarantee the same OID.
  - To make capture reproducible, the workflow persists a stable `captureAt` on the attempt before capture. The Git helper sets author/committer identity and date explicitly from stable inputs, and uses a stable commit message. Given the same tree, parent, message, identities, and dates, recovery can recreate the same commit OID.
  - If the process dies after creating the commit object but before writing the retention ref, recovery recomputes the same commit and writes the ref. The commit is not considered retained until the ref exists.
- `verifySpecs(dir, specCommitOid, specPaths)` — run once, after the checks: compare `ls-tree` pairs vs `hash-object --no-filters` over the PROVE dir. Catches candidate code that mutates spec files mid-run. Mismatch → `SPEC_MISMATCH`, verdict failed.
  - The on-disk walk is hostile-proof enough to be honest: it uses `lstat`, so a symlink under a spec path is a mismatch rather than a redirect outside the PROVE dir, a realpath-visited set refuses a symlink cycle, and a depth cap refuses a pathological tree. Each of those is a mismatch, not a crash.
- `promote(branch, candidateOid, baselineOid)` — `git update-ref refs/heads/<branch> <candidateOid> <baselineOid>`. One atomic CAS; a stale refusal is `PROMOTE_STALE` with git's own message; already-at-target is `PROMOTE_ALREADY`.
  - After the CAS succeeds, and only then, the checked-out worktree is synced: when HEAD is a symref to that branch and both the index and the worktree are clean against the baseline, `git read-tree -u --reset <candidateOid>` points the tracked files at the promoted tree. A detached HEAD, another branch, or operator edits make it a no-op — nothing is discarded — and the sync is best-effort, because the ref move is the contract and a stale worktree is repaired by `git reset --hard`.

## 8. PROVE

Host code only — no agent, no prompt, the only writer of `Proof` (no constructor outside `src/operations/prove.ts`):

1. Materialize `candidateOid` into a fresh dir.
2. Overlay spec paths from `specCommitOid` (`git archive <oid> -- <path>` per spec path).
3. Run `checks.prove`; a check passes iff it exits 0. The same per-check deadline as `checks.red` applies (`timeouts.checks`, default 10 min), and an abort kills the running child.
4. `verifySpecs` after the checks; mismatch → verdict failed.
5. All checks exit 0 and specs verify → verdict `passed`, phase `proved`; anything else → `needs_human` with a one-line reason.

`operations/prove.ts` performs this complete host-controlled procedure and returns a result. It does not choose the next workflow phase. The workflow persists the phase and reason.

## 9. Process, views, verbs

One process, one writer, one lock: a `proper-lockfile` mkdir lock taken before `Harness.open`, released in `finally`, defaults (30 s stale). Second instance → `ESPEC_RUNNING`. The project root is canonicalized with `realpath` before the lock path is built, so an alias path cannot take a second lock on the same project, and a lock lost mid-run (`onCompromised`) is reported as `ESPEC_RUNNING` rather than as a library error. One recorded caveat: keep the lock's `update` heartbeat alive by keeping long work (archiving, hashing) async.

- **Shutdown and process signals**: ctrl+c, ctrl+d, SIGINT, and SIGTERM all take the same graceful path — stop the TUI, close the harness, release the lock. `Harness.close` aborts every live task's signal, stage operations forward it to `runChecks`, and the checks kill their children (TERM, then KILL after five seconds), so no orphan keeps writing. A second signal — or a signal after the UI already finished — exits hard with 130 (SIGINT) or 143 (SIGTERM).
- **Dashboard (alt screen)**: one row per job (`jobId · phase · attempts`), a detail pane (plan, baseline, dir, note, proof), and a one-line attention banner for phases `awaiting_spec`, `needs_human`, `proved` — "phase needs a human" is one predicate, not a conditions table. Bell on an attention transition, debounced in memory only. `ctrl+n`/`ctrl+p` move the selection, so every row's detail pane is reachable from the keyboard.
- **Job history**: active jobs are read from live job checkpoints. Terminal jobs are listed from `scanTasks` — job record `input` plus `outcome.status` and `startedAt/endedAt` — together with the `Proof` session docs keyed by `jobId`. The dashboard never depends on retired task documents, and `dir` is only meaningful while a job is live.
- **Plan view (main screen)**: the planning conversation; `/commit plan` requests the workflow to commit the `Plan` record, `/start` binds `(planId, latest rev)`. While a job waits at `awaiting_spec` the view shows the spec gate — captured commit, the attempt task id `/approve` will key on, and the spec paths — and for a parked job it shows the one-line recovery hint from `reason` instead of re-deriving advice.
- **Read-only verbs beside the live writer** (`Harness.open(..., { readOnly: true })`, snapshot at open; the SQLite file itself is opened read-only, and a project with no store is `NOT_FOUND` rather than a created one): `espec status [--json]`, `espec log <job>` (check logs, changed paths, proof), `espec export <job>` (renders `proof.json` + copies logs; derived, never read back). A job id is validated before it reaches the store — a simple identifier, contained under `.espec/export/` — because the bundle is rewritten with a recursive remove; anything else is `NOT_FOUND`.
- **CLI surface**: `espec --help`/`-h` and `espec --version`/`-v` are answered before any store is opened; an unknown command or argument is a one-line error with a non-zero exit. `main()` never rejects: a failure is printed as one `ESPEC_<CODE>: message` line (`formatEspecError`) and returned as the exit code, and a driver-level SQLite failure adds a hint naming `.espec/state.sqlite` as the project state.

## 10. Robustness — three facts

1. **No journal, postcondition only.** The only external effects are Git objects and refs, one CAS ref, disposable dirs, and idempotent file writes. Capture recovery recomputes from stable metadata; promotion recovery checks the ref postcondition. There is no separate operation journal.
2. **Authority survives repo hygiene.** Retention refs keep captured commits alive past `git gc`. `state.sqlite` is the one non-regenerable file, stated once in §3.
3. **A close is not a crash.** pi-durable resume handles pending and sleeping tasks; a killed agent turn never captured. A stage child that exhausts `restartLimit` (default 5) ends as `faulted` → `needs_human`. A *job* task that faults past `restartLimit` is terminal: it frees the job slot, its checkpoint retires, and `scanTasks` still lists it as `faulted` — no summary is written and none is needed.

Nothing waits forever. One check argv and one agent turn each carry a deadline (§4, §8); a check deadline kills the child instead of leaving a live job parked on a hung process, and an agent deadline fails the turn. A stored document that no longer matches its shape is `STATE_INVALID`, naming the document and the field, rather than an untyped failure deep in a renderer.

The crash windows worth testing:

- Killed mid-agent (RED or GREEN): no capture has happened; resume re-runs the attempt.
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
    plan.ts             plan-commit authority: ids, revisions, the durable write; only writer of the Plan doc family
    job.ts              sole job lifecycle coordinator: phases, waits, retries, abort; only writer of the Job checkpoint
    signals.ts          signal definitions and payload types

  operations/
    red.ts              RED stage procedure: materialize, run agent, settle
    green.ts            GREEN stage procedure
    prove.ts            complete host-only PROVE procedure; the only Proof writer
    promote.ts          validate promotion input, perform promotion procedure; the only ref mover

  execution/
    agent.ts            prompt assembly, agent conversation wiring, the per-turn deadline
    checks.ts           spawn argv, one log file per check, exit codes; per-check deadline and abort kill the child

  git/
    env.ts              the spawn environment for every Git helper: ambient GIT_* stripped
    materialize.ts      git archive | tar -x; MATERIALIZE_FAILED on a failed extraction
    capture.ts          Git index/tree/commit mechanics + retention ref; accepts an optional restrict-to-paths constraint for RED's specPaths policy
    verify.ts           spec byte comparison; a symlink, a cycle, or a depth cap is SPEC_MISMATCH
    promote.ts          update-ref CAS mechanics + the best-effort clean-worktree sync

  domain/
    models.ts           Plan, Job, Attempt, Proof
    phase.ts            Phase type and small pure phase policy
    errors.ts           EspecError + the shared formatEspecError helper every surface prints

  runtime/
    store.ts            Harness.open (rw | readOnly); only storage opener
    lock.ts             process lock

  config.ts             load + validate config; the CHECK_TIMEOUT_MS / AGENT_TIMEOUT_MS defaults
  export.ts             proof.json bundle; validates the job id before it names a path
  index.ts              package entry point: the complete intentional public API
  cli.ts                CLI entry point, --help/--version, job-id checks, exit codes
```

### Responsibility boundaries

- **`workflow/job/`** owns the lifecycle. It starts child tasks, waits for them, applies stage results, invokes PROVE and promotion, waits for human signals, handles retries and aborts, and writes the `Job` checkpoint. It is the only place that decides the next phase; operations, checks, Git, and app code perform narrower work on its behalf and never advance the job.
- **`workflow/plan.ts`** owns the plan commit — identity/revision policy and the durable write. It takes goal and body from the client and knows nothing of conversations, views, or turns; body assembly stays a client concern.
- **`operations/prove.ts`** performs the complete host-controlled PROVE procedure and returns a result; it does not choose the next phase. **`operations/promote.ts`** validates the requested proof/candidate pair and invokes the Git promotion helper; it does not decide the next phase either.
- **`operations/red.ts`** and **`operations/green.ts`** run one stage — materialize, invoke the agent, settle — and do not advance phases or perform capture. **`execution/*`** never decide lifecycle transitions: `checks.ts` spawns argv and records logs and exit codes, `agent.ts` assembles prompts and runs the conversation without knowing the state machine. **`git/*`** know Git mechanics only — no jobs, phases, approval, or workflow imports; the RED `specPaths` restriction is passed in as a constraint (e.g. a `restrictTo` option), not hard-wired knowledge of jobs.
- **`app/*`** handles operator interaction and presentation. It translates commands into workflow requests/signals; it never bypasses workflow authority.
- **`domain/*`** is plain types and small pure policy. No rich DDD aggregates, no service framework.

### Dependency rules

Four, enforced by import structure, not by audit:

1. `domain` imports nothing effectful — no app, workflow, execution, or git modules.
2. `git` imports no workflow, operations, or app modules.
3. `app` never bypasses workflow authority — only `workflow/job/` writes phase, and only `workflow/plan.ts` writes the `Plan` doc family.
4. Only `operations/prove.ts` writes `Proof`, and only `git/promote.ts` moves a ref (invoked via `operations/promote.ts`).

No `services/`, `repositories/`, generic ports framework, generic factories, DI framework, event sourcing, CQRS, or generic command bus. Use ordinary functions and explicit dependencies.

Seams: `git/*`, `execution/checks.ts`, `execution/agent/`, and `app/views/*` are swappable implementations. The workflow, operations, and domain never import views or agent implementation modules.

## 12. Milestones — four, each demoable

| # | Demo |
|---|---|
| M0 | `espec` opens a dashboard over store + lock; a fake job via a test factory; second instance → `ESPEC_RUNNING`; close/reopen resumes; `status` reads beside the writer |
| M1 | plan → `/commit plan` → `/start` → RED agent → Validate RED (checks.red) → capture → `awaiting_spec` → `/approve` wakes it |
| M2 | GREEN (specs absent) → capture → PROVE → `Proof` → `export` bundle |
| M3 | `/promote` signal keyed by `proofId` → workflow validates proof → CAS + `PROMOTE_STALE` on a moved branch; terminal job listed from `scanTasks` + `Proof`; the three crash tests |

## 13. Out of scope

Sandbox (agents run on host — §1 says so honestly) · daemon/notify · queue/parallel jobs · `git push` · chat assistant · config migration · plan markdown export (the record is in the app) · RED verify child (post-mvp, alongside `checks.green`).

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

Setup: `@earendil-works/pi-durable`, `pi-ai`, `pi-schema`, `chord`, and `pi-tui` are installed at the same `^1.8.0` line, and `proper-lockfile` at `^4.1.2`; the release manifest pins all of them exactly (`DISTRIBUTION.md` §3).
