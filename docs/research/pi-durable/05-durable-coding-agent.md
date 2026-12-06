# Research: the durable coding-agent experiment (packages/coding-agent/src/experimental/durable, pi repo @ v1.0.0)

Provenance: read-only recon of the local clone at /Users/aleksrdvn/Projects/durable-code-agent (pinned at tag v1.0.0).

Below, `D/` means `/Users/aleksrdvn/Projects/durable-code-agent/packages/coding-agent/src/experimental/durable/`.

## Summary

`D/` is a single-process reference application: the CLI creates a session lock and SQLite storage, builds an application-owned registry (built-in tasks + `CodingTools` + pi prompt + `Subagent`), opens one `Harness`, creates/reuses the root conversation, and exposes a plain `DurableView`/`DurableController` pair to a TUI that renders only committed structural state. It does not use `watchEvents`; rendering is driven by `Conversation.viewState()` plus Chord `subscribe()`, with `Harness.subscribeCommits()` used only to discover new conversations/titles and `Harness.taskGraph()` for the task panel. Subagents are foreground task-owned child conversations created inside a replay-safe tool commit; abort cascades through ownership, and the child stays addressable after the call returns. The code gives espec a clean template for pipeline conversations, durable gates via submissions, mechanical checks as independent tasks/tools, and multi-client observation via replicated views/watches, but it contains no built-in human approval or verification stage.

## Key files

- `D/README.md:1` — scope, run commands, session layout, durability/subagent/task-panel behavior, explicit non-goals.
- `D/main.ts:6` — thin CLI: parse `--continue`, open, run TUI, close.
- `D/sessions.ts:18` — session directory selection, newest-resume rule, cross-process lock.
- `D/harness-setup.ts:19` — HTTP setup, live settings getters, registry composition, per-cwd execution environments, initial model resolution.
- `D/prompt.ts:26` — pi system prompt as one pi-durable extension with cached resource loading.
- `D/runtime.ts:125` — composition root: storage, harness, root conversation, view/controller boundary, task panel, resume, close.
- `D/subagent.ts:24` — foreground subagent tool: replay-safe, task-owned child conversation, idempotent submission, answer extraction.
- `D/tui.ts:153` — pi-tui renderer driven by `DurableView`; `D/tui.ts:563` attaches to the view source and owns theme/editor/keybindings.
- `packages/durable/README.md:44,259,289,351,367,397,471,487,519` — canonical API semantics used by the app.
- `packages/durable/src/harness/types.ts:423` — exact `HarnessOptions` fields.
- `packages/durable/src/harness/harness.ts:410` — `Harness.open()` validation of built-in tasks.
- `packages/coding-agent/src/experimental/services/README.md:21` — team's other experiment showing multi-client `Transcript`/`AgentController` split.

## Structure / flow

### 1. Process composition

`main.ts` is deliberately tiny; all wiring is in `openDurable()`, and the TUI only receives plain values plus a controller:

`D/main.ts:6-19`

```ts
function parseArgs(argv: readonly string[]): OpenDurableOptions {
	let continueSession = false;
	for (const arg of argv) {
		if (arg === "--continue" || arg === "-c") continueSession = true;
		else throw new Error(`Unknown argument: ${arg}`);
	}
	return { continueSession };
}

const durable = await openDurable(parseArgs(process.argv.slice(2)));
try {
	await runDurableTui(durable.view, durable.controller, durable.settings);
} finally {
	await durable.close();
}
```

`OpenDurableResult` is the layer boundary (`D/runtime.ts:87-93`):

```ts
export interface OpenDurableResult {
	readonly view: DurableViewSource;
	readonly controller: DurableController;
	/** pi's settings, for the TUI's theme and terminal capabilities. */
	readonly settings: SettingsManager;
	close(): Promise<void>;
}
```

`DurableView` explicitly says "Plain values; no Harness objects cross this boundary" (`D/runtime.ts:52-68`).

