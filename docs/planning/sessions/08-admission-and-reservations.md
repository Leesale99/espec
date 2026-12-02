# Session 08 — Admission, reservations, and scheduling

**Status:** Not started  
**Planning output:** `docs/planning/plans/08-admission-and-reservations.md`  
**Read first:** Sessions 01–02 and 07 outputs; sketch §6.4; `docs/research/01-pi-durable.md` admission notes; handoff D6.

## Goal

Design deterministic project-level coordination for concurrent FeatureJobs while keeping Pi Durable tasks as the only workflow engine. Admission decides when a durable stage may proceed; it does not maintain a second queue.

## Decisions to make

- Resource namespaces and canonical grammar for repository paths and logical resources (DB, API, config, generated code, integration lane, model/capacity budgets).
- Read/write/exclusive semantics, glob/overlap algorithm, unknown/undeclared overlap, subresources, and validation of agent-proposed claims.
- Stage acquire/release/freeze boundaries, especially RED approval waits, GREEN capture, integration, PROVE, retries, and terminal cleanup.
- Job dependencies and user/manual ordering without implementing a scheduler parallel to Pi Durable.
- Automatic conflict-free admission versus manual batches; conflict/exception approval and policy changes.
- Atomic reservation-book updates in `harness.commit`, grant fencing/generation IDs, idempotent acquire/release, and per-job signal keys.
- Blocked-job discovery/wakeup without LLM or busy polling; missed/duplicate signal recovery.
- Concurrency/capacity limits and fair scheduling/starvation policy.
- Startup/terminal reconciliation, stale owners, externally lost infrastructure, operator force-release, and late side-effect fencing.

## Required design outputs

- Versioned `ResourceClaim`, `ResourceReservation`, `ReservationBook`, `AdmissionRequest`, `AdmissionDecision`, `ConflictExplanation`, and `CapacityPolicy` contracts.
- Deterministic conflict matrix and tested path/logical overlap examples, including ambiguous cases that fail closed.
- Acquire → run → release/freeze state machine and transaction boundaries; owner stage/task/attempt identity on every grant.
- Wait/wake sequence and projection showing ready/running/waiting/blocked reasons without storing duplicate task status.
- Crash/restart and stale-owner decision tables, including scheduler-written terminal states and explicit operator recovery.
- Integration-lane interface for session 09, including whether proof holds a reservation and how target advancement affects it.

## Implementation phases to plan

1. Resource grammar, normalization, overlap/conflict engine, and property/table tests.
2. Reservation document and atomic acquire/release/fencing with concurrent transaction tests.
3. Durable blocked-stage sleep/signal/wakeup and duplicate/missed event recovery.
4. Terminal/startup reconciliation and operator-approved recovery paths.
5. Dependencies, capacity limits, fairness, and automatic/manual policy tests.
6. Two-FeatureJob compatible/conflicting integration test with inspectable dashboard projections.

## Explicitly defer

LLM semantic impact recommendations beyond their input/output contract, actual Git candidate construction, and TUI widgets. Admission remains conservative even when an LLM says jobs are independent.
