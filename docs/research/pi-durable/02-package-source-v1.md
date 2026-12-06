# Research: pi-durable package sources and docs (v1.0.0)

Provenance: read-only recon of /Users/aleksrdvn/Projects/durable-code-agent/packages/durable (pinned at tag v1.0.0).

## Summary

`pi-durable` v1.0.0 is a single-process durable runtime: one serialized Session mutation line commits records and Chord-tracked JSON documents atomically; all model/tool/human effects run outside that line and report back through commits. The public DSL is `defineTask`, `defineDoc`/`defineDocFamily`, `defineExtension`/`section`/`hook`/`wrapTool`/`wrapSection`, `defineTool`, `createRegistry`, `Harness.open`, and conversation/task/submission/watch handles. There is no symbol named `thread` and no tool field named `reply`; the user-facing equivalents are `Conversation.watch()` and tool `replay: "safe" | "unsafe"`. Hooks, extensions, tools, and task code are process-local; only names, entries, task records, submissions, and documents are durable. The normative design spec is `docs/spec.md`; where it disagrees with `src/`, the source below is v1.0.0 behavior.

Paths below are relative to `packages/durable/`.

## Key files

- `README.md:78` concepts; `README.md:101` persist/resume; `README.md:124` extensions; `README.md:145` tools; `README.md:178` prompt; `README.md:188` agent; `README.md:247` registry reload; `README.md:259` watches; `README.md:289` inbox; `README.md:308` reset; `README.md:319` compaction; `README.md:367` hooks; `README.md:388` forks; `README.md:397` owned subagents; `README.md:444` child tasks.
- `docs/spec.md:46` invariants; `docs/spec.md:289` Harness surface; `docs/spec.md:921` docs; `docs/spec.md:1568` tasks; `docs/spec.md:2120` submissions/inbox; `docs/spec.md:2251` extensions/hooks/tools/prompt; `docs/spec.md:3586` compaction; `docs/spec.md:3747` observation; `docs/spec.md:4450` footguns.
- `docs/architecture.md:1` runtime layers, commit pipeline, recovery model.
- `docs/pico-v5-chord-usage.md:1` doc-state/service/facet usage; `docs/pico-v5-handoff.md:1` implementation milestones/design decisions.
- `CHANGELOG.md:1` only `1.0.0`: initial release.
- `src/types.ts:170` `TaskRuntime`; `src/types.ts:235` `TaskDefinition`; `src/types.ts:451` TaskOutcome; `src/types.ts:488` TaskState; `src/types.ts:746` `Tx`; `src/types.ts:901` `Session`.
- `src/tasks.ts:4` `defineTask`; `src/documents.ts:39` `defineDoc`; `src/documents.ts:60` `defineDocFamily`.
- `src/harness/types.ts:104` conversation abort; `src/harness/types.ts:166` `ToolExecutionApi`; `src/harness/types.ts:201` `ToolRegistration`; `src/harness/types.ts:228` prompt input; `src/harness/types.ts:257` `Extension`; `src/harness/types.ts:423` `HarnessOptions`; `src/harness/types.ts:490` `Conversation`; `src/harness/types.ts:544` `Harness`; `src/harness/types.ts:589` hook APIs.
- `src/harness/define.ts:6` DSL identity helpers; `src/harness/registry.ts:10` built-ins and registry.
- `src/harness/harness.ts:82` conversation handle implementation; `src/harness/harness.ts:164` Harness implementation; `src/harness/harness.ts:408` `Harness.open`.
- `src/harness/scheduler.ts:235` open reconciliation; `src/harness/scheduler.ts:703` reservation; `src/harness/scheduler.ts:984` checkpoint commit; `src/harness/scheduler.ts:1052` runtime/hook dispatch.
- `src/harness/submissions.ts:148` admission; `src/harness/inbox.ts:46` boundaries; `src/harness/tool.ts:50` tool task; `src/harness/generation.ts:115` generation task; `src/harness/compaction.ts:102` compaction task.
- `src/harness/view.ts:25` `ConversationView`; `src/harness/events.ts:140` `watchEvents`; `src/session/observation.ts:155` bounded watches.
- `src/session/forks.ts:19` fork document copy policy.

## Structure / flow

```text
host → Conversation.submit() / commit() / configure() / watch()
     → SessionImpl.commitWith() (one serialized mutation line)
     → Tx: table reads → entries/tasks/submissions + Chord document drafts
     → storage.commit() atomic batch → adopt immutable revisions → publish

commit publication → scheduler live mirror → reserve tasks off-line
                 → task phase handler: commit intent → external effect → commit outcome
                 → conversation view / task graph / watchEvents projections

generation task → pi.system entries → model request → pi.assistant
               → owns pi.tool tasks, waits with TaskState "waiting"
               → tool results → post-tools boundary → next generation or run end
```

Every async public call takes a Chord `Context`. `BACKGROUND_CONTEXT` never cancels; cancelling a `wait()` cancels only that wait, not the durable work. External effects must never run inside a commit callback (`docs/spec.md:1521`).

---

## 1. `defineTask`

Exact source shape (`src/tasks.ts:4`, `src/types.ts:235`):

```ts
export function defineTask<I, S extends { phase: string }, R, H extends object = object>(
	definition: TaskDefinition<I, S, R, H>,
): Task<I, S, R, H>;

export type TaskDefinition<I, S extends { phase: string }, R, H extends object> = {
	readonly name: string;                 // persisted TaskRecord.kind
	readonly version: number;              // positive definition version
	initial(input: I): S;                  // first durable checkpoint
	readonly phases: {
		readonly [P in S["phase"]]: PhaseHandler<I, Extract<S, { phase: P }>, S, R, H>;
	};
	abort(task: RunningTask<I, S, R>, runtime: TaskRuntime<I, S, R, H>, context: Context): Promise<void>;
	migrate?(
		input: JsonValue,
		checkpoint: JsonValue,
		fromVersion: number,
	): { input: I; checkpoint: S };
	readonly hooks?: H;
};

export interface Task<I, S extends { phase: string }, R, H extends object> {
	readonly definition: TaskDefinition<I, S, R, H>;
}
```

`defineTask()` is an identity wrapper: it returns `{ definition }` and validates nothing (`src/tasks.ts:1-9`). Installation is via `defineExtension({ tasks: [MyTask] })`; built-ins are always present and cannot be replaced (`src/harness/registry.ts:10`).

### Phase handler and runtime

```ts
type PhaseHandler<I, P, S, R, H extends object> = (
	task: RunningTask<I, P, R>,
	runtime: TaskRuntime<I, S, R, H>,
	context: Context,
) => Promise<void>;
```

`src/types.ts:170` (comments condensed):

```ts
interface TaskRuntime<I, S, R, H extends object> extends DocumentObserver, DocumentReader {
	readonly taskId: TaskId<R>;
	readonly conversationId: ConversationId;
	readonly signal: AbortSignal;
	readonly registry: RegistrySnapshot;       // phase snapshot
	agent(context: Context): Promise<Agent>;   // resolved at most once per phase
	readonly settings: Settings;
	readonly models: Models;
	requestSessionId(purpose: "generation" | "compaction"): string | undefined;
	env(context: Context): Promise<ExecutionEnv | undefined>;
	readonly hooks: HookRunner<H>;

	commit(
		change: (
			tx: Tx,
			current: RunningTask<I, S, R>,
		) => NextTaskState<S, R> | undefined | Promise<NextTaskState<S, R> | undefined>,
		context: Context,
	): Promise<void>;

	memo<T extends JsonValue>(name: string, context: Context): Promise<T | undefined>;
	memo<T extends JsonValue>(name: string, candidate: T, context: Context): Promise<T>;
	getTask<T>(id: TaskId<T>, context: Context): Promise<TaskRecord<JsonValue, JsonValue, T> | undefined>;
	waitForTask<T>(id: TaskId<T>, context: Context): Promise<SettledTask<T>>;
	outcomes<T>(ids: readonly TaskId<T>[], context: Context): Promise<TaskOutcome<T>[]>;
	conversation(id: ConversationId, context: Context): Promise<ConversationHandle | undefined>;
	entry(id: EntryId, context: Context): Promise<EntryRecord | undefined>;
	entry<D extends JsonValue>(token: Entry<D>, id: EntryId, context: Context): Promise<TypedEntry<D> | undefined>;
	context(conversationId: ConversationId, context: Context, at?: EntryId): Promise<ContextView>;
	now(): number;
	report(error: unknown): void;
	sleep(until: number, context: Context): Promise<void>;
}
```

