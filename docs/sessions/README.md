# espec — Multi-Session Plan: Product Definition & Project Requirements

This repository is building **espec** — an "Executable Specification" harness that puts mechanical boundaries around the agent loop. The full intent of the product is recorded by the project owner in `docs/OVERVIEW.md` (read it before anything else — it is the source of intent and must NOT be modified by any agent).

Product definition is executed in **three phases, each in a separate session with a clean context**. Each phase has a self-contained handoff document in this directory. A session started on a handoff must be able to run without any other context.

## Ground rules for every session

1. **Orchestration model.** The main session agent is an orchestrator and must delegate:
   - `researcher` subagent — the ONLY path to web search, external documentation, and Context7. It returns text; the orchestrator then dispatches a `worker` to write results to disk.
   - `scout` subagent — read-only local codebase/file reconnaissance.
   - `worker` subagent — ALL file creation/edits/deletes. The orchestrator never writes files itself.
2. **No pretrained-knowledge reliance.** For anything external (libraries, tools, versions, APIs), facts must come from research output with source URLs and publication dates. The owner explicitly requires this: data gathering must be good enough that decisions are informed, not guessed.
3. **Recency target.** Research should target the state of the world **as of late December 2026**. Prefer sources ≤ 6 months old; always record publication/version dates; flag older sources as potentially stale.
4. **Local-first for pi ecosystem.** The pi coding agent is installed locally at
   `/Users/aleksrdvn/.pi/agent/install/releases/1.11.0/node_modules/@earendil-works/pi-coding-agent/`
   (docs in `docs/`, examples in `examples/`). Additional packages may exist under `/Users/aleksrdvn/.pi/agent/npm/node_modules/`. Check local installs FIRST (exact version, zero web cost); use web research only for what is missing locally.
5. **Artifacts and ownership.**
   - `docs/OVERVIEW.md` — owner's intent record. Read-only for agents.
   - `docs/research/` — Phase 1 output. Research findings only, no decisions.
   - `docs/PROJECT.md` — Phase 2 output. The definitive product/project requirements document, every claim owner-approved.
   - `docs/IMPLEMENTATION_PLAN.md` — Phase 3 output. MVP/Post-MVP split, one-session testable phases.
6. **Verification before ending a session.** Each handoff defines acceptance criteria. The orchestrator verifies deliverables exist and meet them, then reports a concise summary to the owner.

## Phase overview

| Phase | Handoff | Deliverable | Done when |
|---|---|---|---|
| 1 — Deep Research | `PHASE-1-RESEARCH.md` | `docs/research/INDEX.md` + topic files R01–R12 | All topics covered with sources; comparison tables written; gap report done; owner sign-off |
| 2 — Interview | `PHASE-2-INTERVIEW.md` | `docs/PROJECT.md` | Every overview claim confirmed/changed/dropped; edge-case catalogue resolved; owner sign-off |
| 3 — Implementation Plan | `PHASE-3-PLAN.md` | `docs/IMPLEMENTATION_PLAN.md` | MVP/Post-MVP split; one-session phases with mechanical acceptance criteria; owner sign-off |

## How the owner starts each session

Open a fresh session in the repository root and say:

- Phase 1: `Read ./docs/sessions/PHASE-1-RESEARCH.md and execute it end to end.`
- Phase 2: `Read ./docs/sessions/PHASE-2-INTERVIEW.md and execute it end to end. Interview me one question at a time.`
- Phase 3: `Read ./docs/sessions/PHASE-3-PLAN.md and execute it end to end.`

## Rules of engagement for interviews (Phase 2)

The owner wants to be challenged, not obeyed. Phase 2 must surface holes, edge cases, and hidden assumptions in `docs/OVERVIEW.md` and resolve them one decision at a time. Silence or vagueness from the owner is NOT approval — the interviewer proposes a default with rationale and gets explicit confirmation.

## Cross-session state

Later sessions must be able to reconstruct everything from files. Never rely on conversation memory. When a session ends, every decision, research finding, and open question must already be written to `docs/`.
