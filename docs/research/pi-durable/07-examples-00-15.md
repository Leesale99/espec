# Test examples 00–15 — the layers underneath (verified at tag v1.8.0)

Provenance: read in full from the local read-only checkout of `earendil-works/pi` at tag `v1.8.0`
(commit `867444aa64f64a5dd69efe74a620530fa5fd37ea`, 2026-12-03) at
`/Users/aleksrdvn/Projects/pi-v1.8.0/packages/durable/test/examples`. Let `E` be that directory. Citation
form `04-watches.ts:29-43` is a file under `E` with line numbers. Every identifier named here was checked
against the same tag; the installed `@earendil-works/pi-durable@1.8.0` is that commit's build.

## 1. Summary

`README.md:1111` groups `00`–`12` as "The layers underneath"; `README.md:1112` and `README.md:1145` place `13`–`15` with the chat/streaming examples. Neither `WatchCall` nor `registryReader` nor `admit` nor `scanTasks` appears anywhere in files `00`–`15` (grep over those filenames: no matches), so the identifiers below are the whole surface those files use: `Session`/`commit`/`createConversation`, typed docs and entries, `forkConversation`/`fork`, `createTask` + `defineTask`, `watchDoc`, `Harness.open`/`root`/`configure`, `submit`/`wait`, `waitForTask`, `snapshot`/`snapshotAsOf`.

The wave's shape: `00`–`04` are `Session`-level primitives (commit unit, documents, forks, owned conversations, watches); `05`–`07` open a `Harness` (registry, root, per-conversation agent choices, conversation handles); `08`–`10` are the projection of committed entries into model requests (context, code reload, extension-owned state); `11`–`12` are `defineTask` as a state machine and its SQLite crash/recovery contract. Every `defineDoc`/`defineTask` shown pins `version: 1` (`01-documents.ts:17`, `03-owned-conversations.ts:20`, `03-owned-conversations.ts:34`, `11-tasks.ts:19`, `12-recovery.ts:23`); `README.md:3` marks the API experimental. All 16 files were read in full at that tag and cross-checked against `README.md:1111`, `:1112`, `:1145`; every constraint below is stated in the example files themselves, `docs/spec.md` was not needed, and no web access was used.

## 2. Per-example findings

### 00-conversation.ts — minimal Session lifecycle

**Demonstrates:** an ownerless conversation created inside one commit over in-memory storage, then closed.

**API:** `BACKGROUND_CONTEXT` (`00-conversation.ts:4`, `:12`), `createSession` / `MemoryStorage` (`:5`, `:8`), `session.commit((tx) => tx.createConversation({ ownership: { kind: "ownerless" } }), context)` (`:18`), `standalone` (`:18-19`), `session.close(context)` (`:21`).

**Constraints:** all writes go through `session.commit()`; the callback's writes commit together or are discarded on throw (`:14-16`). `BACKGROUND_CONTEXT` means "never cancel" (`:10-12`); every `Session` call takes a cancellation context (`:10-11`). `"ownerless"` means no task created the conversation (`:17-18`).

**For espec:** this is the base atomic-commit unit and the ownership vocabulary the workflow layer builds on (`:14-18`).

### 01-documents.ts — typed document with rewindable snapshots

**Demonstrates:** a typed conversation document with rewindable history, per-entry snapshots and `fork: "asOf"`.

**API:** `defineDoc<{ text: string }>` (`01-documents.ts:14`) with `checkpointWhen: () => false` (`:15`), `kind: "example.notes"` (`:16`), `version: 1` (`:17`), `scope: "conversation"` (`:18`), `history: "rewindable"` (`:19`), `fork: "asOf"` (`:20`), `initial: () => ({ text: "" })` (`:21`); `tx.createConversation({ ownership: { kind: "ownerless" } })` (`:24`); `tx.appendEntry(chat.id, { kind: "note", data: "hello" })` and `"goodbye"` (`:29`, `:35`); `tx.doc(Notes, chat.id)` (`:30`, `:36`); `session.snapshot` (`:42`), `session.snapshotAsOf(..., firstEntry.id, ...)` / `secondEntry.id` (`:43-44`), `session.close` (`:46`).

**Constraints:** `history: "rewindable"` keeps old values readable (`:11-12`); `fork` decides a fork's starting value (`:13`); `tx.doc()` returns an editable copy created on first use, and plain assignments save at commit end (`:26-27`); `snapshotAsOf()` reads the value saved in the same commit as the given entry (`:40-41`).