`hooks.each()` resolves selected extensions' handlers for the task name from the phase agent; ordinary handler throws are reported through `onReport` and iteration continues unless the invocation signal is aborted (`src/harness/scheduler.ts:1063-1080`).

### States, outcomes, options

```ts
// src/types.ts:451
export type TaskOutcome<R> =
	| { readonly status: "completed"; readonly result: R; ... }
	| { readonly status: "failed"; readonly error: TaskOutcomeError; readonly result?: R; ... }
	| { readonly status: "aborted"; readonly reason?: string; readonly result?: R; ... }
	| { readonly status: "orphaned"; readonly reason: string; ... }
	| { readonly status: "faulted"; readonly error: TaskOutcomeError; ... };

// src/types.ts:488
export type TaskState<S, R> =
	| { status: "pending"; checkpoint: S }
	| { status: "running"; checkpoint: S }
	| { status: "waiting"; checkpoint: S; on: readonly TaskId[]; policy: JoinPolicy }
	| { status: "completing"; outcome: TaskOutcome<R> }
	| { status: "terminal"; outcome: TaskOutcome<R> };

// src/types.ts:272
export type TaskOptions = {
	readonly ownership: { kind: "conversation" } | { kind: "task"; taskId: TaskId };
	readonly conversationId?: ConversationId;
	readonly background?: boolean;   // conversation-owned tasks only
};
```

- `NextTaskState = Extract<TaskState, {status: "running" | "waiting" | "terminal"}>`; a phase cannot return `pending` (`src/types.ts:127-129`).
- `failed` is an expected domain failure; `faulted` is a runtime contract failure (uncaught throw, no durable progress, rejected step); `orphaned` means aborting a task whose definition/migration cannot run; `aborted` means its abort handler ran (`docs/spec.md:1843-1868`, `src/harness/scheduler.ts:445`).
- `completing`: outcome decided, but ordinary owned work below is still live; no further code runs, and terminal settlement waits for owned work to drain (`docs/spec.md:2031-2119`, `src/harness/scheduler.ts:984-1006`).
- Terminal records retain the outcome and drop checkpoint/memos; task-scoped documents retire atomically (`src/harness/scheduler.ts:1296`).

### Checkpointing/commit semantics

The durable checkpoint is a **complete replacement**, not a patch. A phase must commit a changed checkpoint or terminal outcome through `runtime.commit()`; returning with an unchanged checkpoint faults the task (`src/harness/scheduler.ts:930-936`). `runtime.commit()` rechecks the live record on the Session line and rejects after invocation end, on close, when terminal/completing/waiting, or when a run-mode task has an abort mark (`src/harness/scheduler.ts:1130-1153`). The returned state is written atomically with entries, documents, and child tasks created in the same callback (`src/harness/scheduler.ts:984-1006`).

Effect sandwich (`docs/architecture.md:34`, `docs/spec.md:1825`):

```text
commit intent phase → perform external effect → commit outcome/next phase
```

A crash after the effect but before the outcome means the effect may have happened; the resumed task must retry idempotently, poll a durable handle, or record interruption.

### Child tasks — no `runtime.child()`

There is no `runtime.child()` in v1. Child creation is a transaction write through `runtime.commit()` or tool `api.createTask()`:

```ts
type CheckoutState = { phase: "pay" } | { phase: "decide"; payments: TaskId<PaymentResult>[] };

const Checkout = defineTask<{ cards: string[] }, CheckoutState, string>({
	name: "example.checkout", version: 1,
	initial: () => ({ phase: "pay" }),
	phases: {
		pay: async (task, runtime, ctx) => {
			await runtime.commit(async (tx) => {
				const payments: TaskId<PaymentResult>[] = [];
				for (const card of task.input.cards) {
					payments.push(
						await tx.createTask(Payment, { card }, {
							ownership: { kind: "task", taskId: task.id },
						}),
					);
				}
				return { status: "waiting", checkpoint: { phase: "decide", payments }, on: payments, policy: "failFast" };
			}, ctx);
		},
		decide: async (task, runtime, ctx) => {
			const outcomes = await runtime.outcomes(task.state.checkpoint.payments, ctx);
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: "paid" } }), ctx);
		},
	},
	abort: async (_task, runtime, ctx) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});
```

`waiting` parks without an invocation until every task in `on` is terminal. `allSettled` may wait on any tasks; `failFast` only tasks the waiter owns, and the first non-`completed` outcome aborts the other live tasks in `on` in the next reconcile commit (`docs/spec.md:2031-2119`, `src/harness/scheduler.ts:445-480`). `on` cannot name the task itself, a missing task, or an owner in its parent chain (`src/harness/scheduler.ts:1009-1035`).

### What is journaled and when

- All task transitions are committed on the Session line: reservation (`running`), each checkpoint replacement, waits, terminal/completing outcomes, fault/handover writes, abort marks (`docs/spec.md:1568-1824`, `src/harness/scheduler.ts:703`).
- `memo(name, candidate)` is one gated commit, first writer wins; memos live in the task record while live and are dropped on terminal (`src/harness/scheduler.ts:1095-1112`).
- Entries, task creates, document drafts, and submission settlement in one `runtime.commit()` are one atomic batch.
- Hooks run off-line and may rerun after a crash before the consuming commit; only their effects that the task commits (arguments, memos, decisions, outcome) are durable (`docs/spec.md:2509-2630`).
- Generation partials commit at most every 100 ms (`src/harness/generation.ts:106`, `:362`); tool progress uses adaptive throttle: first change after idle commits immediately, then ≥100 ms plus written bytes at 100 KiB/s, with one commit in flight (`src/harness/output.ts:198-260`).
- `sleep(until, ctx)` is clock-based polling, not a durable wake signal (`src/harness/scheduler.ts:1220-1233`).

---

## 2. `defineDoc`, families, fork property, schema, writes

Exact definitions (`src/types.ts:56-134`, `src/documents.ts:39-86`):

```ts
type LatestConversationSemantics = {
	readonly scope: "conversation";
	readonly history: "latest";
	readonly fork: "current" | "initial";
};
type RewindableConversationSemantics = {
	readonly scope: "conversation";
	readonly history: "rewindable";
	readonly fork: "asOf" | "current" | "initial";
};
type DocumentSemantics =
	| { readonly scope: "session"; readonly history?: never; readonly fork?: never }
	| LatestConversationSemantics
	| RewindableConversationSemantics
	| { readonly scope: "task"; readonly history?: never; readonly fork?: never };

type CommonDocDefinition<T extends JsonObject> = {
	readonly kind: string;                 // stable persisted protocol key
	readonly version: number;              // positive integer
	initial(): T;
	migrate?(value: JsonObject, fromVersion: number): T;
	checkpointWhen?(value: Readonly<T>, ops: readonly Op[], info: CheckpointInfo): boolean;
};

type DocFamilyDefinition<T extends JsonObject, I extends JsonValue> =
	Omit<CommonDocDefinition<T>, "initial"> & DocumentSemantics & {
		readonly family: true;
		initial(seed: I): T;
	};

interface DocToken<T extends JsonObject, D extends DocDefinition<T>> {
	readonly definition: D;
	readonly [docType]?: T;
}
```

`defineDoc` has four overloads (session / latest conversation / rewindable conversation / task) and `defineDocFamily` has the same four (`src/documents.ts:39-86`). Tokens are explicit typed arguments; documents are **not registered**:

```ts
const Todos = defineDoc<{ items: string[] }>({
	kind: "app.todos", version: 1,
	scope: "conversation", history: "latest", fork: "initial",
	initial: () => ({ items: [] }),
	checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 31,
});

await root.commit(async (tx) => {
	(await tx.doc(Todos, root.id)).items.push("write docs");
}, context);
console.log(await harness.snapshot(Todos, root.id, context));
```

### Schema / validation

