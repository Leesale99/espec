# Research: pi-durable test examples 00–16 (packages/durable/test/examples, v1.0.0)

Provenance: read-only recon of the local clone at /Users/aleksrdvn/Projects/durable-code-agent (pinned at tag v1.0.0).

## 1. Summary

Examples 00–05 teach the Session kernel: atomic `commit()`, `defineDoc`, conversation docs with per-doc fork policy, forking at an entry, Chord state, and watches. Examples 06–16 teach the Harness layer: registry-installed extension code, root conversation, per-conversation agent choices, typed entries, submission/chat flow, system-prompt sections, durable tasks, task recovery, and real-model streaming. For espec, the natural mapping is: root "job" conversation owns durable Plan/Job/Proof docs; RED and GREEN are owned child conversations or forks; gates are submission/doc/task protocols; PROVE and promotion are idempotent durable tasks with typed receipts. No dedicated human-approval API appears in 00–16 or in the durable source; gates must be composed from docs, submissions, and tasks.

## 2. Key files

- `packages/durable/test/examples/00-conversation.ts:18` — minimal atomic Session commit and ownerless conversation.
- `packages/durable/test/examples/01-documents.ts:14-20` — `defineDoc` with `history: "rewindable"`, `fork: "asOf"`; as-of reads.
- `packages/durable/test/examples/02-forks.ts:34-53` — `tx.forkConversation()`, inherited transcript/docs, independent copies.
- `packages/durable/test/examples/03-owned-conversations.ts:18-62` — task-owned child conversation, registry doc, `requestId` dedupe, `background: true`.
- `packages/durable/test/examples/04-chord-state.ts:26-35` — non-creating read-only Chord document state.
- `packages/durable/test/examples/05-watches.ts:26-39` — serialized async doc watch with baseline value.
- `packages/durable/test/examples/06-harness.ts:19-58` — Harness/registry/root/agent resolution; root ID 1.
- `packages/durable/test/examples/07-configuration.ts:22-97` — per-conversation choices vs live Harness settings; tool wrappers via custom metadata.
- `packages/durable/test/examples/08-harness-conversations.ts:19-39` — typed entries, handles, `createConversation`, `fork`.
- `packages/durable/test/examples/09-context.ts:16-128` — entries vs derived model context, edits, heads, synthesized tool results, pagination.
- `packages/durable/test/examples/10-registry-reload.ts:22-45` — hot reload by extension name, `wrapTool`.
- `packages/durable/test/examples/11-extension-state.ts:22-76` — tool writes an extension document; section injects it into prompt.
- `packages/durable/test/examples/12-tasks.ts:10-61` — durable task state machine, checkpoints, typed receipt.
- `packages/durable/test/examples/13-recovery.ts:21-87` — SQLite reopen, memos, crash between effect and checkpoint.
- `packages/durable/test/examples/14-chat.ts:12-40` — one chat turn with faux provider and `Submission`.
- `packages/durable/test/examples/15-system-prompt.ts:25-90` — section rendering, wraps, `instructions`, env/cwd, diff-only `pi.system`.
- `packages/durable/test/examples/16-real-model.ts:27-64` — real provider, `LiveDoc` streaming watch, final answer entry.

Source refs used below:
- `packages/durable/src/types.ts:42-60` — doc semantics (`latest`/`rewindable`, allowed `fork` values).
- `packages/durable/src/types.ts:69-81` — `defineDoc` definition fields: `kind`, `version`, `initial`, optional `migrate`, optional `checkpointWhen`.
- `packages/durable/src/types.ts:151-259` — phase handlers, `TaskRuntime`, `TaskDefinition`, `TaskOptions`.
- `packages/durable/src/types.ts:746-813` — `Tx` API (`createConversation`, `forkConversation`, `appendEntry`, `createTask`, `doc`, etc.).
- `packages/durable/src/types.ts:852-863` — `WatchHandle` semantics.
- `packages/durable/src/harness/types.ts:52-103` — `SubmissionDraft`/`Submission`.
- `packages/durable/src/harness/types.ts:241-269` — `PromptSection` and `Extension`.
- `packages/durable/src/harness/types.ts:490-588` — `Conversation` and `Harness` methods.
- `packages/durable/src/harness/events.ts:140-166` — `watchEvents` signature.

## 3. Structure / flow

