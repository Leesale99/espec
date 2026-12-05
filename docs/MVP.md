# MVP — the proof loop in a single-process app

> **Status:** accepted. Nothing described here is implemented. This is the only plan and build order; build starts at milestone M0.1 (§18). Read top to bottom: it is self-contained, and every normative fact needed to build the MVP is in this file.

Read it as a contract. Error codes, field names, paths, table rows and acceptance criteria are exact and must not drift. Prose explains; the tables and records bind.

## 1. Scope

Build a local, single-operator, single-process app that hosts an executable-specification proof loop: a plan is written in a conversation and bound by `/start`, a RED agent writes specs and failing tests, the host captures the commit and its OID, the human approves that exact commit OID, a GREEN agent works where the spec paths physically do not exist, PROVE runs the project's own checks on a fresh materialization of the exact candidate plus the exact approved specs, and a compare-and-swap moves the target ref.

The proof loop is the risk; the UI is a client of it. Nothing here is implemented yet.

### Deliberate constraints

Do not relitigate these while building; they are rules, not open questions.

1. **No daemon, no headless mode.** Nothing runs and nothing notifies while the app is closed.
2. **One writer process.** Closing the app parks invocations without writing outcomes; reopening resumes them.
3. **One job slot.** No queue, no priorities, reservations, admission, or preemption.
4. **Human authority never traverses a model.** Approve, promote, and abort are consumed by host code in the editor's submit path: `/approve spec`, `/start`, `/promote` and `/abort` never become a `pi.user` entry and never reach a model.
5. **SQLite is truth; `.espec/` is disposable.** `.espec/` holds `state.sqlite` (the store), the ephemeral lock directory `.espec/state.sqlite.lock/`, the diagnostics-only `app.lock`, check logs, disposable work trees, and derived `export/` bundles; everything except `state.sqlite` is regenerable or expendable.
6. **Agents run on the host.** There is no sandbox yet; the trust assumption in §3 is explicit.
7. **One GREEN worker.** The candidate is the captured GREEN commit; there is no integration lane.

## 2. The loop

The loop is: plan, `/start`, RED, host capture, `checks.red`, the RED report, `/approve spec <oid-prefix>`, GREEN with specs physically absent, PROVE on a fresh materialization, CAS promote, and an optional `espec export`. One job at a time; a busy slot refuses rather than queues.

The cost is stated once: **nothing runs while the app is closed, and nothing can notify.** No keepalive, no daemon, no fiction about either.

### 2.1 User story

1. `espec init` writes `espec.json` and `.espec/`; no service, no daemon.
2. `espec plan "<goal>"` opens the planning view; `/commit plan` writes the plan body to a `Plan` record and nothing else.
3. `/start <planId> [--rev N]` **is** the plan approval: after reading the plan in the plan view, the human's `/start` creates the `espec.feature-job` task whose immutable input is `{ planId, rev, baselineOid }`, in one commit. With the slot busy it refuses (`SLOT_BUSY`).
4. The RED agent works in a plain materialized source directory and writes spec files plus failing tests.
5. The host captures a commit from the RED directory and records its OID (`capturedOid`), then runs the project's `checks.red` in that same directory. Only when every check passes does the job enter `red_awaiting_approval`; the host prints the OID in full and renders the RED report (A-MVP-12). A failing or silent check sends the job to `needs_human` and no approval is offered.
6. The human reads the RED report, then runs `/approve spec <prefix>`; the typed prefix must match the pending attempt's `capturedOid`. Spec approval is a separate action from plan approval.
7. The GREEN agent works in a directory that physically cannot contain the spec paths; the host captures a second commit.
8. PROVE runs `checks.prove` on a fresh materialization of the exact candidate plus the exact approved spec bytes, and verifies those bytes still match the approved commit.
9. The host writes the durable `Proof` record; `/promote <proofId>` CAS-updates the target ref to the proved OID.
10. At any time the operator may run `espec export <jobId>` to render that proof as a portable `proof.json` bundle, or `espec export plan <planId> [--rev N]` to render a `Plan` revision as markdown. Nothing reads either render back.

When the captured spec is wrong, the operator rejects it by starting a new attempt with feedback: `/retry red --note "<what to change>"`. The note is given to the next RED agent as operator feedback; it is advisory input to the agent, never an approval.

### 2.2 States

There is one state machine: the job task's phase machine. The dashboard does not mirror it; it derives state and stage from `watchTaskGraph` (live) and `scanTasks` (history).

```
  JOB TASK PHASES

  created
     |  job task starts (/start created it; slot was free)
     v
  red_running
     |  capture ok + checks.red pass
     v
  red_awaiting_approval        <- sleeping on espec.spec-decision; RED report shown
     |  /approve spec <prefix> (signal commits with the wake)
     v
  green_running
     |  capture ok
     v
  proving
     |  all checks exit 0 + logs non-empty + spec bytes verify
     v
  proved
     |  /promote (CAS)
     v
  promoted

  SIDE OUTCOMES

  any live phase --abort--> cancelled
  any live phase --unrecoverable / capture error / check fail / spec verify fail--> needs_human
  needs_human --retry <stage>--> red_running | green_running
```

Canonical path: `created → red_running → red_awaiting_approval → green_running → proving → proved → promoted`. Side outcomes: `needs_human`, `cancelled`. Both are terminal for the current attempt; `needs_human` can be retried by a human action.

