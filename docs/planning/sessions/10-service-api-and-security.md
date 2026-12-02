# Session 10 — Harness service, API, and local security

**Status:** Not started  
**Planning output:** `docs/planning/plans/10-service-api-and-security.md`  
**Read first:** Sessions 02–09 outputs; `docs/research/05-context-tui-and-app-services.md` §§3–5, 7; sketch §§10–12.

## Goal

Specify the long-lived, single-writer host application and its UI-independent API. All clients use the same authorized operations and event stream; closing any client has no workflow effect.

## Decisions to make

- Process/package boundaries for service runtime, application services, domain, infrastructure, and clients; single-instance/socket/PID lock and storage ownership.
- Unix-socket framing/protocol (for example versioned JSON-RPC plus sequenced events), connection limits, backpressure, request IDs, deadlines, and cancellation.
- Snapshot/query/pagination API for jobs, graph, conversations, approvals, reservations, sandboxes, claims, candidates, proofs, artifacts, health, and logs.
- Mutation API for Main input, plan/job creation, RED decisions, admission exceptions, pause/resume/cancel/retry, promotion, export, and cleanup.
- Event taxonomy, per-service sequence numbers, snapshot+event resume/resync, conversation windows, missed-event handling, and client compatibility.
- Local authentication/authorization: filesystem permissions, peer identity where supported, explicit confirmations, actor identity, audit, and platform fallback.
- Socket/artifact path exposure: neither is mounted into untrusted sandboxes; export paths are constrained and never arbitrary host file reads.
- Startup recovery order, readiness/liveness, graceful shutdown, storage failure, supervisor/restart, log redaction, and diagnostics.
- Multi-client behavior and action serialization/idempotency; future CLI/web compatibility without Chord for MVP.

## Required design outputs

- Service module diagram and TypeScript application-service interfaces separated from transport.
- Versioned request/response/error/event schemas with examples, pagination rules, idempotency keys, and protocol compatibility policy.
- Authorization matrix mapping every operation to human/operator/Main/internal callers and required confirmation/target hash.
- Event catalog and reconnect algorithm guaranteeing a client can detect gaps and obtain a consistent fresh snapshot.
- Startup/shutdown/recovery sequence and threat model for local sockets, malicious clients, confused deputies, approval spoofing, symlinks, and artifact export.
- Audit record contract capturing actor, action, target IDs/revisions, request ID, time, and outcome without secrets.

## Implementation phases to plan

1. Service process lifecycle, single-writer lock, config/storage open, recovery, and health endpoint.
2. Transport/protocol schemas, request errors, authentication, authorization, and audit tests.
3. Snapshot/query APIs and job/conversation pagination built on canonical durable state.
4. Sequenced event stream, subscriptions, backpressure, reconnect/resync, and multiple-client tests.
5. Human/workflow mutation commands with idempotency and exact-revision confirmations.
6. Artifact export/cleanup APIs, path containment, retention, and diagnostics.
7. Supervisor/graceful restart/failure-injection tests proving clients are non-authoritative.

## Explicitly defer

Terminal components, keybindings, and tmux layout. Build a small headless protocol client for contract tests; session 11 replaces no service logic.
