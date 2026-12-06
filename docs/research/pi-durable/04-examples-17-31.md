# Research: pi-durable test examples 17–31 (packages/durable/test/examples, v1.0.0)

Provenance: read-only recon of the local clone at /Users/aleksrdvn/Projects/durable-code-agent (pinned at tag v1.0.0).

## Summary

Examples 17–31 are the advanced usage layer of `packages/durable`: they cover tool turns and hooks, submission/inbox policy, late-joining observers, two subagent patterns, durable child tasks, compaction, per-conversation agent/sandbox/tool configuration, and reload/restart. The central invariant throughout is that transcripts, documents, tasks, and submissions are committed before being observed; events and views are projections of those commits (`packages/durable/docs/architecture.md:8-14`). For espec, the most directly reusable pieces are `22` (foreground subagent tool with replay-safe child creation), `23` (persistent background subagents with reporter tasks and request-ID dedupe), `24` (durable task graph for mechanical PROVE work), `25` (compaction at gate boundaries), `27` (plan-mode agent configuration), and `29`/`30` (isolated, tool-restricted per-phase conversations). The examples do not implement forks, human gates, or mechanical verification directly; those must be assembled from the primitives, and the fork API itself lives outside this range (`packages/durable/test/examples/02-forks.ts:27-33`).

## Key files

- `packages/durable/test/examples/17-coding-tools.ts:48-99` — `ToolTask` hooks, `CodingTools`, JSONL storage, per-call environment, transcript inspection.
- `packages/durable/test/examples/18-print.ts:31-53` — one-shot submit/wait/commit answer pattern.
- `packages/durable/test/examples/19-json.ts:80-103` — `watchEvents()` vs `root.watch()` raw ops, attach before submit.
- `packages/durable/test/examples/20-inbox.ts:27-72` — busy-conversation inbox: follow-up, steer, write, reject, withdrawal, placement order.
- `packages/durable/test/examples/21-late-join.ts:54-100` — mid-run attachment to view state and event stream; delta handling.
- `packages/durable/test/examples/22-subagent-foreground.ts:39-136` — replay-safe subagent tool, task-owned child, details-based UI attachment.
- `packages/durable/test/examples/23-subagent-background.ts:46-360` — persistent named subagents; `defineDoc`, Anchor/Reporter `defineTask`s, background ownership, restart.
- `packages/durable/test/examples/24-child-tasks.ts:29-141` — child tasks, `failFast`, `runtime.outcomes()`, abort, task graph, restart.
- `packages/durable/test/examples/25-compaction.ts:41-123` — background/manual/overflow compaction; live settings getters; `CompactionEntry`.
- `packages/durable/test/examples/26-coding-agent.ts:29-81` — per-conversation `cwd`, live settings, prompt sections.
- `packages/durable/test/examples/27-plan-mode.ts:29-115` — plan document, `submit_plan` with `control: { terminate: true }`, `configure()` mode switch.
- `packages/durable/test/examples/28-reviewer.ts:33-111` — separate reviewer conversation, cheaper model, read-only tools, `onYield` review loop.
- `packages/durable/test/examples/29-sandbox-per-conversation.ts:19-82` — sandbox document + environment lookup for every tool call.
- `packages/durable/test/examples/30-tool-override.ts:29-102` — same-name tool replacement and `wrapTool()` decoration.
- `packages/durable/test/examples/31-reload-and-restart.ts:20-90` — extension reload mid-call, stored-by-name selection, restart without installation.
- Supporting contract docs: `packages/durable/README.md:188-210`, `:289-319`, `:388-497`; `packages/durable/docs/architecture.md:8-14`, `:96-160`; `packages/durable/docs/spec.md:641-672`, `:2175-2245`, `:2514-2560`.

## Structure / flow

- **Host bootstrap (repeated across examples):** `createModels()` + provider registration, `createRegistry()` + `registry.install(...)`, `Harness.open(storage, { models, registry, settings?, env? }, context)`, then `harness.root(context, { agent: { model, ... } })` or `harness.createConversation({ ownership, agent, init }, context)`. Every async call receives a Chord `Context`; all examples use `BACKGROUND_CONTEXT`.
- **Run chain:** `conversation.submit(...)` admits a `Submission`; a built-in `pi.generation` task calls the model; tool calls become `pi.tool` tasks owned by that generation; partials, entries, tool slots, and inbox state are committed; `submission.wait()` observes settlement, not global idleness (`18-print.ts:1-2`, `README.md:75-102`).
- **Task graph:** tasks have an owner (conversation or task) and durable checkpoints. `background: true` makes a boundary that ordinary `abort()` and idle waits do not cross; `abort({ background: true })` does (`23:56-60`, `architecture.md:130-160`).
- **Projections:** `viewState()`/`watch()` and `watchEvents()` are derived from commits; late clients get current state plus future deltas, no replay (`21:1-2`, `architecture.md:6`).
- **espec-shaped flow (inference):** root job conversation holds plan, gates, and phase results; RED/GREEN are forked or task-owned conversations with per-phase agent/sandbox/tool config; PROVE is a durable task tree; observations flow to root via `submit({ type: "write", ... })` or follow-up inputs.

## Findings — per example

### 17 — `17-coding-tools.ts`