- Kernel: `createSession(storage)` → `session.commit(tx => …)` → `Tx` creates conversations, appends entries, writes docs, creates tasks/submissions. Storage can be `MemoryStorage` (00–12, 14–16) or SQLite file (13).
- Docs: `defineDoc<T>({ kind, version, scope, history, fork, initial })` returns a token. `tx.doc(token, id)` returns an editable draft created on first write. Reads are `session.snapshot(token, id, ctx)`, `session.snapshotAsOf(token, id, entryId, ctx)` (rewindable only), `session.documentState(...)`, `session.watchDoc(...)`.
- Harness: `Harness.open(storage, { models, registry, settings?, env? }, ctx)` → `harness.root(ctx, { agent, init })` → handles (`Conversation`) → `configure`, `submit`, `fork`, `commit`, `entries`, `context`. Extension code (tools/sections/hooks/tasks) lives in the application-owned registry; conversation docs store names/IDs/state, not code.
- Agent turns: `root.submit(...)` durably admits input → built-in `pi.generation` task resolves agent sections/tools, appends `pi.system` diffs, calls model through `Models`, appends answer → `Submission.wait()` settles.
- Tasks: `defineTask` + registry install + `tx.createTask` → scheduler runs phases only after `resume()` or a progress-waiting call → each phase commits a checkpoint/outcome → `waitForTask` returns a typed receipt. `runtime.memo` dedupes side effects across crashes.
- Observation: `documentState` / `watchDoc` for docs; `Conversation.watch` for structural views; `watchEvents` for coding-agent-style events. `watchEvents` is **not used in 00–16**; it appears in source, README, and later examples 19/21/22/23.

## 4. Per-example findings and espec application

### 00-conversation.ts — Session baseline

**Demonstrates:** minimal durable session, storage abstraction, cancellation context, atomic commit, ownerless conversation.

**API/pattern** (`00-conversation.ts:5-21`):
```ts
const session = createSession(new MemoryStorage());
const context = BACKGROUND_CONTEXT;
const standalone = await session.commit((tx) => tx.createConversation({ ownership: { kind: "ownerless" } }), context);
await session.close(context);
```

**Invariants revealed:**
- Every Session call takes a context used for cancellation; `BACKGROUND_CONTEXT` means never cancel.
- All writes happen inside `session.commit()`; the callback receives a transaction and writes are saved together or discarded if it throws.
- Ownership must be explicit; `ownerless` means no task created the conversation.
- `MemoryStorage` is only one backend; 13 uses SQLite for crash survival.

**espec use:** make every workflow transition (plan approval, RED start, GREEN promotion, PROVE result) a single commit. Use durable storage in production so gates survive process restarts; use `MemoryStorage` only for fast spec tests.

### 01-documents.ts — defineDoc, rewindable docs, as-of reads

**Demonstrates:** document state stored next to transcript entries; historical values by entry.

**API/pattern** (`01-documents.ts:14-43`):
```ts
const Notes = defineDoc<{ text: string }>({
	kind: "example.notes",
	version: 1,
	scope: "conversation",
	history: "rewindable",
	fork: "asOf", // a fork starts with the value these notes had at the fork entry
	initial: () => ({ text: "" }),
});
(await tx.doc(Notes, chat.id)).text = "after hello";
console.log("notes at first entry:", await session.snapshotAsOf(Notes, chat.id, firstEntry.id, context));
```

**Invariants revealed:**
- `tx.doc()` returns an editable copy created on first use; plain assignments are saved when the commit finishes.
- The doc write and `appendEntry` occur in the same commit, so doc value is tied to that commit's sequence.
- `snapshot()` reads latest; `snapshotAsOf()` reads the value saved in the same commit as the given entry.
- `history: "rewindable"` is required for `snapshotAsOf()` (`packages/durable/src/session/session.ts:287-340`).
- Allowed conversation-doc fork policies: `"latest"` → `"current" | "initial"`; `"rewindable"` → `"asOf" | "current" | "initial"` (`packages/durable/src/types.ts:42-60`).

**espec use:** define `PlanDoc`, `JobDoc`, `ProofDoc` as rewindable conversation docs with `fork: "asOf"`. Pair each human approval with an entry ID; `snapshotAsOf(PlanDoc, root.id, approvalEntryId, ctx)` reconstructs exactly what was approved. Use `fork: "initial"` for docs that must not leak into child conversations.

### 02-forks.ts — conversation.fork / forkConversation

**Demonstrates:** branch a conversation at one entry; per-doc fork behavior; copy independence.

