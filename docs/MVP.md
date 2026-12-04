# MVP — the app surface (build order)

> **Status:** Accepted 2026-12-04 by decisions D4–D11 (§2.1); approval record in §20. This is the only active plan and build order. It supersedes the v1 plan — whose CLI surface, process model, milestones and narrative were dropped and whose preserved mechanical detail lives in `docs/SPEC.md`. Build starts at milestone M0.1 (§15). Nothing described here is implemented.
> **Preserved by reference, unchanged:** `docs/SPEC.md` §4 trust model and I1–I7; §7 workspaces, materialization, host capture and `specHash` (A-MVP-7..9); §8 config rules (argv arrays, env allowlist, `configHash`); §9 PROVE and A-MVP-11..13; §10 promotion and its refusal matrix; §11.3 the two crash windows.
> **Reading rule:** read §1–§3 here, then the preserved sections in `docs/SPEC.md` as cited. The proof loop is not re-specified; only the process that hosts it changes.

## 1. Status and relationship to SPEC.md

`SPEC.md` is the preserved mechanical spec of the v1 proof loop — trust model, records, workspaces, PROVE, promotion. v2 keeps that loop byte for byte and replaces the host: a long-lived single-process app with a dashboard, a planning view, a Main assistant, and a one-slot queue. The v1 CLI surface, process model, milestones and narrative are gone, not preserved.

| Topic | SPEC.md section | v2 treatment |
|---|---|---|
| Why / evidence base | §1 | Removed. Historical narrative; not kept. |
| Loop, states | §2.1, §2.2 | Preserved. State machine identical. |
| CLI surface | §2.3 | **Amended** in full. See §4. |
| Process model | §2.4 | **Amended** in full. See §3. |
| What MVP is not | §3 | Superseded by §17, which is narrower (the app ships; the daemon, sandbox, parallel GREEN stay out). |
| Trust model, I1–I7 | §4 | Preserved by reference. I8–I10 added in §12. |
| Domain records A-MVP-1..6 | §5 | **Grown** (§9): one field, one record, one derived value. No removals. |
| Durability, transition table | §6 | Preserved, with the job-creation trigger moved from `espec run` to the dispatcher (§8). `PROJECT_BUSY` replaced by the queue (§8). |
| Workspaces, capture, `specHash` | §7 | Preserved by reference. Untouched. |
| Config | §8 | **Grown** (§11): `agents.main`, `agents.plan`, `ui`, `limits.maxQueueDepth`. Rules unchanged. |
| PROVE, A-MVP-11..13 | §9 | Preserved by reference. Untouched, including `proof.json`'s exact path. |
| Promotion | §10 | Preserved by reference. Reached by slash command instead of a CLI verb (§4). |
| Failure, retry, crash windows | §11 | §11.1–§11.2 preserved; §11.3 preserved and argued to still be sufficient (§2.2). Ops delta in §13. |
| File layout | §12 | **Grown** (§14). Existing modules keep their paths. |
| Milestones | §13 | **Milestone tables replaced** (§15); the definition-of-done list is kept. The proof loop orders the work; the UI does not. |
| Deferred list | §14 | Preserved; v2's own exclusions in §17. |
| Decisions D1–D3 | §15 | Moved to §2.1 and still binding. D4–D10 live there too. |
| Session entry point | §16 | Replaced by §19 (M0.1). |

## 2. What changed and why

v1's loop is a foreground batch process with a CLI-only approval surface. v2 keeps the identical proof loop — plan, approve plan, RED, host capture, approve exact spec hash, GREEN with specs physically absent, PROVE on a fresh materialization, CAS promote — and changes the host: a long-lived app owns the Harness; the human sees a dashboard, plans in a conversation, and asks a lean assistant about status; jobs queue behind one slot instead of failing with `PROJECT_BUSY`.

The cost is stated once, plainly: **nothing runs while the app is closed**, and nothing can notify (`D4`). That is the same trade the v1 batch tool made, relocated from `espec run` to the app. No fiction about keepalive, no daemon.

### 2.1 Decisions D1–D11

D1–D3 are inherited from the v1 plan and still bind; D4–D11 are this plan's.

**D1–D3 (inherited, still binding)**

| ID | Decision | Consequence |
|---|---|---|
| D1 | **Archive the old plans.** Freeze plans 01–06 and sessions 07–12 into `docs/archive/`, and make `docs/MVP.md` the only active plan. | *Consequence:* the build order was §13, now §15 of this document; the archive becomes reference, not instruction. — amended by D10: the archive itself was deleted. |
| D2 | **Agents run on the host in MVP.** `sbx` is deferred to M4. | *Consequence:* we accept the loss of host-fallback protection; the trust assumption in §4 is explicit and recorded. |
| D3 | **One GREEN worker in MVP.** The candidate is the captured GREEN commit; the integration lane is deferred. | *Consequence:* no merge-tree candidate, no conflict resolution path, no parallel-worker state to model. |

**D4–D11**

