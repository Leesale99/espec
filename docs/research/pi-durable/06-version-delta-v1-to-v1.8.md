# Research: pi-durable API delta, v1.0.0 → installed v1.8.0

Provenance: CHANGELOG.md and dist typings of the installed @earendil-works/pi-durable@1.8.0 at /Users/aleksrdvn/Projects/espec/node_modules/@earendil-works/pi-durable (cross-checked against the v1.0.0 clone at /Users/aleksrdvn/Projects/durable-code-agent).

Let `$D` = `/Users/aleksrdvn/Projects/espec/node_modules/@earendil-works/pi-durable`.

## 1. Summary

The installed package is **1.8.0** (`$D/package.json:3`). Much of the v1.0.0 vocabulary is stale: **`watchEvents()` was removed** (1.5.0), there is **no `Thread` type** (canonical handle is `Conversation`), `Conversation.submit(tx, draft)` became **`admit(tx, draft)`** (1.6.1), and most result unions became **tagged with `kind`** (parks, `Wrap`, `onYield`, `beforeCompact`, `SignalState`, `CommitResult`, `FileChange`, `SessionEnd`, `Report`, `WatchCall`/`WatchEnd`). Tool schemas moved from TypeBox to **pi-schema JSON Schema** (1.5.0), and `FileSystem` now requires **`flushDir`** (1.8.0).

A design built on 1.8.0 should target the current names below: `Conversation.watch(context, window?)`, `ConversationTranscript`, `defineTool({ replay: "safe" })`, tagged `ToolPark`, `defineSignal`, `harness.signal()`/`harness.wake()`/`HarnessOptions.onWake`, `HookTask`/`hookTask()`, `beforeProviderRequest`, `afterRun`, `observe*`, and `CompactionTask`.

## 2. Key files

- `$D/CHANGELOG.md:3` — 1.8.0 breaking change (`flushDir`) and migrations; `:24` 1.7.0 (empty); `:26` 1.6.1 tagged unions/renames; `:43` 1.6.0 signals/parks/hook tasks; `:76` 1.5.1; `:94` 1.5.0 large API break (watchEvents removal, pi-schema, tagged watches/reports); `:280` 1.4.0; `:336` 1.2.0; `:376` 1.1.0; `:402` 1.0.4; `:420` 1.0.3; `:458` 1.0.0.
- `$D/dist/harness/harness.d.ts:18` — `Harness.open()`.
- `$D/dist/harness/types.d.ts:721` — `HarnessOptions`; `:851` `Conversation`; `:986` `HookApi`; `:1006` `GenerationHooks`; `:1099` `ToolHooks`; `:1126` `CompactionHooks`; `:137` `ToolControl`; `:157` `ToolExecutionResult`; `:203` `ToolPark`; `:226` `ToolExecutionApi`; `:350` `ToolRegistration`; `:916` `ConversationWatch`; `:918` `Harness`.
- `$D/dist/types.d.ts:47` `DocumentSemantics`; `:62` `CommonDocDefinition`; `:141` `ReportInfo`; `:209` `NextTaskState`; `:234` `TaskRuntime`; `:330` `TaskDefinition`; `:371` `JoinPolicy`; `:378` `WakeReason`; `:391` `TaskOptions`; `:632` `TaskState`; `:941` `Tx`; `:1018` `DocumentWatch`; `:1035` `Observer`; `:1060` `DocumentObserver`; `:1096` `Session`; `:1154` `CommitResult`.
- `$D/dist/documents.d.ts:9` — `defineDoc`/`defineDocFamily` overloads.
- `$D/dist/tasks.d.ts:3` — `defineTask`.
- `$D/dist/signals.d.ts:11` — `SignalToken`; `:16` `SignalDefinition`; `:26` `SignalState`; `:48` `defineSignal`.
- `$D/dist/entries.d.ts:5` — `defineEntry` and built-in entry tokens.
- `$D/dist/harness/define.d.ts:3` — `defineExtension`, `defineTool`, `section`, `hook`, `hookTask`, `wrapTool`, `wrapSection`.
- `$D/dist/harness/view.d.ts:9` — `ConversationView`; `:27` `ConversationWindow`.
- `$D/dist/harness/task-graph.d.ts:9` — `TaskGraphState`; `:40` `TaskGraphWatch`.
- `$D/dist/harness/transcript.d.ts:39` — `ConversationTranscript`.
- `$D/dist/harness/compaction.d.ts:28` — `CompactionTask`; `:36` `createCompaction`.
- `$D/dist/env/index.d.ts:168` — `FileSystem`; `:174` `flushDir`; `:285` `ExecutionEnv extends FileSystem, Shell`.
- `$D/dist/testing/index.d.ts:1` — shipped testing utilities.
- `$D/dist/tools/index.d.ts:1`, `$D/dist/tool-search/index.d.ts:1` — shipped tool/extension packages.
- Chord watch contract: `@earendil-works/chord/dist/watch.d.ts:9` (`WatchEnd`), `:22` (`WatchCall`), `:42` (`WatchHandle`).

## 3. CHANGELOG delta, 1.0.0 → 1.8.0

### 1.8.0

**Breaking**
- `FileSystem` now has a **required** `flushDir(path, context)`: flushes one directory's list of names. POSIX: open read-only with `O_DIRECTORY` and fsync; Windows: open with write access and flush. A non-directory fails with `not_directory`. A `JsonlStorage` with `fsync: true` over a pi-env `RemoteExecutionEnv` needs a daemon with `flushDir`; an older one fails open with `not_supported`.
- Indexed strings — task kinds, submission request IDs, document kinds and keys — are stored as **plain text**, not JSON string literals: queries now say `kind = 'pi.tool'`. `SqliteStorage` migrates schema to v3; `StoreStorage` migrates `tasks`/`submissions` to v2 and rewrites old document addresses at **every open**. Lone surrogates/NUL are refused: `defineTask`/`defineDoc`/`defineDocFamily` kinds; `Tx.createSubmission()`/`Tx.submissionByRequest()` request IDs; direct Session reads fail only that read with `StorageRequestError`.

**Added / notable**
- Second image processor, `@earendil-works/pi-images` (`createPiImages`, node variant `createNodePiImages({ worker, idleMs, onDropped })`, `createCloudflarePiImages()`).
- Fixed: Photon re-encodes mislabeled bytes; Node Photon copies caller `Buffer`s; JSONL flushes directory names around markers/reclamation; SQLite binds scans with `BOUND_LIMIT`; **fixed `observeConversation()`/`observeTaskGraph()` retaining each observer's first revision**; codemode warns on truncated schema-less results; Git Bash shell commands on Windows.

### 1.6.1

All seven entries are breaking:
- **Parks tagged**: `{ kind: "sleep", checkpoint?, until?, signals? }` or `{ kind: "wait", checkpoint?, on, policy }`, flat, replacing `{ sleep: {...} }` / `{ wait: {...} }`. A result has no `kind`; distinguish by `returned.kind`.
- **`Wrap` tagged**: `{ kind: "tool", tool, wrap }` / `{ kind: "section", section, wrap }`; build with `wrapTool()`/`wrapSection()`.
- **`onYield` results tagged**: `{ kind: "continue", continue }` / `{ kind: "tasks", tasks }`. A task's `YieldDecision` remains `{ continue? }`.
- **`beforeCompact` results tagged**: `{ kind: "decline" }` / `{ kind: "summary", summary }`.
- `Conversation.submit(tx, draft)` and `ConversationHandle.submit(tx, draft)` → **`admit(tx, draft)`**; `submit(draft, context)` unchanged.
- **`SignalState` tagged**: `{ kind: "value", value }` / `{ kind: "expired" }` (stored signal memos keep their shape).
- **`CommitResult` tagged**: `{ kind: "stored", stored }` / `{ kind: "refused", stored, refused }`.
- Fixed: Windows Git detection via `git var GIT_SHELL_PATH`; linear text-line rescan.

