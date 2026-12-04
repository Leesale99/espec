# MVP — the proof loop in a single-process app

> **Status:** accepted. Nothing described here is implemented. This is the only plan and build order; build starts at milestone M0.1 (§22). Read top to bottom: it is self-contained, and every normative fact needed to build the MVP is in this file.

Read it as a contract. Error codes, field names, paths, table rows and acceptance criteria are exact and must not drift. Prose explains; the tables and records bind.

## 1. Scope

Build a local, single-operator, single-process app that hosts an executable-specification proof loop: a plan is written in a conversation and approved by hash, a RED agent writes specs and failing tests, the host captures the commit and hashes the spec paths, the human approves that exact hash, a GREEN agent works where the spec paths physically do not exist, PROVE runs the project's own checks on a fresh materialization of the exact candidate plus the exact approved specs, and a compare-and-swap moves the target ref.

The proof loop is the risk; the UI is a client of it. Nothing here is implemented yet.

### Deliberate constraints

Do not relitigate these while building; they are rules, not open questions.

1. **No daemon, no headless mode.** Nothing runs and nothing notifies while the app is closed.
2. **One writer process.** Closing the app parks invocations without writing outcomes; reopening resumes them.
3. **One job slot.** No priorities, reservations, admission, or preemption.
4. **Human authority never traverses a model.** Approve, promote, and abort are editor-intercepted slash commands.
5. **`.espec/` is evidence; SQLite is truth.**
6. **Main is a lean read-only assistant.** Status comes from READ tools, never from memory.
7. **Agents run on the host.** There is no sandbox yet; the trust assumption in §3 is explicit.
8. **One GREEN worker.** The candidate is the captured GREEN commit; there is no integration lane.

## 2. The loop

The loop is: plan, approve plan, RED, host capture, approve the exact spec hash, GREEN with specs physically absent, PROVE on a fresh materialization, CAS promote. Jobs queue behind one slot.

The cost is stated once: **nothing runs while the app is closed, and nothing can notify.** No keepalive, no daemon, no fiction about either.

### 2.1 User story

1. `espec init` writes `espec.json` and `.espec/`; no service, no daemon.
2. `espec plan "<goal>"` opens the planning view; `/commit plan` writes a markdown plan to a `plan_` record and prints its content hash.
3. `/approve plan` writes an `Approval { kind: "plan" }` binding the approval to that exact content hash.
4. The approved plan is handed to the queue (`/start <planId>`, or `espec_start_job` from Main). The dispatcher creates the `espec.feature-job` task when the slot is free; no CLI verb runs a job.
5. The RED agent works in a plain materialized source directory and writes spec files plus failing tests.
6. The host captures a commit from the RED directory and computes `specHash` from the configured spec paths.
7. The human runs `/approve spec <prefix>`; the hash is printed in full and spec approval is a separate action from plan approval.
8. The GREEN agent works in a directory that physically cannot contain the spec paths; the host captures a second commit.
9. PROVE runs `checks.prove` on a fresh materialization of the exact candidate plus the exact approved spec files.
10. The host writes `proof.json` binding candidate OID + spec hash + config hash + per-check log hashes; `/promote <proofId>` CAS-updates the target ref to the proved OID.

When the captured spec is wrong, the operator rejects it by starting a new attempt with feedback: `/retry red --note "<what to change>"`. The note is stored on the new `Attempt` and given to the next RED agent as operator feedback; it is advisory input to the agent, never an approval.

### 2.2 States

```
  MAIN CHAIN

  created
     |  job task starts (plan approved)
     v
  red_running
     |  capture ok
     v
  red_awaiting_approval
     |  approve spec (exact hash)
     v
  green_running
     |  capture ok
     v
  proving
     |  all checks exit 0 + hashes match
     v
  proved
     |  promote (CAS)
     v
  promoted

  SIDE STATES

  any live state --abort--> cancelled
  any live state --unrecoverable / capture error / check fail / hash mismatch--> needs_human
  needs_human --retry <stage>--> red_running | green_running
```

Canonical path: `created → red_running → red_awaiting_approval → green_running → proving → proved → promoted`. Side states: `needs_human`, `cancelled`. Both are terminal for the current attempt; `needs_human` can be retried by a human action.

## 3. Invariants

**Trust assumption.** The repo is trusted, the operator is trusted, the host is trusted. Model output is untrusted for *correctness claims* only; it is not relied on for host safety. Therefore agents run on the host in the MVP and sandboxing is deferred. This is an explicit, recorded trade, not a silent weakening. Revisit it by changing the execution environment, not by rewriting the domain model.

### 3.1 Invariants that must hold

| ID | Invariant | Enforced by |
|---|---|---|
| I1 | **Proof authoring authority.** Only host code writes `Proof`/`proof.json`; no agent tool can approve, prove, or promote. | `prove` stage in `src/job/prove.ts`; `Proof` has no constructor outside that module; no such tool in the registry. |
| I2 | **Exact-revision binding.** A proof names one candidate OID and one spec hash; promotion requires that exact OID. | `Proof.candidateOid`/`specHash` fields; `promote` compares `proof.candidateOid` to the ref target and refuses otherwise. |
| I3 | **Spec confidentiality by physical absence.** GREEN cannot read spec paths because they are not on disk and there is no `.git`. | GREEN materializer deletes `config.spec.paths`, then asserts absence; any failure is fatal. |
| I4 | **Host-only capture.** Agents never run `git`; the host captures from a stopped directory. | `capture()` is called only by stage tasks after the agent process is stopped; agent dirs have no `.git`. |
| I5 | **Separate exact-hash human approval.** Plan and spec approvals are distinct records over exact content hashes. | `Approval.kind` + `subjectHash`; mismatch raises `HASH_MISMATCH`, never a warning. |
| I6 | **Durable single-writer state.** One process owns one SQLite store; state advances only by committed checkpoints. | `Harness.open(openNodeSqliteStorage(...))`; no second writer; a second interactive instance is refused, and the dispatcher holds the only job slot. |
| I7 | **Fail closed.** Missing spec path, symlink, hash mismatch, stale approval, busy slot, capture error → stop with a typed error. | `throw` in the relevant host module; no fallback branch exists in the MVP. |
| I8 | **Human-authority actions are unreachable from the model.** Approve, promote, and abort cannot be performed by any agent path. | `src/app/slash.ts` intercepts the input before a submission forms; the Main registry contains no such function; a unit test asserts both (A1, §8.2). No tool-confirmation flow exists to bypass. |
| I9 | **One writer process.** A second interactive instance is refused (`ESPEC_RUNNING`); every read-only verb opens with `readOnly: true`, and writes then reject with `ReadOnlySession`. | `.espec/app.lock` + `Harness.open(..., { readOnly: true })`; no code path opens the storage read-write outside `OpenDurable()`. |
| I10 | **`.espec/` holds no fact that is not derivable from durable state**, except write-once evidence blobs (`proof.json`, check logs) and workspace trees. | Review rule plus the §11 table; any new file under `.espec/` must cite its durable authority. |

### 3.2 What we give up

- Host-fallback protection: an agent can execute host commands; there is no sandbox to fall back from.
- Main sandbox isolation: the host is the only environment.
- Parallel workers: one attempt at a time per stage, one job at a time.
- Multi-user auth: the operator is the only principal; approvals are local actions.
- Liveness across app close: nothing runs while the app is closed.
- Tamper-proof artifact storage: logs and `proof.json` are host files, hash-referenced but not signed.

## 4. Process and views

One process: `ModelRuntime` (pi-ai) + `Harness` (one SQLite store) + TUI. No worker threads, no socket, no second writer.