- `T extends JsonObject` is the compile-time schema. There is no runtime schema library for docs.
- Source-level validation in `defineDoc`/`defineDocFamily` only checks `version` is a positive safe integer (`src/documents.ts:141-147`). Spec states additional validation rules (history/fork coherence, `asOf` requires rewindable), but source relies mostly on types.
- Typed access rejects a token whose scope/history/fork differs from the persisted `DocumentRecord` and rejects stored versions newer than the token or older without `migrate()` (`src/documents.ts:90-115`, `:169-191`).
- Chord copies every value assigned into a draft by value and rejects non-strict-JSON immediately (`docs/spec.md:1268-1383`). Assigning `undefined` to a property deletes it.
- Drafts are revoked when the commit callback settles; never retain them (`docs/spec.md:4450-4460`).

### `fork` property semantics

`fork` controls document state in a conversation fork, not transcript ancestry (`docs/spec.md:1471-1520`, `src/session/forks.ts:19-91`):

| conversation document setting | child value |
|---|---|
| `fork: "asOf"` | parent value at the commit containing the fork entry `E`; source uses the ancestor conversation that owns `E` and that commit's sequence. Requires `history: "rewindable"`. |
| `fork: "current"` | committed parent value selected when the fork commit runs. |
| `fork: "initial"` | no copied instance; the child's first typed access calls `initial()`/`initial(seed)`. |

Copies get new document incarnation IDs, preserve kind/scope/key/history/fork and stored version, and then diverge. Task documents and tasks are never copied. Session documents are shared and not rewindable. A transaction that creates a fork rejects changing a source `fork: "current"` document in the same batch (`src/session/transaction.ts:877-890`).

Built-ins: `pi.agent` is rewindable/`asOf` (`src/harness/agent.ts:36`); `pi.live`, `pi.inbox`, `pi.usage` are `latest`/`initial` (`src/harness/live.ts:63`, `src/harness/inbox.ts:16`, `src/harness/usage.ts:14`). Thus a fork inherits the agent as of `E`, but starts with empty live state, inbox, and usage.

### Writes, checkpoints, single writer

```ts
checkpointWhen: (value, ops, info) => info.deltasSinceBase >= 99 // or boolean policy
```

- Every ordinary update becomes either a complete base or a Chord `Op[]` delta, decided by `checkpointWhen()` after preparation; creation/version transitions always write a base (`docs/spec.md:1384-1435`).
- One logical address has one current incarnation; retirement is half-open by commit sequence; re-creation produces a new ID (`docs/spec.md:1081-1123`).
- There is no mutable `session.document()` API. Only `tx.doc()` is get-or-create; `snapshot()`, `documentState()`, `watchDoc()` never create (`docs/spec.md:1124-1267`).
- One Session owns one mutation line; commit callbacks hold it through storage settlement and adoption. Table reads must occur before the first table write (`ReadAfterWrite`). Document drafts remain usable after table writes (`src/types.ts:746-850`, `src/errors.ts:3`).
- One process owns a storage at a time; no cross-process locking; no CRDT/offline multi-writer merge (`README.md:519-555`, `docs/spec.md:4450-4586`).

Family example (`docs/pico-v5-chord-usage.md:143`):

```ts
const ReviewDoc = defineDocFamily<ReviewState, ReviewInput>({
	kind: "app.diff-review", version: 1, family: true,
	scope: "conversation", history: "latest", fork: "current",
	initial: (seed) => ({ path: seed.path, patch: seed.patch, comments: [] }),
	checkpointWhen: (_v, _ops, info) => info.deltasSinceBase >= 49,
});

await tx.doc(ReviewDoc, conversationId, "review-7", { path: "a.ts", patch });
```

A family's first acquisition determines its seed; later seeds are ignored. Logical identity is `(kind, scope, key)`; the numeric ID identifies an incarnation.

---

## 3. `defineExtension` and sections

Exact shape (`src/harness/define.ts:6-42`, `src/harness/types.ts:228-264`):

```ts
function defineExtension<Tool extends ToolRegistration = ToolRegistration>(
	extension: Extension<Tool>,
): Extension<Tool>;

interface Extension<Tool extends ToolRegistration> {
	readonly name: string;
	readonly tools?: readonly Tool[];
	readonly sections?: readonly PromptSection<Tool>[];
	readonly hooks?: readonly HookRegistration[];
	readonly wraps?: readonly Wrap<Tool>[];
	readonly tasks?: readonly AnyTask[];
}

function section<Tool extends ToolRegistration = ToolRegistration>(
	key: string,
	render: PromptSection<Tool>["render"],
	options?: { readonly tag?: boolean },
): PromptSection<Tool>;

type PromptSection<Tool extends ToolRegistration = ToolRegistration> = {
	readonly key: string;
	render(input: PromptInput<Tool>, context: Context): string | undefined | Promise<string | undefined>;
	readonly tag?: boolean; // default true: <key>...</key>
};

type PromptInput<Tool extends ToolRegistration = ToolRegistration> = {
	readonly conversationId: ConversationId;
	readonly agent: Agent<Tool>;              // resolved request agent/tools
	readonly env: ExecutionEnv | undefined;
	readonly shown: Readonly<Record<string, string>>;
	readonly read: DocumentReader;            // committed snapshot reads
};
```

Example (`README.md:124-143`, `docs/spec.md:2370-2400`):

```ts
const Coding = defineExtension({
	name: "coding",
	sections: [
		section("preamble", () => "You are a concise coding assistant.", { tag: false }),
		section("cwd", (input) => input.env?.cwd),
	],
	hooks: [hook(ToolTask, { beforeTool: (call) => (isDangerous(call) ? { block: "Needs approval" } : undefined) })],
});
```

- Sections render in resolved agent order. A later extension's same-key section replaces the earlier one in place; wrappers apply to the winner; `instructions` is appended last as the reserved section key and is not wrapped (`src/harness/agent.ts:147-224`).
- A section returning `undefined` is omitted. A throwing section keeps its previously shown text if any, is reported through `onReport`, and the request continues; errors after cancellation propagate (`src/harness/prompt.ts:25-45`).
- Rendered text is durable only as positional `pi.system` entries with `content: ""` and `sections`/`toolsAdded`/`toolsRemoved` patches. Preparation compares desired sections/tools in value and order and appends minimal patches, or a two-entry remove/re-add for order-only changes; after a head cut it writes a full baseline with `ContextEdit` omissions (`src/harness/prompt.ts:66-150`, `docs/spec.md:3002-3128`).
- Renderers must be deterministic for equal inputs; timestamps defeat provider prompt caching (`README.md:178-187`).

### Extension state persistence

Extension code is not durable. Conversations store names in `pi.agent`, and `HarnessOptions.conversationCreated` seeds app documents in every Harness-created/forked conversation (`src/harness/harness.ts:363-373`):

```ts
readonly conversationCreated?: (tx: Tx, conversation: ConversationRecord) => void | Promise<void>;
```

Extensions read their own docs through `api.snapshot`/`input.read`/`runtime.snapshot` and treat an absent doc as its default (`README.md:487-510`, `docs/spec.md:2490-2508`):

```ts
beforeTool: async (call, api, ctx) =>
	(await api.snapshot(PlanModeDoc, api.conversationId, ctx))?.enabled && writes(call)
		? { block: "Plan mode: read-only" }
		: undefined,
```

---

## 4. `defineTool`, `replay`, invocation, override

### User-facing correction

There is no `reply` field in v1. The field is `replay: "safe" | "unsafe"`. Omission means `"unsafe"` (`src/harness/types.ts:201-226`, `src/harness/tool.ts:76`).

Exact shape (`src/harness/types.ts:143-226`, `src/harness/define.ts:13-18`):

```ts
type ToolControl = {
	readonly addTools?: readonly string[];
	readonly terminate?: true;
	readonly handoff?: string;
};

type ToolDiagnostic = {
	readonly severity: "info" | "warn" | "error";
	readonly message: string;
	readonly code?: string;
};

type ToolExecutionResult<TDetails extends JsonValue = JsonValue> = {
	readonly content?: ToolResultMessage["content"];   // omitted → retained output()
	readonly isError?: boolean;
	readonly details?: TDetails;                        // omitted → last details()
	readonly diagnostics?: readonly ToolDiagnostic[];
	readonly usage?: Usage;
	readonly control?: ToolControl;
};

type ToolRegistration<TParameters extends TSchema = TSchema, TDetails extends JsonValue = JsonValue> =
	Tool<TParameters> & {
		readonly replay?: "safe" | "unsafe";
		readonly executionMode?: ToolExecutionMode;
		prepareArguments?(args: unknown): Static<TParameters>;
		readonly outputLimits?: { maxBytes?: number; maxLines?: number; retain?: "head" | "tail" };
		execute(
			args: Static<TParameters>,
			api: ToolExecutionApi<TDetails>,
			context: Context,
		): Promise<ToolExecutionResult<TDetails>>;
	};
```

