## Summary

- **Upstream inventory as of late Dec 2026:** `@earendil-works/pi-durable` **1.11.0** (released **2026-12-21**) on `earendil-works/pi@main` (HEAD `0e3a2b51a152dfcd348be1abfb057ecfe44f9ac8`, **2026-12-22**) ships **49 example files: 00–48**. The README example table lists 13–48 plus a grouped `00–12` row; `14-system-prompt.ts` exists in the checkout but is omitted from that table ([README main](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/README.md), [README v1.11.0](https://raw.githubusercontent.com/earendil-works/pi/v1.11.0/packages/durable/README.md), [commits main](https://github.com/earendil-works/pi/commits/main), accessed 2026-12-22).
- **Delta vs. local v1.8.0 (2026-12-03):** exactly **one added example — `48-run-ends.ts`**; no removals or renames in 00–47 (README table 13–47 is byte-identical between v1.8.0 and v1.11.0). `48-run-ends` demonstrates the new observe-only `onRunEnd(GenerationTask)` hook: one call per run end (`answered` / `unanswered`, with `first..last` entry IDs), used for a process-local status line without watching `pi.live` ([48-run-ends.ts](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/test/examples/48-run-ends.ts), [CHANGELOG 1.11.0](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/CHANGELOG.md), 2026-12-21).
- **Bottom line for espec:** copy `44-approval-gate` + `39-ask-a-person` for human gates; `26-plan-mode` + `19-inbox` + `34-submit-in-commit` for PLAN/RED co-authoring; `11-tasks` + `23-child-tasks` + `32-tests-after-edits` for `JobTask` RED→GREEN→PROVE with a PROVE→GREEN loop; `18-json` + `31-transcript` + `36-durable-views` + `apps/p2/plugins/status/worker.ts` for the TUI/dashboard; **there is no git-integration example and no git tool in pi-durable** — `PromoteTask` must be authored from `23` + `40` + custom tools.
- **Caveat:** `@earendil-works/pi-durable` is explicitly marked **Experimental — the API changes without notice between releases** ([README main](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/README.md), 2026-12-22); 1.6.0 and 1.11.0 both contain breaking changes.

## Facts with sources

### Upstream verification (exact sources)

| Check | Result | Source |
|---|---|---|
| Current package version on `main` | `1.11.0`; Node `>=22.19.0`; experimental | [package.json main](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/package.json), 2026-12-22 |
| Release date of 1.11.0 | `2026-12-21`; examples 38–46 added in 1.6.0 (2026-11-20), 47 in 1.6.0, 48 in 1.11.0 | [CHANGELOG.md main](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/CHANGELOG.md), 2026-12-21 |
| `main` HEAD on access date | `0e3a2b5`, commits dated 2026-12-22 | [commits/main](https://github.com/earendil-works/pi/commits/main), 2026-12-22 |
| Example directory listing | `test/examples` has commits on 2026-12-15 and earlier; latest example commit history shows no 49+ entry in README | [commits/main/packages/durable/test/examples](https://github.com/earendil-works/pi/commits/main/packages/durable/test/examples), 2026-12-22 |
| Post-1.8.0 source of `48-run-ends.ts` | Verified by direct source fetch | [48-run-ends.ts](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/test/examples/48-run-ends.ts), 2026-12-22 |
| `14-system-prompt.ts` | Exists on `main` and in v1.8.0 despite being absent from the README table | [14-system-prompt.ts](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/test/examples/14-system-prompt.ts), 2026-12-22 |
| Tools shipped by pi-durable | `read`, `write`, `edit`, `bash`, `powershell` only — **no git tool** | [src/tools/index.ts](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/src/tools/index.ts), 2026-12-22 |

Local cross-check cited as **local checkout v1.8.0, read 2026-12-22**: `/Users/aleksrdvn/Projects/pi-v1.8.0/packages/durable/test/examples/` contains exactly `00-conversation.ts`…`47-fit-images.ts` (48 files); `/Users/aleksrdvn/Projects/pi-v1.8.0/packages/durable/CHANGELOG.md` dates 1.8.0 to 2026-12-03. Context7 `resolve-library-id` / `query-docs` tools were **not exposed** in this subagent's toolset; the Context7 skill file at `/Users/aleksrdvn/.pi/agent/npm/node_modules/@upstash/context7-pi/skills/context7-docs/SKILL.md` was read 2026-12-22, so official GitHub raw sources were used instead.

### Full enumerated inventory (49 files, each → pattern → espec mapping)

Patterns for 13–47 come from the [v1.11.0 README table](https://raw.githubusercontent.com/earendil-works/pi/v1.11.0/packages/durable/README.md) (2026-12-21) plus direct source reads noted in "Fit assessment"; foundations 00–12 are summarized from the `00–12` row and local checkout v1.8.0, read 2026-12-22.

**Foundations (sessions, documents, watches, Harness) — 14**

| Example | Pattern demonstrated | espec use |
|---|---|---|
| `00-conversation.ts` | Raw Session + conversation transcript | substrate for root spec conversation |
| `01-documents.ts` | Typed documents in atomic commits | spec state docs (`pi.agent` analogue for spec metadata) |
| `02-forks.ts` | Forking a conversation | branch a spec run for alternative RED/PROVE attempts |
| `03-owned-conversations.ts` | Conversation ownership | root conversation owns job conversations |
| `04-watches.ts` | Folding watches / slow consumers | TUI update loop |
| `05-harness.ts` | Harness.open, root(), restart | espec process bootstrap |
| `06-configuration.ts` | Stored extension/tool choices per conversation | enable/disable gates per spec |
| `07-harness-conversations.ts` | Multiple conversations, stateless handles | root + PLAN/RED/JobTask conversations |
| `08-context.ts` | Chord `Context`, cancellation | request/abort propagation |
| `09-registry-reload.ts` | Registry reload | hot-reload gate/extensions |
| `10-extension-state.ts` | Extension-owned documents (`api.commit(tx.doc(...))`) | per-conversation gate records |
| `11-tasks.ts` | `defineTask` phases + `runtime.commit` checkpoints | **core `JobTask` state-machine template** |
| `12-recovery.ts` | Crash recovery / `resume()` | restart-safe gates and jobs |
| `14-system-prompt.ts` | `section`, `wrapSection`, per-conversation instructions, diff `pi.system` | role prompts for PLAN/RED/PROVE (unlisted in README table) |

**Conversations & agents — 11**

| Example | Pattern demonstrated | espec use |
|---|---|---|
| `13-chat.ts` | One Q&A (faux provider) | smoke baseline |
| `15-real-model.ts` | Streaming from OpenAI | real model wiring |
| `16-coding-tools.ts` | Tool turn on JSONL storage | persistent spec transcript |
| `17-print.ts` | Print mode | non-interactive `espec run` |
| `19-inbox.ts` | Steers, follow-ups, writes, withdrawal while busy | **human co-authoring in PLAN/RED** |
| `24-compaction.ts` | Background/manual/overflow compaction | long spec runs |
| `26-plan-mode.ts` | Read-only extension + own `defineDoc` + `configure()` tool gating | **PLAN gate / read-only phase switching** |
| `27-reviewer.ts` | Separate reviewer conversation with own model/extensions/tools/dir | Prove/Red reviewer agent |
| `30-reload-and-restart.ts` | Mid-call extension reload; stored choices survive restart | live gate updates |
| `33-turn-limit-and-continue.ts` | Per-conversation turn limit, `runFailure`, continue | loop budget for RED→GREEN→PROVE |
| `34-submit-in-commit.ts` | `admit(tx, draft)` + `whenIdle: "reject"` | **atomic human approval/gate answers inside host commit** |

**Tasks, subagents & parked tools — 8**

| Example | Pattern demonstrated | espec use |
|---|---|---|
| `21-subagent-foreground.ts` | Replay-safe call-owned subagent with nested transcript | scoped PROVE sub-run |
| `22-subagent-background.ts` | Persistent subagents: spawn/steer/stop/list, reporter, restart-safe | background prove/review agents |
| `23-child-tasks.ts` | Checkout owns 4 payments; `failFast`, `abort`, restart, task-graph print | **`JobTask` children + aggregate failure loop** |
| `32-tests-after-edits.ts` | `afterRun` hook runs tests, admits fix run, holds input | **PROVE → GREEN failure-loop mechanics** |
| `40-tool-waits-for-webhook.ts` | Tool parks on webhook signal + idempotency memo + `cancel` | **`PromoteTask` waiting on CI / external checks** |
| `41-tool-polls.ts` | Time-based parked polling with backoff | slow external verification |
| `42-parallel-children.ts` | `executeTool(..., { wait: false })` + park `policy: "any"` | parallel prove checks |
| `43-subagent-waits.ts` | Subagent tool parked on `SubmissionSettled` (`notify`) | child conversation drives parent gate |

**Gates & signals — 6**

| Example | Pattern demonstrated | espec use |
|---|---|---|
| `38-signals.ts` | `defineSignal()`, all `harness.signal()` results, early signal | signal plumbing for all gates |
| `39-ask-a-person.ts` | Task sleeps on person answer with deadline; expiry, late refusal, `onWake` | **PlanGate / RedGate / ProveGate human approval** |
| `44-approval-gate.ts` | `beforeTool` gate keyed by args, memoized deadline, re-asked on wake, deny/expiry | **tool-call-level PlanGate/RedGate** |
| `45-review-on-yield.ts` | `onYield` review task + `{ continue }`, queued user wins | **agent-level ProveGate / RED→GREEN continuation** |
| `46-after-tools-terminate.ts` | `afterTools` task asks person, steers or `{ terminate: true }` | gate after tool round (approve to stop) |
| `48-run-ends.ts` | **NEW (1.11.0):** `onRunEnd` observe-only hook on every run end | status line / dashboard trigger per run |

**Clients & views — 6**

| Example | Pattern demonstrated | espec use |
|---|---|---|
| `18-json.ts` | Raw view ops or appended entries + `pi.live` per change on SQLite/JSONL/memory | TUI event source |
| `20-late-join.ts` | Attach view mid-run; running tool output then streamed answer | TUI attach to in-flight spec run |
| `31-transcript.ts` | Windowed transcript client: live appends, gaps, gap fill, `from` resume | scrollable root-conversation pane |
| `35-durable-on-the-store.ts` | Harness on Chord `StoreStorage`, one commit queue/allocator/export | shared app store with spec state |
| `36-durable-views.ts` | Chord object follows Durable view via `self.follow` | **TUI watching root conversation + task graph** |
| `37-harness-registry.ts` | Harness in Chord objects; extensions via Chord registry; follower swaps on close | multi-run espec host |

**Sandbox / environment — 3**

| Example | Pattern demonstrated | espec use |
|---|---|---|
| `25-coding-agent.ts` | CodingTools, live settings object, env follows conversation `cwd` | tool execution per spec worktree |
| `28-sandbox-per-conversation.ts` | Env per conversation looked up from app document | isolate RED/GREEN/PROVE workspaces |
| `29-tool-override.ts` | Same-name `bash` for selected conversations + timing wrapper | canary/tool restriction per gate |

**Misc — 1**

| Example | Pattern demonstrated | espec use |
|---|---|---|
| `47-fit-images.ts` | Fit attached/tool images to model limits before storing | screenshots attached to spec/bug reports |

### Version / compatibility notes

- **1.11.0 (2026-12-21) breaking:** `Conversation.abort()` / `ConversationHandle.abort()` now resolve with `ConversationAbortResult` (`{ withdrawn }`) instead of `void`; structural types declaring `Promise<void>` no longer match ([CHANGELOG 1.11.0](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/CHANGELOG.md), 2026-12-21).
- **1.6.1 (2026-11-25) breaking:** tagged unions replace `"in"` checks — tool parks are `{ kind: "sleep" | "wait" }`, `Wrap` is `{ kind: "tool" | "section" }`, `onYield` results are `{ kind: "continue" | "tasks" }`, `SignalState` is `{ kind: "value" | "expired" }`, `submit(tx, draft)` → `admit(tx, draft)` ([CHANGELOG 1.6.1](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/CHANGELOG.md), 2026-11-25). **Copy examples from 1.11.0, not v1.8.0, if using 1.11.0 tags.**
- **1.6.0 (2026-11-20)** introduced signals, parked tools, gates, hook tasks, examples 38–47; **1.8.0 (2026-12-03)** added `FileSystem.flushDir`, indexed plain-text strings, and pi-images ([CHANGELOG](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/CHANGELOG.md), 2026-12-03).
- **Read-only clients:** a viewer opens Harness with `readOnly: true` (and JSONL storage read-only too); it recovers nothing and rejects every write, `resume()`, and any call that would run tasks ([README main](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/README.md), 2026-12-22).

## Fit assessment for espec

### Which examples to copy for espec

**(a) Human approval gates (PlanGate / RedGate / ProveGate)**

Copy **`44-approval-gate.ts`** as the primary template, **`39-ask-a-person.ts`** for free-standing gate tasks with deadlines, and **`38-signals.ts`** for signal-result handling (`delivered | duplicate | invalid | closed | not_found`). `44` demonstrates the exact `beforeTool` shape ([44-approval-gate.ts](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/test/examples/44-approval-gate.ts), 2026-12-22):

```ts
const Approval = defineSignal({ name: "approvals.decision", version: 1, schema: obj({ allow: bool() }) });
hook(ToolTask, {
  beforeTool: async (call, api, ctx) => {
    if (call.name !== "bash" || !isRisky(call.arguments)) return undefined;
    const key = canonicalDigest(call.arguments);
    const state = await api.readSignal(Approval, key, ctx);
    const until = await api.memo(`approvals.until.${key}`, api.now() + DAY, ctx); // deadline fixed on first pass
    if (state === undefined) {
      questions.set(key, { taskId: api.taskId, command: String(call.arguments.command) });
      return { sleep: { signals: [Approval.key(key)], until } }; // park; whole call phase reruns on wake
    }
    if (state.kind === "expired") return { block: "No approval within a day" };
    return state.value.allow ? undefined : { block: "Not approved" };
  },
});
// host: await harness.signal(taskId, Approval, key, { allow: true }, context);
```

Key design consequence: every wake re-runs the whole `call` phase, so gates that must be re-checked (quiet hours, revocation) belong in a separate first-installed extension, while the approval memo/deadline stays keyed by argument digest. For gates attached to an agent's answer rather than a tool call, copy **`45-review-on-yield.ts`** (`onYield` returning `{ kind: "tasks", tasks: [hookTask(Review, null)] }`, task returns `YieldDecision` `{ continue: "..." }` or `{}`; queued user messages win over `{ continue }`) and **`46-after-tools-terminate.ts`** (`afterTools` task returning `AfterToolsDecision` `{ terminate: true }` or admitting a `whenBusy: "steer"` input). For **PlanGate** specifically, copy **`26-plan-mode.ts`** to switch to a read-only extension + `defineDoc` plan document via `configure()`.

**(b) Interactive conversations (PLAN / RED co-authoring)**

Copy **`19-inbox.ts`** (steers, follow-ups, writes, withdrawal while busy), **`34-submit-in-commit.ts`** (`admit(tx, draft)` with `whenIdle: "reject"` for atomic user/gate replies), **`26-plan-mode.ts`** (read-only PLAN extension and own document), **`14-system-prompt.ts`** (phase-specific prompt sections, `wrapSection`, diff `pi.system` on `configure()`), and **`27-reviewer.ts`** if PLAN / RED are separate conversations with distinct models/tools/dirs. Root conversation + spawned job conversations follow **`07-harness-conversations.ts`** and **`03-owned-conversations.ts`**; long co-authoring sessions need **`24-compaction.ts`**.

**(c) Job/task state machines (JobTask RED→GREEN→PROVE, failure loop PROVE→GREEN)**

Copy **`11-tasks.ts`** + **`23-child-tasks.ts`** as the skeleton: `defineTask<Input, State, Result>` with one handler per phase, `runtime.commit` checkpoint per phase, terminal outcomes `{ status: "completed" | "failed" | "aborted" }`, `abort` handler, and `status: "waiting"` with `on`/`policy` for children. From [23-child-tasks.ts](https://raw.githubusercontent.com/earendil-works/pi-v1.8.0/packages/durable/test/examples/23-child-tasks.ts) (local checkout v1.8.0, read 2026-12-22):

```ts
await runtime.commit(async (tx) => {
  const ids = [await tx.createTask(Child, input, { ownership: { kind: "task", taskId: task.id } })];
  return { status: "waiting", checkpoint: { phase: "decide", ids }, on: ids, policy: "failFast" };
}, ctx);
```

For the **PROVE→GREEN failure loop**, copy **`32-tests-after-edits.ts`**: its `afterRun` `RunTests` durable task calls `conversation.admit(tx, { type: "input", content: "The tests failed… Fix it.", whenBusy: "followUp", requestId: "fix-N" })` in the same commit as its terminal outcome — the exact mechanism for feeding a failed PROVE back into GREEN with a deduplicated `requestId`. Bound retries with **`33-turn-limit-and-continue.ts`** and use **`48-run-ends.ts`**'s `onRunEnd` to observe each run outcome without a `pi.live` watch. For externally verified PROVE (CI), copy **`40-tool-waits-for-webhook.ts`**, **`41-tool-polls.ts`**, **`42-parallel-children.ts`**.

**(d) Clients / dashboards (TUI watching root conversation + task graph)**

Copy **`18-json.ts`** (raw view ops and `pi.live` per change), **`31-transcript.ts`** (windowed transcript with gap fill and `from` resume), **`20-late-join.ts`** (attach mid-run), **`36-durable-views.ts`** (`self.follow` over a Durable view), and **`23-child-tasks.ts`**'s `printGraph(TaskGraph)` helper. Two complementary upstream patterns (not test examples):
- **Chord production dashboard:** [apps/p2/plugins/status/worker.ts](https://raw.githubusercontent.com/earendil-works/pi/main/apps/p2/plugins/status/worker.ts) (2026-12-22) calls `self.follow((observer, ctx) => harness().durable.observeTaskGraph(observer, ctx))` and on each graph change computes `{ tasks, busy, work }` from `LiveDoc` (`live.tools` slots, `live.run.turns`, `live.runFailure`), plus `durable.usage(ctx)`, then pushes a status report. This is the closest existing blueprint for a live root-conversation + task-graph dashboard.
- **Single-process TUI:** the local fact supplied for `/Users/aleksrdvn/Projects/pi-v1.8.0/packages/coding-agent/src/experimental/durable/` could **not be confirmed** (see Open questions); do not rely on it as a copy target.
- **Watch mode constraint:** a `readOnly: true` viewer cannot submit or resume tasks ([README main](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/README.md), 2026-12-22), so either run one process owning Harness + SQLite + TUI, or split writer and read-only viewer processes.

**(e) Git integration (PromoteTask)**

**Honest gap: there is NO git-integration example anywhere in `packages/durable/test/examples` (00–48), and `@earendil-works/pi-durable/tools` exports no git tool** — only `read`, `write`, `edit`, `bash`, `powershell` ([src/tools/index.ts](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/src/tools/index.ts), 2026-12-22). A grep of local v1.8.0 examples for `git|commit|push|branch` returned only the word "commit" in the Durable transaction sense (local checkout v1.8.0, read 2026-12-22). Closest reusable pieces: **`23-child-tasks.ts`** (PromoteTask as a `defineTask` with `abort` rollback), **`40-tool-waits-for-webhook.ts`** (idempotency memo before/after an external effect, `cancel`, signal park for PR checks), **`28-sandbox-per-conversation.ts`** + **`25-coding-agent.ts`** (per-conversation cwd/env pointing at a worktree), **`44-approval-gate.ts`** (gate dangerous git commands by argument digest). `PromoteTask` itself — branch/worktree creation, commit, push, PR, merge, conflict handling — must be written fresh as custom tools/tasks.

### Recommended copy set (minimum viable espec)

1. Bootstrap: `05-harness.ts` + `11-tasks.ts` + `23-child-tasks.ts` + `12-recovery.ts` (SQLite storage per `23`).
2. Gates: `38-signals.ts`, `39-ask-a-person.ts`, `44-approval-gate.ts`, `45-review-on-yield.ts`, `26-plan-mode.ts`.
3. Co-authoring / loop: `19-inbox.ts`, `34-submit-in-commit.ts`, `32-tests-after-edits.ts`, `33-turn-limit-and-continue.ts`, `48-run-ends.ts`.
4. TUI: `18-json.ts`, `31-transcript.ts`, `36-durable-views.ts`, plus `apps/p2/plugins/status/worker.ts` as the graph-follow reference.
5. Promotion: write new, seeded by `40-tool-waits-for-webhook.ts` + `28-sandbox-per-conversation.ts`.

Trade-off: copying `44` verbatim gives tool-level approval but not conversation-level "approve the PLAN" gating; combine `44` with `39`/`45` for all three gates. Copying from **1.11.0** is necessary for `48-run-ends` and for the tagged-union APIs of 1.6.1+.

## Open questions

1. **Git integration upstream:** confirm with maintainers whether any git-specific durable example exists outside `packages/durable/test/examples` (e.g. under `apps/p2` plugins or `packages/coding-agent`), or whether git worktree/promote logic is intentionally app-level. No upstream example was found in the verified directory.
2. **Supplied local TUI fact conflicts with local checkout:** the task context states `/Users/aleksrdvn/Projects/durable-code-agent/packages/coding-agent/src/experimental/durable/` is a reference TUI app with `/agents` and `/tasks`. On 2026-12-22 that directory did not exist in `/Users/aleksrdvn/Projects/pi-v1.8.0/packages/coding-agent/src/experimental/` (only `source-resolver.ts`), and `https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/src/experimental/durable/main.ts` returned 404. Locate the actual checkout/app providing `/agents` and `/tasks` before treating it as a copy source.
3. **`14-system-prompt.ts` omission:** it exists on disk in both v1.8.0 and v1.11.0 but is absent from the README's example table; confirm whether it is intentionally unlisted/legacy or safe to copy for PLAN/RED role prompts.
4. **Exact upstream example count:** the README table plus filesystem evidence supports 49 files (00–48); GitHub's contents API was rate-limited during this check, so a direct directory count on `main` was not obtained. Re-verify with `gh api repos/earendil-works/pi/contents/packages/durable/test/examples?ref=main` when unauthenticated rate limits reset.
5. **`JobTask` failure-loop semantics:** no single upstream example implements a persistent RED→GREEN→PROVE cycle with an explicit PROVE→GREEN retry edge. Decide whether the loop is an `afterRun` admitted `followUp` (as in `32`), an `onYield` `{ continue }` (as in `45`), or a parent `defineTask` owning phase children (as in `23`) — each has different crash/restart and cancellation behavior.
6. **Dashboard process model:** `readOnly: true` Harness rejects writes and `resume()`, so decide whether espec's TUI shares the writer process (single-process, as `apps/p2` worker does) or uses a separate read-only viewer plus an explicit RPC/signal path for human gate answers.
7. **Context7 API docs:** `resolve-library-id` and `query-docs` were unavailable in this environment; API shapes above are verified against raw upstream source and README rather than Context7 snippets.

[Orchestrator note 2026-12-22: open question 2 investigated the wrong checkout; the reference TUI app was verified by the local-inventory scout at /Users/aleksrdvn/Projects/durable-code-agent/packages/coding-agent/src/experimental/durable/ — the 404 on upstream pi-v1.8.0 remains expected, as that app is not part of the pi monorepo.]