```
espec - one OS process
  views       pi-tui: alt screen = dashboard, main screen = chat | plan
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
| Values only | `DurableView` is a fold over plain JSON: job rows, queue rows, attention items, notice lines, the selected job's detail. No `Harness`, `Conversation`, `Tx`, or task handle crosses the boundary. |
| One command queue | Every view-originated intent is a plain value (`{ type: "approve-spec", hashPrefix }`, `{ type: "select", jobId }`, `{ type: "retry", stage, note }`) pushed onto one queue and executed in order. Two intents never interleave. |
| Rendering | The view subscribes to the sources it needs (`harness.watchTaskGraph`, conversation watches, doc watches) and re-renders on each commit value. There is no polling loop and no state cached outside a watch value. |
| Not the only writer | Model-driven writes (tools, stage tasks) commit through the Task runtime, which is already serialized by the Harness commit line. The controller queue is for human intents; **this is not a global write lock** and must not be described as one. |
| Model is downstream | Slash commands are consumed by `src/app/slash.ts` from the editor before a submission is formed. A `/approve` never becomes a `pi.user` entry and never reaches a model. |

### 4.2 Views

| View | Renderer | Entry | Notes |
|---|---|---|---|
| Dashboard | `TuiAltScreen` | `espec [<path>]` | Application-owned scrolling; the default view (§6). |
| Chat (Main) | `TuiMainScreen` | `espec chat` | Preserves terminal scrollback. Transcript is the Main conversation's watch value. |
| Plan | `TuiMainScreen`, same component as Chat | `espec plan ...` | Different conversation, different slash-command set (`/commit plan`). |

Hotkeys `F1` dashboard, `F2` chat, `F3` plan, plus `/dashboard`, `/chat`, `/plan`. The active view is in-memory only; reopening the app starts on the dashboard.

### 4.3 Locking, second instances, and read-only verbs

| Concern | Behavior |
|---|---|
| Session lock | `OpenDurable()` writes `.espec/app.lock` = `{ pid, startedAt, version }` after a successful `Harness.open`, and removes it on close. This is our code, not a pi-durable feature: pi-durable documents "one process writes a storage at a time" and no cross-process write lock, so the lock must be explicit. |
| Second interactive instance | Refused: `ESPEC_RUNNING` plus `Another espec app owns .espec/state.sqlite (pid 4812, started 14:02). Open the dashboard there: F1. Or run \`espec status\`.` Exit non-zero, write nothing. |
| Stale lock | If the recorded pid is not alive (`process.kill(pid, 0)` throws `ESRCH`), reclaim the lock, print one notice line, continue. Pid reuse is an assumption to verify at M0.1 (§21). |
| `espec status [--json]` while the app runs | Opens the Harness with `{ readOnly: true }`, which pi-durable supports beside a live writer (SQLite file locks). Every write, `resume()`, and task-running call rejects with `ReadOnlySession`. The value is the state at open — a snapshot, not a live view. |
| `espec log <job>` while the app runs | Same read-only open; reads durable records plus the log files they reference. No writes. |
| `espec approve` / `retry` / `promote` while the app runs | Refused with `ESPEC_RUNNING` and the slash-command equivalent (`/approve spec a3f1c8d92b6e`). They are fallback verbs for a closed app. |
| Live view of another process's commits | Not offered. A `readOnly: true` Harness holds the state committed at open, and pi-durable documents no cross-process live watch, so `status` says "snapshot at open" and nothing pretends to be live. |

## 5. CLI surface

| Command | Effect | Durability / read-only note | Writes? |
|---|---|---|---|
| `espec [<path>]` | Open the app on the dashboard. `<path>` selects the project root (default cwd). `OpenDurable()` = lock, `Harness.open`, registry, `resume()`. | Resumes work the last process left; uncommitted progress is lost as in §16.6. | Yes (owner) |
| `espec plan "<goal>"` \| `espec plan <file.md>` | Open the app in the planning view, creating and seeding an ownerless `espec.plan-<id>` conversation. | Conversation created in one commit before the first model turn. | Yes (owner) |
| `espec chat` | Open the app in the Main assistant view. | Reuses the existing Main conversation, or creates it. | Yes (owner) |
| `espec init` | Write `espec.json`, `.espec/`, open SQLite, create `espec.jobs`. | Idempotent; refuses to overwrite a differing config (`CONFIG_EXISTS`). | Yes |
| `espec status [--json]` | Print jobs, queue, attention, last proof summary. | `Harness.open(..., { readOnly: true })`; snapshot as of open. | No |
| `espec log <job>` | Print stage logs, check logs, verdict, operator notes for a job/attempt. | Read-only open; reads files referenced by durable records. | No |
| `espec approve plan [--rev N]` | Fallback: write `Approval { kind: "plan", subjectHash }`. Refuses if the app is running. | Approval record first, signal after; a crash between is recoverable (§16.4). | Yes |
| `espec approve spec <prefix>` | Fallback: print the full `specHash`, write `Approval { kind: "spec" }`. | Same ordering. Never bundled with a stage start. | Yes |
| `espec retry <stage> [--note "<text>"]` | Fallback: new `attemptId` for `red`/`green`, optional advisory note (§16.3). | New attempt is explicit; prior attempts retained. Refuses with `ESPEC_RUNNING` if the app runs. | Yes |
| `espec promote <proofId>` | Fallback: CAS `update-ref` (§15). | Fails closed on any prerequisite. Refuses with `ESPEC_RUNNING` if the app runs. | Yes |
| `espec abort` | Fallback: mark the active job `cancelled`, abort owned tasks. | Durable terminal write. | Yes |
| `espec run` | **Removed.** | Prints one line and exits 1: `espec run is gone. Start the app with \`espec\`; jobs start from the dashboard or \`/start <planId>\`.` | No |

**Fallback rationale.** The fallback verbs exist so a broken TUI never traps the operator. They are the same host functions the slash commands call; no verb authors a proof (A-MVP-11, item 3).

## 6. The dashboard

Text only, four regions, no charts, no colors required to read it.

```
+ espec - project: espec - slot 1/1 - queue 2 - store ok ---------------------+
| ATTENTION  job_7f3c red_awaiting_approval  spec a3f1c8d92b6e  /approve spec |
+ jobs -----------------------------------------------------------------------+
| > job_7f3c  red_awaiting_approval  red    1  awaiting spec approval         |
|   job_9a1e  needs_human            prove  2  check 1 exit 1                 |
|   job_44b0  proved                 -      1  promote: /promote proof_77a1   |
+ job_7f3c -------------------------------------------------------------------+
| plan plan_4c21 rev 1 - baseline 9f2c4d1e - attempt a1 - .espec/work/job...  |
| state since 14:02:07 - note: "drop the unused export"                       |
+ notices --------------------------------------------------------------------+
| 14:02:07 queued plan_8b02 (position 2)                                      |
+ F1 dashboard  F2 chat  F3 plan  enter detail  a approve  p promote  x abort +
```

| Region | Source | Content |
|---|---|---|
| Status line | in-memory + snapshot | Project name, `active/limit` slot, queue depth, store health (`harness.closed` unsettled = ok). |
| Attention banner | `Attention` (§10), derived | One line per attention item, with the exact slash command that resolves it. Empty when nothing needs a human. |
| Job list | `scanTasks({ kind: "espec.feature-job" })` + `watchTaskGraph` + `JobSnapshot` | One line per job: `jobId`, state, stage, attempt, reason. Newest first. |
| Selected-job detail | `JobSnapshot`, `Attempt`, `Proof` | Plan id/rev, baseline OID, attempt id, workspace path, timestamps, last operator note. |
| Notices | in-memory ring, 200 lines | Enqueue, start, finish, refusal, notify. Never durable state. |

### 6.1 Attention conditions (exhaustive)

| # | Condition | Source |
|---|---|---|
| 1 | A live task is `sleeping` on an `espec.*-decision` signal key (e.g. `espec.spec-decision:<attemptId>`) | `harness.watchTaskGraph` node status `sleeping` + `signals` keys |
| 2 | A `JobSnapshot` is in `needs_human` | durable record |
| 3 | A job's latest `Proof.verdict` is `failed_assertion` or `inconclusive` and the job is not `promoted` | durable record |
| 4 | `active === null` with a non-empty `JobQueue.queue` for two refresh intervals while the dispatcher is not `waiting` | queue doc + task graph. **Should be unreachable**; render it as a fault (`QUEUE_STALLED`), never as normal operation. |

This table **is** the definition of attention. Anything not in it is not attention. No "new job" ping, no "job completed" ping — those are notices. No attention condition is satisfied by reading only the DB: condition 1 needs the live task graph, condition 4 needs the dispatcher's status.

### 6.2 Notification

| Rule | Statement |
|---|---|
| Bell | Write `\x07` to the terminal when attention transitions from empty to non-empty (and when a *new* item joins a non-empty set). |
| Command | Optional `ui.notify.command` argv array, spawned once per transition with `cwd` = project root and no shell. Same rule as `checks.*`: argv arrays only, no shell strings, no interpolation. |
| Debounce | Notify at most once per `(jobId, state, attemptId)` transition, tracked **in memory only**. |
| Persistent state | None. Reopening the app may re-notify about work you already saw. That is intended, not a bug: the alternative is a stored "notified" fact, which §11 forbids and which would need its own crash window (§16.6). |
| Explicit non-feature | No notifications while the app is closed (§4). No desktop notifications, no webhooks, no email, no Slack. |

`ui.refreshMs` (default 250) is a render coalescing floor: watches may fire faster; the view renders at most once per interval. It is not a poll interval.

## 7. The planning view

A planning conversation is where a plan gets written; it holds no authority.

| Aspect | Behavior |
|---|---|
| Conversation | Ownerless conversation created in one commit, kind label `espec.plan-<seq>`, with a conversation-scoped doc `espec.plan-draft` = `{ goal, source: "goal" \| "file", sourcePath?, planId? }`. The draft doc is a pi-durable document, not a domain record. |
| Seed | The goal string as the first `pi.user` entry, or the contents of the markdown file path (read by host code, size-capped at 256 KiB, `PLAN_SEED_TOO_LARGE` beyond). |
| `/commit plan` | Writes the `Plan` record (new `planId` on first commit, `rev` incremented on later commits) into the `espec.plan` doc family **and** exports `.espec/plans/<planId>.md` in the same controller command. The record is authority; the export is evidence and may be deleted without loss. |
| Review | `espec_show_plan` (Main, §8) and the plan view read the record. The export exists for `git diff --no-index`, editors, and humans who do not want to open the app. |
| Provenance | `Plan.sourceConversationId` records the planning conversation, so approval and later review can point back to how the plan was written. |
| Approval | `Approval { kind: "plan", subjectHash }` (A-MVP-2) over `Plan.contentHash`, via `/approve plan [--rev N]` (default: latest committed rev). The hash is printed in full; plan approval does not require typing it. |
| No authority | The planning conversation has no approve/promote/abort tool and no writing tool for `Approval`, `Proof`, or `promote.*`. It produces a `Plan` and nothing else. |