**API/pattern** (`02-forks.ts:19-53`):
```ts
const branch = await session.commit(
	(tx) => tx.forkConversation(chat.id, firstEntry.id, { ownership: { kind: "ownerless" } }),
	context,
);
const branchEntries = await session.commit((tx) => tx.scanEntries({ conversationId: branch.id }, 10), context);
(await tx.doc(Notes, branch.id)).text = "changed only in the fork";
```

**Invariants revealed:**
- A fork is a new conversation continuing from a parent entry; it sees parent transcript up to that entry and not later entries.
- Each document follows its own `fork` policy; `Notes` with `"asOf"` starts with the parent's value at the fork entry.
- Fork copies are independent: editing fork docs leaves parent unchanged.
- Source implementation copies docs from the entry's actual conversation at its commit sequence and from the parent's current state, deduped by address (`packages/durable/src/session/forks.ts:17-91`).

**espec use:** fork the root Job conversation at a gate entry for a retry or an alternate implementation strategy. If RED and GREEN should inherit Plan/Job/Proof exactly as approved, use `asOf` docs and fork at the approval entry. If they should start clean, define those docs with `fork: "initial"` or create new owned conversations instead of forks.

### 03-owned-conversations.ts — task-owned child conversations and registry doc

**Demonstrates:** background supervisor task owning a child conversation; durable map from agent name to conversation ID and fixed `requestId`.

**API/pattern** (`03-owned-conversations.ts:18-67`):
```ts
const Supervisor = defineTask<null, { phase: "ready" }, null>({
	name: "example.supervisor",
	version: 1,
	initial: () => ({ phase: "ready" }),
	phases: { ready: async () => {} },
	abort: async () => {},
});
const supervisorId = await tx.createTask(Supervisor, null, {
	ownership: { kind: "conversation" },
	conversationId: main.id,
	background: true,
});
const child = await tx.createConversation({ ownership: { kind: "task", taskId: supervisorId } });
(await tx.doc(AgentRegistry, main.id)).agents.researcher = {
	conversationId: child.id,
	requestId: `researcher:first-message:${supervisorId}`,
};
```

**Invariants revealed:**
- Task definition requires name, version, initial state, one handler per phase, and an abort handler.
- A plain `Session` only creates the task record; it never runs it.
- Task, child conversation, and registry doc write are in one commit; after a crash either all exist or none.
- `background: true` excludes the task from ordinary idle waits/conversation aborts (`packages/durable/src/types.ts:272-282`).
- `AgentRegistry` is `history: "latest"`, `fork: "initial"`; a fork of main does not inherit the agent list.
- `requestId` is a fixed name for the child's first message so retry after crash cannot deliver it twice. `Tx.submissionByRequest()` supports lookup.

**espec use:** root Job owns RED/GREEN supervisor tasks; each supervisor owns its agent conversation. Store role → `{ conversationId, requestId }` in JobDoc. Use deterministic request IDs such as `red:${jobId}:start` and `green:${jobId}:start` so recovery never re-sends a prompt. Put long-running monitoring/watch work in `background: true` tasks so it does not block root idle gates.

### 04-chord-state.ts — documentState

**Demonstrates:** expose a document as read-only Chord state with subscriptions.

**API/pattern** (`04-chord-state.ts:24-35`):
```ts
const notesState = await session.documentState(Notes, chat.id, context);
if (notesState === undefined) throw new Error("notes are absent");
const stopNotes = notesState.subscribe((value, _deliveryContext, delivery) => {
	console.log("Chord notes:", delivery.kind, delivery.sequence, value);
});
notesState.dispose();
```

**Invariants revealed:**
- `documentState()` never creates a document; absent doc returns `undefined`.
- Returns a hydrated read-only state bound to the current concrete incarnation.
- Subscription callback gets value, delivery context, and delivery metadata (`kind`, `sequence`).
- Must `dispose()` state and unsubscribe.

**espec use:** UI/gate clients subscribe to Plan/Job/Proof document state to render live spec status. Because it is non-creating, treat `undefined` as "not initialized yet" rather than writing implicitly.

### 05-watches.ts — watchDoc and serialized document observation

**Demonstrates:** asynchronous serialized doc watching.

**API/pattern** (`05-watches.ts:26-39`):
```ts
const notesWatch = await session.watchDoc(Notes, chat.id, context);
console.log("watch baseline:", notesWatch.value);
notesWatch.start(async (value, _ops, _deliveryContext) => {
	console.log("watch update:", value);
	resolve();
});
await notesWatch.stop();
```