| ID | Decision | Consequence |
|---|---|---|
| D4 | **Park on close.** The app process owns the Harness (single writer). Closing stops invocations without writing outcomes (`harness.close()` semantics); reopening resumes tasks as pending. No headless daemon in v2. | Nothing runs and nothing notifies while the app is closed. A close is not a crash: a model request it stopped is re-sent on reopen. |
| D5 | **One app process, three view entry points.** `espec [<path>]` = dashboard; `espec plan "<goal>" \| <file.md>` = planning view; `espec chat` = Main view. Same binary, same process, one `OpenDurable()`. Views switch in-app by hotkey/slash. A second interactive instance is refused with `ESPEC_RUNNING`. No socket, no RPC, no service supervision. | Rationale: pi's reference durable app (v1.0.0 `packages/coding-agent/src/experimental/durable`) is single-process with a plain-value `DurableView`/`DurableController` boundary. Keeping that boundary is what makes a future socket/service split an isolated addition rather than a rewrite. |
| D6 | **Human authority never traverses a model.** Approve (plan/spec), promote, abort are slash commands the editor intercepts **before** the model sees input. Main has no approve/promote/abort tool. It may recommend ("hash `a3f1c8d92b6e`..., type `/approve spec a3f1c8d92b6e`") but cannot execute. | Preserves I1 and I5 by construction instead of by guard logic, and is less code than tool-confirmation flows. **Deviation recorded:** the request for v2 listed "an assistant that can drive the workflow" more permissively than the design allows. The assistant can start, queue, and retry; it can never approve, promote, or abort. |
| D7 | **Queue replaces `PROJECT_BUSY`.** One job slot (not configurable: no `slots` knob, no priorities, no reservations, no admission). FIFO queue of plan-approved plans in a durable doc. Implemented as an `espec.dispatcher` task owned by the ownerless `espec.jobs` conversation, creating one `espec.feature-job` **child** task per slot and committing `{ status: "waiting", on: [jobTaskId], policy: "allSettled" }`, then looping. | **Correction to `docs/research/01-pi-durable.md`:** that note concluded the job task needs `{ background: true }` to escape Main's abort. It does not. Background was only ever a way out from under a parent's abort, and a child task cannot be background (`docs/research/01-pi-durable.md` records that restriction as locally verified; the 1.7.0 README describes `background` as a boundary but states no rule about children either way, so treat it as unverified-but-avoided). The dispatcher lives in its own ownerless conversation, so aborting Main — a different conversation — never reaches the job. Same guarantee, fewer constraints. |
| D8 | **`.espec/` holds evidence and workspace trees; SQLite holds every fact needed to resume.** | Rule: if a fact exists in both, one copy is wrong. No mirrored status, no UI prefs, no caches in `.espec/`. `.espec/state.sqlite` is the single durable store; `.espec/` is gitignored entirely while `espec.json` and `prompts/` stay tracked. |
| D9 | **Main is a lean Project Assistant.** Cheap model, aggressive compaction, answers status questions from read-only tools (never from memory), reports rather than acts on anything irreversible. | No long agent loops in Main, no stage work in Main. See §7. |
| D10 | **Delete the superseded documents.** `docs/MVP.md` is reduced to `docs/SPEC.md` (preserved sections only); `docs/SKETCH_DESIGN.md` and `docs/archive/` are deleted. | *Consequence:* one plan, one spec, no contradictory build order; the deleted corpus stays recoverable from git (`git show 5e34055:docs/archive/...`, `git show 5e34055:docs/SKETCH_DESIGN.md`). |
| D11 | **The plan is named `MVP.md`.** Rename `docs/MVP-v2.md` → `docs/MVP.md`; the "v2" distinction died when v1's remaining content moved to `SPEC.md` (D10). | *Consequence:* one file name for the active plan again; all citations, the session entry point and the research index repointed. History is preserved by `git mv`. |

### 2.2 Invariant-preservation check

The app adds a TUI, two derived views, one queue doc, and two conversations. All of those are durable writes through the same commit line; none of them is a new external effect. Three additions sit outside the job state machine:

| Addition | Class | Verdict |
|---|---|---|
| `.espec/plans/<planId>.md` export | Idempotent file rewrite, same class as `proof.json` | Safe; recomputable from the `Plan` record. |
| `.espec/app.lock` (session lock) | Write-once on open, removed on close | Safe; recreatable, and a stale lock is detected and reclaimed (§3.3). |
| `ui.notify.command` argv execution | **Genuine new non-deterministic external effect** | Allowed, with the exception stated: it has no postcondition to reconcile. Its loss or duplication changes no durable fact and is bounded by the in-memory debounce (§5). It is not "run again on resume". If it ever becomes authoritative — e.g. "notified" stored as a fact — §11.3 grows a third window first. |

With that one exception named, no stage gains a non-deterministic effect, so SPEC.md §11.3's "two crash windows are enough" argument still holds exactly as written: capture is still a pure function of `(dir, baselineOid, jobId, attempt, stage)`, promotion is still one CAS, and `.espec/` writes are still idempotent.

## 3. Process and view architecture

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

### 3.1 The view boundary

| Rule | Statement |
|---|---|
| Values only | `DurableView` is a fold over plain JSON: job rows, queue rows, attention items, notice lines, the selected job's detail. No `Harness`, `Conversation`, `Tx`, or task handle crosses the boundary. |
| One command queue | Every view-originated intent is a plain value (`{ type: "approve-spec", hashPrefix }`, `{ type: "select", jobId }`, `{ type: "retry", stage, note }`) pushed onto one queue and executed in order. Two intents never interleave. |
| Rendering | The view subscribes to the sources it needs (`harness.watchTaskGraph`, conversation watches, doc watches) and re-renders on each commit value. There is no polling loop and no state cached outside a watch value. |
| Not the only writer | Model-driven writes (tools, stage tasks) commit through the Task runtime, which is already serialized by the Harness commit line. The controller queue is for human intents, not a global write lock, and must not be described as one. |
| Model is downstream | Slash commands are consumed by `src/app/slash.ts` from the editor before a submission is formed. A `/approve` never becomes a `pi.user` entry and never reaches a model (D6). |

### 3.2 Views

| View | Renderer | Entry | Notes |
|---|---|---|---|
| Dashboard | `TuiAltScreen` | `espec [<path>]` | Application-owned scrolling; the default view (§5). |
| Chat (Main) | `TuiMainScreen` | `espec chat` | Preserves terminal scrollback. Transcript is the Main conversation's watch value. |
| Plan | `TuiMainScreen`, same component as Chat | `espec plan ...` | Different conversation, different slash-command set (`/commit plan`). |

Hotkeys `F1` dashboard, `F2` chat, `F3` plan, plus `/dashboard`, `/chat`, `/plan`. The active view is in-memory only; reopening the app starts on the dashboard (D8: no UI prefs in `.espec/`).

### 3.3 Locking, second instances, and the read-only verbs

