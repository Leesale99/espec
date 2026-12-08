# Test examples 16–31 — coding tools, subagents, child tasks, projections (verified at tag v1.8.0)

Provenance: read in full from the local read-only checkout of `earendil-works/pi` at tag `v1.8.0`
(commit `867444aa64f64a5dd69efe74a620530fa5fd37ea`, 2026-12-03) at
`/Users/aleksrdvn/Projects/pi-v1.8.0/packages/durable/test/examples`. Let `E` be that directory. Citation
form `23-child-tasks.ts:63-80` is a file under `E` with line numbers. Every identifier named here was checked
against the same tag; the installed `@earendil-works/pi-durable@1.8.0` is that commit's build. Spec and
`README` citations are relative to `packages/durable/`.

**Numbering warning.** The v1.0.0-era numbering is one higher from 05 onward (`14-chat` at v1.0.0 is
`13-chat` here; `17-coding-tools` is `16-coding-tools`; `31-reload-and-restart` is `30-reload-and-restart`).
The numbers here are the tag's.

## 1. Summary

Examples 16–31 cover the tool loop, conversation ownership, projection, and restart. The
literals `SubmissionSettled` and `notify` do not appear in this range — they are introduced in the spec at
`docs/spec.md:2984-2985` and `docs/spec.md:3048-3049`, with the parked-subagent variant at
`docs/spec.md:4589-4624` — and `policy: "any"` also does not appear (23 uses `failFast`). What the wave does
pin, and what espec's shapes rest on: every tool call is a durable `pi.tool` task owned by the generation
(16); every task and conversation has an owner, and abort and idle traversal follow ownership (22); a
conversation stores its model, extensions by name, tools and `cwd`, and survives restart (27, 30); projections
attach mid-run and reconstruct history from windowed views (18, 20, 31); a child conversation is owned by the
tool task that created it and is deduped across reruns (21); and a sandbox is resolved per conversation from
a committed document on every use (25, 28).

## 2. Per-example findings

### 16-coding-tools.ts — coding turn with audit hooks

**Demo.** Faux coding turn on JSONL storage: read → edit → two bash calls → final answer, with a hook timing a large `cat` (`16-coding-tools.ts:1-5`, `16-coding-tools.ts:30-42`).

**Pins.**
- `CodingTools` = read/write/edit/bash installed into `createRegistry()` (`16-coding-tools.ts:24`, `16-coding-tools.ts:63-67`); `hook(ToolTask, { beforeTool, afterTool })` (`16-coding-tools.ts:48-61`); `BashToolInput` cast for hook args (`16-coding-tools.ts:45-46`).
- `openNodeJsonlStorage` + `Harness.open(storage, { models, registry, env: (target) => new NodeExecutionEnv({ cwd: target.cwd ?? process.cwd() }) }, context)` (`16-coding-tools.ts:23`, `16-coding-tools.ts:70-75`); `harness.root(..., { agent: { model, cwd: directory } })` (`16-coding-tools.ts:76`).
- `root.submit` + `Submission.wait` (`16-coding-tools.ts:79`); `root.entries({}, 20, undefined, context)`, `ToolResultEntry.is`, `entry.model![0] as ToolResultMessage` (`16-coding-tools.ts:81-93`); `root.commit((tx) => tx.entry(AssistantEntry, settled.answer))` under `settled.status === "done" && settled.type === "input"` (`16-coding-tools.ts:94-97`).

**Traps.** Env is built per use and follows conversation `cwd` (`16-coding-tools.ts:64-65`, `16-coding-tools.ts:69-76`); every tool call is a durable `pi.tool` task owned by the generation, which waits and continues with the next generation (`16-coding-tools.ts:78`); hooks see every call before and after execution (`16-coding-tools.ts:44`); `/tmp/1gb.txt` must be created or that call ends in an error result (`16-coding-tools.ts:1-2`); the storage directory is intentionally left behind (`16-coding-tools.ts:3`).

**Why.** Pins the coding-tool + audit-hook + per-call `HarnessOptions.env` shape needed for a GREEN phase with coding tools and audit wraps (`16-coding-tools.ts:48-75`).

### 17-print.ts — one prompt, one settlement

**Demo.** Print one prompt and its answer, like `pi -p`, with OpenAI or a scripted faux model (`17-print.ts:1-4`).

**Pins.**
- `defineExtension({ tools: [createReadTool(), createBashTool()], sections: [section("preamble", ..., { tag: false })] })` (`17-print.ts:31-38`); `Harness.open(new MemoryStorage(), { models, registry, env: () => env }, context)` (`17-print.ts:39-41`).
- `root.submit` → `submission.wait` (`17-print.ts:43-44`); `settled.status === "done" && settled.type === "input"` guard (`17-print.ts:45`); `root.commit((tx) => tx.entry(AssistantEntry, settled.answer))`, `AssistantMessage.content.flatMap` (`17-print.ts:46-48`); `unanswered` → `settled.reason` and nonzero exit (`17-print.ts:49-52`).

**Traps.** The host awaits its own `Submission`, not global idle (`17-print.ts:1-2`); unanswered is an explicit non-success branch (`17-print.ts:49-52`).