**For espec:** typed docs are the gate-receipt/state pattern; `asOf` + `snapshotAsOf` give deterministic state at a specific entry (`:19-20`, `:40-44`).

### 02-forks.ts — fork at an entry, state frozen there

**Demonstrates:** forking a conversation at an entry, with transcript and docs inherited as of that entry and independent afterwards.

**API:** the same `Notes` shape via `defineDoc` (`02-forks.ts:10`), `checkpointWhen` (`:11`), `history: "rewindable"` (`:15`), `fork: "asOf"` (`:16`), `initial` (`:17`); `tx.appendEntry` (`:22`, `:27`), `tx.doc(Notes, chat.id)` (`:23`, `:28`); `tx.forkConversation(chat.id, firstEntry.id, { ownership: { kind: "ownerless" } })` (`:35-38`); `tx.scanEntries({ conversationId: branch.id }, 10)` (`:42`) and `.items` (`:45`); `session.snapshot(Notes, branch.id, context)` / `chat.id` (`:47`, `:53-54`); `tx.doc(Notes, branch.id)` (`:51`); `session.close` (`:56`).

**Constraints:** the fork sees the parent transcript only up to the fork entry; each doc follows its own `fork` setting, so `asOf` starts at the fork entry's value (`:31-34`). `scanEntries()` pages newest-first; the fork sees `"hello"` but not the later `"goodbye"` (`:40-41`). The fork copy is independent: editing it leaves the parent unchanged (`:49`, `:51-54`).

**For espec:** models retry/alternate branches with state frozen at the branch point (`:31-38`, `:49-54`).

### 03-owned-conversations.ts — supervisor task owning a child conversation

**Demonstrates:** a background supervisor task owning a child conversation, plus a conversation-document registry with a deduplicating `requestId`, all created in one commit.

**API:** `ConversationId` type (`03-owned-conversations.ts:5`, `:30`); `defineTask<null, { phase: "ready" }, null>` (`:18`) with `name: "example.supervisor"` (`:19`), `version: 1` (`:20`), `initial: () => ({ phase: "ready" })` (`:21`), `phases: { ready: async () => {} }` (`:22`), `abort: async () => {}` (`:23`); `defineDoc` `AgentRegistry` (`:29-31`) with `checkpointWhen` (`:32`), `kind` (`:33`), `version` (`:34`), `scope: "conversation"` (`:35`), `history: "latest"` (`:36`), `fork: "initial"` (`:37`), `initial` (`:38`); `tx.createTask(Supervisor, null, { ownership: { kind: "conversation" }, conversationId: main.id, background: true })` (`:46-50`); `tx.createConversation({ ownership: { kind: "task", taskId: supervisorId } })` (`:54`); `tx.doc(AgentRegistry, main.id)).agents.researcher = { conversationId: child.id, requestId: `researcher:first-message:${supervisorId}` }` (`:59-62`); `session.snapshot` (`:68`).

**Constraints:** a task definition requires name, version, initial state, a handler per phase and an abort handler; a plain `Session` only creates the record and never runs it (`:15-17`). Task, child conversation and registry write sit in one commit, so a crash leaves all or none (`:10-13`, `:43-64`). `background: true` marks side work: waiting for the main conversation does not wait for it (`:44-45`). Creating a child conversation that references a task created earlier in the same commit is allowed (`:52-54`). `fork: "initial"` means a fork starts without the registry, so children do not inherit the parent's agent list (`:26-28`, `:36-37`). The fixed `requestId` prevents double delivery after a crash retry (`:56-58`, `:61`).

**For espec:** the supervisor-task/conversation-owned-child blueprint and the deterministic first-message key (`:43-62`).

### 04-watches.ts — watch projection with folded deltas

**Demonstrates:** a watch-based projection over a document with a stable baseline, folded updates, non-overlapping callbacks and explicit stop.

**API:** `Notes` via `defineDoc` (`04-watches.ts:10`), `checkpointWhen` (`:11`), `history: "rewindable"` (`:15`), `fork: "asOf"` (`:16`), `initial` (`:17`); `tx.createConversation` + `tx.doc(Notes, conversation.id)` in one commit (`:19-23`); `session.watchDoc(Notes, chat.id, context)` (`:29`) and `.value` baseline (`:31`); `notesWatch.start(async (call, _deliveryContext) => ...)` (`:35`), `call.kind !== "value"` (`:38`), `const { value, ops } = call` (`:39`), `notesWatch.stop()` (`:56`); `Promise.withResolvers<void>()` (`:32-33`); `tx.doc(...)` writes (`:46`, `:50`); `session.close` (`:58`).