`Tool<TParameters>` supplies `name`, `description`, `parameters`. `defineTool()` infers `args` from the `parameters` schema and details from reported values.

`ToolExecutionApi` (`src/harness/types.ts:166-196`): `taskId`, `conversationId`, `callId`, `registry`, `agent()`, `env`, `output()`, `diagnostic()`, `details()`, `commit()`, `memo()` (two overloads), `createTask()`, `getTask()`, `waitForTask()`, `conversation()`; extends `DocumentObserver, DocumentReader`.

Example (`README.md:145-177`):

```ts
const count = defineTool({
	name: "count",
	description: "Count from 1 to n",
	parameters: Type.Object({ n: Type.Number() }),
	replay: "safe",                     // rerunnable after interruption
	execute: async (args, api, ctx) => {
		for (let i = 1; i <= args.n; i++) api.output(`${i}\n`);
		return {};
	},
});
registry.install(defineExtension({ name: "count", tools: [count] }));
```

### How a tool call is invoked

```text
model emits toolUse with calls
→ generation checks offered tools from committed context through cutoff
  (beforeRequest replacements do not change the offered set)
→ unoffered call: tool_unavailable result entry, no tool task
→ offered call: pi.tool task owned by generation, input { assistant, callId }
→ call phase: read call, resolve tool from phase agent, prepareArguments, validate,
  beforeTool hooks, validate again, commit intent {arguments, replay}, mark pi.live.tools slot running
→ execute(): new env from current pi.agent.cwd; api.output()/details()/diagnostic() throttled into pi.live
→ afterTool hooks, bound content, append pi.tool-result, finish slot, task outcome
```

Source: `src/harness/generation.ts:570-638` (tool round), `src/harness/tool.ts:50-103` (`call`), `:105-130` (`execute`), `:306-361` (`run`), `:438-480` (`appendToolResult`).

### `replay: "safe"` vs omitted/replay unsafe

`ToolTaskCheckpoint` (`src/harness/tool.ts:35-40`):

```ts
type ToolTaskCheckpoint =
	| { phase: "call" }
	| { phase: "execute"; arguments: JsonObject; replay: "safe" | "unsafe" };
```

- Intent (final arguments + replay policy) is committed immediately before `execute()` (`src/harness/tool.ts:76-84`).
- On recovery, `execute` phase runs **only** when both stored intent and the currently resolved declaration are `"safe"`. It clears published partial progress and reruns with stored arguments, without rerunning `beforeTool` (`src/harness/tool.ts:105-117`).
- Otherwise the model receives an `interrupted` error result assembled from durable partial output/details/diagnostics; the task ends `failed`, which records cancellation intent for conversations the call owns (`src/harness/tool.ts:118-129`).
- A current unsafe declaration vetoes a stored-safe one; a current-safe declaration never upgrades stored-unsafe. A missing tool is treated as unsafe (`docs/spec.md:2631-3001`).
- Because environment is rebuilt at rerun time, a safe tool may see a different `cwd`/sandbox after recovery (`docs/spec.md:4590-4595`).
- Randomness/timestamps/derived IDs that must survive retry belong in `memo()`, task input, or a request ID (`docs/spec.md:2760-2775`).

`api.output()` becomes result content when `content` is omitted; `api.details()` becomes result `details` when omitted. Harness error results set `isError` and append one text block `<harness>...`; structured list is stored as `pi.tool-result.data.diagnostics` (`src/harness/tool.ts:438-480`).

### Tool override and wrappers

Resolution (`src/harness/agent.ts:147-224`, `docs/spec.md:2380-2430`):

```text
extensions in order → tools: Map<name, tool>, later same-name tool replaces earlier in place
                    → wrappers in extension order, then within extension order
                    → tools filter (array selects exactly names; {remove} drops names)
```

```ts
const Venv = defineExtension({
	name: "venv",
	tools: [createBashTool({ commandPrefix: "source ~/.venv/bin/activate" })],
});
const Timing = defineExtension({
	name: "timing",
	wraps: [wrapTool(bashTool, (bash) => ({ ...bash, execute: async (...args) => timed(() => bash.execute(...args)) }))],
});
await conversation.configure({ extensions: { add: [Venv] } }, context);
```

A wrapper that throws or renames its target drops the tool/section and reports the error; a wrapper with no target is a no-op (`src/harness/agent.ts:226-243`).

---

## 5. Hooks

Exact APIs (`src/harness/types.ts:589-647`):

```ts
interface HookApi extends DocumentReader {
	readonly taskId: TaskId;
	readonly conversationId: ConversationId;
	memo<T extends JsonValue>(name: string, context: Context): Promise<T | undefined>;
	memo<T extends JsonValue>(name: string, candidate: T, context: Context): Promise<T>;
}
type HookResult<T> = T | undefined | Promise<T | undefined>;

interface GenerationHooks {
	beforeRequest(
		request: { readonly messages: readonly Message[] },
		api: HookApi, context: Context,
	): HookResult<{ readonly messages: readonly Message[] }>;
	afterResponse(message: AssistantMessage, api: HookApi, context: Context): void | Promise<void>;
	onYield(answer: AssistantMessage, api: HookApi, context: Context): HookResult<{ readonly continue: UserInput }>;
	afterTools(assistant: EntryId, results: readonly EntryId[], api: HookApi, context: Context): void | Promise<void>;
}

interface ToolHooks {
	beforeTool(
		call: ToolCall, api: HookApi, context: Context,
	): HookResult<{ readonly arguments?: JsonObject; readonly block?: string }>;
	afterTool(
		call: ToolCall, result: ToolExecutionResult, api: HookApi, context: Context,
	): HookResult<ToolExecutionResult>;
}

interface CompactionHooks {
	beforeCompact(
		compaction: {
			readonly reason: CompactionReason;
			readonly entries: readonly EntryRecord[];
			readonly messages: readonly Message[];
			readonly firstKept: EntryId;
			readonly instructions?: string;
		},
		api: HookApi, context: Context,
	): HookResult<{ readonly decline: true } | { readonly summary: string }>;
}
```

`hook(taskToken, handlers)` stores `{ task: taskToken.definition.name, handlers }`; dispatch matches by name, so hooks survive task reload (`src/harness/define.ts:29-32`, `docs/spec.md:2509`).

### Firing table

| Hook | Task | When | Observes / modifies | Composition / errors |
|---|---|---|---|---|
| `beforeRequest` | `pi.generation` | Every request attempt including recovery, before streaming; `messages` for that request only | Replace messages. Offered tool set is *not* changed. | Later replacement wins in source loop; ordinary throw reported, continue. |
| `afterResponse` | `pi.generation` | Every terminal provider message before classification; deferred is not terminal | Observe `AssistantMessage`; no return used. | All observers; throw reported. |
| `onYield` | `pi.generation` | Final answer (`stop`/`length`/`toolUse` without calls) before commit | `{ continue: UserInput }` appends a `pi.user` and continues with successor generation, only if no queued user item or reset was selected at final boundary. | First continuation wins; throw reported. |
| `afterTools` | `pi.generation` | After every tool task of the round is terminal, before round commit | `assistant` entry ID and result entry IDs in call order. | Observers; throw reported. |
| `beforeTool` | `pi.tool` | After initial validation and before intent commit | `{ arguments }` replaces args; `{ block }` blocks with error. Args validated again after replacement. | First block wins; a throwing hook is converted into a block in source; if invocation signal is aborted, error propagates. Not rerun on recovery. |
| `afterTool` | `pi.tool` | After `execute()` returns, before result entry | Replace full `ToolExecutionResult`. | Replacement chain; throw reported. |
| `beforeCompact` | `pi.compaction` | After range selection, before summarization | `{ decline: true }` completes with `{}`; `{ summary }` is placed directly. | First decision wins; throw reported/ignored. |