**Why.** Pins per-submission settlement for admission, which print-mode and background work need (`17-print.ts:1-2`, `17-print.ts:43-48`).

### 18-json.ts — run as JSON view stream

**Demo.** Stream one run as JSON lines: `--ops` prints view frames/ops, `--state` prints appended entries plus `pi.live`, over sqlite/jsonl/memory (`18-json.ts:1-8`).

**Pins.**
- `type Storage`, `openNodeSqliteStorage`, `openNodeJsonlStorage`, `MemoryStorage` selection (`18-json.ts:17-19`, `18-json.ts:31-43`); `Harness.open(storage, { models, registry, env: () => env }, context)` (`18-json.ts:68-70`).
- `root.watch(context)` → `watch.value` (`18-json.ts:72-75`); `watch.start(call => call.kind === "value" && print({ ops: call.ops }))` (`18-json.ts:76-78`); state mode `value.entries`, entry-ID cursor (`entry.id > newest`), `value.docs["pi.live"]` (`18-json.ts:80-88`); `root.submit` → `submission.wait`, `harness.waitForIdle`, `watch.stop` (`18-json.ts:91-97`).

**Traps.** Attach the watch before submitting so it covers the whole run (`18-json.ts:72`); wait one tick after `waitForIdle` before `watch.stop` so the last batch reaches the listener (`18-json.ts:93-96`); sqlite/jsonl locations are printed and not deleted (`18-json.ts:4-5`, `18-json.ts:98`).

**Why.** Direct template for watch-based projections: initial view, ops or delta entries, `pi.live` state, explicit stop ordering (`18-json.ts:72-97`).

### 19-inbox.ts — inbox while busy

**Demo.** What happens to submissions while a conversation is busy (`19-inbox.ts:1-3`).

**Pins.**
- `settings: { followUpMode: "all" }` (`19-inbox.ts:26-31`); `root.submit({ type: "input", content, whenBusy: "steer" })` (`19-inbox.ts:37-38`); `root.submit({ type: "write", entry: { kind: "app.note", data } })` (`19-inbox.ts:39`); `whenBusy: "reject"` refusal (`19-inbox.ts:41-44`); `Submission.abort(context)` withdrawal (`19-inbox.ts:45-46`).
- `harness.snapshot(InboxDoc, root.id, context)`, ``inbox.items.map(item => `${item.id} ${item.mode}`)`` (`19-inbox.ts:8`, `19-inbox.ts:48-52`); `type Submission`, `submission.wait`, `record.status === "unanswered" ? record.reason` (`19-inbox.ts:57-65`); `root.entries` transcript (`19-inbox.ts:67-71`).

**Traps.** Input queues as follow-up by default or as steer; writes queue too (`19-inbox.ts:36-39`); `reject` refuses instead of queueing (`19-inbox.ts:41-44`); queued submissions can be withdrawn until a boundary places them (`19-inbox.ts:45-46`); at the final boundary the write is placed first, then steer and follow-up start the next run together (`19-inbox.ts:54-55`); `followUpMode: "all"` applies to every conversation (`19-inbox.ts:26-29`).

**Why.** Relevant to typed human/gate input arriving while a phase conversation is busy; it pins `InboxDoc` observation and `whenBusy` placement, not task signals (`19-inbox.ts:36-55`).

### 20-late-join.ts — attaching mid-run

**Demo.** Attach a view mid-run: current state first, then only subsequent changes, including running tool output and streamed answer (`20-late-join.ts:1-4`).

**Pins.**
- `defineTool({ parameters: obj({}), execute: (_, api) => api.output(...) })` (`20-late-join.ts:28-39`); `Harness.open(new MemoryStorage(), { models, registry }, context)` with no `env` (`20-late-join.ts:50`); `root.submit` then `pause(500)` before joining (`20-late-join.ts:53-59`).
- `root.watch(context)`, `view.value.docs["pi.live"] as LiveState` (`20-late-join.ts:59-60`); `live.tools?.[0]?.status` / `.output` (`20-late-join.ts:65`); `state.generation?.message?.content.find(block => block.type === "text")?.text` (`20-late-join.ts:73-75`); `state.run === undefined` as idle (`20-late-join.ts:76-80`); `submission.wait`, `harness.waitForIdle`, `view.stop` (`20-late-join.ts:83-87`).

**Traps.** Join after 500 ms while the tool is halfway through; the initial view already contains entries and docs (`20-late-join.ts:54-65`); only `call.kind === "value"` frames are rendered (`20-late-join.ts:67-68`).

**Why.** Pins late-attach projection semantics for progress/phase UIs: `LiveState.tools`, streamed generation text, and `run === undefined` idle marker (`20-late-join.ts:57-80`).

### 21-subagent-foreground.ts — foreground subagent tool

**Demo.** Foreground subagent tool: the tool task creates a child conversation it owns, runs one task there, returns the child's answer; the UI nests the child transcript under the call (`21-subagent-foreground.ts:1-6`).