`runDurableTui(source, controller, settings)` imports only runtime boundary types from `runtime.ts` (`D/tui.ts:47`); it never imports `Harness`, `Conversation`, or storage.

### 2. Session and storage

`openDurable()` first calls `selectSession(options.cwd ?? process.cwd(), options.continueSession ?? false)` (`D/runtime.ts:126`). `sessions.ts` canonicalizes the cwd, hashes it into `~/.pi/agent/experimental/durable-sessions/<sha256-24>`, creates a timestamp-UUID directory for a new run, or picks the newest matching one for `--continue`, then locks it with `proper-lockfile` (`D/sessions.ts:18-55`):

```ts
		release = await lockfile.lock(directory, {
			realpath: false,
			retries: { retries: 12, minTimeout: 1000, maxTimeout: 1000 },
		});
```

`created` (`D/sessions.ts:42`) controls whether initial model settings are applied. The database is `join(directory, "session.sqlite")` (`D/sessions.ts:55`), opened via `openNodeSqliteStorage(location.database)` (`D/runtime.ts:140`).

### 3. Where models, settings, HTTP, registry, and env come from

Order in `D/runtime.ts:130-150`:

1. `const modelRuntime = await ModelRuntime.create()` — pi's model/auth layer; credentials are shared with pi (`D/README.md:15-16`).
2. `const settingsManager = SettingsManager.create(location.cwd)` — pi's `settings.json`.
3. `configureHarnessHttp(settingsManager)` — `D/harness-setup.ts:19-22` applies proxy settings and configures the HTTP dispatcher.
4. `const settings = createHarnessSettings(settingsManager)` — live getters, `D/harness-setup.ts:25-49`.
5. `const registry = createCodingRegistry(settingsManager, location.cwd)` — `createRegistry()` then `CodingTools` then `createPiPrompt()`, `D/harness-setup.ts:52-56`.
6. `registry.install(Subagent)` — after the coding registry, before `Harness.open`, `D/runtime.ts:135`.
7. `Harness.open(await openNodeSqliteStorage(location.database), { models, registry, settings, requestSessionId, env, onReport }, context)`.

Exact load-bearing call (`D/runtime.ts:139-150`):

```ts
		harness = await Harness.open(
			await openNodeSqliteStorage(location.database),
			{
				models: modelRuntime,
				registry,
				settings,
				requestSessionId: createRequestSessionId(location.id),
				env: envs.env,
				onReport: (error) => report(error),
			},
			context,
		);
```

`HarnessOptions` fields are confirmed at `packages/durable/src/harness/types.ts:423-445`. `Harness.open()` rejects registries missing built-in tasks (`packages/durable/src/harness/harness.ts:410-424`), which is why they always start from `createRegistry()`.

`createRequestSessionId(location.id)` (`packages/coding-agent/src/experimental/request-session-id.ts:3-6`) returns:

```ts
	`${sessionId}:${purpose}:${conversationId}${purpose === "compaction" ? `:${taskId}` : ""}`
```

`env: envs.env` is an arrow function from `ExecutionEnvs` (`D/harness-setup.ts:68-75`) that memoizes one `NodeExecutionEnv` per cwd and shares it across conversations; `envs.cleanup(context)` disposes them at close (`D/harness-setup.ts:77-81`).

`onReport` is initially buffered into `pendingReports`, then replaced with a notice callback once view state exists (`D/runtime.ts:137-138,202-203`).

### 4. Root conversation

`D/runtime.ts:151-158`:

```ts
		const initial = location.created ? await findInitialAgentModel(settingsManager, modelRuntime) : undefined;
		const root = await harness.root(context, {
			agent: {
				cwd: location.cwd,
				...(initial?.model === undefined ? {} : { model: initial.model }),
				...(initial?.thinkingLevel === undefined ? {} : { thinkingLevel: initial.thinkingLevel }),
			},
		});
```

