# pi-durable research notes — espec v2 architecture

Research round for the espec v2 brainstorm. Goal: express the espec workflow natively in pi-durable primitives instead of wrapping the engine.

Sources: the 1.8.0 delta and the canonical examples, read from the pinned local checkout of `earendil-works/pi` at tag `v1.8.0` (commit `867444aa64f64a5dd69efe74a620530fa5fd37ea`, 2026-12-03) at `/Users/aleksrdvn/Projects/pi-v1.8.0`, plus the installed `@earendil-works/pi-durable@1.8.0` typings at `node_modules/@earendil-works/pi-durable/dist`. The npm tarball ships only `dist`, `README.md` and `CHANGELOG.md` (`files` field), so `packages/durable/test/examples` exists only in that checkout — it is the only offline source of the examples; see **Upstream status** below.

## Files

- `06-version-delta-v1-to-v1.8.md` — full 1.0.0 → 1.8.0 breaking-change inventory and the current (1.8.0) canonical API shapes we must design against.
- `07-examples-00-15.md` — per-example findings for examples 00–15, the layers underneath: sessions, documents and forks, owned conversations, watches, the Harness, agent configuration, registry reload, extension state, tasks, recovery, chat, system prompt, real model.
- `08-examples-16-31.md` — per-example findings for examples 16–31: coding tools, print/JSON projections, inbox, late join, foreground and background subagents, child tasks, compaction, coding agent, plan mode, reviewer, per-conversation sandbox, tool override, reload/restart, transcript.
- `09-examples-32-47.md` — per-example findings for examples 32–47, the signal/park/gate wave (`afterRun`/`onYield`/`afterTools`, signals and sleeps, tool parks, approval gate, subagent wait, image fitting) plus the six engine constraints they pin down.

## Upstream status — verified 2026-12-08

- **Registry.** `latest` is `1.8.0`, published 2026-12-03. There is no `1.8.x` patch and no `1.9` (recent line: 1.6.0 11-20, 1.6.1 11-25, 1.7.0 11-27, 1.8.0 12-03). `engines.node` is `>=22.19.0`.
- **Main is ahead and unstable.** `[Unreleased]` already changes `pi.live` to schema v4 (a retry backoff gains `from` beside `at`) and reworks codemode `api()` and discovery (`discoveryCatalog()`). Do not track main; pin an exact version and read the CHANGELOG of that tag.
- **Example corpus.** 48 examples exist at the tag (`00`–`47`, 4868 lines). The only post-tag change to `test/examples` is `21-subagent-foreground.ts` (+42/−6, commit `2f824e0f`, shipped after 1.8.0); files 07–09 note this where it matters.
- **The durable coding-agent experiment is gone.** `packages/coding-agent/src/experimental/durable` was deleted upstream on 2026-10-12 (commit `7472cda`, 161 files: `README.md`, `main.ts`, `runtime.ts`, `sessions.ts`, `harness-setup.ts`, `prompt.ts`, `subagent.ts`, `tui.ts`). The local clone at `/Users/aleksrdvn/Projects/durable-code-agent` (pinned v1.0.0) is a HISTORICAL reference only. The living canonical examples are 00–47 (files `07`–`09`); the living references are the package README, `docs/spec.md`, and `CHANGELOG.md` on main.
- **Hosting: Cloudflare `PiHarness`.** `agents@0.35.0` (2026-12-04, and `0.35.1` on 2026-12-08) peer-depends `@earendil-works/pi-durable` at `~1.8.0`; `0.34.1` (2026-11-25) said `~1.6.1`. It supports one Pi minor at a time and rolls forward only: Pi 1.8 migrates the session store when it opens, and an earlier Pi refuses a migrated store. One Durable Object per session, over that object's SQLite. One lifecycle job driven by `wake()`: it refreshes itself as a heartbeat while work runs, is due at the first sleep, and sets **no alarm** while a tool is parked on a signal with no deadline — the object hibernates until `harness.signal()` arrives, which schedules the wake before delivering the value. The only 30-second figure in those docs is the retry backoff of a failing lifecycle step (doubling, capped at 10 minutes), not a heartbeat interval. There is no approval primitive: an approval is a `beforeTool` gate plus `harness.signal()` from the request that carries the answer. The deployed page is drift-prone: `developers.cloudflare.com/agents/harnesses/pi/` was read as `~1.6.1` at one point and reads `~1.8.0` on 2026-12-08, matching `docs/agents/harnesses/pi.md` in the repo — trust the repo file.
- **Issue watchlist** (state on 2026-12-08; all user-reported and `durable`-labelled, with no maintainer reply: new-contributor issues get an auto-close comment and are reviewed later, so two are already closed `not_planned` with the label `untriaged`): #12508 *open* — a commit silently drops writes made through `(doc.x ??= {})[k] = v`; #12181 *open* — a restart mid-answer can leave a progress delta that makes `pi.live` permanently unreadable; #12414 *open* — a truncated tool call settles `done` with no text and no tool result; #11846 *open* — in-memory awaits across restarts hit `restartLimit`, with sleeping parks as the workaround; #12914 *closed not_planned* 2026-12-08 — compaction deadlock when the conversation exceeds the active model's context window; #12828 *closed not_planned* 2026-12-04 — `StoreStorage.open` UNIQUE collision on 1.8.0 when one document kind is another kind wrapped in quotes (SQLite unaffected). Discussion #12906 (not reachable here without auth) reports a production 13-role cluster running two local patches: a Chord `PathError` under concurrent dispatch, and `SqliteStorage` `checkGlobalIds` on an aborted-stream replay.
- **No hosted docs site.** `pi.dev/docs` redirects to `docs.pi.dev`, which has no durable section (checked 2026-12-08). The package README, `docs/spec.md`, `CHANGELOG.md`, and `test/examples` are the whole reference.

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

The target design for the rebuild is `docs/DESIGN_FROM_ZERO.md`; the settled decisions live in `docs/DECISION_LEDGER.md`.