**No mirror.** There is no second state machine and no version of this list stored as a domain field. A phase name is a live fact (the task graph) or a historical fact (the terminal task record's outcome). The only durable domain fields the job task carries are the ones that cannot be derived: `planId`/`rev`, `baselineOid`, `needsHumanReason`, the operator `note`, and the per-attempt `capturedOid` plus `checks.red` results (A-MVP-4, §10).

## 3. Invariants

**Trust assumption.** The repo is trusted, the operator is trusted, the host is trusted. Model output is untrusted for *correctness claims* only; it is not relied on for host safety. Therefore agents run on the host in the MVP and sandboxing is deferred. This is an explicit, recorded trade, not a silent weakening. Revisit it by changing the execution environment, not by rewriting the domain model.

### 3.1 Invariants that must hold

| ID | Invariant | Enforced by |
|---|---|---|
| I1 | **Proof authoring authority.** Only host code writes `Proof`; no agent tool can approve, prove, or promote. | `prove` stage in `src/job/prove.ts`; `Proof` has no constructor outside that module; no such tool in any registry. |
| I2 | **Exact-revision binding.** A proof names one candidate OID and the one approved spec commit OID; the job task's immutable input names one `(planId, rev, baselineOid)`; promotion requires that exact candidate OID. | `Proof.specCommitOid`/`candidateOid` fields; the job task `input` (immutable in pi-durable, so `/start` is the approval); `promote` compares `proof.candidateOid` to the attempt's `capturedOid` and CAS-updates with `baselineOid` as the expected old value. |
| I3 | **Spec confidentiality by physical absence.** GREEN cannot read spec paths because they are not on disk and there is no `.git`. | GREEN materializer deletes `config.spec.paths`, then asserts absence; any failure is fatal. |
| I4 | **Host-only capture.** Agents never run `git`; the host captures from a stopped directory. | `capture()` is called only by stage tasks after the agent process is stopped; agent dirs have no `.git`. |
| I5 | **Separate exact-subject human approval.** Plan and spec approvals are distinct human actions over exact content: the plan approval is the `(planId, rev)` in the job task's immutable input, the spec approval is the `capturedOid` typed back at the prompt and carried by one signal. | `/start` input immutability; `/approve spec` compares the typed prefix to the pending attempt's `capturedOid` and refuses `INVALID_PREFIX` otherwise. Never a warning. |
| I6 | **Durable single-writer state.** One process owns one SQLite store; state advances only by committed checkpoints. | `Harness.open(openNodeSqliteStorage(...))`; no second writer; a second interactive instance is refused, and the job task holds the only slot. |
| I7 | **Fail closed.** Missing spec path, symlink, spec verification mismatch, busy slot, capture error → stop with a typed error. | `throw` in the relevant host module; no fallback branch exists in the MVP. |
| I8 | **Human-authority actions are unreachable from the model.** Approve, promote, and abort cannot be performed by any agent path. | `src/app/slash.ts` is called from the editor's submit callback, which returns before `session.prompt()` for authority commands; there is no other code path that submits user text to a model; no registry contains such a function; a unit test asserts both (§17). No tool-confirmation flow exists to bypass. |
| I9 | **One writer process.** A second interactive instance is refused (`ESPEC_RUNNING`); every read-only verb (`status`, `log`, `export`) opens with `readOnly: true`, and writes then reject with `ReadOnlySession`. | An atomic `mkdir` lock directory `.espec/state.sqlite.lock/` (via `proper-lockfile`) acquired **before** `Harness.open` and held past `harness.close()`, with a heartbeat, a stale threshold, and an `onCompromised` handler that fails closed by aborting the process rather than continuing to write; `Harness.open(..., { readOnly: true })`; no code path opens the storage read-write outside `OpenDurable()`. `.espec/app.lock` is diagnostic metadata only — never the authority that permits or forbids. |
| I10 | **`.espec/` holds no durable fact.** It contains only `state.sqlite` (the store), the ephemeral lock directory `.espec/state.sqlite.lock/`, the diagnostics-only `app.lock`, disposable work trees, check logs, and derived `export/` bundles — nothing else; every one regenerable or expendable; SQLite is authority. | Review rule plus the §11 table; any new file under `.espec/` must cite how it is regenerated. |

### 3.2 What we give up

- Host-fallback protection: an agent can execute host commands; there is no sandbox to fall back from.
- Parallel workers: one attempt at a time per stage, one job at a time.
- Multi-user auth: the operator is the only principal; approvals are local actions.
- Liveness across app close: nothing runs while the app is closed.
- Tamper-proof artifact storage: check logs are host files, referenced by path, not signed.

## 4. Process and views

One process: `ModelRuntime` (pi-ai) + `Harness` (one SQLite store) + TUI. No worker threads, no socket, no second writer.

```
espec - one OS process
  views       pi-tui: alt screen = dashboard, main screen = plan
  view        DurableView: a fold of watch values (render on each commit)
  boundary    plain values only, both directions; no Harness object crosses
  controller  DurableController: one command queue, one intent at a time
  harness     Harness: the single writer - .espec/state.sqlite
              ModelRuntime (pi-ai) | registry | scheduler | watchTaskGraph
  children    git, checks (host processes; no access to the store)
```

**One process, one writer.** The app process owns the Harness.

### 4.1 The view boundary

| Rule | Statement |
|---|---|
| Values only | `DurableView` is a fold over plain JSON: job rows, attention items, notice lines, the selected job's detail. No `Harness`, `Conversation`, `Tx`, or task handle crosses the boundary. |
| One command queue | Every view-originated intent is a plain value (`{ type: "approve-spec", prefix }`, `{ type: "start", planId, rev }`, `{ type: "select", jobId }`, `{ type: "retry", stage, note }`) pushed onto one queue and executed in order. Two intents never interleave. |
| Rendering | The view subscribes to the sources it needs (`harness.watchTaskGraph`, conversation watches, doc watches) and re-renders on each commit value. There is no polling loop and no state cached outside a watch value. |
| Not the only writer | Model-driven writes (tools, stage tasks) commit through the Task runtime, which is already serialized by the Harness commit line. The controller queue is for human intents; **this is not a global write lock** and must not be described as one. |
| Model is downstream | Slash commands are consumed by `src/app/slash.ts`, which is called from the editor's submit callback and returns before `session.prompt()` for authority commands. A `/approve spec`, `/start`, `/promote` or `/abort` never becomes a `pi.user` entry and never reaches a model, and no other code path submits user text to a model. |

### 4.2 Views

| View | Renderer | Entry | Notes |
|---|---|---|---|
| Dashboard | `TuiAltScreen` | `espec [<path>]` | Application-owned scrolling; the default view (§6). |
| Plan | `TuiMainScreen` | `espec plan ...` | Preserves terminal scrollback. Transcript is the planning conversation's watch value; slash-command set includes `/commit plan`, `/start`. |

Hotkeys `F1` dashboard, `F2` plan, plus `/dashboard` and `/plan`. The active view is in-memory only; reopening the app starts on the dashboard.

### 4.3 Locking, second instances, and read-only verbs

| Concern | Behavior |
|---|---|
| Session lock | `OpenDurable()` takes an atomic `mkdir` lock directory `.espec/state.sqlite.lock/` — the dependency of record is `proper-lockfile`, which pi itself already uses in `coding-agent/src/core/auth-storage.ts`. It is acquired **before** `Harness.open`, held past `harness.close()`, and released in a `finally`. Options: `stale: 30_000`, `update: 10_000`, `realpath: false` (the store may not exist yet on first run). `proper-lockfile` refreshes the lock's mtime on every `update`, so liveness is the heartbeat and never a pid. An `onCompromised` handler fails closed: it aborts the process rather than keep writing without the lock. This is our code, not a pi-durable feature — pi-durable documents "One process writes a storage at a time; **there is no cross-process locking**." Only writable opens take the lock; `readOnly: true` verbs never do. |
| Second interactive instance | Refused: `proper-lockfile`'s `ELOCKED` maps to `ESPEC_RUNNING` plus `Another espec app owns .espec/state.sqlite (pid 4812, started 14:02). Open the dashboard there: F1. Or run \`espec status\`.` The pid and start time are read from `.espec/app.lock` for display only; if it is absent or malformed the message omits them and the refusal stands. Exit non-zero, write nothing. |
| Stale lock | Reclaimed by `proper-lockfile` when the lock directory's heartbeat has not been refreshed for `stale` (30 s); a live owner refreshes it every `update` (10 s). Pid liveness is never consulted, so pid reuse and containers cannot produce a false refusal. The trade-off is stated rather than hidden: a heartbeat lock always trades a **false-`ESPEC_RUNNING` window** (a stalled-but-alive writer whose heartbeat lapsed) against a **takeover window** (a stale lock reclaimed while the original is somehow still writing). We pick one threshold deliberately and document it; these values are the M0.1 starting point and are re-confirmed against real close/reopen timing at M0.1 (§21, §22). An unreadable or malformed `app.lock` is never a reason to refuse and never a reason to proceed — it is display metadata only. |
| `espec status [--json]` while the app runs | Opens the Harness with `{ readOnly: true }`, which pi-durable supports beside a live writer (SQLite file locks). Every write, `resume()`, and task-running call rejects with `ReadOnlySession`. The value is the state at open — a snapshot, not a live view. |
| `espec log <job>` while the app runs | Same read-only open; reads durable records plus the log files they reference. No writes. |
| `espec export <jobId>` \| `espec export plan <planId> [--rev N]` while the app runs | Same read-only open; renders the durable `Proof` into `.espec/export/<jobId>/` or the `Plan` revision into `.espec/export/plan/<planId>/plan.md`. No writes to the store, one derivable directory on disk (§14.1). |
| Live view of another process's commits | Not offered. A `readOnly: true` Harness holds the state committed at open, and pi-durable documents no cross-process live watch, so `status` says "snapshot at open" and nothing pretends to be live. |

**Why the lock exists at all.** SQLite's WAL journal with `synchronous = NORMAL`, `BEGIN IMMEDIATE` for writable transactions, and a 5 s busy timeout (`busyTimeoutMs: 5_000`) keep the **file** consistent and let a read-only reader work beside a live writer; a competing writer is refused with `SQLITE_BUSY` rather than corrupting anything. None of that serializes the **Session mutation line** — the scheduler, the seq/ID checks, task state, sleep deadlines and the `resume()` scan would all be duplicated or fought over by two writable Harnesses. The lock exists so "one writer process" is a fact the API enforces rather than a convention the operator remembers.

## 5. CLI surface

Slash commands are the only write path for authority actions; every CLI verb is either the app itself or a read-only reader that works beside the live writer.

| Command | Effect | Durability / read-only note | Writes? |
|---|---|---|---|
| `espec [<path>]` | Open the app on the dashboard. `<path>` selects the project root (default cwd). `OpenDurable()` = lock, `Harness.open`, registry, `resume()`. | Resumes work the last process left; uncommitted progress is lost as in §16.5. | Yes (owner) |
| `espec plan "<goal>"` \| `espec plan <file.md>` | Open the app in the planning view, creating and seeding an ownerless `espec.plan-<id>` conversation. | Conversation created in one commit before the first model turn. | Yes (owner) |
| `espec init` | Write `espec.json`, `.espec/`, open SQLite, create `espec.jobs`. | Idempotent; refuses to overwrite a differing config (`CONFIG_EXISTS`). | Yes |
| `espec status [--json]` | Print jobs, attention, last proof summary. | `Harness.open(..., { readOnly: true })`; snapshot as of open. | No |
| `espec log <job>` | Print stage logs, check logs, verdict, operator notes for a job/attempt, plus the RED report while the job is at `red_awaiting_approval`. | Read-only open; reads files referenced by durable records. | No |
| `espec export <jobId> [--proof <proofId>]` | Render the durable proof as `.espec/export/<jobId>/proof.json` plus copies of the referenced check logs. | Read-only open; works app open or closed. Derived and regenerable; never load-bearing (§14.1). | No (store) / derived bundle only |
| `espec export plan <planId> [--rev N]` | Render the `Plan` record as `.espec/export/plan/<planId>/plan.md` (default: latest committed rev). | Read-only open; works app open or closed. Derived and regenerable; never read back by the loop (§14.1). | No (store) / derived bundle only |

**Why there are no write verbs beside the app.** A closed-app `approve`/`retry`/`promote`/`abort` verb refused with `ESPEC_RUNNING` whenever the app was open — which is nearly always — and duplicated a slash command. They are deleted: authority is written by slash commands inside the single writer, and every CLI verb outside the app is read-only and safe beside the live writer. For the same reason no verb runs a job: jobs start from `/start`, never from the CLI.

## 6. The dashboard

Text only, five regions, no charts, no colors required to read it.

```
+ espec - project: espec - slot 1/1 - store ok -------------------------------+
| ATTENTION  job_7f3c red_awaiting_approval  spec 9e0b7a2f...  /approve spec 9e0 |
+ jobs ----------------------------------------------------------------------+
| > job_7f3c  red_awaiting_approval  red    1  awaiting spec approval         |
|   job_9a1e  needs_human            green  2  check 2 exit 1                 |
|   job_44b0  proved                 -      1  promote: /promote proof_77a1   |
+ job_7f3c ------------------------------------------------------------------+
| plan plan_4c21 rev 1 - baseline 9f2c4d1e - task tk_5b31 - .espec/work/...   |
| state since 14:02:07 - note: "drop the unused export"                       |
+ notices -------------------------------------------------------------------+
| 14:02:07 job_9a1e needs_human: check 2 exit 1                               |
+ F1 dashboard  F2 plan  enter detail  a approve spec  p promote  x abort ----+
```

| Region | Source | Content |
|---|---|---|
| Status line | in-memory + snapshot | Project name, `active/limit` slot, store health (`harness.closed` unsettled = ok). |
| Attention banner | `Attention` (§10), derived | One line per attention item, with the exact slash command that resolves it. Empty when nothing needs a human. |
| Job list | `scanTasks({ kind: "espec.feature-job" })` + `watchTaskGraph` | One line per job: `jobId`, derived state, derived stage, attempt count. Newest first. |
| Selected-job detail | job task checkpoint doc (`espec.job-checkpoint`), job task input, `Proof`, RED report render | Plan id/rev, baseline OID, stage task id, workspace path, timestamps, last operator note; while `red_awaiting_approval`, the RED report (A-MVP-12). |
| Notices | in-memory ring, 200 lines | Start, finish, refusal, bell. Never durable state. |

State and stage in the job list are **derived**: `watchTaskGraph` for live tasks (the node's phase), `scanTasks` for history (the terminal record's outcome plus the immutable input). No derived field is stored.

### 6.1 Attention conditions (exhaustive)

| # | Condition | Source |
|---|---|---|
| 1 | A live job task is `sleeping` on the `espec.spec-decision` signal | `harness.watchTaskGraph` node status `sleeping` + `signals` keys |
| 2 | A job is in `needs_human` | job task checkpoint doc (`needsHumanReason`) |
| 3 | A job's latest `Proof.verdict` is `failed_assertion` or `inconclusive` and the job is not `promoted` | durable `Proof` record |

This table **is** the definition of attention. Anything not in it is not attention. No "new job" ping, no "job completed" ping — those are notices. Condition 1 needs the live task graph; conditions 2 and 3 are durable records.

### 6.2 Notification

| Rule | Statement |
|---|---|
| Bell | Write `\x07` to the terminal when attention transitions from empty to non-empty (and when a *new* item joins a non-empty set). There is no other notification channel. |
| Debounce | Bell at most once per `(jobId, state, stageTaskId)` transition, tracked **in memory only**. |
| Persistent state | None. Reopening the app may re-bell about work you already saw. That is intended, not a bug: the alternative is a stored "notified" fact, which §11 forbids. |
| Explicit non-feature | No notifications while the app is closed (§4). No notification command, no desktop notifications, no webhooks, no email, no Slack. |

This removes the design's only non-deterministic external effect: a bell writes a terminal byte and changes no durable fact, so it needs no crash window (§16.6).

The render coalescing floor (250 ms) is a **code constant**, not config: watches may fire faster; the view renders at most once per interval. It is not a poll interval and there is no knob.

## 7. The planning view

A planning conversation is where a plan gets written; it holds no authority. `/start` from the plan view carries the plan/start human gate.

| Aspect | Behavior |
|---|---|
| Conversation | Ownerless conversation created in one commit, kind label `espec.plan-<seq>`, with a conversation-scoped doc `espec.plan-draft` = `{ goal, source: "goal" \| "file", sourcePath?, planId? }`. The draft doc is a pi-durable document, not a domain record. |
| Seed | The goal string as the first `pi.user` entry, or the contents of the markdown file path (read by host code, size-capped at 256 KiB, `PLAN_SEED_TOO_LARGE` beyond). |
| `/commit plan` | Writes the `Plan` record only (new `planId` on first commit, `rev` incremented on later commits) into the `espec.plan` doc family. No file is written: the record is authority and the markdown render is an on-demand `espec export plan` (§14.1). |
| Review | The plan view reads the record. When a file is wanted for `git diff --no-index`, an editor, or a human who does not want to open the app, `espec export plan <planId> [--rev N]` renders `.espec/export/plan/<planId>/plan.md` from the record. The render is evidence, regenerable, and never read back by the loop. |
| Provenance | `Plan.sourceConversationId` records the planning conversation, so later review can point back to how the plan was written. |
| Plan approval | **`/start <planId> [--rev N]` is the plan approval.** The human reading the plan and typing `/start` is the gate; the job task's immutable input `{ planId, rev, baselineOid }` is created in one commit, and pi-durable task input cannot be rewritten, so the approval binds to that `(planId, rev)` for the life of the job. There is no separate approval record and no plan-approval signal. |
| No authority | The planning conversation has no approve/promote/abort tool and no writing tool for `Proof` or `promote.*`. It produces a `Plan` and nothing else; `/start` and `/commit plan` are host-side slash handlers, not model tools. |

A plan revision is an immutable durable record: `rev` is the approval subject, so no content hash is needed and none is stored.

The three human gates — plan/start (§7), spec (the typed `capturedOid` prefix, §2.1, §16.4), promote (§15) — are the product. They are not reducible to one, not delegable to a model, and not on a timer.

## 8. Deferred (post-MVP): the Main assistant

There is no `espec chat` in the MVP. The earlier design's lean read-only assistant (a persona, five READ tools, three ACT tools, a cheap-model + compaction config, and a hotkey) is deleted along with the code it implied.

What an operator asks it is already answered:

| Question | Answered by |
|---|---|
| "What is the status?" | the dashboard (§6), live, from the task graph and durable records |
| "Show me what happened." | `espec log <job>` |
| "Give me the proof as a file." | `espec export <jobId>` |

Main is a pure client of the loop, so it returns later as a read-only assistant over the same three sources, with no write path and no approval of its own. Until then it is out of scope (§20), and no config, prompt, tool registry, or hotkey for it exists.

## 9. The slot

One job at a time. The slot count is **1** and is not configurable: no `slots` knob, no priorities, no reservations, no admission logic, no queue, no preemption.

| Rule | Statement |
|---|---|
| Admission | `/start` checks the slot: if a job task is live (non-terminal), it refuses with `SLOT_BUSY` and writes nothing. There is nothing to join, so nothing is queued. |
| Handoff | When a job task goes terminal, that same commit is the one that frees the slot; the next `/start` succeeds immediately afterwards. No dispatch task, no wake signal, no `waiting` phase, no 2 s safety net. |
| Occupant | The slot holds at most one non-terminal `espec.feature-job`. It is found with `scanTasks({ kind: "espec.feature-job" })` filtered to non-terminal records. |
| Close and resume | App close changes nothing about the slot: the job task is non-terminal and `pending`, and it resumes on open (`resume()`, §16.4). Jobs do not run while the app is closed. |

The queue machinery that used to sit here — a queue document, a long-lived dispatch task, dispatch/await phases, signal sequence counters, depth and duplicate-entry refusals — is deleted. It existed to serialize admission that a single in-app `/start` gate already serializes, and it re-introduced signal-delivery and crash-window surface for no user-visible gain.

## 10. Domain model

Four durable shapes: three record types (`Plan`, `Attempt`, `Proof` with `CheckRecord`), the job checkpoint doc, plus one derived view (`Attention`). IDs are plain strings; only `job_`, `plan_`, and `proof_` IDs carry a prefix. Task IDs are pi-durable's own. No branded ULID codec machinery in the MVP.

### A-MVP-1 — `Plan`

```ts
interface Plan {
  planId: string;       // "plan_" + opaque suffix
  rev: number;          // 1-based; the approval subject, with planId
  goal: string;
  body: string;         // markdown
  sourceConversationId: string; // the ownerless planning conversation (§7)
  createdAt: string;    // ISO 8601
}
```

`sourceConversationId` is required, not optional: there is no data migration, and a project starts initialized. Revisions are immutable durable records; approval binds to `(planId, rev)`, so no content hash is needed or stored.

### A-MVP-2 — `Attempt`

```ts
interface Attempt {
  taskId: string;        // pi-durable stage task id; this IS the attempt identity
  jobId: string;
  stage: "red" | "green";
  baselineOid: string;
  dir: string;
  note?: string;         // operator feedback from `/retry --note`; this attempt only
  capturedOid?: string;
  specCommitOid?: string; // RED only: the captured commit the human approved
  redChecks?: CheckRecord[]; // RED only: checks.red results in configured order; never an input to Proof (A-MVP-11)
}
```

A retry creates a new stage task, so the new `taskId` is the new attempt identity; a task never re-runs under the same id. There is no `attempt` counter: the attempt count is `scanTasks({ kind: "espec.red" | "espec.green" })` filtered to this job, compared against `limits.maxAttempts` (§16.3). `note` is the operator's feedback for this attempt only: it is passed to the stage agent as prompt input and is never an input to capture or `Proof`. The GREEN attempt does not carry an approval of its own: it reads the approved commit from the approved RED attempt's `specCommitOid`. `redChecks` exists only on the RED attempt and records `checks.red` outcomes for the report (A-MVP-11, A-MVP-12); it is never an input to `Proof`.

### A-MVP-3 — `Proof` and `CheckRecord`

```ts
interface CheckRecord {
  argv: string[];
  exitCode: number;
  logPath: string;
  logBytes: number;     // size after flush; > 0 is required for a pass
}

type ProofVerdict = "passed" | "failed_assertion" | "inconclusive" | "cancelled";

interface Proof {
  proofId: string;       // "proof_" + opaque suffix
  jobId: string;
  specCommitOid: string; // the approved RED capture this proof verified against
  candidateOid: string;
  baselineOid: string;   // target tip the candidate was built on
  checks: CheckRecord[];
  verdict: ProofVerdict;
  startedAt: string;
  finishedAt: string;
}
```

A proof with zero checks is invalid. `verdict: "passed"` requires every check to have `exitCode === 0` and `logBytes > 0`, and requires the PROVE directory's spec bytes to hash-match `specCommitOid` both before and after the checks ran (A-MVP-10, §13). `proofId`, `jobId`, `specCommitOid` and `baselineOid` are written by the same host function that writes the proof; no caller supplies them.

There is no config hash. `checks[].argv` records the config's entire execution effect verbatim, so a later `espec.json` edit cannot rewrite a recorded proof and cannot invalidate one either.

### A-MVP-4 — `JobCheckpoint`

```ts
interface JobCheckpoint {
  jobId: string;         // "job_" + opaque suffix
  planId: string;
  rev: number;
  baselineOid: string;
  attempts: Attempt[];   // keyed by taskId; capturedOid per attempt
  needsHumanReason?: string;
  note?: string;         // last operator note, for the detail pane
  createdAt: string;
  updatedAt: string;
}
```

The checkpoint carries **only the non-derivable domain fields**. State, stage, and attempt count are not here: they are the job task's phase (§2.2), read from the task graph while live and from the terminal record afterwards. The checkpoint lives in a task-scoped document `espec.job-checkpoint` owned by the job task.

`JobCheckpoint` is written only by the job workflow, and only before each external effect (materialize, spawn an agent, capture, run checks, move a ref). That commit is the **intent record**; the effect is attempted after it, and a crash between commit and effect is reconciled by the normal postcondition rule — the next workflow phase on resume re-derives the effect from the immutable input and the checkpoint, compares it with the world, and commits the outcome. There is one copy of this bookkeeping, not a second domain mirror beside it.

The phase machine is the whole state machine:

| From | Trigger | To | Write | Effect |
|---|---|---|---|---|
| `created` | job task starts (`/start` made the input) | `red_running` | `Attempt` (RED) | Materialize RED dir; create `espec.red` task |
| `red_running` | RED task terminal; capture OK; every `checks.red` command exit 0 with a non-empty log | `red_awaiting_approval` | `capturedOid` + `redChecks` on the attempt | None; agent already stopped. Print the OID in full; render the RED report (A-MVP-12) |
| `red_running` | capture/symlink/absence error | `needs_human` | `needsHumanReason` | Retain dir; no commit |
| `red_running` | a `checks.red` command exits nonzero, or exits 0 with an empty log | `needs_human` | `needsHumanReason` (`CHECK_FAILED` \| `CHECK_INCONCLUSIVE`), `redChecks` on the attempt | Retain the RED dir and check logs; no approval offered |
| `red_awaiting_approval` | `/approve spec <prefix>` matches `capturedOid` | `green_running` | GREEN `Attempt` | Materialize GREEN minus specs from `specCommitOid`; create `espec.green` task |
| `red_awaiting_approval` | prefix mismatch | `red_awaiting_approval` | nothing | Typed refusal `INVALID_PREFIX`, no write |
| `red_awaiting_approval` | `/retry red [--note]` | `red_running` | new `taskId`, `note?` | New RED dir from the same baseline |
| `green_running` | GREEN task terminal; capture OK | `proving` | `candidateOid` | Fresh PROVE dir; create `espec.prove` task |
| `green_running` | capture error | `needs_human` | `needsHumanReason` | Retain dir; no commit |
| `proving` | All checks exit 0, logs non-empty, spec bytes verify | `proved` | `Proof` | None; record only |
| `proving` | Any check nonzero / empty log / spec verify mismatch | `needs_human` | `needsHumanReason` | Retain logs; no promotion |
| `proved` | `/promote` CAS OK | `promoted` | terminal outcome `promoted` | `git update-ref` |
| `proved` | `/retry green [--note]` | `green_running` | new `taskId`, `note?` | New GREEN dir; old proof retained |
| any live | `/abort` | `cancelled` | terminal outcome `cancelled` | Abort owned tasks; retain workspaces |
| any live | Unrecoverable internal error | `needs_human` | `needsHumanReason` | Stop; no fallback |

### `Attention` — derived, never stored

A view value computed from: (1) live task graph nodes that are `sleeping` on the `espec.spec-decision` key; (2) `JobCheckpoint.needsHumanReason` on a non-terminal job; (3) latest `Proof.verdict` in `{failed_assertion, inconclusive}` on a non-promoted job. Derivation inputs are all durable or live; nothing about attention is written.

### Storage and lifetime

| Record | Storage | Lifetime |
|---|---|---|
| `Plan` | session doc family `espec.plan` | project lifetime |
| `JobCheckpoint` | task-scoped doc `espec.job-checkpoint` on the job task | job lifetime; **the task document retires at terminal** |
| `Attempt` | inside `JobCheckpoint` | job lifetime |
| `Proof` | **session doc family `espec.proof`, keyed by `proofId`** | project lifetime |
| check logs | `.espec/jobs/<jobId>/...`, referenced by `CheckRecord.logPath` | until manually deleted; never authority |

**Pitfall, stated once.** Task documents retire when the task goes terminal; terminal task *records* stay queryable via `scanTasks`. So a `Proof` must live in a session-scoped doc family, not in the job task's doc: embedding it there would delete every proof the moment a job finished, exactly when it becomes promotable. The same reasoning applies to anything the dashboard must show for a finished job — hence the derived history rows in §6, built from the terminal record plus its immutable input.

**Explicit non-goals for types:** no config migration framework (unknown fields are rejected), no audit envelope taxonomy, no projections, no outbox.

**Rule: no new stored record types.** A new need gets its own written decision first.

## 11. Storage: `.espec/` vs SQLite

| Fact | Lives in | Notes |
|---|---|---|
| Conversations, transcripts, tasks, signals | SQLite (`espec.*` conversations and tasks) | Owned by pi-durable. Never mirrored. |
| `Plan` revs, `Proof` records, `JobCheckpoint` | SQLite durable docs | Authority. |
| SQLite file | `.espec/state.sqlite` | Single durable store. |
| Stage work trees | `.espec/work/<jobId>/<taskId>/` | Disposable; regenerable from `baselineOid` plus the agent's run. |
| Stage and proof check logs | `.espec/jobs/<jobId>/...` | Referenced by `CheckRecord.logPath`. Too large for SQLite; not authority. |
| Derived export bundles | `.espec/export/<jobId>/proof.json` + copied logs, `.espec/export/plan/<planId>/plan.md` | Written by `espec export` only; regenerable at any time (§14.1). |
| Session lock directory | `.espec/state.sqlite.lock/` | Atomic `mkdir` lock with a heartbeat (§4.3). Ephemeral: reclaimed after `stale` on any abnormal exit. |
| Diagnostic lock metadata | `.espec/app.lock` | `{ pid, startedAt, version }`, rendered in the `ESPEC_RUNNING` message only. Ephemeral, never authority (§4.3). |
| `espec.json`, `prompts/` | Repo root, tracked | Not under `.espec/`. |

Rules:

1. **No second truth.** The durable `Proof` record is the **only** authority for a verdict. There is no proof file at prove time and the loop never reads one back: `.espec/export/<jobId>/` is a rendering, deletable at any time, with no hash cross-check because there is nothing to cross-check. `promote` reads the record and nothing else.
2. **No caches, no UI prefs, no mirrored status in `.espec/`.** Deleting everything under `.espec/` except `state.sqlite` loses logs, workspaces and exports — never a resumable or promotable fact. The loop writes no plan file: no stage and no slash command writes one, and the only plan artifact is the derived render under `.espec/export/`.
3. `.gitignore` contains `.espec/` as a single line. `espec.json` and `prompts/` stay tracked. `espec init` appends that line if missing and never rewrites other entries.

## 12. Configuration

One file: `espec.json`, `version: 1`. This is the complete schema in one example:

```json
{
  "version": 1,
  "spec": {
    "paths": ["spec/", "features/"]
  },
  "agents": {
    "red": { "prompt": "prompts/red.md" },
    "green": { "prompt": "prompts/green.md" },
    "plan": { "prompt": "prompts/plan.md", "model": "anthropic/claude-sonnet-4-5" },
    "model": "anthropic/claude-sonnet-4-5"
  },
  "checks": {
    "red": [
      ["pnpm", "typecheck"],
      ["pnpm", "test:red"]
    ],
    "prove": [
      ["pnpm", "install", "--frozen-lockfile"],
      ["pnpm", "test"],
      ["pnpm", "build"]
    ]
  },
  "ignore": [".espec", "dist", "coverage"],
  "promote": {
    "branch": "main"
  },
  "limits": {
    "maxAttempts": 3
  }
}
```

Rules:

| Rule | Statement |
|---|---|
| Version | Unknown versions are rejected at load time (`CONFIG_VERSION`). There is no migration framework; a config change is a new file plus an explicit edit. |
| Unknown fields | Rejected (`CONFIG_UNKNOWN_FIELD`). The known set is exactly the keys above. |
| Argv arrays only | No shell strings, no `sh -c`, no interpolation. Each element is passed as one argument. `checks.*` takes argv arrays only; a string is `CONFIG_ARGV_ARRAY`. |
| cwd | The stage directory. `checks.red` runs in the RED dir; `checks.prove` runs in the PROVE dir. There is no project-root override. |
| Env | Inherited with an explicit allowlist: `PATH`, `HOME`, `TMPDIR`, `LANG`, plus names listed in config; nothing else crosses into a check. |
| Logs | Each check gets its own log file. Path is recorded in the check's `CheckRecord.logPath`; `logBytes` is its size after flush. |
| Exit codes | Nonzero exit fails the stage. No retries inside a check, no ignore flag. No skip/allow-failure flag: a check that cannot run is a failed check, not a pass. `checks.red` uses the same rule with inverted meaning, stated below. |
| `checks.red` | **Exit 0 means RED is right; nonzero means RED is wrong.** The list runs in order after capture, in the RED dir: `typecheck` proves the tree is well formed, and `test:red` is a **project-authored script** that exits 0 iff the agreed spec tests fail *as assertions* — the feature is missing — and nothing crashes, fails to collect, or passes. A test that accidentally passes, a compile/collection error, a crash, or a timeout is a nonzero exit and therefore `CHECK_FAILED`. The harness stays framework-blind, exactly as for `checks.prove`: it spawns argv, records the exit code and log bytes, and parses nothing. The "right reason" semantics live in the project's own script, not in the harness. The silence rule applies: exit 0 with an empty log is `CHECK_INCONCLUSIVE`, not a pass. |
| `checks.red` is not proof input | RED check results are stored on the attempt (`redChecks`) and gate whether approval is offered; they are never an input to `Proof`, never read by PROVE, and never affect a verdict (A-MVP-11). |
| No `configHash` | The proof records `checks[].argv` verbatim, which captures the config's entire execution effect; a later config edit cannot rewrite a recorded proof. There is no hash to compute, exempt `ui.*` from, or match at promotion. |
| `limits.maxAttempts` | Bounds RED and GREEN retries per job by counting terminal stage tasks; exceeding it transitions to `needs_human` with `MAX_ATTEMPTS`, never to an implicit pass. |
| No `slots` knob | Slot count is 1 and not configurable. The absence is deliberate; adding it creates a parallelism question this loop cannot answer. |
| No `promote.remote` | The MVP never pushes. Pushing is a documented manual follow-up (§15.2); a remote field would be dead config. |
| No `ui` section | The bell is unconditional and the 250 ms render floor is a code constant (§6.2). |
| `config.ignore`, `config.spec.paths` | Trusted config, never model-supplied. Read by host code from `espec.json`; no agent tool can modify them for a run. |

## 13. Workspaces, materialization, and capture

### A-MVP-5 — Both stages use plain materialized directories, not git worktrees

A plain directory has no `.git`, so git history containing spec blobs is unreachable by the agent. This is simpler *and* stronger than sparse checkout, and it removes the need for mount plans, sparse rules, `.git` pointer removal, and worktree index trust. The host keeps the real repository; the stage directory is an export.

**Baseline.** `baselineOid` is the current target branch tip (`refs/heads/<promote.branch>`), resolved once at `/start` and re-resolved for each retry, recorded on the `Attempt`. Uncommitted host changes are never included. This makes RED/GREEN deterministic and independent of local dirty state.

**RED materialization.** Full tree, including spec paths and test paths:

```bash
git archive <baselineOid> | tar -x -C <redDir>
```

**GREEN materialization.** Same export, then delete configured spec paths:

```bash
git archive <baselineOid> | tar -x -C <greenDir>
for p in "${specPaths[@]}"; do rm -rf -- "<greenDir>/$p"; done
# assertion: every configured spec path must be absent
for p in "${specPaths[@]}"; do test ! -e "<greenDir>/$p" || exit 1; done
```

If a spec path cannot be removed, fail closed (`SPEC_ABSENT_CHECK_FAILED`). No `sudo`, no permissions trick, no `.gitignore` — absence is the boundary.

### A-MVP-6 — Host-only capture algorithm

Capture runs only after the stage agent is stopped. It never uses the agent's index and never moves a ref. Approximate size: 60 lines.

1. Require the stage process to be stopped; assert no writer is live in `dir`.
2. Walk `dir`, excluding `.git`, `.espec`, `node_modules`, and every path in `config.ignore`.
3. Detect symlinks (including symlinked parents); refuse the capture if any are found (`SYMLINK_REJECTED`).
4. Set `GIT_INDEX_FILE=<tmp>` and run `git read-tree <baselineOid>`.
5. For each actual file: `git hash-object -w -- <path>` (or `--stdin-paths` in batch) then `git update-index --add --cacheinfo 100644,<blob>,<path>`. For each baseline path that is now missing: `git update-index --force-remove -- <path>`.
6. `git write-tree` → `treeOid`.
7. `git commit-tree <treeOid> -p <baselineOid> -m <deterministic message containing jobId/taskId/stage>` → `capturedOid`.
8. Record `capturedOid` on the `Attempt`. For RED, that OID *is* the spec approval subject: once `checks.red` passes (A-MVP-11), the host prints it in full and renders the RED report (A-MVP-12).

Hard prohibitions: never `git add -A`, never the agent's index, never `git commit`, never move a ref. Capture is a pure function of `(dir, baselineOid, jobId, taskId, stage)`.

**Determinism note.** The commit message and parent are fixed by `(jobId, taskId, stage)`. Re-running capture after a crash yields the same OID. This is how the capture crash window is reconciled, with no journal: the host recomputes and compares, and only writes `capturedOid` when it matches.

### A-MVP-7 — PROVE materialization and spec verification

PROVE runs on a fresh directory, not the GREEN directory:

1. `git archive <candidateOid> | tar -x -C <proveDir>`.
2. For each configured spec path, overwrite from the approved revision: `git archive <specCommitOid> -- <specPath> | tar -x -C <proveDir>`.
3. Verify **before** the checks: `specFilesMatchCommit(proveDir, specCommitOid, specPaths)`.
4. Run `checks.prove` in order, each with its own log file.
5. Verify **after** the checks; a change invalidates the run even if every check exited 0 — this catches a check that mutated spec files.
6. Write `Proof` only if both verifications held and every check exited 0.

`specFilesMatchCommit` is a **verification function, not a stored field**:

1. For every configured spec path, run `git ls-tree -r <specCommitOid> -- <specPath>`; collect `(path, blobOid)` pairs.
2. The PROVE directory must contain exactly those paths under the same spec paths, no more and no fewer.
3. For each pair, `git hash-object -- <proveDir>/<path>` must equal `blobOid`.

Mismatch → `SPEC_HASH_MISMATCH` (step 3) or `verdict: "inconclusive"` (step 5). Empty spec set → `EMPTY_SPEC` error, not a vacuous pass. A spec path that matches no tree entry in the approved commit is an error, not a skipped row.

## 14. PROVE

PROVE is the only stage that produces authority. It is also the smallest: no agent, no prompt, no conversation.

### A-MVP-8 — PROVE is host code, and the only writer of `Proof`

1. `espec.prove` is a host task. It launches no model and consumes no prompt file.
2. `Proof` has no constructor outside `src/job/prove.ts`. No agent-facing tool registry imports that module (I1).
3. No CLI verb authors a proof. PROVE is created only by the job workflow, after a successful GREEN capture.
4. A proof is written once per attempt. A re-run creates a new `proofId`; earlier proofs stay in the store and are individually exportable.

Field-level shape is defined once in §10 (A-MVP-3); this section defines authority and behavior only.

### A-MVP-9 — Checks are the project's own commands

1. A check is an argv array from `espec.json` (`checks.prove`), executed with `cwd` = the materialized PROVE directory.
2. The harness does not know what a test framework is. It does not parse output, does not detect passing tests, does not grep for `PASS`, and has no reporter integration.
3. Execution is `spawn(argv[0], argv.slice(1), { cwd, env, stdio: ["ignore", pipe, pipe] })`. No shell, no `sh -c`, no glob expansion by the harness.
4. Each check gets one log file, opened before spawn, flushed before exit is recorded. `CheckRecord.logPath` refers to that file and nothing else.
5. Checks run in configured order and stop at the first failure. A skipped check is not a passing check; a check is never re-run in a different environment and two runs are never compared.

### A-MVP-10 — A pass is three facts, not one

A check passes only when **all** of the following hold:

| # | Fact | Source of truth |
|---|---|---|
| 1 | `exitCode === 0` | process exit status |
| 2 | the check's log file is non-empty (`logBytes > 0`) | filesystem, after flush |
| 3 | the PROVE dir's spec files still hash-match `specCommitOid` when recomputed after the check | `git ls-tree` + `git hash-object` on the PROVE dir (A-MVP-7) |

A zero-exit check that produced no output is `inconclusive`, not a pass. The failure mode it guards is real: a command that exists but silently does nothing (`pnpm test` with no test files, a build script that short-circuits, a missing binary wrapper that exits 0). Silence is not evidence. The rule fails closed in every ambiguous case.

**RED checks are not a proof input.** `checks.red` (A-MVP-11) shares A-MVP-9's execution rules but is not part of PROVE: it writes no `Proof`, its results are never read by this stage, and it cannot make a verdict `passed`, `failed_assertion` or `inconclusive`. It only decides whether the spec approval is offered at all.

### A-MVP-11 — `checks.red` verifies the RED work fails for the right reason

A spec commit that does not fail for the intended reason approves nothing, so RED is verified before the human is asked to approve. After the RED agent is stopped and capture has committed (`capturedOid`), the host runs `config.checks.red` in the RED dir.

1. Execution is exactly the PROVE check rules (A-MVP-9): argv arrays, `spawn` with no shell, one log file per command opened before spawn and flushed before the exit is recorded, configured order, stop at the first failure, the same env allowlist. The harness parses nothing.
2. Exit codes are inverted by contract: **exit 0 = the RED work is right; nonzero = the RED work is wrong** — tests passing that should fail, a collection or compile error, a crash, a timeout. `typecheck` proves the tree is well formed; `test:red` is a project-authored script that decides the "right reason" question. The harness knows exit codes and log bytes, nothing else — the same framework-blindness as `checks.prove`.
3. `exitCode === 0` with an empty log (`logBytes === 0`) is `CHECK_INCONCLUSIVE`, not a pass: the silence rule of A-MVP-10 applies to RED unchanged.
4. Results are recorded as `redChecks` on the RED `Attempt`, in configured order, each with `argv`, `exitCode`, `logPath` and `logBytes`; the log files live under `.espec/jobs/<jobId>/` like every other check log.
5. All commands exit 0 with non-empty logs → commit `red_awaiting_approval`, print the OID in full, render the RED report (A-MVP-12), and sleep on the spec-decision signal. Any nonzero → `needs_human` with `CHECK_FAILED`; any silent zero → `needs_human` with `CHECK_INCONCLUSIVE`. In both failure cases the dir, the captured commit and the logs are retained and **no approval is offered**: fail closed.
6. `checks.red` results are **not an input to `Proof`** and are never read by PROVE; they gate approval availability only. The approval subject is unchanged: `capturedOid`, recorded as `specCommitOid` when the approval commits.

### A-MVP-12 — The RED report

The RED report is a **render**, not a record: it is computed on demand from durable facts plus git, shown in the selected-job detail pane while the job is at `red_awaiting_approval`, and printed by `espec log <job>`. It is derivable at any time from the checkpoint, the attempt, the `Plan` record, the check logs and the captured commit; nothing in it is written to disk, and no stage reads it back.

Contents, in order — these bind exactly:

1. **Plan binding.** `planId`, `rev` and `goal`, read from the `Plan` record the job's immutable input names.
2. **Approval subject.** The pending attempt's `capturedOid` in full, on its own line — the exact OID the operator will type, recorded as `specCommitOid` when the approval commits.
3. **Changed paths.** `git diff-tree --no-commit-id --name-status -r <capturedOid>` — the paths the captured commit changes against `baselineOid`, in path order. Each path is marked `spec` when it is under a `config.spec.paths` entry, otherwise `other`. Every `other` path is listed as-is; the operator judges it.
4. **Scenario headings.** For each changed path marked `spec`, every line matching `^#{1,6} ` is printed verbatim, in file order, under that path. Heading extraction only: no test-framework parsing, no title normalization, no de-duplication, no sorting. A file with no matching line prints `(no headings)`. This rule is mechanical, so it is testable against the captured commit's actual bytes.
5. **Per-check results.** For each `redChecks` entry, in configured order: `argv`, `exitCode`, and the log tail — the last 60 lines of `logPath`, with `truncated: true` when the log has more lines than that.
6. **Provenance.** One line: the diff and headings are computed by host code from the captured commit (host-only capture, I4), so every fact in the report is agent-independent; the operator compares the scenario list against the plan's agreed scenarios, then types `/approve spec <prefix>`.

### 14.1 `espec export` — durable records rendered on demand

There is no proof file at prove time and no plan file at commit time. The durable `Proof` record and the `Plan` rev are authority; `espec export` renders them.

1. Open the Harness with `{ readOnly: true }` (§4.3) — this works while the app is open or closed.
2. Read the `Proof` record (latest for the job, or the named `proofId`; unknown → `PROOF_NOT_FOUND`).
3. Write `.espec/export/<jobId>/proof.json`, pretty-printed, plus a copy of each log file the record references, named by its basename and rendered into the bundle's `logPath` as that bundle-relative name.
4. Print the bundle path. Write nothing else, ever.

The bundle is derivable at any time from the record, is deleted by `rm -rf .espec/export`, and is **never read back** by the loop, by `promote`, or by the dashboard. No hash in it is compared to anything.

**Plan render.** `espec export plan <planId> [--rev N]` renders a `Plan` revision the same way:

1. Open the Harness with `{ readOnly: true }` (§4.3) — app open or closed.
2. Read the `Plan` record for `(planId, rev)`; `rev` defaults to the latest committed revision. Unknown `planId` or `rev` → `PLAN_NOT_FOUND`.
3. Write `.espec/export/plan/<planId>/plan.md` containing the record's `body` verbatim.
4. Print the render path. Write nothing else, ever.

The plan render is regenerable at any time from the `Plan` record, is deleted by `rm -rf .espec/export`, and is **never read back** by the loop, by `/start`, or by the plan view — the plan view always reads the record. Deleting it loses nothing.

```json
{
  "proofId": "proof_7f3c1a2e9b04",
  "jobId": "job_01HX9K2M4Q",
  "specCommitOid": "9e0b7a2f58436d1e0c9b8a7f6e5d4c3b2a19c8f0",
  "candidateOid": "c41d9e0b7a2f58436d1e0c9b8a7f6e5d4c3b2a19",
  "baselineOid": "9f2c4d1e8a7b3c5d6e0f1a2b3c4d5e6f7a8b9c0d",
  "verdict": "passed",
  "checks": [
    {
      "argv": ["pnpm", "install", "--frozen-lockfile"],
      "exitCode": 0,
      "logPath": "00-install.log",
      "logBytes": 21477
    },
    {
      "argv": ["pnpm", "test"],
      "exitCode": 0,
      "logPath": "01-test.log",
      "logBytes": 918442
    },
    {
      "argv": ["pnpm", "build"],
      "exitCode": 0,
      "logPath": "02-build.log",
      "logBytes": 12083
    }
  ],
  "startedAt": "2025-06-11T14:02:07.412Z",
  "finishedAt": "2025-06-11T14:05:33.918Z"
}
```

`logBytes` is in the record because rule A-MVP-10 row 2 is otherwise unenforceable after the fact.

### 14.2 Verdict table

| `verdict` | Condition | Leads to `proved`? |
|---|---|---|
| `passed` | Every check exit 0, every log non-empty, spec bytes verify before and after. | yes |
| `failed_assertion` | Any check exited nonzero. | no |
| `inconclusive` | A check exited 0 with an empty log; spec files changed between the two verifications; the spec bytes did not match the approved commit; PROVE exceeded its wall-clock timeout. | no |
| `cancelled` | `/abort` arrived while `proving`. | no |

Only `passed` may transition the job task to `proved`. Only `proved` may be promoted. `promote` reads `verdict` from the durable record and refuses anything else (`PROOF_NOT_PASSED`), because a stale human memory of "it passed" is not a proof.

### 14.3 Retry

No check is ever retried automatically. Not on a transient failure, not on a lock contention, not after a sleep. A retry is a human action that creates a new attempt: new stage task (`taskId`), new materialized directory, new PROVE run, new `proofId`. The old proof stays in the store and stays queryable through `espec log`, `espec status` and `espec export`. Attempts are add-only.

## 15. Promotion

`/promote <proofId>` is the only action that moves a ref, and it is idempotent-unsafe by design: it either performs one compare-and-swap or it does nothing.

### 15.1 Prerequisites, in order

Checked in this order; the first failure stops the command with its own error code and no writes.

1. `proof.verdict === "passed"`.
2. The owning job is `proved`.
3. The attempt's `capturedOid` equals `proof.candidateOid`.

Then the CAS. Nothing else is checked, because nothing else can be true: capture commits with `-p <baselineOid>`, so the candidate's parent **is** `proof.baselineOid`. `git update-ref <ref> <candidateOid> <baselineOid>` therefore succeeds only when the ref is still at the baseline, and when it succeeds the move is fast-forward by construction. There is no stale-target check, no `merge-base --is-ancestor` check, no clean-checkout check, and no typed OID confirmation: `/promote <proofId>` is already explicit, editor-intercepted, and prerequisite-checked.

### 15.2 Mechanism

```bash
git update-ref refs/heads/<promote.branch> <candidateOid> <proof.baselineOid>
```

One command, one atomic compare-and-swap. No merge, no rebase, no checkout, no index touch, no `git push` in the MVP. If the ref no longer matches `proof.baselineOid`, git itself refuses and the ref is untouched; the host maps that refusal to one code, `PROMOTE_STALE`, and shows git's own message. A dirty working tree is not an obstacle — a ref move touches no file — so the operator simply finds their checkout behind afterwards and can pull.

On success the job task commits its terminal outcome `promoted`. A crash after the CAS is reconciled on resume by postcondition: the ref already equals the candidate, so the same outcome is committed and the CAS is not re-run. Pushing is a documented manual follow-up: the operator reviews `git log <target>~1..<target>` and pushes with their own tooling.

### 15.3 Refusals

| Refusal | Error code | Condition | Refs |
|---|---|---|---|
| Proof not passed | `PROOF_NOT_PASSED` | `verdict !== "passed"`; job is not `proved`. | untouched |
| Mismatched candidate | `PROMOTE_CANDIDATE_MISMATCH` | Attempt `capturedOid` ≠ `proof.candidateOid`. | untouched |
| Stale target | `PROMOTE_STALE` | The ref no longer equals `proof.baselineOid`; git's CAS refused, message shown verbatim. | untouched |
| Already promoted | `PROMOTE_ALREADY_DONE` | The job is already `promoted`; the ref already points at the candidate. | untouched |

Every refusal is a distinct code, exits non-zero, and writes nothing. A refusal is not a state transition: the job remains `proved` and can be re-inspected, re-proved (new attempt) or abandoned.

## 16. Failure, retry, crash windows and ops

### 16.1 Failure taxonomy

| Failure | State entered | Who resolves | What is retained |
|---|---|---|---|
| Agent or model failure (task error, model refuses, tool loop dies) | `needs_human` | human: `/retry red\|green` | attempt directory, task transcript, partial files |
| RED verification failed — `CHECK_FAILED` (`checks.red` exited nonzero) | `needs_human` | human: `/retry red --note "<what to change>"` | RED dir, captured commit, check logs, `redChecks` on the attempt |
| RED verification inconclusive — `CHECK_INCONCLUSIVE` (`checks.red` exited 0 with an empty log) | `needs_human` | human: `/retry red --note "<what to change>"` | RED dir, captured commit, check logs, `redChecks` on the attempt |
| Failed or inconclusive PROVE check | `needs_human` | human: `/retry green` (new attempt) or `/abort` | check logs, attempt directory, the proof record and its verdict |
| Spec bytes changed or unverifiable in PROVE | `needs_human` | human: `/retry green` | logs, `verdict: "inconclusive"` |
| Capture failure (symlink, absent-check, git error) | `needs_human` | human: inspect dir, `/retry <stage>` | attempt directory untouched, no commit created |
| Spec-approval prefix does not match | none (still `red_awaiting_approval`) | human: retype the OID prefix | nothing written; typed refusal `INVALID_PREFIX` |
| Infrastructure or process loss (SIGKILL, host crash, terminal closed) | unchanged — last committed phase | reopening the app resumes | SQLite, log files, attempt directories |

`needs_human` is an outcome, not an error. The job stays durable and inspectable: `espec status` prints the reason, `espec log <job>` prints the stage logs. The only exits are `/retry <stage>` and `/abort`.

### 16.2 `needs_human` on the dashboard

The dashboard prints the reason verbatim plus the resolving command.

| Reason | Dashboard line | Resolve with |
|---|---|---|
| `AGENT_FAILED` | `red agent failed: <one-line detail>` | `/retry red --note "<what to change>"` |
| `CHECK_FAILED` | `red check 2 exit 1: RED is not failing for the right reason` | `/retry red --note "<what to change>"` |
| `CHECK_INCONCLUSIVE` (RED) | `red inconclusive: check 2 exit 0, empty log` | `/retry red --note "<what to change>"` |
| `PROOF_FAILED` | `proof failed: check 2 exit 1 - see /log` | `/retry green` or `/abort` |
| `CHECK_INCONCLUSIVE` (PROVE) | `proof inconclusive: check 2 exit 0, empty log` | `/retry green` (new attempt) |
| `SPEC_HASH_MISMATCH` | `spec files changed during checks` | `/retry green` after inspecting the logs |
| `CAPTURE_FAILED` | `capture failed: <code> (dir retained)` | `/retry <stage>` after inspecting `.espec/work/...` |
| `SYMLINK_REJECTED` / `SPEC_ABSENT_CHECK_FAILED` | `capture refused: <code>` | `/retry <stage>`, fix the repo |
| `MAX_ATTEMPTS` | `attempt limit 3 reached` | edit `espec.json` (deliberate speed bump) |

Each of these reasons must render with its resolving command (M2.1 for the RED rows, M3.2 for the rest). A wrong spec prefix is not in this table: it is a typed refusal at the prompt and changes no state.

### 16.3 Retry rules

- A retry creates a new stage task, so its `taskId` is the new attempt identity, and re-resolves `baselineOid` from the target branch at retry time.
- A retry materializes a **new** directory. The previous attempt directory is never reused and never deleted.
- Attempt commits are retained. Nothing is garbage-collected and no ref is moved.
- When the count of terminal stage tasks for the job exceeds `limits.maxAttempts`, the job enters `needs_human` with reason `MAX_ATTEMPTS`. Retrying past the limit requires editing config, which is a deliberate speed bump.
- A retry may carry an optional `--note`. It is stored on the new `Attempt` (and copied to `JobCheckpoint.note` for the detail pane), shown by `espec status --json` and printed as a header by `espec log`, and injected into that stage agent's prompt as a delimited operator-feedback section. It is advisory input to the agent only: it is not an approval, does not change the approval subject, is not an input to capture or `Proof`, and cannot skip the approval gate. A whitespace-only `--note` is rejected (`EMPTY_NOTE`).

### 16.4 Restart semantics

**Restart.** On app open, `resume()` runs any non-terminal job task. The workflow calls `tx.scanTasks({ kind: "espec.feature-job" })` and resumes from the last committed phase. If a stage task is already terminal for the current attempt, its result is adopted rather than re-executed. If the process died while `checks.red` was running, the captured commit is already durable: resume re-runs the checks against that same commit and dir and adopts the result (checks are a pure function of the dir plus its argv, as far as the harness is concerned). A new attempt requires a new stage task; a terminal task is never revived.

**Spec approval is one signal, nothing to adopt.** The job task sleeps on `tx.signal(jobTaskId, SpecDecision, attemptId, { specCommitOid })`, where the payload's `attemptId` is the RED stage's `taskId` (A-MVP-2) — a durable fact committed atomically with the wake. The `/approve spec <prefix>` controller command issues that signal; the signal commit **is** the approval. A retry creates a new stage task, so the signal key (the attempt id) is fresh and pi-durable's single-use-key rule is satisfied without a sequence counter. Because there is nothing written before the signal, there is nothing that can get out of sync: after a crash the job is either still sleeping (approval never committed) or awake in `green_running` (approval committed with the wake). No adoption scan exists because no orphan record can exist.

**Signals are unauthenticated by themselves.** Anyone who can submit can signal a task. The host, not the signal, authenticates the human: `src/app/slash.ts` is called from the editor's submit callback, which returns before `session.prompt()` for `/approve spec`, and compares the typed prefix to the pending attempt's `capturedOid` (I8); there is no other path that submits user text to a model. The signal is the transport for a decision the host already validated, not the authority itself.

### 16.5 App killed mid-run

| Situation | After reopen |
|---|---|
| Job running, agent mid-turn | Task is `pending`; `resume()` runs it from the last checkpoint. The stage reruns; the killed attempt never captured (window 1). |
| Job sleeping on the spec-decision signal | Still `sleeping`; the dashboard shows attention #1; the approval either committed with the wake or never happened (§16.4). |
| Job running `checks.red` | The captured commit is already durable; resume re-runs the checks from the same RED dir and adopts the result. |
| Capture or promotion in flight | Deterministic recompute and compare (window 2). Promotion is one CAS: either already applied or applied again. |
| Slot busy with a live job | Unchanged; the job task resumes and the slot is not double-filled. A new `/start` refuses `SLOT_BUSY`. |
| Repeated crashes | pi-durable counts restarts per task; at `settings.restartLimit` (default 5) the task ends `faulted`/`interrupted` and reaches `onReport`. The job shows `needs_human` with that reason. |
| Bell debounce | **Lost**, because it is in memory (§6.2). The app may re-bell once. Intended. |

**A stale or read-only dashboard is not a case.** Exactly one process owns the Harness, and the dashboard renders from that process's live watches. The only read-only views are `espec status`, `espec log` and `espec export`, which are one-shot commands, not dashboards. If `espec status` runs while the app is open it prints a snapshot as of open and says so; it never claims to be live. There is no multi-client dashboard, no socket, and no RPC.

### 16.6 The two crash windows we test

| # | Window | Why it is safe | Test |
|---|---|---|---|
| 1 | Process killed while the model is running | No external effect yet. The task is incomplete; durable state still says `<stage>_running` for the same attempt. Resume re-launches the same attempt; the killed attempt never captured. | `tests/crash/agent-kill.test.ts` |
| 2 | Process killed during capture or promotion | Both are deterministic and idempotent. Capture is a pure function of `(dir, baselineOid, jobId, taskId, stage)`: same tree + parent + message ⇒ same commit OID, so resume recomputes and compares instead of reading a journal. Promotion is one `update-ref` CAS, so resume either finds the ref already moved or performs the same CAS. | `tests/crash/capture-recovers.test.ts`, `tests/crash/promote-cas.test.ts` |

Everything else is out of scope for crash testing because it does not exist in the MVP: sandbox create/destroy, bridge exec, artifact export, secret grants, signal delivery across processes, worktree mount state, desktop notification hooks. Each of those has a partial-effect window and would need an operation journal. Adding any of them without that journal would make window 2 false.

**Why two windows are enough.** No stage performs a non-deterministic external effect: the only writes outside the state store are a git object store (deterministic), `update-ref` (atomic CAS), a terminal bell byte (no durable fact), and files under `.espec/` (idempotent rewrites). Postcondition reconciliation therefore replaces the operation journal: on resume the host recomputes the expected postcondition and compares it with the world.

The app adds three things outside the job state machine. None is a new external effect:

| Addition | Class | Verdict |
|---|---|---|
| `.espec/export/` bundles (proof and plan renders) | Idempotent file rewrite | Safe; recomputable from the `Proof` or `Plan` record at any time (§14.1). |
| `.espec/state.sqlite.lock/` (session lock) | `mkdir` lock with a heartbeat; released in a `finally`, and reclaimed after `stale` on any abnormal exit | Safe. A SIGKILL leaves the directory behind, and the next start reclaims it only after the stale window; that delay is the documented false-`ESPEC_RUNNING` window, not a leak (§4.3). |
| `.espec/app.lock` (diagnostics) | Idempotent rewrite on open | Safe; display metadata only, never the authority that permits or forbids a write (§4.3). |

**Rule: if a non-deterministic external effect is ever added — anything whose second execution differs from its first — this section grows before that effect ships.** The bell is not one: it writes a byte to a terminal and no durable fact depends on it.

## 17. File layout

```
src/
  cli.ts                 verbs, exit codes, view selection
  config.ts              load + validate espec.json
  app/
    open.ts              OpenDurable: heartbeat lock directory, Harness.open,
                         registry, resume, view selection by argv
    view.ts              DurableView / DurableController types; plain-value only
    dashboard.ts         alt-screen dashboard, attention banner, job list (§6)
    plan.ts              plan view; `/commit plan` and `/start` handlers
    slash.ts             slash parsing; submit-callback router; human-only handlers
                         (start/approve spec/promote/abort)
    notify.ts            attention watcher, bell, in-memory debounce
  domain/
    types.ts             Plan, Attempt, Proof, CheckRecord, JobCheckpoint
    state.ts             job task phase table (§10), guards
  job/
    root.ts              espec.feature-job workflow, single writer, slot handoff (§9)
    red.ts               RED stage task; runs `checks.red` after capture (A-MVP-11)
    green.ts             GREEN stage task
    prove.ts             the only constructor of Proof (§14)
  report/
    red.ts               the RED report render (A-MVP-12)
  workspace/
    materialize.ts       git archive export, spec-path deletion, absence assert
    capture.ts           host-only capture (A-MVP-6)
    verify-spec.ts       specFilesMatchCommit over the PROVE dir (A-MVP-7)
  checks/
    run.ts               argv spawn, per-check log, exit code + log bytes
  export.ts              `espec export` read-only renderer: proof bundle, plan render (§14.1)
  promote.ts             CAS update-ref, refusal matrix (§15)
  durable/
    harness.ts           Harness.open, task scan, resume
    signals.ts           the spec-decision signal
prompts/                 red.md, green.md, plan.md
tests/
  app/                   ESPEC_RUNNING, park-on-close, attention derivation, bell debounce
  slot/                  SLOT_BUSY, handoff on job terminal
  unit/                  capture determinism, spec verification, RED report diff/headings
  integration/           phase transitions, refusals, `checks.red` outcomes
  crash/                 the two windows in §16.6
fixtures/                demo-repo/ - spec paths, a failing-then-passing check
```

Every module above keeps the path shown; `src/cli.ts` is amended (view selection, `ESPEC_RUNNING`, read-only verbs) and `src/job/*`, `src/workspace/*`, `src/checks/*`, `src/export.ts`, `src/promote.ts`, `src/durable/*`, `src/config.ts` keep their responsibilities.

**Host-only module rule.** No module reachable from an agent-facing path may carry spec, proof, or promotion authority. `job/prove.ts`, `promote.ts`, `workspace/verify-spec.ts`, `workspace/capture.ts` are host-only, and no tool registry imports any of them; a unit test asserts that, and asserts that no registry exposes an approve/promote/abort/ref-writing entry. The I8 test asserts the structural property, not a hook: the submit-callback router in `src/app/slash.ts` returns "handled" for `/approve spec <prefix>`, `/start`, `/promote` and `/abort`, no code path calls `session.prompt()` with those texts, and the model-facing tool registry contains no approval, promotion or abort entry.

## 18. Milestones

The order is set by the proof loop; the UI trails it. Five milestones, eight phases; a plan that grows because the invariant surface grows is the failure this document exists to avoid.

| Milestone | Demo / acceptance | Phases |
|---|---|---|
| M0 — app skeleton, store, slot | `espec` opens a dashboard; a job started from `/start` runs fake RED/GREEN from config; the bell fires on attention; closing and reopening resumes the same stage task; a second instance → `ESPEC_RUNNING`; a second `/start` while the slot is busy → `SLOT_BUSY`. | M0.1, M0.2 |
| M1 — planning + start | `espec plan "add a widget"` → `/commit plan` writes a `Plan` record and no file; `/start plan_x` is the plan approval and creates the job task with `{ planId, rev, baselineOid }` in one commit; `espec export plan plan_x` renders the markdown on demand. | M1.1 |
| M2 — real RED | RED agent in a materialized dir; host capture; `checks.red` verifies the RED fails for the right reason; the RED report; the full `capturedOid` printed; `/approve spec <prefix>` with a typed prefix. | M2.1, M2.2 |
| M3 — GREEN + PROVE + export | GREEN with spec paths absent; candidate materialization; checks; durable `Proof`; `espec export` produces the bundle; `/retry green`; `needs_human` reasons on the dashboard. | M3.1, M3.2 |
| M4 — promotion | `/promote <proofId>` with the refusal matrix; the two crash tests still pass with the app closed between runs. | M4.1 |

| ID | Objective | Files touched | Acceptance |
|---|---|---|---|
| M0.1 | App skeleton: config load, `.espec/state.sqlite`, `OpenDurable()`, heartbeat session lock directory, view boundary, one fake-stage job created by a test-only entry point, `espec init`, `espec status [--json]` read-only. | `src/app/open.ts`, `src/app/view.ts`, `src/app/dashboard.ts`, `src/cli.ts`, `src/config.ts` | `espec` opens, `espec status` prints the same jobs as of open, a second `espec` exits `ESPEC_RUNNING`, closing mid-fake-stage and reopening resumes the same stage task. |
| M0.2 | Job task + slot + attention + bell + park-on-close. | `src/job/root.ts`, `src/app/notify.ts`, `src/app/slash.ts`, `src/domain/state.ts` | One slot: a `/start` while a job is live returns `SLOT_BUSY` and writes nothing; a terminal job frees the slot in its own terminal commit and the next `/start` succeeds; all three attention conditions derive; bell fires once per `(jobId, state, stageTaskId)`. |
| M1.1 | Planning view, `/commit plan`, `/start` as plan approval, `espec export plan`. | `src/app/plan.ts`, `src/app/slash.ts`, `src/export.ts`, `src/domain/types.ts` | `/commit plan` writes only the `Plan` record and no file; `espec export plan <planId> [--rev N]` renders `plan.md` matching the record body and deleting it changes nothing; `/start --rev 1` creates the job task whose immutable input is `{ planId, rev, baselineOid }`; `/start --rev 2` binds a different revision, so the two jobs are distinguishable by their input; `sourceConversationId` points at a real conversation. |
| M2.1 | Real RED: materialization, host capture, `checks.red`, captured OID, and the RED report. | `src/job/red.ts`, `src/workspace/*`, `src/checks/run.ts`, `src/report/red.ts`, `src/config.ts`, `prompts/red.md` | Same dir captured twice → same OID; the job reaches `red_awaiting_approval` unattended and prints the full `capturedOid`; (a) a RED whose spec tests accidentally pass makes `test:red` exit nonzero → `needs_human` `CHECK_FAILED` and no approval is offered; (b) a check that exits 0 with an empty log → `needs_human` `CHECK_INCONCLUSIVE`; (c) the report's changed-path list and scenario headings match the captured commit's actual `git diff-tree` and file bytes. |
| M2.2 | `/approve spec <prefix>` as one signal; `INVALID_PREFIX`. | `src/app/slash.ts`, `src/job/root.ts`, `src/durable/signals.ts` | A matching OID prefix commits one `espec.spec-decision` signal with the job task id and wakes it into `green_running`; a wrong prefix is a typed refusal with no writes and no signal; the approval is delivered exactly once. |
| M3.1 | GREEN + candidate materialization + check runner + `Proof` + verdicts + `espec export`. | `src/job/green.ts`, `src/job/prove.ts`, `src/checks/run.ts`, `src/export.ts` | GREEN dir has no spec path; PROVE dir has the approved bytes; zero-exit-empty-log → `inconclusive`; nonzero → `failed_assertion`; a check that rewrites a spec file → `inconclusive`; `espec export` writes `proof.json` plus every referenced log, and the bundle matches the record field for field. |
| M3.2 | `/retry <stage> [--note]`, attempt limits, `needs_human` reasons on the dashboard. | `src/app/slash.ts`, `src/app/dashboard.ts` | Each §16.2 reason renders with its resolving command; note appears in the job detail and in the next attempt's prompt; `MAX_ATTEMPTS` blocks a retry once the terminal stage-task count exceeds the limit. |
| M4.1 | `/promote` + refusal matrix + crash tests. | `src/promote.ts`, `tests/crash/*` | All four refusals leave refs untouched; a stale ref is `PROMOTE_STALE` with git's message; both §16.6 windows pass with the app reopened between runs. |

## 19. Definition of done

1. `espec init` on `fixtures/demo-repo` writes `espec.json` and `.espec/`.
2. `espec` opens a dashboard on an initialized project; `espec` a second time exits `ESPEC_RUNNING` with a hint.
3. plan → `/commit plan` → `/start` makes a job reach `red_awaiting_approval` unattended.
4. A `/start` while a job is live returns `SLOT_BUSY`; a freed slot is usable in the commit after the previous job's terminal commit.
5. The dashboard bells within one render interval of a job entering an attention condition, once per `(jobId, state, stageTaskId)`.
6. `espec plan` produces a `Plan` record, `/commit plan` writes no file, and `espec export plan <planId> [--rev N]` renders a `plan.md` equal to the record body; a plan revision is bound by `(planId, rev)` in the job task's immutable input.
7. `/approve spec` prints the RED capture OID in full, requires typing a prefix of it, and a wrong prefix is a typed refusal that writes nothing and sends no signal.
8. A RED whose spec tests accidentally pass, crash, fail to collect, or exit 0 silently never reaches approval: `checks.red` sends it to `needs_human` (`CHECK_FAILED` / `CHECK_INCONCLUSIVE`) and no approval is offered. The RED report's changed paths and scenario headings match the captured commit's actual diff and bytes.
9. No model-reachable path can approve, promote, or abort — asserted by a test, not by a prompt.
10. Closing and reopening the app loses no committed state: plans, jobs, attempts, and proofs all survive; only the bell debounce is lost.
11. GREEN runs in a directory where every configured spec path is absent.
12. `espec export <jobId>` produces a `proof.json` bundle with per-check logs and a verdict matching the durable record, and deleting the bundle changes nothing.
13. A zero-exit, empty-log check fails closed; a check that mutates spec files is `inconclusive`.
14. All four promotion refusals are covered by tests, and refs are unchanged after each.
15. A human can run the loop on the demo fixture and cannot reach `promoted` without a passed proof bound to the exact commit they reviewed.
16. `espec status`, `espec log` and `espec export` work while the app runs, and all three are read-only.

## 20. Out of scope

| Not in the MVP | Why | Returns at |
|---|---|---|
| `checks.green` | Quick, scoped, **advisory** self-checks the GREEN agent runs in its own dir through its shell tool before declaring done — not a gate, not a proof, not host-run; the goal is to keep the agent on track, not to prove correctness | post-MVP · GREEN self-check lane |
| Main assistant (`espec chat`), its READ/ACT tools, its prompt and model | Status is the dashboard, detail is `espec log`, sharing is `espec export`; a conversational client adds a model-facing surface over facts that already have readers | post-MVP · assistant lane (§8) |
| Headless daemon / app runs without a terminal | The app process is the single writer; a daemon is a supervision problem with no MVP user | post-MVP · service lane — `docs/research/05`, `docs/research/08` |
| Unix socket, RPC, multi-client attach, auth | Single process; the plain-value boundary is what makes this an isolated addition later | post-MVP · service lane — `docs/research/05`, `docs/research/08` |
| Parallel GREEN, multiple slots, integration lane | One slot; the candidate is the GREEN capture | post-MVP · parallel-GREEN lane — `docs/research/04` |
| A job queue | A busy slot refuses; the operator starts the next job when they want it | post-MVP · admission lane |
| `sbx` sandbox, `pi-env` bridge, toolchain image, network policy | The trust model is unchanged (§3) | post-MVP · sandbox lane — `docs/research/02`, `docs/research/03` |
| Artifact store + hook manifest/observation protocol | Not needed until execution is sandboxed or parallel | post-MVP · sandboxed or parallel execution — `docs/research/06` |
| Job priorities, reservations, admission, preemption, concurrent jobs | One slot makes them meaningless | post-MVP · admission lane |
| Retention refs, cleanup, log garbage collection | Workspaces and attempt commits are retained on purpose; logs are deletable by hand | post-MVP · retention lane |
| `git push` after promotion | One CAS is the MVP's whole ref surface; pushing is a reviewable manual step (§15.2) | manual follow-up |
| Web GUI | The TUI is enough for one operator | backlog |
| Notification channels beyond the bell | The bell covers "tell me" without an integration surface | backlog |
| Dashboards beyond text (charts, sparklines, graphs) | A status line and a job list answer the questions asked | backlog |
| Config migration framework | Unknown fields are rejected; a project starts fresh | backlog |
| Caches or UI prefs in `.espec/` | No second truth (§11) | never |

**Rule that keeps deferral honest:** re-add a deferred mechanism only together with the test that motivated it. A mechanism that arrives without its test is a mechanism nobody can justify.

## 21. Verified vs assumed

Checked against `node_modules/@earendil-works/pi-durable/README.md` and the installed `@earendil-works/pi-tui` / `@earendil-works/chord` sources (all 1.8.0), and `package.json` in this repo.

| # | Claim | State |
|---|---|---|
| 1 | `@earendil-works/pi-tui` is **not** a dependency of this repo. `node_modules/@earendil-works/` contains only `chord`, `pi-ai`, `pi-durable`; the root `package.json` declares those three at `^1.8.0`. | **Verified.** Add `@earendil-works/pi-tui` at the same version line and confirm its API surface (`TuiAltScreen`, `TuiMainScreen`, `Editor`, `VStack`/`HStack`, `ScrollView`) before coding. `docs/research/05` describes it; that description is not a substitute for the installed types. |
| 2 | `harness.watchTaskGraph(ctx)` exists, is live-only (terminal tasks leave the graph), and node status `sleeping` carries the `signals` keys. | **Verified in README** ("Task Graph"). |
| 3 | A read-only Harness opens beside a live writer; writes, `resume()`, and task-running calls reject with `ReadOnlySession`; the value is the state at open. | **Verified in README** ("Persist and Resume", "Storage"). SQLite opens normally; the read-only option is on `Harness.open`, not the storage. |
| 4 | A task can create a child task and commit a `waiting` checkpoint in the same commit; `policy: "allSettled"` resumes when all children end. | **Verified in README** ("Child Tasks"). Used only by the job task's stage waits. |
| 5 | A signal is a durable fact committed atomically with the wake, and a signal key is single-use. | **Verified in README** ("Signals"). This is why `/approve spec` needs no ordering rule and no adoption scan (§16.4), and why the key is the attempt id: a retry creates a new stage task and therefore a new key. |
| 6 | Task input is immutable after creation. | **Verified in README** ("Tasks"). This is what makes `/start` a durable plan approval (§7, I2). |
| 7 | A terminal task record stays queryable via `scanTasks`; the task's own document retires at terminal. | **Verified in README.** This is why `Proof` lives in a session-scoped doc family and cannot be embedded in the job task doc (§10). |
| 8 | SIGKILL/reopen resumes a sleeping task and a pending task; a close re-sends a stopped model request rather than treating it as a crash. | **Verified in README** ("Persist and Resume", "Failures and Recovery": "A close is not a crash"). Re-verify with a sleeping job at M0.2. |
| 9 | The editor can intercept input before a model turn, so slash commands never reach the model. | **Verified, with a corrected mechanism.** `@earendil-works/pi-tui` 1.8.0 `Editor` has **no** pre-submit veto or transform hook: its surface is `onSubmit?: (text: string) => void`, `onChange`, `disableSubmit: boolean`, `handleInput(data)`, `getText()`, `setText()`; `submitValue()` is private and the buffer is **cleared before** `onSubmit` fires (`this.state = { lines: [""], … }; if (this.onChange) this.onChange(""); if (this.onSubmit) this.onSubmit(result);`), so `onSubmit` is a notification whose return value is ignored. pi's extension hooks (`registerCommand`, `pi.on("input", …)` returning `{ action: "handled" }`, which makes `prompt()` return "Extension command executed, no prompt to send") are emitted by `AgentSession.prompt()` — **not** by `Editor` or the TUI renderers — so a standalone `TuiMainScreen`/`TuiAltScreen` app with its own `Editor` does not get them automatically. The design therefore does not depend on a hook: the app owns its screens and its `Editor`, and interception is **host code in `editor.onSubmit`** that simply does not call `session.prompt()` for an authority command. Model-unreachability is **structural** — the app is the only code path to the model, so nothing else submits user text — and the escape hatches are `editor.setText(text)` (the buffer is already cleared), `disableSubmit = true` (preserves the buffer, blocks submission), and overriding `handleInput(data)` to return before `super.handleInput(data)` (the lower-level veto). Prompt templates are **not** a trust boundary: "Pi expands the template before the resulting text enters the agent." Only a branch inside pi's loop or the host's own submit path keeps text out of the model. |
| 10 | A pid lock file is sufficient to refuse a second interactive instance. | **Disproven → replaced.** pi-durable 1.8.0 documents, verbatim: "One process writes a storage at a time; **there is no cross-process locking**." The SQLite adapter does set `PRAGMA journal_mode = WAL`, `synchronous = NORMAL`, `wal_autocheckpoint = 1000`, defaults `busyTimeoutMs` to 5,000 ms, and uses `BEGIN IMMEDIATE` for writable transactions, so two writable processes do not *corrupt* the file — SQLite serializes at transaction level and returns `SQLITE_BUSY` after the timeout. What nothing serializes is the **Session mutation line**: scheduler, seq/ID checks, task state, sleep deadlines and the `resume()` scan can all be duplicated or fought over, and the second writer is silently permitted by the API and outside the documented contract. A pid file plus a `kill -0`-style liveness probe cannot carry that weight: pid reuse, PID namespaces (a container sees neither the host pid nor an invisible sibling), `EPERM` from another user's live process, zombies answering signal 0, the check→create TOCTOU, the create→pid-write gap, SIGKILL leaving no cleanup handler, manual deletion with mismatched stale thresholds, and `O_EXCL` being unreliable on network filesystems each yield a false `ESPEC_RUNNING` or a silent double-write — only a "no such process" error means gone, so treating any throw as dead is a double-write. Node has no built-in advisory file lock at all (`fs.flock`/`flockSync`/`fsPromises.flock` do not exist in Node 22 or 26; nodejs/node#49256 was closed not-planned), and `fs.openSync(path, 'wx')` is exclusive *creation*, not a lock, with nothing releasing it on process death. **Replacement:** an atomic `mkdir` lock directory beside the store (§4.3, §11) — the strategy `proper-lockfile` implements (atomic "on any kind of file system, even network based ones") and the one pi itself uses in `coding-agent/src/core/auth-storage.ts` with `stale: 30_000` and an `onCompromised` handler. `ELOCKED` → `ESPEC_RUNNING`; acquired before `Harness.open`, held past `harness.close()`, released in a `finally`; writable opens only. |
| 11 | `settings.restartLimit` (default 5) ends a repeatedly crashing task as `faulted`/`interrupted` and reaches `onReport`. | **Verified in README** ("Failures and Recovery"). |

Both previously assumed rows are now closed: row 9 survives with a corrected mechanism (host code in the editor's submit callback, not a pi hook), and row 10 is disproven and replaced by the `mkdir` heartbeat lock. One genuinely open item remains, resolvable at M0.1 without redesign: the chosen `stale`/`update` threshold, and whether a SIGKILL-then-restart inside the stale window is acceptable operator friction.

## 22. Session entry point (M0.1)

Each session starts fresh. Paste this as the task:

> Read `docs/MVP.md` in full. We are at milestone **M0.1**. Re-read §3, §12, §16.4, §17 and §21 only when M0.1 needs them. Implement M0.1 exactly as defined in §18 and stop when its acceptance criterion and tests pass.

**M0.1 in scope**

- `espec.json` load and strict validation for the §12 key set (no `ui` section, no `promote.remote`, no queue-depth limit, no config hash; `checks` has exactly the `red` and `prove` lists).
- `.espec/state.sqlite` via `@earendil-works/pi-durable` 1.8.0; one ownerless `espec.jobs` conversation; a task-scoped `espec.job-checkpoint` doc; a fake-stage `espec.feature-job` task kind behind a test-only factory; a slot check that reads `scanTasks`.
- `src/app/open.ts` `OpenDurable()`: heartbeat lock directory (`.espec/state.sqlite.lock/` via `proper-lockfile`), `Harness.open`, registry, `resume()`; `ESPEC_RUNNING` on a second instance.
- `src/app/view.ts` `DurableView`/`DurableController` with the plain-value rule; `src/app/dashboard.ts` reading the job list and notice ring with derived state.
- CLI: `espec`, `espec init`, `espec status [--json]` (read-only open).
- Tests: park-on-close resume, `ESPEC_RUNNING`, a second instance is refused `ELOCKED`→`ESPEC_RUNNING`, a lock left by a SIGKILLed process is reclaimed after `stale`, `espec status` read-only rejection of a write, dashboard renders a job created by a test-only entry point (slashes arrive at M0.2).

**M0.1 explicitly out**

- `espec plan`, slash commands, bell, and real stages (M0.2+).
- Any daemon, socket, RPC, or second writer.
- Any record beyond §10.
- Any `sbx`, sandbox, bridge, container, or network code.

**Setup facts, to verify rather than trust:** the root `package.json` declares `@earendil-works/pi-durable`, `@earendil-works/pi-ai`, and `@earendil-works/chord` at `^1.8.0`; `pnpm` is the package manager (`pnpm-workspace.yaml`, `devEngines.packageManager`); `@earendil-works/pi-tui` and `proper-lockfile` are **not** installed and must be added, pi-tui at the same `^1.8.0` line and `proper-lockfile` at whatever version pi already resolves. Record the installed versions in the session notes before coding. §21 rows 9 and 10 are established facts and must not be re-opened; re-confirm rows 3, 5, 6, 7 and 8 against the installed tree.
