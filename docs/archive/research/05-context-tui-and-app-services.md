# Context, TUI, and application services — research notes

> **Archived — v1-era material.** This document describes the pre-v2 tree that was removed and no longer exists. It is superseded by [`AGENTS.md`](../../../AGENTS.md) (the architecture contract) and [`docs/DESIGN_RECORD.md`](../../DESIGN_RECORD.md) (the v2 design record). Keep it for history only; do not use it as a contract or as an API reference.

Sources:

- Pi Durable README: [Compaction](../../../node_modules/@earendil-works/pi-durable/README.md), [Reset and Handoff](../../../node_modules/@earendil-works/pi-durable/README.md), [Watching a Conversation](../../../node_modules/@earendil-works/pi-durable/README.md)
- `@earendil-works/pi-tui` 1.7.0 [`README.md`](/Users/aleksrdvn/.pi/agent/install/releases/1.7.0/node_modules/@earendil-works/pi-tui/README.md)
- `@earendil-works/chord` 1.7.0 [`README.md`](../../../node_modules/@earendil-works/chord/README.md)
- Pi coding agent docs: `tui.md`, `tmux.md`, `containerization.md`, `rpc.md`
- [`../MVP.md`](../MVP.md) §9 (process, views, verbs — dashboard, plan view, read-only verbs), §6 (human authority), §2 and §7 (promotion)

## 1. Context management in Pi Durable

### Four layers

| Layer | Pi Durable mechanism | Authority |
|---|---|---|
| Active context | Conversation transcript entries the model sees | Continuation aid, not durable truth |
| Compaction/handoff | `pi.compaction` entry; `pi.reset` entry with optional handoff | Continuation aid |
| Durable application state | Typed documents + immutable entries | Authoritative for plans, reservations, approvals, proofs |
| External artifacts | Git commits, spec packages, reports, logs, proof files | Authoritative for code and evidence |

### Compaction

- Automatic compaction is controlled by `settings.compaction`: `enabled`, `reserveTokens` (default 16384), `keepRecentTokens` (default 20000), `backgroundTokens` (default 32768), and `modelOverrides` keyed by exact `provider/modelId`.
- A conversation can override any field with `configure({ compaction: { ... } })`. `enabled: false` on the conversation beats harness model overrides.
- A compaction appends a `pi.compaction` entry with a summary and `head` (the first entry kept). Older entries stay in storage.
- Manual: `conversation.compact(instructions)` returns a task ID; the summary is placed at once when idle, or at the next boundary.
- Generation compacts on its own at the blocking threshold, in the background below it, and after a context-overflow rejection (one retry).
- Summarization spend counts in `pi.usage`.

**Do not copy the example thresholds.** Measure with representative transcripts and the selected model. Use `modelOverrides` for a small local model versus a 200k/1M model.

### Reset and handoff

```ts
await main.reset(undefined, ctx);                 // start from nothing
await main.reset(handoffText, ctx);               // start with a handoff user message
```

- `reset()` starts a new context; older entries remain in storage and are still retrievable.
- While busy, the reset is queued like a write; when placed during a tool round, the current run ends and its inputs settle `unanswered` with reason `reset`.
- A tool can return `control: { handoff: "..." }` to reset mid-run; the run continues in the new context.
- A handoff is not a backup. Persist decisions, plans, job IDs, and references in durable docs/entries **before** resetting.

### Recommended Main continuation summary

Keep it short and reference-based:

```text
Project: <id/name>; user goal: <one line>
Approved decisions: <IDs / doc refs, not full text>
Active FeatureJobs: <jobId: phase, one-line status>
Pending human decisions: <list with approval IDs>
Relevant plans/specs/candidates: <IDs/SHAs>
Next useful action: <one line>
Constraints/risks not retrievable by reference: <short>
```

Do **not** include full worker transcripts, verbose test output, or implementation details available from a report.

### Handoff boundaries

