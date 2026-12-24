# Phase 3 — Implementation Plan (session handoff)

**You are starting a session with a clean context.** This document is self-contained. Execute it end to end.

## Context

We are building **espec** — an "Executable Specification" harness (mechanically enforced agent workflow: PlanTask → RED → GREEN → PROVE → Promote, with human gates), on top of pi-durable and Docker MicroVM sandboxes (sbx). Two prior sessions produced:

- `docs/OVERVIEW.md` — the owner's original intent (read-only, background only).
- `docs/research/` — the evidence base from Phase 1 (start with `docs/research/INDEX.md`).
- `docs/PROJECT.md` — the owner-approved product/project requirements from Phase 2. **This is the source of truth for scope.**

Read all three (PROJECT.md in full) before planning. If `docs/PROJECT.md` is missing or unsigned-off, STOP and tell the owner — Phase 3 cannot start without it.

## Mission

Produce **`docs/IMPLEMENTATION_PLAN.md`**: the detailed implementation plan, split into MVP and Post-MVP, and further split into **testable phases where each phase is deliverable by one agent session**.

## Planning protocol

1. Re-read `docs/PROJECT.md` and extract: MVP in/out scope, architecture, state machines, document formats, config schema, sandbox/git policy, edge-case catalogue. Every plan item must trace back to a PROJECT.md requirement — include a traceability section mapping requirement → phase.
2. Consult `docs/research/` for the technical choices already evidenced (pi-durable API patterns from examples, sbx mount mechanics, chosen alternatives). Where PROJECT.md leaves a technical choice open, make the call ONLY if research supports it; otherwise list it as a phase-level decision point.
3. Challenge the MVP scope one last time: if any MVP item cannot be delivered in a small number of one-session phases, flag it for descoping and ask the owner (one question at a time — this session may ask the owner clarifying questions, but keep them few and decision-forcing).
4. Dispatch a `worker` to write `docs/IMPLEMENTATION_PLAN.md` following the required structure below. You (the orchestrator) never write files yourself; researchers are the only web path if verification of a tool/API detail is needed.

## Required structure of `docs/IMPLEMENTATION_PLAN.md`

1. **Executive summary** — what gets built, in what order, key technical bets (with the research evidence backing each bet).
2. **Repository layout** — proposed package/repo structure, languages, dependencies (each dependency justified from research).
3. **MVP definition** — restated from PROJECT.md, frozen here for implementation purposes.
4. **Post-MVP backlog** — ordered, each item traced to PROJECT.md.
5. **MVP implementation phases** — the core deliverable (rules below).
6. **Post-MVP phases** — coarser-grained, same format, may be re-planned later.
7. **Traceability matrix** — PROJECT.md requirement → phase(s).
8. **Risks & mitigations** — top risks with the phase that de-risks them.
9. **Session kickoff** — the exact brief to paste into the first implementation session.

## Rules for MVP phases (strict)

- **Vertical slices over horizontal layers.** Prefer a walking skeleton early: `espec init` → config + storage → one hardcoded minimal Plan/Job flow end-to-end → then replace hardcoding with the real orchestrator/subagents/sandboxes/clients, step by step. Do NOT plan "build all storage, then all tasks, then all clients".
- **One session per phase.** Each phase must be completable by one agent session (roughly: a focused work stream with a single deliverable, 2–10 files or one subsystem). If it's too big, split it. If it's too small to test, merge it.
- **Mechanical acceptance criteria.** Every phase defines verification commands/checks that prove it works — in the spirit of espec itself: a check the implementing agent cannot fake. "Code reviewed" is not acceptance; "running `espec smoke` exits 0 and prints the expected job lifecycle transition log" is.
- **Self-contained handoff block.** Each phase ends with a `### Handoff` block: what exists on disk after this phase, the exact state the next session starts from, and the exact prompt to start the next session.
- **Dependencies explicit.** Each phase lists prior phases it requires. No phase may depend on something a later phase delivers.
- **Human checkpoints.** Phases that change UX or product decisions (CLI verbs, TUI layout, document schemas) mark an `Owner review` step.
- **Test-first where possible.** Prefer phases that first deliver the mechanical check for the next phase's work (mirror the RED/GREEN philosophy onto our own development).

## Acceptance criteria (verify before ending)

- [ ] Every MVP requirement from `docs/PROJECT.md` maps to at least one phase; no phase maps to nothing.
- [ ] Each phase: goal, files/subsystems touched, dependencies, step outline, mechanical acceptance criteria, handoff block.
- [ ] No phase exceeds one-session scope; the walking skeleton appears within the first ~3 phases.
- [ ] Every technical bet cites the supporting research file(s) from `docs/research/`.
- [ ] The traceability matrix is complete.
- [ ] The owner has signed off on the plan.

## Ending the session

Report a summary: phase count, walking-skeleton placement, the top risks, and any descoping decisions. The owner then starts implementation with the session kickoff brief from section 9 of `docs/IMPLEMENTATION_PLAN.md`.
