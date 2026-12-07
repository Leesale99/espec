# Pi Durable 1.7.0 — research notes

> **Archived — v1-era material.** This document describes the pre-v2 tree that was removed and no longer exists. It is superseded by [`AGENTS.md`](../../../AGENTS.md) (the architecture contract) and [`docs/DESIGN_RECORD.md`](../../DESIGN_RECORD.md) (the v2 design record). Keep it for history only; do not use it as a contract or as an API reference.

Source of truth: the installed package [`node_modules/@earendil-works/pi-durable`](../../../node_modules/@earendil-works/pi-durable), especially:

- [`README.md`](../../../node_modules/@earendil-works/pi-durable/README.md) (≈1,150 lines; the practical guide)
- `dist/*.d.ts` (the exact 1.7.0 API)
- the normative spec: <https://github.com/earendil-works/pi/blob/v1.7.0/packages/durable/docs/spec.md>
- examples at `packages/durable/test/examples` (especially 21, 22, 23, 26, 28, 32, 43, 44)

> Pi Durable is **experimental**. Pin an exact version; do not assume the next minor keeps these semantics.

## 1. Core model

| Concept | 1.7.0 meaning | Harness implication |
|---|---|---|
| `Harness` | One open `Session` + scheduler + model/task machinery. All writes go through one serialized commit line. | Exactly one host writer process per SQLite/JSONL storage. |
| `Conversation` | Immutable transcript entries; handle holds no state, compare by `id`. | Main, stage, worker, and specialist transcripts are conversations. |
| `Entry` | Immutable transcript record (`pi.user`, `pi.assistant`, `pi.tool-result`, `pi.system`, `pi.reset`, `pi.compaction`, or app kind). | Use app entries for immutable audit events (plan approved, claim submitted, proof recorded). |
| `Document` | Typed JSON state changed in commits; scoped session / conversation / task. | FeaturePlans, job index, reservations, claims index, proof records. |
| `Task` | Durable state machine with an owner, checkpoint at every phase, and a terminal outcome. | FeatureJob, stages, gate, admission workers. |
| `Submission` | A durably admitted input/write/continue; `wait()` settles `done` or `unanswered`. | Driving stage conversations without holding process while the model runs. |
| `Extension` | Named bundle of tools, sections, hooks, wraps, tasks. | Agent roles, guards, project-hook tools, sandbox tools. |
| `Registry` | Installed extensions; conversations store names, not objects. | Reinstall the same registry after every restart. |
| `Agent` | Per-conversation model, thinking, extensions, tools, instructions, cwd, maxTurns, compaction. | Stage/worker capability profiles; cwd maps to sandbox path. |

Pi Durable is built on `@earendil-works/chord` for document state and `@earendil-works/pi-ai` for models.

## 2. Durability semantics that matter

### Commits and recovery

- Every write is one atomic commit; nothing is shown before it is stored. A callback that throws rolls the commit back.
- SQLite storage (`openNodeSqliteStorage(file)`) is WAL with `synchronous = NORMAL`: process crashes survive; the newest commit may be lost on power/host failure. That is the expected storage for a local harness.
- One process writes a storage at a time; there is no cross-process write lock. A viewer can open with `{ readOnly: true }` (SQLite file locks make it safe beside the writer). A read-only Harness cannot write, `resume()`, or run tasks.
- `harness.resume()` starts/re-enables scheduling; submitting or waiting starts it too. Reopening recovers tasks that were `running` as `pending` and resumes from the last checkpoint.
- A crash during a model request counts as a failed attempt and is retried under `settings.retry`; a deterministic crash loop ends at `settings.restartLimit` (default 5).
- `close()` stops invocations **without writing outcomes**; reopen resumes them. `harness.closed` settles on close/failure. A storage error ends the Harness and closes it; reopen to recover.

### Tasks

