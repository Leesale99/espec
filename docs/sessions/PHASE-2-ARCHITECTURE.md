# Phase 2 — Architecture Session (fresh-session handoff, self-contained)

**You are starting a session with a clean context.** This document is self-contained. Execute it end to end.

## What this is

The dedicated core/ports/adapters architecture session (D16, owner-requested and owner-approved 2026-12-24): work the full decomposition of espec into a **small pure core + ports with swappable adapters/plug-ins**, record the decisions as D18+ in `docs/PROJECT.md`, and produce full-grain §5 (System architecture) content for the final PROJECT.md restructure.

**First principle (D16, binding on everything):** "the harness needs to stay pure" — keep the core small; wherever a boundary exists, model it as a port with swappable adapters / plug-ins, never core code. Already-decided instances: `SandboxBackend` (D10 — backend choice is a plug-in decision, never an architectural commitment), report adapters per runner family (D7/R19), kits as opt-in plug-ins over a generic core (D15), checks as plain host commands with zero language knowledge in core (D3), strict config as the trust boundary (D14b), TUI as a client over watch/transcript APIs (R03/D2).

## Read first (in order)

1. `docs/PROJECT.md` — ALL decisions D1–D17. Read in full before composing any question; re-read before every question.
2. `docs/research/INDEX.md` — then the specific files: R01 (pi-durable 1.11.0 API), R03 (pi-tui / client routes), R06 (SandboxBackend interface + landscape), R07 (engine alternatives), R11 (gate patterns), R19 (report adapters), R23 (config schema).
3. `docs/OVERVIEW.md` — owner intent (read-only, background).

## Protocol

1. **Researcher FIRST, before any discussion.** Dispatch a `researcher` subagent covering: (a) pi-durable 1.11.0 extension points relevant to a plug-in harness — signals, `beforeTool`/`afterTools` hooks, tool registration incl. `ToolRegistration.subject()`, the `api.env` hook, `onRunEnd`, watch/observe APIs, and plugin/extension mechanisms in the wider pi ecosystem (p2's `TuiCommands` registry, extension APIs); (b) ports-and-adapters / plug-in architecture patterns in comparable local-first developer tools (editors, test runners, linters, git tooling — what they keep in core vs make pluggable, and how plug-ins are loaded/trusted); (c) core-vs-plug-in splits in agent harnesses (hooks/extensions models of the major coding agents). Persist findings via a `worker` as `docs/research/R24-architecture-plugins.md` and add it to INDEX.md. Researchers cannot write files — the orchestrator persists their output.
2. **One question per turn** (interview protocol, unchanged): state topic + why it matters; present options with sources/dates from `docs/research/`; give YOUR recommendation with rationale, including a challenge where warranted; ask exactly one decision-forcing question.
3. **Record continuously.** After each answered question, dispatch a `worker` to append `### Dn — title (owner-approved)` to `docs/PROJECT.md`.
4. **Challenge, don't obey. Silence is not approval.**

## Decomposition agenda (each item becomes a Dn decision)

For each port: the interface sketch, the MVP adapter (default + fallbacks), and what is explicitly OUT of core:
1. **Sandbox backend** — D10 has the interface sketch (`create(conversation, mounts, image, networkPolicy)`, `exec`, `snapshot`, `destroy`) plus D12's stop/ensureRunning semantics; refine and finalize.
2. **Check runner** — D3/D6: host-executed checks, three-way classification, retry policy. Port or core?
3. **Report adapters** — D4/D7/R19: per-runner-family structured-report readers + stdout fallback, feeding the red digest.
4. **Storage** — D11: pi-durable engine store (pinned dep) + espec-owned `audit.db`. Is storage a port? What exactly is core here?
5. **Git layer** — D3/D12: worktrees, settlement commits, archive tags, promote presets.
6. **Conversation/subagent configuration** — D8: pi-durable child-conversation patterns as configuration, never reimplementation.
7. **TUI client** — R03/D2: standalone pi-tui app over watch/transcript APIs as a client port (pi-tui ships no Tabs/Dashboard — composition work lives client-side).
8. **Kits** — D15: config+scaffolding plug-ins over the generic core.
9. **CLI** — D14: thin shell over a core programmatic API?
10. **THE CORE LIST (mandatory output)** — an explicit, owner-approved list of what can NEVER be a plug-in. Candidates: task/gate state machines (D17 already declares the task/gate substrate core), hash verification, audit-ledger writes, mount-topology policy, no-agent-PROVE, strict config validation.

## Session-specific challenge list

- **Core bloat:** every "just this once" addition to core is a D16 violation — challenge each.
- **Interface stability vs experimental deps** (R04: pi-durable breaking changes) — port interfaces must be espec-owned, thin, and stable across dependency churn.
- **Plug-in trust:** kits write strict-validated config (D14b). If ANY code-level plug-in exists (vs config-only), how is it loaded safely? Default suspicion: config-only plug-ins in MVP+.
- **Don't redesign decided behavior:** D1–D16 fix product semantics; this session shapes STRUCTURE, not semantics. If a port design forces a semantic change, stop and ask the owner explicitly.
- **The CLI/TUI are shells:** if business logic creeps into either, it belongs behind a core API.

## Ending the session

After the last architecture decision is recorded: if context allows, proceed directly to the final PROJECT.md restructure into the 14-section required structure (per `docs/sessions/PHASE-2-INTERVIEW.md` §Deliverable) with full-grain §5, then ask the owner for sign-off. If context is tight, dispatch a `worker` to update `docs/sessions/PHASE-2-STATE.md` (mark the new D-numbers, set next action = final restructure + sign-off) and end. The owner starts the next session with: `Read ./docs/sessions/PHASE-2-STATE.md and execute it end to end.`

## Acceptance criteria (verify before ending)

- [ ] Every agenda port has an owner-approved decision (interface sketch, MVP adapter, out-of-core list) or an explicit park with disposition.
- [ ] An explicit owner-approved CORE list is recorded in `docs/PROJECT.md`.
- [ ] R24 research persisted in `docs/research/` and cited.
- [ ] No product semantics from D1–D16 silently changed.
- [ ] Full-grain §5 content exists (in PROJECT.md or staged for the restructure).