On a new session, model/thinking come from pi defaults (`D/harness-setup.ts:90-123`). On `--continue`, no override is passed, so stored `pi.agent` wins. The saved model is checked and warnings are emitted at `D/runtime.ts:325-330`. `root.id` is labeled `"main"`; other conversations get `"subagent <id>"` (`D/runtime.ts:159`).

### 5. Conversation discovery and view attachment

`D/runtime.ts:161-169` scans stored conversations in a commit and attaches one view:

```ts
			const page = await opened.commit((tx) => tx.scanConversations({}, 256, cursor), context);
			for (const { id } of page.items) summaries.push({ id, label: label(id), ...(await firstInput(opened, id)) });
			cursor = page.next;
		} while (cursor !== undefined);
		let current: Conversation = root;
		let conversation: AttachedReplicatedState<ConversationView> = await root.viewState(context);
```

`firstInput()` (`D/runtime.ts:100-112`) pages `conversation.entries({}, 256, cursor, context)` and uses the last `pi.user` entry as a one-line title; the root needs no title (`ROOT_CONVERSATION_ID` check at line 102).

`viewState()` is the only conversation view source used here. `watchEvents()` is **not imported or used** anywhere in `D/`. It exists in the durable package (`packages/durable/src/harness/events.ts:140`) and is documented at `packages/durable/README.md:351-365`.

`D/runtime.ts:204-219` connects Chord state and commit discovery:

```ts
		let unsubscribe = conversation.subscribe((value) => update({ conversation: value }));
		// Subagents appear as their conversations are created. A commit listener only records; it calls no Session API.
		const unsubscribeCommits = harness.subscribeCommits((publication) => {
			let conversations = state.conversations;
			for (const change of publication.changes) {
				if (change.type === "conversation") {
					conversations = [...conversations, { id: change.value.id, label: label(change.value.id) }];
				} else if (change.type === "entry" && change.value.kind === "pi.user") {
					const id = change.value.conversationId;
					conversations = conversations.map((summary) =>
						summary.id === id && summary.title === undefined ? { ...summary, ...titleOf(change.value) } : summary,
					);
				}
			}
			if (conversations !== state.conversations) update({ conversations });
		});
```

This respects the rule that `subscribeCommits()` listeners run on the Session line and must not call Session APIs (`packages/durable/docs/spec.md:1524-1530`).

`update()` batches bursts with `setImmediate` (`D/runtime.ts:185-196`), so rendering happens once per burst, off the Session line.

### 6. Controller and agent loop interaction

Commands are serialized by a promise queue (`D/runtime.ts:229-234`), except `abort()` (`D/runtime.ts:283-284`), which deliberately waits for idle rather than being queued:

```ts
		const command = (operation: () => Promise<void>): Promise<void> => {
			queue = queue.then(operation).catch(fail);
			return queue;
		};
```

`submit` steers or queues a follow-up and watches only submissions created by this process (`D/runtime.ts:235-254`):

```ts
		const watchAnswer = (submission: Submission): void => {
			void submission.wait(context).then((settled) => {
				if (settled.status === "unanswered" && settled.reason !== "aborted") {
					notice("error", `No answer: ${settled.reason}${settled.detail === undefined ? "" : ` ${JSON.stringify(settled.detail)}`}`);
			}
		}, fail);
		};
```

```ts
			submit: (text, whenBusy) =>
				command(async () => watchAnswer(await current.submit({ type: "input", content: text, whenBusy }, context))),
```

The app does not implement the generation loop. `submit()` admits `pi.user`; the built-in `pi.generation` task calls the model, creates one `pi.tool` task per tool call, waits for them, and continues (`packages/durable/README.md:92-99`; `packages/durable/src/harness/generation.ts:115,298-299,673`). Steering/follow-up placement comes from live settings (`D/harness-setup.ts:42-47`).

