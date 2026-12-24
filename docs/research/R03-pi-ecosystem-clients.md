## Summary

**Verdict:** For the espec MVP, build a **standalone pi-tui application** that owns the terminal and consumes **pi-durable** as the engine (in-process or remote). `@earendil-works/pi-tui` 1.11.0 (published 2026-12-21) is a real, public, MIT-licensed component/renderer substrate, but it ships **no Tabs, Dashboard, or multi-conversation shell**. Tabs, dashboard lists, live conversation rendering, approval dialogs, and keybinding/theme layering must be composed by espec.

Three routes exist today: (1) standalone pi-tui app + pi-durable (**recommended**), (2) in-process `createAgentSession()` SDK (only for single-conversation pi-coding-agent sessions, not pi-durable's watch API), (3) `--mode rpc` subprocess (viable as a transport for commands/state, **not** for rich UI because extension UI degrades). The largest risks are upstream churn (p3/p4 deleted between 1.10.0 and 1.11.0; p2 marked experimental and "will be gone soon"), pi-durable's explicit experimental status, and pi-tui's low-level API surface requiring custom layout work. Pin all `@earendil-works/*` packages to exact aligned versions (1.11.0 as of 2026-12-22) behind an adapter around the durable watch API.

## Facts with sources

### npm package state (checked 2026-12-22)

All four packages are **public**, MIT, authored by Mario Zechner, published under `@earendil-works/`, maintained by `mitsuhiko`, `badlogic`, `rwachtler`; `dist-tags.latest = 1.11.0`, `dist-tags.legacy-node20 = 0.74.2`. Node engine `>=22.19.0` from 0.75.0 (2026-05-17) onward.

| Package | Latest | Publish date (UTC) | npm page | Registry (primary) |
|---|---|---|---|---|
| `@earendil-works/pi-tui` | 1.11.0 | 2026-12-21T22:17:15Z | [npmjs.com](https://www.npmjs.com/package/@earendil-works/pi-tui) | [registry](https://registry.npmjs.org/@earendil-works/pi-tui) |
| `@earendil-works/pi-agent-core` | 1.11.0 | 2026-12-21T22:17:58Z | [npmjs.com](https://www.npmjs.com/package/@earendil-works/pi-agent-core) | [registry](https://registry.npmjs.org/@earendil-works/pi-agent-core) |
| `@earendil-works/pi-ai` | 1.11.0 | 2026-12-21T22:17:04Z | [npmjs.com](https://www.npmjs.com/package/@earendil-works/pi-ai) | [registry](https://registry.npmjs.org/@earendil-works/pi-ai) |
| `@earendil-works/pi-coding-agent` | 1.11.0 | 2026-12-21T22:22:18Z | [npmjs.com](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) | [registry](https://registry.npmjs.org/@earendil-works/pi-coding-agent) |

- `@earendil-works/pi-durable` is also public at **1.11.0** (MIT, `engines.node >=22.19.0`, exports `.`, `/env`, `/tools`, `/storage/*`, `/testing`, `/codemode`, `/images/*`), with `@earendil-works/chord` 1.11.0 as a dependency; [registry](https://registry.npmjs.org/@earendil-works/pi-durable/latest).
- `pi-coding-agent` 1.11.0 exports `"."` and `"./rpc-entry"`, `bin.pi = dist/bundle/cli.js`, and pins all sibling `@earendil-works/pi-*` to `1.11.0` exactly; [registry](https://registry.npmjs.org/@earendil-works/pi-coding-agent).
- Release cadence (from `time` in the registry packuments): `1.0.0` 2026-10-01, `1.7.0` 2026-11-27, `1.8.0` 2026-12-03, `1.9.0` 2026-12-09, `1.10.0` 2026-12-11, `1.11.0` 2026-12-21 — roughly weekly minor releases in Dec 2026.

### pi-tui 1.11.0 API and upstream `docs/tui.md`

- Public exports in [packages/tui/src/index.ts](https://raw.githubusercontent.com/earendil-works/pi/main/packages/tui/src/index.ts) (upstream `main`, read 2026-12-22; matches npm 1.11.0): components `Box`, `CancellableLoader`, `Editor`, `HStack`, `Image`, `Input`, `Loader`, `Markdown`, `MouseRegion`, `ScrollView`, `SelectList`, `SettingsList`, `Spacer`, `Text`, `TruncatedText`, `VStack`, `Container`; core `Component`, `Focusable`, `CURSOR_MARKER`, `OverlayHandle`, `TUI`, `ViewportTUI`, `TuiAltScreen`, `TuiMainScreen`; `KeybindingsManager`, `TUI_KEYBINDINGS`, `Key`, `matchesKey`; `ProcessTerminal`, `Terminal`; `visibleWidth`, `truncateToWidth`, `wrapTextWithAnsi`, `sliceByColumn`. **No `Tabs`, `TabBar`, `Dashboard`, or `SplitPane` export.**
- [packages/coding-agent/docs/tui.md](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/tui.md) (upstream `main`, read 2026-12-22) is **identical** to local install v1.11.0, read 2026-12-22. It documents: `ctx.ui` integration points ("Do not create a second terminal renderer inside an extension"), read-only cached `render(width)` lines, width utilities, `invalidate()` + `tui.requestRender()`, `Focusable`/`CURSOR_MARKER` IME propagation, `ctx.ui.custom()` with `overlay: true` / `blocked: { kind: "question" | "permission" | "auth" }`, `theme.style()` semantic tokens, and `PI_TUI_WRITE_LOG`.
- [pi-tui README (1.11.0 packument)](https://registry.npmjs.org/@earendil-works/pi-tui) adds: overlay anchors (`center`, `top-left`, `bottom-center`, …), `minWidth`/`margin`/`visible(termWidth, termHeight)`, `OverlayHandle.hide/setHidden/focus/unfocus/getBounds`; `TuiAltScreen` with `setLayoutRoot()` + `VStack`/`HStack`/nested `ScrollView`, search, OSC 8 links, copy-on-select; fullscreen mouse `TuiMouseEvent` (`handled`/`capture`/`focus`/`render`); `capturesViewportInput` for `SelectList`/`SettingsList`/`Editor`; synchronized output (`\x1b[?2026h`…`l`); `VirtualTerminal` for tests; `test/chat-simple.ts` official example.

**Local baseline (local install v1.11.0, read 2026-12-22):** all `@earendil-works/*` installed at 1.11.0 (no pi-durable under the pi install path); `docs/tui.md`, `docs/sdk.md`, `docs/extensions.md`, `docs/rpc.md`, `rpc-commands.md`, `rpc-extension-ui.md`, `docs/json.md`, `docs/cli-integration.md` verified; README names [OpenClaw](https://github.com/OpenClaw/OpenClaw) as a real-world integration and states pi omits subagents and plan mode.

### Upstream apps p2/p3/p4 and newer custom-TUI evidence

- **p2** — [apps/p2/README.md](https://raw.githubusercontent.com/earendil-works/pi/main/apps/p2/README.md) (upstream `main`, read 2026-12-22): self-hosted Pi Durable UI built from Chord plugins, explicitly headed **"EXPERIMENTAL — p2 is a prototype. It will be gone soon. … Do not build on it"**. Ships `npm run tui`: an unrestricted launcher owning terminal input/resize/WebSocket/cookies, fetching a self-contained esbuild ESM bundle containing `@earendil-works/pi-tui`, the Chord client, and selected plugins' `tui.ts` facets, running it in a permission-dropped Worker behind a 64 KiB/frame ANSI filter. TUI launcher requires **Node >=26.5.1**; server supports Node 22.19+.
- **p2's TUI design (best available reference for espec)** — [apps/p2/docs/p2-tui-port.md](https://raw.githubusercontent.com/earendil-works/pi/main/apps/p2/docs/p2-tui-port.md) (upstream `main`, read 2026-12-22; Phases P0–P11 done, P12 partly done): composes a `VStack` root of header + body + dock + footer, transcript `ScrollView`, bottom-anchored full-width overlays via `ctx.overlay`, generic `ListOverlay` / `ConfirmOverlay` / `TextViewer` (`P2/src/tui/components/list-overlay.ts`), `TuiCommands` registry with context predicates (`chat`, `sessions`, `overlay:<id>`, `busy`, `owner`), `ThemeRef` for per-instance theming, reload snapshots, per-(session, conversation) drafts and scroll anchors, and `/agents` to switch conversation views. It deliberately does **not** import `packages/coding-agent` at runtime — `@earendil-works/pi-tui` as a library is fine.
- **p3** — [apps/p2/docs/p3-walkthrough.md](https://raw.githubusercontent.com/earendil-works/pi/main/apps/p2/docs/p3-walkthrough.md) (upstream `main`, read 2026-12-22): design for `apps/p3` as successor to p2 with own data dir, Chord v2, no migration of p2 data, and "Chord v2 lives inside p3 until stable, then moves to `packages/chord` … and p2 is deleted".
- **p4** — "One Pi per person: a server on your machine with a worker per session … built on Chord and Durable", Node 26.3.1+, `p4` CLI (`start`, `status`, `apply`, etc.), plugins imported via `@earendil-works/p4/v1`: [README at v1.8.0 (2026-12-03)](https://raw.githubusercontent.com/earendil-works/pi/v1.8.0/apps/p4/README.md), [README at v1.10.0 (2026-12-11)](https://raw.githubusercontent.com/earendil-works/pi/v1.10.0/apps/p4/README.md). At **v1.11.0 (2026-12-21)** and current `main`, `apps/p4/README.md` and `apps/p3/README.md` return 404 ([v1.11.0 p4](https://raw.githubusercontent.com/earendil-works/pi/v1.11.0/apps/p4/README.md), [v1.11.0 p3](https://raw.githubusercontent.com/earendil-works/pi/v1.11.0/apps/p3/README.md)); local v1.8.0 checkout `apps/p4/docs/README.md` describes p4 as built "on main". Replacement direction is **Pi Roam** ([earendil.com/posts/pi-roam/, 2026-12-21](https://earendil.com/posts/pi-roam/)): built on Pi Durable + Chord, web-first, and **"does not yet offer a good terminal interface, though we also want to provide that further down the line."**
- **Newer official custom-TUI examples:** p2 TUI above; Pi Durable's `packages/coding-agent/src/experimental/durable` (one process owns model runtime + Harness + SQLite + TUI, `/agents` switches conversation views) and `experimental/vacation` (~1,300 lines of TypeScript, "most of them the TUI … borrows its TUI components from the Pi coding agent") cited in [Pi Durable, 2026-10-01](https://earendil.com/posts/pi-durable/); [pi-durable-cloudflare](https://github.com/earendil-works/pi-durable-cloudflare) multiplayer demo in [Pi Durable on Cloudflare, 2026-10-16](https://earendil.com/posts/pi-durable-on-cloudflare/); `test/chat-simple.ts` in [pi-tui README](https://registry.npmjs.org/@earendil-works/pi-tui).

### OpenClaw as embedding evidence at scale

- Armin Ronacher, [Pi: The Minimal Agent Within OpenClaw, 2026-01-31](https://mitsuhiko.spicytakes.org/post/2026-01-31-pi): Pi is the minimal agent core around which OpenClaw was built; "remove the UI and output and connect it to your chat. That's what OpenClaw does".
- Historical architecture: [OpenClaw `docs/pi.md` mirror](https://github.com/E-Roar/openclaw-official/blob/main/docs/pi.md) (pins `@mariozechner/pi-*` 0.49.3; **older / potentially stale**): embeds `createAgentSession()` in-process rather than spawning pi or using RPC; subscribes to `message_update`/`tool_execution_*`/`agent_end`, injects custom tools via `customTools` + adapter, overrides system prompt, and uses `@mariozechner/pi-tui` in local TUI mode.
- Namespace migration: [openclaw/openclaw#79477, created 2026-05-08, closed 2026-05-11](https://github.com/openclaw/openclaw/issues/79477) — ~418 source references migrated from deprecated `@mariozechner/pi-*@0.73.0` to `@earendil-works/pi-*@0.74.0` with a package-graph alignment guardrail.
- Internalization: [OpenClaw CHANGELOG 2026.5.22](https://raw.githubusercontent.com/openclaw/openclaw/main/CHANGELOG/2026.5.22.md) — "Agents/runtime: internalize the former Pi agent runtime into OpenClaw, remove legacy package dependencies, and keep Pi-named SDK aliases only as deprecated plugin compatibility."
- Current state (2026-12-22): [OpenClaw `package.json` version `2026.12.17`](https://raw.githubusercontent.com/openclaw/openclaw/main/package.json) pins `"@earendil-works/pi-tui": "1.4.0"` only; [src/tui/tui-local-shell.ts](https://github.com/openclaw/openclaw/blob/main/src/tui/tui-local-shell.ts) imports `Component`, `OverlayHandle`, `SelectItem` from it. Earendil's [Looking Ahead, 2026-12-21](https://earendil.com/posts/looking-ahead/) says `pi-ai` powered "initially Openclaw". **Interpretation:** pi-tui is proven at production scale as a reusable TUI library; do **not** assume OpenClaw still embeds pi's agent runtime.

### Mario Zechner / Earendil writing 2025–2026

- [What I learned building an opinionated and minimal coding agent, 2025-11-30](https://mariozechner.at/posts/2025-11-30-pi-coding-agent/) (**older, potentially stale**): rationale for pi-tui's retained-mode `render(width)` + differential rendering + synchronized output, and explicit design goal of "a simple way to build alternative UIs on top of the agent core"; notes no plan mode, no sub-agents, no built-in to-dos.
- [Pi 1.0](https://earendil.com/posts/pi-1-0/) and [Pi Durable](https://earendil.com/posts/pi-durable/), both **2026-10-01**, by Mario Zechner: Pi Durable is explicitly experimental; `viewState()` + `view.subscribe()`, `watch()` delivering exact commit operations, `watchEvents()`, `submit({ whenBusy: "steer" })`, typed documents, durable tasks, extensions/hooks/signals, multi-client "multiplayer".
- [Pi Durable on Cloudflare, 2026-10-16](https://earendil.com/posts/pi-durable-on-cloudflare/): `watchEvents()` produces an atomic `snapshot` then incremental events over WebSockets; `requestId` dedupe; separate session snapshot for sidebar.
- [Pi Roam, 2026-12-21](https://earendil.com/posts/pi-roam/) and [Looking Ahead, 2026-12-21](https://earendil.com/posts/looking-ahead/): Roam alpha built on Durable + Chord, web-first; no good terminal interface yet.
- **Not found:** a 2025–2026 blog post or talk specifically titled about building third-party clients on pi-tui. (Video/podcast appearances such as "Building pi in a World of Slop" and Syntax.fm #976 exist but were not verified for date/content here → Open questions.)

### pi-durable 1.11.0 watch/approval API (upstream `packages/durable/README.md`, read 2026-12-22)

[packages/durable/README.md](https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/README.md) opens with "> **Experimental.** The API changes without notice between releases" and specifies:
- `root.watch(context)` → `watch.value` + `watch.start(call => { call.value, call.ops })`; windowed `value.entries` starts at newest 50, trims to newest 50 when exceeding 100; `watch(context, { min, max })`; `ConversationTranscript.merge(value)` returns stable `items` with `earlier` marker and gap items, `loadEarlier()`, `fillGap()`, `transcript.resume` for reconnect. `value.docs` includes `pi.live` (partial streamed answer, retry, tool output/details, compactions, `runFailure`), `pi.inbox`, `pi.usage`, `pi.agent`, `pi.provider`.
- `submit({ type: "input", content, whenBusy: "steer" | "followUp" | "reject", whenIdle, requestId, entry })`; `{ type: "write", entry }` appends UI-only entries without invoking the model; `submission.abort()` withdraws queued input.
- `harness.watchTaskGraph(context)` watches every live task (owner edge, status, background, abort flag, owned conversations); `harness.watchDoc()` watches one typed document.
- `defineSignal` + `beforeTool` hook returning `{ sleep: { signals: [Approval.key(key)], until } }` parks a tool until `harness.signal(taskId, Approval, key, { allow: true }, context)` — a durable approval primitive.

## Fit assessment for espec

### Component inventory: what pi-tui supplies vs. what espec must build

| espec MVP need | pi-tui 1.11.0 primitive | Must be composed / built by espec |
|---|---|---|
| Tab strip (Dashboard / PLAN / RED / GREEN) | `HStack`, `Text`, `TruncatedText`, `MouseRegion`, `matchesKey`/`Key` | **Entire tab bar + active-tab state + focus routing**; no Tabs component exists |
| Dashboard: list plans/jobs, progress | `SelectList`, `SettingsList`, `ScrollView`, `VStack`, `Box`, `Loader`/`CancellableLoader`, `Text`, `Markdown` | Row model, status badges, live refresh from durable docs/task graph, command menu |
| Dashboard commands (`create_plan`, `abort_plan`, `approve_plan`, `start_job`, `abort_job`, `approve_red`, `approve_proof`) | `Input`/`Editor` + `CombinedAutocompleteProvider`, `ctx.ui.custom()` overlays (SDK only) | Command registry, keybinding layer via `KeybindingsManager`, confirmation overlays, mapping to durable commits/signals |
| Active-conversation tabs (PLAN/RED/GREEN), human joins | `ScrollView`, `Markdown`, `Editor` (`Focusable` + `CURSOR_MARKER`), `Text` | Conversation-keyed display items, live ops/view merge, scroll anchors, draft/steer/follow-up wiring |
| Theme, terminal, mouse | `theme.fg/bg/style`, `TuiAltScreen`/`TuiMainScreen`, `ProcessTerminal`, `TuiMouseEvent`, `OverlayHandle` | Per-instance theme if hot-reload/preview needed (p2 `ThemeRef` pattern); keyboard path for every mouse action |

**Code sketch A — tab strip composed from pi-tui primitives** (valid for a standalone app; in an extension the equivalent is `ctx.ui.custom()` with injected `tui`, `theme`, `keybindings`, `done`):

```ts
import {
  HStack, Key, ScrollView, Text, TruncatedText, VStack,
  matchesKey, truncateToWidth, type Component,
} from "@earendil-works/pi-tui";

type TabId = "dashboard" | "PLAN" | "RED" | "GREEN";
interface Tab { id: TabId; label: string }

class TabBar implements Component {
  private index = 0;
  constructor(
    private tabs: Tab[],
    private colors: { active: (s: string) => string; dim: (s: string) => string },
    private onSelect: (id: TabId) => void,
    private requestRender: () => void,
  ) {}
  render(width: number): string[] {
    const cells = this.tabs.map((t, i) =>
      i === this.index ? this.colors.active(`[${t.label}]`) : this.colors.dim(` ${t.label} `));
    return [truncateToWidth(cells.join(" │ "), width)]; // every line must fit `width`
  }
  handleInput(data: string): void {
    if (matchesKey(data, Key.ctrl("tab")) || matchesKey(data, Key.shift("tab"))) {
      this.index = (this.index + (matchesKey(data, Key.shift("tab")) ? -1 : 1) + this.tabs.length) % this.tabs.length;
      this.onSelect(this.tabs[this.index].id);
      this.requestRender();
    }
  }
  invalidate(): void {} // no cached lines
}

// Root layout for TuiAltScreen (fullscreen, fixed regions):
const root = new VStack();
root.addChild(new HStack().addChild(tabBar).addChild(new TruncatedText("espec · ready")));
root.addChild(activeSurface);       // dashboard VStack or conversation ScrollView + Editor
root.addChild(new Text("F1 keys · Ctrl+Tab next tab", 0, 0));
tui.setLayoutRoot(root);
```
Notes from upstream rules: prefer `KeybindingsManager` over hardcoded `matchesKey` literals (root [AGENTS.md](https://raw.githubusercontent.com/earendil-works/pi/main/AGENTS.md), accessed 2026-12-22, `## Code Quality`: "Never hardcode key checks (e.g. `matchesKey(keyData, "ctrl+x")`). Add defaults to `TUI_KEYBINDINGS` (`packages/tui`) or `APP_KEYBINDINGS` (`packages/coding-agent`) so they stay configurable."); never mutate `render()`'s returned array; invalidate cached lines and call `tui.requestRender()`; containers wrapping `Editor`/`Input` must implement `Focusable` and propagate `focused` for IME.

**Code sketch B — live conversation rendering and human steering from pi-durable 1.11.0:**

```ts
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ConversationTranscript } from "@earendil-works/pi-durable";
import type { Component } from "@earendil-works/pi-tui";

const transcript = new ConversationTranscript(
  (q, limit, ctx) => conversation.entries(q, limit, undefined, ctx),
);
const watch = await conversation.watch(BACKGROUND_CONTEXT);

const paint = (view: typeof watch.value) => {
  // Stable item identity (entry id / gap item) preserves component caches and scroll anchors
  conversationView.setItems(transcript.merge(view));
  conversationView.setLive(view.docs["pi.live"], view.docs["pi.inbox"], view.docs["pi.usage"]);
  conversationView.invalidate();
  tui.requestRender();
};
paint(watch.value);
watch.start(async (call) => {
  if (call.kind !== "value") return;
  paint(call.value);
  await forwardOpsToRemoteClients(call.ops); // if TUI is a remote client
});

// Human joins PLAN/RED/GREEN conversation:
await conversation.submit(
  { type: "input", content: text, whenBusy: "steer", requestId: crypto.randomUUID() },
  BACKGROUND_CONTEXT,
);
// Dashboard job/plan state: harness.watchTaskGraph(context) + harness.watchDoc(PlanDoc, ...)
// Approvals (approve_red/approve_proof): defineSignal + beforeTool { sleep: { signals, until } }
//   resolved by harness.signal(taskId, Approval, key, { allow: true }, context)
```

### Embedding routes compared

| Route | What it is | Fits espec MVP? | Trade-offs |
|---|---|---|---|
| **Standalone pi-tui app on pi-durable (recommended)** | espec owns `ProcessTerminal` + `TuiAltScreen`, imports `@earendil-works/pi-tui` and `@earendil-works/pi-durable` (or speaks Chord/WebSocket to a harness process). Same pattern as p2's TUI and Pi Durable's `experimental/durable` + `vacation`. | **Yes** — multi-conversation tabs, dashboard, per-tab watch subscriptions, custom approval overlays, no `pi-coding-agent` runtime dependency. | Must implement tab bar, layout, keybinding registry, theme, scroll anchors, reload/resume. Engine must tolerate one writer per storage; `readOnly: true` for viewer-only processes. |
| **In-process SDK (`createAgentSession`)** | `DefaultResourceLoader` + inline extension factories; `prompt`/`steer`/`followUp`/`abort`/`waitForIdle`/`subscribe`; `AgentSessionRuntime.newSession/switchSession/fork` (local install v1.11.0, read 2026-12-22, `docs/sdk.md`). | **Partial** — good if the engine were pi-coding-agent sessions; poor for pi-durable's windowed view/ops and multi-human steering. | Subscriptions belong to the old `AgentSession` and must be rebound after `switchSession`; SDK sessions do **not** load codemode/tool_search/MCP unless added explicitly; one conversation per session; `subscribe()` events ≠ durable commits. |
| **RPC subprocess (`pi --mode rpc` + `RpcClient`)** | Long-lived child, JSONL commands (`prompt`, `steer`, `get_state`, `get_messages`, `get_entries` with durable cursor), typed client (local v1.11.0, `docs/rpc.md`, `rpc-commands.md`). | **Transport only** — espec's own process must render the pi-tui dashboard from events. | `ctx.ui.custom()` returns `undefined`, `setHeader`/`setFooter`/`setEditorComponent`/`setWorking*` are no-ops, `getEditorText()` is `""`, `getTheme()` is `undefined`; dialogs (`select`/`confirm`/`input`/`editor`) require implementing `extension_ui_request`/`response` (local v1.11.0, `docs/rpc-extension-ui.md`). Good isolation/language independence, bad UI extension host. |

### Risks and mitigations

1. **No higher-level shell in pi-tui.** Tabs, dashboard lists, overlays, and command registry are espec code. Mitigate by copying p2's proven patterns (`VStack` root + `ScrollView` body + docked editor + `ListOverlay`/`ConfirmOverlay` + command registry) rather than inventing a new renderer (only one terminal renderer per process).
2. **pi-tui "experimental"/churn.** Although versioned 1.11.0, upstream `AGENTS.md` states "Do not preserve backward compatibility unless the user asks for it" ([root AGENTS.md](https://raw.githubusercontent.com/earendil-works/pi/main/AGENTS.md), accessed 2026-12-22); p2's TUI port guide documents many deviations from coding-agent components and global theme/keybinding assumptions. Mitigate with an isolated `tui/` layer, per-instance theme object, width-safe rendering helpers, and pinned exact versions.
3. **RPC UI degradation.** Never host espec's dashboard or approval overlays inside an RPC-mode extension; use extension dialogs only if the RPC route is chosen and implement the full request/response handler.
4. **Version churn 1.8→1.11 (2026-12-03 → 2026-12-21).** `apps/p3` and `apps/p4` exist at v1.8.0/v1.10.0 but 404 at v1.11.0; p2 is marked "will be gone soon"; `@mariozechner/pi-*` → `@earendil-works/pi-*` migration in May 2026 broke 418 OpenClaw references; OpenClaw then internalized the agent runtime in 2026.5.22 while staying 7 minors behind on pi-tui (1.4.0 vs 1.11.0). Mitigate by building on published npm libraries (not upstream `apps/*` internals), pinning one aligned `@earendil-works/*` version set, and wrapping `watch()`/`ConversationTranscript` behind an espec adapter.
5. **Runtime requirements.** pi-tui/pi-durable require Node >=22.19.0; p2's TUI launcher pattern requires Node >=26.5.1 and p4 required Node >=26.3.1. Requirement for espec depends on whether a sandboxed launcher/worker is adopted.
6. **UI correctness details.** `render(width)` lines must never exceed `width`; cached lines are read-only; theme-colored strings baked into state must be rebuilt on theme change; `Focusable` must be propagated into child `Editor`/`Input` for CJK IME; `TuiAltScreen` viewport keys (`tui.altScreen.*`) take precedence over app commands; every mouse gesture needs a keyboard equivalent (fullscreen mouse only).

**Recommendation:** Implement espec's TUI as a standalone `@earendil-works/pi-tui` 1.11.0 app using `TuiAltScreen` + `VStack`/`HStack`/`ScrollView`/`SelectList`/`Editor` and a custom `TabBar`; subscribe to pi-durable 1.11.0 `watch()` + `ConversationTranscript` per conversation tab and `watchTaskGraph()`/`watchDoc()` for the dashboard; express `approve_red`/`approve_proof` as durable `defineSignal` + `beforeTool` gates surfaced through `ctx`-like overlays. Treat SDK and RPC as optional alternative engine adapters behind a narrow interface, not as the UI host.

## Open questions

- Exact published version/date and 1.8→1.11 API delta for `@earendil-works/pi-tui` (`CHANGELOG.md` not fetched); whether any Tabs/Dashboard component is planned upstream.
- Whether a future Pi Roam terminal client will replace p2's TUI or become the official dashboard-on-pi-tui reference; upstream says only "further down the line" (2026-12-21).
- Node floor for espec: >=22.19.0 (pi-tui/pi-durable) vs >=26.5.1 if copying p2's permission-dropped launcher/worker sandbox.
- Signatures and wire encoding for forwarding pi-durable `WatchCall.ops` to a separate TUI process (Chord `WatchHandle` types at 1.11.0 not inspected).
- Whether `pi-coding-agent` 1.11.0's `rpc` mode can expose pi-durable-backed jobs directly, or whether espec must define its own JSONL command set.
- Convenience/stability of `ctx.ui.custom()` overlays vs. standalone `OverlayHandle` composition for approval dialogs, and how program-status `blocked` reporting should surface for `approve_plan`/`approve_red`/`approve_proof`.
- Whether Mario Zechner has a dated 2026 blog post or talk specifically about third-party clients on pi-tui (not found in searched sources; video/podcast dates unverified).