**Constraints:** the watch starts from one stable acquisition revision; callbacks never overlap; commits made during a busy callback fold into the next call, which gets the newest value plus ops translating the previous value (`:25-27`). More than 10,000 stacked ops collapse to one full-value replacement `[["r", value]]` (`:27-28`). The watch may be `undefined` and the example throws (`:30`); an `undefined` watch is rejected before `start` (`:29-30`). Call tags: `failed` is a source-recovered failure Durable never sends; Durable failures end the watch (`closed`) (`:36-38`).

**For espec:** the model for watch-based UIs/projections: baseline, folded deltas, no overlapping callbacks, explicit `stop` (`:25-56`).

### 05-harness.ts — opening a Harness, one-commit root init

**Demonstrates:** opening a `Harness` with a code-only registry, defining a tool/extension, and atomic root initialization through `init`.

**API:** `createModels` (`05-harness.ts:6`, `:35`), `obj` / `str` (`:7`, `:27`), `AgentDoc` (`:9`, `:59`), `createRegistry` (`:10`, `:31`), `defineDoc` (`:11`, `:37`), `defineExtension` (`:12`, `:30`), `defineTool` (`:13`, `:24-29`) with `parameters: obj({ path: str() })` / `execute` (`:27-28`), `Harness` (`:14`), `MemoryStorage` (`:15`, `:35`); `registry.install(Files)` (`:32`); `Harness.open(new MemoryStorage(), { models: createModels(), registry }, context)` (`:35`); `harness.root(context, { agent: { thinkingLevel: "low" }, init: async (tx, rootId) => { (await tx.doc(Notes, rootId)).text = "root notes"; } })` (`:51-56`); `harness.snapshot(Notes, root.id, context)` (`:57`), `harness.snapshot(AgentDoc, root.id, context)` (`:59`); `root.agent(context)` (`:60`) with `agent.thinkingLevel` (`:63`), `agent.extensions.map((extension) => extension.name)` (`:64`), `agent.tools.map((tool) => tool.name)` (`:65`); `harness.close` (`:68`).

**Constraints:** the registry holds this process's code — tools, sections, hooks, tasks — and nothing in it is saved (`:20-23`). Models are pi-ai model access; generation goes through them (`:34`). The root conversation always has ID 1; the first `root()` creates it, its built-in docs, agent choices and whatever `init` writes in one commit; later calls, including after restart, return it and ignore both options (`:47-56`). Stored choices are names; `agent()` resolves them against the registry (`:58-65`).

**For espec:** the composition boundary (`Harness.open`, registry, storage) and the one-commit initialization pattern for root/job state (`:20-35`, `:47-56`).

### 06-configuration.ts — per-conversation choices vs live settings

**Demonstrates:** per-conversation agent choices through `configure()` versus Harness-wide live settings, with extensions and tools stored by name.

**API:** `AgentDoc` (`06-configuration.ts:9`, `:80`), `HarnessSettings` (`:14`, `:54`), `section` (`:16`, `:43`), `ToolRegistration` (`:17`, `:23`); `AppTool = ToolRegistration & { readonly snippet?: string }` (`:23`); `defineTool` (`:26`) and `{ ...tool, snippet: ... }` (`:32`); `defineExtension<AppTool>` for `Files`, `Search`, `Snippets` (`:38`, `:39`, `:41-44`) with `section("tool_snippets", (input) => input.agent.tools.map((tool) => tool.snippet).join("\n"))` (`:43`); `createRegistry<AppTool>()` (`:46`), `registry.install` (`:47-49`), `registry.uninstall(Files)` (`:92`), `registry.install(Files)` (`:94`); `Harness.open(..., { models, registry, settings }, context)` (`:61`), `harness.root(context)` (`:62`), `root.agent(context)` (`:66`, `:81`); `root.configure({ model: { provider: "anthropic", modelId: "claude-sonnet-4-5" }, thinkingLevel: "high", tools: [write, read] }, context)` (`:72-79`), `root.configure({ extensions: { remove: [Search] }, tools: null }, context)` (`:85`), `root.configure({ extensions: [Files, Search] }, context)` (`:91`); `harness.snapshot(AgentDoc, root.id, context)` (`:80`); settings with `get stream()` (`:55-57`), `retry: { maxRetries: 5 }` (`:58`), `toolExecution: "sequential"` (`:59`); `timeoutMs = 120_000` (`:98`); `harness.close` (`:100`).