**(a) Demonstrates:** A full coding-agent tool turn on JSONL storage: model reads, edits, runs `bash`, and finally answers; a `ToolTask` hook times a large `cat`; storage directory is deliberately left for inspection.

**(b) API calls / patterns:**
- `hook(ToolTask, { beforeTool: ..., afterTool: ... })` (`17:51-60`); `registry.install(CodingTools)` (`17:66`).
- `openNodeJsonlStorage(directory, context)` then:
  ```ts
  const harness = await Harness.open(
  	storage,
  	{ models, registry, env: (target) => new NodeExecutionEnv({ cwd: target.cwd ?? process.cwd() }) },
  	context,
  );
  ```
  (`17:70-75`)
- Root carries `agent: { model: { provider: "faux", modelId: "faux-1" }, cwd: directory }` (`17:76`).
- `await (await root.submit({ type: "input", content: "Greet durable instead." }, context)).wait(context)` (`17:79`).
- Transcript read: `root.entries({}, 20, undefined, context)`; `ToolResultEntry.is(entry)`; `tx.entry(AssistantEntry, settled.answer)` (`17:81-95`).

**(c) Semantics / invariants:** Tools touch files and processes only through the environment built per use; the environment follows the conversation agent's `cwd` (`17:64-69`). Each tool call is a durable `pi.tool` task owned by the generation, which waits for tool tasks and continues with the next generation (`17:78`). Hooks see every call before and after execution. JSONL directory is a durable artifact; the example leaves it in `/tmp` for inspection.

**(d) espec applicability:** Use `beforeTool`/`afterTool` hooks as audit/policy points around RED/GREEN agent actions (for example block writes outside a designated worktree). The per-call `env` callback is the natural place to bind a phase conversation to its assigned workspace/container. Reading tool results and committing the final assistant entry shows how to extract a phase answer for a human gate.

### 18 — `18-print.ts`

**(a) Demonstrates:** Print-mode host: submit one prompt, print the settled answer; real OpenAI when `OPENAI_API_KEY` exists, scripted faux model otherwise (`18:1-4`).

**(b) API calls / patterns:**
- Inline extension:
  ```ts
  defineExtension({
  	name: "coding",
  	tools: [createReadTool(), createBashTool()],
  	sections: [section("preamble", () => "You are a concise coding assistant.", { tag: false })],
  })
  ```
  (`18:32-38`)
- `Harness.open(new MemoryStorage(), { models, registry, env: () => env }, context)` (`18:40`).
- `const settled = await submission.wait(context)`; on `settled.status === "done" && settled.type === "input"`, `root.commit((tx) => tx.entry(AssistantEntry, settled.answer), context)` (`18:43-48`). Unanswered answers print `settled.reason` and set `process.exitCode` (`18:49-52`).

**(c) Semantics / invariants:** The host awaits its own `Submission`, not global idle (`18:1`). A `MemoryStorage` host is fine for one-shot runs. Settled input has `status: "done"`, an `answer: EntryId`, and a user `entry`; failures are `unanswered` with a `reason` (`docs/spec.md:180-233`).

**(d) espec applicability:** Smallest template for "run one phase agent and collect its answer" (for example RED or GREEN). The explicit `unanswered` branch matters for gate UIs: a failed agent turn should not be treated as a phase result.

### 19 — `19-json.ts`

**(a) Demonstrates:** JSON-lines streaming of one run, in two modes: `--events` (agent events, starting with `snapshot`) and `--ops` (raw `ConversationView` frames, starting with the view). Storage backend is selectable: sqlite (default), jsonl, memory; paths printed to stderr (`19:1-8`).

**(b) API calls / patterns:**
- Storage selection: `openNodeSqliteStorage(location)`, `openNodeJsonlStorage(location, context)`, `new MemoryStorage()` (`19:41-50`).
- Events mode:
  ```ts
  const stream = await watchEvents(harness, root.id, context);
  print(stream.snapshot);
  stream.start(async (events) => { for (const event of print) print(event); });
  stop = () => stream.stop();
  ```
  (`19:82-88`)
- Ops mode:
  ```ts
  const watch = await root.watch(context);
  print({ view: watch.value });
  watch.start(async (_value, ops) => print({ ops }));
  ```
  (`19:89-93`)
- Attach before submitting (`19:80`); after `submission.wait()` and `harness.waitForIdle()`, a `setTimeout(0)` lets the last batch reach the listener before `stop()` (`19:96-101`).

**(c) Semantics / invariants:** Events are derived from committed view changes, one batch per commit, and apply on top of `stream.snapshot`; raw ops are the exact Chord operations of each commit (`README.md:370-386`, `architecture.md:6`). Late or reconnecting clients start from current state; history is not replayed. A slow watch keeps at most 100 undelivered frames before collapsing to a full view (`README.md:287`).

**(d) espec applicability:** This is the natural wire protocol for an espec observer/UI: machine-readable PROVE evidence, gate status, and multi-client dashboards. Attach observers before starting a phase if no event may be missed; attach after start if only current state plus deltas are needed (see `21`).

### 20 — `20-inbox.ts`

**(a) Demonstrates:** What happens to submissions while a conversation is busy: default follow-up, steer, write, reject, withdrawal, and inspection of `InboxDoc` (`20:1-3`).