Manual compaction shows how the app consumes durable task receipts (`D/runtime.ts:255-282`): `current.compact()` returns a task ID; `opened.waitForTask(id, context)` yields the outcome; if a summary became a write submission, `opened.submission(submissionId, context)?.status(context)` distinguishes placed/queued/stale/no-op.

Model/thinking changes use stored per-conversation `configure()` (`D/runtime.ts:285-300`). `toggleTasks()` attaches `opened.taskGraph(context)` and its `subscribe()` (`D/runtime.ts:301-311`). `switchConversation()` reacquires a conversation by id, attaches a new view, disposes the old subscription/state, and retargets `current` (`D/runtime.ts:312-322`).

`harness.resume()` is called after all observers are set up (`D/runtime.ts:331-334`):

```ts
		// The task panel starts open; /tasks hides it.
		await controller.toggleTasks();
		// Recovered work from an interrupted turn continues now.
		harness.resume();
```

### 7. TUI attachment and rendering

`D/tui.ts:647-654`:

```ts
	const unsubscribe = source.subscribe(() => view.apply(source.current()));
	view.start();
	themes.applyFromSettings();
	view.apply(source.current());
	await exited;
	unsubscribe();
	themes.dispose();
	view.stop();
```

`DurableTui.apply()` (`D/tui.ts:278-311`) derives everything from the snapshot: `pi.live` streaming/tool slots, transcript entries, task graph, `pi.inbox`, notices, `pi.agent` thinking level, status line, footer usage/model, and then calls `requestRender()`. It has no recovery logic (`D/README.md:20-22`).

`#syncTranscript()` compares entry ids and rebuilds on compaction/reset head changes (`D/tui.ts:406-426`); `#addEntry()` maps `pi.user`, `pi.assistant`, `pi.tool-result`, `pi.compaction`, and `pi.reset` to pi-tui components (`D/tui.ts:428-465`); `#syncStreaming()` renders committed partials from `pi.live.generation.message` (`D/tui.ts:467-478`). A useful subtlety: tool cards created from streamed calls are reused by the final assistant entry, but calls that never ran get an "interrupted" result only if the stream had already shown them (`D/tui.ts:438-452`).

### 8. Shutdown

`close()` is idempotent (`D/runtime.ts:347-362`): unsubscribe view/tasks/commits, dispose the attached state, close the Harness, clean envs, and always release the directory lock:

```ts
				try {
					// Close writes no outcome: a running turn resumes with --continue.
					await opened.close(context);
					await envs.cleanup(context);
				} finally {
					location.release();
				}
```

The open failure path also closes the Harness and releases the lock (`D/runtime.ts:364-368`).

## Findings by file

### `D/README.md`

- **(a) Purpose:** User-facing description of this experiment.
- **(b) Flow:** One process owns model runtime, Harness, SQLite, and TUI; reuses pi's auth/settings/prompt/keybindings/theme/components. New sessions use pi defaults; `--continue` opens newest session for cwd. Sessions live under `~/.pi/agent/experimental/durable-sessions/<cwd-hash>/<session>/session.sqlite`.
- **(c) API:** Names `Conversation.viewState()` and built-in docs `pi.live`, `pi.inbox`, `pi.agent`, `pi.usage` (`README.md:23-25`); `subagent` child conversations and `/agents` switching (`:26-29`); `Harness.taskGraph()` panel (`:30-31`).
- **(d) Best practices:** Durability is a Harness property, not TUI logic (`:20-22`). Recovery is "reopen storage + resume," not replaying UI events. Settings are getters read at use (`:59-61`). HTTP dispatcher setup is required for provider streams (`:59-61`). Non-goals are explicit (`:66`).
- **(e) espec mapping:** Good baseline for a pipeline dashboard: one view of transcript + live tools + queue + task graph. No approval or PROVE concept is present; those must be added as stages/extensions.

### `D/harness-setup.ts`