**Pins.**
- `answerText`: `api.commit((tx) => tx.entry(AssistantEntry, answer), callContext)`, `entry.model?.[0] as AssistantMessage`, text flatten (`21-subagent-foreground.ts:35-39`); `defineTool({ parameters: obj({ task: str(...) }), replay: "safe", execute(args, api, callContext) })` (`21-subagent-foreground.ts:41-50`).
- `api.commit(async (tx) => ...)` containing `tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0]` (`21-subagent-foreground.ts:54-57`), `tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } })` (`21-subagent-foreground.ts:59`), `configure(tx, created.id, { extensions: { remove: [Subagent] } })` (`21-subagent-foreground.ts:61`).
- `api.details({ conversationId: child }, callContext)` (`21-subagent-foreground.ts:64-65`); `api.conversation(child, callContext)!` (`21-subagent-foreground.ts:67`); ``requestId: `subagent:${api.taskId}` `` (`21-subagent-foreground.ts:68-69`); `handle.submit(request, callContext)` → `.wait(callContext)` with `settled.status !== "done" || settled.type !== "input"` error (`21-subagent-foreground.ts:70-74`); return `{ output: [...], details: { conversationId: child } }` (`21-subagent-foreground.ts:75`).
- UI: `harness.conversation(id, context)!.watch(context)`, `attached: Set<ConversationId>` dedupe, entry-ID cursor, `(value.docs["pi.live"] as LiveState).tools` → `slot.details.conversationId` → recursive `attach` (`21-subagent-foreground.ts:104-132`).

**Traps.** Ownership by the tool task means aborting the call aborts the child, and the call finishes only when child work is done (`21-subagent-foreground.ts:52-53`; `README.md:920-921`); a failing tool call or a non-replay-safe crash also aborts the child (`README.md:920`); `replay: "safe"` because a rerun finds the same child (`21-subagent-foreground.ts:48-49`, `21-subagent-foreground.ts:55-57`) and the same submission via `requestId` (`21-subagent-foreground.ts:68-69`); the child starts as a copy of the parent agent's model/thinking/cwd/extensions/tools (`21-subagent-foreground.ts:58`; `README.md:905`); removing `Subagent` prevents recursive subagents (`21-subagent-foreground.ts:60-61`); the UI discovers the child only through the running tool's `details` (`21-subagent-foreground.ts:64-65`, `21-subagent-foreground.ts:125-129`). The example blocks on `submit().wait()` (`21-subagent-foreground.ts:67-74`); it does not use `notify`/`SubmissionSettled` (`docs/spec.md:4589-4624`).

**Why.** Canonical pattern for a supervisor/phase task owning a fresh conversation: typed ownership, dedupe across restarts, `api.details()` for UI attachment, and watch-based nesting (`21-subagent-foreground.ts:52-75`, `21-subagent-foreground.ts:115-132`).

### 22-subagent-background.ts — background subagents across restart

**Demo.** One `subagent` tool spawns, messages (steer/follow-up), stops and lists persistent subagents; answers are reported back; Harness is closed and reopened while a subagent works (`22-subagent-background.ts:1-7`, `22-subagent-background.ts:355-365`).

**Pins.**
- `defineDoc<{ agents: Record<string, Subagent>; reporters: Record<string, TaskId> }>({ checkpointWhen: () => false, kind: "app.subagents", version: 1, scope: "conversation", history: "latest", fork: "initial", initial })` (`22-subagent-background.ts:41-55`).
- `defineTask` `Anchor` with `phases.done` → `runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }))` and abort handler (`22-subagent-background.ts:62-72`); `defineTask` `Reporter` with `deliver`/`report` phases and `abort` (`22-subagent-background.ts:78-127`).
- `whenBusy: followUp ? "followUp" : "steer"` and ``requestId: `subagent:${reporter.id}` `` (`22-subagent-background.ts:88-92`); one `runtime.commit` deciding report + marking answer delivered, including `tx.doc(Subagents, runtime.conversationId)`, `agent.reported.includes(settled.answer)`, `tx.entry(AssistantEntry, settled.answer)`, checkpoint `{ phase: "report", report }` (`22-subagent-background.ts:93-107`); report phase posts `whenBusy: "followUp"` with ``requestId: `subagent-report:${reporter.id}` `` (`22-subagent-background.ts:109-118`).
- Tool `replay: "unsafe"` (`22-subagent-background.ts:145-147`); `details: { name, conversationId }` return (`22-subagent-background.ts:150-154`); `api.snapshot(Subagents, api.conversationId, callContext)` (`22-subagent-background.ts:155-158`); `api.snapshot(LiveDoc, found.conversationId, callContext)?.run` for busy (`22-subagent-background.ts:166-168`); `api.conversation(agent.conversationId).abort(callContext)` for stop (`22-subagent-background.ts:176-179`).
- `api.commit` creating `{ ownership: { kind: "conversation" }, background: true }`, `tx.createTask(Anchor, null, background)`, `tx.createConversation({ ownership: { kind: "task", taskId: anchor } })`, `configure(tx, child.id, { extensions: { remove: [SubagentTools] }, instructions })`, and `state.reporters[api.taskId] = await tx.createTask(Reporter, input, background)` (`22-subagent-background.ts:183-204`); `defineExtension({ tasks: [Anchor, Reporter], tools: [subagentTool] })` (`22-subagent-background.ts:210-212`).
- `openNodeSqliteStorage`/`Harness.open`/`harness.root` reopen helper (`22-subagent-background.ts:259-268`); `harness.snapshot(Subagents, root.id)` + `harness.waitForTask(id)` + `root.waitForIdle()` (`22-subagent-background.ts:324-328`); restart via `harness.close(context)` → `open()` → `follow()` (`22-subagent-background.ts:355-365`).

