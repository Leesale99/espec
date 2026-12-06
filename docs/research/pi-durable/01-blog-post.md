# Research: the pi-durable blog post (earendil.com/posts/pi-durable)

Provenance: web research from the espec v2 brainstorm session; blog post corresponds to pi-durable v1.0.0.

## Answer — the blog post, faithfully

**Source/date:** "Pi Durable," Earendil Engineering, Thu 1 Oct 2026 — rendered at https://earendil.com/posts/pi-durable/; canonical Markdown at https://github.com/earendil-works/website/blob/main/posts/pi-durable.md. The companion Pi 1.0 post says "Mario writes in more detail about how we crafted Pi Durable here," so this is the author's own framing.

> Correction up front: the flag is **`replay: "safe"`**, not `reply: safe`. That exact spelling is used throughout the post.

### 1. Why it exists / what a harness is

Pi the coding agent is "built to run on your (remote) machine, inside a terminal, driven by one person. If the process dies, you look at what happened and tell it to continue." Pi Durable is a separate experimental framework for "long-running, durable, and malleable agents that can run anywhere." It "does not replace the Pi coding agent. It is a framework for building any agentic application, coding agents included… It shares not only code with the Pi coding agent, like pi-ai, but also its principles: minimalism and malleability." The stated goals are a harness that "runs anywhere, can be reached from different surfaces, supports infinitely long conversations, survives catastrophic internal and external failures, and lets multiple humans steer the same agents." Lessons flow back into Pi.

Definitions, verbatim:

> "A harness is storage plus the machinery needed to run one or more conversations with large language models in parallel. It provides the tools those models call, and the execution environments the tools run in."
>
> "A conversation is an interaction between you and an agent, recorded as a transcript. The agent is the large language model together with its settings, like the thinking level, and the tools it can call."
>
> "Everything the harness runs, from calling the model to executing a tool, is a task."

Deliberate legibility constraint: "The entire source code, without tests, is about 15,000 lines, which comes out to about 150,000 tokens with GPT and about 250,000 with Claude… the storage backends alone are 3,000 lines it can usually skip."

### 2. Storage, execution environment, long runs

`Harness.open(storage, { models, registry, env }, context)` opens over memory, SQLite, or JSONL storage; there is "a conformance suite and benchmarks for your own backend." SQLite/JSONL cores use no Node APIs, so they run on Bun or in a Cloudflare Durable Object via a small adapter. "One process owns a storage at a time, and other clients attach to that process."

On SQLite only the working set is resident: "the active transcripts, live tasks, and pending submissions." Active transcripts are bounded by compaction, so "even a conversation with tens of thousands of messages fits snugly into memory."

`env` is per call: "Your `env` function builds the environment for every tool call, from the conversation's working directory, so each conversation can run in a different place." Exact setup code:

```ts
const context = BACKGROUND_CONTEXT; // every call takes a context for cancellation
const models = createModels();
models.setProvider(openaiProvider());
const registry = createRegistry();
registry.install(CodingTools); // read, write, edit, bash
const env = ({ cwd }: { cwd?: string }) =>
  new NodeExecutionEnv({ cwd: cwd ?? process.cwd() });
const harness = await Harness.open(
  await openNodeSqliteStorage("./agent.sqlite"),
  { models, registry, env }, context,
);
const root = await harness.root(context, {
  agent: { model: { provider: "openai", modelId: "gpt-6.1-sol" }, cwd: "/work/repo" },
});
```

### 3. Crashes: checkpoints, selective replay, exactly-once submissions

> "In Pi Durable, every step of a run is a task that stores a checkpoint before it moves on. If the process dies, a new process opens the same storage, finds the unfinished tasks, and continues each one from its last checkpoint. A model request that was cut off is sent again; the partial answer stays in the transcript, marked as aborted. A tool call that was cut off reruns if it is safe to; otherwise the model is told it was interrupted."

Subagents are ordinary conversations: "a subagent tool that is safe to rerun finds its subagent again and waits for its answer. Queued messages are still queued. A `requestId` makes a submission exactly-once, so a client that retries after a crash gets the original submission back instead of asking twice."