## 8. The Main assistant (`espec chat`)

Persona: a lean Project Assistant. "What is the status?", "how is it going?" — answered from durable state, in a few lines. Cheap model, aggressive compaction (`compaction.enabled: true`, low `reserveTokens`, low `keepRecentTokens`), and hard instructions: do not run stage work, do not loop, report and stop.

### 8.1 Tools — exactly this list

**READ**

| Tool | Input | Returns |
|---|---|---|
| `espec_status` | — | Jobs, queue, attention items, last proof summary (one line each). |
| `espec_log` | `jobId`, `stage?` | Bounded tail (last 120 lines per log, `truncated: true` when cut). Never the full log. |
| `espec_show_plan` | `planId` | Goal + body, or a summary if the body exceeds a budget. |
| `espec_show_job` | `jobId` | State, attempts (with notes), proof verdict, `needsHumanReason`. |
| `espec_show_proof` | `proofId` | Verdict, candidate/baseline OIDs, spec hash, config hash, per-check exit code and log path. |

**ACT**

| Tool | Input | Host-side gate |
|---|---|---|
| `espec_new_planning` | `goal` | Creates an ownerless planning conversation; returns its label and how to switch (`F3` / `/plan`). |
| `espec_start_job` | `planId` | Host verifies an `Approval { kind: "plan" }` exists whose `subjectHash` equals that plan revision's `contentHash`, and that the slot is free. Otherwise a typed refusal (`PLAN_NOT_APPROVED`, `SLOT_BUSY`). The model spends a human-granted approval; it cannot mint one. |
| `espec_queue_job` | `planId` | Same gate; idempotent (`ALREADY_QUEUED` is a success-shaped result, not an error). |
| `espec_retry_stage` | `jobId`, `stage`, `note` | Creates a new `attemptId`. The note is advisory (§16.3) and is never an approval. Refuses past `limits.maxAttempts` (`MAX_ATTEMPTS`) — the limit is not reachable from a model. |

**NEVER.** No tool exists for `approve` (plan or spec), `promote`, or `abort`. I8 is enforced twice: the editor intercepts `/approve`, `/promote`, `/abort` before a submission forms, and no such function is in the Main registry.

### 8.2 Requirements

| ID | Requirement |
|---|---|
| A1 | A unit test asserts the Main tool registry contains no approve, promote, abort, or ref-writing function — the mirror of the host-only-module rule (§17). It walks the registry's exported tool names and the host modules they import. |
| A2 | Main answers status from READ tools, never from memory. The system prompt says so; `espec_status` is the first tool in its instructions. |
| A3 | Main gets a cheap model and aggressive compaction. Model identity is config (`agents.main.model`), verified at M1.2. |
| A4 | Main must not run stage work: no agent loops, no repo-wide reading, no long tool sequences. `espec_log` is bounded for that reason. |
| A5 | Every ACT tool's refusal is a typed value returned to the model, so it can explain the refusal instead of retrying blindly. |

## 9. Queue and dispatcher

One slot, not configurable. No `slots` knob, no priorities, no reservations, no admission logic, no preemption.

### 9.1 Durable shape

Doc `espec.jobqueue` in the ownerless `espec.jobs` conversation:

```ts
interface JobQueue {
  version: 1;
  active: { jobId: string; planId: string; taskId: string } | null;
  queue: { planId: string; contentHash: string; queuedAt: string; requestedBy: "human" | "main" }[];
  nextSeq: number;            // queue sequence, monotonic
  wakeSeq: number;            // signal key counter for the dispatcher wake (§9.2)
  dispatcherTaskId: string | null;
}
```

`contentHash` is captured at enqueue time so a later plan revision does not silently inherit an approval for different content. `dispatcherTaskId` is written once, in the commit that creates the dispatcher task; enqueue uses it to signal the dispatcher without a scan.

### 9.2 Dispatcher task

`espec.dispatcher`, conversation-owned by `espec.jobs`, live for the lifetime of the project (never terminal). The job is an `espec.feature-job` **child** of `espec.dispatcher`; `background: true` is not used. Phases:

| Phase | Commits | Next |
|---|---|---|
| `dispatch` | If `active === null` and `queue` is non-empty: pop one entry, `tx.createTask(FeatureJob, { jobId, planId, contentHash }, { ownership: { kind: "task", taskId: thisTask } })`, set `active`, and return `{ status: "waiting", checkpoint: { phase: "await" }, on: [jobTaskId], policy: "allSettled" }` in the same commit. If the queue is empty: commit `{ status: "sleeping", signals: [QueueChanged.key(String(wakeSeq))], until: now + 2000, checkpoint: { phase: "dispatch" } }` and increment `wakeSeq` in the same commit. | `await` / `dispatch` |
| `await` | Write `active = null`, then record one notice (`JOB_ENDED`, outcome from `runtime.outcomes`). Never writes `JobSnapshot` state; the job task owns that. | `dispatch` |

Rules:

- **One signal per `seq`.** Enqueue wakes the dispatcher with `tx.signal(dispatcherTaskId, QueueChanged, String(wakeSeq), {}, ctx)` in the **same** commit as the queue edit, reading `wakeSeq` from the doc it just wrote. One key per sequence number sidesteps pi-durable's one-wait-per-key rule (a key is consumed by the wake that uses it). `until` is a 2 s safety net, not a poll: a lost signal costs at most one interval.
- **Authority boundary.** The dispatcher **never** touches `JobSnapshot`, `Proof`, `Approval`, or refs. It moves queue entries and starts jobs. Everything else is the job's own workflow.
- **Child, not background.** The child job task is not `background: true`: it is a child of the dispatcher, and the dispatcher is not in Main's conversation, so `Main.abort()` cannot reach it. Background was only ever needed for that escape, and a child task cannot be background.
- **Slot handoff.** A freed slot starts the next entry on the next `dispatch` phase, i.e. one commit after the job's terminal commit. No busy-wait.
- **Close and resume.** App close changes nothing about the queue. It is durable, stays `active` with a live job task, and resumes when the app reopens — the job is `pending` until it runs. Queue entries do not start while the app is closed. Opening the app runs `resume()`, which resumes the dispatcher and any non-terminal job (§16.4).

### 9.3 Enqueue-time refusals

| Refusal | Condition |
|---|---|
| `PLAN_NOT_APPROVED` | No `Approval { kind: "plan" }` with `subjectHash === entry.contentHash`. |
| `ALREADY_QUEUED` | That `planId` + `contentHash` is already in `queue`. |
| `ALREADY_ACTIVE` | That `planId` + `contentHash` is the active entry. |
| `MAX_QUEUE_DEPTH` | `queue.length >= limits.maxQueueDepth` (default 10). |
| `PLAN_NOT_FOUND` | `planId` resolves to no `Plan` record. |

`espec_start_job` bypasses the queue only when the slot is free; with a busy slot it returns `SLOT_BUSY` and the model can call `espec_queue_job`. There is no "start and jump the queue" path.

## 10. Domain model

Seven records: six domain records plus the queue doc. IDs are plain strings; only `job_`, `plan_`, and `proof_` IDs carry a prefix. No branded ULID codec machinery in the MVP.

### A-MVP-1 — `Plan`

```ts
interface Plan {
  planId: string;       // "plan_" + opaque suffix
  rev: number;          // 1-based; approve --rev N
  goal: string;
  body: string;         // markdown, the approval subject
  contentHash: string;  // sha256 of body
  sourceConversationId: string; // the ownerless planning conversation (§7)
  createdAt: string;    // ISO 8601
}
```

`sourceConversationId` is required, not optional: there is no data migration, and a project starts initialized.

### A-MVP-2 — `Approval`

```ts
interface Approval {
  approvalId: string;
  kind: "plan" | "spec";
  subjectHash: string;  // Plan.contentHash or SpecRevision.specHash
  approvedAt: string;
  approvedBy: string;   // local operator identity
}
```

`subjectHash` is the approved content hash. A mismatch between the current subject and the approved hash is a hard error (`HASH_MISMATCH`), never a warning. An approval is single-use per (`kind`, `subjectHash`).

### A-MVP-3 — `Attempt`

```ts
interface Attempt {
  jobId: string;
  stage: "red" | "green";
  attempt: number;       // 1-based
  attemptId: string;     // new value per retry
  taskId: string;        // Pi Durable stage task
  baselineOid: string;
  dir: string;
  note?: string;         // operator feedback from `retry --note`; this attempt only
  capturedOid?: string;
  specHash?: string;     // RED only; adopted by GREEN
}
```

A retry always creates a new `attemptId`; an existing `attemptId` is never re-run. `note` is the operator's feedback for this attempt only: it is passed to the stage agent as prompt input and is never an input to capture, `specHash`, or `Proof`.