**Traps.** Every task/conversation has an owner; abort and idle traversal follow ownership (`22-subagent-background.ts:57-61`); background work is a boundary for parent Esc/idle but `abort({ background: true })` still reaches it (`22-subagent-background.ts:59-61`); reporter answer dedupe prevents double delivery after restart (`22-subagent-background.ts:74-77`, `22-subagent-background.ts:103-105`); `replay: "unsafe"` because rerunning `stop` could stop newer work (`22-subagent-background.ts:145-147`); `fork: "initial"` makes forks start without subagents (`22-subagent-background.ts:52-53`); aborting a subagent drops queued messages but leaves it usable (`22-subagent-background.ts:176-179`); a report arriving after Esc starts a new turn (`22-subagent-background.ts:109-111`); installed task definitions are needed to resume pending reporters after restart (`22-subagent-background.ts:210-212`).

**Why.** Directly supplies the restart-safe background-task + conversation-owned child + requestId-dedupe + doc-registry pattern for a supervisor with phase conversations (`22-subagent-background.ts:183-212`, `22-subagent-background.ts:355-365`).

### 23-child-tasks.ts — supervisor waiting on payment children

**Demo.** A checkout task creates four payment child tasks, waits for them with `failFast`, then decides; it also prints the task tree and covers abort and restart (`23-child-tasks.ts:1-4`, `23-child-tasks.ts:123-143`).

**Pins.**
- `defineTask<PaymentInput, PaymentState, PaymentResult>` with `name`, `version: 1`, `initial`, `phases.charge/confirm`, and `abort` (`23-child-tasks.ts:27-60`); `runtime.commit(() => ({ status: "terminal", outcome: { status: "failed", error } }))` (`23-child-tasks.ts:37-40`); `runtime.sleepUntil(runtime.now() + 100, { phase: "confirm" }, taskContext)` (`23-child-tasks.ts:43-45`); terminal `completed` result (`23-child-tasks.ts:46-52`); `abort` refund then terminal `aborted` (`23-child-tasks.ts:54-59`).
- `type TaskId<PaymentResult>` in checkpoint (`23-child-tasks.ts:65`); `tx.createTask(Payment, { card }, { ownership: { kind: "task", taskId: task.id } })` (`23-child-tasks.ts:71-76`); `{ status: "waiting", checkpoint: { phase: "decide", payments }, on: payments, policy: "failFast" }` (`23-child-tasks.ts:77`); `runtime.outcomes(task.state.checkpoint.payments, taskContext)` (`23-child-tasks.ts:80-83`); terminal `completed`/`failed` decision (`23-child-tasks.ts:84-90`).
- `defineExtension({ tasks: [Payment, Checkout] })` (`23-child-tasks.ts:100-101`); `Harness.open(await openNodeSqliteStorage(...), { models, registry }, context)` (`23-child-tasks.ts:102-105`); `TaskGraph` / `TaskGraphNode`, ``node.state.status === "waiting" ? `waiting on ${state.on.join(", ")}` ``, `candidate.owner === node.id` (`23-child-tasks.ts:106-116`).
- `root.commit(tx => tx.createTask(Checkout, { cards }, { ownership: { kind: "conversation" } }), context)` (`23-child-tasks.ts:117-118`); `harness.waitForTask`, `harness.resume()`, `harness.watchTaskGraph(context)`, `graph.stop()`, `harness.abortTask(id, context)` (`23-child-tasks.ts:125`, `23-child-tasks.ts:129-135`); close/reopen and `waitForTask` after restart (`23-child-tasks.ts:137-143`).

**Traps.** `failFast` marks the other children for abort but does not abort the waiting task, which resumes after all `on` are terminal and reads `runtime.outcomes()` (`23-child-tasks.ts:63-64`, `23-child-tasks.ts:77-83`; `docs/spec.md:2809-2815`); non-owned tasks cannot be used with `failFast` — only `allSettled`/`any` permit waits on tasks the waiter does not own (`docs/spec.md:2793-2797`), so the example creates children with `ownership: { kind: "task", taskId: task.id }` (`23-child-tasks.ts:75`); a child task whose conversation differs from its owner's conversation, or a task-owned child with `background: true`, is rejected (`docs/spec.md:1524-1530`) — the example passes no explicit `conversationId` (`23-child-tasks.ts:75`); abort is bottom-up, so checkout's handler runs only after refunds (`23-child-tasks.ts:54-59`, `23-child-tasks.ts:93-97`; `README.md:941-943`); after restart, `waitForTask` still returns the checkout outcome (`23-child-tasks.ts:140-143`).