### 1.6.0

**Breaking**
- `RunEndTask` / `runEndTask` → **`HookTask` / `hookTask()`**, because `afterTools` and `onYield` also request tasks.
- A tool `execute()` returns `Promise<ToolExecutionResult | ToolPark>`; callers/wrappers/tests must handle parks; widen `Promise<ToolExecutionResult>` annotations.
- `until` is **optional** on sleeping `TaskState` / `TaskInspection` / `TaskGraphState`.
- `durationMs` now spans tool task `startedAt` → result, including hooks, parks, crash downtime, reruns; results that never executed have one too.
- `pi.tool` v4, `pi.generation` v3; older Harness blocks these (`task_too_old`) and treats sleep-without-`until` as due.
- Code-mode namespaces come from **`Extension.namespace: ToolNamespace = { name, description, instructions? }`**; `CodemodeNamespace`, `prefix`, `namespaceOf`, `CodemodeToolOptions.namespaces` removed; `namespacesOf(extensions)` added.

**Added / notable**
- **Signals**: `defineSignal({ name, version, schema, migrate? })`, `harness.signal(taskId, token, key, value, context)`, `tx.signal()` → `delivered|duplicate|invalid|closed|not_found`; `readSignal()` on `TaskRuntime`, `HookApi`, `ToolExecutionApi`; sleeps wait on signals; `policy: "any"` wakes on one terminal task; `state.wake: WakeReason` (`time|expired|signal|tasks`).
- **Tools that park**: `execute()` may park and rerun with `api.wake`/`api.checkpoint`; `cancel(args, api, context)` cleans up aborted parked work; invalid parks end `invalid_park`; wrappers never park.
- `executeTool(name, args, context, { wait: false })` → `{ taskId, result(context) }`; `api.createTask()` with `key` reattaches on rerun/wake; after a wake keys are required; `abandonOnRestart` children survive restarts.
- `SubmissionDraft.notify: { taskId, key }` delivers built-in `SubmissionSettled`.
- `beforeTool` may return `{ sleep: { until?, signals? } }` to gate a call; `HookApi.now()`.
- `afterTools` / `onYield` tasks; `AfterToolsDecision { terminate?: true }`; `YieldDecision { continue? }`.
- `@earendil-works/pi-durable/images/fit`: `createFitImagesExtension(processor)`, `fitImage`, `fitImages`, `imageLimits(model)`; `onAbort: "keep"` on inputs. Examples 38–47.

### 1.5.1

No breaking. Added `Tx.submission(id)`, per-conversation `configure({ compaction })`, read-only JSONL (`{ readOnly: true }`); `SqliteStorage.commit()` batching improved.

### 1.5.0

**Breaking (all listed in changelog)**
1. Tool schemas are JSON Schema via **`@earendil-works/pi-schema`**; `parameters`/`structuredOutputSchema` accept any JSON Schema; args typed by pi-schema `Static` (`ToolArgs<TParameters>`); `typebox` removed. Migration: `Type.Object({ n: Type.Number() })` → `obj({ n: num() })`.
2. `SqliteExecutor` gains `runCounted(sql, ...params)`; custom `SqliteDatabase` must add it.
3. `Storage.commit()` becomes group commit: `commit(batches, receive, context)` → `CommitResult`; replaces `commit(writes, adopt, context)`; optional `publishing(publish, context)`; direct test seeding uses `commitWrites(storage, writes, context)` from `/testing`.
4. `Storage.mintId()` narrowed to IDs greater than every ID minted/stored, including across reopen.
5. Watches use Chord `WatchHandle`/`WatchEnd`; reasons now `stopped|cancelled|ended|listener_error|failed` (`ended` was `session_closed`, `failed` was `session_failed`); `retired` end removed; ended watches drop all references.
6. Watch listeners take **one change object** before context: `start(async ({ value, ops, retired }, context) => …)`.
7. Document watches follow their address; `DocumentWatch<T> = WatchHandle<Readonly<T>>` (no `null`); retirement is a value call with `retired: true`, last value, no ops; recreation on same watch; absent acquire still `undefined`; task-document watch ends `ended` after its task's retirement call.
8. Document/view/task-graph watches fold commits made while a listener runs: newest value + folded ops + newest context; >10,000 pending ops → one root replacement.
9. Removed `Session.documentState()`, `Conversation.viewState()`, `Harness.taskGraph()`, and `DocumentState`; use `watchDoc()`, `Conversation.watch()`, `Harness.watchTaskGraph()`.
10. Partial answers / running tool output use deferred commits (`CommitPersistence`); storage sees them with the next `pi.live` read or within `settings.progress.persistWithinMs` (default 1,000). `subscribeCommits()` no longer sees every partial; set `persistWithinMs: 0` for old behavior.
11. `FileSystem.watch()` change type renamed `WatchChange` → **`FileChange`** in `/env`.
12. `HostCallback` gains `"telemetry"`.
13. `ConversationView.entries` is a **window** over fork-aware history; head markers stay in place; 50 initial, splice down to 50 after >100; `before` added. Active model transcript is `Conversation.context()`; long transcript via `ConversationTranscript`/`Conversation.entries()`.
14. `Conversation.watch(context, window?)` and `Harness.observeConversation(id, observer, context, window?)` take `ConversationWindow` (`from`, `min` default 50, `max` default `2*min`); invalid bounds → `RangeError`.
15. `pi.live` no longer empty after a run ending without an answer; test `run === undefined`.
16. **`watchEvents()` removed**, with `AgentEvent`, `AgentEventStream`, `SnapshotEvent`, `MessageChange`, `ToolEventCall`, and spec §9.4. Replacement: `Conversation.watch()` + `ConversationTranscript`.
17. Restart-limited tasks no longer park; they end visibly. `Harness.retryTask()`, blocked reason `restart_limit`, and `task_parked` report removed.
18. In-flight model request at host death is charged to retry, not resent on open; run ends `runFailure` `interrupted`; deferred poll likewise.
19. Watch listeners/observers take tagged Chord shapes: `WatchCall` has `{ kind: "value", value, ops, retired }`; `WatchEnd` tagged by `kind`; acquisition abort ends `aborted`.
20. `Observer<T>` shape: `advance(call: WatchCall<T>, context)` and `end(end: WatchEnd)`.
21. `subscribeCommits(listener)` → `observeCommits(observer)` returning `{ detach() }`.
22. `onReport(report)` takes **one `Report`**: `ReportInfo` fields tagged by **`kind`** (was `type`), plus `error`; `session_failed` → `storage_failed`; `task_outdated` reasons `task_too_old` / `migration_failed`.
23. `DocumentCommitChange` tagged: `{ type: "document", kind: "change", … }` / `{ kind: "retire", … }`.
24. `CompactionStatus.reason` / `CompactionFailure.reason` → **`trigger`**; `pi.live` v2 migration.
25. `TaskInspection.state.kind === "pending"` (was `"ready"`).
26. `FileChange` tagged: `{ kind: "paths", paths }` / `{ kind: "overflow" }` / `{ kind: "failed", error }`; `FileWatcher.close()` → `stop()`.
27. `SessionEnd` tagged: `{ kind: "closed" }` / `{ kind: "failed", error }`.
28. `ReportFrom` tagged: `{ kind: "extension", extension? }` / `{ kind: "host", callback }`.
29. `afterTool` runs on **every result a tool task writes**, including Harness-written error results; diagnostics distinguish them; `structuredOutput` dropped on Harness-written results; `control` only on completed calls.
30. Calls to tools not offered get a `pi.tool` task with `unoffered: true`; `pi.tool` v3 / `pi.generation` v2.
31. `SubmissionRecord` gains `type: "continue"` (placed without `entry`, done with `answer`, unanswered); narrowing by `status` alone no longer guarantees `entry`; `ConversationHandle.submit()` takes any `SubmissionDraft`.
32. `RunFailureReason` gains `nothing_to_answer`, `turn_limit`.
33. `pi.live.run.turns` required; `pi.live` v3.
34. Session close ends synchronous observers `failed` with `"session closed"` (not `ended`) so Chord adapters follow the next Session; watches still end `ended`.

