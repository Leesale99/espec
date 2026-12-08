# Test examples 32–47 — the signal/park/gate wave (verified at tag v1.8.0)

Provenance: files read in full from the local, pinned checkout of tag `v1.8.0` — commit `867444aa64f64a5dd69efe74a620530fa5fd37ea` (2026-12-03) — at `/Users/aleksrdvn/Projects/pi-v1.8.0/packages/durable/test/examples`, called `E` below; introduced by commit `473515f` ("suspendable work: signals, tools that park, gates, hook tasks", 2026-11-11) alongside signals/parks/gates. The shapes below reflect the 1.6.1 tagged unions that 1.8.0 still ships. Every type, method, and option named here was re-checked against the `v1.8.0` typings; `$D` = `/Users/aleksrdvn/Projects/pi-v1.8.0/packages/durable` and `spec.md` = `/Users/aleksrdvn/Projects/pi-v1.8.0/packages/durable/docs/spec.md` (7351 lines), both at the same tag. Citation form `32:59-70` means `32-tests-after-edits.ts:59-70` under `E`, i.e. lines 59–70 of that example file at that tag. The only change to `test/examples` between this tag and `main` as of 2026-12-08 is `21-subagent-foreground.ts` (+42/−6, commit `2f824e0f`), which is outside this file's range, so these findings hold at both.

**Numbering warning.** The v1.0.0-era example numbering (used by the now-deleted blog/v1 corpus) must not be equated with current filenames. At v1.8.0 every example from 05 on sits one number lower than v1.0.0 (v1.0.0 `14-chat` = v1.8.0 `13-chat`, v1.0.0 `17-coding-tools` = v1.8.0 `16-coding-tools`, v1.0.0 `31-reload-and-restart` = v1.8.0 `30-reload-and-restart`), and v1.8.0 `31-transcript` is new (`$D/README.md:1111-1145`). The numbers below are the tag's.

## 1. Summary

Examples 32–47 are the wave that commit `473515f` added: how a host observes a run's end (`afterRun`, `onYield`, `afterTools`), how work waits without holding a process (signals, sleeps, parks, gates), and the 1.8.0 image path. Their single invariant: **parked work holds no invocation**. A sleeping task or parked tool call has no process, `harness.wake()` is `active: false`, and only `until` (or a delivered signal) needs a wakeup — which is what makes a Durable Object able to hibernate between a question and its answer (43, 46) or during a CI wait (40). Nothing in 32–47 implements verification: example 32 records a failing test run as a **successful task whose result is `false`**, because the engine has no "check failed" outcome.

## 2. Key files

- `32-tests-after-edits.ts:82-92` — `afterRun` hook asks for `hookTask(RunTests, …)` once per run that edited; `:53-68` the task admits a fix follow-up inside its own commit.
- `33-turn-limit-and-continue.ts:40-73` — `maxTurns: 2`, `pi.live.runFailure`, continue, `ConversationBusy`, `nothing_to_answer`.
- `34-submit-in-commit.ts:65-85` — host check + `root.admit(tx, draft)` + own document write in one commit; `whenIdle: "reject"`.
- `35-durable-on-the-store.ts:40-56`, `:100-103` — `StoreStorage.open(store, Chat.name, open)` inside a Chord object; reopen.
- `36-durable-views.ts:53-61` — `self.follow(observeConversation/observeTaskGraph)` and a derive over both.
- `37-harness-registry.ts:40-41`, `:76-96`, `:108-113` — Chord registries, `registryReader`, conversation-owned `createTask`, `self.retryOn`.
- `38-signals.ts:21-46`, `:56-68`, `:74-84` — `defineSignal`, a task sleeping on a key, all five `signal()` results, parked `wake()`.
- `39-ask-a-person.ts:37-57`, `:86-101` — signal + deadline sleep, injected clock, `expired`, late answer `closed`.
- `40-tool-waits-for-webhook.ts:86-125`, `:166-208` — replay-safe tool, memoized idempotency key, park, `cancel`.
- `41-tool-polls.ts:45-52`, `:78-89` — time-only park with backoff, host alarm.
- `42-parallel-children.ts:48-57` — `executeTool(…, { wait: false })`, `{ kind: "wait", policy: "any" }`, `api.wake.ended`.
- `43-subagent-waits.ts:52-86` — the canonical subagent recipe parked on `SubmissionSettled`.
- `44-approval-gate.ts:41-64` — `beforeTool` gate keyed by arguments, memoized deadline, block on denial/expiry.
- `45-review-on-yield.ts:26-55` — `onYield` review task, `pi.live.run.yield.answer`, `YieldDecision`.
- `46-after-tools-terminate.ts:31-66` — `afterTools` task asking a person; steer vs `{ terminate: true }`.
- `47-fit-images.ts:82-93` — `createFitImagesExtension`, `fitImage`, `imageLimits`.
- Contract docs: `$D/README.md:214-262` (signals), `:395-441` (tools that park), `:786-818` (gates), `:819-882` (afterRun), `:853-880` (onYield/afterTools), `:885-931` (subagents), `:932-960` (child tasks); `spec.md` §5.5, §5.6, §5.7, §6, §7.2, §12.