Recovery code is exactly:

```ts
const job = { type: "input", content: "Fix the flaky login test", requestId: "job-42" } as const;
await root.submit(job, context);
// process dies mid tool call; new process:
const harness = await Harness.open(await openNodeSqliteStorage("./agent.sqlite"), { models, registry, env }, context);
harness.resume(); // continue the interrupted run
const root = await harness.root(context);
const settled = await (await root.submit(job, context)).wait(context); // same submission, answered
```

### 4. Conversations and forks

> "In Pi Durable, one harness runs as many conversations as you need, concurrently, all with the same guarantees. A conversation starts fresh or forks another one at any point in its transcript, and sees the parent's history up to that point without copying it."

Slack analogy: channel = one conversation, thread = `channel.fork(answered.answer!, { ownership: { kind: "ownerless" } }, context)` at the replied-to entry; both submit and `Promise.all([...wait(context)])` concurrently. Ownership decides abort reach: `ownerless` or `{ kind: "task", taskId }`.

Per-conversation agent state: "the model, the thinking level, the selected extensions and which of their tools are active, extra instructions, and the working directory in its execution environment. A reviewer next to the main agent can use a cheaper model, read-only tools, and its own checkout."

### 5. `defineExtension`, prompt sections, tools, callbacks

> "In Pi Durable, an extension is a named bundle of system prompt sections, tools, hooks, and tasks. The application installs extensions in a registry. Each conversation selects which extensions and tools it uses, and stores only their names."

Sections:

> "The system prompt is rebuilt from the sections of the conversation's extensions before every request, so a changed section is picked up by the next request. Pi Durable records what changed in the transcript, at the position where it changed, so a restart or a fork sees exactly what the model saw. On models that support system prompt and tool changes in the middle of a conversation, only the change is sent, so the prompt cache stays valid."

```ts
const ProjectContext = defineExtension({
  name: "project-context",
  sections: [
    section("agents_md", (input) => agentsMd.latest(input.env)),
    section("skills", (input) => skills.latest(input.env)),
  ],
});
```

Tools:

> "Every tool call runs as its own durable task, and its intent is stored before it runs. After a crash, a tool reruns only if it says that is safe. Otherwise the model is told the call was interrupted, with the output stored so far, and decides what to do."

`defineTool({ name, description, parameters: Type.Object({...}), replay: "safe", execute: async (args, api) => ... })`. In the example `api.output(...)` is "streamed to every client watching"; `deploy` deliberately omits `replay` so "a deploy interrupted by a crash is reported to the model, never repeated." Per-conversation tool filtering: `await thread.configure({ tools: { remove: [deploy] } }, context)`.

> "A tool gets the harness API for its call: it can commit entries and documents, start tasks and conversations, and talk to other conversations."

The triage subagent example uses: `api.commit(async tx => {...}, context)`, `tx.scanConversations({ ownerTaskId: api.taskId }, 1)`, `tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } })`, `configure(tx, created.id, { model, tools: [], instructions })`, `api.details({ conversationId: child }, context)`, `api.conversation(child, context)`, a child submission with `requestId: `triage:${api.taskId}``, and `tx.entry(AssistantEntry, settled.answer!)`. The comment: "a rerun after a crash finds the same subagent and the same submission."

Tool overriding/wrapping: "A tool with the same name in a later extension replaces the earlier one… A wrap decorates whichever tool won, wherever the wrapping extension is selected." `wrapTool(createBashTool(), bash => ({ ...bash, execute: async (args, api, context) => {...} }))`.

### 6. Hooks — exact chain semantics

> "Hooks let extensions step into tasks, including the built-in tasks for generating a model response, invoking a tool, or performing compaction. They can rewrite a request before it goes to the model, block or rewrite a tool call, replace a result, keep a run going, or write a summary themselves. A hook can run again after a crash, so a hook that makes a decision stores it in a memo: a small value stored with the task, where the first write wins."