**Added / notable**
- `StoreStorage` (`/storage/store`), deferred commits, synchronous `observeDoc`/`observeConversation`/`observeTaskGraph` observers, `registryReader()`, continue submissions, `AgentState.maxTurns`, `whenIdle: "reject"`, transactional `submit(tx, draft)` (renamed to `admit` in 1.6.1), `HookApi.entry()/entries()`, `TaskRuntime.entries()`, run-end tasks (renamed `hookTask` in 1.6.0), `beforeProviderRequest()`.
- Changed: group commit and publication model; no storage reads on normal runs; scheduler scaling; `subscribeCommits()` listener semantics.
- Fixed: transcript memory retention, nested-call output slices, stored assistant `thinkingLevel`, `__proto__` pollution, compaction failure handling, watcher listener errors.

### 1.4.0

**Breaking**
- `TaskRuntime.sleep()` removed → `sleepUntil(until, checkpoint, context)` or `runtime.commit()` returning `{ status: "sleeping", until, checkpoint }`; move post-wait work to next phase. `setTimer()` paces work inside a phase.
- Tasks gain `sleeping` status in `TaskState`, `TaskGraphState`, `TaskInspection`.
- SQLite migrates to schema v2 automatically; older Harness cannot reopen.
- Hand-built `TaskRuntime`/`ToolExecutionApi` objects must add `sleepUntil()`, `setTimer()`, `now()`.
- Crash-loop guard: cut off 5 times (default `settings.restartLimit`) → blocked `restart_limit`; `Infinity` restores old behavior.
- `defineDoc()`/`defineDocFamily()` require explicit `checkpointWhen`; no default.

**Added / notable**
- `IndexedDbStorage`; telemetry (`DURABLE_TELEMETRY_SCHEMA`, propagation, metrics); `settings.compaction.modelOverrides`; durable sleeps; `HarnessOptions.setTimer`/`now`, `ToolExecutionApi.now`, `Harness.wake()`/`onWake`; crash-loop guard; `onReport(error, info)` + `TaskRuntime.report(error, from)`; `settings.afterFailedRun`; task graph `blocked`; `HarnessOptions.identity`; `models`/`settings` accept functions. Changed: `ToolControl.terminate: boolean`.

### 1.3.0

No breaking. Added `SqliteStorage.open(database, { prefix })` and sqlite node/cloudflare forwarding; Cloudflare DO adapters coordinate; fixed system baseline ordering after compaction/reset; `toBase64` heap use.

### 1.2.0

**Breaking**
- `ToolTaskInput`/`ToolTaskResult` tagged: `{ kind: "model", … }` / `{ kind: "nested", … }`; `pi.tool` v2.
- `ToolExecutionResult.content` → **`output`**, alongside new `structuredOutput`.
- `bash`/`powershell` return error result with `exit_code` diagnostic instead of throwing.
- Any Storage throw (including reads) fails the Session; `StorageRejected` removed; `StorageRequestError` invalid request fails only that read.
- Throwing `subscribeCommits()`/`subscribeClose()` listeners are reported, not propagated.
- Display-only write submission (only `kind`/`data`) is appended and settled `done` immediately, even mid-run.

**Added / notable**
- `ExecutionEnv.listFiles`; input `entry: { kind, data }`; `Session.closed`; nested `api.executeTool()` with `NestedCallDoc`; structured tool output; `ToolRegistration.callers`, `modelTools`, `deferred`, `tool_search`; `codemode`; `read` images + `/images` processors; `pi.live.compactionFailure`.

### 1.1.0

**Breaking**
- Storage must honor `order` on conversation/entry/task/submission queries and continue cursors in that order.
- `TaskRuntime.context(conversationId, context, { at })` replaces positional `at`.

**Added / notable**
- `models` on `ToolExecutionApi`/`HookApi`; `Conversation.context(context, { at })`; `ScanOrder`; `startedAt`/`endedAt` on tasks; `durationMs` on tool results/assistant messages; `openDurableObjectSqliteStorage`; `settings.contextRetentionMs`; runtime context caching.

### 1.0.4 / 1.0.3 / 1.0.2 / 1.0.1 / 1.0.0

- 1.0.4: `NodeExecutionEnv.watch()` fails `permission_denied` for unreadable targets; env conformance checks symlinks, recursive overlap, directory replacement. `createPowerShellTool()` in `/tools`.
- 1.0.3: `FileSystem` requires `openBinaryReader()`/`openDirReader()`; `BinaryReader` requires `scanLines()`; `FileSystem` requires `watch()`; `Shell.exec()` accepts `string | string[]`, `onOutput` gains a third `ShellOutputInfo` argument.
- 1.0.2: fixed provider session UUIDs.
- 1.0.0: initial release.

## 4. Current 1.8.0 API shapes

### 4.1 `Harness.open`, `HarnessOptions`, `FileSystem`

`$D/dist/harness/harness.d.ts:18-21`:

```ts
export declare const Harness: {
    /** Open a Harness over storage. The registry may keep changing while the Harness runs. */
    open<Tool extends ToolRegistration>(storage: Storage, options: HarnessOptions<Tool>, context: Context): Promise<Harness>;
};
```

`Context` is Chord's `Context` (`@earendil-works/chord/context`). `HarnessOptions` — `$D/dist/harness/types.d.ts:721-791`:

```ts
export type HarnessOptions<Tool extends ToolRegistration = ToolRegistration> = {
    readonly telemetry?: TelemetryContext;
    readonly models: Models | (() => Models);
    readonly identity?: ClientIdentity;
    readonly registry: RegistryReader<Tool>;
    readonly settings?: HarnessSettings | (() => HarnessSettings | undefined);
    /** Builds a conversation's environment at each use. Never called on the Session line; may be async. */
    readonly env?: (target: EnvTarget, context: Context) => ExecutionEnv | undefined | Promise<ExecutionEnv | undefined>;
    /**
     * Runs in every commit that creates or forks a conversation, raw `tx.createConversation()` included, after the
     * built-in `pi.*` documents and before the conveniences apply `agent` and run `init`. A fork already has its copies.
     * Table reads throw `ReadAfterWrite`, as in `init`; a throw fails the creating commit.
     */
    readonly conversationCreated?: (tx: Tx, conversation: ConversationRecord) => void | Promise<void>;
    readonly now?: () => number;
    readonly setTimer?: SetTimer;
    readonly onWake?: (wake: Wake) => void;
    readonly onReport?: (report: Report) => void;
    readonly readOnly?: boolean;
};
```

Supporting types (`$D/dist/harness/types.d.ts:715-719`, `:793-796`; `$D/dist/types.d.ts:177-179`):