## 3. Structure / flow

- **Host setup is the same as earlier examples:** `createRegistry()` + `install(...)`, `Harness.open(storage, { models, registry, now?, onWake? }, context)`, `harness.root(context, { agent })`, `root.submit(...)`. 40 and 41 inject `now` and `onWake` to run on a fake clock and observe when a process would be needed.
- **Three kinds of waiting.** A task commits `{ status: "sleeping", until?, signals?, checkpoint }` (38, 39, 46); a tool returns `{ kind: "sleep", … }` or `{ kind: "wait", on, policy }` and runs again with `api.wake`/`api.checkpoint` (40–43); a `beforeTool` hook returns `{ sleep: { signals?, until? } }` and the whole call phase reruns on wake (44). All three hold no invocation.
- **Signals are the only inbound edge.** `harness.signal(taskId, token, key, value, context)` and `tx.signal(...)` inside a commit; the receiver reads `task.state.wake` for why and `readSignal(token, key, ctx)` for what. `SubmissionSettled` is the built-in one, delivered by `notify`, which is how 43 parks a parent on a child conversation without polling.
- **Reading results.** A run's answer is an entry; `pi.live.run.yield.answer` (45), `pi.live.tools[].taskId` (40, 44), `pi.live.nestedTools` (42), `Submission.wait()` (33, 45, 46) and `harness.waitForTask()` (38, 39) are the projections each example uses.

## 4. Per-example findings

### 32 — `32-tests-after-edits.ts` (141 lines)

**(a) Demonstrates:** an `afterRun` hook that starts the project's tests after every run that edited files; the conversation stays busy until the task ends; a failed run admits a fix follow-up; input sent meanwhile waits.

**(b) API/pattern** (`32:82-92`, `32:53-68`):
```ts
afterRun: async (run, api, ctx) => {
	const range = { minEntryId: run.first, maxEntryId: run.last, order: "ascending" } as const;
	const { items } = await api.entries(range, 1000, undefined, ctx);
	const edited = items.some((entry) => {
		const message = entry.model?.[0];
		return ToolResultEntry.is(entry) && message?.role === "toolResult" && message.toolName === "edit";
	});
	return edited ? { tasks: [hookTask(RunTests, { attempt: ++attempts })] } : undefined;
},
```
```ts
const conversation = (await runtime.conversation(runtime.conversationId, ctx))!;
await runtime.commit(async (tx) => {
	if (!result.passed && task.input.attempt < 3) {
		await conversation.admit(tx, {
			type: "input",
			content: `The tests failed: ${result.output}. Fix it.`,
			whenBusy: "followUp",
			requestId: `fix-${task.input.attempt}`,
		});
	}
	await tx.appendEntry(runtime.conversationId, { kind: "app.tests", data: result });
	return { status: "terminal", outcome: { status: "completed", result: result.passed } };
}, ctx);
```

**(c) Invariants revealed:**
- The conversation handle is fetched **before** the commit; inside it, runtime reads would queue on the line the commit holds (`spec.md` §12, "Reads inside a commit").
- The admission precedes the commit's own table write (`tx.appendEntry`); document writes may come before or after it (`spec.md` §6). The admitted entry carries the task's `byTaskId`.
- `whenBusy: "followUp"` queues the fix behind the user's already-queued question, and both are placed when the run ends (`32:127-128`).
- `run.first`/`run.last` bound the run's own entries, so a compaction never hides the edit (`32:84`).
- Failing tests commit `{ status: "terminal", outcome: { status: "completed", result: false } }` (`32:67`). **Failure-as-evidence is an application convention**: the engine has no "check failed" outcome, and its `bash` tool answers a nonzero exit with an ordinary error result carrying an `exit_code` diagnostic (`$D/CHANGELOG.md:342`, 1.2.0).
- Each fix run gets a fresh turn budget, so the loop cap lives in the extension ("the extension caps the loop itself", `32:90`).