**Constraints:** settings are Harness-wide run policy read at every use and never stored; a getter makes them live (`:51-52`). A new conversation stores no choices and follows the host: every installed extension and all tools (`:64-67`). `configure()` stores choices in the conversation's `pi.agent` document, one commit per call; extensions and tools are passed as objects but stored by name, so a typo cannot slip in (`:69-71`). `null` clears a stored field back to the host default (`:84-85`). Stored names outlive code: uninstalling `"files"` leaves it selected, but requests stop offering its tools until it is reinstalled (`:88-95`). Settings changes need no commit; the next request uses the new timeout (`:97-98`).

**For espec:** separates durable per-conversation config from live composition settings, and shows safe name-based tool/extension selection for phase roles (`:51-72`, `:84-98`).

### 07-harness-conversations.ts — conversation handles and typed entries

**Demonstrates:** Harness-level conversation handles, typed entries, explicit creation, forks, and lookup by id.

**API:** `Harness.open` (`07-harness-conversations.ts:9-13`), `harness.root(context)` (`:14`), `root.configure({ thinkingLevel: "high" }, context)` (`:15`); `defineEntry<{ from: string }>("message")` (`:19`); `root.commit((tx) => tx.appendEntry(Message, root.id, { data: { from: "example" }, model: [{ role: "user", content: "hello", timestamp: 1 }] }), context)` (`:20-27`); `Message.is(hello)` (`:28`); `harness.createConversation({ ownership: { kind: "ownerless" }, agent: { thinkingLevel: "minimal" } }, context)` (`:33-36`); `root.fork(hello.id, { ownership: { kind: "ownerless" } }, context)` (`:37`); `helper.agent(context)` (`:38`), `retry.agent(context)` (`:39`), `harness.conversation(retry.id, context)` (`:40`); `harness.close` (`:42`).

**Constraints:** conversation handles are stateless — compare by `id` — and bind commits to their conversation (`:17-18`). An entry token types an entry kind's `data` (`:18-19`). `createConversation()` and `fork()` apply `agent` and run `init` in the creating commit; a fork starts with the agent the parent had at the fork entry (`:30-37`).

**For espec:** typed entries/signals and agent-at-fork semantics are the substrate for typed gate decisions and fresh phase contexts (`:19-37`).

### 08-context.ts — entries to model-request projection

**Demonstrates:** how stored immutable entries become model request messages, including aborts, out-of-order tool results, edits, summaries/heads, forks, and raw history paging.

**API:** types `AssistantMessage`, `Message`, `StopReason`, `ToolResultMessage` (`08-context.ts:5`); `Harness.open` (`:10-14`); `assistantMessage` helper (`:24-45`) with `stopReason: stopReason ?? (calls.length > 0 ? "toolUse" : "stop")` (`:42`); `toolResultMessage` helper (`:47-56`); `show(message: Message)` (`:58-71`); `harness.createConversation({ ownership: { kind: "ownerless" } }, context)` (`:73`); `say` committing `transcript.commit((tx) => tx.appendEntry(transcript.id, { kind, model }), context)` (`:74-75`); entries: user (`:77`), assistant with `"aborted"` (`:78`), tool calls (`:79`), tool result `"b"` (`:80`), `"pi.system"` (`:81`), result `"a"` (`:82`), final assistant (`:83`); `edit` entry with `edits: [{ target: question.id, action: "replace", messages: [...] }]` (`:84-98`); `note` entry with `data: "display only"` (`:99`); `transcript.context(context)` (`:101`), `view.entries` (`:104`), `view.messages` (`:106`); `transcript.fork(calls.id, { ownership: { kind: "ownerless" } }, context)` (`:109`), `cut.context(context)` (`:110`); `summary` entry with `head: "self"` (`:114-122`), `view.head?.kind` (`:124`); `transcript.entries({}, 3, undefined, context)` (`:128`), `history.items` (`:131`), `history.next !== undefined` (`:133`); `harness.close` (`:136`).

**Constraints:** entries are immutable; `model` holds the messages an entry contributes to the next request; `data` is app-only (`:16-17`). A `head` starts a new context while older entries stay stored (`:19`); `edits` replace or omit earlier contributions (`:20`); aborted/error/deferred assistant messages are not sent (`:21`, `:78`); tool results are sent right after their call, in call order, even when committed out of order (`:22`, `:79-82`); a call without a result gets a synthesized error result (`:23`, `:108-110`). `"self"` points the head at the summary entry itself (`:112-119`). `entries()` pages the stored transcript newest-first including inherited parent entries; heads and edits delete nothing (`:126-128`).