```ts
export type EnvTarget = {
    readonly conversationId: ConversationId;
    /** The conversation's agent `cwd`. */
    readonly cwd?: string;
    readonly read: DocumentReader;
};

export type Wake = {
    readonly active: boolean;
    readonly at?: number;
};

/** One report to `HarnessOptions.onReport`: what it is about (`ReportInfo`, by `kind`) and the `error` reported. */
export type Report = ReportInfo & {
    readonly error: unknown;
};
```

**`FileSystem` is not a `HarnessOptions` field.** It is supplied through `HarnessOptions.env` → `ExecutionEnv` (`$D/dist/env/index.d.ts:285`: `ExecutionEnv extends FileSystem, Shell`). `FileSystem` requires `flushDir` (1.8.0); `FileChange` is tagged (`{ kind: "paths" | "overflow" }` / `{ kind: "failed", error }`) and `FileWatcher.stop()` replaces `close()`.

### 4.2 `Conversation` — no `Thread`

`$D/dist/harness/types.d.ts:851-916`. There is **no `Thread`/`thread` type** in the 1.8.0 typings. Current handle is `Conversation`, stateless, compared by `id`:

```ts
export interface Conversation {
    readonly id: ConversationId;
    agent(context: Context): Promise<Agent>;
    configure(change: AgentChange, context: Context): Promise<void>;
    submit(submission: SubmissionDraft, context: Context): Promise<Submission>;
    admit(tx: Tx, submission: SubmissionDraft): Promise<SubmissionId>;
    reset(handoff: string | undefined, context: Context): Promise<void>;
    compact(instructions: string | undefined, context: Context): Promise<TaskId<CompactionResult>>;
    commit<T>(change: (tx: Tx) => T | Promise<T>, context: Context, options?: CommitOptions): Promise<T>;
    context(context: Context, options?: { readonly at?: EntryId; }): Promise<ContextView>;
    entries(query: Omit<EntryQuery, "conversationId">, limit: number, cursor: Cursor | undefined, context: Context): Promise<Page<EntryRecord, Cursor>>;
    fork(at: EntryId, options: ConversationCreateOptions, context: Context): Promise<Conversation>;
    abort(context: Context, options?: ConversationAbortOptions): Promise<void>;
    waitForIdle(context: Context): Promise<void>;
    watch(context: Context, window?: ConversationWindow): Promise<ConversationWatch>;
}
export type ConversationWatch = WatchHandle<ConversationView>;
```

`ConversationHandle` (`harness/types.d.ts:122`) is the invocation-bound variant used by tasks/tools: `id`, `submit`, `admit`, `abort`, `waitForIdle`.

**submit vs admit**: `submit(draft, context)` is the normal durable admission returning `Submission`. `admit(tx, draft)` is the in-commit form returning `SubmissionId`; it must be called before the commit's first table write or it throws `ReadAfterWrite`. The old 1.5.0 name `submit(tx, draft)` was renamed in 1.6.1. `SubmissionDraft` is a union of `input` (`whenBusy?: "steer" | "followUp" | "reject"`, `whenIdle?: "reject"`, `onAbort?: "withdraw" | "keep"`, optional `entry: InputEntry`), `write` (`entry: EntryDraft`), and `continue`; plus `requestId?` and `notify?: { taskId, key }` (`SubmissionNotify` delivers the built-in `SubmissionSettled` signal).

**fork**: still `conversation.fork(at, options, context)`; `options` is `ConversationCreateOptions` (`ownership`, `agent?`, `init?`). `fork: "asOf" | "current" | "initial"` remains a **document** option (§4.3), not a conversation method argument. `Conversation.context(context, { at })` gives the same derived view a fork would start with without creating a conversation.

**viewState status**: `Conversation.viewState()`, `Session.documentState()`, `Harness.taskGraph()`, and `DocumentState` were **removed in 1.5.0**. Replacements are `Conversation.watch()`, `watchDoc()`, `watchTaskGraph()`.

### 4.3 `defineDoc` / `defineDocFamily`

`$D/dist/types.d.ts:47-76`:

```ts
export type DocumentSemantics = {
    readonly scope: "session";
    readonly history?: never;
    readonly fork?: never;
} | LatestConversationSemantics | RewindableConversationSemantics | {
    readonly scope: "task";
    readonly history?: never;
    readonly fork?: never;
};

/** Conversation document that retains only its current state. */
export type LatestConversationSemantics = {
    readonly scope: "conversation";
    readonly history: "latest";
    readonly fork: "current" | "initial";
};

/** Conversation document whose history remains addressable for as-of reads. */
export type RewindableConversationSemantics = {
    readonly scope: "conversation";
    readonly history: "rewindable";
    readonly fork: "asOf" | "current" | "initial";
};

/** Definition fields shared by singleton documents and document families. */
export type CommonDocDefinition<T extends JsonObject> = {
    readonly kind: string;
    readonly version: number;
    initial(): T;
    migrate?(value: JsonObject, fromVersion: number): T;
    /** Required policy: return true to store this ordinary change as a complete base instead of a delta. */
    checkpointWhen(value: Readonly<T>, ops: readonly Op[], info: CheckpointInfo): boolean;
};
```

`defineDocFamily` uses `Omit<CommonDocDefinition<T>, "initial">` plus `family: true` and `initial(seed: I)`. Four scope overloads each (`$D/dist/documents.d.ts:9-31`). Gotchas: `checkpointWhen` has **no default** since 1.4.0; session/task scopes cannot declare `history`/`fork`; `"asOf"` only on rewindable conversation docs; 1.8.0 rejects invalid document kinds/keys (lone surrogates/NUL).

### 4.4 `defineTool`: pi-schema, `replay`, parks, `control.handoff`

`$D/dist/harness/define.d.ts:7`:

```ts
export declare function defineTool<TParameters extends object, TDetails extends JsonValue = JsonValue, C extends JsonValue = JsonValue>(tool: ToolRegistration<TParameters, TDetails, C>): ToolRegistration<TParameters, TDetails, C>;
```

`parameters` is inherited from pi-ai `Tool<TParameters>`: "JSON Schema of its arguments: pi-schema's builders … TypeBox schemas, or any JSON Schema object." Since 1.5.0 the built-ins use **pi-schema**: `obj({ n: num() })`; `typebox` is no longer a dependency. Args are typed by `ToolArgs<TParameters> = Static<TParameters>`.

`ToolRegistration` — `$D/dist/harness/types.d.ts:350-388`:

```ts
export type ToolRegistration<TParameters extends object = object, TDetails extends JsonValue = JsonValue, C extends JsonValue = JsonValue> = Tool<TParameters> & {
    /** Whether an interrupted execution may rerun on recovery. Default `unsafe`. */
    readonly replay?: "safe" | "unsafe";
    readonly executionMode?: ToolExecutionMode;
    prepareArguments?(args: unknown): ToolArgs<TParameters>;
    readonly structuredOutputSchema?: object;
    readonly callers?: readonly ("model" | "tools")[];
    readonly deferred?: true;
    readonly outputLimits?: {
        readonly maxBytes?: number;
        readonly maxLines?: number;
        readonly retain?: "head" | "tail";
    };
    /** A result, or a park (`ToolPark`): the call runs `execute()` again once woken. */
    execute(args: ToolArgs<TParameters>, api: ToolExecutionApi<TDetails, C>, context: Context): Promise<ToolExecutionResult<TDetails> | ToolPark<C>>;
    cancel?(args: ToolArgs<TParameters>, api: ToolExecutionApi<TDetails, C>, context: Context): Promise<void>;
};
```

`ToolPark` — `$D/dist/harness/types.d.ts:203-220`:

```ts
export type ToolPark<C extends JsonValue = JsonValue> = NoResultFields & ({
    readonly kind: "sleep";
    readonly checkpoint?: C;
    readonly until?: number;
    readonly signals?: readonly SignalKey<unknown>[];
} | {
    readonly kind: "wait";
    readonly checkpoint?: C;
    readonly on: readonly TaskId[];
    readonly policy: JoinPolicy;
});
```

`ToolControl` — `$D/dist/harness/types.d.ts:137-146`:

```ts
export type ToolControl = {
    readonly addTools?: readonly string[];
    /** End the run without another model request when every result of the round sets it to `true`; `false` is a no-op. */
    readonly terminate?: boolean;
    /**
     * Start a new context with this text as its user message, as `reset(handoff)` writes, and continue the run there.
     * The last handoff in call order wins.
     */
    readonly handoff?: string;
};
```

`ToolExecutionResult` (`harness/types.d.ts:157-178`) has channels `output` (model), `structuredOutput` (programs), `details` (UI), plus `isError`, `diagnostics`, `usage`, `control`. `ToolExecutionApi` (`harness/types.d.ts:226-345`) extends `DocumentObserver, DocumentReader`; key members: `taskId`, `conversationId`, `callId`, `wake: WakeReason | undefined`, `checkpoint: C | undefined`, `registry`, `agent()`, `models`, `env`, `now()`, `output()` (+ `outputWindow`, `retainedOutput()`), `diagnostic()`, `details()`, `commit()`, `memo()` (two overloads), `readSignal()`, `createTask()` (+ `key`), `getTask()`, `waitForTask()`, `conversation()`, `executeTool(name, args, ctx, { key?, progress?, wait })`. `isPark(returned)` and `wrapComposite()` ship in `$D/dist/harness/parks.d.ts:3,20`.

### 4.5 `defineTask`, `TaskRuntime`, waiting/sleeping states, signals, wake

`$D/dist/tasks.d.ts:3-5`:

```ts
export declare function defineTask<I, S extends {
    phase: string;
}, R, H extends object = object>(definition: TaskDefinition<I, S, R, H>): Task<I, S, R, H>;
```

`TaskDefinition` — `$D/dist/types.d.ts:330-359`: `name`, `version`, `initial(input)`, `phases` (one handler per phase), `abort`, optional `migrate`, optional `hooks`.

`TaskRuntime` (`$D/dist/types.d.ts:234-328`) extends `DocumentObserver, DocumentReader`; highlights: `taskId`, `conversationId`, `signal`, `registry` (phase snapshot), `agent()`, `settings`, `models`, `env()`, `hooks: HookRunner<H>`, `commit(change, context, options?)`, `memo()` (two overloads), `readSignal()`, `getTask()`, `waitForTask()`, `abortOwned()`, `ownedTasks()`, `outcomes()`, `conversation()`, `entry()`, `entries()`, `context()`, `now()`, `setTimer()`, `report()`, `sleepUntil(until, checkpoint, context)`.

**Child tasks**: `Tx.createTask()` (`$D/dist/types.d.ts:972`) creates a task; it does **not** accept a task state:

```ts
createTask<I, S extends { phase: string; }, R, H extends object>(
    task: Task<I, S, R, H>, input: I, options: TaskOptions
): Promise<TaskId<R>>;
```

`TaskOptions` (`types.d.ts:391-407`): `trace?`, `links?`, `ownership: TaskOwnership`, `conversationId?`, `background?`, `abandonOnRestart?`.

The old `{ status: "waiting", on, policy }` idea is now a **committed next state** (`types.d.ts:209-219`, `:632-676`):

```ts
export type NextTaskState<S, R> =
  { readonly status: "running"; readonly checkpoint: S; readonly wake?: never; readonly outcome?: never; }
  | Extract<TaskState<S, R>, { readonly status: "waiting" | "sleeping" | "terminal"; }>;
```

`TaskState` includes:

```ts
  | {
      readonly status: "waiting";
      readonly checkpoint: S;
      readonly on: readonly TaskId[];
      readonly policy: JoinPolicy;
      readonly outcome?: never;
    }
  | {
      readonly status: "sleeping";
      readonly checkpoint: S;
      readonly until?: number;
      readonly signals?: readonly SignalKey<unknown>[];
      readonly outcome?: never;
    }
```

`JoinPolicy = "failFast" | "allSettled" | "any"` (`types.d.ts:371`); `WakeReason` (`types.d.ts:378-389`) is `{ reason: "time" } | { reason: "expired" } | { reason: "signal"; signal; key } | { reason: "tasks"; ended }`.

**Signals** (`$D/dist/signals.d.ts:11-42,48`) are new in 1.6.0:

```ts
export type SignalKey<T> = {
    readonly signal: string;
    readonly key: string;
    readonly "~value"?: T;
};

export interface SignalToken<T> {
    readonly name: string;
    readonly version: number;
    /** The key of one wait; throws for an empty key. */
    key(key: string): SignalKey<T>;
}

export type SignalDefinition<S extends object> = {
    readonly name: string;          // must not contain "/"
    readonly version: number;
    readonly schema: S;             // pi-schema schema of a JSON value
    readonly migrate?: (value: JsonValue, fromVersion: number) => Static<S>;
};

export type SignalState<T> = {
    readonly kind: "value";
    readonly value: T;
} | {
    readonly kind: "expired";
};

export type SignalResult = "delivered" | "duplicate" | "invalid" | "closed" | "not_found";

export declare function defineSignal<S extends object>(definition: SignalDefinition<S>): SignalToken<Static<S>>;
```

Delivery APIs: `Harness.signal<T>(taskId, token, key, value, context): Promise<SignalResult>` (`harness/types.d.ts:953`), `Tx.signal<T>(taskId, token, key, value)` (`types.d.ts:986`), `HarnessOptions.onWake?: (wake: Wake) => void`, `Harness.wake(): Wake`, `Harness.resume(): void`.

### 4.6 Hooks: full current list

Built with `$D/dist/harness/define.d.ts:9-13`:

```ts
export declare function hook<K extends AnyTask>(task: K, handlers: Partial<HooksOf<K>>): HookRegistration;
export declare function hookTask<I extends JsonValue, S extends { phase: string; }, R, H extends object>(task: Task<I, S, R, H>, input: I): HookTask;
```

`HookRegistration = { readonly task: string; readonly handlers: object; }`; `HookTask = { readonly task: AnyTask; readonly input: JsonValue; }`.

`HookApi` (`harness/types.d.ts:986-1004`): `taskId`, `conversationId`, `models`, `memo()` (two overloads), `readSignal()`, `now()`, `entry()`, `entries()`, plus `DocumentReader`.

`GenerationHooks` (`harness/types.d.ts:1006-1058`):

```ts
export interface GenerationHooks {
    beforeRequest(request: { readonly messages: readonly Message[]; }, api: HookApi, context: Context): HookResult<{ readonly messages: readonly Message[]; }>;
    beforeProviderRequest(request: { readonly model: Model<Api>; readonly payload: unknown; }, api: HookApi, context: Context): HookResult<{ readonly payload: unknown; }>;
    afterResponse(message: AssistantMessage, api: HookApi, context: Context): void | Promise<void>;
    onYield(answer: AssistantMessage, api: HookApi, context: Context): HookResult<
        { readonly kind: "continue"; readonly continue: UserInput; }
      | { readonly kind: "tasks"; readonly tasks: readonly HookTask[]; }
    >;
    afterTools(assistant: EntryId, results: readonly EntryId[], api: HookApi, context: Context): HookResult<{ readonly tasks: readonly HookTask[]; }>;
    afterRun(run: RunSummary, api: HookApi, context: Context): HookResult<{ readonly tasks: readonly HookTask[]; }>;
}
export type HookResult<T> = T | undefined | Promise<T | undefined>;
```

