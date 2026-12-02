# Session 11 — TUI and operator experience

**Status:** Not started  
**Planning output:** `docs/planning/plans/11-tui-and-operations.md`  
**Read first:** Session 10 output; `docs/research/05-context-tui-and-app-services.md` §§2, 5, 7; sketch §§10.4–10.5 and acceptance criteria 27–32.

## Goal

Design a useful dashboard-first `pi-tui` client with clear attention/action flows, safe approvals, bounded rendering, and reconnect behavior. It contains no scheduler, direct storage writer, or workflow policy.

## Decisions to make

- MVP views: Overview, FeatureJob detail, Main, conversation inspector, Project/health; navigation model and default landing view.
- Job grouping/status language for active, ready, waiting, blocked, attention, completing, and terminal outcomes without conflating domain/task states.
- Overview/detail fields, blocked/conflict explanations, stage/worker/conversation links, claims/candidate/proof/artifact presentation, and redaction.
- Main chat rendering/editor behavior, streaming, history paging, specialist/result presentation, and handoff/reset controls.
- Operations and confirmations for plan/RED decisions, scheduling exceptions, pause/resume/cancel/retry, promotion, export, and cleanup.
- Keyboard/mouse controls, focus, overlays, notifications, search, narrow terminals, no-color/accessible status cues, and copyable IDs.
- Event rendering/resync/loading/offline/error states, backpressure, large transcripts/logs, and performance budgets.
- tmux recommendations and service log viewing; no per-job tmux lifecycle and no runtime dependency on tmux.

## Required design outputs

- Text wireframes and navigation/state diagrams for every MVP view and empty/loading/error/offline state.
- View-model contracts mapped exclusively to session 10 APIs/events; no Pi Durable types leaking into widgets unnecessarily.
- Custom component plan for tables/trees/status bars/notifications using `TuiAltScreen`, layouts, `ScrollView`, `SelectList`, `Markdown`, and `Editor` where appropriate.
- Approval UX that displays exact plan/spec/candidate hashes and consequences, requires deliberate confirmation, and never treats a bare Enter as approval.
- Command/keybinding table, operation result/error handling, audit feedback, and multi-client update behavior.
- Rendering/reconnect test strategy and operator troubleshooting/runbook requirements.

## Implementation phases to plan

1. Client shell, service connection, theme/keymap/navigation, and offline/reconnect handling.
2. Overview and job list/detail view models with sequenced live updates.
3. FeatureJob detail, reservations/conflicts, claims, candidate/proof, and artifact views.
4. Main conversation with streaming input/history and conversation inspector.
5. Human actions/confirmations, export/cleanup, and safe error/audit feedback.
6. Project/health/diagnostics, responsive/performance/accessibility tests, and optional tmux launcher docs.
7. Operator acceptance run: disconnect/kill TUI while a real job continues, reconnect, approve, and inspect proof.

## Explicitly defer

Web GUI, rich side-by-side diffs, graph visualization, remote approvals, and any direct Pi Durable/SQLite access from the TUI.