### A-MVP-4 — `SpecRevision`

```ts
interface SpecRevision {
  specHash: string;
  commitOid: string;    // RED capture that contains the approved spec
  paths: string[];      // config.spec.paths at capture time
  createdAt: string;
}
```

### A-MVP-5 — `Proof` and `CheckRecord`

```ts
interface CheckRecord {
  argv: string[];
  exitCode: number;
  durationMs: number;
  logPath: string;
  logHash: string;      // sha256 of the log file
  logBytes: number;     // size after flush; > 0 is required for a pass
}

type ProofVerdict = "passed" | "failed_assertion" | "inconclusive" | "cancelled";

interface Proof {
  proofId: string;      // "proof_" + opaque suffix
  jobId: string;
  candidateOid: string;
  baselineOid: string;  // target tip the candidate was built on
  specHash: string;
  configHash: string;
  checks: CheckRecord[];
  verdict: ProofVerdict;
  startedAt: string;
  finishedAt: string;
}
```

A proof with zero checks is invalid. `verdict: "passed"` requires every check to have `exitCode === 0` and `logBytes > 0`, and a `specHash` that matches both before and after the checks ran (A-MVP-13, §14). `proofId`, `jobId` and `baselineOid` are written by the same host function that writes the proof; no caller supplies them.

### A-MVP-6 — `JobSnapshot`

```ts
type JobState =
  | "created" | "red_running" | "red_awaiting_approval"
  | "green_running" | "proving" | "proved" | "promoted"
  | "needs_human" | "cancelled";

interface JobSnapshot {
  jobId: string;        // "job_" + opaque suffix
  plan: { planId: string; contentHash: string };
  state: JobState;
  activeAttempt?: Attempt;
  approvedSpec?: SpecRevision;
  proof?: Proof;
  needsHumanReason?: string;
  updatedAt: string;
}
```

`JobSnapshot` lives in the job task's durable document. Pi Durable owns task runtime state; `JobSnapshot` owns domain state; **they are never mirrored.** If a fact exists in both, one copy is wrong.

The state `created` exists and is transient. This is the whole state machine:

| From | Trigger | To | Write | Effect |
|---|---|---|---|---|
| `created` | job task starts, plan approval matches | `red_running` | `state`, RED `Attempt` | Materialize RED dir; create `espec.red` |
| `red_running` | RED task completed; capture OK | `red_awaiting_approval` | `capturedOid`, `specHash`, `SpecRevision` | None; agent already stopped |
| `red_running` | capture/symlink/absence error | `needs_human` | `needsHumanReason` | Retain dir; no commit |
| `red_awaiting_approval` | `/approve spec` matches hash | `green_running` | `approvedSpec`, GREEN `Attempt` | Materialize GREEN minus specs; create `espec.green` |
| `red_awaiting_approval` | `/retry red [--note]` | `red_running` | new `attemptId`, `note?` | New RED dir from same baseline |
| `green_running` | GREEN task completed; capture OK | `proving` | `candidateOid` | Fresh PROVE dir; create `espec.prove` |
| `green_running` | capture error | `needs_human` | `needsHumanReason` | Retain dir; no commit |
| `proving` | All checks exit 0; hashes match | `proved` | `Proof` | Write `proof.json` |
| `proving` | Any check nonzero / hash mismatch | `needs_human` | `needsHumanReason` | Retain logs; no promotion |
| `proved` | `/promote` CAS OK | `promoted` | `promotedAt`, target ref | `git update-ref` |
| `proved` | `/retry green [--note]` | `green_running` | new `attemptId`, `note?` | New GREEN dir; old proof retained |
| any live | `/abort` | `cancelled` | `state` | Abort owned tasks; retain workspaces |
| any live | Unrecoverable internal error | `needs_human` | `needsHumanReason` | Stop; no fallback |

`JobSnapshot` is written only by the job workflow, and only before each external effect. The write is the intent record; the effect is attempted after the commit. A crash between commit and effect is reconciled by the next workflow phase, which re-reads `JobSnapshot` and re-derives the effect.

### `JobQueue`

The queue doc `espec.jobqueue`, a session doc family in the ownerless `espec.jobs` conversation; its full shape is in §9.1. The only record this app adds to the six above.

`JobQueue` is **not a job**: it records queue position and the active slot. It never carries job state, stage, attempt, or proof — those stay in `JobSnapshot`.

### `Attention` — derived, never stored

A view value computed from: (1) live task graph nodes that are `sleeping` on an `espec.*-decision` key; (2) `JobSnapshot.state === "needs_human"`; (3) latest `Proof.verdict` in `{failed_assertion, inconclusive}` on a non-promoted job; (4) `JobQueue.active === null` with a non-empty queue while the dispatcher is not `waiting`. Derivation inputs are all durable; nothing about attention is written.

### Storage and lifetime

| Record | Storage | Lifetime |
|---|---|---|
| `Plan` | session doc family `espec.plan` | project lifetime |
| `Approval` | session doc family `espec.approval` | project lifetime |
| `Attempt` | embedded in `JobSnapshot` | job lifetime |
| `SpecRevision` | embedded in `JobSnapshot` + `Approval` reference | job lifetime |
| `Proof` | `JobSnapshot.proof` + `.espec/jobs/<jobId>/proof/<proofId>/proof.json` | job lifetime |
| `JobSnapshot` | job task doc | job lifetime (terminal record remains queryable) |
| `JobQueue` | session doc `espec.jobqueue` in `espec.jobs` | project lifetime |

**Explicit non-goals for types:** no config migration framework (unknown fields are rejected), no audit envelope taxonomy, no projections, no outbox.

**Rule: no new stored record types beyond `JobQueue`.** A new need gets its own written decision first.

## 11. Storage: `.espec/` vs SQLite

| Fact | Lives in | Notes |
|---|---|---|
| Conversations, transcripts, tasks, signals | SQLite (`espec.*` conversations and tasks) | Owned by pi-durable. Never mirrored. |
| `Plan` (all revs), `Approval`, `JobSnapshot`, `Proof`, `JobQueue` | SQLite durable docs | Authority. |
| SQLite file | `.espec/state.sqlite` | Single durable store. |
| Stage work trees | `.espec/work/<jobId>/<attemptId>/` | Disposable; regenerable from `baselineOid` plus the agent's run. |
| Stage and proof check logs, `proof.json` | `.espec/jobs/<jobId>/...` | Exact path preserved: `.espec/jobs/<jobId>/proof/<proofId>/proof.json`. Do not move it. |
| Plan exports | `.espec/plans/<planId>.md` | Evidence, latest rev only. |
| Session lock | `.espec/app.lock` | Ephemeral (§4.3). |
| `espec.json`, `prompts/` | Repo root, tracked | Not under `.espec/`. |

Rules:

1. **No second truth.** If a fact exists in both `.espec/` and SQLite, one copy is wrong. `proof.json` is demoted to evidence/export: the durable `Proof` record is authority. `promote` keeps cross-checking both (`PROMOTE_CANDIDATE_MISMATCH` compares the attempt's `capturedOid` with `proof.candidateOid` and the on-disk hash with the recorded hash) — no invariant weakened, and a tampered export is a refusal, not a warning.
2. **No caches, no UI prefs, no mirrored status in `.espec/`.** Deleting everything under `.espec/` except `state.sqlite` loses evidence and workspaces, never a resumable fact.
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
    "main": {
      "prompt": "prompts/main.md",
      "model": "<provider/cheap-model>",
      "compaction": { "reserveTokens": 8192, "keepRecentTokens": 8000 }
    },
    "model": "anthropic/claude-sonnet-4-5"
  },
  "checks": {
    "red": [
      ["pnpm", "test", "--", "spec"],
      ["pnpm", "typecheck"]
    ],
    "prove": [
      ["pnpm", "install", "--frozen-lockfile"],
      ["pnpm", "test"],
      ["pnpm", "build"]
    ]
  },
  "ignore": [".espec", "dist", "coverage"],
  "promote": {
    "remote": "origin",
    "branch": "main"
  },
  "ui": {
    "notify": { "bell": true, "command": ["say", "espec needs you"] },
    "refreshMs": 250
  },
  "limits": {
    "maxAttempts": 3,
    "maxQueueDepth": 10
  }
}
```

Rules:

| Rule | Statement |
|---|---|
| Version | Unknown versions are rejected at load time (`CONFIG_VERSION`). There is no migration framework; a config change is a new file plus an explicit edit. |
| Unknown fields | Rejected (`CONFIG_UNKNOWN_FIELD`). `ui` and `limits.maxQueueDepth` are part of the known set. |
| Argv arrays only | No shell strings, no `sh -c`, no interpolation. Each element is passed as one argument. `ui.notify.command` obeys the same rule as `checks.*`; a string is `CONFIG_ARGV_ARRAY`. |
| cwd | The stage directory. RED checks run in the RED dir; GREEN checks in the GREEN dir; PROVE checks in the PROVE dir. There is no project-root override. |
| Env | Inherited with an explicit allowlist: `PATH`, `HOME`, `TMPDIR`, `LANG`, plus names listed in config; nothing else crosses into a check. |
| Logs | Each check gets its own log file. Path is recorded in `CheckRecord.logPath`; `logHash` is the sha256 of that file. |
| Exit codes | Nonzero exit fails the stage. No retries inside a check, no ignore flag. No skip/allow-failure flag: a check that cannot run is a failed check, not a pass. |
| `configHash` scope | sha256 of the canonical JSON (sorted keys, no whitespace) over execution-affecting config only: `spec`, `agents.*` model/prompt/compaction, `checks`, `ignore`, `promote`, `limits`. **`ui.*` is explicitly excluded** and listed as excluded in code, so changing a notification command cannot invalidate a proof. Recorded in `Proof.configHash` and must match at promotion time. |
| `configHash` mechanism | Either `configHash` skips the `ui` key, or the proof's `configHash` is computed over a canonical subset. Both are cheap; the choice must be recorded in `src/config.ts` with a test. |
| `limits.maxAttempts` | Bounds RED and GREEN retries per job; exceeding it transitions to `needs_human` with `MAX_ATTEMPTS`, never to an implicit pass. |
| No `slots` knob | Slot count is 1 and not configurable. The absence is deliberate; adding it creates a config-migration question and a parallelism question at once. |
| `config.ignore`, `config.spec.paths` | Trusted config, never model-supplied. Read by host code from `espec.json`; no agent tool can modify them for a run. |

## 13. Workspaces, materialization, capture and `specHash`

### A-MVP-7 — Both stages use plain materialized directories, not git worktrees

A plain directory has no `.git`, so git history containing spec blobs is unreachable by the agent. This is simpler *and* stronger than sparse checkout, and it removes the need for mount plans, sparse rules, `.git` pointer removal, and worktree index trust. The host keeps the real repository; the stage directory is an export.

**Baseline.** `baselineOid` is the current target branch tip (`refs/heads/<promote.branch>`), resolved once per attempt. Uncommitted host changes are never included. This makes RED/GREEN deterministic and independent of local dirty state.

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

### A-MVP-8 — Host-only capture algorithm

Capture runs only after the stage agent is stopped. It never uses the agent's index and never moves a ref. Approximate size: 60 lines.

1. Require the stage process to be stopped; assert no writer is live in `dir`.
2. Walk `dir`, excluding `.git`, `.espec`, `node_modules`, and every path in `config.ignore`.
3. Detect symlinks (including symlinked parents); refuse the capture if any are found (`SYMLINK_REJECTED`).
4. Set `GIT_INDEX_FILE=<tmp>` and run `git read-tree <baselineOid>`.
5. For each actual file: `git hash-object -w -- <path>` (or `--stdin-paths` in batch) then `git update-index --add --cacheinfo 100644,<blob>,<path>`. For each baseline path that is now missing: `git update-index --force-remove -- <path>`.
6. `git write-tree` → `treeOid`.
7. `git commit-tree <treeOid> -p <baselineOid> -m <deterministic message containing jobId/attempt/stage>` → `capturedOid`.
8. Record `capturedOid` in the `Attempt`; for RED also compute `specHash`.

Hard prohibitions: never `git add -A`, never the agent's index, never `git commit`, never move a ref. Capture is a pure function of `(dir, baselineOid, jobId, attempt, stage)`.

**Determinism note.** The commit message and parent are fixed by `(jobId, attempt, stage)`. Re-running capture after a crash yields the same OID. This is how the capture crash window is reconciled, with no journal: the host recomputes and compares, and only writes `capturedOid` when it matches.

### A-MVP-9 — `specHash`

Computed from `capturedOid`, never from the working directory:

1. For every configured spec path, run `git ls-tree -r <capturedOid> -- <specPath>`.
2. Collect `path` and `blobOid` pairs. Sort lines by `path` (byte order).
3. Hash the concatenation of `path\0blobOid\n` for each entry with `sha256`.
4. Hex-encode; that is `SpecRevision.specHash` / `Approval.subjectHash` for kind `"spec"`.

Empty spec set → `EMPTY_SPEC` error, not a hash of nothing. A spec path that matches no tree entry is an error, not a skipped row.

### A-MVP-10 — PROVE materialization and trusted config

PROVE runs on a fresh directory, not the GREEN directory:

1. `git archive <candidateOid> | tar -x -C <proveDir>`.
2. For each configured spec path, overwrite from the approved revision: `git archive <specCommit> -- <specPath> | tar -x -C <proveDir>`.
3. Recompute `specHash` and assert it equals `approvedSpec.specHash` **before** checks (`SPEC_HASH_MISMATCH` otherwise).
4. Run `checks.prove` in order, each with its own log file.
5. Recompute `specHash` after checks; a change invalidates the run even if every check exited 0.
6. Write `Proof` only if both assertions held and every check exited 0.

## 14. PROVE

PROVE is the only stage that produces authority. It is also the smallest: no agent, no prompt, no conversation.

### A-MVP-11 — PROVE is host code, and the only writer of `Proof`

1. `espec.prove` is a host task. It launches no model and consumes no prompt file.
2. `Proof` has no constructor outside `src/job/prove.ts`. No agent-facing tool registry imports that module (I1).
3. No CLI verb authors a proof. PROVE is created only by the job workflow, after a successful GREEN capture.
4. A proof is written once per attempt. A re-run creates a new `proofId`; the earlier `proof.json` stays on disk with its attempt directory.

Field-level shape is defined once in §10 (A-MVP-5); this section defines authority and behavior only.

### A-MVP-12 — Checks are the project's own commands

1. A check is an argv array from `espec.json` (`checks.prove`), executed with `cwd` = the materialized PROVE directory.
2. The harness does not know what a test framework is. It does not parse output, does not detect passing tests, does not grep for `PASS`, and has no reporter integration.
3. Execution is `spawn(argv[0], argv.slice(1), { cwd, env, stdio: ["ignore", pipe, pipe] })`. No shell, no `sh -c`, no glob expansion by the harness.
4. Each check gets one log file, opened before spawn, flushed before exit is recorded. `CheckRecord.logPath` and `CheckRecord.logHash` refer to that file and nothing else.
5. Checks run in configured order and stop at the first failure. A skipped check is not a passing check; a check is never re-run in a different environment and two runs are never compared.

### A-MVP-13 — A pass is three facts, not one

A check passes only when **all** of the following hold:

| # | Fact | Source of truth |
|---|---|---|
| 1 | `exitCode === 0` | process exit status |
| 2 | the check's log file is non-empty (`logBytes > 0`) | filesystem, after flush |
| 3 | `specHash` recomputed after the check equals `approvedSpec.specHash` | `git ls-tree` on the PROVE dir, A-MVP-9 |

A zero-exit check that produced no output is `inconclusive`, not a pass. The failure mode it guards is real: a command that exists but silently does nothing (`pnpm test` with no test files, a build script that short-circuits, a missing binary wrapper that exits 0). Silence is not evidence. The rule fails closed in every ambiguous case.

### 14.1 `proof.json`

Written to `.espec/jobs/<jobId>/proof/<proofId>/proof.json`, pretty-printed, atomically (temp file + `rename`).

```json
{
  "proofId": "proof_7f3c1a2e9b04",
  "jobId": "job_01HX9K2M4Q",
  "candidateOid": "c41d9e0b7a2f58436d1e0c9b8a7f6e5d4c3b2a19",
  "baselineOid": "9f2c4d1e8a7b3c5d6e0f1a2b3c4d5e6f7a8b9c0d",
  "specHash": "a3f1c8d92b6e4f70c5a1d3e8b9f27c604d1e5a8b3c7f92e04d6b1a8c5e3f7092",
  "configHash": "e91b7c4d2a8f6305bd7c1e9a4f2b8d6350a7c1e4d9b2f8a6c3e5d0b7f1a9c4e2",
  "verdict": "passed",
  "checks": [
    {
      "argv": ["pnpm", "install", "--frozen-lockfile"],
      "exitCode": 0,
      "durationMs": 8412,
      "logPath": ".espec/jobs/job_01HX9K2M4Q/proof/proof_7f3c1a2e9b04/00-install.log",
      "logHash": "8c1d0f7a2b94e635cd0a7f1e8b2c4d596a3f0e7b1d8c2a4f6e9b0d3c5a7f1e28",
      "logBytes": 21477
    },
    {
      "argv": ["pnpm", "test"],
      "exitCode": 0,
      "durationMs": 96204,
      "logPath": ".espec/jobs/job_01HX9K2M4Q/proof/proof_7f3c1a2e9b04/01-test.log",
      "logHash": "2f6b8a0d4c1e9735ba2d0f8e7c6b5a49382716051423af6b8c9d0e1f2a3b4c5d",
      "logBytes": 918442
    },
    {
      "argv": ["pnpm", "build"],
      "exitCode": 0,
      "durationMs": 31560,
      "logPath": ".espec/jobs/job_01HX9K2M4Q/proof/proof_7f3c1a2e9b04/02-build.log",
      "logHash": "77a1e4d9c2b8f60534e7d1a8b9c0d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9",
      "logBytes": 12083
    }
  ],
  "startedAt": "2025-06-11T14:02:07.412Z",
  "finishedAt": "2025-06-11T14:05:33.918Z"
}
```

`logBytes` is recorded because rule A-MVP-13 row 2 is otherwise unenforceable after the fact.

### 14.2 Verdict table

| `verdict` | Condition | Leads to `proved`? |
|---|---|---|
| `passed` | Every check exit 0, every log non-empty, spec hash matches before and after, `configHash` matches `espec.json`. | yes |
| `failed_assertion` | Any check exited nonzero. | no |
| `inconclusive` | A check exited 0 with an empty log; `specHash` changed between pre- and post-assertion; the source tree mutated during checks; PROVE exceeded its wall-clock timeout. | no |
| `cancelled` | `/abort` arrived while `proving`. | no |

Only `passed` may transition `JobState` to `proved`. Only `proved` may be promoted. `promote` re-reads `verdict` from durable state and from `proof.json` and refuses anything else (`PROOF_NOT_PASSED`), because a stale human memory of "it passed" is not a proof.

### 14.3 Retry

No check is ever retried automatically. Not on a transient failure, not on a lock contention, not after a sleep. A retry is a human action that creates a new attempt: new `attemptId`, new materialized directory, new PROVE run, new `proofId`. The old proof is retained on disk and stays queryable through `espec log` and `espec status`. Attempts are add-only.

## 15. Promotion

`promote <proofId>` is the only action that moves a ref, and it is idempotent-unsafe by design: it either performs one compare-and-swap or it does nothing.

### 15.1 Prerequisites, in order

Checked in this order; the first failure stops the command with its own error code and no writes.

1. `proof.verdict === "passed"`.
2. The owning job's state is `proved`.
3. The candidate is still the proved OID: the attempt record's `capturedOid` equals `proof.candidateOid`.
4. The target ref still equals `proof.baselineOid` — or the proof records a different baseline, and that recorded baseline is the current tip.
5. `git merge-base --is-ancestor <targetOid> <candidateOid>` exits 0.
6. The host checkout's working tree is clean, or the command refuses (`PROMOTE_DIRTY_CHECKOUT`); there is no implicit `--force`.
7. Typed confirmation: the operator types the first 12 characters of `candidateOid` at the prompt.

### 15.2 Mechanism

```bash
git update-ref refs/heads/<promote.branch> <candidateOid> <expectedOldOid>
```

One command, one atomic compare-and-swap. No merge, no rebase, no checkout, no index touch, no `git push` in the MVP. If `expectedOldOid` no longer matches the ref, git itself refuses and the ref is untouched. Pushing is a documented manual follow-up: the operator reviews `git log <target>~1..<target>` and pushes with their own tooling.

On success: `JobSnapshot.state = "promoted"`, `promotedAt` written, `proof.json` copied next to the job as `promotion.json` with the old and new OIDs.

### 15.3 Refusals

| Refusal | Error code | Condition | Refs |
|---|---|---|---|
| Stale target | `PROMOTE_STALE_TARGET` | Current tip ≠ `proof.baselineOid`; the branch moved since proving. | untouched |
| Non-fast-forward | `PROMOTE_NOT_ANCESTOR` | `merge-base --is-ancestor` fails; candidate does not contain the current tip. | untouched |
| Dirty checkout | `PROMOTE_DIRTY_CHECKOUT` | Host working tree has staged or unstaged changes. | untouched |
| Mismatched candidate | `PROMOTE_CANDIDATE_MISMATCH` | Attempt `capturedOid` ≠ `proof.candidateOid`, or proof file hash ≠ recorded hash. | untouched |
| Already promoted | `PROMOTE_ALREADY_DONE` | Job state is already `promoted`; the ref already points at the candidate. | untouched |
| Proof not passed | `PROOF_NOT_PASSED` | `verdict !== "passed"`. | untouched |

Every refusal is a distinct code, exits non-zero, and writes nothing. A refusal is not a state transition: the job remains `proved` and can be re-inspected, re-proved (new attempt) or abandoned.

## 16. Failure, retry, crash windows and ops

### 16.1 Failure taxonomy

| Failure | State entered | Who resolves | What is retained |
|---|---|---|---|
| Agent or model failure (task error, model refuses, tool loop dies) | `needs_human` | human: `/retry red\|green` | attempt directory, task transcript, partial files |
| Check failure (`checks.red` nonzero) | `needs_human` | human: `/retry red` or `/abort` | check logs, attempt directory |
| Inconclusive check (exit 0, empty log) | `needs_human` | human: `/retry green` (new attempt) | logs, `proof.json` with `verdict: "inconclusive"` |
| Capture failure (symlink, absent-check, git error) | `needs_human` | human: inspect dir, `/retry <stage>` | attempt directory untouched, no commit created |
| Approval rejection (hash mismatch, explicit reject) | `red_awaiting_approval` (mismatch) / `needs_human` (reject) | human: approve the exact printed hash, or `/retry red --note "<why>"` | RED capture, unclaimed `Approval` ignored |
| Infrastructure or process loss (SIGKILL, host crash, terminal closed) | unchanged — last committed state | reopening the app resumes | SQLite, log files, attempt directories |

`needs_human` is a state, not an error. The job stays durable and inspectable: `espec status` prints the reason, `espec log <job>` prints the stage logs. The only exits are `/retry <stage>` and, in the approval case, `/approve spec <prefix>`.

### 16.2 `needs_human` on the dashboard

The dashboard prints the reason verbatim plus the resolving command.

| Reason | Dashboard line | Resolve with |
|---|---|---|
| `AGENT_FAILED` | `red agent failed: <one-line detail>` | `/retry red --note "<what to change>"` |
| `CHECK_FAILED` | `checks.red 1 exit 1: pnpm test - see /log` | `/retry red` or `/abort` |
| `CHECK_INCONCLUSIVE` | `proof inconclusive: check 2 exit 0, empty log` | `/retry green` (new attempt) |
| `CAPTURE_FAILED` | `capture failed: <code> (dir retained)` | `/retry <stage>` after inspecting `.espec/work/...` |
| `SYMLINK_REJECTED` / `SPEC_ABSENT_CHECK_FAILED` | `capture refused: <code>` | `/retry <stage>`, fix the repo |
| `HASH_MISMATCH` | `approved a3f1c8d9..., current 7c2e0b14...` | `/approve spec 7c2e0b14...` (exact typed prefix) |
| `MAX_ATTEMPTS` | `attempt limit 3 reached` | edit `espec.json` (deliberate speed bump) |

Each of these reasons must render with its resolving command (M3.2).

### 16.3 Retry rules

- A retry creates a fresh `attemptId`, increments `Attempt.attempt`, and re-resolves `baselineOid` from the target branch at retry time.
- A retry materializes a **new** directory. The previous attempt directory is never reused and never deleted.
- Attempt commits are retained. Nothing is garbage-collected and no ref is moved.
- On `attempt > limits.maxAttempts` the job enters `needs_human` with reason `MAX_ATTEMPTS`. Retrying past the limit requires editing config, which is a deliberate speed bump. The limit is not reachable from a model (`MAX_ATTEMPTS`).
- A retry may carry an optional `--note`. It is stored on the new `Attempt`, shown by `espec status --json` and printed as a header by `espec log`, and injected into that stage agent's prompt as a delimited operator-feedback section. It is advisory input to the agent only: it is not an approval, does not change `specHash`, is not an input to capture or `Proof`, and cannot skip the approval gate. A whitespace-only `--note` is rejected (`EMPTY_NOTE`).

### 16.4 Restart semantics and approval adoption

**Restart.** On app open, `resume()` runs the dispatcher and the job workflow; the workflow calls `tx.scanTasks({ kind: "espec.feature-job" })` and resumes any non-terminal job. If a stage task is already terminal for the current `attemptId`, its result is adopted rather than re-executed. A new attempt requires a new `attemptId`; an old terminal task is never revived.

**Approval wait.** The workflow sleeps on a typed signal: `espec.plan-decision` with `{ planId, contentHash }`, or `espec.spec-decision` with `{ attemptId, specHash }`. Duplicate or stale signals are ignored: the payload hash must equal the currently expected hash, and one wait consumes one key. The approve command writes the `Approval` record first, then sends the signal. A crash between the two is recoverable: on resume, the workflow scans for an unclaimed `Approval` whose `subjectHash` matches the expected hash and adopts it.

### 16.5 App killed mid-run

| Situation | After reopen |
|---|---|
| Job running, agent mid-turn | Task is `pending`; `resume()` runs it from the last checkpoint. The stage reruns; the killed attempt never captured (window 1). |
| Job sleeping on an approval signal | Still `sleeping`; the dashboard shows attention #1; the approval written before the crash is adopted (§16.4). |
| Capture or promotion in flight | Deterministic recompute and compare (window 2). Promotion is one CAS: either already applied or applied again. |
| Queue with `active` set | Unchanged. The dispatcher resumes, waits on the same job task, and the slot is not double-filled. |
| Repeated crashes | pi-durable counts restarts per task; at `settings.restartLimit` (default 5) the task ends `faulted`/`interrupted` and reaches `onReport`. The dashboard shows `needs_human` with that reason. |
| Notify debounce | **Lost**, because it is in memory (§6.2). The app may re-notify once. Intended. |

**A stale or read-only dashboard is not a case.** Exactly one process owns the Harness, and the dashboard renders from that process's live watches. The only read-only views are `espec status` and `espec log`, which are one-shot commands, not dashboards. If `espec status` runs while the app is open it prints a snapshot as of open and says so; it never claims to be live. There is no multi-client dashboard, no socket, and no RPC.

### 16.6 The two crash windows we test

| # | Window | Why it is safe | Test |
|---|---|---|---|
| 1 | Process killed while the model is running | No external effect yet. The task is incomplete; durable state still says `<stage>_running` with the same `attemptId`. Resume re-launches the same attempt; the killed attempt never captured. | `tests/crash/agent-kill.test.ts` |
| 2 | Process killed during capture or promotion | Both are deterministic and idempotent. Capture is a pure function of `(dir, baselineOid, jobId, attempt, stage)`: same tree + parent + message ⇒ same commit OID, so resume recomputes and compares instead of reading a journal. Promotion is one `update-ref` CAS, so resume either finds the ref already moved or performs the same CAS. | `tests/crash/capture-recovers.test.ts`, `tests/crash/promote-cas.test.ts` |

Everything else is out of scope for crash testing because it does not exist in the MVP: sandbox create/destroy, bridge exec, artifact export, secret grants, signal delivery across processes, worktree mount state. Each of those has a partial-effect window and would need an operation journal. Adding any of them without that journal would make window 2 false.

**Why two windows are enough.** No stage performs a non-deterministic external effect: the only writes outside the state store are a git object store (deterministic), `update-ref` (atomic CAS), and files under `.espec/` and the attempt directory (idempotent rewrites). Postcondition reconciliation therefore replaces the operation journal: on resume the host recomputes the expected postcondition and compares it with the world.

The app adds three things outside the job state machine. None of them is a new external effect except the notification command:

| Addition | Class | Verdict |
|---|---|---|
| `.espec/plans/<planId>.md` export | Idempotent file rewrite, same class as `proof.json` | Safe; recomputable from the `Plan` record. |
| `.espec/app.lock` (session lock) | Write-once on open, removed on close | Safe; recreatable, and a stale lock is detected and reclaimed (§4.3). |
| `ui.notify.command` argv execution | **Genuine new non-deterministic external effect** | Allowed, with the exception stated: it has no postcondition to reconcile. Its loss or duplication changes no durable fact and is bounded by the in-memory debounce (§6.2). It is not "run again on resume". |

**Rule: if a third external effect is ever added — anything whose second execution differs from its first — this section grows before that effect ships.** Concretely, if notify ever becomes authoritative (e.g. "notified" stored as a fact), a third crash window is added first.

## 17. File layout

```
src/
  cli.ts                 verbs, exit codes, typed confirmation, view selection
  config.ts              load + validate espec.json, configHash
  app/
    open.ts              OpenDurable: lock file, Harness.open, registry, resume,
                         view selection by argv
    view.ts              DurableView / DurableController types; plain-value only
    dashboard.ts         alt-screen dashboard, attention banner, job list (§6)
    chat.ts              chat component; shared by `espec chat` and `espec plan`
    slash.ts             slash parsing; human-only handlers (approve/promote/abort)
    notify.ts            attention watcher, bell + argv command, in-memory debounce
  assistant/
    tools.ts             READ + ACT tools, host-side approval gate (§8.1)
  domain/
    types.ts             Plan, Approval, Attempt, SpecRevision, Proof, JobSnapshot, JobQueue
    state.ts             JobState transition table (§10), guards
  job/
    root.ts              espec.feature-job workflow, single writer
    red.ts               RED stage task
    green.ts             GREEN stage task
    prove.ts             the only constructor of Proof (§14)
  jobs/
    dispatcher.ts        `espec.dispatcher` task, slot loop (§9.2)
    queue.ts             JobQueue doc read/write, enqueue refusals (§9.3)
  workspace/
    materialize.ts       git archive export, spec-path deletion, absence assert
    capture.ts           host-only capture (A-MVP-8)
    spec-hash.ts         specHash from a commit OID (A-MVP-9)
  checks/
    run.ts               argv spawn, per-check log, exit code + log bytes
  promote.ts             CAS update-ref, refusal matrix (§15)
  durable/
    harness.ts           Harness.open, task scan, resume
    signals.ts           decision signals, adoption of unclaimed approvals