`RunSummary = { reason: "answer" | "terminate"; first: EntryId; answer: EntryId; last: EntryId }` (`harness/types.d.ts:1060-1072`).

`ToolHooks` (`harness/types.d.ts:1099-1124`):

```ts
export interface ToolHooks {
    beforeTool(call: ToolHookCall, api: HookApi, context: Context): HookResult<{
        readonly arguments?: JsonObject;
        readonly block?: string;
        readonly sleep?: GateSleep;   // { until?: number; signals?: readonly SignalKey<unknown>[] }
    }>;
    afterTool(call: ToolHookCall, result: ToolExecutionResult, api: HookApi, context: Context): HookResult<ToolExecutionResult>;
}
```

`CompactionHooks` (`harness/types.d.ts:1126-1144`):

```ts
export interface CompactionHooks {
    beforeCompact(compaction: {
        readonly reason: CompactionReason;
        readonly entries: readonly EntryRecord[];
        readonly messages: readonly Message[];
        readonly firstKept: EntryId;
        readonly instructions?: string;
    }, api: HookApi, context: Context): HookResult<
        { readonly kind: "decline"; }
      | { readonly kind: "summary"; readonly summary: string; }
    >;
}
```

`ToolHookCall = ToolCall & { readonly parent?: { readonly taskId: TaskId; readonly callId: string; } }`; `YieldDecision = { readonly continue?: UserInput }`; `AfterToolsDecision = { readonly terminate?: true }`.

### 4.7 Watches, `watchDoc`, task graph, `observe*`

`WatchHandle` vs `WatchCall`: **WatchHandle is the returned handle**; **WatchCall is the listener argument**. From `@earendil-works/chord/dist/watch.d.ts:9-52`:

```ts
export type WatchEnd =
  | { readonly kind: "stopped" | "aborted" | "ended"; }
  | { readonly kind: "listener_error"; readonly error: Error; }
  | { readonly kind: "failed"; readonly error: unknown; };

export type WatchCall<T> =
  | { readonly kind: "value"; readonly value: T; readonly ops: readonly Op[]; readonly retired: boolean; }
  | { readonly kind: "failed"; readonly error: unknown; };

export interface WatchHandle<T> {
    readonly value: T;
    start(listener: (call: WatchCall<T>, context: Context) => Promise<void>): void;
    stop(): Promise<WatchEnd>;
    readonly closed: Promise<WatchEnd>;
}
```

Durable's failures are final, so a Durable watch normally only emits `kind: "value"` and ends with a `WatchEnd`.

`Conversation.watch` (`harness/types.d.ts:912-916`), `ConversationView`/window (`view.d.ts:9-25`) and `ConversationTranscript` (`transcript.d.ts:39-66`):

```ts
watch(context: Context, window?: ConversationWindow): Promise<ConversationWatch>;
export type ConversationWatch = WatchHandle<ConversationView>;

export type ConversationView = {
    readonly conversation: ConversationRecord;
    readonly entries: readonly EntryRecord[];
    readonly before?: EntryId;
    readonly docs: Readonly<Record<string, JsonObject>>;
};
export type ConversationWindow = {
    readonly from?: EntryId;
    readonly min?: number;   // default 50
    readonly max?: number;   // default 2 * min
};

export declare class ConversationTranscript {
    constructor(load: EntryLoader, options?: ConversationTranscriptOptions);
    get newest(): EntryId | undefined;
    get resume(): ConversationWindow | undefined;
    merge(view: ConversationView): TranscriptView;
    loadEarlier(context: Context): Promise<TranscriptView>;
    fillGap(gap: Gap, context: Context): Promise<TranscriptView>;
}
```

`watchDoc` — `$D/dist/types.d.ts:1060-1067`, six overloads on `DocumentObserver` (session / conversation / task docs and the three family variants), returning `DocumentWatch<T> = WatchHandle<Readonly<T>> | undefined`.

`Harness` watch/observe surface (`harness/types.d.ts:967-980`):

```ts
watchTaskGraph(context: Context): Promise<TaskGraphWatch>;
observeConversation(id: ConversationId, observer: Observer<ConversationView>, context: Context, window?: ConversationWindow): Promise<Observation<ConversationView>>;
observeTaskGraph(observer: Observer<TaskGraph>, context: Context): Promise<Observation<TaskGraph>>;
```

`$D/dist/harness/task-graph.d.ts:40`: `export type TaskGraphWatch = WatchHandle<TaskGraph>;`.

`Session` observer surface (`types.d.ts:1096-1149`) includes six `observeDoc(...)` overloads returning `Promise<Observation<Readonly<T>> | undefined>`, plus `observeCommits(observer)` (current form; `subscribeCommits()` listener forms are gone) and `subscribeClose(listener)`.

`Observer`, `CommitObserver`, `Observation` (`types.d.ts:1035-1057`):

```ts
export type Observer<T> = {
    advance(call: WatchCall<T>, context: Context): void;
    end(end: WatchEnd): void;
};
export type CommitObserver = {
    advance(publication: CommitPublication, context: Context): void;
    end(end: WatchEnd): void;
};
export type CommitObservation = { detach(): void; };
export type Observation<T> = {
    readonly value: T;
    detach(): void;
};
```

`CommitResult` (`types.d.ts:1154-1160`) is tagged: `{ kind: "stored", stored }` / `{ kind: "refused", stored, refused }` (renames from 1.6.1).

## Reconstructed tail (completed from the installed 1.8.0 typings)

> **Reconstructed.** Sections 1–4 above are the original recon, which was truncated at `CommitResult` in §4.7. This tail was rebuilt read-only from the installed 1.8.0 `dist` and completes the inventory: shipped packages (4.8), entries (4.9), and the name-resolution table (5).

### 4.8 Shipped packages inventory

#### 4.8.1 `@earendil-works/pi-durable/testing` — `$D/dist/testing/index.d.ts:1-7`

- `createExpectAssertions(expect)` (`assertions.d.ts:2-4`) — adapts a Vitest/Jest-compatible `expect` into `StorageConformanceAssertions` without importing either runner.
- `commitWrites(storage, writes, context)` (`commit-writes.d.ts:3-4`) — commits one batch through the group-commit `Storage` API and resolves with its `Seq`; rejects with the storage's refusal. This is the 1.5.0 replacement for direct `storage.commit(writes, adopt, context)` seeding.
- `createEnvConformance({ assertions, withEnv, shell?, symlinks?, listFiles? })` (`env-conformance.d.ts:2-6`) — runner-independent `ExecutionEnv` cases; `withEnv` must call back exactly once per case with an env whose `cwd` is a fresh, empty, writable directory.
- `createStorageConformance({ assertions, withStorage })` (`storage-conformance.d.ts:2-3`) — runner-independent `Storage` contract cases; `withStorage` calls back exactly once per case.
- `registerStorageConformance(runner, name, withStorage)` / `registerEnvConformance(runner, name, withEnv, options?)` (`runner.d.ts:3-11`) — registers those cases with a Vitest/Jest-compatible runner (`describe`/`it`/`expect`).
- Benchmark kit (`storage-benchmark.d.ts`): `STORAGE_MEMORY_SCALES`, `TIMING_SCALE`, `storageBenchmarkPrimaryRecordCount(scale)` (`:8-11`); `seedStorageBenchmark(storage, scale?)` seeds deterministic representative data through only the public `Storage` contract (`:24-25`); `STORAGE_READ_BENCHMARKS` / `seedStorageWriteBenchmark()` / `STORAGE_WRITE_BENCHMARKS` (`:31-39`).
- Conformance types (`types.d.ts:3-38`): assertion surface (`ok`, `strictEqual`, `deepEqual`, `partialDeepEqual`, `greaterThan`, `rejects`), providers, case shapes; env cases may carry `timeoutMs` for watch-latency tests.
- **No faux provider ships in `/testing`.** Faux providers are in pi-ai: `registerFauxProvider(options?)` (`compat.d.ts:55`) / `createFauxCore()` (`providers/faux.d.ts:75`) and `fauxText`/`fauxThinking`/`fauxToolCall`/`fauxAssistantMessage` at `/Users/aleksrdvn/Projects/espec/node_modules/@earendil-works/pi-ai/dist/providers/faux.d.ts:19-38,53-80`, re-exported from `dist/index.d.ts:23`.
- **`MemoryStorage` is not under `/testing`.** It is at `$D/dist/storage/memory.d.ts:12-18` (and re-exported from the root, `$D/dist/index.d.ts:25`): a fully validated, detached in-memory reference `Storage`; `prepareCommit(writes, seq?)` validates and detaches without changing observable state, and `commit()` applies batches, stopping at the first refused.