| Concern | v2 behavior |
|---|---|
| Session lock | `OpenDurable()` writes `.espec/app.lock` = `{ pid, startedAt, version }` after a successful `Harness.open`, and removes it on close. **This is our code, not a pi-durable feature**: pi-durable documents "one process writes a storage at a time" and no cross-process write lock, so the lock must be explicit. |
| Second interactive instance | Refused: `ESPEC_RUNNING` plus `Another espec app owns .espec/state.sqlite (pid 4812, started 14:02). Open the dashboard there: F1. Or run \`espec status\`.` Exit non-zero, write nothing. |
| Stale lock | If the recorded pid is not alive (`process.kill(pid, 0)` throws `ESRCH`), reclaim the lock, print one notice line, continue. Recorded as an assumption to verify at M0.1 (pid reuse). |
| `espec status [--json]` while the app runs | Opens the Harness with `{ readOnly: true }`, which pi-durable supports beside a live writer (SQLite file locks). Every write, `resume()`, and task-running call rejects with `ReadOnlySession`. The value is the state at open — a snapshot, not a live view. |
| `espec log <job>` while the app runs | Same read-only open; reads durable records plus the log files they reference. No writes. |
| `espec approve` / `retry` / `promote` while the app runs | Refused with `ESPEC_RUNNING` and the slash-command equivalent (`/approve spec a3f1c8d92b6e`). They are fallback verbs for a closed app. |
| Live view of another process's commits | Not offered. A `readOnly: true` Harness holds the state committed at open, and pi-durable documents no cross-process live watch, so `status` says "snapshot at open" and nothing pretends to be live. |

## 4. CLI surface

| Command | Effect | Durability / read-only note | Writes? |
|---|---|---|---|
| `espec [<path>]` | Open the app on the dashboard. `<path>` selects the project root (default cwd). `OpenDurable()` = lock, `Harness.open`, registry, `resume()`. | Resumes work the last process left; uncommitted progress is lost as in SPEC.md §11.3. | Yes (owner) |
| `espec plan "<goal>"` \| `espec plan <file.md>` | Open the app in the planning view, creating and seeding an ownerless `espec.plan-<id>` conversation. | Conversation created in one commit before the first model turn. | Yes (owner) |
| `espec chat` | Open the app in the Main assistant view. | Reuses the existing Main conversation, or creates it. | Yes (owner) |
| `espec init` | Write `espec.json`, `.espec/`, open SQLite, create `espec.jobs`. | Idempotent; refuses to overwrite a differing config (`CONFIG_EXISTS`). | Yes |
| `espec status [--json]` | Print jobs, queue, attention, last proof summary. | `Harness.open(..., { readOnly: true })`; snapshot as of open. | No |
| `espec log <job>` | Print stage logs, check logs, verdict, operator notes for a job/attempt. | Read-only open; reads files referenced by durable records. | No |
| `espec approve plan [--rev N]` | Fallback: write `Approval { kind: "plan", subjectHash }`. Refuses if the app is running. | Approval record first, signal after; crash between is recoverable (SPEC.md §6). | Yes |
| `espec approve spec` | Fallback: print the full `specHash`, write `Approval { kind: "spec" }`. | Same ordering. Never bundled with a stage start. | Yes |
| `espec retry <stage> [--note "<text>"]` | Fallback: new `attemptId` for `red`/`green`, optional advisory note (SPEC.md §11.2). | New attempt is explicit; prior attempts retained. Refuses with `ESPEC_RUNNING` if the app runs. | Yes |
| `espec promote <proofId>` | Fallback: CAS `update-ref` (SPEC.md §10). | Fails closed on any prerequisite. Refuses with `ESPEC_RUNNING` if the app runs. | Yes |
| `espec abort` | Fallback: mark the active job `cancelled`, abort owned tasks. | Durable terminal write. | Yes |
| `espec run` | **REMOVED** (superseded by D4/D5). | Prints one line and exits 1: `espec run is gone. Start the app with \`espec\`; jobs start from the dashboard or \`/start <planId>\`.` | No |

Fallback verbs exist so a broken TUI never traps the operator. They are the same host functions the slash commands call; no verb authors a proof (SPEC.md A-MVP-11, item 3).

## 5. The dashboard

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
| Attention banner | `Attention` (§9), derived | One line per attention item, with the exact slash command that resolves it. Empty when nothing needs a human. |
| Job list | `scanTasks({ kind: "espec.feature-job" })` + `watchTaskGraph` + `JobSnapshot` | One line per job: `jobId`, state, stage, attempt, reason. Newest first. |
| Selected-job detail | `JobSnapshot`, `Attempt`, `Proof` | Plan id/rev, baseline OID, attempt id, workspace path, timestamps, last operator note. |
| Notices | in-memory ring, 200 lines | Enqueue, start, finish, refusal, notify. Never durable state. |

### 5.1 Attention conditions (exhaustive)

| # | Condition | Source |
|---|---|---|
| 1 | A live task is `sleeping` on an `espec.*-decision` signal key (e.g. `espec.spec-decision:<attemptId>`) | `harness.watchTaskGraph` node status `sleeping` + `signals` keys |
| 2 | A `JobSnapshot` is in `needs_human` | durable record |
| 3 | A job's latest `Proof.verdict` is `failed_assertion` or `inconclusive` and the job is not `promoted` | durable record |
| 4 | `active === null` with a non-empty `JobQueue.queue` for two refresh intervals while the dispatcher is not `waiting` | queue doc + task graph. **Should be unreachable**; render it as a fault (`QUEUE_STALLED`), never as normal operation. |

Anything not in this table is not attention. No "new job" ping, no "job completed" ping — those are notices.

### 5.2 Notification

| Rule | Statement |
|---|---|
| Bell | Write `\x07` to the terminal when attention transitions from empty to non-empty (and when a *new* item joins a non-empty set). |
| Command | Optional `ui.notify.command` argv array, spawned once per transition with `cwd` = project root and no shell. Same rule as `checks.*`: argv arrays only, no shell strings, no interpolation. |
| Debounce | Notify at most once per `(jobId, state, attemptId)` transition, tracked **in memory only**. |
| Persistent state | None. Reopening the app may re-notify about work you already saw. That is intended, not a bug: the alternative is a stored "notified" fact, which D8 forbids and which would need its own crash window (§2.2). |
| Explicit non-feature | No notifications while the app is closed (D4). No desktop notifications, no webhooks, no email, no Slack. |

