# In-process Pi Durable + pi-tui application — research notes

> **Archived — v1-era material.** This document describes the pre-v2 tree that was removed and no longer exists. It is superseded by [`AGENTS.md`](../../../AGENTS.md) (the architecture contract) and [`docs/DESIGN_RECORD.md`](../../DESIGN_RECORD.md) (the v2 design record). Keep it for history only; do not use it as a contract or as an API reference.

The verified reference pattern for a **single-process** Pi Durable + pi-tui application, from Pi's own coding
agent: the evidence base for "one process, not a service + client", read rather than executed
(see [Unverified / caveats](#10-unverified--caveats)).

Sources:

- Repo `earendil-works/pi`, tag **v1.0.0** (commit `a13d35a742c6ef8462812a28fbe1d8c8b7431c32`), directory
  `packages/coding-agent/src/experimental/durable/`: `README.md`, `harness-setup.ts`, `main.ts`, `prompt.ts`,
  `runtime.ts`, `sessions.ts`, `subagent.ts`, `tui.ts`.
  Raw URL form: `https://raw.githubusercontent.com/earendil-works/pi/v1.0.0/packages/coding-agent/src/experimental/durable/<file>`
- `@earendil-works/pi-tui` v1.0.0 [`README.md`](https://raw.githubusercontent.com/earendil-works/pi/v1.0.0/packages/tui/README.md)
- `@earendil-works/pi-durable` **1.7.0** installed here: [`README.md`](../../../node_modules/@earendil-works/pi-durable/README.md) (1,154 lines)
- [`05-context-tui-and-app-services.md`](05-context-tui-and-app-services.md), [`../MVP.md`](../MVP.md)

Pinned: example repo **v1.0.0**; local `pi-durable` **1.7.0**; local `pi-tui` **1.7.0** (Pi install tree, per
doc 05). The example's source was **read, not executed** — no command here was run.

## 1. What the example is

A small complete Durable application inside Pi's own repo: a chat client with a model runtime, a SQLite-backed
Harness, persistent sessions, subagents, and a task panel, all in one Node process started from one `.ts` file
in `experimental/`, so it is product code in the same tree as the coding agent.

| File | Responsibility | Basis |
|---|---|---|
| `README.md` | What it is, how to launch, the process model | read |
| `main.ts` | Entry point: `--continue` / `-c` handling, `openDurable(...)`, then `runDurableTui(...)` | read |
| `runtime.ts` | `openDurable()` wiring, root conversation, `DurableView` + `DurableController` | read |
| `tui.ts` | `runDurableTui()`, renderer, component tree, editor handlers, task panel, footer, notices | read |
| `subagent.ts` | `subagent` tool: child conversation in the same Harness, driven by a submission | read |
| `sessions.ts` | Session layout, lock, newest-session pick for `--continue` | inferred from storage facts |
| `harness-setup.ts` | Registry assembly (CodingTools, extensions) | inferred from `openDurable()` |
| `prompt.ts` | `createPiPrompt(...)` system-prompt extension | inferred from `openDurable()` |

Launch: `node --import ./packages/coding-agent/src/experimental/source-resolver.ts
packages/coding-agent/src/experimental/durable/main.ts`; `--continue` (also `-c`) opens the newest session, any
other argument throws `Unknown argument`.

## 2. Process model

The README states the process model in one sentence: one process owns the model runtime, the durable Harness,
its SQLite storage, and the TUI (*paraphrased; verbatim sentence not captured*). Consequences in the code:

- **No IPC and no second writer.** Nothing here opens a socket, spawns a TUI subprocess, or serializes
  client/service messages; the TUI imports the controller and calls it in-process. Consistent with pi-durable
  1.7.0: "One process writes a storage at a time; there is no cross-process locking" (README line 1051).
- **Subagents are conversations, not processes.** A child is created inside `api.commit()` with
  `ownership: { kind: "task", taskId: api.taskId }` and driven by a submission — pi-durable 1.7.0 *Abort and
  Subagents* (README lines 882–929), implemented in `subagent.ts`.
- **Session lock.** Sessions at `~/.pi/agent/experimental/durable-sessions/<cwd-hash>/<session>/session.sqlite`
  behind a `proper-lockfile` lock (stale after ~10s; 12 retries × 1s), which keeps two instances off one session.

### The invariant trade, stated plainly

"Closing the TUI must not stop FeatureJobs" is **not** satisfied by a single process. Closing the process stops
the scheduler: no task runs, and `harness.signal()` cannot be called, so a task sleeping on a typed signal is
not woken until a process reopens the session. What the pattern buys is *durability* instead of *liveness*:

- Work interrupted by close stays pending; `resume()` restarts the scheduler (pi-durable README line 127), and
  `openDurable()` calls `harness.resume()` on every start. `close()` stops invocations **without writing
  outcomes**, so reopen resumes rather than fails them (README lines 1084–1096).
- A task parked on `signals` holds no process and no spend while waiting (README lines 214–262), so a paused
  process costs nothing but latency.

Jobs are not lost, only paused — the pause is the whole process; work that continues without the UI needs a
supervisor or a second process.

## 3. Startup and the UI boundary

`main.ts` is two calls: `const durable = await openDurable(...)` (session + Harness + registry), then
`await runDurableTui(durable.view, durable.controller, durable.settings)`.

`openDurable()` (`runtime.ts`), in order: select and lock the session (newest for the cwd under `--continue`);
create `ModelRuntime`, `SettingsManager`, and HTTP config; open a `Harness` over Node SQLite; install
`CodingTools`, `createPiPrompt(...)`, and a `Subagent` extension into the `Registry`; `await harness.resume()`;
create the root conversation and read its attached replicated state. Initial model/thinkingLevel are applied
**only when creating a new session**. The root, verbatim from `runtime.ts`:

```ts
const root = await harness.root(context, {
  agent: {
    cwd: location.cwd,
    ...(initial?.model === undefined ? {} : { model: initial.model }),
    ...(initial?.thinkingLevel === undefined ? {} : { thinkingLevel: initial.thinkingLevel }),
  },
});
let conversation: AttachedReplicatedState<ConversationView> = await root.viewState(context);
```

Root id is `ROOT_CONVERSATION_ID`, labelled `main`; `/agents` switches `current` to a subagent instead.

### The boundary

`runtime.ts` exports the whole UI contract as plain values:

```ts
/** Everything the TUI renders. Plain values; no Harness objects cross this boundary. */
export interface DurableView {
  conversation: ConversationView;
  conversations; models; notices; tasks?: TaskGraph;   // excerpt
}
```

plus a `DurableController` of async methods. The render loop is a subscription applying the newest snapshot —
`tui.ts`: `const unsubscribe = source.subscribe(() => view.apply(source.current()));` — and every controller
call is serialized through a private `command()` queue, so no two Harness operations interleave.

The reusable idea: **the TUI holds no Harness handle**, only a snapshot plus a method bag — exactly the shape a
socket or web client would need, which is why deferring Option B (doc 05) stays reversible.

## 4. Driving chat

`tui.ts` wires `this.#editor.onSubmit = handlers.submit`; handlers call the controller: `submit` →
`controller.submit(trimmed, "steer")`, `followUp` → `controller.submit(text, "followUp")`, `abort` →
`controller.abort()`. Controller:

```ts
submit: (text, whenBusy) => command(async () => watchAnswer(await current.submit({ type: "input", content: text, whenBusy }, context))),
abort:  () => current.abort(context).catch(fail),
```

Submits are queued; **abort deliberately is not**, so Esc works while a command is in flight. `watchAnswer()`
subscribes to the settled submission and turns it into a notice.

## 5. Surfacing background work

| Surface | Source | Rendering |
|---|---|---|
| Task panel | `harness.taskGraph(context)` via `controller.toggleTasks()` (opens, subscribes); starts open, `/tasks` toggles | `DurableView.tasks?: TaskGraph`; header reads `Tasks (${nodes.length} live, /tasks to hide)` |
| Task line | `describeTask()` | `kind #id`, status/phase, `waiting on ...`, `background`/`aborting`, `owns conversation ...`, nested |
| Queued input | `pi.inbox` | `[steer]` / `[followUp]` / `[write]` lines |
| Status line | conversation docs | `Retrying`, `Waiting for deferred response`, `Compacting`, `Running X... (esc to abort)`, `Working` |
| Footer | conversation view | model, thinking, usage, context %, conversation label |
| Notices | controller + `onReport` | last 4 rendered, last 20 retained in `runtime.ts`; reports map to warnings |

Freshness rules worth copying: the task graph is a live watch, not a poll — a task "appears with the commit that
creates it and leaves with the commit that makes it terminal", and after a restart `running` tasks "show as
`pending` until they run again" (pi-durable README lines 956–972), so the panel must be able to say `pending`
honestly. **`No answer: ...`** notices come from a submission watcher that watches only submissions *this
process* made; recovered turns deliberately emit none, because recovery is not a failed answer. Nothing here
notifies anyone outside the terminal (§7).

## 6. Human authority

| Kind | Actions |
|---|---|
| Editor and keys | submit (steer), follow-up, Esc to abort, Ctrl+D to exit |
| Slash commands | `/agents`, `/model`, `/compact`, `/tasks` |
| Launch | `--continue` / `-c` to pick a session |
| Model tools | `CodingTools` (`read`, `write`, `edit`, `bash`) + prompt + subagent extensions |

**Finding: there is no approval, permission, or ask-user tool.** Nothing in the registry asks a human to
confirm anything, and no approval state exists in the view. Human authority is *commands and keybindings handled
before or outside the model turn*, not a tool the model calls — so an approval step belongs to the host/command
surface (and, per pi-durable, to a typed signal the host delivers), never to a tool the agent calls on itself.

## 7. pi-tui inventory

From v1.0.0 `packages/tui/README.md`:

| Area | Available |
|---|---|
| Renderers | `TuiMainScreen` (preserves scrollback), `TuiAltScreen` (fixed viewport, app-owned scrolling, mouse); differential + synchronized output |
| Text / input / progress | `Text`, `TruncatedText`, `Markdown`, `Input`, `Editor`, `Loader`, `CancellableLoader` |
| Selection | `SelectList`, `SettingsList` |
| Layout / media | `Container`, `Box`, `VStack`, `HStack`, `ScrollView`, `Spacer`, `Image`, `MouseRegion` |
| Plumbing | overlays, focus/IME (`Focusable`, `CURSOR_MARKER`), key matching (`matchesKey`/`Key`), `ProcessTerminal`/`VirtualTerminal`, width utils (`visibleWidth`, `truncateToWidth`, `wrapTextWithAnsi`) |

The example uses `TuiAltScreen`, `ProcessTerminal`, `Container`, `VStack`, `ScrollView`, `Input`, `SelectList`,
`Markdown`, `Text`, `TruncatedText`, `Box`, and a local `fuzzyFilter` helper. Still absent (unchanged from doc
05's 1.7.0 inventory): **no table/grid, no tree, no notification/toast component**, no job-graph view, no diff
viewer; overlays are the only built-in modal. Renderer choice: chat wants `TuiMainScreen` (native scrollback,
terminal search/copy); a multi-region dashboard wants `TuiAltScreen` (fixed viewport, app-owned scrolling, mouse).

## 8. How this maps onto espec

- **Build the view/controller boundary first, even in-process**: `DurableView` as plain values, no Harness
  objects; controller as async methods serialized through one queue.
- **One writer process per session**, session lock as guard, `harness.resume()` on every start.
- **Human-authority actions are commands, not tools**; approval state travels as typed signals from the host.
- **`watchTaskGraph()` is the live job view**; terminal tasks leave it, history comes from `scanTasks({ kind })`.
  Do not duplicate live status in a second catalog. **`onReport` maps to warnings**: reports are diagnostics.
- **New work, not reuse**: the example has no notification channel of any kind (no sound, email, desktop
  notification, or external alert in these files), no approval UX, and no status artifact beyond notices. An
  attention layer ("a job needs a human") is espec-original; pi-tui has no toast either.
- **Wake-ups need a running process**: a parked task costs nothing, but no signal arrives while the process is
  down, so anything with a deadline belongs in a supervised process.

## 9. Relationship to `05-context-tui-and-app-services.md`

Doc 05 recommended **Option B** — a long-lived host service owning the Harness, TUI client over a Unix socket —
so that closing the UI cannot affect jobs; nothing here contradicts the mechanism it identified (in-process
scheduler, no cross-process live watch).

What is new is a precedent: Pi's own Durable application at v1.0.0 **ships Option A** — single process, one file
to launch, a plain-value view plus a controller as the only seam. Deferring the socket is therefore defensible
and precedent-backed, provided the §2 trade is written down as a weakened invariant (durability, not liveness).
That boundary keeps the socket reachable: today's controller becomes tomorrow's RPC handler, today's `DurableView`
snapshot tomorrow's pushed event.

## 10. Unverified / caveats

- **Nothing was executed.** The launch commands, `--continue`, lock timing, and panel behaviour were read, not
  run; every runtime claim inherits that. The README's process-model sentence is **paraphrased**, not quoted
  verbatim. The v1.0.0 **release date is unknown**, as is its ordering relative to local pi-durable 1.7.0 / pi-tui
  1.7.0; **Node version not verified** for `--import ./source-resolver.ts`. **Scheduler wake-up internals** were
  read from `packages/durable` and its 1.7.0 README, not from the example.
- **No repo-wide audit for approval tools**: the "no approval tool" finding covers this directory's registry
  wiring only; extensions elsewhere in the repo were not surveyed.
- **Cross-check against local 1.7.0** (all present, so this pattern is buildable on the pinned version):
  `harness.watchTaskGraph(context)` with live-only semantics (*Task Graph*, lines 956–972);
  `harness.signal(taskId, Signal, key, value, context)` and its results (*Signals*, lines 214–262); one wait per
  key ("a second sleep on it is rejected", line 249); `readOnly: true` opens safe beside a writer, where "every
  write, `resume()`, and every call that would run tasks rejects with `ReadOnlySession`" and "SQLite storage
  opens as usual: SQLite's file locks keep it safe beside the writer" (line 127); `close()` stopping invocations
  without writing outcomes (lines 1084–1096); `{ background: true }` "only valid for conversation-owned
  tasks" — "A task created with `{ background: true }` is a boundary… `root.abort(context, { background: true })`
  aborts it too" (line 922).