```ts
const Job = defineTask<Input, { phase: "start" | "wait" | "done" }, Result>({
  name: "espec.feature-job",
  version: 1,
  initial: () => ({ phase: "start" }),
  phases: {
    start: async (task, runtime, ctx) => {
      await runtime.commit(async (tx) => {
        // create child tasks / conversations / documents in the same commit
        return { status: "waiting", checkpoint: { phase: "wait" }, on: [childId], policy: "allSettled" };
      }, ctx);
    },
    wait: async (task, runtime, ctx) => {
      const outcomes = await runtime.outcomes(task.state.checkpoint.children, ctx);
      // ... commit terminal or next wait
    },
  },
  abort: async (_task, runtime, ctx) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});
```

Facts:

- `initial()` creates the first checkpoint. A phase must commit a changed checkpoint, a wait/sleep, or a terminal outcome. Returning without durable progress **faults** the task.
- Task states: `pending`, `running`, `waiting` (on task IDs, policy `allSettled | failFast | any`), `sleeping` (`until?`, `signals?`), `completing` (outcome held until ordinary owned work drains), `terminal`.
- Terminal outcomes: `completed`, `failed`, `aborted`, `orphaned`, `faulted`. There is no built-in "inconclusive" outcome; encode gate verdicts in `result` and infrastructure failure in `failed`/`faulted` (see §8).
- A task that finishes while ordinary owned work is live becomes `completing`; `waitForTask()` resolves only when it is terminal.
- A task completes only after its ordinary owned work drains. A failed/aborted outcome aborts that work first, bottom-up.
- `runtime.commit()` rejects if the task is terminal, the invocation ended, the Harness is closing, or a run invocation carries an abort mark. Check `runtime.signal` for long work.
- Inside `runtime.commit()`, read only through `tx` (`tx.snapshot`, `tx.getTask`, `tx.scanTasks`, `tx.doc`, ...). Reading through the Session/runtime may deadlock on the commit line.
- `runtime.memo(name, candidate)` is first-writer-wins durable storage; use it for operation IDs, hook invocation IDs, and idempotency keys.
- `runtime.sleepUntil(until, checkpoint)` parks with no invocation. `{ status: "sleeping", signals, until?, checkpoint }` also wakes on a typed signal, whichever comes first.
- `runtime.env()` calls `HarnessOptions.env` for the task's conversation. A throw becomes the operation's error. There is no host fallback.
- A task created with `{ background: true }` is **only valid for conversation-owned tasks**. A child task cannot be background. This is the most important constraint for FeatureJob design.

### Ownership, background, and abort

```
Task or conversation
  ├─ conversation-owned task (can be background)
  │    ├─ child task (cannot be background)
  │    └─ owned conversation (created by the task)
  └─ owned conversation
       └─ ...
```

- Every task names an owner: `{ kind: "conversation" }` (top-level) or `{ kind: "task", taskId }` (child).
- Ordinary traversal starts at a conversation, visits its conversation-owned tasks, and follows non-background tasks and their conversations. **A background task is a boundary**: ordinary abort/idle traversal stops there.
- `Conversation.abort()` withdraws queued inputs and marks live non-background tasks in ordinary traversal. `Conversation.abort(ctx, { background: true })` crosses background boundaries and marks the whole subtree (but not background work created afterwards).
- `Conversation.waitForIdle()` waits only for ordinary non-background work. `harness.waitForIdle()` does this from every ownerless root.
- Directly aborting a background task includes that task and its ordinary owned subtree.
- A terminal owner no longer cascades. Work later started in a conversation it owned (e.g. asking a finished subagent a question) runs normally and is reached from above.

**Verified locally:** a background FeatureJob created in Main's conversation stayed `sleeping` through `root.abort()`, reported `wake()` as inactive, and completed when a signal arrived. After close/reopen it was still `sleeping` and the post-reopen signal completed it.

### Signals