**Invariants revealed:**
- `watchDoc()` returns `undefined` if the document is absent; baseline `.value` is a stable acquisition revision.
- Slow callbacks never overlap; exact committed frames buffer; a full-value reset happens after 100 pending frames.
- Callback receives full value, ops, and delivery context; `stop()` ends the watch.
- Watch acquisition context governs lifetime, like `watchEvents`.

**espec use:** drive PROVE when `ProofDoc.status === "ready"`; notify a human when `JobDoc.gate === "awaiting_approval"`. Do not treat the watch as an event log; re-read the document in the callback before acting. **Note:** `watchEvents` is not demonstrated here; see findings below.

### 06-harness.ts — Harness, registry, root, agent resolution

**Demonstrates:** Harness opening, extension registry, root conversation creation, built-in `pi.agent`, `init` doc writes.

**API/pattern** (`06-harness.ts:19-64`):
```ts
const read = defineTool({ name: "read", description: "Read a file", parameters: Type.Object({ path: Type.String() }), execute: ... });
const Files = defineExtension({ name: "files", tools: [read] });
const registry = createRegistry();
registry.install(Files);
const harness = await Harness.open(new MemoryStorage(), { models: createModels(), registry }, context);
const root = await harness.root(context, {
	agent: { thinkingLevel: "low" },
	init: async (tx, rootId) => { (await tx.doc(Notes, rootId)).text = "root notes"; },
});
const agent = await root.agent(context);
```

**Invariants revealed:**
- Harness is a Session plus conversation handles and durable tasks; extension code comes from named extensions installed in an application-owned registry; nothing in the registry is saved.
- Root conversation always has ID 1; first `root()` creates it, built-in docs, `agent` choices, and `init` writes in one commit; later calls, including after restart, return it and ignore both options.
- Stored choices are names; `agent()` resolves them against the registry.
- `init` runs inside the creating commit; table reads there throw `ReadAfterWrite`, doc access is allowed.

**espec use:** the root "job" conversation should be `harness.root(ctx, { agent, init })`, with `init` creating Plan/Job/Proof docs and initial gate state. Install espec role packs as named extensions; never rely on registry objects being durable across process reload.

### 07-configuration.ts — per-conversation agent choices, settings, custom tool metadata

**Demonstrates:** app-specific tool metadata, section access to offered tools, Harness-wide live settings, `configure()` semantics.

**API/pattern** (`07-configuration.ts:22-97`):
```ts
type AppTool = ToolRegistration & { readonly snippet?: string };
const Snippets = defineExtension<AppTool>({
	name: "snippets",
	sections: [section("tool_snippets", (input) => input.agent.tools.map((tool) => tool.snippet).join("\n"))],
});
const settings: HarnessSettings = {
	get stream() { return { timeoutMs }; },
	retry: { maxRetries: 5 },
	toolExecution: "sequential",
};
await root.configure({ model: { provider: "anthropic", modelId: "claude-sonnet-4-5" }, thinkingLevel: "high", tools: [write, read] }, context);
await root.configure({ extensions: { remove: [Search] }, tools: null }, context);
```

**Invariants revealed:**
- Settings are Harness-wide run policy, read at every use and never stored; a getter makes values live.
- New conversation stores no agent choices and follows host defaults (all installed extensions/tools).
- `configure()` stores choices in `pi.agent`, one commit per call; extensions/tools pass as objects but are stored by name, so typos cannot slip in.
- `null` clears a stored field back to host default.
- Stored names outlive code: uninstalling an extension leaves it selected; its tools simply disappear until reinstalled.

**espec use:** configure RED with read-only tools, GREEN with write/test tools, PROVE with verification tools, using distinct extension packs. Use `instructions` (see 15) for role-specific rules. Keep timeouts/retry policy in `settings`, not in durable docs, if they should change live without commits.

### 08-harness-conversations.ts — handles, typed entries, createConversation, fork

**Demonstrates:** stateless `Conversation` handles, typed entry token, harness-level conversation creation and fork with agent/init.

**API/pattern** (`08-harness-conversations.ts:19-39`):
```ts
const Message = defineEntry<{ from: string }>("message");
const hello = await root.commit((tx) =>
	tx.appendEntry(Message, root.id, {
		data: { from: "example" },
		model: [{ role: "user", content: "hello", timestamp: 1 }],
	}), context);
const helper = await harness.createConversation({ ownership: { kind: "ownerless" }, agent: { thinkingLevel: "minimal" } }, context);
const retry = await root.fork(hello.id, { ownership: { kind: "ownerless" } }, context);
```