Approval example: `hook(ToolTask, { beforeTool: async (call, api, context) => ... })` with `api.memo<boolean>("approval:deploy", context)`, then `approved ??= await api.memo("approval:deploy", await askInSlack(call), context)`; return `{ block: "Nobody approved the deploy." }` or `undefined`. "After a restart, the hook finds the stored answer instead of asking again."

Chain rules, verbatim:

> "Several extensions can hook the same thing. Their hooks run as a chain, in the order the conversation selects the extensions, and each hook defines how its chain runs. `beforeTool` passes rewritten arguments down the chain, and the first block stops it. `afterTool` passes the result down the chain. `onYield` stops at the first hook that keeps the run going. Observers like `afterResponse` always run them all. A hook that throws is reported, and the chain continues, except in `beforeTool`, where a throw blocks the call."

The normative spec's table confirms composition: `beforeRequest`/`beforeProviderRequest` replacement chains; `afterResponse` all observers; `onYield` first result wins; `beforeTool` argument-replacement chain, first block/sleep wins; `afterTool` result-replacement chain; `afterTools`/`afterRun` all observers; `beforeCompact` first decision wins (https://github.com/earendil-works/pi/blob/main/packages/durable/docs/spec.md).

### 7. `defineTask` — tasks are state machines, not callbacks

> "The harness runs conversations with built-in tasks: one for each model request, one for each tool call, and one for compaction. Extensions bring their own tasks and get the same machinery: a checkpoint after every step, timers that survive restarts, and waiting on other tasks."

Exact signature comes from the spec: `defineTask<I, S extends { phase: string }, R, H extends object = {}>(definition: TaskDefinition<I, S, R, H>): Task<I, S, R, H>`. Blog usage: `defineTask<{ card: string }, { phase: "charge" }, string>({ name, version: 1, initial, phases, abort })`. Phase returns `runtime.commit(() => ({ status: "terminal", outcome: { status: "completed"|"failed"|"aborted", ... } }), context)`; a waiting phase returns `{ status: "waiting", checkpoint: { phase: "decide", payments }, on: payments, policy: "failFast" }`, then reads `runtime.outcomes(task.state.checkpoint.payments, context)`. A checkout tool starts it with `api.createTask(Checkout, { cards }, { ownership: { kind: "task", taskId: api.taskId } }, context)` and `api.waitForTask(id, context)`.

> "Tasks and conversations form one ownership tree. Aborting a task aborts what it owns, bottom-up, so every task cleans up its own effects first, and a task only finishes once the work it owns has finished."

Foreground vs background, verbatim:

> "Tasks are foreground by default: they are part of the conversation's current work. The conversation is idle only once they are done, and aborting the conversation… aborts them and everything they own. A background task belongs to the conversation, but not to its current work. The conversation goes idle while it runs, and an ordinary abort leaves it and everything it owns alone… Aborting the task itself, or the conversation with `{ background: true }`, still stops it."

### 8. Compaction, `reset()`, handoff

> "In Pi Durable, compaction is a task like any other, and it runs while the conversation keeps going. When the context gets close to the model's limit, a background compaction summarizes the older messages, and the summary is placed at the next turn boundary. The conversation only waits for a summary when the next request would not fit otherwise. If the provider still rejects a request as too long, the harness compacts and retries once. You can also compact manually at any time, with your own instructions. The older messages always stay in storage."

Settings shown: `compaction: { reserveTokens: 16384, backgroundTokens: 32768 }` — "past contextWindow - reserveTokens, the next request waits for a summary; this far before that, a summary starts in the background." Manual: `await root.compact("Keep the names of the failing tests", context)`. The v1.0.0 README adds `enabled`, `keepRecentTokens: 20000`, and `modelOverrides` keyed by `"provider/modelId"`.

> "`reset()` goes further: it starts a new context, optionally from a handoff note, and a tool can ask for the same by returning `control: { handoff }`. Because nothing is deleted, a second tool can still search everything before the handoff."

`handoff` tool queues its own continuation with `api.conversation(api.conversationId, context)` + `submit({ type: "input", content: "Continue.", requestId: `handoff:${api.taskId}` })`, then returns `{ content, control: { handoff: args.note } }`. `search_history` uses `replay: "safe"` and `api.commit(tx => tx.scanEntries({ conversationId: api.conversationId }, 200), context)` — comment: "Tools read records through a transaction too. One that writes nothing stores nothing."