- **(a) Purpose:** Reusable composition helpers for Harness policy and pi compatibility.
- **(b) Flow:** `configureHarnessHttp` → `createHarnessSettings` → `createCodingRegistry` → `ExecutionEnvs` → `findInitialAgentModel`, all consumed by `runtime.ts`.
- **(c) API:** `HarnessSettings` getters at `:25-49`; `createRegistry()`/`install()` at `:52-56`; `NodeExecutionEnv` and `EnvTarget` at `:59-82`; `ModelRef`/`ModelThinkingLevel` resolution at `:84-123`.
- **(d) Best practices:** Run policy is live and never stored: `get stream`, `get compaction`, `get retry`, `get steeringMode`, `get followUpMode` (`:27-47`). Extension order is deliberate: built-in tasks from `createRegistry()`, then coding tools, then pi prompt. The prompt is itself an extension, so stored conversations can select it by name.
- **(e) espec mapping:** Per-stage tools/instructions should be installed/selected in the registry and applied with `configure()` per conversation; settings getters are a natural place for global gate/verification policy without baking it into stored agent state.

### `D/main.ts`

- **(a) Purpose:** CLI adapter.
- **(b) Flow:** Parse args → `openDurable()` → `runDurableTui()` → `close()` in `finally`.
- **(c) API:** `OpenDurableOptions` only has `cwd?` and `continueSession?` (`D/runtime.ts:82-85`). No `--provider/--model` args are wired even though `findInitialAgentModel()` has a CLI branch (`D/harness-setup.ts:96-105`).
- **(d) Best practices:** CLI knows nothing about Harness, Chord, storage, or rendering; lifecycle cleanup is centralized.
- **(e) espec mapping:** For espec, this is the seam where a CLI could be replaced by a daemon/server while reusing the same `openDurable()`-style composition root.

### `D/prompt.ts`

- **(a) Purpose:** pi's system prompt reproduced as a pi-durable extension.
- **(b) Flow:** `createPiPrompt(settings, fallbackCwd)` caches `contextFiles` and `skills` per cwd (`:27-39`), caches built sections per `PromptInput` in a `WeakMap` (`:41-49`), derives cwd and selected tool names from the request (`:50-67`), and returns one extension with seven sections (`:69-73`).
- **(c) API:** `defineExtension`, `section`, `PromptInput`; section callback `(input) => build(input)[key]` with `{ tag: false }` because `buildSystemPromptSections()` already emits tags (`:69-72`).
- **(d) Best practices:** One build per request keeps all sections mutually consistent. Resources load once per directory like pi at startup. Prompt content follows the agent's actual selected tools rather than a static list.
- **(e) espec mapping:** Stage identity can be carried by per-conversation `instructions` or a small extension; avoid nondeterministic section output because it defeats prompt caching (`packages/durable/README.md:199-204`).

### `D/runtime.ts`

- **(a) Purpose:** Composition root and presentation-safe facade.
- **(b) Flow:** Session selection → model/settings/HTTP/registry/env → `Harness.open` → root conversation → conversation summaries → view state + commit listener → controller → task graph → resume → close.
- **(c) API:** `Harness.open`, `harness.root`, `conversation.viewState`, `conversation.subscribe`, `harness.subscribeCommits`, `harness.taskGraph`, `conversation.submit`, `conversation.configure`, `conversation.compact`, `conversation.abort`, `harness.conversation`, `harness.waitForTask`, `harness.submission`, `harness.resume`, `harness.close`.
- **(d) Best practices:** Plain view/controller boundary (`:52-80`); no Harness objects cross. `const opened = harness` (`:160`) is used inside closures after narrowing. Command serialization (`:229-234`). `onReport` buffering avoids losing early errors (`:137-138,202-203`). Task graph is attached only when needed and disposed on toggle/close (`:221-227,301-311`). Saved agent config is validated against the live model runtime (`:325-330`).
- **(e) espec mapping:** This is the direct model for an espec orchestrator: root job conversation; additional stage conversations discovered through `scanConversations`/commit changes; a controller that routes human commands to the currently shown conversation; durable task graph as pipeline state. Human gate would be a new controller action plus a durable submission/task, not a local UI boolean.