**Invariants revealed:**
- Handles are stateless; compare by `id`; commits are bound to their conversation.
- Entry token types an entry kind's `data`; `Message.is(hello)` narrows.
- `createConversation()` and `fork()` apply `agent` and run `init` in the creating commit; a fork starts with the agent the parent had at the fork entry.
- `harness.conversation(id, ctx)` reacquires a handle.
- `AgentDoc` is rewindable with `fork: "asOf"`, while `pi.inbox`, `pi.live`, `pi.usage` use `fork: "initial"`.

**espec use:** keep durable `ConversationId`s in JobDoc for root/RED/GREEN/PROVE. Use typed entry tokens for spec events (`SpecAssertion`, `ProofResult`, `GateDecision`) so app code narrows `data` safely. Forking root at an approval entry preserves the exact agent configuration used then.

### 09-context.ts — transcript vs model context

**Demonstrates:** immutable entries, model contributions, edits, heads, tool-result ordering, synthesized results, history pagination.

**API/pattern** (`09-context.ts:16-128`):
```ts
const say = (kind: string, ...model: Message[]) =>
	transcript.commit((tx) => tx.appendEntry(transcript.id, { kind, model }), context);
await transcript.commit((tx) => tx.appendEntry(transcript.id, {
	kind: "edit",
	edits: [{ target: question.id, action: "replace", messages: [...] }],
}), context);
await transcript.commit((tx) => tx.appendEntry(transcript.id, {
	kind: "summary", head: "self", model: [...],
}), context);
const view = await transcript.context(context);
const cut = await transcript.fork(calls.id, { ownership: { kind: "ownerless" } }, context);
const history = await transcript.entries({}, 3, undefined, context);
```

**Invariants revealed:**
- Entries are immutable; `model` holds messages contributed to next request, `data` is app-only.
- Aborted, error, and deferred assistant messages are stored but not sent; tool results are sent right after their call in call order; a call without a result gets a synthesized error result.
- `edits` replace or omit earlier contributions; `head` starts a new context while older entries stay stored.
- `context()` returns raw active entries, contributions, derived `messages`, and `head`.
- `entries()` pages stored transcript newest first including inherited parent entries; heads/edits never delete history.

**espec use:** store human approvals and verification evidence as data-only entries for audit; put only intended model-visible text in `model`. Use `head: "self"` summaries as compact handoffs between RED/GREEN rounds; use `entries()` for a full spec audit trail even after compaction. Forking at a tool call shows how missing results are synthesized — useful when retrying a proof step.

### 10-registry-reload.ts — hot reload and tool wrapping

**Demonstrates:** replace extension code by name without dropping conversations; tool wrappers.

**API/pattern** (`10-registry-reload.ts:22-45`):
```ts
registry.install(defineExtension({ name: "files", tools: [read, exampleTool("grep", "Search files")] }));
registry.install(defineExtension({ name: "files", tools: [read, exampleTool("grep", "Search files, faster")] }));
const Audit = defineExtension({
	name: "audit",
	wraps: [wrapTool(read, (tool) => ({ ...tool, description: `${tool.description} (audited)` }))],
});
registry.uninstall(Audit);
```

**Invariants revealed:**
- Reload = install a new object with the same name; replacement is in place and published atomically, so no conversation sees it missing.
- A task phase already started keeps its phase snapshot; the next phase uses new code.
- `wrapTool` applies where the wrapping extension is selected and survives reloads of the wrapped tool.
- `uninstall` removes by name.

**espec use:** update PROVE verifier/tool code without migrating conversation docs. Add an `espec-audit` extension with `wrapTool` around write/commit tools, selected only in GREEN/PROVE conversations; do not assume a running verification phase sees the new code until its next phase.

### 11-extension-state.ts — extension-owned per-conversation document

**Demonstrates:** tool writes a doc; section reads it and renders it into the next system prompt.