### 9. `defineDoc` — application state lives beside the transcript

> "In Pi Durable, application state, like a todo list, a plan, a ticket, or the sandbox a conversation runs in, lives in documents. Documents are typed JSON stored next to the transcript and changed in the same atomic commits, so the state never disagrees with the transcript that produced it. Each document says what a fork starts with: the parent's value at the fork point, its current value, or a fresh one."

```ts
const Todos = defineDoc<{ items: string[] }>({
  kind: "app.todos", version: 1, scope: "conversation",
  history: "rewindable", fork: "asOf", // "a fork starts with the todos its parent had at the fork entry"
  initial: () => ({ items: [] }),
});
```

The three fork policies are `asOf | current | initial` (README v1.0.0: `fork: "initial", // what a fork starts with: "initial", "current", or "asOf"`; `history: "latest" | "rewindable"`). Tools mutate inside `api.commit(tx => tx.doc(Todos, api.conversationId))`; a section reads with `input.read.snapshot(Todos, input.conversationId, context)`; UI subscribes via `const todos = await harness.documentState(Todos, channel.id, context); todos?.subscribe(...)`.

### 10. Malleability and multiplayer/watch surface

> "In Pi Durable, the registry can change while conversations run. Installing an extension under a name that is already installed replaces it in one step. A tool call that is already running finishes on the code it started with; the next call uses the new code. Conversations store extension and tool names, never code, so after a restart they pick up whatever the new process installs."

> "In Pi Durable, everything a UI needs is committed state, so any number of clients can attach to any conversation in the harness. A client gets the current view first: the transcript, the answer being streamed, running tools and their output, queued messages, the agent, and usage. After that it only gets what changes. A client that joins late or reconnects starts from the current view. Any client can steer a running conversation or queue a follow-up."

```ts
const view = await thread.viewState(context);
render(view.value); view.subscribe(v => render(v));
await thread.submit({ type: "input", content: "Check the staging logs first", whenBusy: "steer" }, context);
```

> "For a remote client, `thread.watch()` delivers the exact operations of every commit, small enough to send over a socket. If you prefer the coding agent's familiar events, `watchEvents()` turns the commits into those, at the cost of more bytes on the wire."

The post closes with the experimental caveat, install line `npm install @earendil-works/pi-durable @earendil-works/pi-ai @earendil-works/chord`, pointers to 30+ examples and the vacation-planning agent (~1,300 LoC, mostly TUI), and a FAQ: TypeScript because it was easiest to bootstrap; "it's very easy to port everything to Rust or assembler… We're not ruling this out."

---

## Related posts by the same team/author

Full index: https://earendil.com/posts/ (16 posts). Directly relevant:

- **Pi Durable on Cloudflare** (16 Oct 2026): one Harness/session per Durable Object; `openDurableObjectSqliteStorage(ctx.storage)`; `Harness.open(storage, {..., onReport}, BACKGROUND_CONTEXT)` inside `ctx.blockConcurrencyWhile`; `harness.closed.then(end => { if (end.reason === "failed") this.ctx.abort(...) })`; conversations created with request-ID receipts in the same commit; `tx.forkConversation(parentId, entryId, { ownership: { kind: "ownerless" } })`; `watchEvents(harness, conversationId, context)` → `stream.snapshot` then `stream.start(events => socket.send(...))`; Durable Object alarm mirrors Pi sleep deadlines; `harness.inspect()` finds due tasks, and "waitForTask starts the scheduler, so persist its recovery alarm first." Its `search_history` subagent is replay-safe and reuses its child by `api.taskId`; search results stay isolated in the child so they do not become evidence for later searches. Sample repo: https://github.com/earendil-works/pi-durable-cloudflare.
- **What is a Harness?** (20 Aug 2026): harness does four things — system prompt, tools, agentic loop, translation layer — and "Unlike most AI models, you can own your own agent harness."
- **How Compaction Works in Pi** (13 Aug 2026): default ~20k recent tokens retained, standalone compaction request with different system/user prompts, summary appended as a plain-text compaction entry; compaction breaks the provider prompt cache but later requests rebuild it. This is the model the durable compaction task generalizes to "runs while the conversation keeps going."
- **Pi 1.0** (1 Oct 2026): positions Durable as "a new substrate for building long-running agentic applications," shipping alongside Codemode, virtual models, deferred tool loading, and mid-conversation system messages.
- **"You Said No MCP!"** (29 Sep 2026): Codemode runs where the harness runs; "its state is also maintained as part of the session transcript instead of the file system."
- **Pi, Minimal and Performant** (4 Aug 2026): 4 built-in tools, prompt+tools <1,000 tokens, "context discipline," extensibility instead of bloat.
- **The Session You Cannot Take With You** (30 Jul 2026): five ownership tests (inspection, export, replay, audit, deletion) and the rule "The local event log is canonical… compaction should be inspectable… subagent communication is auditable."
- **pi-agent-core:** no Earendil blog post. Package `@earendil-works/pi-agent-core` is the non-durable "Stateful agent with tool execution and event streaming. Built on `@earendil-works/pi-ai`"; its event names (`message_start`, `message_update`, `tool_execution_start`, …) are exactly what Durable's `watchEvents()` synthesizes from committed state. Mario's personal post "What I learned building an opinionated and minimal coding agent" covers pi-ai/pi-agent-core and the "if I don't need it, it won't be built" philosophy.

---

## What the GitHub README adds

README @ v1.0.0 and README @ main confirm and extend:

- **Commit model:** "All changes go through one line of atomic commits, and nothing is shown before its commit is stored"; built-in documents `pi.agent`, `pi.live`, `pi.inbox`, `pi.usage`, `pi.provider`. Normalized run shape: `submit(input) → pi.user; pi.generation → pi.system (only if prompt or tools changed), pi.assistant (tool calls); pi.tool × n → pi.tool-result × n; pi.generation → pi.assistant (answer) → submission done`.
- **Crash-loop policy** (main): model requests are retry attempts under `settings.retry`; `settings.restartLimit` default `5`; tools that repeatedly crash end with a `restart_limit` error result; `onReport(report)` is the host's failure channel. `harness.resume()` starts the scheduler; submitting/waiting also starts it.
- **Watches:** v1.0.0 `viewState()` + `watch()` + `watchEvents(harness, root.id, context)` where `stream.snapshot` and `stream.start(events)`; "A slow watch keeps at most 100 undelivered frames. After that, the pending frames are replaced by one frame holding the whole newest view. A client that joins late or reconnects starts from the current view; nothing is replayed." Main version: `watch.start(async call => { if (call.kind !== "value") return; const { value, ops } = call; ... })`, windowed entries (50/100), `watch(context, { min, max, from })`, `ConversationTranscript`, `harness.observeConversation/observeTaskGraph/observeDoc`, and **deferred commits**: "Watches and the view see it at once. Storage gets it with the next commit that reads or writes the document… A crash loses what was not stored yet."
- **Reset/handoff nuance** (main): `reset()` while busy is queued like a write; a tool's `control: { handoff }` writes the reset but the run continues, so the submission settles with the eventual answer in the new context.
- **Task waiting/sleeping:** `{ status: "waiting", checkpoint, on, policy: "allSettled"|"failFast"|"any" }`; `runtime.sleepUntil(...)`; `defineSignal`, `harness.wake()`/`onWake` for Durable Objects; completion is `completing` until owned work drains.
- **Tool parks** (main): tools may park on signals/tasks instead of holding a process; nested calls have keys so replay-safe callers get their previous calls back.
- **Hooks** (main): adds `beforeProviderRequest`, `beforeCompact`, `afterRun`, `hookTask()`; `beforeTool` may return `{ sleep: ... }` gates; every wake re-runs checks, so keys/memos must be idempotent.
- **Your Own State** (main): `defineDoc` overloads for `scope: "session" | "conversation" | "task"`, `history: "latest"|"rewindable"`, `fork: "initial"|"current"|"asOf"`, plus `defineDocFamily` with `initial(seed)` and `checkpointWhen()` to bound delta replay.
- **Normative spec**: "A Session atomically commits immutable entries, full task records, and Chord-tracked documents. Only committed state is observable. A commit marked deferred may be observed before it is stored." Invariants include atomic commits, "External effects do not run inside the Session mutation transaction," immutable IDs, and publish-after-durability receipts.