**(b) API calls / patterns:**
- `settings: { followUpMode: "all" }` (`20:29`).
- Four submissions while the first answer is gated:
  ```ts
  const followUp = await root.submit({ type: "input", content: "A follow-up" }, context);
  const steer = await root.submit({ type: "input", content: "A steer", whenBusy: "steer" }, context);
  const note = await root.submit({ type: "write", entry: { kind: "app.note", data: "noted while busy" } }, context);
  const withdrawn = await root.submit({ type: "input", content: "Never mind" }, context);
  ```
  (`20:37-40`)
- `whenBusy: "reject"` throws; `withdrawn.abort(context)` withdraws a still-queued submission (`20:41-46`).
- `harness.snapshot(InboxDoc, root.id, context)` and `inbox?.items.map((item) => `${item.id} ${item.mode}`)` (`20:48-52`).
- The release of the gated first answer triggers placement: "the write is placed first, then the steer and the follow-up, which start the next run together" (`20:54-56`).

**(c) Semantics / invariants:** `whenBusy` defaults to `followUp`; `steer` joins the running work after the current tool round; `write` appends an entry without invoking the model; `reject` writes no record and throws `ConversationBusy` (`docs/spec.md:2175-2180`). Boundary order is writes first, then user items in ID order; `followUpMode: "all"` places all queued follow-ups at one boundary (`docs/spec.md:2191-2198`). A queued submission can be withdrawn; cancelling `Submission.wait()` only cancels the wait (`20:45`, `README.md:304-306`).

**(d) espec applicability:** Human gates during a busy agent turn can be modeled as submissions: approval/rejection as a `write` entry (no new model turn), an urgent correction as `whenBusy: "steer"`, and a normal next instruction as the default follow-up. `InboxDoc` is the durable pending-gate queue; withdrawal supports "never mind" UI actions. `followUpMode: "all"` controls whether multiple queued gate decisions land in one successor run.

### 21 — `21-late-join.ts`

**(a) Demonstrates:** A client attaching halfway through a run: it first receives current state (structural view or event snapshot), then only subsequent changes (`21:1-2`).

**(b) API calls / patterns:**
- Tool streams output with `api.output(`${n}\n`)` every 100 ms (`21:33-39`).
- Structural client:
  ```ts
  const view = await root.viewState(context);
  const live = view.value.docs["pi.live"] as LiveState;
  view.subscribe((value) => { const slot = (value.docs["pi.live"] as LiveState).tools?.[0]; ... });
  ```
  (`21:59-69`)
- Event client: `watchEvents(harness, root.id, context)`, `stream.snapshot.tools`, then `stream.start(...)` (`21:72-93`).
- Delta application:
  ```ts
  output =
  	"set" in event.output
  		? event.output.set
  		: output.slice(event.output.trimStart ?? 0) + (event.output.append ?? "");
  ```
  (`21:80-84`); `message_update` text deltas come from `event.changes` (`21:86-88`).
- Cleanup: `await stream.stop()`, `view.dispose()`, `await harness.close(context)` (`21:98-100`).

**(c) Semantics / invariants:** The view contains the committed transcript and docs, including running tool output; the snapshot event carries the same state and later events apply on top (`21:58`, `21:71`). Event output patches can be `set`, `trimStart + append`, or `append`; text updates are deltas. Partial/tool output is committed at most every 100 ms (`README.md:287`). No historical replay.

**(d) espec applicability:** Approval UIs can attach to a RED/GREEN run already in progress and render its current tool state, then follow live output. A PROVE observer can attach mid-run without needing the full history. Implement both structural (`viewState`) and event (`watchEvents`) clients depending on whether the consumer needs full state or incremental UI deltas.

### 22 — `22-subagent-foreground.ts`

**(a) Demonstrates:** A custom `subagent` tool whose call creates a child conversation it owns, runs one task there, and returns the child's answer; aborting the tool aborts the child; a UI discovers the child through running tool details and nests its events under the call (`22:1-3`).

**(b) API calls / patterns:**
- `defineTool({ ..., replay: "safe", execute: async (args, api, callContext) => ... })` (`22:42-48`).
- Crash-safe, idempotent child creation in one commit (`22:52-61`):
  ```ts
  const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0];
  if (existing !== undefined) return existing.id;
  const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
  await configure(tx, created.id, { extensions: { remove: [Subagent] } });
  ```
- UI link: `await api.details({ conversationId: child }, callContext)` (`22:63`) and final `details: { conversationId: child }` (`22:73`).
- Child driving:
  ```ts
  const handle = (await api.conversation(child, callContext))!;
  const request = { type: "input", content: task, requestId: `subagent:${api.taskId}` } as const;
  const settled = await (await handle.submit(request, callContext)).wait(callContext);
  ```
  (`22:65-68`)
- Answer extraction: `api.commit((tx) => tx.entry(AssistantEntry, answer), callContext)` (`22:33-36`).
- UI recursion: on `tool_execution_update`, read `event.details.conversationId` and `attach(child, `${indent}  `)` (`22:113-126`).