`ui.refreshMs` (default 250) is a render coalescing floor: watches may fire faster; the view renders at most once per interval. It is not a poll interval.

## 6. The planning view

A planning conversation is where a plan gets written; it holds no authority.

| Aspect | v2 behavior |
|---|---|
| Conversation | Ownerless conversation created in one commit, kind label `espec.plan-<seq>`, with a conversation-scoped doc `espec.plan-draft` = `{ goal, source: "goal" \| "file", sourcePath?, planId? }`. The draft doc is a pi-durable document, not a domain record. |
| Seed | The goal string as the first `pi.user` entry, or the contents of the markdown file path (read by host code, size-capped at 256 KiB, `PLAN_SEED_TOO_LARGE` beyond). |
| `/commit plan` | Writes the `Plan` record (new `planId` on first commit, `rev` incremented on later commits) into the `espec.plan` doc family **and** exports `.espec/plans/<planId>.md` in the same controller command. The record is authority; the export is evidence and may be deleted without loss. |
| Review | `espec_show_plan` (Main, §7) and the plan view read the record. The export exists for `git diff --no-index`, editors, and humans who do not want to open the app. |
| Provenance | `Plan.sourceConversationId` records the planning conversation, so approval and later review can point back to how the plan was written. |
| Approval | Unchanged: `Approval { kind: "plan", subjectHash }` (A-MVP-2) over `Plan.contentHash`, via `/approve plan [--rev N]` (default: latest committed rev). v1 parity: the hash is printed in full; plan approval does not require typing it. |
| No authority | The planning conversation has no approve/promote/abort tool and no writing tool for `Approval`, `Proof`, or `promote.*`. It produces a `Plan` and nothing else. |

## 7. The Main assistant (`espec chat`)

Persona: a lean Project Assistant. "What is the status?", "how is it going?" — answered from durable state, in a few lines. Cheap model, aggressive compaction (`compaction.enabled: true`, low `reserveTokens`, low `keepRecentTokens` per D9), and hard instructions: do not run stage work, do not loop, report and stop.

### 7.1 Tools — exactly this list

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
| `espec_retry_stage` | `jobId`, `stage`, `note` | Creates a new `attemptId`. The note is advisory per SPEC.md §11.2 and is never an approval. Refuses past `limits.maxAttempts` (`MAX_ATTEMPTS`) — the limit is not reachable from a model. |

**NEVER.** No tool exists for `approve` (plan or spec), `promote`, or `abort`. D6 is enforced twice: the editor intercepts `/approve`, `/promote`, `/abort` before a submission forms, and no such function is in the Main registry.

### 7.2 Requirements

| ID | Requirement |
|---|---|
| A1 | A unit test asserts the Main tool registry contains no approve, promote, abort, or ref-writing function — the mirror of SPEC.md §12's host-only-module rule. It walks the registry's exported tool names and the host modules they import. |
| A2 | Main answers status from READ tools, never from memory. The system prompt says so; `espec_status` is the first tool in its instructions. |
| A3 | Main gets a cheap model and aggressive compaction (D9). Model identity is config (`agents.main.model`), verified at M1.2. |
| A4 | Main must not run stage work: no agent loops, no repo-wide reading, no long tool sequences. `espec_log` is bounded for that reason. |
| A5 | Every ACT tool's refusal is a typed value returned to the model, so it can explain the refusal instead of retrying blindly. |

## 8. Queue and dispatcher

Replaces `PROJECT_BUSY` (SPEC.md §6 "Concurrency"). One slot, not configurable. No `slots` knob, no priorities, no reservations, no admission logic, no preemption — those are M5 work (§17).

### 8.1 Durable shape

Doc `espec.jobqueue` in the ownerless `espec.jobs` conversation:

```ts
interface JobQueue {
  version: 1;
  active: { jobId: string; planId: string; taskId: string } | null;
  queue: { planId: string; contentHash: string; queuedAt: string; requestedBy: "human" | "main" }[];
  nextSeq: number;            // queue sequence, monotonic
  wakeSeq: number;            // signal key counter for the dispatcher wake (§8.2)
  dispatcherTaskId: string | null;
}
```

`contentHash` is captured at enqueue time so a later plan revision does not silently inherit an approval for different content. `dispatcherTaskId` is written once, in the commit that creates the dispatcher task; enqueue uses it to signal the dispatcher without a scan.

### 8.2 Dispatcher task

`espec.dispatcher`, conversation-owned by `espec.jobs`, live for the lifetime of the project (never terminal). Phases:

| Phase | Commits | Next |
|---|---|---|
| `dispatch` | If `active === null` and `queue` is non-empty: pop one entry, `tx.createTask(FeatureJob, { jobId, planId, contentHash }, { ownership: { kind: "task", taskId: thisTask } })`, set `active`, and return `{ status: "waiting", checkpoint: { phase: "await" }, on: [jobTaskId], policy: "allSettled" }` in the same commit. If the queue is empty: commit `{ status: "sleeping", signals: [QueueChanged.key(String(wakeSeq))], until: now + 2000, checkpoint: { phase: "dispatch" } }` and increment `wakeSeq` in the same commit. | `await` / `dispatch` |
| `await` | Write `active = null`, then record one notice (`JOB_ENDED`, outcome from `runtime.outcomes`). Never writes `JobSnapshot` state; the job task owns that. | `dispatch` |

Rules:

- Enqueue wakes the dispatcher with `tx.signal(dispatcherTaskId, QueueChanged, String(wakeSeq), {}, ctx)` in the **same** commit as the queue edit, reading `wakeSeq` from the doc it just wrote. One key per sequence number sidesteps pi-durable's one-wait-per-key rule (a key is consumed by the wake that uses it). `until` is a 2 s safety net, not a poll: a lost signal costs at most one interval.
- The dispatcher **never** touches `JobSnapshot`, `Proof`, `Approval`, or refs. It moves queue entries and starts jobs. Everything else is the job's own workflow.
- The child job task is **not** `background: true` (D7 correction): it is a child of the dispatcher, and the dispatcher is not in Main's conversation, so `Main.abort()` cannot reach it. Background was only ever needed for that escape.
- A freed slot starts the next entry on the next `dispatch` phase, i.e. one commit after the job's terminal commit. No busy-wait.
- App close: nothing happens to the queue. It is durable, stays `active` with a live job task, and resumes when the app reopens — the job is `pending` until it runs (D4). Queue entries do not start while the app is closed.
- Opening the app runs `resume()`, which resumes the dispatcher and any non-terminal job (SPEC.md §6 restart semantics).