**(d) Spec anchors:** `spec.md` §8.3 (afterRun ordering: answer and input settlement first, tasks as the generation's children), §12 (commit reads, `byTaskId`).

### 33 — `33-turn-limit-and-continue.ts` (74 lines)

**(a) Demonstrates:** a per-conversation `maxTurns: 2` that ends a run `unanswered`; a continue that resumes on the round's results with a fresh budget; the failure surfaced through `pi.live.runFailure`.

**(b) API/pattern** (`33:40-59`):
```ts
const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" }, maxTurns: 2 } });
const first = await (await root.submit({ type: "input", content: "Do the four steps." }, context)).wait(context);
const failure = (await harness.snapshot(LiveDoc, root.id, context))?.runFailure;
const resumed = await root.submit({ type: "continue" }, context);
try {
	await root.submit({ type: "continue" }, context);
} catch (error) {
	if (!(error instanceof ConversationBusy)) throw error;
}
```

**(c) Invariants revealed:** `maxTurns` is stored on the conversation like its model and is inherited by children and forks (`$D/dist/harness/types.d.ts:513-516`). The run that reaches the limit settles `unanswered` with reason `turn_limit` (`$D/dist/harness/live.d.ts:93-95`). A continue is admitted only while the conversation is idle and **never queues**: a busy one throws `ConversationBusy` before any write (`spec.md` §6). There is no user message; the next run starts on the wrapped transcript. A successful continue clears `runFailure` (`33:57-59`), and a continue after an answer ends `nothing_to_answer` without a model request (`33:72-73`).

### 34 — `34-submit-in-commit.ts` (104 lines)

**(a) Demonstrates:** a visitor's message checked, admitted as a steer of the running turn, and recorded in the host's own document — one commit or none.

**(b) API/pattern** (`34:65-85`):
```ts
return await harness.commit(async (tx) => {
	const visitors = await tx.doc(Visitors, root.id);
	if (visitors.muted.includes(from)) return `${from} is muted`;
	// Before the commit's own table writes; document writes may come before or after.
	const id = await root.admit(tx, {
		type: "input",
		content: `${from}: ${text}`,
		whenBusy: "steer",
		whenIdle: "reject",
		requestId,
	});
	visitors.sent.push({ from, text });
	return `${from}'s message is submission ${id}`;
}, context);
```

**(c) Invariants revealed:**
- `root.admit(tx, draft)` — renamed from `submit(tx, draft)` in 1.6.1. The example's own header comment still says `submit(tx, draft)` (`34:2-3`) while the code calls `admit` (`34:71`); the installed typings carry the same stale wording in the `ReadAfterWrite` comment (`$D/dist/errors.d.ts:8-9`).
- Admission must precede the commit's first table write; a document read and a document write may flank it (`spec.md` §6, `:1995-2001`).
- `whenIdle: "reject"` throws `ConversationIdle` with no write when no run works (`34:79-82`); a busy conversation's `whenBusy: "steer"` joins the current run.
- The request ID is supplied per host action (`ana-1`, `ana-2`, `bob-1`), which is the dedupe key for a retried host request; the example does not exercise the duplicate path (`requestId` deduplicates within one conversation before any write, `spec.md` §6, `:3175-3176`).
- `checkpointWhen: () => false` keeps the host document out of the checkpoint machinery.

### 35 — `35-durable-on-the-store.ts` (108 lines)

**(a) Demonstrates:** a Harness living inside a Chord object, on the host's store, next to that object's own table: one commit queue, one id allocator, one export.

**(b) API/pattern** (`35:40-56`, `35:100-103`):
```ts
const notes = self.table(Notes);
const harness = self.open(
	async (open) => {
		const opened = await Harness.open(
			await StoreStorage.open(store, Chat.name, open),
			{ models: createModels(), registry: createRegistry() },
			open,
		);
		await opened.root(open);
		return opened;
	},
	(h, _reason, close) => h.close(close),
);
```
```ts
const storage = await StoreStorage.open(reopened, Chat.name, context);
const page = await storage.scanEntries({ conversationId: ROOT_CONVERSATION_ID }, 10, undefined, context);
```

**(c) Invariants revealed:** `StoreStorage.open(store: Store, owner: string, context: Context)` (`$D/dist/storage/store/storage.d.ts:25`); the `owner` is the object's type name, must match a lowercase `[a-z0-9@/._~-]` name, and a second claim of the same name is refused `invalid/args`. `close` leaves the store open — the app owns it. Durable's tables and the object's own table share the store's commit queue (one `seq` per batch) and allocator, so one export carries both (`35:88-95` prints the parts by owner and kind). Reopening the store and re-claiming the same owner reads the entries back (`35:100-103`).

### 36 — `36-durable-views.ts` (91 lines)

**(a) Demonstrates:** Durable's views as Chord sources: a follower object watches one frame per Durable commit.

**(b) API/pattern** (`36:53-61`):
```ts
const view = self.follow((observer, ctx) =>
	harness.value.observeConversation(ROOT_CONVERSATION_ID, observer, ctx, { min: 50 }),
);
const graph = self.follow((observer, ctx) => harness.value.observeTaskGraph(observer, ctx));
const summary = self.derive([view, graph], ([v, g]) => ({
	kinds: v.entries.map((entry) => entry.kind),
	tasks: Object.keys(g.tasks).length,
}));
```

**(c) Invariants revealed:** `self.follow` is Chord's, not Durable's; it adapts `Harness.observeConversation(id, observer, ctx, window?)` and `Harness.observeTaskGraph(observer, ctx)` (`$D/dist/harness/types.d.ts:972-980`), whose `advance` runs synchronously inside Storage's `adopt` (or before storage for a deferred commit) and must only record the call. Because Durable adopts inside the store's commit step, a derive over two views of one commit computes once and a watcher sees one frame with that commit's ops (`36:74-78`). Closing the host detaches the observers.

### 37 — `37-harness-registry.ts` (172 lines)

**(a) Demonstrates:** extensions contributed through a Chord registry into Durable's registry snapshot (`registryReader`), and a second object following the Harness's view, moving to the next Harness when a Session closes.

**(b) API/pattern** (`37:76-96`, `37:108-113`):
```ts
const opened = await Harness.open(
	await StoreStorage.open(store, Core.name, open),
	{ models: createModels(), registry: registryReader(extensions, open) },
	open,
);
```
```ts
const id = await root!.commit(
	(tx) => tx.createTask(Greet, undefined, { ownership: { kind: "conversation" } }),
	ctx,
);
```
```ts
self.retryOn(harness);
const view = self.follow(async (observer, ctx) =>
	harness.value?.observeConversation(ROOT_CONVERSATION_ID, observer, ctx),
);
```

**(c) Invariants revealed:** `registryReader(value: RegistryValue<RegistrySnapshot<Tool>>, context)` (`$D/dist/harness/registry-reader.d.ts:10`) reads the last good composition and keeps serving it while `compose` fails. A composed snapshot is read **at use** — `extensions.value.task(Greet.definition.name)` (`37:92`) — so an extension installed after open is seen. Two plugins contributing one task name is a registry conflict Durable refuses; the first by plugin name wins and the other is reported (`37:136-141`). Every task still names an owner: `{ kind: "conversation" }` here (`$D/dist/types.d.ts:391-405`).

### 38 — `38-signals.ts` (83 lines)

**(a) Demonstrates:** `defineSignal`, a task that sleeps on a key, every `signal()` result, and an early value waking the sleep at once.

**(b) API/pattern** (`38:21-46`, trimmed):
```ts
const Greeting = defineSignal({ name: "example.greeting", version: 1, schema: obj({ text: str() }) });