**Why.** The exact supervisor/phase/check tree shape: typed task ownership, parked `waiting` checkpoint, `outcomes()`, `failFast`, bottom-up abort, task-graph projection, and restart continuation (`23-child-tasks.ts:71-97`, `23-child-tasks.ts:106-143`).

### 24-compaction.ts — three compaction paths

**Demo.** Long chat compacted in three ways: background threshold, manual mid-answer, and once after provider context overflow (`24-compaction.ts:1-2`, `24-compaction.ts:66-100`).

**Pins.**
- Faux model with a tiny 3000-token window and one simulated `stopReason: "error", errorMessage: "prompt is too long"` (`24-compaction.ts:25-42`); live getters `settings.compaction` → `{ reserveTokens: 1000, keepRecentTokens: 400, backgroundTokens }` (`24-compaction.ts:46-54`); `Harness.open(..., settings, ...)` (`24-compaction.ts:54-55`).
- `harness.snapshot(LiveDoc, root.id, context)?.compactions` + `harness.waitForTask(taskId)` (`24-compaction.ts:60-63`); `root.compact("Keep the hotel shortlist", context)` → task ID (`24-compaction.ts:84-86`); `state.outcome.status === "completed" ? state.outcome.result.submissionId`, `harness.submission(placement)`, `summary.status(context)`, `summary.wait(context)` (`24-compaction.ts:86-92`); `conversation.context(context)`, `conversation.entries({}, 1000, ...)`, `CompactionEntry.is(view.head)`, `view.head.data.reason` (`24-compaction.ts:104-115`).

**Traps.** Generation blocks above `3000 - 1000 = 2000` tokens and starts background compaction above `2000 - 800` (`24-compaction.ts:41-47`); settings getters are read at every use, so `backgroundTokens` is live (`24-compaction.ts:46-53`); background summary lands when idle or at the next turn boundary (`24-compaction.ts:66-67`); manual summary is ready first, waits in the inbox, and is placed right after the answer (`24-compaction.ts:78-79`, `24-compaction.ts:84-93`); overflow disables background compaction (`backgroundTokens = 0`) and generation compacts and retries once (`24-compaction.ts:95-100`).

**Why.** Matters to long-lived phase conversations: prompt context is derived from committed entries/summaries and `LiveDoc.compactions` is watchable/snapshot state (`24-compaction.ts:60-63`, `24-compaction.ts:104-110`).

### 25-coding-agent.ts — coding agent with live settings and cwd

**Demo.** A small coding agent with built-in tools, prompt sections from env, settings from a live object, and env following conversation `cwd` (`25-coding-agent.ts:1-4`).

**Pins.**
- `CodingTools` install (`25-coding-agent.ts:22`, `25-coding-agent.ts:36-38`); `section("preamble", ..., { tag: false })` and `section("cwd", (input) => input.env?.cwd)` (`25-coding-agent.ts:29-35`).
- `type HarnessSettings` + getter-based `{ toolExecution: "parallel"|"sequential", retry: { maxRetries } }` (`25-coding-agent.ts:17`, `25-coding-agent.ts:40-50`); `env = ({ cwd = workspace }) => new NodeExecutionEnv({ cwd })` passed in `Harness.open(..., { models, registry, settings, env }, context)` (`25-coding-agent.ts:52-63`).
- `root.entries`, `ToolResultEntry.is`, `ToolResultMessage` text extraction (`25-coding-agent.ts:65-69`); `root.submit` + `.wait` (`25-coding-agent.ts:71-72`, `25-coding-agent.ts:77-78`); `root.configure({ cwd: join(workspace, "app") }, context)` (`25-coding-agent.ts:74-76`).

**Traps.** Harness calls `env` for every tool call and request with the conversation's `cwd`; changing directory needs no restart (`25-coding-agent.ts:52-54`, `25-coding-agent.ts:74-78`); settings getters mean every Harness read sees the current file values (`25-coding-agent.ts:40-42`); both changes apply from the next use (`25-coding-agent.ts:74-75`).

**Why.** Supplies the `HarnessOptions.env` + `section("cwd", input.env?.cwd)` pattern for a sandbox doc resolved per phase conversation (`25-coding-agent.ts:33-34`, `25-coding-agent.ts:52-63`).

### 26-plan-mode.ts — plan mode as a conversation switch

**Demo.** Read-only plan mode via an extension with its own document, switched with `configure()` and restored afterwards (`26-plan-mode.ts:1-4`).