#### 4.8.2 `@earendil-works/pi-durable/tools` — `$D/dist/tools/index.d.ts:1-45`

- `createCodingTools(options?: ReadToolOptions)` (`:7-27`) — the `coding-tools` extension: `read`, `write`, `edit`, `bash`; nothing installs it automatically; `options.images` prepares images `read` returns. `CodingTools` (`:28-45`) is the same extension without an image processor.
- `createBashTool(options?: { commandPrefix?, prepare? })` (`bash.d.ts:30-33,41-48`) — runs through the environment's shell, streams to `api.output()` (Harness keeps the tail within default limits), spills overflow to a file, and returns an **error result with the exit code** on a nonzero exit (timeout throws, producing an error result that still carries output/diagnostics).
- `createPowerShellTool(options?: { commandPrefix?, prepare?, programs? })` (`bash.d.ts:34-40,49-53`) — same contract through PowerShell (`pwsh`, then Windows PowerShell), started directly with the command as an argument.
- `createReadTool(options?: { images? })` (`read.d.ts:20-28`) — reads text files and images; truncation/continuation/image remarks are diagnostics, content is file text or one image; programs get text or `ImageContent`. `ReadToolDetails` is `{ truncation?, imageUnsupportedByModel? }` (`:11-19`).
- `createWriteTool()` (`write.d.ts:3-8`) and `createEditTool()` (`edit.d.ts:3-16`) — pi-schema parameter shapes (`{ path, content }`; `{ path, edits: { oldText, newText }[] }`); edit details are `{ diff, patch, firstChangedLine? }`.
- Image processing shared with `read` (`image-processor.d.ts:2-47`): `ImageLimits { maxWidth, maxHeight, maxBytes }`, `DEFAULT_IMAGE_LIMITS`, `imageLimits(model)` (model `inputLimits.images.resize`, else defaults), `ImageProcessor.prepare(bytes, mimeType, limits)`, `PreparedImage` (`data`, `mimeType`, `resized?`, `convertedFrom?`), `preparedNotes(image)`, `INLINE_IMAGE_TYPES`.

#### 4.8.3 `@earendil-works/pi-durable/tool-search` — `$D/dist/tool-search/tool-search.d.ts:2-16`

- `TOOL_SEARCH_TOOL_NAME = "tool_search"` and `DEFAULT_TOOL_SEARCH_LIMIT = 8`.
- `createToolSearchTool()` — a tool taking `{ query, limit? }` whose details are `{ loaded: string[] }`: the deferred tools it loaded.
- `createToolSearchExtension()` — the extension to install and select where the model should find `deferred` tools.

#### 4.8.4 Storage backends — `$D/dist/storage/`

- **`MemoryStorage`** (`memory.d.ts:12-18`) — detached in-memory reference implementation; reads and retained writes are cloned to match serialization-backed stores' ownership boundary; `prepareCommit`/`commit` as above.
- **`JsonlStorage`** (`jsonl/index.d.ts:1`; `jsonl/storage.d.ts:5-14,26,48-62`) — portable JSONL directory storage; `open(directory, fs, context, { fsync?, readOnly? })`; `fsync` flushes every affected sidecar before the main marker; `readOnly` opens without writing for a viewer (skips torn tails in memory, reclaims nothing, `commit()` rejects); group `commit()` appends sidecars then markers, and poisons on a failure after a batch applied. Errors: `JsonlCorruptionError`, `JsonlStorageReadOnlyError`, `JsonlStoragePoisonedError` (`:15-24`).
- **`SqliteStorage`** (`sqlite/index.d.ts:2-3`; `sqlite/storage.d.ts:6-34`) — portable SQLite storage; `open(db, { prefix? })`; `commit()` is one SQL transaction with one seq per batch, checking each batch before writing and writing accepted batches per table in multi-row statements; exported migrations `applySqliteMigrations`, `CURRENT_SQLITE_SCHEMA_VERSION`, `SQLITE_MIGRATIONS` (`sqlite/migrations.d.ts:6-9`).
- **`openNodeSqliteStorage(path, options?)`** (`sqlite/node.d.ts:4-7`) — file-backed SQLite via Node's built-in SQLite, optionally under a table prefix.
- **`openDurableObjectSqliteStorage(storage, options?)`** (`sqlite/cloudflare.d.ts:4-8`) — SQLite-backed Durable Object storage; calls sharing the storage object share an operation queue.
- **`StoreStorage`** (`store/index.d.ts:1`; `store/storage.d.ts:10-36`) — Durable `Storage` on Chord's store under an owner name: tables, documents engine, one id allocator, one commit series per call, publication in the host batch (`publishing(publish, context)`); `open(store, owner, context)` claims tables/namespaces and raises the allocator; `close()` releases claims but leaves the app-owned store open.
- **Scan helpers** (`scan.d.ts:2-16`) — `scanStart()` resolves a scan's `order`/`after` from the cursor (a cursor continues in its own order; a conflicting order throws), and `nextCursor(id, order)` builds the continuation.

### 4.9 Entries — `$D/dist/entries.d.ts`

`defineEntry` (`entries.d.ts:4-5`; `types.d.ts:479-483`):

```ts
/** Define a typed entry kind whose `is()` guard narrows by `EntryRecord.kind`. */
export declare function defineEntry<D extends JsonValue = never>(kind: string): Entry<D>;

/** Typed entry kind with a narrowing guard. */
export interface Entry<D extends JsonValue = never> {
    readonly kind: string;
    is(entry: EntryRecord | undefined): entry is TypedEntry<D>;
}
```

Built-in tokens, verbatim (`entries.d.ts:6-30`; kinds from `entries.js:11,13,15,20,25,30`):