`runtime.hooks.each(name, invoke)` calls handlers from extensions selected by the task's conversation, for that task name, in extension order, resolved from the phase snapshot. Ordinary throws are reported via `HarnessOptions.onReport`; once the invocation is signalled, errors propagate (`src/harness/scheduler.ts:1063-1080`, `docs/spec.md:2620-2630`). Hooks share the asking task's memo namespace, so prefix memo names (`docs/spec.md:4580`).

---

## 6. Conversation API, forks, ownership, messages, parks/sleeps/signals

Exact public interface (`src/harness/types.ts:490-541`):

```ts
interface Conversation {
	readonly id: ConversationId;
	agent(context: Context): Promise<Agent>;
	configure(change: AgentChange, context: Context): Promise<void>;
	submit(submission: SubmissionDraft, context: Context): Promise<Submission>;
	reset(handoff: string | undefined, context: Context): Promise<void>;
	compact(instructions: string | undefined, context: Context): Promise<TaskId<CompactionResult>>;
	commit<T>(change: (tx: Tx) => T | Promise<T>, context: Context): Promise<T>;
	context(context: Context): Promise<ContextView>;
	entries(
		query: Omit<EntryQuery, "conversationId">,
		limit: number, cursor: Cursor | undefined, context: Context,
	): Promise<Page<EntryRecord, Cursor>>;
	fork(at: EntryId, options: ConversationCreateOptions, context: Context): Promise<Conversation>;
	abort(context: Context, options?: ConversationAbortOptions): Promise<void>;
	waitForIdle(context: Context): Promise<void>;
	viewState(context: Context): Promise<AttachedReplicatedState<ConversationView>>;
	watch(context: Context): Promise<ConversationWatch>;
}

type ConversationCreateOptions = {
	readonly ownership: ConversationOwnership;
	readonly agent?: AgentChange;
	readonly init?: ConversationInit;
};
type ConversationInit = (tx: Tx, conversationId: ConversationId) => void | Promise<void>;
type ConversationAbortOptions = { readonly background?: boolean };
```

`Harness` creation/lookup (`src/harness/types.ts:544-587`):

```ts
root(context: Context, options?: { agent?: AgentChange; init?: ConversationInit }): Promise<Conversation>;
conversation(id: ConversationId, context: Context): Promise<Conversation | undefined>;
createConversation(options: ConversationCreateOptions, context: Context): Promise<Conversation>;
```

Handles are stateless; compare by `id`. `root()` uses reserved ID `1`, creates lazily, and ignores `agent`/`init` if root already exists (`src/harness/harness.ts:337-361`). `create/fork` commits are atomic: conversation record, built-in docs, creation hook, `agent` change, `init` writes. Table reads inside `init` or `conversationCreated` throw `ReadAfterWrite`; document access works (`src/harness/harness.ts:363-389`).

### Fork semantics

```ts
const fork = await root.fork(entryId, {
	ownership: { kind: "ownerless" },
	agent: { tools: [readTool] },
	init: async (tx, id) => { /* app docs in same commit */ },
}, context);
```

- `at` must be a concrete entry visible through parent ancestry (`src/session/transaction.ts:289-337`, `src/session/forks.ts:21-25`).
- Child transcript includes parent entries through `at`; `parent = { conversationId, at }` on `ConversationRecord` (`src/types.ts:288-298`).
- Child's live state/inbox/usage start fresh (`fork: "initial"`); `pi.agent` is copied `asOf` the fork entry; app docs follow their declared `fork` policy.
- History parent and ownership are separate. Every created conversation must state `ownerless` or `task`; `owner` is attribution and drives abort/idle traversal, not access control (`docs/spec.md:225-255`).
- Task-owned conversations copy the owner task's conversation agent at creation, including `instructions` and unset fields, as a one-time copy (`src/harness/agent.ts:126-133`).

### Messages / sending / inbox

```ts
type SubmissionDraft = { readonly requestId?: string } & (
	| { type: "input"; content: UserInput; whenBusy?: "steer" | "followUp" | "reject"; entry?: never }
	| { type: "write"; entry: EntryDraft; content?: never; whenBusy?: never }
);

interface Submission {
	readonly id: SubmissionId;
	status(context: Context): Promise<SubmissionRecord>;
	wait(context: Context): Promise<SettledSubmissionRecord>;
	abort(context: Context): Promise<"aborted" | "already_placed" | "settled">;
}
```

`Conversation.submit()` returns after durable admission, not settlement. Empty idle conversation: input appends `pi.user`, creates a run + generation; write appends entry and settles `done` without a model. Busy/non-empty inbox: queued in `pi.inbox`; `whenBusy: "reject"` throws `ConversationBusy` (`src/harness/submissions.ts:148-215`). `whenBusy` defaults to `followUp`; `steer` joins the current run at `postTools`; follow-ups start a successor run at `final`. `requestId` dedupes within the conversation; reusing it with a different type throws (`src/harness/submissions.ts:149-158`).

`Conversation.commit()` is a raw Session commit bound to that conversation; it can append entries/create tasks but **must not be used to append to a busy conversation**, because generation prepares requests against transcript history (`docs/spec.md:4450-4460`).

### Parks, sleeps, signals

- **Durable park:** return `{ status: "waiting", checkpoint, on, policy }` from a phase. The invocation ends; the scheduler resumes it at `checkpoint` once every task in `on` is terminal (`src/harness/scheduler.ts:984-1006`, `:703-742`). This is the v1 primitive for a human gate: create a durable approval task or owned approval conversation, wait on that task, and let the human's submitted input/approval terminate it.
- **Time park:** `runtime.sleep(until, context)` uses the Harness `now()` clock, checks in steps, and rejects on invocation end or context cancellation (`src/harness/scheduler.ts:1220-1233`).
- **Signals:** `runtime.signal` is an `AbortSignal` for cancellation; `abortTask(id)` commits `abortRequested`, signals/joins an active run invocation, then a fresh abort invocation runs after owned work drains (`src/harness/scheduler.ts:278-304`). `context.abortSignal` cancels only that call/wait; it does not durably abort shared work.
- **No public wake-by-arbitrary-signal API exists.** External wake-up is through durable state transitions: submission placement/settlement, child task terminal outcome, or explicit `abortTask()`.

### Ownership and abort

- Ordinary traversal: conversation → conversation-owned non-background tasks → tasks they own → conversations they own. Background task and its subtree are boundaries (`docs/spec.md:1869-2030`, `src/harness/scheduler.ts:588-670`).
- `Conversation.abort()` withdraws queued inputs (not writes), marks live non-background tasks in the scope, signals them, and waits to idle. `{ background: true }` crosses boundaries and also waits for every task it reached (`src/harness/scheduler.ts:330-363`).
- Abort order is bottom-up: an abort handler starts only after ordinary owned work is terminal (`src/harness/scheduler.ts:712-725`).
- A terminal owner never cascades; work later started in a conversation it owned runs normally (`docs/spec.md:1945-1960`).

---

## 7. Compaction, `reset()`, `control: handoff`

### Compaction task

Exact types (`src/harness/compaction.ts:27-48`):

```ts
type CompactionReason = "manual" | "threshold" | "overflow";
type CompactionInput = { reason: CompactionReason; instructions?: string };

type SummaryRequest = {
	attempt: number;
	model: ModelRef;
	thinkingLevel: ModelThinkingLevel;
	streamOptions: ConversationStreamOptions;
	maxTokens: number;
	tail: EntryId;
	firstKept: EntryId;
};

type CompactionCheckpoint =
	| { phase: "select" }
	| ({ phase: "summarize" } & SummaryRequest)
	| ({ phase: "retry"; until: number } & SummaryRequest);

type CompactionResult = { entryId?: EntryId; submissionId?: SubmissionId };
```

`CompactionTask` is `pi.compaction` v1, phases `select → summarize → retry`, with `beforeCompact` hook and abort handler (`src/harness/compaction.ts:102-232`).

Start paths (`src/harness/compaction.ts:234-253`, `src/harness/generation.ts:140-171`, `:475-490`):