**API/pattern** (`11-extension-state.ts:22-76`):
```ts
const Todos = defineDoc<{ items: string[] }>({
	kind: "example.todos", version: 1, scope: "conversation",
	history: "rewindable", fork: "asOf", initial: () => ({ items: [] }),
});
execute: async (args, api, callContext) => {
	await api.commit(async (tx) => {
		(await tx.doc(Todos, api.conversationId)).items.push(args.item);
	}, callContext);
	return { content: [{ type: "text", text: `added ${args.item}` }] };
},
section("todos", async (input, renderContext) => {
	const todos = await input.read.snapshot(Todos, input.conversationId, renderContext);
	return todos === undefined || todos.items.length === 0 ? undefined : todos.items.join("\n");
})
```

**Invariants revealed:**
- Doc is created on first write; section treats missing doc as empty.
- Tool uses `api.commit` with `callContext` and `api.conversationId`; invocation-bound APIs reject after invocation ends.
- Section reads committed state through `input.read.snapshot`; `undefined` omits the section.
- Rewindable + `asOf` means a fork starts with todos its parent had at the fork entry.
- First system message announced the tool but had no section text; the next request carried the list.

**espec use:** give RED/GREEN tools that update `JobDoc` (e.g. `record_proposal`, `record_implementation`) and sections that render current Plan/Job/Proof into every prompt. Use `api.conversationId`/`callContext` rather than closing over IDs, so recovery and tool invocation scoping stay correct.

### 12-tasks.ts — durable task state machine

**Demonstrates:** checkpointed payment task, typed outcome, abort handler, task creation from conversation commit, typed wait.

**API/pattern** (`12-tasks.ts:10-61`):
```ts
const Payment = defineTask<{ amount: number }, PaymentState, { receipt: number }>({
	name: "example.payment", version: 1,
	initial: () => ({ phase: "prepare" }),
	phases: {
		prepare: async (task, runtime, taskContext) => {
			await runtime.commit(() => ({ status: "running", checkpoint: { phase: "charge", key: `payment-${task.id}` } }), taskContext);
		},
		charge: async (task, runtime, taskContext) => {
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: { receipt } } }), taskContext);
		},
	},
	abort: async (_task, runtime, taskContext) => {
		await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), taskContext);
	},
});
registry.install(defineExtension({ name: "payments", tasks: [Payment] }));
const paymentId = await root.commit((tx) => tx.createTask(Payment, { amount: 5 }, { ownership: { kind: "conversation" } }), context);
const paid = await harness.waitForTask(paymentId, context);
```

**Invariants revealed:**
- Task state is saved after every step; normal pattern is "save intent, do effect, save result".
- A crash between doing and saving reruns the step; steps must be safe to repeat.
- Each phase must commit a changed checkpoint or terminal outcome through `runtime.commit()`; returning without durable progress faults the task.
- `runtime.commit` saves returned state in the same commit as other writes.
- `abort` runs instead of phases after `harness.abortTask()` and decides the outcome.
- Nothing runs until `resume()` or a progress-waiting call such as `waitForTask()`.
- Task is found by name in registry; finished task record is the durable typed receipt.

**espec use:** model the workflow as a task with phases like `await_plan_gate`, `red`, `await_red_gate`, `green`, `prove`, `await_promote_gate`, `promote`. Publish each phase's decisions into Job/Proof docs via `runtime.commit`. Make side effects idempotent (verifier runs, tags, external notifications) because PROVE may rerun after a crash. Use typed task outcomes for `completed/failed/aborted` results.

### 13-recovery.ts — close/reopen, memos, recovery

**Demonstrates:** SQLite-backed Harness reopen continues a task from its saved checkpoint; memo prevents duplicate effects.

**API/pattern** (`13-recovery.ts:21-87`):
```ts
if ((await runtime.memo(`printed-${n}`, taskContext)) === undefined) {
	await runtime.memo(`printed-${n}`, true, taskContext);
	console.log(`tick ${n}`);
}
await runtime.commit(() => n === task.input.to
	? { status: "terminal", outcome: { status: "completed", result: `counted to ${task.to}` } }
	: { status: "running", checkpoint: { phase: "tick", n: n + 1 } }, taskContext);
await runtime.sleep(Date.now() + 50, taskContext);
const open = async () => Harness.open(await openNodeSqliteStorage(databasePath), { models: createModels(), registry }, context);
const saved = (await reader.getTask(tickerId, context))!;
const counted = await secondRun.waitForTask(tickerId, context);
```