```ts
const Approval = defineSignal({
  name: "espec.red-approval",
  version: 1,
  schema: obj({ decision: oneOf(["approve", "reject"]), specSha: str(), note: opt(str()) }),
});

// In a task phase:
await runtime.commit(
  () => ({ status: "sleeping", signals: [Approval.key("red")], checkpoint: { phase: "green" } }),
  ctx,
);

// Host, after authenticating the human:
await harness.signal(jobTaskId, Approval, "red", { decision: "approve", specSha }, ctx);
```

- Values are small JSON stored in the task record. Send a document ID/reference for anything large.
- Results: `delivered`, `duplicate`, `invalid`, `closed`, `not_found`.
- A value that arrives **before** the sleep on its key is kept and wakes the sleep at once.
- One wait per key: a wake consumes the key. A second wait on the same key is rejected. Use `red-1`, `red-2` or a decision-specific key.
- A sleep with `signals` and no `until` waits indefinitely with no process. `harness.wake()` reports `{ active: false }` while every task is parked.
- **Nothing authenticates the sender.** The host must verify the human/UI before calling `harness.signal()`.
- `SubmissionDraft.notify: { taskId, key }` delivers the built-in `SubmissionSettled` signal when a submission settles. This is the pattern for "stage task parks while its conversation's agent runs" (example 43).

### Documents

```ts
const FeaturePlan = defineDocFamily<Plan, { jobId: string }>({
  kind: "espec.feature-plan",
  version: 1,
  family: true,
  scope: "session",
  initial: (seed) => ({ ... }),
  checkpointWhen: (value, ops, info) => info.deltasSinceBase > 200,
});
```

- Scopes:
  - `session`: current-only, survives close/reopen, not retired with a task.
  - `conversation` + `history: "latest" | "rewindable"` + `fork: "current" | "initial" | "asOf"` (asOf requires rewindable).
  - `task`: current-only, retires atomically when its task becomes terminal.
- Use **session family docs** keyed by job/plan ID for long-lived metadata, because task docs retire at terminal and the design needs history.
- Use **immutable entries** for audit events. `defineEntry(kind)` gives a typed `is()` guard. Entries are never mutated; they survive compaction/reset and can carry `data` without a `model` field.
- `definition.checkpointWhen` is required; it only bounds replay by forcing complete bases. It does not change lifetime.
- `tx.doc(token, ...)` returns a mutable draft valid inside the commit. `harness.snapshot(token, ...)` reads committed state.
- A commit can create a task and write its doc in the same transaction.
- Terminal task records remain queryable. **Verified locally:** `tx.scanTasks({ kind: "app.done" })` returned the terminal task after completion. Task **documents** do not remain; only records do.

### History and job catalog

- `watchTaskGraph()` is the **live** view; a task leaves the graph when terminal.
- `tx.scanTasks(query, limit, cursor)` / `Session.scanTasks` reads records, including terminal ones. `TaskQuery` filters `conversationId`, `kind`, `status`, `abortRequested`, `background`, and order.
- Therefore a "job catalog" can be derived from `scanTasks({ kind: "espec.feature-job" })`. Add a session doc family only for display/search metadata that is not in the task record (title, plan ID, approval provenance). Do **not** duplicate live status.
- Because `TaskQuery` has no project filter, either use one Harness per project or include a project ID in the task input and filter after scanning.

## 3. API surface used by the harness

### Open and root

```ts
import { Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";

const harness = await Harness.open(
  await openNodeSqliteStorage("./state/harness.sqlite"),
  { models: createModels(), registry, env },
  BACKGROUND_CONTEXT,
);
const main = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: "openai", modelId: "..." } } });
harness.resume();
```

### Create a FeatureJob

```ts
const jobId = await main.commit(
  (tx) => tx.createTask(FeatureJob, { projectId, planId, baselineSha }, {
    ownership: { kind: "conversation" }, // Main's conversation
    background: true,                    // survives Main abort/reset
  }),
  ctx,
);
```

- `conversationId` defaults to the owner task's conversation or the transaction's bound conversation. For a conversation-owned task created in Main's commit, it is Main's conversation.
- The task's `input` is immutable. Put the plan reference, not the whole plan, if it is large.