**(c) Semantics / invariants:** A task-owned conversation starts as a copy of the owner task's conversation's agent; `configure()` inside the same creation commit overrides it. A child owned by the calling tool task means aborting the tool aborts the child, and the tool call finishes only once child work is done (`22:50-51`). `replay: "safe"` is justified only because a rerun finds the existing child by owner task ID and the existing submission by `requestId` (`22:46-47`, `22:54`, `22:67`). Removing `Subagent` from the child prevents recursive delegation.

**(d) espec applicability:** Direct template for the root job's RED or GREEN agent tool: the model can delegate self-contained work and receive the answer synchronously. The `details.conversationId` contract is what lets the human gate UI attach to and audit the phase conversation. Caveat: foreground ownership holds the parent turn open, so long RED/GREEN phases should normally use the `23` background pattern; keep `22` for short synchronous lookups.

### 23 — `23-subagent-background.ts`

**(a) Demonstrates:** Persistent named background subagents behind one `subagent` tool: spawn, send (steer or follow-up), stop, status; subagent answers are reported back into the main conversation; all of it survives a process restart (`23:1-4`).

**(b) API calls / patterns:**
- Registry document with fork policy:
  ```ts
  const Subagents = defineDoc<{ agents: Record<string, Subagent>; reporters: Record<string, TaskId> }>({
  	kind: "app.subagents", version: 1, scope: "conversation",
  	history: "latest", fork: "initial",
  	initial: () => ({ agents: {}, reporters: {} }),
  });
  ```
  (`23:46-54`); each `Subagent` stores `conversationId` and `reported: EntryId[]` (`23:41-45`).
- Anchor task finishes immediately but owns the child conversation (`23:56-71`):
  ```ts
  const Anchor = defineTask<null, { phase: "done" }, null>({
  	name: "app.subagent-anchor", version: 1,
  	initial: () => ({ phase: "done" }),
  	phases: { done: (_a, runtime, taskContext) => runtime.commit(() => ({ status: "terminal", ... }), taskContext) },
  	abort: ...,
  });
  ```