const Greeter = defineTask<null, { phase: "work" } | { phase: "greeted" }, string>({
	name: "example.greeter",
	version: 1,
	initial: () => ({ phase: "work" }),
	phases: {
		work: (_task, runtime, ctx) =>
			runtime.commit(
				() => ({ status: "sleeping", checkpoint: { phase: "greeted" }, signals: [Greeting.key("hello")] }),
				ctx,
			),
		greeted: async (task, runtime, ctx) => {
			const wake = task.state.wake; // { reason: "signal", signal, key }
			const state = await runtime.readSignal(Greeting, "hello", ctx); // { kind: "value", value } | { kind: "expired" } | undefined
			const text = state?.kind === "value" ? state.value.text : "(none)";
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: text } }), ctx);
		},
	},
	abort: (_task, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});
```

**(c) Invariants revealed** (`38:56-68`, `38:74-84`):
- `defineSignal({ name, version, schema })` returns a token; `token.key(key)` is the wait, and a key names **one** wait (`$D/dist/signals.d.ts:11-33`).
- Delivery results, in the example's order: `delivered` before the task ever ran (kept and it wakes at once), `duplicate` for a retried key, `invalid` for a schema miss, `not_found` for an unknown task, `closed` after the task ended.
- A sleep on signals only leaves `harness.wake()` `active: false` with **no `at`**, so a host can hibernate until a delivery comes (`38:74-81`).
- `harness.signal()` also enables scheduling; a host arms its recovery wakeup first (`$D/dist/harness/types.d.ts:951-956`).

### 39 — `39-ask-a-person.ts` (105 lines)

**(a) Demonstrates:** a task asking a person, sleeping on the answer with a four-hour deadline; the first question answered, the second expired, its late answer refused.

**(b) API/pattern** (`39:37-57`, `39:86-101`):
```ts
inbox.set(runtime.taskId, task.input.question);
await runtime.commit(
	() => ({
		status: "sleeping",
		signals: [Answer.key("answer")],
		until: runtime.now() + 4 * HOUR,
		checkpoint: { phase: "answered" },
	}),
	ctx,
);
```

**(c) Invariants revealed:** `{ signals, until }` ends at whichever comes first; the wake reason is `signal` or `expired` (`spec.md` §5.6). The clock is injected (`now: () => clock`, `39:74-79`) so the deadline passes without waiting. While asleep, `wake()` reports `active: false` with `at` = deadline (`39:89`); the host moves its clock there and calls `resume()` (`39:97`). `readSignal` then returns `{ kind: "expired" }`, and a late delivery answers `closed` (`39:99-101`) because the deadline marked the key expired. **The host keeps the question**: "Durable stores no description of what a sleep waits for, only its keys and deadline" (`39:26-28`), so the inbox map is host state.

### 40 — `40-tool-waits-for-webhook.ts` (210 lines)

**(a) Demonstrates:** a CI tool that parks on its webhook's signal: a crash before the park replays safely (memoized idempotency key → one build), Stop while parked runs `cancel`.

**(b) API/pattern** (`40:86-125`, trimmed):
```ts
const runCi = defineTool<typeof CiParameters, { buildId: string }, { buildId: string }>({
	name: "run_ci",
	parameters: CiParameters,
	replay: "safe",
	async execute({ ref }, api, ctx) {
		const state = await api.readSignal(CiResult, "done", ctx);
		if (state?.kind === "value") {
			const { status, logUrl } = state.value;
			return { output: [{ type: "text", text: `CI ${status}: ${logUrl}` }], isError: status !== "passed" };
		}
		if (state !== undefined) {
			return {
				output: [{ type: "text", text: `CI build ${api.checkpoint?.buildId} never reported` }],
				isError: true,
			};
		}
		// The tool's own idempotency key, stable across reruns: memos are first-writer-wins.
		const runId = await api.memo("ci.run", crypto.randomUUID(), ctx);
		// Register before triggering, so a fast webhook already finds this task.
		await webhooks.expect(runId, api.taskId, CiResult, "done", ctx);
		const build = await ci.trigger({ ref, idempotencyKey: runId });
		await api.details({ buildId: build.id }, ctx);
		return {
			kind: "sleep",
			checkpoint: { buildId: build.id },
			signals: [CiResult.key("done")],
			until: api.now() + 2 * HOUR,
		};
	},
	async cancel(_args, api, ctx) {
		if (api.checkpoint !== undefined) await ci.cancel(api.checkpoint.buildId);
		else await ci.cancelByKey((await api.memo<string>("ci.run", ctx))!);
	},
});
```

**(c) Invariants revealed:** `execute()` returns `ToolExecutionResult | ToolPark`; a park is `{ kind: "sleep", checkpoint?, until?, signals? }` or `{ kind: "wait", on, policy, checkpoint? }` (`$D/dist/harness/types.d.ts:203-215`). The webhook registration happens **before** the effect so a fast delivery already finds the task (`40:102-104`). A crash between trigger and park reruns the replay-safe call, which finds the same build by its memo, and the CI service dedupes by the same key — "builds after the first attempt: build-1", "after the rerun: build-1" (`40:169-185`). Parked, `wake()` has only `at` (`40:187-192`); delivery answers `delivered` then `duplicate` (`40:196-198`). `cancel` uses `api.checkpoint` when a park was stored and the memo key otherwise (`40:118-124`). Aborting while parked cancels the build and ends the call aborted (`40:204-208`).

### 41 — `41-tool-polls.ts` (95 lines)

**(a) Demonstrates:** a tool polling a slow job by parking on time with exponential backoff, keeping its poll count in the checkpoint; the host sees only the next deadline.

**(b) API/pattern** (`41:45-52`):
```ts
const id = api.checkpoint?.id ?? (await jobs.start(name, await api.memo("job.key", crypto.randomUUID(), ctx)));
const status = await jobs.status(id);
const polls = (api.checkpoint?.polls ?? 0) + 1;
if (status === "done") return { output: [{ type: "text", text: `${id} done after ${polls} polls` }] };
const delayMs = Math.min((api.checkpoint?.delayMs ?? 500) * 2, 60_000);
return { kind: "sleep", checkpoint: { id, polls, delayMs }, until: api.now() + delayMs };
```

**(c) Invariants revealed:** a time-only park needs no signals; `api.checkpoint` is the previous park's `checkpoint` and `api.wake.reason` is `time`. The host loop reads `harness.wake()` and, when `active` is false and `at` is set, moves the clock there and calls `resume()` (`41:80-89`). `durationMs` on the result spans from the call's first run to its result, parks included.

### 42 — `42-parallel-children.ts` (104 lines)

**(a) Demonstrates:** two nested calls started without waiting, the parent parked with `policy: "any"`, and results collected by key across wakes.

**(b) API/pattern** (`42:48-57`):
```ts
const a = await api.executeTool("research", { topic: x }, ctx, { key: "a", wait: false });
const b = await api.executeTool("research", { topic: y }, ctx, { key: "b", wait: false });
const done = new Set(api.checkpoint?.done ?? []);
if (api.wake?.reason === "tasks") for (const id of api.wake.ended) done.add(id);
const open = [a, b].filter((call) => !done.has(call.taskId));
if (open.length > 0)
	return { kind: "wait", checkpoint: { done: [...done] }, on: open.map((call) => call.taskId), policy: "any" };