| trigger | owner | background | generation waits | placement |
|---|---|---|---|---|
| `Conversation.compact(instructions)` | conversation | no | no | write submission |
| threshold above `contextWindow - reserveTokens - backgroundTokens` | conversation | yes | no | write submission |
| threshold above `contextWindow - reserveTokens` or context overflow | generation | no | yes | direct append |

`createCompaction(tx, conversationId, input, owner?)` adds a `CompactionStatus` to `pi.live.compactions` in the creating commit; the status is removed when its outcome is decided (`src/harness/compaction.ts:234-253`). `Conversation.compact()` calls `tasks.resume()` and returns `TaskId<CompactionResult>` (`src/harness/harness.ts:118-124`).

Phases:

- `select` resolves agent/settings, captures `ContextView`, computes `selectCut(view, keepRecentTokens)`, runs `beforeCompact`; decline completes with `{}`, supplied summary is placed in same commit, otherwise pins a `SummaryRequest` (`src/harness/compaction.ts:111-148`).
- `summarize` uses `runtime.models.completeSimple()` with `cacheRetention: "none"`, no tools, pinned model/thinking/stream options; records usage even on failed attempts; retryable errors use retry policy (`src/harness/compaction.ts:150-199`).
- Summary entry is `pi.compaction` with `head: firstKept`, wrapped user text, `data: { reason }`. Blocking compaction appends directly; conversation-owned compaction admits a write submission with `requestId: "compaction:<taskId>"`, so it may settle `stale` (`src/harness/compaction.ts:390-435`).
- Several compactions may run concurrently; head staleness decides which summary wins: a summary cutting before the active range start settles `stale`, so the furthest cut in effect stays (`docs/spec.md:2180-2205`).

### `reset()`

```ts
reset(handoff: string | undefined, context: Context): Promise<void>
```

Source writes a `pi.reset` entry with `head: "self"` (and the handoff text as a user message when provided), admitted as a write submission — placed immediately when idle or queued when busy. `head: "self"` means the model sees only entries from the reset onward; older entries stay in storage (`README.md:308-318`). A reset at `postTools` ends the current run with inputs `unanswered` reason `reset`; at `final` the answer already happened (`docs/spec.md:2207-2215`).

### `control: handoff`

Tool result controls (`src/harness/types.ts:130-135`):

- `addTools: string[]`: generation's `tools` phase edits stored `pi.agent.tools` filter; effect at next request preparation.
- `terminate: true`: every result in the round must request it; generation uses the final boundary and ends the run.
- `handoff: string`: last one in call order wins. Generation appends the same `pi.reset` entry with `head: "self"` and handoff text as a user message, sets boundary head, settles inputs `done` with the tool-calling answer, applies the final boundary, and starts any successor run from queued follow-ups (`src/harness/generation.ts:610-656`).

---

## 8. Watches and events — no `thread.watch()`

`grep` over `packages/durable/src` found no `thread` symbol. The v1 watch surfaces are:

```ts
// src/harness/types.ts:538, 585
interface ConversationWatch extends WatchHandle<ConversationView> {}
watch(context: Context): Promise<ConversationWatch>;
watchTaskGraph(context: Context): Promise<TaskGraphWatch>;

// src/types.ts:852-871
interface WatchHandle<T> {
	readonly value: T;
	start(listener: (value: T, ops: readonly Op[], context: Context) => Promise<void>): void;
	stop(): Promise<WatchEnd>;
	readonly closed: Promise<WatchEnd>;
}
type WatchEnd =
	| { reason: "stopped" | "cancelled" | "session_closed" | "retired" }
	| { reason: "listener_error"; error: Error };
```

`ConversationView` (`src/harness/view.ts:25-32`):

```ts
type ConversationView = {
	readonly conversation: ConversationRecord;
	readonly entries: readonly EntryRecord[];
	readonly docs: Readonly<Record<string, JsonObject>>; // pi.agent, pi.live, pi.inbox, pi.usage
};
```

`viewState()` returns `AttachedReplicatedState<ConversationView>` with `subscribe`. `watch()` returns exact immutable frames plus Chord `Op[]`, one batch per touching commit (`src/harness/view.ts:71-121`, `:158-210`).

Shared observation mechanics (`src/session/observation.ts:15`, `:155-245`):

- At most one structural mount per conversation, shared by multiple observers; each observer captures its acquisition revision atomically and registers for later commits.
- Before `start()`, `watch.value` remains the acquisition value; commits buffer.
- Listeners are serialized (never overlap); `watch.value` advances before each callback.
- At most 100 undelivered frames; frame 101 replaces the pending suffix with one full-value root replacement. Late/reconnecting clients start from current state; nothing is replayed.
- `stop()` unregisters and discards pending frames; an already-running callback is not aborted. Close ends all states/watches at the seal.

`watchEvents()` (`src/harness/events.ts:140-172`):

```ts
function watchEvents(
	harness: Harness,
	conversationId: ConversationId,
	context: Context,
): Promise<AgentEventStream>;

interface AgentEventStream {
	readonly snapshot: SnapshotEvent;
	start(listener: (events: readonly AgentEvent[], context: Context) => Promise<void>): void;
	stop(): Promise<WatchEnd>;
	readonly closed: Promise<WatchEnd>;
}
```

`SnapshotEvent` (`src/harness/events.ts:34-48`): `type:"snapshot"`, `entries`, optional `run:{inputs}`, optional `generation:{attempt,message?,retry?,deferred?}`, `tools: ToolSlot[]`, `compactions: CompactionStatus[]`, `inbox:{id,mode}[]`, `agent: AgentState`, `usage: UsageState`.

`AgentEvent` union (`src/harness/events.ts:53-99`): `run_start`, `run_end`, `turn_start`, `turn_end`, `message_start`, `message_update` (usage + changes), `message_end` (entry), `tool_execution_start` (toolCallId, toolName, args), `tool_execution_update` (output set/trimStart+append, details, diagnostics), `tool_execution_end`, `inbox_update`, `submission`, `auto_retry_start/end`, `deferred_poll`, `entry_appended`, `agent_changed`, `usage_changed`, `task_failed`, `compaction_start`.

---

## Reconstructed tail (completed from v1.0.0 sources)

**Reconstructed, not from the original report.** The scout session was truncated after section 8; the two topics below were re-derived by reading the pinned v1.0.0 sources directly. Everything is cited to `file:line` in `packages/durable/`.

### 9. `Harness.open`, registry, resume/recovery

`Harness.open(storage, options, context)` (`src/harness/harness.ts:408-433`):

```text
throwIfAborted(context.abortSignal)                      harness.ts:415
snapshot = options.registry.snapshot()                   harness.ts:416
every BUILTIN_TASKS name present in snapshot, else throw  harness.ts:417-421
   "Registry lacks built-in tasks …; create it with createRegistry()"
harness = new HarnessImpl(storage, options, context)     harness.ts:422
await harness.openTasks(context)                          harness.ts:424
on failure: close(withoutAbortSignal(context)) — errors via onReport — then rethrow the open error
                                                          harness.ts:425-431
```

Open never dispatches a handler and never enables scheduling: `TaskScheduler.open()` documents "Dispatches nothing" (`src/harness/scheduler.ts:234-259`); `resume()` is the only enable (`src/harness/scheduler.ts:263-266`, `README.md:101-110`, `docs/spec.md:610-620`).

#### `HarnessOptions` (verbatim field list, `src/harness/types.ts:423-445`)

```ts
export type HarnessOptions<Tool extends ToolRegistration = ToolRegistration> = {
	readonly models: Models;
	readonly requestSessionId?: (
		conversationId: ConversationId,
		taskId: TaskId,
		purpose: "generation" | "compaction",
	) => string | undefined;
	readonly registry: RegistryReader<Tool>;
	readonly settings?: HarnessSettings;
	readonly env?: (target: EnvTarget, context: Context) => ExecutionEnv | undefined | Promise<ExecutionEnv | undefined>;
	readonly conversationCreated?: (tx: Tx, conversation: ConversationRecord) => void | Promise<void>;
	readonly now?: () => number;
	readonly onReport?: (error: unknown) => void;
};
```