**For espec:** a fresh phase context must be a projection of committed entries, not inherited conversation history; this pins the exact projection rules and what a fork at a tool call sees (`:16-23`, `:101-124`).

### 09-registry-reload.ts — code reload and wraps by name

**Demonstrates:** reloading extension code by installing a same-name object, plus tool wrapping by name and uninstall.

**API:** `defineTool` in `exampleTool` (`09-registry-reload.ts:13-18`) with `obj` / `str` (`:16`); `createRegistry()` (`:22`); `registry.install(defineExtension({ name: "files", tools: [read, exampleTool("grep", "Search files")] }))` (`:23`), a second install with `"Search files, faster"` (`:32`), `registry.uninstall(Audit)` (`:46`); `Harness.open` (`:24`), `harness.root` (`:25`), `root.agent(context)` via a tools helper (`:26`); `defineExtension` `Audit` with `wraps: [wrapTool(read, (tool) => ({ ...tool, description: `${tool.description} (audited)` }))]` (`:37-40`); `harness.close` (`:49`).

**Constraints:** reload is installing a new object with the same name; it replaces the old one in place in one publication, so no conversation ever sees it missing (`:28-29`). A task phase already started keeps the snapshot it took; the next phase uses new code (`:30-31`). A wrap applies where the wrapping extension is selected and survives reloads of the wrapped tool (`:35-36`). Uninstall removes an extension by name; conversations selecting it stop getting its code (`:44-45`).

**For espec:** extension code (audit wraps, task code) can be updated without rewriting stored conversation state; phase boundaries are the code-snapshot boundary (`:28-31`, `:35-40`).

### 10-extension-state.ts — tool-owned doc rendered by a section

**Demonstrates:** an extension-owned per-conversation doc written by a tool inside `api.commit` and rendered by a section on each request.

**API:** `defineDoc<{ items: string[] }>` `Todos` (`10-extension-state.ts:23`) with `checkpointWhen` (`:24`), `kind` (`:25`), `version` (`:26`), `scope: "conversation"` (`:27`), `history: "rewindable"` (`:28`), `fork: "asOf"` (`:29`), `initial` (`:30`); `defineExtension` `Todo` (`:36-57`) with `defineTool` (`:39`) whose `execute: async (args, api, callContext)` (`:43`) calls `api.commit(async (tx) => { (await tx.doc(Todos, api.conversationId)).items.push(args.item); }, callContext)` (`:44-46`) and returns `output` (`:47`); `section("todos", async (input, renderContext) => ...)` (`:52`) using `input.read.snapshot(Todos, input.conversationId, renderContext)` (`:53`) and returning `undefined` for missing/empty (`:54`); `fauxProvider` (`:59`), `createModels` (`:60`), `models.setProvider(faux.provider)` (`:61`), `faux.setResponses` with `fauxAssistantMessage(fauxToolCall("todo", { item: "fix the build" }), { stopReason: "toolUse" })` (`:67-71`); `createRegistry` / `registry.install(Todo)` (`:62-63`), `Harness.open` (`:64`), `harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } })` (`:65`); `root.submit(...).wait(context)` (`:72`, `:77`), `harness.snapshot(Todos, root.id, context)` (`:73`); `root.context(context)` (`:78`) with `message.role === "system"`, `message.sections`, `message.toolsAdded?.map((tool) => tool.name)` (`:81-84`); `harness.close` (`:88`).

**Constraints:** `asOf` means a fork starts with the todos its parent had at the fork entry (`:21-22`, `:28-29`). No upfront doc creation is needed: `tx.doc()` creates on first write, and the section treats a missing document as an empty list (`:33-35`, `:53-54`). Tool writes must go through `api.commit(..., callContext)` (`:44-46`). The next request's system prompt carries the list; the first system message only announced the tool (`:75-77`).

**For espec:** the exact pattern for tool-owned state writes and section-based context rendering in phase roles and audit tools (`:43-54`).

### 11-tasks.ts — task as a typed state machine

**Demonstrates:** a durable task as a state machine with typed checkpoint/outcome transitions, an abort handler, registry-supplied code, and typed `waitForTask`.