const [ra, rb] = await Promise.all([a.result(ctx), b.result(ctx)]);
```

**(c) Invariants revealed:** `executeTool(..., { wait: false })` returns `{ taskId, result(context) }` at once (`$D/dist/harness/types.d.ts:325-337`). A park's `on` must name tasks the call's task owns; `any` resumes at the first terminal one and `api.wake.ended` lists it (`WakeReason` `{ reason: "tasks", ended }`, `$D/dist/types.d.ts:371-387`). Keys survive wakes: after a wake a nested call needs an explicit key. Awaiting `executeTool()` normally would hold the caller's invocation while the nested call parks — that is why 42 parks instead (`$D/README.md:431`). The parent slot shows `waiting`, the children `sleeping` in `pi.live.nestedTools`.

### 43 — `43-subagent-waits.ts` (126 lines)

**(a) Demonstrates:** the canonical subagent recipe — the parent tool parks on the child's `SubmissionSettled` while the child itself parks on a person, so every task is parked while the human thinks.

**(b) API/pattern** (`43:52-86`, trimmed):
```ts
async execute({ task }, api, ctx) {
	const state = await api.readSignal(SubmissionSettled, "answered", ctx);
	if (state?.kind === "value") {
		const settled = state.value;
		if (settled.status !== "done" || settled.type === "write")
			return { output: [{ type: "text", text: `Subagent ended: ${settled.status}` }], isError: true };
		const answer = await api.commit((tx) => tx.entry(settled.answer), ctx);
		const message = answer?.model?.[0] as AssistantMessage;
		return { output: message.content.filter((part) => part.type === "text") };
	}
	const extensions = (await api.agent(ctx)).extensions.filter((extension) => extension.name !== Subagent.name);
	const child = await api.commit(async (tx) => {
		const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0];
		if (existing !== undefined) return existing.id;
		const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
		await configure(tx, created.id, { extensions });
		return created.id;
	}, ctx);
	const handle = (await api.conversation(child, ctx))!;
	// The request ID makes a rerun find the same submission; `notify` signals this call when it settles.
	await handle.submit(
		{
			type: "input",
			content: task,
			requestId: `subagent:${api.taskId}`,
			notify: { taskId: api.taskId, key: "answered" },
		},
		ctx,
	);
	return { kind: "sleep", signals: [SubmissionSettled.key("answered")] };
}
```

**(c) Invariants revealed:** the tool is `replay: "safe"`, so a rerun finds the same child (`scanConversations({ ownerTaskId })`) and the same submission (`requestId`). The child's agent is the parent's minus this extension, computed **before** the commit (`api.agent` reads outside it) — the recursion guard. `notify: { taskId, key }` delivers the built-in `SubmissionSettled` signal, whose value is the record `wait()` would resolve to, in the settling commit (`$D/dist/types.d.ts:493-499`). On wake, the answer is read as an entry by ID in a write-free commit, then filtered for `AssistantMessage` text parts. `wake()` is inactive while parent and child both park (`43:113-118`).

### 44 — `44-approval-gate.ts` (146 lines)

**(a) Demonstrates:** a `beforeTool` gate parking a risky `bash` call until a person approves, keyed by the arguments, with a deadline fixed at the first pass; a second gate (`quiet-hours`, installed first, `44:98`) asked again on every wake; denial and expiry as blocks.

**(b) API/pattern** (`44:41-64`, trimmed):
```ts
const canonicalDigest = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