### `D/sessions.ts`

- **(a) Purpose:** Session directory and lock management.
- **(b) Flow:** `selectSession(cwdInput, continueSession)` resolves cwd, hashes it, creates/reuses a directory, locks it, returns `SessionLocation` with `id`, `directory`, `database`, `cwd`, `created`, and `release()`.
- **(c) API:** Uses `getAgentDir()` from `../../config.ts`; no pi-durable API, but supplies `openNodeSqliteStorage(location.database)` and `requestSessionId: createRequestSessionId(location.id)`.
- **(d) Best practices:** `realpath` avoids alias duplication. Directory names sort chronologically (`Date.now().padStart(13,"0") + uuid`). Lock is app-level because durable storage explicitly has no cross-process locking (`packages/durable/README.md:519`).
- **(e) espec mapping:** One espec run should map to one locked session directory; resumed runs must use the same storage and request IDs so RED/GREEN/PROVE stages do not duplicate side effects.

### `D/subagent.ts`

- **(a) Purpose:** Foreground subagent extension.
- **(b) Flow:** Model calls `subagent(task)` → tool commits child creation and ownership → publishes `details.conversationId` → submits the task with a deterministic request ID → waits → reads the child's final assistant entry → returns its text as the tool result.
- **(c) API:** Full definition at `D/subagent.ts:24-55`; load-bearing part:

```ts
			replay: "safe",
			execute: async (args, api, context) => {
				const child = await api.commit(async (tx) => {
					const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0];
					if (existing !== undefined) return existing.id;
					// Starts as a copy of this conversation's agent; without this extension it cannot delegate further.
					const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
					await configure(tx, created.id, { extensions: { remove: [Subagent] } });
					return created.id;
				}, context);
				await api.details({ conversationId: child }, context);
				const handle = (await api.conversation(child, context))!;
				const request = { type: "input", content: args.task, requestId: `subagent:${api.taskId}` } as const;
				const settled = await (await handle.submit(request, context)).wait(context);
```

Answer extraction is deterministic (`D/subagent.ts:13-17`):

```ts
	const entry = await api.commit((tx) => tx.entry(AssistantEntry, answer), context);
```

- **(d) Best practices:** `replay: "safe"` plus ownership-index lookup and a derived `requestId` make restart idempotent. `api.details()` exposes the child to UIs through `pi.live` tool details; `D/tui.ts:291-294` renders "Subagent N is working. /agents switches to it." `configure(remove: [Subagent])` prevents unbounded delegation; the child inherits the parent's agent otherwise (`packages/durable/README.md:208`). Abort/failure cascades to owned work (`packages/durable/README.md:433-435`).
- **(e) espec mapping:** RED and GREEN map cleanly to child conversations with distinct `configure()` loadouts and a deterministic `requestId` such as `red:${taskId}`. Promote can read the final answer via `AssistantEntry` instead of trusting free-form model output. For a human gate, use the same "task owns a conversation, awaits a submission" shape but make the submission come from a human controller action.

### `D/tui.ts`