### Create stage work

```ts
await runtime.commit(async (tx) => {
  // Child task: ordinary, not background; FeatureJob waits for it.
  const red = await tx.createTask(RedStage, { jobId, planId }, {
    ownership: { kind: "task", taskId: runtime.taskId },
  });
  return { status: "waiting", checkpoint: { phase: "after-red", red }, on: [red], policy: "allSettled" };
}, ctx);

// Inside a stage task, create its own conversation:
const conversationId = await runtime.commit(async (tx) => {
  const created = await tx.createConversation({
    ownership: { kind: "task", taskId: runtime.taskId },
  });
  return created.id;
}, ctx);

const handle = (await runtime.conversation(conversationId, ctx))!;
await handle.submit(
  { type: "input", content: brief, requestId: `red:${runtime.taskId}`, notify: { taskId: runtime.taskId, key: "answered" } },
  ctx,
);
await runtime.commit(
  () => ({ status: "sleeping", signals: [SubmissionSettled.key("answered")], checkpoint: { phase: "review" } }),
  ctx,
);
```

This is the "task-owned conversation + park on `SubmissionSettled`" pattern from example 43. The stage task does not hold a process while the model runs.

### Waiting, waking, and outcomes

- `{ status: "waiting", on: [ids], policy: "allSettled" | "failFast" | "any" }` resumes when the join policy is satisfied.
- `runtime.outcomes(ids)` returns terminal outcomes; use after a wait.
- `state.wake` after a sleep/wait tells why: `{ reason: "time" | "expired" | "signal" | "tasks" }`.
- `runtime.readSignal(token, key)` returns `{ kind: "value", value }`, `{ kind: "expired" }`, or `undefined`.

### Watching

```ts
const graph = await harness.watchTaskGraph(ctx);
graph.start((call) => {
  if (call.kind === "value") render(call.value);
});

const view = await stageConversation.watch(ctx);
view.start((call) => {
  if (call.kind === "value") render(call.value); // entries window + pi.live + pi.inbox
});
```

- `ConversationView.entries` is a window (newest 50 by default; grows to 100 then drops back to 50). Use `ConversationTranscript` to merge pages and gaps for a UI.
- `ConversationView.docs` exposes `pi.live` (run, partial answer, tool calls, compactions, runFailure), `pi.inbox`, `pi.usage`, `pi.agent`, `pi.provider`.
- Watches/observers are push-based. No LLM polling is needed for status.

### Context: compaction, reset, handoff

```ts
await main.compact("Keep decisions, job IDs, constraints, and next actions.", ctx);
await main.reset(handoffText, ctx);          // new context; old entries stay in storage
```

- Automatic compaction settings: `compaction.enabled`, `reserveTokens`, `keepRecentTokens`, `backgroundTokens`, `modelOverrides` (per `provider/modelId`). Defaults: reserve 16384, keep 20000, background 32768. **Measure per model.**
- Conversation-level override: `configure({ compaction: { ... } })`; `enabled: false` beats harness overrides.
- A compaction is a `pi.compaction` entry with a summary and a `head`; a reset is a `pi.reset` entry with optional handoff text.
- A tool can return `control: { handoff: "..." }` to start a new context mid-run; the run continues in the new context.
- Background compaction is the normal safety mechanism; it is not application memory. Persist durable state before a handoff/reset.

### Hooks (Pi Durable task hooks, not project hooks)

- `hook(GenerationTask, { beforeRequest, beforeProviderRequest, afterResponse, onYield, afterTools, afterRun })`
- `hook(ToolTask, { beforeTool, afterTool })`
  - `beforeTool` can `{ block }`, rewrite arguments, or `{ sleep: { signals?, until? } }` to gate a tool before it runs. Every wake reruns the whole gate; read the signal key and decide.
  - `afterTool` can replace the result, including the Harness's own error results.