**Invariants revealed:**
- Everything needed to continue is in storage; a new Harness over the same storage resumes without manual restart.
- Memo keeps the first value written under its name; if process dies after effect but before next checkpoint, rerun sees the memo and does not repeat the effect.
- `runtime.sleep(until, ctx)` waits on the Harness clock; close cancels it, and the checkpoint saved above is where the next Harness continues.
- A reader Harness that never `resume()`s can inspect `getTask` without running code.
- `waitForTask()` on reopen enables scheduling.

**espec use:** escalate human-gate requests (messages, webhooks) and promotion commits through `runtime.memo(jobId + ":" + gateId, …)` so reopening does not notify twice. Persist RED/GREEN/PROVE task checkpoints in SQLite; after a crash, `waitForTask` resumes the workflow at the last durable phase.

### 14-chat.ts — one chat turn

**Demonstrates:** faux provider, submission lifecycle, built-in generation, answer entry.

**API/pattern** (`14-chat.ts:12-40`):
```ts
const faux = fauxProvider();
models.setProvider(faux.provider);
faux.setResponses([fauxAssistantMessage("Paris.")]);
const capital = await root.submit({ type: "input", content: "Capital of France?" }, context);
const answered = await capital.wait(context);
if (answered.status === "done" && answered.type === "input") {
	const entry = await root.commit((tx) => tx.entry(AssistantEntry, answered.answer), context);
}
const transcript = await root.entries({}, 10, undefined, context);
```

**Invariants revealed:**
- `submit()` durably admits input and returns a `Submission`.
- Built-in `pi.generation` task prepares the system prompt from agent sections, calls the model, and appends the answer.
- `wait()` resolves once input is answered or failed; status is `done`/`unanswered`.
- Transcript holds user input, positional system prompt, and answer.
- No explicit `resume()` here: `submit()` itself enables scheduling.

**espec use:** send gate prompts to a human via `submit()` on the root or a dedicated gate conversation; use deterministic `requestId` for recovery. Send RED/GREEN role prompts to their conversations the same way. Store answer entry IDs in JobDoc as durable evidence of a decision.

### 15-system-prompt.ts — sections, context building, instructions, env

**Demonstrates:** section rendering, wrappers, per-conversation instructions, positional system diffs, env/cwd.

**API/pattern** (`15-system-prompt.ts:25-90`):
```ts
section("preamble", () => "You are a coding agent.", { tag: false }),
section("cwd", (input) => input.env?.cwd),
wrapSection("preamble", (preamble) => ({
	...preamble,
	render: async (input, renderContext) => `${await preamble.render(input, renderContext)} Be terse.`,
})),
const env = ({ cwd = "/" }: { readonly cwd?: string }) => new NodeExecutionEnv({ cwd });
const subagent = await harness.createConversation({
	ownership: { kind: "ownerless" },
	agent: { model, cwd: "/repo", extensions: { remove: [AgentsMd] }, instructions: "Only read; never edit files." },
}, context);
const systemEntries = async (conversation: Conversation) => { /* SystemEntry.is(...) */ };
await root.configure({ cwd: "/repo/packages" }, context);
```

**Invariants revealed:**
- No prompt state is stored; sections render before every request; only differences to what the model already saw are appended as `pi.system` entries.
- `tag: false` sends text as is; default wraps as `<key>…</key>`.
- Sections see request env (`input.env`), built from the conversation's agent `cwd`.
- `wrapSection` decorates a section by key without replacing it.
- `instructions` is a reserved section rendered last.
- Changing `cwd` produces a changed section in the next request, not a full prompt rewrite.

**espec use:** RED conversation selects a read-only extension set plus `instructions: "Describe the failing behavior; do not edit implementation."`; GREEN selects edit/test tools; PROVE selects verification tools and a section rendering `ProofDoc`. Use `cwd` to give each role a distinct worktree. Use `wrapSection` to append global espec rules without changing each role's base prompt.

### 16-real-model.ts — real provider and streaming

**Demonstrates:** real OpenAI model through `Models`, streaming partials through `LiveDoc` watch, final answer entry.

**API/pattern** (`16-real-model.ts:27-64`):
```ts
models.setProvider(openaiProvider());
const root = await harness.root(context, { agent: { model: { provider: "openai", modelId: "gpt-6-sol" }, thinkingLevel: "high" } });
const liveWatch = (await harness.watchDoc(LiveDoc, root.id, context))!;
liveWatch.start(async (value) => { /* print committed partial text */ });
harness.resume();
const poem = await root.submit({ type: "input", content: "Write a long poem" }, context);
const settledPoem = await poem.wait(context);
await liveWatch.stop();
const entry = await root.commit((tx) => tx.entry(AssistantEntry, settledPoem.answer), context);
```