- **(a) Purpose:** Rendering and input layer using pi's interactive components.
- **(b) Flow:** `runDurableTui()` sets terminal capabilities/theme, constructs `DurableTui` with handlers, mounts selectors on demand, subscribes to the view source, starts the alternate screen, applies the initial snapshot, waits for exit, then unsubscribes/disposes.
- **(c) API:** pi-durable types only: `ConversationId`, `EntryRecord`, `InboxState`, `LiveState`, `TaskGraph`, `TaskGraphNode`, `UsageState` (`D/tui.ts:2-10`). It reads docs by key, e.g. `view.conversation.docs["pi.live"]` (`:279`), `pi.inbox` (`:303`), `pi.agent` via `agentOf` (`:305,377`), and `pi.usage` (`:378`). It calls only controller methods from handlers (`:621-639`).
- **(d) Best practices:** No reducer of durable state; the renderer is a pure projection of committed values. Keybindings are configurable actions (`app.clear`, `app.model.select`, `app.thinking.cycle`, `app.tools.expand`, `app.message.followUp`), not hardcoded key checks (`:192-208`). Theme resolution is handled by `InteractiveThemeController` (`:641-654`). Rebuild-on-head-mismatch avoids stale components after compaction/reset (`:406-426`).
- **(e) espec mapping:** The task tree renderer (`D/tui.ts:313-334,509-519`) is directly reusable for an espec pipeline view: status, wait edges, abort flags, background flag, and owned conversations. For multiple clients, replace the local `DurableViewSource` with replicated `viewState()`/`watch()` states; the renderer itself need not know about durable tasks.

## Durable docs skim

- The only dedicated coding-agent doc for this experiment is `D/README.md`; `packages/coding-agent/README.md` and `packages/coding-agent/docs/*.md` have no durable tutorial. Incidental mentions are `docs/extensions.md:225` and `docs/rpc-commands.md:691`.
- `packages/coding-agent/src/experimental/vacation/README.md:1` describes a derived app that replaces coding tools/prompt with a vacation planner; `vacation/vacation.ts:65-103,110-126` is a useful adjacent pattern: a background durable task owns a child conversation, waits with a request ID, then posts a report to the main conversation as a `whenBusy: "followUp"` input with another request ID. That is close to an espec PROVE reporter.
- `packages/coding-agent/src/experimental/services/README.md:21-43` is the team's multi-client direction: `AgentController` is a presentation-safe façade, `Transcript` serves `Conversation.viewState()` directly, the worker keeps no reducer, Chord carries exact per-client frames, and subagents/tree navigation/older history remain deferred.
- `packages/durable/README.md:259-287` explains `viewState()` and `watch()`; `:289-317` covers steering/follow-up/write queues; `:351-365` covers `watchEvents()`; `:367-393` covers hooks; `:397-435` covers subagents; `:471-486` covers `taskGraph()`.

## Open questions for espec design

1. Human gate representation is not implemented here. Decide whether approval is a durable document plus hook `block` (see `packages/durable/README.md:367-393`, `docs/spec.md:2525-2527`) or a task waiting on a human submission into a gate conversation. The latter fits the subagent ownership pattern better but needs a UI/controller action.
2. `watchEvents()` is absent from this app. For multi-client observation, choose between local `viewState()` snapshots, exact-frame `watch()`, or event streams; `services/README.md:28` suggests the team's preferred service-level path is replicated state with per-client dictionaries.
3. PROVE side effects and replay policy are unspecified. Use `replay: "safe"` only for idempotent checkers; otherwise let the interrupted result be delivered and re-run under a new request ID.
4. One storage has one owner at a time (`packages/durable/README.md:519`; `D/sessions.ts:48-51`). Multiple observers should attach through a server/worker or watches, not by opening the same SQLite file in two processes.
5. Fork/promotion semantics need a choice: `configure()` changes a live conversation's agent, while `fork()` creates a branch with the parent's agent at an entry (`packages/durable/README.md:395,487-516`). Espec should state which artifact counts as "promoted."
6. The CLI model override branch in `D/harness-setup.ts:96-105` is unused by `D/main.ts:6-13`; confirm whether espec needs explicit model selection at launch.

NOTE: this recon was done against v1.0.0 sources. Several APIs used here (`viewState()`, `subscribeCommits()`, `taskGraph()`, `watchEvents()`) were removed/renamed by 1.5.0 — see `06-version-delta-v1-to-v1.8.md` for the current shapes.