hook(ToolTask, {
	beforeTool: async (call, api, ctx) => {
		if (call.name !== "bash" || !isRisky(call.arguments)) return undefined;
		const key = canonicalDigest(call.arguments); // other arguments, another question
		const state = await api.readSignal(Approval, key, ctx);
		// One deadline per question, fixed at the first pass: later passes (wakes, registry changes) keep it.
		const until = await api.memo(`approvals.until.${key}`, api.now() + DAY, ctx);
		if (state === undefined) {
			questions.set(key, { taskId: api.taskId, command: String(call.arguments.command) });
			return { sleep: { signals: [Approval.key(key)], until } };
		}
		questions.delete(key);
		if (state.kind === "expired") return { block: "No approval within a day" };
		return state.value.allow ? undefined : { block: "Not approved" };
	},
}),
```

**(c) Invariants revealed:**
- A `beforeTool` sleep commits the tool task `sleeping` at checkpoint `{ phase: "call" }`; every wake and **every registry publication** runs the whole phase again, so the gate re-reads its key and passes, blocks, or sleeps on a new key (`spec.md` §7.2).
- The deadline is memoized (`api.memo`) because a rerun would otherwise compute a new one — the gate "fixes it once" and later passes keep it (`spec.md` §7.2, `$D/README.md:815`). The second gate (`quiet-hours`) has no state, so it is simply asked again and counted per wake (`44:70-77`, `44:130`).
- The key is a digest of `call.arguments`, so changed arguments need a fresh approval. `canonicalDigest` here is the **example's own helper** (base64url of `JSON.stringify`, and its comment admits key sorting is left out); it is not a Durable export.
- The `questions` map (`44:43-45`) is host UI state — Durable stores only the key and the deadline; the answer arrives via `harness.signal(question.taskId, Approval, key, { allow }, ctx)`.
- Denial and expiry return `{ block }`, and the call completes as blocked (`44:60-61`).
- **Footgun:** an approval binds only to the arguments the gate saw; a later `beforeTool` that rewrites them can run a call nobody approved (`spec.md` §7.2, §12).

### 45 — `45-review-on-yield.ts` (107 lines)

**(a) Demonstrates:** an `onYield` hook asking a review task whether an answer stands; a `{ continue }` sends the agent back in the same run; a queued user message wins over the continuation.

**(b) API/pattern** (`45:36-42`, `45:54`):
```ts
const live = await runtime.snapshot(LiveDoc, runtime.conversationId, ctx);
const entry = await runtime.entry(live!.run!.yield!.answer, ctx);
const decision: YieldDecision = text.length < 20 ? { continue: "Too short: explain your reasoning." } : {};
```
```ts
hooks: [hook(GenerationTask, { onYield: async () => ({ kind: "tasks", tasks: [hookTask(Review, null)] }) })],
```

**(c) Invariants revealed:** the answer is in the transcript but the run's inputs stay open, so `Submission.wait()` sees only a reviewed answer (`45:88-90`, `:97-100` for a follow-up that wins over the continuation). The hook result is tagged (`{ kind: "tasks" }`, 1.6.1); the **task's** `YieldDecision` is untagged `{ continue? }`. The first task in creation order that completes with a valid `{ continue }` continues the run unless a user message or reset was queued meanwhile (`spec.md` §8.3, `$D/README.md:872`). OnYield tasks may sleep on a signal, so a review can wait for a person while the Session holds no process.

### 46 — `46-after-tools-terminate.ts` (105 lines)

**(a) Demonstrates:** an `afterTools` hook asking a person after every tool round whether to go on; "go on" admits a steer, "stop" ends the run.

**(b) API/pattern** (`46:39-53`, `46:78`):
```ts
() => ({ status: "sleeping", checkpoint: { phase: "answered" }, signals: [Choice.key("choice")] }),
```
```ts
await runtime.commit(async (tx) => {
	if (choice === "stop")
		return { status: "terminal", outcome: { status: "completed", result: { terminate: true } } };
	// A steer in the task's terminal commit: the round's boundary places it before the next request.
	await handle.admit(tx, { type: "input", content: "The person says: go on.", whenBusy: "steer" });
	return { status: "terminal", outcome: { status: "completed", result: null } };
}, ctx);
```

**(c) Invariants revealed:** `afterTools` tasks run before the round ends and keep the run alive while they sleep (`spec.md` §8.3). The decision is `AfterToolsDecision` — `{ terminate: true }` ends the run as a round whose calls all asked to terminate (`$D/dist/harness/types.d.ts:1082-1085`); any other non-null result is reported and ignored. A steer admitted in the task's **terminal** commit is placed by the round's boundary before the next request, which is how "go on" continues the work.

### 47 — `47-fit-images.ts` (110 lines)

**(a) Demonstrates:** images fitted to the model's limits before they are stored — a host-fitted attachment with `fitImage`, a tool's screenshot with the `fit-images` extension — so the transcript and the provider prompt cache never change later.

**(b) API/pattern** (`47:82`, `47:89-93`):
```ts
registry.install(createFitImagesExtension(images));
```
```ts
const photo = await fitImage(greyPng(4000, 3000), "image/png", imageLimits(model), images);
if (photo.kind === "omitted") throw new Error(photo.note);
const text = ["Compare this photo with the screen.", ...photo.notes].join("\n");
await root.submit({ type: "input", content: [{ type: "text", text }, photo.image] }, context);
```

**(c) Invariants revealed:** `createFitImagesExtension(processor)` is an `afterTool` hook over every result the model gets, added by an extension (`$D/dist/images/fit.d.ts:35-40`); nested calls' results are left alone. `imageLimits(model)` reads `inputLimits.images.resize` with defaults of 2000×2000 and 4.5 MiB base64 (`$D/dist/tools/image-processor.d.ts:4-13`). A result is `{ kind: "fitted", image, notes }` or `{ kind: "omitted", note }`; every image is decoded, and one that cannot be prepared is left out with a note rather than poisoning later requests.

## 5. Verified engine constraints (spec + examples)

**(a) `failFast` requires ownership — and 32–47 never demonstrate it.** The spec is explicit: "`on` may name any tasks, including already terminal ones; tasks the waiting task does not own, whose `owner` is not the waiting task, require `allSettled` or `any`" (`spec.md` §5.5). `$D/README.md:953` repeats it for `on` across tasks, and `$D/dist/types.d.ts:371` gives the three policies without the ownership hint. The child-task examples that use `policy: "failFast"` are 23-child-tasks (v1.8.0) / 24 (v1.0.0 file 04), not the 32–47 wave.

**(b) A child task always lives in its owner's conversation; only conversations cross conversation boundaries.** `spec.md` §5.5: "A child task always lives in its owner's conversation; only owned conversations cross conversation boundaries." `$D/CHANGELOG.md:72` repeats it as the reason an ownership walk starts at the conversation. It is enforced, not just described: a child task whose explicit `conversationId` differs from its owner's conversation is rejected at creation (`spec.md` §5.1, `:1530-1532`). `TaskOptions.conversationId` is therefore documented only for conversation-owned tasks created by a Session commit not bound to a conversation (`$D/dist/types.d.ts:398-402`). Hence a check that must run inside a phase workspace is a **conversation-owned** task with an explicit `conversationId` (so `runtime.env()` resolves that phase's environment), **not** a task-owned child pointed at a foreign conversation, which the engine refuses. This is the spec basis for espec's conversation-owned checks.

**(c) "Failure as evidence" is an application convention, not engine semantics.** Example 32 commits a failing test run as `{ status: "completed", result: false }` and lets the caller interpret `false` (`32:67`). Nothing in `$D/dist/types.d.ts` (`TaskOutcome`) or `$D/dist/signals.d.ts` has a failed-check variant; a nonzero process exit is an ordinary tool error result with an `exit_code` diagnostic (`$D/CHANGELOG.md:342`). Any verification verdict is the workflow's own vocabulary.

**(d) `tx.signal` (like `admit`) comes before the commit's first table write.** `Tx.signal` "reads the task, so it throws `ReadAfterWrite` after the commit's first table write" (`$D/dist/types.d.ts:990-996`); `spec.md` §5.7 and §6 say the same for signals and admissions, and §4.2 for any table read after a table write. The result is provisional until the commit is stored.

**(e) Hooks rerun with the phase, on every wake and after a crash.** A `beforeTool` sleep parks the call before intent, and "every wake, and every registry change, runs the whole `call` phase again" (`$D/dist/harness/types.d.ts:1100-1106`, `spec.md` §7.2). Consequences seen in the examples: side effects must be idempotent by a key derived from the task (40's `ci.run` memo, 44's `approvals.until.<key>` memo), and a gate's deadline must be memoized or a wake would slide it. `spec.md` §12 states it as a footgun: "`beforeTool` runs again on every wake before intent and on registry changes, so its side effects are idempotent, its deadlines are memoized, and an approval binds to the arguments it saw."

**(f) Signals are unauthenticated.** "Nothing checks who sends a signal: authenticate senders in your host" (`$D/README.md:256`); `harness.signal()` "checks nothing about the caller: authenticating the sender is the host's job" (`spec.md` §2.2). `not_found`, `duplicate`, and `closed` are the only answers a sender gets, so a host must decide who may deliver under a given key before it calls.

## 6. Where 07 maps onto espec

- **RedTask/GreenTask wait** ↔ example 43: a phase's outcome arrives as a settled submission, delivered to the waiting task as `SubmissionSettled`, so the waiting phase holds no process. `notify` + `requestId` are what make the wait idempotent across restarts.
- **Signal gates** ↔ examples 38/39: a gate is a task sleeping on `token.key(gateId)` with an optional `until`; `wake()` reports inactive while it sleeps, the deadline is the only scheduled wakeup, and expiry is a distinct state (`{ kind: "expired" }`), not a missing value.
- **Checks sandwich** ↔ example 40: intent (register the effect key) → effect → durable park, with the idempotency key memoized before the effect and `cancel` reading `checkpoint` or the memo.
- **D6 failure-as-evidence** ↔ example 32: a failing check is a completed task carrying a `false` verdict plus a dry record, and the supervisor decides what that means.
- **`beforeTool` boundary** ↔ example 44: tool-call arguments are the approval identity; the deadline is memoized; the human answer arrives as a signal from the host, never as prose in the conversation.