**API:** `defineTask<{ amount: number }, PaymentState, { receipt: number }>` `Payment` (`11-tasks.ts:17`); `PaymentState = { phase: "prepare" } | { phase: "charge"; key: string }` (`:16`); `name` (`:18`), `version: 1` (`:19`), `initial: () => ({ phase: "prepare" })` (`:20`), `phases` (`:24-40`), `prepare` handler (`:25`), `charge` handler (`:31`), `abort` handler (`:42-44`); `runtime.commit(() => ({ status: "running", checkpoint: { phase: "charge", key: `payment-${task.id}` } }), taskContext)` (`:26-29`), `task.state.checkpoint.key` (`:32`), `runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: { receipt } } }), taskContext)` (`:35-38`), `runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), taskContext)` (`:43`); `createRegistry` (`:50`), `defineExtension({ name: "payments", tasks: [Payment] })` (`:51`), `Harness.open` (`:52`), `harness.root` (`:53`); `root.commit((tx) => tx.createTask(Payment, { amount: 5 }, { ownership: { kind: "conversation" } }), context)` (`:56-59`); `harness.waitForTask(paymentId, context)` (`:61`), `paid.state.outcome` (`:62`); `harness.close` (`:64`).

**Constraints:** a checkpoint is saved after every step; save what you are about to do, do it, then save the result. A crash between doing and saving reruns the step, so the step must be repeat-safe — here the fake payment service ignores a repeated key (`:10-14`, `:33-34`). Every phase handler must save progress through `runtime.commit()`; its callback returns the next checkpoint or final outcome, saved in the same commit as everything else the callback wrote (`:21-23`). `abort` runs instead of phases after `harness.abortTask()` and decides the outcome (`:41-44`). Nothing runs until `resume()` or a progress-waiting call such as `waitForTask()` (`:48-49`, `:61`). Every task names its owner; tasks can own child tasks and wait for them (`:54-55`). The finished task record is the durable receipt and `waitForTask()` knows the result type (`:60-62`).

**For espec:** the core supervisor-task pattern: intent→effect→outcome commits, abort path, idempotent steps, typed terminal outcome (`:10-44`, `:56-62`).

### 12-recovery.ts — close/reopen over SQLite, resume with memos

**Demonstrates:** closing and reopening a SQLite-backed Harness and continuing an unfinished task, with memoized effects and stored sleeps.

**API:** `mkdtemp` / `rm` (`12-recovery.ts:4`), `tmpdir` (`:5`), `join` (`:6`), `openNodeSqliteStorage` (`:10`, `:58`), `Harness.open` (`:57-58`); `defineTask<{ to: number }, { phase: "tick"; n: number }, string>` `Ticker` (`:21`) with `name` (`:22`), `version: 1` (`:23`), `initial: () => ({ phase: "tick", n: 1 })` (`:24`), `phases` (`:25-50`), `tick` handler (`:26`), `task.state.checkpoint.n` (`:27`), `abort` (`:51-53`); `runtime.memo(`printed-${n}`, taskContext)` read (`:32`), `runtime.memo(`printed-${n}`, true, taskContext)` write (`:33`), `runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: `counted to ${n}` } }), taskContext)` (`:42-45`), `runtime.sleepUntil(runtime.now() + 50, { phase: "tick", n: n + 1 }, taskContext)` (`:48`); `createRegistry` / `defineExtension({ name: "ticker", tasks: [Ticker] })` (`:55-56`); `firstRun.root(context).commit((tx) => tx.createTask(Ticker, { to: 5 }, { ownership: { kind: "conversation" } }), context)` (`:63-67`), `firstRun.resume()` (`:73`), `firstRun.close(context)` (`:75`); `reader.getTask(tickerId, context)` (`:79-82`) with `saved.state`, `saved.memos` (`:82`); `secondRun.waitForTask(tickerId, context)` (`:88`), `counted.state.outcome` (`:89`); `rm(directory, { recursive: true, force: true })` (`:91`).

**Constraints:** everything needed to continue is in storage; a new Harness over the same storage resumes (`:14-16`). A memo keeps the first value written under its name, so a crash after the effect but before the next checkpoint makes the rerun skip the already-done effect (`:28-35`). The sleep is stored with the checkpoint, so the task holds no invocation meanwhile and a later Harness continues once its time has come (`:37-40`). The first run closes right after tick 2 prints, before its next checkpoint — a simulated crash between effect and outcome (`:60-75`). A reader Harness never resumes, so nothing runs (`:78-82`). The second run needs no manual restart: waiting enables scheduling and continues; tick 2 reruns but the memo prevents a duplicate print (`:84-88`).

**For espec:** the crash-safety contract for job/gate/promote tasks and for memo-keyed effects such as the sanctioned git promotion (`:28-35`, `:78-88`).

### 13-chat.ts — one faux chat turn (background only)

