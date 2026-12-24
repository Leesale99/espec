# R01 — pi-durable core (architecture and API)

## Summary

**Current upstream version: `@earendil-works/pi-durable` 1.11.0**, published to npm on **2026-12-21T22:18:20Z** (`dist-tags.latest = 1.11.0`), matching GitHub release **v1.11.0** published 2026-12-21T22:24:09Z. Yes, it is published to npm (first `0.0.1` on 2026-09-19; `1.0.0` on 2026-10-01 alongside Pi 1.0). MIT, experimental ("API changes without notice"), Node `>=22.19.0`, repo `earendil-works/pi` last pushed 2026-12-22T13:53:56Z. [npm registry](https://registry.npmjs.org/@earendil-works/pi-durable) · [package.json](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/package.json) · [v1.11.0 release](https://github.com/earendil-works/pi/releases/tag/v1.11.0) · [repo](https://api.github.com/repos/earendil-works/pi)

**Delta 1.8.0 → 1.11.0** is incremental, not architectural: no new signals/sleeps/gates primitives. Signals, signal-aware sleeps, parked tools, gates, `beforeTool` parks, `SubmissionSettled`, StoreStorage/Chord views, and task-graph observability were already in 1.8.0 (local checkout v1.8.0, read 2026-12-22; [1.6.0 CHANGELOG](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/CHANGELOG.md)). Additions since: code-mode `api()` discovery + pending namespaces + code-mode parking while gated, `ToolRegistration.subject()`, `onRunEnd`, `HookApi.agent()`, `recordUsage()`, `FileSystem.openFileSearch`, incremental system-prompt/tool diffs, `pi.live` v4 `retry.from`, `pi.tool` v5, and a **breaking** `Conversation.abort()` → `{ withdrawn }`. "Suspendable work" and "group commit" remain **design docs**, not shipped features.

**Verdict for espec: strong fit.** Every espec requirement maps to a shipped 1.11.0 primitive: PlanDoc as a typed `defineDoc`, PlanGate/ProveGate as `beforeTool` signal sleeps or `onYield`/`afterTools` gate tasks, long sleeps via `runtime.sleepUntil` / `{ sleep, signals }`, parked subagents via `SubmissionSettled`, local SQLite + later Cloudflare DO via `onWake`/alarm, and a TUI client via `root.watch()` + `ConversationTranscript`. Main risks: experimental API churn (~weekly releases with breaking changes), single-writer storage, and no built-in "spawn remote agent process" (host must build it around `Harness.open` + `onWake`).

**Resolution rule:** where the local 1.8.0 summary and current upstream differ, 1.11.0 wins; the delta is explicit below.

## Facts with sources

### 1. Version, packaging, compatibility

| Version | npm publish (UTC) | Notable |
|---|---|---|
| 1.0.0 | 2026-10-01T19:11:04Z | Pi 1.0 launch; local `1.0.0` checkout lacked signals/parks/gates |
| 1.8.0 | 2026-12-03T12:36:16Z | **local baseline** |
| 1.9.0 | 2026-12-09T21:06:29Z | code-mode `api()`, prompt/tool diffs, `pi.live` v4 |
| 1.9.1 | 2026-12-10T21:45:50Z | `openFileSearch`, `ToolRegistration.namespace` |
| 1.10.0 | 2026-12-11T22:20:21Z | pending namespaces, `pi.tool` v5 |
| **1.11.0** | **2026-12-21T22:18:20Z** | `subject()`, code-mode parking, `onRunEnd`, `recordUsage`, breaking `abort()` |

Source: [npm registry metadata (`time`, `dist-tags`)](https://registry.npmjs.org/@earendil-works/pi-durable), retrieved 2026-12-22; [CHANGELOG.md](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/CHANGELOG.md).

- Dependencies pinned at `1.11.0`: `@earendil-works/chord`, `pi-ai`, `pi-codemode`, `pi-schema`, `pi-telemetry`; plus `@earendil-works/pi-images` 0.1.1, `@silvia-odwyer/photon` 0.3.3, `diff` 8.0.4. Subpath exports: `/env`, `/env/node`, `/codemode`, `/tool-search`, `/tools`, `/images/*`, `/storage/{memory,indexeddb,jsonl,jsonl/node,store,sqlite,sqlite/node,sqlite/cloudflare}`, `/testing`. [package.json](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/package.json).
- `CHANGELOG.md` has an empty `## [Unreleased]` section (commit `f41a711`, 2026-12-21T21:53:43Z), so no post-1.11.0 unreleased API changes are documented. [commits?path=packages/durable](https://api.github.com/repos/earendil-works/pi/commits?path=packages/durable&per_page=10).
- Docs site `docs.earendil.com/pi/latest/durable` mirrors the current README (identity includes `client: "pi-durable"`), dated to 1.11.0 content. [Earendil docs](https://docs.earendil.com/pi/latest/durable).

### 2. CHANGELOG delta 1.8.0 → 1.11.0 (complete notable items)

Source: [packages/durable/CHANGELOG.md](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/CHANGELOG.md), sections 1.9.0–1.11.0.

**Breaking**
- **1.11.0:** `Conversation.abort()` and `ConversationHandle.abort()` resolve with `ConversationAbortResult` `{ withdrawn }` (was `void`) — the `pi.inbox` items the abort withdrew, decided in the abort's commit so a host can hand them back without a race. `onAbort: "keep"` inputs excluded. Structural `Promise<void>` types no longer match. (Closes issue [#12445](https://github.com/earendil-works/pi/issues/12445).)
- No other breaking API changes in 1.9.0–1.10.0. (1.6.1 and 1.6.0 breaking tagged-park / tagged-wrap / `admit` / `SignalState` / `CommitResult` / namespace changes predate the 1.8.0 baseline.)

**Gates, sleeps, signals**
- **1.11.0:** Code mode parks when its script waits on nothing but parked nested calls (gated by `beforeTool` sleeps or signal sleeps); VM stops, no outcome written, call waits on those tasks (`policy: "any"`), `wake()` inactive. A script `timeout_ms` parks beside a `pi.codemode.deadline` task installed by `createCodemodeExtension()`; with only `createCodemodeTool()` a timed script does not park. Wake replays from the journal and delivers ended calls by `endedAt` then call ID. ([#12026](https://github.com/earendil-works/pi/issues/12026))
- **1.11.0:** `ToolRegistration.subject(args, outcome?)` gets `ToolOutcome` (`{ structuredOutput, details }`) for successful nested calls; otherwise `subject(args)` from final arguments, ≤1,024 chars compact JSON, dropped with `subject_dropped` warning + `onReport` report. `write`/`edit` declare `{ path }`. Code-mode `details.calls` and `NestedToolExecutionResult.subject` expose it.
- **1.11.0:** `onRunEnd(end, api, context)` observe-only hook, called once per run end one microtask after the ending commit publishes (never awaited, not redelivered on crash); `RunEnd` is `answered` (reason `answer`|`terminate`, `answer`, `cut`) or `unanswered` (reason + detail), with `first`/`last` entry IDs. `HookApi.agent(context)` resolves the agent as the asking task's phase resolved it.
- **1.11.0:** `recordUsage(tx, conversationId, bucket, key, usage)` exported for host-initiated spend.
- **1.9.0:** `pi.` names reserved by convention only; a hook is refused only built-in tasks (`pi.generation`, `pi.tool`, `pi.compaction`) instead of all `pi.` names. `docs["pi.live"].generation.retry` and compaction `retry` now include `from` (backoff scheduled time) beside `at` (due time); `pi.live` is version **4**. Prompt/tool diffs: only changed sections and tools are sent in one `pi.system` entry; reordering alone sends nothing.
- **1.6.0/1.6.1 (baseline, for syntax correction):** signals (`defineSignal`, `harness.signal`, `tx.signal`, `readSignal`), `signals` on sleeps, `policy: "any"`, parked tools, `notify: { taskId, key }` / `SubmissionSettled`, `beforeTool` `{ sleep }` gates, `onYield`/`afterTools`/`afterRun` hook tasks, `onAbort: "keep"`, `pi.tool` v4→ v5 (1.10.0), `pi.generation` v3. Tool parks are **tagged** `{ kind: "sleep" | "wait", ... }` since 1.6.1; `beforeTool` gate parks remain untagged `{ sleep: { ... } }` in 1.11.0 README/example 44.

**Subagents, code mode, tools**
- **1.11.0:** `powershell` sets `POWERSHELL_TELEMETRY_OPTOUT=1`; `read` image diagnostic names the file; code-mode direct-call error tells the model to use `await tools.X(args)`; timed-out-while-parked script message changed and lists calls. Fixed `ConversationTranscript` gap/identity bugs, path handling for leading `@` and Unicode spaces ([#12758](https://github.com/earendil-works/pi/issues/12758)), `read/edit/write` paths as written.
- **1.10.0:** `ToolNamespace.pending`, `Extension.namespaces`, `NestedCallOptions.namespace`; scripts can call `<namespace>__<tool>` while an MCP server is connecting (waits ≤1 min); `NestedToolExecutionResult.structured`; `pi.tool` v5.
- **1.9.1:** optional `FileSystem.openFileSearch` (`FileSearch` background fuzzy walk); `ToolRegistration.namespace` lets one extension group tools in multiple namespaces. Untagged prompt section keys may be arbitrary non-empty text.
- **1.9.0:** `api(...)` in code-mode scripts (signatures, tool by any spelling, `{ query, namespace? }` search); `discoveryCatalog(agent)` from `/codemode` so a subagent tool can start a child with only needed APIs (example 21); `inlineBudget` defaults 0; `store(key, value)` / `load(key)` per conversation; `searchTools` namespace ranking fix; `models.*` in scripts; changed-only tool declarations.

**Storage, docs, telemetry, remote**
- **No storage backend added or removed** in 1.9.0–1.11.0. `MemoryStorage`, `IndexedDbStorage`, `openNodeSqliteStorage`, `openNodeJsonlStorage`, `openDurableObjectSqliteStorage`, `StoreStorage`, `registerStorageConformance()` all current. No telemetry schema change; `HarnessOptions.telemetry` + `DURABLE_TELEMETRY_SCHEMA` already present in 1.8.0. Identity default changed to `{ attribution: PI_ATTRIBUTION, client: "pi-durable" }` (commit `ad224e7`, 2026-12-15; `aaf8155`, 2026-12-21 restricts the client token to `pi.dev` first-party services). [README](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/README.md) · [commit aaf8155](https://api.github.com/repos/earendil-works/pi/commits/aaf8155f3761760cc1b475c1c37e5f8382572de0)
- **Suspendable / group commit:** `docs/suspendable/spec.md` on `main` is byte-identical in header to local 1.8.0 — "Status: draft, fifth revision, 2026-11-09. Nothing here is built." That status line is stale relative to 1.6.0, which shipped its design. `docs/group-commit.md` is "Status: design, revision 2 (after three reviews). Branch `durable-perf`" — batch `Storage.commit(batches, receive, context)` and `registerStorageConformance()` are shipped, but group-commit scheduling is **not** on `main`. [suspendable/spec.md](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/docs/suspendable/spec.md) · [group-commit.md](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/docs/group-commit.md)

### 3. Current README/docs: confirmation and corrections to the local 1.8.0 summary

Primary source: [README.md @ main](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/README.md) (1,198 lines), plus [test/examples](https://github.com/earendil-works/pi/tree/main/packages/durable/test/examples) 13–48.

**Confirmed** (no correction needed): `Harness.open(storage, { models, registry, settings, env, telemetry, identity, onWake, onReport, now, setTimer, readOnly, conversationCreated }, context)` with one serialized atomic commit line; immutable `Entry` kinds (`pi.user`, `pi.assistant`, `pi.tool-result`, `pi.system`, `pi.reset`, `pi.compaction`, custom); `Commit` combining entries + documents + tasks; `defineDoc` / `defineDocFamily` (`kind`, `version`, `initial`, `migrate`, `checkpointWhen` required, `scope: session|conversation|task`, `history: latest|rewindable`, `fork: initial|current|asOf`) and built-in `pi.agent`, `pi.provider`, `pi.live`, `pi.inbox`, `pi.usage`; `defineTask` (`TaskDefinition` + `TaskOptions` ownership/conversationId/background/abandonOnRestart); `Submission` with `wait()`, `requestId` idempotency, `harness.submission(id)`; `defineSignal` + `harness.signal()` → `delivered|duplicate|invalid|closed|not_found` and `runtime.readSignal()`; `runtime.sleepUntil()` / `{ status: "sleeping", signals, until?, checkpoint }`; `Wake { active, at }` via `onWake`; foreground subagent tool owns child conversation and waits on `SubmissionSettled` / `notify`; background anchor task + reporter pattern; `root.watch()` → `ConversationView` with Chord ops, `ConversationTranscript`, `harness.watchTaskGraph`, `harness.watchDoc`, synchronous `observe*` variants; `HarnessSettings` keys listed locally; pluggable `env: (target, context) => ExecutionEnv` with `NodeExecutionEnv` and pi-env `RemoteExecutionEnv`/`LocalExecutionEnv`; `MemoryStorage` exported from root (also `/storage/memory`), SQLite WAL `synchronous = NORMAL`, JSONL `fsync`/`readOnly`, DO SQLite, `StoreStorage`, custom `Storage.commit` + `registerStorageConformance()`.

**Corrections / precision:**
1. `Conversation.abort()` now returns `{ withdrawn }` (see 1.11.0 breaking).
2. Two distinct park shapes: tool `execute()` returns tagged `{ kind: "sleep", signals?, until?, checkpoint? }` or `{ kind: "wait", on, policy, checkpoint? }` (since 1.6.1); `beforeTool` hook returns untagged `{ sleep: { signals?, until? } }` or `{ block: "..." }` (README "Gates before a tool runs", example 44).
3. `harness.signal(taskId, token, key, value, context)` takes a `SignalToken` (e.g. `Approval`), not a string key — the local summary's `key` is the second part of `SignalKey`.
4. Code-mode scripts (`@earendil-works/pi-codemode` QuickJS sandbox) are now first-class with `api()` discovery, namespaces (including `pending`), `store`/`load`, journal-based restart replay, and 1.11.0 parking on parked nested calls.
5. `ToolRegistration.subject()`, `onRunEnd`, `HookApi.agent()`, `recordUsage()`, `onYield`/`afterTools`/`afterRun` hook tasks, `maxTurns`, `modelTools`, `deferred: true` + `createToolSearchExtension()`, `control: { handoff, terminate }`, `whenIdle: "reject"`, `admit(tx, draft)`, `onAbort: "keep"`, deferred commit persistence `{ persistence: { kind: "deferred", withinMs } }` are all documented in current README.
6. `pi.live` version 4; `pi.tool` version 5; `pi.generation` version 3. Database written by 1.6.0+ not meant to be opened by an older Harness (`task_too_old`). [1.6.0 CHANGELOG](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/CHANGELOG.md).
7. No built-in remote agent-process spawning; hosts compose `Harness.open` + `onWake` + Cloudflare alarms (README DO example; [Cloudflare post](https://earendil.com/posts/pi-durable-on-cloudflare/), 2026-10-16, and [sample repo](https://github.com/earendil-works/pi-durable-cloudflare)).

**Documented approval-gate pattern** (README §"Gates before a tool runs" + [example 44](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/test/examples/44-approval-gate.ts), 1.11.0):

```ts
const Approval = defineSignal({ name: "approvals.decision", version: 1, schema: obj({ allow: bool() }) });
const Approvals = defineExtension({
  name: "approvals",
  hooks: [hook(ToolTask, {
    beforeTool: async (call, api, ctx) => {
      if (call.name !== "bash" || !isRisky(call.arguments)) return undefined;
      const key = canonicalDigest(call.arguments);
      const state = await api.readSignal(Approval, key, ctx);
      const until = await api.memo(`approvals.until.${key}`, api.now() + DAY, ctx);
      if (state === undefined) return { sleep: { signals: [Approval.key(key)], until } };
      if (state.kind === "expired") return { block: "No approval within a day" };
      return state.value.allow ? undefined : { block: "Not approved" };
    },
  })],
});
// Host: const result = await harness.signal(taskId, Approval, key, { allow: true }, context);
// slot status in docs["pi.live"] is "sleeping"; every wake re-runs the whole `call` phase,
// so memoize deadlines and keep gate side effects idempotent.
```

**Documented process-free subagent pattern** ([example 43](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/test/examples/43-subagent-waits.ts), 1.11.0):

```ts
// parent tool, replay: "safe"
const state = await api.readSignal(SubmissionSettled, "answered", ctx);
if (state?.kind === "value") { /* read settled.answer entry, return output */ }
const child = await api.commit(async (tx) => {
  const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0];
  if (existing) return existing.id;
  return (await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } })).id;
}, ctx);
await (await api.conversation(child, ctx))!.submit({
  type: "input", content: task, requestId: `subagent:${api.taskId}`,
  notify: { taskId: api.taskId, key: "answered" },
}, ctx);
return { kind: "sleep", signals: [SubmissionSettled.key("answered")] };
```

**Documented Cloudflare DO / remote pattern** (README §"Sleeping and Waking Up"; [Cloudflare post](https://earendil.com/posts/pi-durable-on-cloudflare/), 2026-10-16):

```ts
const storage = await openDurableObjectSqliteStorage(ctx.storage);
const onWake = (wake: Wake) => void this.#arm(wake); // setAlarm(min(active heartbeat, wake.at)) or deleteAlarm
this.#harness = await Harness.open(storage, { models, registry, onWake }, context);
await this.#arm(this.#harness.wake());
this.#harness.resume(); // in constructor blockConcurrencyWhile and in alarm()
// Arm before any call that can start work: submit, signal, compact, abortTask, abort, registry change.
```

The DO post additionally shows hibernatable WebSockets with `watchEvents()` snapshots/ops, `harness.inspect()`-based alarm refresh across `waitForTask()`, `requestId` command receipts in the creation commit, and a replay-safe `search_history` subagent. Its API examples are 1.0-era (`Type.Object`, `content` in tool results) and must be updated to 1.11.0 (`pi-schema` `obj`, `output`). [Announcement](https://earendil.com/posts/pi-durable/), 2026-10-01, is conceptual and likewise shows 1.0-era API syntax.

### 4. Repo health, direction, known issues

- [Repo metadata](https://api.github.com/repos/earendil-works/pi), retrieved 2026-12-22: created 2025-08-09, 128,340 stars, 16,695 forks, 342 open issues, `pushed_at` 2026-12-22T13:53:56Z. Last commit touching `packages/durable`: `f41a711` "Add [Unreleased] section for next cycle", 2026-12-21T21:53:43Z, by Armin Ronacher (maintainers: `badlogic` / Mario Zechner, `mitsuhiko` / Armin Ronacher). Release cadence 1.0.0→1.11.0: ~11 releases in 11.5 weeks, roughly weekly.
- Direction from Mario Zechner/Earendil: [Pi Durable announcement](https://earendil.com/posts/pi-durable/) (2026-10-01) — experimental harness for long-running, restart-resilient, multiplayer agents anywhere JS runs; explicitly not a replacement for the Pi coding agent; lessons flow back. [Pi Durable on Cloudflare](https://earendil.com/posts/pi-durable-on-cloudflare/) (2026-10-16, frontmatter `date: Fri, 16 Oct 2026`) — DO-per-session, hibernation, alarms, multiplayer views, durable subagents; sample repo `earendil-works/pi-durable-cloudflare`.
- Open issues with `label:durable` (36 open as of 2026-12-22): [issue list](https://github.com/earendil-works/pi/issues?q=is%3Aissue+is%3Aopen+label%3Adurable). Worth knowing for espec:
  - [#10624](https://github.com/earendil-works/pi/issues/10624) (open, updated 2026-12-21; by badlogic): idempotent keyed `pi-env` exec / replay-safe `bash`, local daemon, TCP forwarding, optional iroh — confirms remote execution hardening is planned, not shipped.
  - [#12181](https://github.com/earendil-works/pi/issues/12181) (bug, 2026-11-15): host restart mid-answer can leave a progress delta making `LiveDoc` permanently unreadable.
  - [#12508](https://github.com/earendil-works/pi/issues/12508) (2026-11-25): durable commit drops writes made through `(doc.x ??= {})[k] = v` — relevant if PlanDoc uses nested initialization.
  - [#12414](https://github.com/earendil-works/pi/issues/12414) (2026-11-23): `done` returned for a truncated tool call with no text/tool result — relevant to PROVE/RED gates.
  - [#12644](https://github.com/earendil-works/pi/issues/12644) (2026-11-28): compaction doesn't use prompt cache; [#12779](https://github.com/earendil-works/pi/issues/12779) (bug, 2026-12-02): misleading missing-auth error; [#12507](https://github.com/earendil-works/pi/issues/12507): Postgres backend for Chord's store.
  - [#13510](https://github.com/earendil-works/pi/issues/13510) (bug, inprogress, 2026-12-22): Pi Roam subagent with inherited model fails `no_model` after model switch + worker restart — caution for child conversations that inherit a model without explicit `configure`.
  - [#12090](https://github.com/earendil-works/pi/issues/12090): allow cancellation handlers to wait on signals/deadlines (affects `cancel` cleanup of parked tools).

## Fit assessment for espec

| espec need | 1.11.0 primitive | Fit / caveats |
|---|---|---|
| PlanDoc / durable state docs | `defineDoc`, `tx.doc`, `harness.snapshot`, `harness.watchDoc`, `HarnessOptions.conversationCreated` | **Strong**: PlanDoc edits commit atomically with entries and task states; use `history: "rewindable"`, `fork: "asOf"` for branch traceability. `checkpointWhen` is required. Avoid `(doc.x ??= {})[k] = v` until #12508 is resolved. |
| PlanGate, RED gate, ProveGate (human approval) | `beforeTool` `{ sleep: { signals: [Token.key(k)], until } }` + `api.readSignal` + `harness.signal(taskId, Token, k, value)`; or `onYield`/`afterTools` gate tasks parked on signals | **Strong, documented** (example 44). No process held while waiting; `wake()` inactive; deadline via `until` only. Gate re-runs on every wake → memoize deadlines, idempotent side effects, key by argument digest, authenticate signal senders in espec host. `block` ends the call; handle `duplicate`/`closed` signal results as final. |
| Long sleeps / scheduled gates | `runtime.sleepUntil(until, checkpoint)` or `{ status: "sleeping", until, signals, checkpoint }`; `runtime.commit` returning same | **Strong**: sleep is stored; no mid-phase sleep, so put post-wake work in the next phase and carry data in checkpoint. All processes sharing storage must use the same `now` clock. |
| RED / GREEN / PROVE conversations | `root.submit({ type: "input", content, requestId, whenBusy })`; `Submission.wait`, `pi.inbox`, `whenIdle: "reject"`, `admit(tx, draft)`, `configure`, `reset` | **Strong**: exactly-once `requestId`, atomic admission with host state, steers/follow-ups, `maxTurns`, compaction. PROVE (no-agent verification) should be a plain `defineTask` (not an LLM run) with checkpoints + abort cleanup. |
| Subagents (Plan/Review/Prove helpers) | task-owned child conversation (`ownership: { kind: "task", taskId }`), `api.details({ conversationId })`, `SubmissionSettled` + `notify`, `background: true` anchor tasks, `createCodemodeExtension` + `discoveryCatalog` | **Strong**: examples 21, 22, 43. Park parent on `SubmissionSettled.key(...)` instead of awaiting `wait()` to avoid holding a process; set `replay: "safe"` and reuse child by `tx.scanConversations({ ownerTaskId })`. Explicitly set child model (see #13510). |
| Local MVP | `openNodeSqliteStorage("./espec.sqlite")` (WAL), `NodeExecutionEnv`, `registry.install(CodingTools)` | **Strong**: one process writes storage; TUI viewer can open with `readOnly: true` on the Harness (SQLite file locks safe beside writer). |
| Later remote (Cloudflare DO) | `openDurableObjectSqliteStorage(ctx.storage)`, `onWake` + `Wake { active, at }` → single DO alarm, `alarm()` → `resume()`, hibernatable WebSockets | **Strong but host-built**: no "spawn remote agent process" API. One Harness per DO/session; must arm alarm before every call that can start work; recovery heartbeat while `active`; `setTimer` declines memory-cleanup timers in Workers. With `onWake`, no timer is armed for sleeps. |
| TUI watching root conversation | `root.watch(context)` → `ConversationView` (window 50/100 by default, Chord ops), `ConversationTranscript` (`loadEarlier`, `fillGap`, `resume`), `watchTaskGraph`, `watchDoc`; synchronous `observeConversation` for in-process TUI | **Strong**: reads committed state only; late join/reconnect gets current view + ops, no replay; `pi.live` exposes streamed partials, tool calls, retries (`from` + `at`), `runFailure`. 1.11.0 fixed `ConversationTranscript` gap/identity bugs. |
| Telemetry / reports | `HarnessOptions.telemetry` + `DURABLE_TELEMETRY_SCHEMA`, `identity`, `onReport`, `onRunEnd` | **Adequate**: spans/metrics carry IDs and control metadata, never message bodies/args/results; use `onRunEnd` for per-run UI status (not durable; crash right after end loses it). |

**Recommended approach:** pin `@earendil-works/pi-durable@1.11.0` (and matching `chord`, `pi-ai`, `pi-schema`, `pi-codemode`, `pi-telemetry` at `1.11.0`) via a lockfile; implement espec lifecycle as extensions + `defineTask`s over one Harness/SQLite in MVP, with gates built on `beforeTool` signal sleeps keyed by call digest and a `PlanDoc` `defineDoc`. Keep the host adapter boundary (signal delivery, DO alarm arming, TUI watch stream) isolated so weekly upstream breaking changes require adapter-only updates. Defer Cloudflare DO until after gate/sleep/subagent semantics are proven locally; plan for one Harness per DO and host-owned authentication on `harness.signal()`.

## Open questions

1. **Context7 was unavailable in this harness** (no `resolve-library-id` / `query-docs` tools exposed). All API claims were verified against primary sources: upstream `main` source/docs, CHANGELOG, npm registry metadata, GitHub API, and Earendil posts. No Context7 snippet IDs to cite.
2. **Exact 1.11.0 API surface beyond README**: `docs/spec.md` (440 KB) and `src/index.ts` were not diffed line-by-line against local 1.8.0. Worker should check `HarnessOptions` exact fields, `ConversationTranscript` constructor, `defineDocFamily` details, and `defineSignal` signature in the installed 1.11.0 `dist/index.d.ts` before coding.
3. **Gate semantics for whole-phase gates**: `beforeTool` gates park a single tool call; for PlanGate/ProveGate deciding whether an entire conversation proceeds, is `onYield`/`afterTools` with a parked signal task cleaner than gating a dedicated `submit_plan`/`prove` tool? Both are documented; no espec-specific precedent found.
4. **Post-1.11.0 direction**: `[Unreleased]` is empty as of 2026-12-21; cadence is roughly weekly with occasional breaking changes, so 1.11.0 may be superseded before implementation. Group commit (`durable-perf` branch) and the `pi-env` keyed-exec proposal (#10624) could change performance/remote-execution trade-offs if merged.
5. **Unverified issues likely to matter**: whether #12181 (`LiveDoc` permanently unreadable after restart mid-answer), #12508 (nested doc assignment), and #12414 (truncated tool call returning `done`) are fixed post-1.11.0; they are open as of 2026-12-22 and touch durability-critical paths for RED/GREEN/PROVE.
6. **Remote spawning topology**: upstream provides DO-per-session with `onWake`, not cross-DO agent spawning. How espec's root conversation TUI should watch tasks across multiple DOs (or multiple local processes) is a host design problem with no documented upstream pattern.
7. **Version skew / rollback**: 1.6.0+ databases are not intended to be opened by older Harnesses (`task_too_old`), and the README explicitly warns the API changes without notice — pinning and migration strategy for long-lived espec specs remain open.