**Pins.**
- `defineDoc<{ steps: string[] }>({ kind: "app.plan", version: 1, scope: "conversation", history: "rewindable", fork: "asOf", checkpointWhen: () => false, initial })` (`26-plan-mode.ts:29-38`).
- `defineTool({ name: "submit_plan", parameters: obj({ steps: arr(str()) }), execute: (args, api, callContext) => api.commit(async (tx) => { (await tx.doc(PlanDoc, api.conversationId)).steps = args.steps; }, callContext) })` (`26-plan-mode.ts:40-50`); tool return `{ output: [...], control: { terminate: true } }` (`26-plan-mode.ts:48`); `defineExtension({ tools: [submitPlan], sections: [section("plan_mode", ...)] })` (`26-plan-mode.ts:52-58`).
- `enterPlanMode = { extensions: { add: [Plan] }, tools: [read, submitPlan] }`, `leavePlanMode = { extensions: null, tools: null }` (`26-plan-mode.ts:60-64`); `settings: { extensions: [CodingTools] }` (`26-plan-mode.ts:85-90`); `root.agent(context).tools` (`26-plan-mode.ts:92-96`); `root.configure(enterPlanMode/leavePlanMode, context)` (`26-plan-mode.ts:95`, `26-plan-mode.ts:100`); `harness.snapshot(PlanDoc, root.id, context)` (`26-plan-mode.ts:98`); `root.context(context)` and system `message.sections`, `toolsAdded`, `toolsRemoved` (`26-plan-mode.ts:104-114`).

**Traps.** A fork keeps the plan it had at the fork entry (`26-plan-mode.ts:29`, `26-plan-mode.ts:36`); mode switches are conversation agent changes, not new conversations (`26-plan-mode.ts:60-64`); clearing both fields restores default selection and every tool (`26-plan-mode.ts:60-64`, `26-plan-mode.ts:100-101`); a null section value removes it (`26-plan-mode.ts:109-110`); the switch is visible as a system prompt change in the transcript (`26-plan-mode.ts:104-105`).

**Why.** Shows role packs as committed docs + sections + tool selection, useful for phase task role definitions and typed submit verbs (`26-plan-mode.ts:29-64`, `26-plan-mode.ts:95-114`).

### 27-reviewer.ts — reviewer conversation with its own role

**Demo.** A reviewer conversation with a cheaper model, a review role/loop, read-only tools, and its own checkout (`27-reviewer.ts:1-4`).

**Pins.**
- `DONE = "No further findings."` (`27-reviewer.ts:31`); `defineExtension({ sections: [section("role", ... )], hooks: [hook(GenerationTask, { onYield: (answer) => ... })] })` (`27-reviewer.ts:33-47`); `onYield` returning `undefined` on `DONE` or `{ kind: "continue", continue: ... }` otherwise (`27-reviewer.ts:38-45`).
- `fauxProvider({ models: [{ id: "big" }, { id: "small" }] })` (`27-reviewer.ts:55-57`); `Harness.open(..., { models, registry, settings: { extensions: [CodingTools] }, env: ({ cwd = process.cwd() }) => new NodeExecutionEnv({ cwd }) }, context)` (`27-reviewer.ts:64-77`); `harness.root(context, { agent: { model: big } })` (`27-reviewer.ts:78`).
- `harness.createConversation({ ownership: { kind: "ownerless" }, agent: { model: small, extensions: [CodingTools, Reviewer], tools: [createReadTool()], cwd: worktree } }, context)` (`27-reviewer.ts:80-93`); `reviewer.agent(context)` → `model.modelId`, `extensions.map(e => e.name)`, `tools.map(t => t.name)`, `cwd` (`27-reviewer.ts:94-101`); `reviewer.submit(...).wait(context)` (`27-reviewer.ts:103`); `reviewer.entries({}, 20, ...)`, `AssistantEntry.is` (`27-reviewer.ts:104-111`).

**Traps.** The reviewer's model, exact extension selection/order, only the read tool, and directory are stored on its conversation and survive restart (`27-reviewer.ts:51-53`, `27-reviewer.ts:80-93`); the loop continues every answer without `DONE` (`27-reviewer.ts:32-46`); ownership is explicitly `ownerless` here (`27-reviewer.ts:84`) — `createConversation()` requires explicit ownership and infers none (`docs/spec.md:865-873`); task-owned children copy every field from the owner conversation (`docs/spec.md:886-891`).

**Why.** Closest local analogue to a fresh phase conversation with its own role pack and read-only tools; swap `ownerless` for `{ kind: "task", taskId }` when the phase task must own it (`27-reviewer.ts:82-93`; `docs/spec.md:865-873`).

### 28-sandbox-per-conversation.ts — sandbox per conversation

**Demo.** One sandbox per conversation, recorded in an app doc and looked up by `HarnessOptions.env` on every tool call (`28-sandbox-per-conversation.ts:1-5`).

**Pins.**
- `defineDoc<{ path?: string }>({ checkpointWhen: () => false, kind: "app.sandbox", version: 1, scope: "conversation", history: "latest", fork: "initial", initial: () => ({}) })` (`28-sandbox-per-conversation.ts:18-27`).
- `Harness.open(..., { models, registry, env: async ({ conversationId, read }, envContext) => { const sandbox = await read.snapshot(Sandbox, conversationId, envContext); return sandbox?.path === undefined ? undefined : new NodeExecutionEnv({ cwd: sandbox.path }); } }, context)` (`28-sandbox-per-conversation.ts:41-55`).
- `harness.createConversation({ ownership: { kind: "ownerless" }, agent: { model }, init: async (tx, id) => { (await tx.doc(Sandbox, id)).path = path; } }, context)` (`28-sandbox-per-conversation.ts:57-71`); separate alice/bob conversations and note files (`28-sandbox-per-conversation.ts:74-79`).