- `models` — pi-ai model access used by generation (and compaction's `completeSimple()`) (`src/harness/types.ts:424-425`).
- `requestSessionId` — optional provider routing/cache session ID per generation or compaction request (`src/harness/types.ts:426-431`).
- `registry` — only the *read* side is required (`snapshot()` + `subscribe()`), so the host may keep reloading while the Harness runs (`src/harness/types.ts:280-286`, `:432`; `harness.ts:404-405`).
- `settings` — static value or thunk, resolved per use via `resolveSettings()` (`src/harness/types.ts:433`; `harness.ts:180`, `:221`).
- `env` — builds a conversation's environment at each use, never on the Session line, may be async; `EnvTarget = { conversationId, cwd?, read }` (`src/harness/types.ts:409-414`, `:434-436`). Absent → `buildEnv()` returns `undefined` and tools fail (`harness.ts:225-230`).
- `conversationCreated` — runs in *every* commit that creates or forks a conversation, raw `tx.createConversation()` included, after the built-in `pi.*` docs and before the conveniences apply `agent`/`init`; table reads throw `ReadAfterWrite`; a throw fails the creating commit (`src/harness/types.ts:436-441`; `harness.ts:355-361`).
- `now` — clock for `sleep()`, submission timestamps, retry deadlines; defaults to `Date.now` (`src/harness/types.ts:442`; `harness.ts:179`).
- `onReport` — receives extension failures that do not fail the calling operation; must not throw (`src/harness/types.ts:443-444`; `harness.ts:178`).

Defaults applied at construction: `now = options.now ?? Date.now`, `report = options.onReport ?? (() => {})`, `settings = () => resolveSettings(options.settings)` (`src/harness/harness.ts:178-180`).

#### `harness.resume()` vs progress-waiting calls

- `resume(): void` — synchronous; `#assertOpen()` then `#tasks.resume()` (`src/harness/harness.ts:237-240`), which is `#enabled = true; #kick()` (`src/harness/scheduler.ts:263-266`). Idempotent while running; throws `Harness is closed` after close (`harness.ts:363-366`). It only enables scheduling — it does **not** repeat open-time reconciliation (`docs/spec.md:629-631`).
- Every call that asks for progress enables scheduling internally, so it never waits on a paused Harness: `Conversation.submit()` (`#submissions` is constructed with `() => this.#tasks.resume()`, `harness.ts:200`), `Conversation.compact()` (`harness.ts:104`), `Conversation.abort()` (`harness.ts:145`), `Conversation.waitForIdle()` (`harness.ts:150`), `Harness.waitForTask()` (`harness.ts:275`), `Harness.waitForIdle()` (`harness.ts:280`), and `Submission.wait()` (via the submission host callback). Enumerated verbatim in `src/harness/types.ts:544-551` and `docs/spec.md:631-639`.
- Read-only surfaces never enable scheduling: `inspect()`, `getTask()`, `submission()`, `Submission.status()`, `usage()`, document reads, conversation reads/states/watches, `taskGraph()`/`watchTaskGraph()` (`docs/spec.md:635-639`).

#### Reconciliation rules on open

One commit, all table reads before the first write (`src/harness/scheduler.ts:235-259`):

1. Subscribe to the Session's commit publications (`#observe`), close (`#seal`), and registry changes (`#kick`) (`scheduler.ts:236-238`).
2. Page every `LIVE_STATUSES` scan (`pending`, `running`, `waiting`, `completing`; `scheduler.ts:55`) in 256-record pages and build the in-memory live mirror (`scheduler.ts:240-246`).
3. `running` → `pending` with the same checkpoint, preserving id, kind, version, and `abortRequested` (`scheduler.ts:247-249`; the write is `withState(record, { status: "pending", checkpoint: record.state.checkpoint })`). Rationale: a crash may have happened anywhere in the effect sandwich (`docs/spec.md:1806-1810`).
4. `waiting` tasks stay `waiting`; a `failFast` waiter is registered in `#failFastChecks` so the next reconcile looks for a failed member of `on` (`scheduler.ts:250-252`, `:445-480`).
5. `completing` tasks stay `completing`; terminal tasks are not loaded at all.
6. After the commit: `#cascadePending = true` and `#scheduleReconcile()` (`scheduler.ts:257-258`). That reconcile pass re-derives what a crash left unapplied — abort marks below cancelled owners, withdrawn queued inputs below cancelled owners, `failFast` marks, and `#finalize()` of every `completing` task whose ordinary owned work is gone (`scheduler.ts:433-444`, `:445-484`, `:500-520`).
7. No migration and no terminalization at open: a task whose definition is missing, older than the stored version, or failing migration stays `pending`/`waiting` and is **blocked** — skipped by reservation and reconsidered on every registry change (`docs/spec.md:610-614`, `:1950-1980`; `scheduler.ts:759-782`). Blocked reasons (`missing_task`, `task_too_old`, `migration_failed`) are derived, never stored (`docs/spec.md:1971-1973`).

Faulted tasks: `faulted` is terminal, so open has nothing to reconcile. A `faulted`/`orphaned` outcome written by the scheduler gets Harness cleanup in the same commit, or in the finalizing commit when the outcome was held: `settleSchedulerOutcome()` ends the run control (`unanswered` with reason `faulted`/orphaned reason), finishes the `pi.live` tool slot without an entry, removes the compaction status, and converts a committed generation partial into an aborted assistant entry (`src/harness/live.ts:138-180`; `src/harness/scheduler.ts:500-520`, `:930-960`). Fault cleanup also answers affected input submissions (`docs/spec.md:1988-1992`). After a restart, a task that was `running` appears as `pending` in the task graph (`README.md:485`).

#### Registry: install / uninstall / reload

`createRegistry()` returns an application-owned `Registry` whose initial state has no extensions — only the built-ins (`src/harness/registry.ts:112-114`; `src/harness/types.ts:288-294`).

- Built-in task list, always present, not an extension, cannot be removed or replaced: `GenerationTask`, `ToolTask`, `CompactionTask` → `pi.generation`, `pi.tool`, `pi.compaction` (`src/harness/registry.ts:8-10`).
- Each publication builds an immutable `RegistryState`: extensions array, name→extension map, and kind→task map seeded with `BUILTIN_TASKS` then every extension's `tasks`. A task name collision throws `Task <name> of extension <ext> is already installed` (`registry.ts:13-41`).
- `install(extension)` — `validateExtension()` first (unique tool names inside the extension; section keys matching `/^[a-z][a-z0-9_-]*$/`, unique, not the reserved `instructions`), then replace the installed extension with the same name in place or append; the next state is built (and may throw) before publishing, then published synchronously and listeners notified (`registry.ts:73-94`, `:27-31`, `:96-110`).
- `uninstall(extension)` — no-op when the name is absent; removes by `extension.name`, whichever object it is; a later install appends at the end (`registry.ts:82-86`; `src/harness/types.ts:292-293`).
- Reload semantics: running invocations keep the code they took; a running tool call finishes under its old implementation; each phase resolves hooks and the agent once at phase start; the next phase, request, or call uses the new code (`README.md:247-255`, `docs/spec.md:3132-3155`). A replaced task definition hands over at the next normal phase boundary: `#decide` rule 5 refreshes the snapshot and, when a different definition can reserve the record, writes `pending` so the next reservation starts fresh (`src/harness/scheduler.ts:897-917`, `:103`). A replaced extension keeps its install position (`docs/spec.md:3148-3150`).
- The scheduler subscribes to registry publications and `#kick()`s, which is what unblocks tasks whose definition just appeared (`src/harness/scheduler.ts:238`, `:679-700`; `src/harness/types.ts:281-285`).

#### `harness.close()`

- `HarnessImpl.close()` sets `#closed = true`, then delegates to the Session seal (`src/harness/harness.ts:322-325`). After that every Harness/conversation/submission operation rejects and `resume()` throws (`harness.ts:363-366`).
- The Session's close listener is `TaskScheduler.#seal()`: `#closing = true`, unsubscribe the registry, reject all task and idle waiters with the closed error, and abort every invocation controller (`src/harness/scheduler.ts:670-677`).
- `beforeClose()` joins every task invocation after admission is sealed and before Storage closes; it writes no task outcome (`src/harness/harness.ts:328-331`; `src/harness/scheduler.ts:269-271`).
- Close starts no fresh phase or abort invocation, sets no abort marks, terminalizes no task, retires no task document (`docs/spec.md:1818-1826`). It seals admission and reservation, signals invocations, and ends every document/view/watch state at the seal (`docs/spec.md:895-905`).
- Once `close()` resolves no invocation code runs and no handler holds Storage, so a new Harness may open the same Storage; handles must be reacquired; cancelling a `close()` call cancels only that wait (`docs/spec.md:905-917`). `inspect()` among already-queued reads reports `scheduling: "closing"` (`src/harness/scheduler.ts:801`).

### 10. `Harness` inspection surfaces

`interface Harness extends Session` (`src/harness/types.ts:544-587`). Inherited `Session` members (`src/types.ts:901-985`): `commit()` (one atomic transaction on the mutation line), `close()`, `subscribeCommits()`, `subscribeClose()`, `snapshot()` (6 overloads; committed read, never creates), `documentState()` (6 overloads; includes ops/incarnation state), `snapshotAsOf()` (rewindable conversation doc as of an entry), and `watchDoc()` from `DocumentObserver` (6 overloads) (`src/types.ts:869-899`).

Harness-specific members, verbatim doc comments from `src/harness/types.ts:544-587`:

```ts
resume(): void;
/** Return the reserved root conversation, creating it with `agent` and `init` in one commit when absent. */
root(context: Context, options?: { readonly agent?: AgentChange; readonly init?: ConversationInit }): Promise<Conversation>;
conversation(id: ConversationId, context: Context): Promise<Conversation | undefined>;
createConversation(options: ConversationCreateOptions, context: Context): Promise<Conversation>;

getTask<R>(id: TaskId<R>, context: Context): Promise<TaskRecord<JsonValue, JsonValue, R> | undefined>;
/** Live tasks and unsettled submissions. Writes nothing and runs no task code. */
inspect(context: Context): Promise<HarnessInspection>;
/** Reacquire a submission, for example after reopen. */
submission(id: SubmissionId, context: Context): Promise<Submission | undefined>;
/** `not_found` for an unknown submission or one of another conversation than `conversationId`. */
abortSubmission(
	id: SubmissionId,
	context: Context,
	conversationId?: ConversationId,
): Promise<"aborted" | "already_placed" | "settled" | "not_found">;
abortTask(id: TaskId, context: Context): Promise<"marked" | "terminal">;
/** Resolve with the terminal receipt; cancelling `context` cancels only this wait. */
waitForTask<R>(id: TaskId<R>, context: Context): Promise<SettledTask<R>>;
/** Resolve when the ordinary ownership scope of every ownerless conversation has no live non-background task. */
waitForIdle(context: Context): Promise<void>;
/** Session total: every conversation's `pi.usage` summed. */
usage(context: Context): Promise<UsageState>;
/** Every live task with its owner edge, status, and owned conversations (spec §9.5), as a disposable Chord state. */
taskGraph(context: Context): Promise<AttachedReplicatedState<TaskGraph>>;
/** The task graph as a serialized exact-frame watch with bounded pending frames. */
watchTaskGraph(context: Context): Promise<TaskGraphWatch>;
```

One line each, source-anchored:

- `resume()` — enable scheduling; see §9 above (`harness.ts:237-240`).
- `root(context, {agent, init}?)` — reserved ID `ROOT_CONVERSATION_ID` (`1`); one commit creates ownerless root, runs the creation hook, applies `agent`, runs `init`; when the root exists both options are ignored and nothing is written (`harness.ts:305-310`, `:333-346`; `docs/spec.md:621-628`).
- `conversation(id, context)` — new stateless handle or `undefined`; asserts open, reads on the line (`harness.ts:312-316`).
- `createConversation({ownership, agent, init})` — ownerless/independent conversation, one atomic commit (`harness.ts:318-320`, `:333-346`).
- `getTask(id, context)` — committed `TaskRecord` or `undefined`, read on the line; does not enable scheduling (`harness.ts:242-246`).
- `inspect(context)` — one point on the Session line: `{ scheduling, tasks, submissions }`; writes nothing, runs no task code, does not enable scheduling (`harness.ts:248-256`; `src/harness/types.ts:470-475`; `docs/spec.md:879-892`).
- `submission(id, context)` — reacquire a `Submission` by ID after reopen; `undefined` when unknown (`harness.ts:258-260`; `docs/spec.md:865-867`).
- `abortSubmission(id, context, conversationId?)` — withdraw a queued submission; `not_found` for unknown ID or wrong conversation (`harness.ts:262-268`; `docs/spec.md:866-867`).
- `abortTask(id, context)` — commit the abort mark, signal and join an active run invocation, schedule the abort invocation; returns after the mark, not after settlement; a definition that cannot take the task settles it `orphaned` instead (`harness.ts:270-272`; `src/harness/scheduler.ts:278-305`; `docs/spec.md:869-879`).
- `waitForTask(id, context)` — resolve with `SettledTask<R> = TaskRecord<…> & { state: terminal }` (`src/harness/types.ts:86-88`); checks and registers on the line so no terminal publication is missed (`scheduler.ts:302-316`); cancelling the context cancels only the wait; enables scheduling (`harness.ts:274-277`).
- `waitForIdle(context)` — idle over the ordinary ownership scope of every ownerless conversation; deadline-blocked and `completing` work count as live (`harness.ts:279-282`; `docs/spec.md:849-851`).
- `usage(context)` — scans every conversation and sums its committed `pi.usage`; each document read at its own point, totals only grow (`harness.ts:284-295`).
- `taskGraph(context)` — `AttachedReplicatedState<TaskGraph>` of live tasks; mount built on the Session line by its first observer, dropped with its last (`src/harness/task-graph.ts:59-61`, `:82-95`).
- `watchTaskGraph(context)` — same mount as a `WatchHandle<TaskGraph>` with exact packages and the 100-frame bound (`task-graph.ts:96-100`; `docs/spec.md:3747-3785`).

`HarnessInspection` (`src/harness/types.ts:469-475`) — `scheduling: "paused" | "running" | "closing"`; `tasks: readonly TaskInspection[]`; `submissions: readonly SubmissionRecord[]` (queued then placed, sorted by ID, `harness.ts:251-254`).

`TaskInspection` (`src/harness/types.ts:447-467`) — `{ record, state }` where `state` is derived, never stored:

```text
running      an invocation is active                        scheduler.ts:810
ready        next scheduling pass reserves it; migrates     scheduler.ts:819
             when the definition is newer and has migrate()
waiting      live part of `on`, or the live ordinary owned  scheduler.ts:812-813
             work of an abort-marked task
completing   outcome held until owned work drains            scheduler.ts:811
blocked      missing_task | task_too_old | migration_failed scheduler.ts:814-817
```

A pending migration shows as `ready` with `migrates: true`; it shows as `migration_failed` only after the scheduler tried it or when the newer definition has no `migrate` (`scheduler.ts:792-820`; `docs/spec.md:884-888`).

`TaskGraph` (`src/harness/task-graph.ts:16-49`):

```ts
type TaskGraphState =
	| { readonly status: "pending" | "running"; readonly phase: string }
	| { readonly status: "waiting"; readonly phase: string; readonly on: readonly TaskId[]; readonly policy: JoinPolicy }
	| { readonly status: "completing"; readonly outcome: TaskOutcome<JsonValue>["status"] };

type TaskGraphNode = {
	readonly id: TaskId;
	readonly kind: string;
	readonly conversationId: ConversationId;
	readonly owner?: TaskId;                     // absent for a conversation-owned task
	readonly background: boolean;
	readonly abortRequested: boolean;
	readonly state: TaskGraphState;
	readonly conversations: readonly ConversationId[];   // owned, in ID order
};

type TaskGraph = { readonly tasks: Readonly<Record<string, TaskGraphNode>> }; // keyed by decimal ID
```

Live tasks only: a task appears with the commit that creates it and leaves with the commit that terminalizes it; blocked-ness is not in the graph and is reported by `inspect()` instead; after a restart `running` shows as `pending`; once an owner is terminal a later task in its conversation is a top-level node, with `ConversationRecord.owner` linking it to its parent (`README.md:485`; `docs/spec.md:4100-4145`).

NOTE: sections 1-8 are the original recon; the reconstructed tail restores material truncated during the session. This recon is v1.0.0 — for current API shapes see 06-version-delta-v1-to-v1.8.md.