prompts/                 red.md, green.md, main.md, plan.md
tests/
  app/                   registry authority (A1), park-on-close, ESPEC_RUNNING,
                         attention derivation, notify debounce
  jobs/                  queue refusals, dispatcher slot handoff, queue survives close
  unit/                  spec-hash, capture
  integration/           transitions, refusals
  crash/                 the two windows in §16.6
fixtures/                demo-repo/ - spec paths, a failing-then-passing check
```

Every module above keeps the path shown; `src/cli.ts` is amended (view selection, `ESPEC_RUNNING`, read-only fallbacks, the `run` removal) and `src/job/*`, `src/workspace/*`, `src/checks/*`, `src/promote.ts`, `src/durable/*`, `src/config.ts` keep their responsibilities.

**Host-only module rule.** No module reachable from an agent-facing path may carry spec, proof, or promotion authority. `job/prove.ts`, `promote.ts`, `workspace/spec-hash.ts`, `workspace/capture.ts` are host-only, and the tool registry imports none of them; a unit test asserts that. The rule extends to `assistant/tools.ts`: its approval check is a **host function it calls**, not a function it exports to the model, and the A1 test asserts the registry has no approve/promote/abort/ref-writing entry.

## 18. Milestones

The order is set by the proof loop; the UI trails it. Nine phases; a plan that grows because the invariant surface grows is the failure this document exists to avoid.

| Milestone | Demo / acceptance | Phases |
|---|---|---|
| M0 — app skeleton, store, queue | `espec` opens a dashboard; a queued job starts and finishes against fake RED/GREEN from config; dashboard bells on attention; closing and reopening resumes the same attempt; second instance → `ESPEC_RUNNING`. | M0.1, M0.2 |
| M1 — planning + Main | `espec plan "add a widget"` → `/commit plan` writes a `Plan` and exports the md; `/approve plan` binds its hash; `espec chat` answers "what is the status?" from READ tools only. | M1.1, M1.2 |
| M2 — real RED | RED agent in a materialized dir; host capture; `specHash`; `/approve spec <prefix>` with typed hash. | M2.1, M2.2 |
| M3 — GREEN + PROVE | GREEN with spec paths absent; candidate materialization; checks; `proof.json`; `/retry green`; `needs_human` motives on the dashboard. | M3.1, M3.2 |
| M4 — promotion + ACT tools | `/promote proof_x` with the six refusals; the four ACT tools; the two crash tests still pass with the app closed between runs. | M4.1 |

| ID | Objective | Files touched | Acceptance |
|---|---|---|---|
| M0.1 | App skeleton: config load, `.espec/state.sqlite`, `OpenDurable()`, session lock, view boundary, one fake-stage job created by a test-only entry point, `espec init`, `espec status [--json]` read-only. | `src/app/open.ts`, `src/app/view.ts`, `src/app/dashboard.ts`, `src/cli.ts`, `src/config.ts` | `espec` opens, `espec status` prints the same jobs as of open, a second `espec` exits `ESPEC_RUNNING`, closing mid-fake-stage and reopening resumes the same `attemptId`. |
| M0.2 | Dispatcher + `JobQueue` + attention + notify + park-on-close. | `src/jobs/dispatcher.ts`, `src/jobs/queue.ts`, `src/app/notify.ts`, `src/app/slash.ts` | One slot: a third queued plan stays queued; on job end the next starts one commit later; queue survives close; all five enqueue refusals; bell fires once per `(jobId, state, attemptId)`. |
| M1.1 | Planning view, `/commit plan`, plan approval, export. | `src/app/chat.ts`, `src/app/slash.ts`, `src/domain/types.ts` | Exported `.espec/plans/<planId>.md` content hash equals the record's `contentHash`; `/approve plan --rev 1` binds it; `sourceConversationId` points at a real conversation. |
| M1.2 | Main assistant: registry, READ tools, A1 test, cheap model + compaction config. | `src/assistant/tools.ts`, `prompts/main.md` | `espec chat` answers status without any write; the A1 test fails when an `approve` stub is added to the registry. |
| M2.1 | Real RED: materialization, host capture, `specHash`. | `src/job/red.ts`, `src/workspace/*`, `prompts/red.md` | Same dir captured twice → same OID; `specHash` stable across re-runs; RED reaches `red_awaiting_approval` unattended. |
| M2.2 | `/approve spec <hashPrefix>` with typed confirmation; `HASH_MISMATCH`. | `src/app/slash.ts`, `src/job/root.ts` | A 12-char prefix is required; a wrong prefix is a typed refusal with no writes; approval is claimed exactly once. |
| M3.1 | GREEN + candidate materialization + check runner + `proof.json` + verdicts. | `src/job/green.ts`, `src/job/prove.ts`, `src/checks/run.ts` | GREEN dir has no spec path; PROVE dir has the approved bytes; zero-exit-empty-log → `inconclusive`; nonzero → `failed_assertion`. |
| M3.2 | `/retry <stage> [--note]`, attempt limits, `needs_human` motives on the dashboard. | `src/app/slash.ts`, `src/app/dashboard.ts` | Each §16.2 reason renders with its resolving command; note appears in the job detail and in the next attempt's prompt; `MAX_ATTEMPTS` blocks a model-initiated retry. |
| M4.1 | `/promote` + refusal matrix + crash tests + ACT tools. | `src/promote.ts`, `src/assistant/tools.ts`, `tests/crash/*` | All six refusals leave refs untouched; the four ACT tools refuse without an approval; both §16.6 windows pass with the app reopened between runs. |

## 19. Definition of done

1. `espec init` on `fixtures/demo-repo` writes `espec.json` and `.espec/`.
2. `espec` opens a dashboard on an initialized project; `espec` a second time exits `ESPEC_RUNNING` with a hint.
3. plan → approve plan → a queued job reaches `red_awaiting_approval` unattended.
4. A queued job starts automatically when the slot frees, one commit after the previous job's terminal commit.
5. The dashboard bells within one `ui.refreshMs` of a job entering an attention condition, once per `(jobId, state, attemptId)`.
6. `espec plan` produces a `Plan` whose record `contentHash` equals the hash of the exported `.espec/plans/<planId>.md`.
7. `/approve spec` prints a full hash, requires typing the hash prefix, and a wrong prefix writes nothing.
8. The Main assistant cannot approve, promote, or abort — asserted by a test, not by a prompt.
9. Closing and reopening the app loses no committed state: job, queue, approvals, attempts, and proofs all survive; only the notify debounce is lost.
10. GREEN runs in a directory where every configured spec path is absent.
11. `proof.json` exists with per-check logs, hashes, and a verdict.
12. A zero-exit, empty-log check fails closed.
13. All six promotion refusals are covered by tests, and refs are unchanged after each.
14. A human can run the loop on the demo fixture and cannot reach `promoted` without a passed proof bound to the exact commit they reviewed.
15. `espec status` and `espec log` work while the app runs, and both are read-only.

## 20. Out of scope

| Not in the MVP | Why | Returns at |
|---|---|---|
| Headless daemon / app runs without a terminal | The app process is the single writer; a daemon is a supervision problem with no MVP user | post-MVP · service lane — `docs/research/05`, `docs/research/08` |
| Unix socket, RPC, multi-client attach, auth | Single process; the plain-value boundary is what makes this an isolated addition later | post-MVP · service lane — `docs/research/05`, `docs/research/08` |
| Parallel GREEN, multiple slots, integration lane | One slot; the candidate is the GREEN capture | post-MVP · parallel-GREEN lane — `docs/research/04` |
| `sbx` sandbox, `pi-env` bridge, toolchain image, network policy | The trust model is unchanged (§3) | post-MVP · sandbox lane — `docs/research/02`, `docs/research/03` |
| Artifact store + hook manifest/observation protocol | Not needed until execution is sandboxed or parallel | post-MVP · sandboxed or parallel execution — `docs/research/06` |
| Job priorities, reservations, admission, preemption, concurrent jobs | One slot makes them meaningless | post-MVP · admission lane |
| Retention refs, export, cleanup | Workspaces and attempt commits are retained on purpose | post-MVP · retention lane |
| Web GUI | The TUI is enough for one operator | backlog |
| Notification channels beyond bell + argv command | Bell plus an argv hook covers "tell me" without an integration surface | backlog |
| Dashboards beyond text (charts, sparklines, graphs) | A status line and a job list answer the questions asked | backlog |
| Config migration framework | Unknown fields are rejected; a project starts fresh | backlog |
| Caches or UI prefs in `.espec/` | No second truth (§11) | never |

**Rule that keeps deferral honest:** re-add a deferred mechanism only together with the test that motivated it. A mechanism that arrives without its test is a mechanism nobody can justify.

## 21. Verified vs assumed

Checked against `node_modules/@earendil-works/pi-durable/README.md` (1.7.0) and `package.json` in this repo.

| # | Claim | State |
|---|---|---|
| 1 | `@earendil-works/pi-tui` is **not** a dependency of this repo. `node_modules/@earendil-works/` contains only `chord`, `pi-ai`, `pi-durable`; the root `package.json` declares those three at `^1.7.0`. | **Verified.** Add `@earendil-works/pi-tui` at the same version line and confirm its 1.7.0 API surface (`TuiAltScreen`, `TuiMainScreen`, `Editor`, `VStack`/`HStack`, `ScrollView`) before coding. `docs/research/05` describes it; that description is not a substitute for the installed types. |
| 2 | `harness.watchTaskGraph(ctx)` exists, is live-only (terminal tasks leave the graph), and node status `sleeping` carries the `signals` keys. | **Verified in README** ("Task Graph"). |
| 3 | A read-only Harness opens beside a live writer; writes, `resume()`, and task-running calls reject with `ReadOnlySession`; the value is the state at open. | **Verified in README** ("Persist and Resume", "Storage"). SQLite opens normally; the read-only option is on `Harness.open`, not the storage. |
| 4 | A task can create a child task and commit a `waiting` checkpoint in the same commit; `policy: "allSettled"` resumes when all children end. | **Verified in README** ("Child Tasks", whose example does exactly this). Re-verify locally at M0.2 with the real dispatcher. |
| 5 | `background: true` is a boundary and is a conversation-owned-task concept. A child task cannot be background (recorded as locally verified in `docs/research/01`; the 1.7.0 README says nothing either way about children). | **Partially verified.** Nothing in this design depends on the restriction: the job is a child of the dispatcher, and the dispatcher lives outside Main's conversation, so `Main.abort()` cannot reach it. Informational only. |
| 6 | SIGKILL/reopen resumes a sleeping task and a pending task; a close re-sends a stopped model request rather than treating it as a crash. | **Verified in README** ("Persist and Resume", "Failures and Recovery": "A close is not a crash"). Re-verify with a sleeping job at M0.2. |
| 7 | The editor can intercept input before a model turn, so slash commands never reach the model. | **Assumed.** pi-durable documents no such feature in 1.7.0; this is pi-tui/editor behavior and must be verified at M0.2. **Fallback:** a pre-submit check in `src/app/slash.ts` — weaker, but still no model-facing tool. |
| 8 | A pid lock file is sufficient to refuse a second interactive instance. | **Assumed.** pi-durable documents no cross-process write lock; pid reuse and races must be handled at M0.1. **Fallback:** treat a suspicious lock as live and tell the operator which pid to inspect. |
| 9 | `settings.restartLimit` (default 5) ends a repeatedly crashing task as `faulted`/`interrupted` and reaches `onReport`. | **Verified in README** ("Failures and Recovery"). |

Open questions, both resolvable at M0.1 without redesign: rows 7 and 8.

## 22. Session entry point (M0.1)

Each session starts fresh. Paste this as the task:

> Read `docs/MVP.md` in full. We are at milestone **M0.1**. Re-read §3, §12, §16.4, §17 and §21 only when M0.1 needs them. Implement M0.1 exactly as defined in §18 and stop when its acceptance criterion and tests pass.

**M0.1 in scope**

- `espec.json` load and strict validation, including the `ui` and `limits.maxQueueDepth` additions and the `configHash`-excludes-`ui` rule with a test (§12).
- `.espec/state.sqlite` via `@earendil-works/pi-durable` 1.7.0; one ownerless `espec.jobs` conversation; one `espec.jobqueue` doc; a fake-stage `espec.feature-job` task kind from config.
- `src/app/open.ts` `OpenDurable()`: pid lock, `Harness.open`, registry, `resume()`; `ESPEC_RUNNING` on a second instance.
- `src/app/view.ts` `DurableView`/`DurableController` with the plain-value rule; `src/app/dashboard.ts` reading job list, queue, and notice ring.
- CLI: `espec`, `espec init`, `espec status [--json]` (read-only open), and the one-line `espec run` removal message.
- Tests: park-on-close resume, `ESPEC_RUNNING`, `espec status` read-only rejection of a write, dashboard renders a job created by a test-only entry point (the queue arrives at M0.2).

**M0.1 explicitly out**

- `espec plan`, `espec chat`, slash commands, notify, the dispatcher loop, and real stages (M0.2+).
- Any daemon, socket, RPC, or second writer.
- Any record beyond §10 plus `JobQueue`.
- Any `sbx`, sandbox, bridge, container, or network code.

**Setup facts, to verify rather than trust:** the root `package.json` declares `@earendil-works/pi-durable`, `@earendil-works/pi-ai`, and `@earendil-works/chord` at `^1.7.0`; `pnpm` is the package manager (`pnpm-workspace.yaml`, `devEngines.packageManager`); `@earendil-works/pi-tui` is **not** installed and must be added at the same line. Record the installed versions in the session notes before coding, and confirm the assumptions in §21 rows 5, 7, and 8 (and re-confirm rows 3, 4, and 6 against the installed tree).