**Traps.** Only committed reads: env uses `read.snapshot(Sandbox, conversationId, envContext)` (`28-sandbox-per-conversation.ts:48-51`); a conversation without a sandbox gets no environment, so its tools fail cleanly (`28-sandbox-per-conversation.ts:48-51`) — spec confirms no `env` option or an `undefined` result means no environment (`docs/spec.md:1026-1039`); `fork: "initial"` means a fork gets no sandbox until the app assigns one (`28-sandbox-per-conversation.ts:18`, `28-sandbox-per-conversation.ts:25`); each sandbox is created in the creating commit's `init` (`28-sandbox-per-conversation.ts:57-70`).

**Why.** Exact local template for the project's `SandboxDoc` resolved by `HarnessOptions.env`; `env` is called at each use and receives `conversationId`, `cwd`, and a committed-doc reader (`28-sandbox-per-conversation.ts:43-52`; `docs/spec.md:1026-1031`).

### 29-tool-override.ts — bash override and timing wrap

**Demo.** Replace bash for selected conversations with a venv bash, and wrap whichever bash wins with a timing decorator (`29-tool-override.ts:1-4`).

**Pins.**
- `createBashTool({ commandPrefix: "source .venv/bin/activate" })` in extension `Venv` (`29-tool-override.ts:28-32`); `wrapTool(createBashTool(), (bash) => ({ ...bash, execute: async (args, api, callContext) => { try { return await bash.execute(...) } finally { timings.push(...) } } }))` under `defineExtension({ wraps: [...] })` (`29-tool-override.ts:34-51`, import at `29-tool-override.ts:20`).
- `registry.install(CodingTools/Timing/Venv)` order (`29-tool-override.ts:68-71`); `settings: { extensions: [CodingTools, Timing] }` (`29-tool-override.ts:72-82`); `harness.createConversation({ ownership: { kind: "ownerless" }, agent: { model, extensions: { add: [Venv] } } }, context)` (`29-tool-override.ts:84-88`); `conversation.submit(...).wait`, `conversation.entries`, `ToolResultEntry.is`, `ToolResultMessage` (`29-tool-override.ts:90-95`).

**Traps.** A same-name tool selected after `CodingTools` replaces it in place (`29-tool-override.ts:28-32`); wrappers never capture a base tool, so reloading either bash keeps the wrapper working (`29-tool-override.ts:34`); `Venv` is installed but not selected by default (`29-tool-override.ts:77-79`); the wrapper times whichever bash won (`29-tool-override.ts:1-2`, `29-tool-override.ts:36-51`).

**Why.** Pins the `wrapTool` audit-wrap mechanism and per-conversation tool overrides for phase role packs (`29-tool-override.ts:34-51`, `29-tool-override.ts:85-88`).

### 30-reload-and-restart.ts — reload during a call and restart

**Demo.** Reload an extension while a call runs, then restart the process; running work keeps its original code, stored choices are names (`30-reload-and-restart.ts:1-4`).

**Pins.**
- `loadVersioned(version)` → `defineExtension({ name: "versioned", tools: [defineTool({ parameters: obj({}), execute: async () => { started(); await gate; return { output: [{ type: "text", text: version }] }; } })] })` (`30-reload-and-restart.ts:19-38`); `harness.open` helper over `openNodeSqliteStorage(join(directory, "session.sqlite"))` (`30-reload-and-restart.ts:46-48`).
- `registry.install(loadVersioned("v1"))`, `harness.root(context, { agent: { model, extensions: [loadVersioned("v1")] } })` (`30-reload-and-restart.ts:50-57`); `ToolResultEntry.is` + `root.entries` to read the last result (`30-reload-and-restart.ts:58-62`); mid-call `registry.install(loadVersioned("v2"))` after `await running`, then `release()` (`30-reload-and-restart.ts:64-77`).
- Second process: `createRegistry()` → `open` → `harness.root`, `root.agent(context).tools` before and after `registry.install(loadVersioned("v3"))` (`30-reload-and-restart.ts:82-89`).

**Traps.** Selected extensions are stored by name, never by code (`30-reload-and-restart.ts:54-56`); a call running during reload finishes on v1, the next call uses v2 (`30-reload-and-restart.ts:64-79`); after restart, before installing the extension, the conversation has no such tools, and after installing v3 the tools return (`30-reload-and-restart.ts:82-89`); task definitions must likewise be reinstalled after restart for pending tasks (`22-subagent-background.ts:210-212`).

**Why.** Directly relevant to parked jobs and versioned task definitions: names survive restarts, code must be installed to bind them (`30-reload-and-restart.ts:54-56`, `30-reload-and-restart.ts:82-89`).

### 31-transcript.ts — transcript over a windowed view

**Demo.** Client transcript over the windowed conversation view: merge watch values, mark skipped ranges as gaps, load gaps and earlier pages, resume after the newest entry (`31-transcript.ts:1-5`).