- Reporter task phases (`23:79-126`): deliver input to subagent with `whenBusy: followUp ? "followUp" : "steer"` and `requestId: `subagent:${reporter.id}`` (`23:89-91`); decide and checkpoint report in one commit (`23:93-106`); post report to main with `whenBusy: "followUp"` and `requestId: `subagent-report:${reporter.id}`` (`23:111-121`).
- Spawn in one commit (`23:183-203`):
  ```ts
  const background = { ownership: { kind: "conversation" }, background: true } as const;
  const anchor = await tx.createTask(Anchor, null, background);
  const child = await tx.createConversation({ ownership: { kind: "task", taskId: anchor } });
  await configure(tx, child.id, {
  	extensions: { remove: [SubagentTools] },
  	instructions: `You are the subagent "${name}". Answer the main agent's requests.`,
  });
  state.reporters[api.taskId] = await tx.createTask(Reporter, input, background);
  ```
- `replay: "unsafe"` for the tool, because repeating `stop` could stop newer work (`23:144-146`).
- Busy check: `api.snapshot(LiveDoc, found.conversationId, callContext)?.run !== undefined` (`23:165-167`); stop via `api.conversation(id).abort(callContext)` (`23:175-178`).
- Task definitions shipped with the extension: `defineExtension({ name: "subagent-tools", tasks: [Anchor, Reporter], tools: [subagentTool] })` (`23:211`).
- Host waits: `harness.waitForTask(id, context)` for every reporter plus `root.waitForIdle(context)` (`23:320-325`).
- Restart: `await harness.close(context)` while reporter pending, then reopen same SQLite storage with the same registry and reattach `follow()` (`23:350-360`).

**(c) Semantics / invariants:** Background conversation-owned tasks are a boundary: normal abort/Esc and idle waits stop there, but `abort({ background: true })` reaches past it (`23:56-60`). Task phases checkpoint durably; after restart they resume from the last checkpoint, but only once the host has installed the extension that defines the task (`23:209-211`). Request IDs give exactly-once submission within a conversation, so neither the subagent message nor the report is duplicated after a crash (`23:75-76`, `23:90`, `23:116`). `reported: EntryId[]` prevents reporting one answer twice when several messages end in one answer (`23:43-44`, `23:101-105`). Aborted/withdrawn inputs produce no report (`23:95-98`). Reports arrive as ordinary follow-up inputs formatted `[subagent NAME ...] ...` and are recognized by the UI (`23:105`, `23:291-296`).

**(d) espec applicability:** This is the strongest template for RED/GREEN as long-lived, named, durable phases: spawn each phase as a background subagent, deliver gate decisions via `send` with explicit steer/follow-up choice, stop mid-phase on human cancellation, and have PROVE/file results reported back to the root conversation as follow-up inputs. The `Subagents` document is the workflow's phase registry; `fork: "initial"` ensures a fork of the root does not inherit subagents. On boot, install the extension that defines Anchor/Reporter before calling `resume()` or waiting; otherwise pending reporters remain blocked.

### 24 — `24-child-tasks.ts`

**(a) Demonstrates:** A checkout task that creates four payment child tasks, waits for them, handles `failFast`, aborts with refunds, prints the live task tree, and continues after a process restart (`24:1-4`).

**(b) API calls / patterns:**
- `defineTask<PaymentInput, { phase: "charge"; at: number }, PaymentResult>` with phases and `abort` (`24:29-55`).
- Child creation + wait commit (`24:66-73`):
  ```ts
  payments.push(await tx.createTask(Payment, { card }, { ownership: { kind: "task", taskId: task.id } }));
  return { status: "waiting", checkpoint: { phase: "decide", payments }, on: payments, policy: "failFast" };
  ```
- Result read: `await runtime.outcomes(task.state.checkpoint.payments, taskTaskContext)` (`24:76`).
- Root-owned parent: `root.commit((tx) => tx.createTask(Checkout, { cards }, { ownership: { kind: "conversation" } }), context)` (`24:112-113`).
- Observation and control: `harness.resume()` (`24:124`), `harness.taskGraph(context)` with `graph.value`/`graph.dispose()` (`24:126-128`), `harness.abortTask(id, context)` (`24:129`), `harness.waitForTask(id, context)` (`24:120`, `24:130`, `24:138`).
- Restart: close, `Harness.open(...)` again, `root()` again, `waitForTask(id)` resumes the same task (`24:132-138`).

**(c) Semantics / invariants:** With `policy: "failFast"`, the first failed child aborts the others; the parent is not aborted and decides its own outcome after all children are done (`24:57-59`, `24:75-85`). Abort is bottom-up: children finish their own compensation before the parent's abort handler runs (`24:49-54`, `24:88-92`). A `waiting` task runs no code until dependencies settle. Task graph nodes expose `owner`, status, and `on` edges (`24:101-111`). `Harness.open()` reconciles but does not dispatch; `resume()` or a progress call starts scheduling (`README.md:186`, `docs/spec.md:630-640`).

**(d) espec applicability:** PROVE should be a durable task like `Checkout`: create child tasks for build/test/lint/diff checks, wait with `allSettled` (or `failFast` to cancel remaining checks), read `runtime.outcomes()`, and commit a terminal outcome outside any agent's model context. Host cancellation (`abortTask`) gives human gate "abort promotion" semantics with cleanup. `harness.taskGraph()`/`watchTaskGraph()` can drive a live PROVE panel; restarting the espec process mid-PROVE does not lose the verification workflow.

### 25 — `25-compaction.ts`

**(a) Demonstrates:** Three compaction paths: background compaction during a long chat, manual compaction while an answer is still streaming, and automatic compaction plus retry after a provider context overflow (`25:1-3`, `25:19-21`).

**(b) API calls / patterns:**
- Tiny model: `fauxProvider({ models: [{ id: "tiny", contextWindow: 3000, maxTokens: 1000 }] })` (`25:41`).
- Live settings getter (`25:46-54`):
  ```ts
  const settings = {
  	get compaction() {
  		return { reserveTokens: 1000, keepRecentTokens: 400, backgroundTokens };
  	},
  };
  ```
- Wait for background compactions: `(await harness.snapshot(LiveDoc, root.id, context))?.compactions ?? []`, then `harness.waitForTask(taskId, context)` (`25:60-62`).
- Manual compaction while busy (`25:84-92`):
  ```ts
  const manual = await root.compact("Keep the hotel shortlist", context);
  const { state } = await harness.waitForTask(manual, context);
  const placement = state.outcome.status === "completed" ? state.outcome.result.submissionId : undefined;
  const summary = (await harness.submission(placement!, context))!;
  ```
- Disable background with `backgroundTokens = 0` (`25:97`); simulate overflow with `fauxAssistantMessage("", { stopReason: "error", errorMessage: "prompt is too long" })` (`25:31-34`).
- Inspect context vs storage: `conversation.context(context)`, `conversation.entries({}, 1000, undefined, context)`, `CompactionEntry.is(view.head) ? view.head.data.reason : undefined` (`25:105-110`).

**(c) Semantics / invariants:** Blocking threshold is `contextWindow - reserveTokens` = 2000; background compaction starts `backgroundTokens` below that, here at 1200 (`25:46`). Settings are read at each use, so the getter changes behavior live (`25:47`). Manual `compact()` returns a task ID, not the summary entry; its summary is placed through a write submission at once when idle, otherwise at the next boundary (`25:78-79`, `README.md:319-347`). The conversation keeps working while summarizing; `compact()` does not make it busy (`docs/spec.md:830-836`). On provider context overflow, generation compacts and retries once (`25:95-100`). Summaries are head writes; a summary cutting before the active range start settles `stale` when placed (`docs/spec.md:2207-2220`). Older entries remain in storage even though the model no longer sees them (`25:107-108`).

**(d) espec applicability:** RED/GREEN conversations can run long; enable background compaction and explicitly wait on `LiveDoc.compactions` at gate boundaries so the approval UI sees a settled context. Manual `compact("...")` before handing a phase to human review gives a bounded, purpose-built summary while preserving full transcripts in storage. Set `backgroundTokens = 0` when reproducibility of exact model context matters, for example during PROVE-adjacent steps.

### 26 — `26-coding-agent.ts`

**(a) Demonstrates:** A small coding agent with built-in coding tools, a prompt that knows the working directory, app-settings-backed policy getters, and an environment that follows the conversation's `cwd` (`26:1-3`).

**(b) API calls / patterns:**
- Prompt sections (`26:29-35`):
  ```ts
  section("preamble", () => "You are a coding agent. Use the tools to inspect the project.", { tag: false }),
  section("cwd", (input) => input.env?.cwd),
  ```
- Live settings (`26:42-50`):
  ```ts
  const settings: HarnessSettings = {
  	get toolExecution() { return userSettings.parallelTools ? "parallel" : "sequential"; },
  	get retry() { return { maxRetries: userSettings.maxRetries }; },
  };
  ```
- `const env = ({ cwd = workspace }: { readonly cwd?: string }) => new NodeExecutionEnv({ cwd });` (`26:54`).
- Mid-run change: `await root.configure({ cwd: join(workspace, "app") }, context)` and `userSettings.parallelTools = false`; both apply from the next use (`26:74-77`).
- Transcript check via `ToolResultEntry.is(entry)` (`26:65-69`).

**(c) Semantics / invariants:** Settings are read at every use and never stored; getters make them live (`26:40-41`, `README.md:210-229`). The Harness calls `env` for every tool call and request with the conversation's `cwd`, so changing `cwd` needs no restart (`26:52-54`). A model request is pinned when prepared; a change applies from the next request, though env-dependent tool calls and hooks resolve against current state (`README.md:203-207`).

**(d) espec applicability:** Bind RED and GREEN to different worktrees using `configure({ cwd })`, and expose gates such as "parallel tools allowed" through live settings without restarting the workflow. A `cwd` section in the prompt makes the workspace visible to the model, which helps human reviewers confirm which checkout a phase used.

### 27 — `27-plan-mode.ts`

**(a) Demonstrates:** Read-only plan mode as an extension with its own document; the agent writes a plan, switches back to full tools, and the model sees the switches as system prompt changes (`27:1-3`).

**(b) API calls / patterns:**
- Plan document (`27:29-36`):
  ```ts
  const PlanDoc = defineDoc<{ steps: string[] }>({
  	kind: "app.plan", version: 1, scope: "conversation",
  	history: "rewindable", fork: "asOf",
  	initial: () => ({ steps: [] }),
  });
  ```
- `submitPlan` writes the document and ends the run (`27:38-47`):
  ```ts
  await api.commit(async (tx) => { (await tx.doc(PlanDoc, api.conversationId)).steps = args.steps; }, callContext);
  return { content: [{ type: "text", text: "Plan submitted." }], control: { terminate: true } };
  ```
- Mode configuration (`27:60-62`):
  ```ts
  const enterPlanMode = { extensions: { add: [Plan] }, tools: [read, submitPlan] };
  const leavePlanMode = { extensions: null, tools: null };
  ```
- Host defaults: `settings: { extensions: [CodingTools] }` though `Plan` is installed (`27:80-88`).
- `root.configure(enterPlanMode, context)` / `root.configure(leavePlanMode, context)` (`27:93`, `27:98`); `harness.snapshot(PlanDoc, root.id, context)` (`27:96`); `root.context(context)` then inspect `message.sections`, `message.toolsAdded`, `message.toolsRemoved` (`27:102-111`).

**(c) Semantics / invariants:** Plan mode is just agent configuration: selecting extensions and restricting tools; `null` clears a field back to host defaults. An explicit tool array offers exactly those tools; `{ remove: [...] }` edits the inherited selection. `control: { terminate: true }` ends the run when every tool result in the round requests it, without needing another model response. A `rewindable`/`fork: "asOf"` document keeps the plan value as of a fork entry, so branches can see the plan that existed at their gate.

**(d) espec applicability:** Direct model for the "commit plan → start" gate: run the planning agent under `enterPlanMode`, persist the approved plan in `PlanDoc`, terminate with `submit_plan`, then `configure(leavePlanMode)` (or configure a RED-specific agent) only after human approval. Forking the root at the approval entry will carry the plan as of that entry; `PlanDoc.fork: "asOf"` is explicitly demonstrated here.

### 28 — `28-reviewer.ts`

**(a) Demonstrates:** A reviewer agent next to the main one: cheaper model, review role, review loop, read-only tools, and its own checkout (`28:1-3`).

**(b) API calls / patterns:**
- Review loop via hook (`28:31-44`):
  ```ts
  const DONE = "No further findings.";
  hook(GenerationTask, {
  	onYield: (answer) =>
  		textOf(answer).includes(DONE)
  			? undefined
  			: { continue: `Look again for anything you missed. Say "${DONE}" when there is nothing left.` },
  })
  ```
- Separate models: `fauxProvider({ models: [{ id: "big" }, { id: "small" }] })` (`28:52`).
- Default selection only `CodingTools`: `settings: { extensions: [CodingTools] }` (`28:70`).
- Reviewer conversation with everything persisted on it (`28:79-90`):
  ```ts
  const reviewer = await harness.createConversation(
  	{ ownership: { kind: "ownerless" },
  	  agent: { model: { provider: "faux", modelId: "small" },
  	           extensions: [CodingTools, Reviewer],
  	           tools: [createReadTool()], cwd: worktree } }, context);
  ```
- Verify with `reviewer.agent(context)` (`28:91-98`), submit/wait (`28:100`), transcript via `reviewer.entries()` (`28:101-108`).

**(c) Semantics / invariants:** All agent attributes — model, exact extension order, exact tools, and `cwd` — are stored per conversation and survive restart (`28:77-79`). Hooks only run in conversations that select the extension. `onYield` continues the run with another user message; first continuation wins, and it applies only when no user item or reset was selected at the final boundary. Read-only tools plus a separate worktree make "never edit files" a capability-level constraint, not just a prompt request.

**(d) espec applicability:** Template for a PROVE/review conversation with a cheaper model and read-only access to an isolated checkout. The `onYield` loop is useful for agent-only review passes, but PROVE's mechanical checks should not depend on the model's sentinel string; use durable tasks (`24`) and only report verified results through `reviewer`-style transcripts. The explicit `extensions: [CodingTools, Reviewer]` order shows how to guarantee that review sections/hooks are active exactly in the phase agent.

### 29 — `29-sandbox-per-conversation.ts`

**(a) Demonstrates:** One sandbox per conversation recorded in an app document; the Harness environment function looks it up for every tool call. Here the sandbox is a directory; a hosted product would return a container-backed `ExecutionEnv` (`29:1-3`).

**(b) API calls / patterns:**
- Document (`29:19-26`):
  ```ts
  const Sandbox = defineDoc<{ path?: string }>({
  	kind: "app.sandbox", version: 1, scope: "conversation",
  	history: "latest", fork: "initial", initial: () => ({}),
  });
  ```
- Environment lookup (`29:47-51`):
  ```ts
  env: async ({ conversationId, read }, envContext) => {
  	const sandbox = await read.snapshot(Sandbox, conversationId, envContext);
  	return sandbox?.path === undefined ? undefined : new NodeExecutionEnv({ cwd: sandbox.path });
  },
  ```
- Assignment in the creating commit (`29:58-70`):
  ```ts
  const conversation = await harness.createConversation({
  	ownership: { kind: "ownerless" }, agent: { model },
  	init: async (tx, id) => { (await tx.doc(Sandbox, id)).path = path; },
  }, context);
  ```

**(c) Semantics / invariants:** The environment uses committed reads only; a conversation without a sandbox gets no environment, so built-in tools fail with an error result rather than touching the host filesystem (`29:47-50`, `README.md:231-245`). `fork: "initial"` means a fork starts without a sandbox until the app assigns one. `HarnessOptions.conversationCreated` runs in every creation/fork commit, including raw `tx.createConversation()` inside a tool, so documents can be seeded universally (`README.md:500-505`, `docs/spec.md:651-657`). A custom `ExecutionEnv` sets `id` so equal ids share filesystem state, for example one id per container (`README.md:243-245`).

**(d) espec applicability:** Give RED, GREEN, and PROVE separate worktrees/containers by storing a sandbox document on each phase conversation and resolving it in `env`. `fork: "initial"` is important: a forked phase conversation must not silently inherit the parent's workspace. Missing sandbox should fail closed. For PROVE, a dedicated sandbox prevents the agent from altering the artifacts being verified.

### 30 — `30-tool-override.ts`

**(a) Demonstrates:** Replacing one tool for some conversations and decorating whichever implementation wins: a `bash` that sources a virtualenv, and a wrapper that times every `bash` call (`30:1-2`).

**(b) API calls / patterns:**
- Same-name override (`30:28-32`):
  ```ts
  const Venv = defineExtension({
  	name: "venv",
  	tools: [createBashTool({ commandPrefix: "source .venv/bin/activate" })],
  });
  ```
- Wrapper (`30:36-51`):
  ```ts
  wraps: [
  	wrapTool(createBashTool(), (bash) => ({
  		...bash,
  		execute: async (args, api, callContext) => { const start = Date.now(); try { return await bash.execute(...); } finally { timings.push(...); } },
  	})),
  ],
  ```
- Install order: `CodingTools`, `Timing`, `Venv` (`30:68-71`); default selection `settings: { extensions: [CodingTools, Timing] }` leaves Venv installed but unselected (`30:77-78`).
- Per-conversation opt-in: `createConversation({ ownership: { kind: "ownerless" }, agent: { model, extensions: { add: [Venv] } } }, context)` (`30:85-87`).
- Probe result via `ToolResultEntry` (`30:90-95`).

**(c) Semantics / invariants:** A later selected extension's tool with the same name replaces an earlier one in place (`30:28-29`, `README.md:132-134`). `wrapTool()` decorates the winning tool by name and does not capture a base implementation, so reloading either `bash` keeps the wrapper effective (`30:34`). `extensions: { add: [Venv] }` edits the host default selection for one conversation.

**(d) espec applicability:** Enforce phase-specific tool variants without duplicating the agent: RED read-only tools, GREEN coding tools, PROVE command wrapper that logs every check invocation. A `wrapTool()` around all tools is the cleanest place for espec-wide audit/gate instrumentation, including recording evidence for human approval. Mixing this with `29` gives both capability restriction and workspace isolation.

### 31 — `31-reload-and-restart.ts`

**(a) Demonstrates:** Reloading an extension while a tool call is running, then restarting the process: running work finishes on the code it started with; stored choices are names and bind to whatever code the new process installs (`31:1-2`).

**(b) API calls / patterns:**
- Versioned loader: `function loadVersioned(version: string) { return defineExtension({ name: "versioned", tools: [...] }); }` (`31:20-36`).
- Stored selection by name: `agent: { model: {...}, extensions: [loadVersioned("v1")] }` with comment "The name is what is stored, never the code" (`31:52-55`).
- Hot reload mid-call: `registry.install(loadVersioned("v2"))` while the v1 tool awaits `gate`, then `release()` (`31:62-74`).
- Restart with empty registry: `registry = createRegistry()`, `Harness.open(sameSqliteFile, ...)`, `root.agent(context)` shows no tools until `registry.install(loadVersioned("v3"))` (`31:80-87`).

**(c) Semantics / invariants:** Installing an extension with an installed name replaces it in place; work already started keeps the code it took, while the next request/call uses the new code (`31:1-2`, `README.md:247-258`, `docs/architecture.md:200-210`). Conversations store extension names, not code; after restart, a missing extension means its tools/selection are absent until installed. Pending tasks of an extension's `tasks` remain blocked until the extension is installed (`23:209-211`, `README.md:728-733`). Each task phase resolves hooks and the agent once at phase start; env is built per use.

**(d) espec applicability:** Espec workflow code will evolve while phases are in flight. This example confirms that an in-flight RED/GREEN tool call can finish safely during an upgrade, and that restart recovery requires the host to install all espec extensions/tasks before waiting or resuming. Do not rely on object identity across processes; rely on stable names such as `espec.red`, `espec.prove`, `espec.reporter`.

## Reusable core snippets (consolidated)

- Idempotent, replay-safe child creation (`22:52-68`): `tx.scanConversations({ ownerTaskId: api.taskId }, 1)` → `tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } })` → `configure(tx, child.id, ...)` → `api.details({ conversationId: child })` → `submit({ requestId: `subagent:${api.taskId}` })`.
- Background phase registry and durable delivery (`23:46-54`, `23:183-203`, `23:89-116`): `defineDoc` for names → `createTask(Anchor, null, background)` → `createConversation({ ownership: { kind: "task", taskId: anchor } })` → `createTask(Reporter, input, background)` → follow-up report with `requestId`.
- Durable verification task (`24:66-85`): `createTask(Payment, ..., { ownership: { kind: "task", taskId: task.id } })` → `{ status: "waiting", checkpoint, on: payments, policy: "failFast" }` → `runtime.outcomes(...)`.
- Plan gate (`27:38-62`): write plan doc in tool commit → `control: { terminate: true }` → `configure({ extensions: { add: [Plan] }, tools: [read, submitPlan] })` → later `configure({ extensions: null, tools: null })`.
- Observation (`19:82-93`, `21:59-93`): `watchEvents(harness, root.id, context)` + `stream.snapshot` or `root.watch(context)` + `watch.value`; `viewState()` + `subscribe()`; `stream.stop()` / `view.dispose()`.

## Open questions

- **Fork vs task-owned child for RED/GREEN:** Examples 17–31 do not call `root.fork(...)`; the fork API is at `02-forks.ts:27-33` and `docs/spec.md:641-672`. Need to decide whether each phase should fork the root at the approval entry (inherits visible transcript and `pi.agent` as of that entry) or be a task-owned conversation (copies owner agent at creation). Document fork policies differ: `PlanDoc` uses `fork: "asOf"` (`27:34`), while sandbox and subagent registries use `fork: "initial"` (`23:52`, `29:24`).
- **Human gate mechanism:** No example implements a human approval gate. Need to confirm whether approvals should be `submit({ type: "write", entry: ... })` (durable evidence, no new model turn, `20:39`) or `submit({ type: "input", whenBusy: "reject" })` (interactive instruction that fails when busy, `20:41-44`), and whether the root should `abort()`/`reset(handoff)` between phases. `control: { handoff: "..." }` is specified at `docs/spec.md:2637`, `docs/spec.md:2968-2970`, but not demonstrated in 17–31.
- **PROVE result surfacing:** No example shows mechanical verification results being placed into a transcript. `24` gives task outcomes; `20` gives write submissions; `23` gives a report-as-follow-up pattern. Need to decide whether PROVE writes a passive entry, posts a follow-up input to root, or both, and what the promotion gate reads.
- **Answer-entry commitment:** All examples repeatedly call `root.commit((tx) => tx.entry(AssistantEntry, settled.answer), context)` after a done submission (`17:95`, `18:46`, `22:34`). The exact role of `settled.answer` versus what generation itself commits is not explained in the example comments; confirm from `src/harness/generation.ts` if the host must always commit it.
- **Boot order for restart:** Examples show `Harness.open()` alone does not dispatch (`24:124` uses explicit `resume()`; `23:350-360` closes/reopens with the registry already installed). Espec must install all task-defining extensions before first wait/resume, otherwise pending RED/GREEN/PROVE tasks remain blocked.
- **Storage choice:** `17` uses JSONL left on disk; `19` supports sqlite/jsonl/memory; `23`, `24`, `31` use SQLite for restart scenarios. Pick one deliberately; one process owns a storage instance and there is no cross-process locking (`README.md:557-558`).

NOTE: this recon was done against v1.0.0 sources; `watchEvents`, `viewState`, and `taskGraph()` were removed/renamed by later versions — see `06-version-delta-v1-to-v1.8.md`.