**Demonstrates:** one faux-model chat turn admitted with `submit()`, answered by the built-in generation task, then written as an `AssistantEntry`.

**API:** `fauxProvider` (`13-chat.ts:12`), `createModels` (`:13`), `models.setProvider(faux.provider)` (`:14`), `faux.setResponses([fauxAssistantMessage("Paris.")])` (`:15`); `defineExtension` with `section("preamble", () => "You answer in one word.", { tag: false })` (`:18-23`); `registry.install` (`:17-23`), `Harness.open` (`:24`), `harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } })` (`:25`); `root.submit({ type: "input", content: "Capital of France?" }, context)` (`:31`), `capital.wait(context)` (`:32`), `answered.status === "done" && answered.type === "input"` (`:33`); `root.commit((tx) => tx.entry(AssistantEntry, answered.answer), context)` (`:34`), `entry?.model?.[0]` (`:35`); `root.entries({}, 10, undefined, context)` (`:40`), `transcript.items` reversed and mapped to `.kind` (`:43`); `harness.close` (`:45`).

**Constraints:** `submit()` durably admits user input and returns a `Submission`; the built-in `pi.generation` task prepares the system prompt from the agent's sections, calls the model and appends the answer; `wait()` resolves once the input is answered or has failed (`:27-32`). Writing the assistant entry is a separate explicit commit after the done check (`:33-35`). The transcript holds user input, positional system prompt and answer (`:39-43`).

**For espec:** background only — the chat admission/answer baseline; no typed docs, forks, supervisor or watch mechanism specific to the workflow harness (`:27-43`). (`admit` is not used here; the API is `submit` at `:31`.)

### 14-system-prompt.ts — per-request sections, wraps, env

**Demonstrates:** per-request system-prompt sections, section wrapping, per-conversation environment, subagent overrides, and delta-only `pi.system` entries.

**API:** `fauxProvider` / `fauxAssistantMessage` (`14-system-prompt.ts:6`, `:20-23`), `NodeExecutionEnv` (`:7`, `:58`), `Conversation` type (`:9`), `createRegistry` (`:10`), `defineExtension` (`:11`), `Harness` (`:12`), `MemoryStorage` (`:13`), `SystemEntry` (`:14`, `:80`), `section` (`:15`), `wrapSection` (`:16`, `:46-49`); `defineExtension` Coding with `section("preamble", () => "You are a coding agent.", { tag: false })` (`:33`) and `section("cwd", (input) => input.env?.cwd)` (`:35`); AgentsMd with `section("agents_md", () => "Run npm run check after changes.")` (`:38-41`); Terse with `wraps: [wrapSection("preamble", (preamble) => ({ ...preamble, render: async (input, renderContext) => `${await preamble.render(input, renderContext)} Be terse.` }))]` (`:43-51`); `registry.install` (`:53-56`); `env = ({ cwd = "/" }) => new NodeExecutionEnv({ cwd })` (`:58`); `Harness.open(..., { models, registry, env }, context)` (`:59`); `harness.root(context, { agent: { model, cwd: "/repo" } })` (`:61`); `harness.createConversation({ ownership: { kind: "ownerless" }, agent: { model, cwd: "/repo", extensions: { remove: [AgentsMd] }, instructions: "Only read; never edit files." } }, context)` (`:65-76`); `systemEntries(conversation: Conversation)` using `conversation.entries({}, 20, undefined, context)` (`:78-80`), `SystemEntry.is(entry)` and `entry.model ?? []` (`:80`); `root.submit(...).wait(context)` / `subagent.submit(...).wait(context)` (`:83-84`); `root.configure({ cwd: "/repo/packages" }, context)` (`:89`); `harness.close` (`:93`).

**Constraints:** Pico stores no prompt state; the selected extensions' sections render the desired prompt before each request and only the difference to what the model already saw is appended as a `pi.system` entry (`:25-28`). `tag: false` sends text as is; the default wraps it in `<key>...</key>` (`:32-33`). Sections see the environment built for the request, here `input.env?.cwd` (`:34-35`); env follows each conversation's agent `cwd` (`:57-59`). A `wrapSection` decorates a section by key without replacing it (`:42`, `:46-49`). A subagent can deselect an extension and get its own `instructions`, rendered last as the `instructions` section (`:63-72`). When section output changes, the next request appends only the change (`:88-91`).

**For espec:** role-pack and fresh-context construction: sections, wrappers, per-conversation env and instructions are rendered per request, not inherited (`:25-35`, `:42-72`, `:88-91`).