- `hook(CompactionTask, { beforeCompact })`
- Hook tasks from `afterRun` / `afterTools` / `onYield` are built with `hookTask(Task, input)` and run as children of the generation. They are ordinary (not background), so Stop/idle include them.
- `afterRun` is for work after a run **answered** (answer committed, submission already `done`); the conversation stays busy until the hook tasks finish. A crash before they are created asks again; once created, never again for that run.
- `onYield` tasks decide whether an answer stands; `afterTools` tasks run before the round ends and can `{ terminate: true }`.
- These hooks are **not** the project's `author_red` / `claim_green` / `full_prove` contract. Those are application-level commands invoked by tasks. Do not conflate them.

### Agent configuration

`conversation.configure({ model, thinkingLevel, extensions, tools, modelTools, instructions, cwd, maxTurns, compaction }, ctx)`.

- `tools` enables exactly those tools; `modelTools` narrows what the model is offered without taking tools away from `executeTool()`.
- `extensions` is a name list or `{ add, remove }`; task-owned conversations start as a copy of the owner's agent.
- `cwd` is passed to `HarnessOptions.env`; it is the sandbox path, not a host path.
- A change applies to the next request; tools/hooks resolve the agent at phase start.

## 4. Recommended mapping of the design

### FeatureJob

- **One background, conversation-owned FeatureJob task** in Main's conversation (or in a dedicated ownerless "jobs" conversation).
- The FeatureJob task is the durable lifecycle owner. It creates stage tasks as children and waits for them. It does not run an LLM itself unless a phase needs a decision.
- Do not model FeatureJob as a child of a Main **generation** task: that would tie it to a run and make background impossible.

### Stages

- **RED stage task** (child): creates a RED conversation owned by itself; submits the RED brief; parks on `SubmissionSettled`; then parks on the RED approval signal; validates `author_red`; commits a stage outcome with spec SHA and approval provenance.
- **GREEN stage task** (child): creates a GREEN orchestrator conversation; delegates to workers via tools/subagents; waits for claims; invokes `claim_green`; commits a stage outcome with worker commit/tree IDs and changed paths.
- **Integration** is a host-side service or a child task with no LLM; it acquires an exclusive reservation, merges revisions, creates an immutable candidate commit, records candidate SHA/tree.
- **PROVE gate task** (child): no LLM. It executes `full_prove` through its `ExecutionEnv`, captures artifacts, and commits a verdict. The FeatureJob reads the outcome and transitions.

### Conversations

- Main: long-lived, host-facing, read-only project tools, planning/delegation.
- Stage conversations: owned by their stage task; narrow brief; structured result; not forked from Main unless inherited context is materially useful.
- Worker conversations: owned by the GREEN stage task or by a worker task; narrow; return claims, not transcripts.
- Specialist conversations (Scout/Researcher/Librarian): short-lived or background-anchor-owned; return structured reports.

### Durable documents to define

| Purpose | Kind (suggested) | Scope |
|---|---|---|
| FeaturePlan proposal + approval state | `espec.feature-plan` family | session, keyed by plan ID |
| Job display/search metadata | `espec.job` family | session, keyed by job ID |
| Stage outcome / claims index | `espec.stage` family | session, keyed by job + stage |
| Reservation book | `espec.reservations` singleton | session |
| Proof records | `espec.proof` family | session, keyed by candidate SHA |
| Main continuation summary (optional) | `espec.main-summary` family | conversation or session |
| Gate/hook config snapshot | `espec.project-config` family | session, keyed by config hash |

Use immutable entries for `plan.approved`, `claim.submitted`, `proof.recorded`, `reservation.granted/released`, `stage.transitioned`. That gives an audit trail independent of mutable docs.

### Admission without a second queue

