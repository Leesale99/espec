# pi-durable research notes — espec v2 architecture

Research round for the espec v2 brainstorm (supersedes the wrapper-orchestrator design in `docs/archive/DIP_ENGINE_NATIVE.md`). Goal: express the espec workflow natively in pi-durable primitives instead of wrapping the engine.

Sources: blog post https://earendil.com/posts/pi-durable (1.0.0-era), the pi monorepo clone at `/Users/aleksrdvn/Projects/durable-code-agent` (pinned at v1.0.0, includes `packages/durable` and `packages/coding-agent/src/experimental/durable`), and the installed `@earendil-works/pi-durable@1.8.0` typings at `node_modules/@earendil-works/pi-durable/dist`.

## Files

- `01-blog-post.md` — the author's own framing: harness/conversation/task definitions, crash semantics, forks, extensions, hooks chain, compaction/reset/handoff, docs, watch surface.
- `02-package-source-v1.md` — deep recon of `packages/durable` v1.0.0 sources + docs: defineTask, defineDoc/fork policies, extensions/sections, defineTool/replay, hooks firing table, conversation/fork/ownership, compaction/reset/handoff, watches, harness/registry.
- `03-examples-00-16.md` — per-example findings for the canonical test examples 00–16 (Session kernel, docs, forks, watches, harness, tasks, recovery, chat, system prompt).
- `04-examples-17-31.md` — per-example findings 17–31 (tools/hooks, inbox, late join, foreground/background subagents, child tasks, compaction, plan mode, reviewer, sandbox, tool override, reload/restart).
- `05-durable-coding-agent.md` — the earendil-works durable coding-agent experiment (`packages/coding-agent/src/experimental/durable`): composition root, session locking, view/controller boundary, TUI attachment, subagent tool.
- `06-version-delta-v1-to-v1.8.md` — full 1.0.0 → 1.8.0 breaking-change inventory and the current (1.8.0) canonical API shapes we must design against.

## Vocabulary corrections (1.0.0 → 1.8.0)

| We said (1.0.0 / blog) | Reality in 1.8.0 |
|---|---|
| `defineTool` with `reply: safe` | Field is `replay: "safe" | "unsafe"`, default `unsafe` |
| `thread.watch()` | No `Thread` type; canonical is `Conversation.watch(context, window?)` |
| `watchEvents()` | Removed in 1.5.0 → `Conversation.watch()` + `ConversationTranscript` |
| `viewState()`, `documentState()`, `taskGraph()` | Removed in 1.5.0 → `watchDoc()`, `Conversation.watch()`, `watchTaskGraph()`, `observe*` |
| `submit(tx, draft)` | Renamed `admit(tx, draft)` (1.6.1) |
| TypeBox tool schemas | pi-schema (`obj({ n: num() })`); any JSON Schema accepted |
| waiting-only parks | Also `sleeping` states with **signals** (1.6.0) — the human-gate primitive |
| `runtime.sleep()` | Removed in 1.4.0 → committed `{ status: "sleeping", until?, signals? }` or `sleepUntil()` |

The design record for the new architecture is `docs/DESIGN_RECORD.md`.