**Invariants revealed:**
- Production code passes a `Models` collection with real providers; Harness never talks to providers any other way.
- Generation commits throttled partials to `pi.live`; watching that document streams the answer, but the watch sees only committed values.
- The last throttle window may not be committed as a partial; the answer entry has the rest.
- Example guards on `OPENAI_API_KEY` and skips if absent.
- `LiveDoc` is `history: "latest"`, `fork: "initial"`.

**espec use:** stream RED/GREEN progress to the human gate UI via `watchDoc(LiveDoc, conversationId, ctx)`, but treat the settled `AssistantEntry` plus ProofDoc as the source of truth for the spec record. Keep model access behind `Models` so tests can swap in faux providers.

## 5. Cross-cutting findings and gotchas

- **No built-in approval primitive.** Grep for human/approval in `packages/durable/src` found no approval API. Human gates must be composed: `submit()` with deterministic `requestId`, docs for state, task checkpoints for orchestration, and UI subscriptions.
- **`watchEvents` details:** signature is `watchEvents(harness, conversationId, context): Promise<AgentEventStream>`. It returns `{ snapshot, start(listener), stop(), closed }`. Snapshot and registration are captured atomically; one batch per commit; overflow after 100 pending batches replaces them with a fresh `snapshot`. It covers exactly one conversation, not its owned subtree. Used in examples 19, 21, 22, 23 — all outside the requested range.
- **Task wait edges exist but are not shown in 00–16.** `TaskState` supports `{ status: "waiting", checkpoint, on: TaskId[], policy: "failFast" | "allSettled" }`, and `24-child-tasks.ts:72` uses it (not analyzed here). This is the likely mechanism for a supervisor task waiting on RED/GREEN/PROVE child tasks; waiting on document changes is not shown.
- **Abort/cancel APIs:** `harness.abortTask(id, ctx)`, `Conversation.abort(ctx, { background? })`, `Submission.abort(ctx)`, and task `abort` handlers are available in source but only abort handlers appear in 00–16.
- **Built-in docs:** `pi.agent` is rewindable/`asOf` (forks inherit agent at fork entry); `pi.inbox`, `pi.live`, `pi.usage` are `latest`/`initial`.
- **Fork policies:** conversation docs may use `asOf`, `current`, or `initial` if rewindable; `current` or `initial` if latest-only. Session/task-scoped docs have no fork policy.
- **Idempotence primitives:** `requestId` on submissions, `Tx.submissionByRequest`, `runtime.memo`, and task checkpoints are the observed mechanisms for crash-safe repeats.
- **Registry vs durability:** installed extensions are process-local code; durable state stores names/IDs. Hot reload is safe by same-name install; conversations tolerate temporarily missing code because stored names survive.
- **Storage choice:** all examples except 13 use `MemoryStorage`; 13 uses `openNodeSqliteStorage(path)` for restart survival.

## 6. Open questions

- Where should human approval live: a submission into the root job conversation, a dedicated gate conversation, a document written by external UI, or a combination? No canonical pattern appears in 00–16.
- How should a task park until a human gate resolves? The source supports waiting on `TaskId[]`, not document predicates; a gate task phase may need to return from its invocation and be restarted by a submission/doc update, or a supervisor may wait on a long-lived gate task.
- Should RED/GREEN be new owned conversations or forks of the root Job? Forks inherit docs by each doc's `fork` policy; new conversations start with host defaults and empty app docs.
- What exact mechanical verification runs in PROVE: a durable task, a tool invoked by a conversation, or an external process writing ProofDoc? 12–13 fit a task; 11 fits an agent-visible tool.
- How is "promote" made idempotent and crash-safe (git commit/tag, file moves)? Memos plus task checkpoints are the observed building blocks, but the concrete protocol is unspecified.
- Schema evolution for Plan/Job/Proof: use `defineDoc.version` + `migrate` and `defineTask.version` + `migrate`; no example in 00–16 demonstrates migration.
- Need inspect out-of-scope examples 22–24 and 27–28 if the final design needs full subagent orchestration, child-task joins, or plan/reviewer role conventions.

NOTE: this recon was done against v1.0.0 sources; several APIs (`documentState`, `viewState`, `runtime.sleep`) were removed/renamed by later versions — see `06-version-delta-v1-to-v1.8.md`.