```ts
/** User input: `model` is `[UserMessage]`. Written by submissions. */
export declare const UserEntry: Entry<never>;                 // kind "pi.user"

/** Provider result with any stop reason: `model` is `[AssistantMessage]`. Written by generation. */
export declare const AssistantEntry: Entry<never>;            // kind "pi.assistant"

/** Positional prompt and tool change: `model` is `[SystemMessage]` with empty `content`. */
export declare const SystemEntry: Entry<never>;               // kind "pi.system"

/**
 * Tool result: `model` is `[ToolResultMessage]`, whose content ends with the rendered diagnostics block; `data` holds
 * the structured diagnostics, possibly none. Written by tool tasks, and by generation for calls it did not offer.
 */
export declare const ToolResultEntry: Entry<{
    diagnostics: ToolDiagnostic[];
}>;                                                           // kind "pi.tool-result"

/**
 * Start of a new context: always `head: "self"`, with `model` absent for a plain reset or `[UserMessage]` carrying the
 * handoff text. Written by `Conversation.reset()` and the `handoff` tool control.
 */
export declare const ResetEntry: Entry<never>;                // kind "pi.reset"

/**
 * Compaction summary: `model` is `[UserMessage]` with the wrapped summary, `head` the first kept entry. Written by
 * compaction tasks, directly or through a write submission.
 */
export declare const CompactionEntry: Entry<{
    reason: CompactionReason;
}>;                                                           // kind "pi.compaction"
```

There is no separate `pi.tool-call` or `pi.thinking` entry token in 1.8.0: tool calls live in the assistant message, and tool results are `pi.tool-result` entries whose `data.diagnostics` is the structured diagnostic list.

## 5. Resolving the user-named API list against 1.8.0

| Name as used | 1.8.0 canonical answer | Evidence |
|---|---|---|
| `conversation.fork` | **Still exists**: `fork(at: EntryId, options: ConversationCreateOptions, context: Context): Promise<Conversation>`. `ConversationCreateOptions = { ownership, agent?, init? }`. `fork: "asOf" \| "current" \| "initial"` is a *document* semantic, not a fork argument; `Conversation.context(ctx, { at })` returns the same view a fork would start from without creating one. | `harness/types.d.ts:898`, `:575-579`; semantics `types.d.ts:47-76`; context `harness/types.d.ts:893-895` |
| `thread.watch()` | **No `Thread` type.** The handle is stateless `Conversation` (compare by `id`): `watch(context: Context, window?: ConversationWindow): Promise<ConversationWatch>`, `ConversationWatch = WatchHandle<ConversationView>`. Default window: newest 50, then appends, splice to 50 past 100. | `harness/types.d.ts:850-851, 914-916`; `view.d.ts:6-34` |
| `watchEvents()` | **Removed in 1.5.0** with `AgentEvent`, `AgentEventStream`, `SnapshotEvent`, `MessageChange`, `ToolEventCall`, and spec §9.4. Replacement: `Conversation.watch()` for state plus `ConversationTranscript` (`merge`, `loadEarlier`, `fillGap`, `resume`) for paged history. | `CHANGELOG.md:147`; `harness/types.d.ts:914`; `harness/transcript.d.ts:39`; root export `index.d.ts:19` |
| `defineTool` with `reply: "safe"` | **Field is `replay`, not `reply`**: `readonly replay?: "safe" \| "unsafe"`, default `unsafe` ("whether an interrupted execution may rerun on recovery"). `defineTool()` is an identity/typing helper; `parameters` is JSON Schema (pi-schema). | `harness/types.d.ts:350-352`; `harness/define.d.ts:7`; 1.6.0 child-task interaction `harness/types.d.ts:274` |
| `control: handoff` | **Exists unchanged in meaning** on `ToolControl`: `readonly handoff?: string`; starts a new context with this text as its user message (as `reset(handoff)` writes) and continues the run; the last handoff in call order wins. `terminate?: boolean` and `addTools?` sit beside it. | `harness/types.d.ts:137-146` |
| compaction tasks | **`CompactionTask`** — `Task<CompactionInput, CompactionCheckpoint, CompactionResult, CompactionHooks>`: select an old prefix of model context, summarize it, place a summary entry with `head = firstKept`; generation-owned compactions block and append, conversation-owned ones place the summary through a write submission. Create with `createCompaction(tx, conversationId, input, owner?)`; a manual one via `Conversation.compact(instructions, context)`. | `harness/compaction.d.ts:28-38`; `harness/types.d.ts:886-887`; export `index.d.ts:6` |
| `reset()` | **Exists**: `reset(handoff: string \| undefined, context: Context): Promise<void>` admits a `pi.reset` entry that starts a new context, carrying `handoff` as a user message when given; while busy it is placed at the next boundary. The `handoff` tool control writes the same entry. | `harness/types.d.ts:877-881`; `entries.d.ts:19-23` |
| `defineExtension` sections | **Exists**: `defineExtension(extension)` types `{ name, namespace?, tools?, sections?, hooks?, wraps?, tasks? }`; `section(key, render, options?: { tag?: boolean })` builds `PromptSection` `{ key, render, tag? }`, tagged (wrapped as `<key>…</key>`) unless `tag: false`. Sections render in order before each request; `wrapSection(key, wrapper)` wraps one. | `harness/define.d.ts:5, 8-11, 23-24`; `harness/types.d.ts:403-409, 436-449` |
| `beforeTool` | **Exists** in `ToolHooks`: may rewrite `arguments`, `block` the call with a message, or `sleep` on `{ until?, signals? }` (`GateSleep`) to gate it. | `harness/types.d.ts:1099-1121`; gate type `:1093` |
| `afterTool` | **Exists**: runs on **every result a tool task writes**, including Harness-written error results; returns the result to store (can rewrite it). | `harness/types.d.ts:1123`; CHANGELOG `:94` item 29 |
| `onYield` | **Exists**, tagged: `{ kind: "continue", continue: UserInput }` or `{ kind: "tasks", tasks: readonly HookTask[] }`; first result wins; a task's `YieldDecision` is still `{ continue? }`. | `harness/types.d.ts:1032-1038`; `:1078` |
| `afterResponse` | **Exists**: every terminal provider message, before classification; returns `void \| Promise<void>`. | `harness/types.d.ts:1024-1025` |
| `beforeProviderRequest` | **Exists (new 1.5.0)**: after pi-ai builds the provider request body, before send; result replaces `payload` for that request only; runs again on rebuilds such as retries. | `harness/types.d.ts:1013-1023` |
| `afterTools` | **Exists**: after every tool of the round is terminal (`assistant` + result entries in call order); returns `{ tasks }` that run as the generation's children; `AfterToolsDecision { terminate?: true }` ends the run. | `harness/types.d.ts:1039-1047, 1082` |
| `afterRun` | **Exists**: after the run answered and inputs settled `done` (not on `onYield` continuation, failure, or abort); returns `{ tasks }` created together as generation children; the conversation stays busy until they are terminal. | `harness/types.d.ts:1048-1057, 1060` |
| `beforeCompact` | **Exists**, tagged: `{ kind: "decline" }` or `{ kind: "summary", summary }`; receives `{ reason, entries, messages, firstKept, instructions? }`. | `harness/types.d.ts:1126-1144` |
| `defineSignal` + parks | **New in 1.6.0**: `defineSignal({ name, version, schema, migrate? })` → `SignalToken<T>` with `key(key)`. Tools park by returning tagged `ToolPark` (`{ kind: "sleep", checkpoint?, until?, signals? }` / `{ kind: "wait", checkpoint?, on, policy }`) instead of a result; the call reruns `execute()` after `api.wake`, and `cancel()` cleans up aborted parked work. Wrappers never park. Delivery via `Harness.signal()` / `Tx.signal()`; `SignalResult = "delivered" \| "duplicate" \| "invalid" \| "closed" \| "not_found"`. | `signals.d.ts:6-48`; `harness/types.d.ts:203-220`; `harness/parks.d.ts:3, 20`; `harness/types.d.ts:350-388` |

NOTE: sections 1-4 are the original recon; the reconstructed tail restores material truncated during the session. This report defines the 1.8.0 API vocabulary the espec v2 design targets.