- After a substantial planning session, before starting a new context.
- After a FeaturePlan is approved and a FeatureJob is created (Main's job is now monitoring, not authoring).
- After a long research/Scout delegation, once the structured report is persisted.
- Before compaction would be forced at an awkward point (e.g., mid-review).
- After a job completes and the human has reviewed the outcome, before the next feature.

### Delegation and child context

- Create specialist/worker conversations with a **brief**: goal, relevant context, explicit questions, expected output schema, artifact references.
- Do not fork Main into every specialist; fork only when inherited context is materially useful.
- Return structured reports, changed revision refs, claims, and artifact links. Do not inject the full child transcript into the parent.
- Use `SubmissionDraft.notify` + `SubmissionSettled` to park a parent task while a child conversation runs (example 43).
- A parent agent should receive a bounded child result; the dashboard can offer the full transcript on demand.

## 2. Pi TUI capabilities and gaps

`@earendil-works/pi-tui` 1.7.0 is a low-level terminal framework with differential rendering, synchronized output, and two renderers:

| Renderer | Use |
|---|---|
| `TuiMainScreen` | Main terminal buffer, preserves scrollback; good for a chat-like Main view. |
| `TuiAltScreen` | Fixed viewport, application-owned scrolling, mouse/wheel, search; good for a dashboard. |

Built-in components: `Container`, `Box`, `Text`, `TruncatedText`, `Input`, `Editor`, `Markdown`, `Loader`, `CancellableLoader`, `SelectList`, `SettingsList`, `Spacer`, `Image`, plus `VStack`/`HStack`/`ScrollView` for alt-screen layouts, overlays, focus/IME support, mouse regions, autocomplete, key detection, and theming.

What is **not** built in:

- A data table/grid or tree component.
- A multi-pane dashboard/router with persistent tabs.
- A job graph visualization.
- A rich diff viewer.
- A notification/toast system (overlays can be used).
- A built-in RPC/client-server layer.

Those are custom components or application services, not reasons to avoid pi-tui.

### Dashboard layout suggestion

```text
┌ Overview ──────────────────────────────────────────────────────────────┐
│ runtime: healthy   storage: sqlite   sandbox: 3 running / 1 stopped     │
│ attention: 1 RED approval, 1 proof failed, 1 blocked job               │
├ FeatureJobs ───────────────────────────────┬ Selected job ──────────────┤
│ ● job-42  GREEN   2 workers    running      │ job-42  FeaturePlan ...    │
│ ◐ job-43  RED     awaiting approval         │ RED  ✔ approved            │
│ ○ job-44  waiting  resource: src/auth/**    │ GREEN ...                  │
│ ✖ job-41  proof failed                      │ claims / candidate / proof │
├ Main conversation ─────────────────────────┴────────────────────────────┤
│ [chat transcript]                                                       │
│ > editor                                                                │
└─────────────────────────────────────────────────────────────────────────┘
```

Use `TuiAltScreen` + `VStack`/`HStack` + `ScrollView` for the dashboard, `Markdown` for reports/transcripts, `Editor` for Main input, `SelectList` for job lists, `SettingsList` for project settings, and overlays for approvals/confirmations. Build a custom table/tree/status-bar component.

## 3. The TUI/runtime architecture decision

### The problem

A Pi Durable `Harness` is an in-process object. Its watches and scheduler live in that process. If the TUI process **is** the harness process, closing the TUI (or killing its terminal/tmux) stops scheduling and can interrupt jobs. The design's invariant says closing/detaching the TUI must not affect FeatureJob execution.

A second process cannot simply open the SQLite file read-write: **one process writes a storage at a time**. A read-only `Harness` is supported, but it is a viewer of the state at open; Pi Durable does not document a cross-process live watch of another process's commits. A read-only TUI would therefore be a stale snapshot unless the service pushes updates or the client polls/reopens.

### Options

| Option | How | Pros | Cons |
|---|---|---|---|
| **A. Single process: TUI owns Harness** | One Node process; tmux keeps it alive | Simplest; live watches; one writer | Closing/killing the TUI stops the harness; violates the invariant unless "close" means detach |
| **B. Harness service + TUI client (recommended)** | A long-lived host service owns the Harness, SQLite, sandboxes, and application services. TUI connects over a local Unix socket; service pushes view/task-graph/doc events; TUI sends RPC actions | Invariant holds; multiple clients; future web GUI; clean separation; one writer | More code: IPC protocol, service supervision, event ordering/backpressure |
| **C. TUI + harness in a worker thread, TUI as a view** | Same process, harness in a worker; TUI can detach/reconnect | Some isolation; one writer | Still dies with the process; worker lifecycle complexity |
| **D. Read-only TUI over SQLite + separate writer** | TUI opens read-only; refreshes on demand | Simple reads | No live push; stale dashboard; actions need RPC anyway |

**Recommendation: B.** Build a small `HarnessService` (plain TypeScript) that owns the one Harness and exposes:

- request/response RPC for actions and snapshots;
- a push event stream for TaskGraph, conversation views, doc changes, and `onReport`;
- an artifact/export API.

The TUI is a client. A future `agent attach` or web GUI reuses the same service. `tmux` only hosts the client; killing it does not touch the service.

If MVP time forces A, state the weakened invariant explicitly and rely on tmux/systemd to keep the process alive. Do not pretend A satisfies "closing the TUI does not affect jobs".

### Service lifecycle

- Start at login or on demand; write a PID/socket file; single-instance lock (advisory lock or bind the Unix socket).
- On start: open SQLite, install registry, `harness.resume()`, recover tasks, reconcile sandbox/reservation records, then serve.
- On `SIGTERM`: stop accepting actions, let tasks reach a checkpoint or park, close the Harness (close stops invocations without outcomes and reopen resumes), close sandbox bridges.
- On storage failure (`harness.closed` → `{ kind: "failed" }`): log, surface on dashboard, reopen/restart service; tasks recover from the last commit.
- On crash: service supervisor restarts; Pi Durable recovers; sandbox bridges are recreated lazily; reservations are reconciled.

## 4. Data sources for the dashboard

| View | Source | Notes |
|---|---|---|
| Live jobs/tasks | `harness.watchTaskGraph()` | Live only; terminal tasks leave. Includes owner edge, status, `waiting`/`sleeping`, `completing`, owned conversations. |
| Historical jobs | `scanTasks({ kind: "espec.feature-job" })` | Terminal records remain. Optional job doc for title/plan link. |
| Job detail | Job doc + stage docs + task records + conversation views | Do not duplicate live status in docs. |
| Conversation transcript | `conversation.watch()` + `ConversationTranscript` | Windowed entries + `pi.live` (run, partial answer, tool slots, compaction, runFailure). |
| Approvals | Durable approval doc/entry + task `sleeping` state | Show the exact spec SHA/plan ID; require explicit confirmation. |
| Resource conflicts | Reservation doc + admission service | TaskGraph only says `waiting`; the reason comes from the reservation book. |
| Proof | Proof doc + artifact index | Only the host gate writes it. Show candidate SHA/tree, spec SHA, check statuses. |
| Runtime health | Service health + `sbx diagnose`/daemon status + `onReport` | Do not call `sbx diagnose` on every render; periodic/on-demand. |
| Sandbox identity | SandboxManager records + `sbx inspect` | Show name/id/state/mounts; stale/missing is an error. |

Do not implement LLM polling in Main. Dashboard updates are service events; Main is woken only for a human message, a decision, or a meaningful event that needs interpretation.

## 5. UI-independent application services

The TUI must call services, not manipulate tasks/docs directly. Suggested interface:

```ts
interface HarnessService {
  // Read
  listJobs(query?: JobQuery): Promise<JobSummary[]>;
  getJob(jobId: TaskId): Promise<JobDetail>;
  getConversation(id: ConversationId): Promise<ConversationView>;
  getTaskGraph(): Promise<TaskGraph>;
  listApprovals(): Promise<ApprovalRequest[]>;
  listReservations(): Promise<ReservationView[]>;
  getProof(candidateSha: string): Promise<ProofRecord | undefined>;

  // Plan / approval
  createFeaturePlan(input: FeaturePlanInput): Promise<PlanId>;
  approveFeaturePlan(planId: PlanId, decision: PlanDecision): Promise<void>; // human-only
  createFeatureJob(planId: PlanId): Promise<TaskId>;                         // checks approval

  // Stage actions
  approveRed(jobId: TaskId, decision: RedDecision): Promise<SignalResult>;   // human-only
  requestChanges(jobId: TaskId, note: string): Promise<void>;
  pauseJob(jobId: TaskId): Promise<void>;
  resumeJob(jobId: TaskId): Promise<void>;
  cancelJob(jobId: TaskId): Promise<void>;
  retryStage(jobId: TaskId, stage: Stage): Promise<void>;

  // Artifacts / cleanup
  exportJobArtifacts(jobId: TaskId): Promise<ArtifactBundle>;
  cleanupJob(jobId: TaskId): Promise<CleanupReport>;

  subscribe(listener: (event: ServiceEvent) => void): () => void;
}
```

Rules:

- `createFeatureJob` verifies a durable approval record written by the trusted approval path; Main cannot forge it.
- `approveRed` verifies the human/UI, the job, and the exact spec SHA; it delivers a typed signal to the waiting task.
- `pause`/`cancel` use Pi Durable task abort/marks, not ad-hoc flags.
- `cleanup` exports artifacts first and refuses to remove a sandbox with uncollected outputs.
- Every mutation writes an immutable entry (who, what, when, target SHA/ID) in the same commit where possible.
- The service exposes a versioned contract so a future web GUI/CLI can reuse it.

## 6. Chord: what it offers and why not for MVP

`@earendil-works/chord` is the object runtime underneath Pi Durable. It provides:

- contracts/facets/hosts and live references across processes;
- documents, derives, jobs, and a store;
- links (`memoryLinkPair`, `ipcLink`, `webSocketLink`);
- HTTP, workers, plugin discovery/build/hot reload;
- web and terminal client surfaces (`webSurface`, `tuiSurface`, `startTerminal`, `BridgeTerminal`, `TuiScope`);
- a trusted terminal launcher (`@earendil-works/chord/tui/launcher`) separate from the sandboxed terminal runtime.

It is a plausible future foundation for a service/client split, a web GUI, or plugin hot reload. It is **not recommended for the first harness MVP**:

- It adds contracts, facets, plugin builds, host/worker topology, and a second document/store model alongside Pi Durable's.
- The design explicitly wants one Pi Durable harness and a `pi-tui` dashboard, not a new application framework.
- A small typed RPC + event stream over a Unix socket is enough for the MVP and keeps the service boundary explicit.
- Revisit Chord if/when a web GUI, multi-process attach clients, or hot-reloadable plugins become requirements. Its TUI launcher model is a good reference for separating trusted and sandboxed sides.

## 7. tmux

tmux 3.8 is installed. It is optional terminal ergonomics, not workflow state.

Recommended arrangement:

- One tmux session per project/application.
- Windows: `dashboard`, `main`, `logs`, optionally `job-<id>`.
- The service runs outside tmux (launchd/systemd/user service or a detached supervisor). tmux only hosts the TUI client.
- A detached/destroyed tmux session must not stop, lose, or change a FeatureJob.
- Do not create one tmux session per FeatureJob as the canonical lifecycle.
- For the `Editor` component, enable extended keys in `~/.tmux.conf` (tmux 3.5+):

```tmux
set -g extended-keys on
set -g extended-keys-format csi-u
```

Then restart the tmux server. This makes `Shift+Enter`/`Ctrl+Enter` distinguishable; `Alt+Enter` is the most reliable newline across terminals.

## 8. Risks and open questions

| Risk | Mitigation |
|---|---|
| Service/TUI split adds work | Start with a minimal JSON-RPC + event stream; keep the contract small. |
| TUI process dying with harness | Put harness in the service, not the TUI. |
| Stale read-only view | Use the service push channel; do not poll SQLite. |
| Long transcripts | Windowed views + `ConversationTranscript`; lazy-load older entries. |
| Streaming performance | Batch/diff renders; `pi-tui` differential rendering; avoid re-rendering the whole transcript. |
| Approval UX | Explicit confirmation, show spec SHA/plan ID, record user/time; never bind approval to a bare Enter. |
| Multiple TUI clients | Service broadcasts; actions are serialized; show who approved. |
| Local socket security | User-only permissions (`0700` dir, `0600` socket); no TCP. |
| Headless/SSH | TUI client can run over SSH; service stays on the host. |
| Web GUI later | Reuse the service contract; do not put workflow logic in the TUI. |

Open decisions:

1. Service + TUI client now, or single process with a weakened invariant? Recommendation: service + client.
2. What is the minimal RPC/event contract? Snapshots + mutations + a few event types.
3. One TUI client or multiple? Start with one, design for many.
4. Does Main get a separate `TuiMainScreen` view or live in the alt-screen dashboard? Recommend a dedicated Main view with persistent scrollback, dashboard separate.
5. How much of the job detail is live vs on-demand? Live TaskGraph + doc watches; artifacts on demand.