---

## Durable state vs checkpoint/replay engines — the author's actual distinction

The post never names Temporal/Restate/event sourcing. Its position is instead built from these claims:

1. **State is committed as work proceeds, not reconstructed from a replayed log.** "Only committed state is observable"; documents are "changed in the same atomic commits, so the state never disagrees with the transcript that produced it." Clients "start from the current view; nothing is replayed."
2. **Checkpointing is per task, and tasks are the unit of work.** "Every step of a run is a task that stores a checkpoint before it moves on"; extensions get "a checkpoint after every step, timers that survive restarts, and waiting on other tasks." A restart resumes the stored task, not the killed process.
3. **"Replay" is an explicit, narrow opt-in for side-effecting code.** `replay: "safe"` reruns a tool; otherwise the model is told it was interrupted. `requestId` gives exactly-once *submission admission*, not exactly-once external effects — the payment example uses `payment-${task.id}` as a bank idempotency key and hooks use `api.memo` where "the first write wins." Deterministic code-mode replay is a special case: re-run a script with a journal of results, keyed to the same nested calls.
4. **History is additive, never destructive.** Compaction heads the retained range but "older messages always stay in storage"; `reset()` hides old entries from the model but nothing is deleted, enabling `search_history`; forks share history "without copying it" and document forks choose `asOf/current/initial`.
5. **Code is not part of durable state.** Conversations store names; the registry can be hot-swapped, with in-flight work finishing on old code and new work using new code.
6. **Observability is a first-class API surface, not a debug afterthought:** `viewState()`, `watch()` (raw commit ops) and `watchEvents()` (familiar agent events) are derived from committed state.

**How the author intends it to be used (short synthesis):** build applications as *durable state machines plus named, swappable extensions*. Put long-lived lifecycle logic in `defineTask` phases with checkpoints and ownership; put app state in `defineDoc` documents committed in the same transaction as transcript entries; use tools for operations, declaring `replay: "safe"` only when rerunning is harmless, and using `requestId`/memo/idempotency keys for everything with external effects; use hooks for policies (approval, review, summaries) with memoized decisions; model subagents as owned conversations; let compaction and handoff manage context without deleting evidence; and let UIs attach to committed views via `watch()`/`watchEvents()` rather than replaying a log. Minimal core, everything else pluggable, malleable at runtime.

## Version / compatibility notes

- Blog and its code samples correspond to **1.0.0 (2026-10-01)**, initial release.
- `main` is **1.8.0 (2026-12-03)** and carries breaking changes: 1.5.0 replaced TypeBox (`Type.Object` from `@earendil-works/pi-ai`) with `@earendil-works/pi-schema` (`obj`, `str`, `num`) and changed Storage.commit; 1.5.0–1.6.x changed watches to `WatchHandle`/`WatchCall`, removed `documentState()`/`viewState()` in favor of `watchDoc()`/`Conversation.watch()`, changed `watch.start` to `(call, context)`, windowed views, tagged `onYield` results, tagged parks, and `submit(tx, …)` → `admit()`; 1.8.0 adds a required `FileSystem.flushDir`. Do not copy blog signatures into a current build without pinning `1.0.0` or migrating.
- Storage constraints: one writer process per storage; SQLite WAL `synchronous = NORMAL` survives process crashes but the newest commit may be lost on power/host failure; JSONL holds full history in memory and has `{ fsync: true }`/`readOnly` options.

## Confidence & gaps

Everything attributed to the blog, README, spec, or related posts is from primary sources fetched above. The comparison to generic checkpoint/replay engines is a synthesis of the author's stated rules, not a passage where he names those engines; no such explicit comparison was found. `pidurable.com` appeared in search but is a third-party explainer and was not relied upon.