- Keep reservations in a session doc. Acquire/release inside `harness.commit()` (serialized line), so compare-and-set is atomic.
- A FeatureJob whose stage cannot be admitted **sleeps** on a per-job admission signal (`espec.admission:<jobId>`), or on a generation-keyed signal. The admission service signals blocked jobs when capacity changes.
- Do not poll with LLM turns; the TUI/dashboard reads the reservation doc and task graph.
- Release in the stage task's terminal commit when possible; reconcile on host startup and `onReport(task_faulted)` for scheduler-written terminal states.
- Store `ownerTaskId`, `stage`, `resource`, `mode`, `acquiredAt`, `fence`, `expiresAt?`. A live owner is never auto-released merely because a lease expired; require task-terminal/missing or an explicit operator recovery. Use fencing tokens if you ever allow preemption.

### Job history

- Use `scanTasks({ kind: "espec.feature-job" })` for the canonical list. Terminal records stay.
- Add a job doc only for title/summary/plan link/approval provenance. Never store live status there.
- If the harness serves multiple projects, include `projectId` in task input and filter; or run one harness per project.

## 5. Pitfalls and gaps to design around

1. **Background child tasks are illegal.** Only conversation-owned tasks can set `background: true`. A FeatureJob created as a child of a generation will not be detached.
2. **`completing` is not terminal.** A task with an outcome held for owned work still appears live in the graph. Dashboard state must show it.
3. **Task documents retire at terminal.** Do not put FeaturePlan/proof history in task docs.
4. **Terminal task records remain, but the graph does not.** Use `scanTasks` for history and `watchTaskGraph` for live.
5. **No cross-process writer.** A TUI that opens SQLite read-write beside the harness is a bug. Use one writer or a read-only viewer + RPC.
6. **Phases rerun from the top.** External side effects need `memo()` operation IDs, request IDs, or a reconciliation check. A crash between the external call and the commit is the hard case.
7. **`runtime.commit()` can reject.** Abort marks, invocation end, close, and terminal state all reject. Handle `runtime.signal` and commit failures explicitly.
8. **Signals are unauthenticated.** The UI/host must authenticate and authorize before `harness.signal()`. The model must not get a tool that can approve its own RED.
9. **Signal keys are single-use.** Plan keys per decision/attempt; don't reuse a consumed key.
10. **`env` is called per use.** Do not create a new SSH/`sbx` connection for every tool call; cache by sandbox identity. Do not fall back to `NodeExecutionEnv` when the sandbox is unavailable.
11. **Outcome vocabulary is limited.** `completed/failed/aborted/orphaned/faulted` is not the design's five-way failure taxonomy. Encode domain verdicts in `result`; reserve `failed`/`faulted` for "the task could not produce a verdict".
12. **Compaction defaults are examples, not measured policy.** Use `modelOverrides` and test with representative transcripts.
13. **`scanTasks` has no project dimension.** One harness per project is simplest.
14. **Extensions are stored by name.** After a restart, reinstall the same registry before resuming tasks; missing task definitions block tasks (`missing_task`).
15. **`onReport` is the only visibility for task faults and some hook/listener errors.** Wire it to the dashboard and logs.

## 6. Open questions this research narrows

| Design question | Finding / recommendation |
|---|---|
| One FeatureJob task vs parent + stage tasks? | Parent FeatureJob task with child stage tasks. FeatureJob is background/conversation-owned. |
| How to detach from Main? | `background: true` on a conversation-owned task in Main's conversation. Verified. |
| Child tasks vs task-owned conversations? | Lifecycle = child tasks; LLM work = task-owned conversations. |
| Checkpoints vs docs? | Checkpoints = small phase state/IDs/hashes; docs = plans, reservations, indexes, proofs; entries = immutable audit. |
| Completed-job history? | `scanTasks` by kind; optional job doc for metadata only. |
| Approval signal? | Typed `defineSignal` + `harness.signal` after host authentication; sleep with no deadline or a policy deadline. |
| Main context? | Compaction + explicit `reset(handoff)`; persist durable state first. |
| Gate retry/rework? | Model gate as a task that returns a verdict; FeatureJob policy decides automatic rework vs human. |