### 8.3 Enqueue-time refusals

| Refusal | Condition |
|---|---|
| `PLAN_NOT_APPROVED` | No `Approval { kind: "plan" }` with `subjectHash === entry.contentHash`. |
| `ALREADY_QUEUED` | That `planId` + `contentHash` is already in `queue`. |
| `ALREADY_ACTIVE` | That `planId` + `contentHash` is the active entry. |
| `MAX_QUEUE_DEPTH` | `queue.length >= limits.maxQueueDepth` (default 10). |
| `PLAN_NOT_FOUND` | `planId` resolves to no `Plan` record. |

`espec_start_job` bypasses the queue only when the slot is free; with a busy slot it returns `SLOT_BUSY` and the model can call `espec_queue_job`. There is no "start and jump the queue" path.

## 9. Domain changes (delta over A-MVP-1..6)

| Change | Detail |
|---|---|
| `Plan` gains `sourceConversationId: string` | Names the ownerless planning conversation (§6). Required, not optional: there is no data migration and v2 starts from an initialized project (§17). |
| New record `JobQueue` (§8.1) | Session doc family in `espec.jobs`. The only new stored record type. |
| `JobSnapshot` unchanged | Fields, states, and transition table are SPEC.md §6 verbatim. The only difference is who creates it: the dispatcher creates the job child task, and the job workflow (not `espec run`) writes the first `JobSnapshot`. State `created` still exists and is still transient. |
| `Attention` — derived, never stored | A view value computed from: (1) live task graph nodes that are `sleeping` on an `espec.*-decision` key; (2) `JobSnapshot.state === "needs_human"`; (3) latest `Proof.verdict` in `{failed_assertion, inconclusive}` on a non-promoted job; (4) `JobQueue.active === null` with a non-empty queue while the dispatcher is not `waiting`. Derivation inputs are all durable; nothing about attention is written. |
| `JobQueue` is not a job | It records queue position and the active slot. It never carries job state, stage, attempt, or proof — those stay in `JobSnapshot`. |

**Rule: no new stored record types beyond `JobQueue`.** A future need gets its own decision ID first, exactly as in SPEC.md §5.

## 10. Storage: `.espec/` vs SQLite

| Fact | Lives in | Notes |
|---|---|---|
| Conversations, transcripts, tasks, signals | SQLite (`espec.*` conversations and tasks) | Owned by pi-durable. Never mirrored. |
| `Plan` (all revs), `Approval`, `JobSnapshot`, `Proof`, `JobQueue` | SQLite durable docs | Authority. |
| SQLite file | `.espec/state.sqlite` | Single durable store (D8). |
| Stage work trees | `.espec/work/<jobId>/<attemptId>/` | Disposable; regenerable from `baselineOid` plus the agent's run. |
| Stage and proof check logs, `proof.json` | `.espec/jobs/<jobId>/...` | **Exact SPEC.md §9.1 path preserved**: `.espec/jobs/<jobId>/proof/<proofId>/proof.json`. §9 stays valid because the path did not move. |
| Plan exports | `.espec/plans/<planId>.md` | Evidence, latest rev only. |
| Session lock | `.espec/app.lock` | Ephemeral (§3.3). |
| `espec.json`, `prompts/` | Repo root, tracked | Not under `.espec/`. |

Rules:

1. **No second truth.** If a fact exists in both `.espec/` and SQLite, one copy is wrong. `proof.json` is **demoted to evidence/export**: the durable `Proof` record is authority. `promote` keeps cross-checking both (SPEC.md §10.3 `PROMOTE_CANDIDATE_MISMATCH` compares the attempt's `capturedOid` with `proof.candidateOid` and the on-disk hash with the recorded hash) — no invariant weakened, and a tampered export is a refusal, not a warning.
2. **No caches, no UI prefs, no mirrored status in `.espec/`.** Deleting everything under `.espec/` except `state.sqlite` loses evidence and workspaces, never a resumable fact.
3. `.gitignore` contains `.espec/` as a single line. `espec.json` and `prompts/` stay tracked. `espec init` appends that line if missing and never rewrites other entries.

## 11. Configuration (delta over SPEC.md §8)

```json
{
  "agents": {
    "red":  { "prompt": "prompts/red.md" },
    "green": { "prompt": "prompts/green.md" },
    "plan": { "prompt": "prompts/plan.md", "model": "<provider/plan-model>" },
    "main": {
      "prompt": "prompts/main.md",
      "model": "<provider/cheap-model>",
      "compaction": { "reserveTokens": 8192, "keepRecentTokens": 8000 }
    },
    "model": "<provider/stage-model>"
  },
  "ui": {
    "notify": { "bell": true, "command": ["<argv>"] },
    "refreshMs": 250
  },
  "limits": { "maxAttempts": 3, "maxQueueDepth": 10 }
}
```

| Rule | Statement |
|---|---|
| Argv arrays only | `ui.notify.command` obeys the same rule as `checks.*`: array of strings, no shell, no interpolation, spawned directly. A string is `CONFIG_ARGV_ARRAY`. |
| Unknown fields | Still rejected (`CONFIG_UNKNOWN_FIELD`); `ui` and `limits.maxQueueDepth` join the known set. |
| `configHash` scope | Covers execution-affecting config only: `spec`, `agents.*` model/prompt/compaction, `checks`, `ignore`, `promote`, `limits`. **`ui.*` is explicitly excluded** and listed as excluded in code, so changing a notification command cannot invalidate a proof. |
| Flag | The exclusion is a design detail to confirm at M0.1: either `configHash` skips the `ui` key, or the proof's `configHash` is computed over a canonical subset. Both are cheap; the choice must be recorded in `src/config.ts` with a test. |
| No `slots` knob | Slot count is 1 and not configurable (D7). Absence is deliberate; adding it creates a config-migration question and a parallelism question at once. |

## 12. Invariants

I1–I7 are unchanged and preserved by reference (`docs/SPEC.md` §4.1). Added:

| ID | Invariant | Enforced by |
|---|---|---|
| I8 | **Human-authority actions are unreachable from the model.** Approve, promote, and abort cannot be performed by any agent path. | `src/app/slash.ts` intercepts the input before a submission forms; the Main registry contains no such function; a unit test asserts both (A1, §7.2). No tool-confirmation flow exists to bypass. |
| I9 | **One writer process.** A second interactive instance is refused (`ESPEC_RUNNING`); every read-only verb opens with `readOnly: true`, and writes then reject with `ReadOnlySession`. | `.espec/app.lock` + `Harness.open(..., { readOnly: true })`; no code path opens the storage read-write outside `OpenDurable()`. |
| I10 | **`.espec/` holds no fact that is not derivable from durable state**, except write-once evidence blobs (`proof.json`, check logs) and workspace trees. | Review rule plus the §10 table; any new file under `.espec/` must cite its durable authority. |

## 13. Failure and ops delta

### 13.1 `needs_human` on the dashboard

Reason taxonomy is SPEC.md §11.1; the dashboard prints the reason verbatim plus the resolving command.

| Reason | Dashboard line | Resolve with |
|---|---|---|
| `AGENT_FAILED` | `red agent failed: <one-line detail>` | `/retry red --note "<what to change>"` |
| `CHECK_FAILED` | `checks.red 1 exit 1: pnpm test - see /log` | `/retry red` or `/abort` |
| `CHECK_INCONCLUSIVE` | `proof inconclusive: check 2 exit 0, empty log` | `/retry green` (new attempt) |
| `CAPTURE_FAILED` | `capture failed: <code> (dir retained)` | `/retry <stage>` after inspecting `.espec/work/...` |
| `SYMLINK_REJECTED` / `SPEC_ABSENT_CHECK_FAILED` | `capture refused: <code>` | `/retry <stage>`, fix the repo |
| `HASH_MISMATCH` | `approved a3f1c8d9..., current 7c2e0b14...` | `/approve spec 7c2e0b14...` (exact typed prefix) |
| `MAX_ATTEMPTS` | `attempt limit 3 reached` | edit `espec.json` (deliberate speed bump) |

### 13.2 App killed mid-run

| Situation | After reopen |
|---|---|
| Job running, agent mid-turn | Task is `pending`; `resume()` runs it from the last checkpoint. The stage reruns; the killed attempt never captured (SPEC.md §11.3 window 1). |
| Job sleeping on an approval signal | Still `sleeping`; the dashboard shows attention #1; the approval written before the crash is adopted (SPEC.md §6 "Approval wait"). |
| Capture or promotion in flight | Deterministic recompute and compare (window 2). Promotion is one CAS: either already applied or applied again. |
| Queue with `active` set | Unchanged. The dispatcher resumes, waits on the same job task, and the slot is not double-filled. |
| Repeated crashes | pi-durable counts restarts per task; at `settings.restartLimit` (default 5) the task ends `faulted`/`interrupted` and reaches `onReport`. The dashboard shows `needs_human` with that reason. |
| Notify debounce | **Lost**, because it is in memory (§5.2). The app may re-notify once. Intended. |

### 13.3 Not possible in v2

A **stale or read-only dashboard is not a case.** Exactly one process owns the Harness, and the dashboard renders from that process's live watches. The only read-only views are `espec status` and `espec log`, which are one-shot commands, not dashboards. If `espec status` runs while the app is open it prints a snapshot as of open and says so; it never claims to be live.

## 14. File layout (delta over SPEC.md §12)

```
src/
  app/
    open.ts        OpenDurable: lock file, Harness.open, registry, resume,
                   view selection by argv
    view.ts        DurableView / DurableController types; plain-value only
    dashboard.ts   alt-screen dashboard, attention banner, job list (§5)
    chat.ts        chat component; shared by `espec chat` and `espec plan`
    slash.ts       slash parsing; human-only handlers (approve/promote/abort)
    notify.ts      attention watcher, bell + argv command, in-memory debounce
  jobs/
    dispatcher.ts  `espec.dispatcher` task, slot loop (§8.2)
    queue.ts       JobQueue doc read/write, enqueue refusals (§8.3)
  assistant/
    tools.ts       READ + ACT tools, host-side approval gate (§7.1)
prompts/
    main.md, plan.md  lean Main prompt (D9); planning conversation prompt
tests/
    app/              registry authority (A1), park-on-close, ESPEC_RUNNING,
                      attention derivation, notify debounce
    jobs/             queue refusals, dispatcher slot handoff, queue survives close
```

Everything else from SPEC.md §12 keeps its path: `src/cli.ts` is amended (view selection, `ESPEC_RUNNING`, read-only fallbacks, the `run` removal), and `src/job/*`, `src/workspace/*`, `src/checks/*`, `src/promote.ts`, `src/durable/*`, `src/config.ts` are untouched in responsibility.

**Host-only module rule (extended).** No module reachable from an agent-facing path may carry spec, proof, or promotion authority. `job/prove.ts`, `promote.ts`, `workspace/spec-hash.ts`, `workspace/capture.ts` are host-only, and the tool registry imports none of them. v2 extends the rule to `assistant/tools.ts`: its approval check is a **host function it calls**, not a function it exports to the model, and the A1 test asserts the registry has no approve/promote/abort/ref-writing entry.

## 15. Milestones

The order is set by the proof loop; the UI trails it. Nine phases. That number is itself the point: v1 planned 7 and the roadmap before it planned ~70. A plan that grows because the invariant surface grows is the failure this document exists to avoid.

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
| M3.2 | `/retry <stage> [--note]`, attempt limits, `needs_human` motives on the dashboard. | `src/app/slash.ts`, `src/app/dashboard.ts` | Each §13.1 reason renders with its resolving command; note appears in the job detail and in the next attempt's prompt; `MAX_ATTEMPTS` blocks a model-initiated retry. |
| M4.1 | `/promote` + refusal matrix + crash tests + ACT tools. | `src/promote.ts`, `src/assistant/tools.ts`, `tests/crash/*` | All six refusals leave refs untouched; the four ACT tools refuse without an approval; both §11.3 windows pass with the app reopened between runs. |

## 16. Definition of done (app surface)

1. `espec` opens a dashboard on an initialized project; `espec` a second time exits `ESPEC_RUNNING` with a hint.
2. A queued job starts automatically when the slot frees, one commit after the previous job's terminal commit.
3. The dashboard bells within one `ui.refreshMs` of a job entering an attention condition, once per `(jobId, state, attemptId)`.
4. `espec plan` produces a `Plan` whose record `contentHash` equals the hash of the exported `.espec/plans/<planId>.md`.
5. `/approve spec` requires typing the hash prefix; a wrong prefix writes nothing.
6. The Main assistant cannot approve, promote, or abort — asserted by a test, not by a prompt.
7. Closing and reopening the app loses no committed state: job, queue, approvals, attempts, and proofs all survive; only the notify debounce is lost.
8. SPEC.md §13 items 4–8 still hold unchanged: spec paths absent in GREEN, `proof.json` with per-check logs and verdict, zero-exit-empty-log fails closed, all six promotion refusals leave refs untouched, and no path reaches `promoted` without a passed proof bound to the reviewed commit.
9. `espec status` and `espec log` work while the app runs, and both are read-only.

## 17. Explicitly out of scope for v2

| Not in v2 | Why | Returns at |
|---|---|---|
| Headless daemon / app runs without a terminal | D4: the app process is the single writer; a daemon is a supervision problem with no MVP user | M5 service |
| Unix socket, RPC, multi-client attach | D5: single process; the plain-value boundary is what makes this an isolated addition later | M5 service |
| Parallel GREEN, multiple slots, integration lane | D7: one slot; the candidate is the GREEN capture (D3) | M4 parallel GREEN |
| `sbx` sandbox, `pi-env` bridge, toolchain image, network policy | Trust model unchanged (D2, SPEC.md §4) | M4 sandbox |
| Web GUI | TUI is enough for one operator | backlog |
| Notification channels beyond bell + argv command | Bell plus an argv hook covers "tell me" without an integration surface | backlog |
| Dashboards beyond text (charts, sparklines, graphs) | A status line and a job list answer the questions asked | backlog |
| Job priorities, reservations, admission, preemption | One slot makes them meaningless | M5 admission |
| Config migration framework | Unknown fields are rejected; v2 starts fresh | backlog |
| Caches or UI prefs in `.espec/` | D8: no second truth | never |

## 18. Verified vs assumed before M0.1

Checked against `node_modules/@earendil-works/pi-durable/README.md` (1.7.0) and `package.json` in this repo.

| # | Claim | State |
|---|---|---|
| 1 | `@earendil-works/pi-tui` is **not** a dependency of this repo. `node_modules/@earendil-works/` contains only `chord`, `pi-ai`, `pi-durable`; the root `package.json` declares those three at `^1.7.0`. | **Verified.** Add `@earendil-works/pi-tui` at the same version line and confirm its 1.7.0 API surface (`TuiAltScreen`, `TuiMainScreen`, `Editor`, `VStack`/`HStack`, `ScrollView`) before coding. `docs/research/05` describes it; that description is not a substitute for the installed types. |
| 2 | `harness.watchTaskGraph(ctx)` exists, is live-only (terminal tasks leave the graph), and node status `sleeping` carries the `signals` keys. | **Verified in README** ("Task Graph"). |
| 3 | A read-only Harness opens beside a live writer; writes, `resume()`, and task-running calls reject with `ReadOnlySession`; the value is the state at open. | **Verified in README** ("Persist and Resume", "Storage"). SQLite opens normally; the read-only option is on `Harness.open`, not the storage. |
| 4 | A task can create a child task and commit a `waiting` checkpoint in the same commit; `policy: "allSettled"` resumes when all children end. | **Verified in README** ("Child Tasks", whose example does exactly this). Re-verify locally at M0.2 with the real dispatcher. |
| 5 | `background: true` is a boundary and is a conversation-owned-task concept. A child task cannot be background. | **Partially verified:** README describes the boundary and documents no child use; `docs/research/01` recorded the restriction as locally verified. The v2 design does not depend on the restriction (D7), so this is informational. |
| 6 | SIGKILL/reopen resumes a sleeping task and a pending task; a close re-sends a stopped model request rather than treating it as a crash. | **Verified in README** ("Persist and Resume", "Failures and Recovery": "A close is not a crash"). Re-verify with a sleeping job at M0.2. |
| 7 | The editor can intercept input before a model turn, so slash commands never reach the model. | **Assumed.** pi-durable has no such feature documented in 1.7.0; this is pi-tui/editor behavior and must be verified at M0.2. If it cannot be verified, D6 falls back to a pre-submit check in `slash.ts` — weaker, but still no model-facing tool. |
| 8 | A pid lock file is sufficient to refuse a second interactive instance. | **Assumed.** pi-durable documents no cross-process write lock; pid reuse and races must be handled at M0.1. |
| 9 | `settings.restartLimit` (default 5) ends a repeatedly crashing task as `faulted`/`interrupted` and reaches `onReport`. | **Verified in README** ("Failures and Recovery"). |

## 19. Session entry point

Each session starts fresh. Paste this as the task:

> Read `docs/MVP.md` in full. We are at milestone **M0.1**. Read `docs/SPEC.md` §4, §7, §8, §9, §10 and §11.3 only when M0.1 needs them. Implement M0.1 exactly as defined in §15 and stop when its acceptance criterion and tests pass.

**M0.1 in scope**

- `espec.json` load and strict validation, including the `ui` and `limits.maxQueueDepth` additions and the `configHash`-excludes-`ui` rule with a test (§11).
- `.espec/state.sqlite` via `@earendil-works/pi-durable` 1.7.0; one ownerless `espec.jobs` conversation; one `espec.jobqueue` doc; a fake-stage `espec.feature-job` task kind from config.
- `src/app/open.ts` `OpenDurable()`: pid lock, `Harness.open`, registry, `resume()`; `ESPEC_RUNNING` on a second instance.
- `src/app/view.ts` `DurableView`/`DurableController` with the plain-value rule; `src/app/dashboard.ts` reading job list, queue, and notice ring.
- CLI: `espec`, `espec init`, `espec status [--json]` (read-only open), and the one-line `espec run` removal message.
- Tests: park-on-close resume, `ESPEC_RUNNING`, `espec status` read-only rejection of a write, dashboard renders a job created by a test-only entry point (the queue arrives at M0.2).

**M0.1 explicitly out**

- `espec plan`, `espec chat`, slash commands, notify, the dispatcher loop, and real stages (M0.2+).
- Any daemon, socket, RPC, or second writer.
- Any record beyond SPEC.md §5 plus `JobQueue`.
- Any `sbx`, sandbox, bridge, container, or network code.

**Setup facts, to verify rather than trust:** the root `package.json` declares `@earendil-works/pi-durable`, `@earendil-works/pi-ai`, and `@earendil-works/chord` at `^1.7.0`; `pnpm` is the package manager (`pnpm-workspace.yaml`, `devEngines.packageManager`); `@earendil-works/pi-tui` is **not** installed and must be added at the same line. Record the installed versions in the session notes before coding, and confirm the assumptions in §18 rows 5, 7, and 8 (and re-confirm rows 3, 4, and 6 against the installed tree).

## 20. Approval record

- [x] **D4 — Park on close.** Single writer process; closing stops invocations without writing outcomes; reopening resumes. *Consequence:* nothing runs and nothing notifies while the app is closed. Accepted as the same trade the v1 batch tool made, relocated from `espec run` to the app.
- [x] **D5 — One app process, three view entry points.** `espec`, `espec plan`, `espec chat`; second instance refused with `ESPEC_RUNNING`; no socket, no RPC, no daemon. *Consequence:* concurrent TUI clients are out; the plain-value `DurableView`/`DurableController` boundary is the only thing that must stay clean for a later socket.
- [x] **D6 — Human authority never traverses a model.** Approve, promote, abort are slash commands intercepted before any model turn; Main has no such tool. *Consequence:* Main can start, queue, and retry, but cannot resolve authority states itself. This deviates from the requirement as originally phrased and the deviation is deliberate.
- [x] **D7 — Queue replaces `PROJECT_BUSY`.** One fixed slot, FIFO queue of plan-approved plans, `espec.dispatcher` task creating the job as a child (no `background: true`). *Consequence:* priorities, reservations, admission, preemption and parallel GREEN all stay out; `PROJECT_BUSY` disappears as a user-visible error.
- [x] **D8 — `.espec/` is evidence, SQLite is truth.** `.espec/state.sqlite` is the single durable store; `.espec/` is gitignored; `proof.json` is demoted to export while remaining cross-checked at promotion. *Consequence:* no mirrored state, no UI prefs, no caches; deleting `.espec/` except `state.sqlite` loses evidence but never a resumable fact.
- [x] **D9 — Main is a lean Project Assistant.** Cheap model, aggressive compaction, status answered from READ tools. *Consequence:* Main is not a stage worker and must not run agent loops.
- [x] **D10 — Delete the superseded documents.** `docs/MVP.md` is reduced to `docs/SPEC.md` (preserved sections only); `docs/SKETCH_DESIGN.md` and `docs/archive/` are deleted. *Consequence:* one plan, one spec, no contradictory build order; the deleted corpus stays recoverable from git (`git show 5e34055:docs/archive/...`, `git show 5e34055:docs/SKETCH_DESIGN.md`).
- [x] **D11 — The plan is named `MVP.md`.** `docs/MVP-v2.md` → `docs/MVP.md`; every citation repointed. *Consequence:* no file called `MVP-v2.md` remains; `git log --follow docs/MVP.md` crosses the rename.

Approved 2026-12-04. D1–D3 (§2.1) and D4–D11 are binding.

Two items are recorded as open technical questions rather than settled facts, and M0.1 must resolve them (§18 rows 7 and 8): whether the editor intercepts submitted input before a model turn (D6's mechanism; fallback is a pre-submit check in `src/app/slash.ts`), and whether a pid lock file is sufficient to refuse a second interactive instance.

Changed in this approval:

```
docs/MVP-v2.md (now docs/MVP.md)
                          new: the accepted build order (D4–D9, §15 milestones)
docs/research/08-pi-app-ui-patterns.md
                          new: the single-process reference pattern the D5 rationale cites
docs/research/README.md   index entry 8
docs/MVP.md (v1, now docs/SPEC.md)
                          one pointer line in the header blockquote
```

Nothing was executed: no code, no dependency added, no commit. `@earendil-works/pi-tui` is still not installed; §18 row 1 and §15 M0.1 name that as the first setup step.

Changed in D10 (documentation consolidation):

```
docs/SPEC.md              new: preserved proof-loop sections from MVP v1 (§2.1, §2.2, §4–§14, incl. §13 items 1–8)
docs/MVP.md (then docs/MVP-v2.md)
                          citations repointed to SPEC.md; D1–D3 moved to §2.1; D10 recorded
docs/MVP.md (v1)          deleted (content preserved in docs/SPEC.md)
docs/SKETCH_DESIGN.md     deleted (historical sketch; recoverable in git)
docs/archive/             deleted (superseded planning corpus; recoverable in git)
docs/research/README.md   dead link fixed; superseded findings annotated
docs/research/08-pi-app-ui-patterns.md
                          dead link fixed
```

Changed in D11 (naming):

```
docs/MVP-v2.md → docs/MVP.md
                          rename (git mv); citations, session entry point and research index repointed
```