**Pins.**
- `ConversationTranscript`, `type TranscriptItem`, `type TranscriptView` imports (`31-transcript.ts:8-15`); `root.commit(tx => tx.appendEntry(root.id, { kind: "chat", data: ... }), context)` (`31-transcript.ts:24-30`).
- `TranscriptView.items` renderer distinguishing `item.kind === "entry"` / `"gap"` / `"earlier"` (`31-transcript.ts:33-52`); `new ConversationTranscript((query, limit, ctx) => root.entries(query, limit, undefined, ctx), { pageSize: 20 })` (`31-transcript.ts:59-62`); window `{ min: 10, max: 20 }`, `root.watch(context, window)` (`31-transcript.ts:63-64`).
- `transcript.merge(watch.value)`, `watch.start(call => call.kind === "value" && (view = transcript.merge(call.value)))` (`31-transcript.ts:65-71`); `transcript.loadEarlier(context)` (`31-transcript.ts:78-80`); `watch.stop()`, `root.watch(context, { ...window, ...transcript.resume })` (`31-transcript.ts:82-88`).
- `firstGap` over `Extract<TranscriptItem, { kind: "gap" }>` and `transcript.fillGap(gap, context)` loop (`31-transcript.ts:54-55`, `31-transcript.ts:95-99`); short-drop resume with the same `transcript.resume` (`31-transcript.ts:101-107`); final `watch.stop()` (`31-transcript.ts:109-110`).

**Traps.** The attach window holds the newest `min` entries and the transcript shows `earlier` above them (`31-transcript.ts:59-66`); live appends drop the oldest past `max` from the window but the transcript keeps them (`31-transcript.ts:73-76`); after missing 40 entries (> `max`), resume starts at the newest `min` again and `before` produces a gap (`31-transcript.ts:82-88`); `fillGap` fills one page at a time (`31-transcript.ts:95-99`); a short 3-entry drop resumes without a gap (`31-transcript.ts:101-107`); spec confirms `resume` is `{ from }` right after `newest`, `fillGap()` loads `pageSize` from a gap, and a window past `newest` creates a gap (`docs/spec.md:6480-6488`, `docs/spec.md:6506-6513`).

**Why.** Canonical watch-projection for a durable UI: the engine stays a verb/doc machine while the client reconstructs full history from windowed views (`31-transcript.ts:60-71`, `31-transcript.ts:82-99`; `docs/spec.md:6506-6513`).

## 3. What espec takes from this wave

- GREEN phase coding tools + audit wraps → 16: `CodingTools`, `hook(ToolTask, { beforeTool, afterTool })`, per-call `HarnessOptions.env` (`16-coding-tools.ts:48-75`).
- Admission keyed to a submission's settlement → 17: await the host's own `Submission`, treat `unanswered` as a distinct branch (`17-print.ts:43-52`).
- Watch-based projection → 18/20/31: view source (`18-json.ts:72-97`), late attach with `LiveState.tools` + streamed text (`20-late-join.ts:57-80`), `ConversationTranscript` over a windowed view (`31-transcript.ts:59-99`).
- Gate input arriving while a phase conversation is busy → 19: `InboxDoc`, `whenBusy` place/reject, withdrawal before placement (`19-inbox.ts:36-55`).
- Supervisor/phase task owning a fresh conversation → 21: `ownership: { kind: "task", taskId }`, `scanConversations` dedupe, `requestId`, `api.details()` for UI attachment (`21-subagent-foreground.ts:52-75`).
- Restart-safe background child → 22: conversation-owned child, `requestId` answer dedupe, docs registry, definitions reinstalled after restart (`22-subagent-background.ts:183-212`, `22-subagent-background.ts:355-365`).
- Supervisor/phase/check tree → 23: parked `waiting` checkpoint, `runtime.outcomes()`, `failFast`, bottom-up abort, `watchTaskGraph`, restart continuation (`23-child-tasks.ts:71-97`, `23-child-tasks.ts:123-143`).
- Long-lived phase conversation → 24: compaction settings are live, `LiveDoc.compactions` is watchable, context derives from committed entries/summaries (`24-compaction.ts:46-63`, `24-compaction.ts:104-110`).
- `SandboxDoc` resolved per phase conversation → 25/28: `env` called at each use with the conversation's `cwd`, `read.snapshot(Sandbox, conversationId, ...)`, `section("cwd", input.env?.cwd)`, `fork: "initial"` (`25-coding-agent.ts:52-63`; `28-sandbox-per-conversation.ts:18-55`).
- Phase role pack as committed doc + sections + tool selection → 26: mode switches are agent changes on one conversation, restored by clearing both fields (`26-plan-mode.ts:29-64`).
- Fresh phase conversation with its own role and read-only tools → 27: model, extension order, tools and `cwd` stored on the conversation; swap `ownerless` for a task owner (`27-reviewer.ts:80-93`).
- Audit wraps and per-conversation tool overrides → 29: `wrapTool` holds no base tool, same-name selection replaces in place (`29-tool-override.ts:28-51`, `29-tool-override.ts:84-88`).
- Parked jobs and versioned task definitions → 30: extensions and tasks are stored by name, so the code must be installed before work resumes (`30-reload-and-restart.ts:54-56`, `30-reload-and-restart.ts:82-89`).