### 15-real-model.ts — live streaming through committed values

**Demonstrates:** a real OpenAI provider with streamed answers observable only through committed `LiveDoc` watch values, plus final-answer catch-up.

**API:** `openaiProvider` (`15-real-model.ts:6`, `:28`), `createModels` (`:27`), `models.setProvider(openaiProvider())` (`:28`), `createRegistry` (`:29`), `defineExtension` with `section("preamble", () => "You are a concise assistant.", { tag: false })` (`:30-35`), `Harness.open` (`:36`), `harness.root(context, { agent: { model: { provider: "openai", modelId: "gpt-6-sol" }, thinkingLevel: "high" } })` (`:37-39`); `harness.watchDoc(LiveDoc, root.id, context)` (`:40`); `liveWatch.start(async (call) => { if (call.kind !== "value") return; const { value } = call; ... })` (`:48-53`), `value?.generation?.message?.content.find((content) => content.type === "text")` (`:51`); `printText(text)` with the `text.length <= printed.length || !text.startsWith(printed)` guard (`:43-47`); `harness.resume()` (`:54`), `root.submit({ type: "input", content: "Write a long poem" }, context)` (`:56`), `poem.wait(context)` (`:57`), `liveWatch.stop()` (`:58`); `settledPoem.status === "done" && settledPoem.type === "input"` (`:59`), `root.commit((tx) => tx.entry(AssistantEntry, settledPoem.answer), context)` (`:61`), `entry?.model?.[0]` (`:62`), `settledPoem.reason` / `settledPoem.detail` (`:68`); `harness.close` (`:70`).

**Constraints:** production passes a `Models` collection with real providers; the Harness never talks to a provider any other way; `openaiProvider()` reads `OPENAI_API_KEY` (`:19-21`). Without the key the example skips (`:24-26`). Generation commits throttled partials to the conversation's `pi.live` document; watching that document streams the answer, and the watch sees only committed values (`:21-23`). Print only strictly adding text (`:43-47`). The last throttle window may not have been committed as a partial, so the final answer entry carries the rest (`:60-66`). The watch must be stopped (`:58`).

**For espec:** watch-based projections of live work: only committed values are observable, and final state may need a separate catch-up read from the committed answer entry (`:21-23`, `:48-66`).

## 3. What espec takes from this wave

- Atomic commit unit + ownership vocabulary (`ownerless`, `task`) → `00-conversation.ts:14-18`.
- Typed conversation docs as durable receipts, with `asOf` + `snapshotAsOf` giving state at a specific entry → `01-documents.ts:19-20`, `:40-44`.
- Fork-at-entry with per-doc `fork` semantics for retry/alternate branches → `02-forks.ts:31-38`, `:49-54`.
- Supervisor task owning a conversation-owned child, plus a deterministic `requestId` for the first message → `03-owned-conversations.ts:43-62`.
- Watch projection contract for UIs: stable baseline, folded ops, no overlapping callbacks, explicit `stop` → `04-watches.ts:25-56`.
- Composition boundary (`Harness.open`, code-only registry, storage) and one-commit root initialization via `init` → `05-harness.ts:20-35`, `:47-56`.
- Durable per-conversation choices (`configure`, stored by name) separated from live Harness-wide settings → `06-configuration.ts:51-72`, `:84-98`.
- Typed entries/signals and agent-at-fork semantics → `07-harness-conversations.ts:19-37`.
- Fresh phase context as a projection of committed entries, including tool-result ordering, edits, heads and fork cuts → `08-context.ts:16-23`, `:101-124`.
- Code reload at phase boundaries and audit wraps by name → `09-registry-reload.ts:28-31`, `:35-40`.
- Tool-owned state written through `api.commit` and rendered by a section each request → `10-extension-state.ts:43-54`.
- Task state machine with intent→effect→outcome commits, abort path, idempotent step and typed terminal outcome → `11-tasks.ts:10-44`, `:56-62`.
- Crash safety over SQLite: `memo()` for effects (the sanctioned git promotion), stored sleeps, resume on `waitForTask` → `12-recovery.ts:28-35`, `:78-88`.
- Background only: chat admission/answer baseline → `13-chat.ts:27-43`.
- Per-request sections, `wrapSection`, per-conversation `env`/`cwd` and `instructions` for role packs and fresh contexts → `14-system-prompt.ts:25-35`, `:42-72`, `:88-91`.
- Live work observable only through committed watch values, with a final-answer catch-up read → `15-real-model.ts:21-23`, `:48-66`.
