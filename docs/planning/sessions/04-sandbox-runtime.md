# Session 04 — Sandbox runtime and ExecutionEnv

**Status:** Complete — plan accepted
**Planning output:** `docs/planning/plans/04-sandbox-runtime.md` (accepted)
**Prior handoff:** `docs/planning/handoffs/03-to-04.md`
**Next handoff:** `docs/planning/handoffs/04-to-05.md`
**Read first:** Sessions 01–03 outputs; `docs/research/02-docker-sbx.md` and `03-execution-env-and-sandbox-bridge.md`; installed package/CLI references only where contested.

## Goal

Design one trusted infrastructure layer that maps durable conversations/tasks to isolated SBX execution, with full `ExecutionEnv` semantics, low-latency tools, deterministic reattachment, and no host fallback.

## Decisions to make

- `SbxCli` command/JSON boundary, supported version, timeouts, output validation, and error taxonomy.
- `SandboxSpec`, stable name, immutable identity/spec hash, durable operation records, and reattach mismatch policy.
- `pi-env` version/deployment (prefer image-baked), binary hash, connection caching, per-conversation cwd, and stable `ExecutionEnv.id`.
- Bridge lifetime per active stage/job/Main, cold start, orphan daemon cleanup, health checks, mutation retry rules, and concurrent command limits.
- Main persistent sandbox identity/scratch/recreation; physical sanitized project view is handed to session 05.
- Sandbox retention/stop/remove ownership and refusal rules when outputs or bridges are active.
- Toolchain kit/image contents, architecture support, digest pinning, and update process.
- Per-role/stage network allowlists, secrets/SSH forwarding/skills/MCP policy, CPU/memory limits, and infrastructure capacity signals.

## Required design outputs

- Module/API design for `SbxCli`, `SandboxManager`, `BridgeManager`, `ExecutionEnvResolver`, and `SandboxReconciler`.
- Schemas for sandbox spec/identity/status/assignment/operation records and normalized infrastructure errors.
- Creation → bridge → active → stopped → exported → removed state machine and restart decision tree.
- Exact create/exec/cp/inspect/stop/rm/policy/secret usage; no unsupported daemon API.
- Main/stage mount requirements handed to session 05; host paths never inferred from untrusted `.git` pointers.
- Threat model for mounts, forwarded credentials, project-writable daemon paths, command mutation after disconnect, and malicious JSON/output.
- Conformance and failure-injection matrix, including stopped/removed sandbox, daemon loss, timeout, abort, spill output, and host service crash.

## Implementation phases to plan

1. Typed `sbx` CLI adapter and version/JSON fixtures, with fail-closed tests.
2. Sandbox spec/name/identity persistence, create/inspect/reattach, and mismatch/missing recovery tests.
3. Pinned toolchain image/kit containing the matching `pi-env` daemon and version/digest evidence.
4. Shared `pi-env` bridge and `RemoteExecutionEnv` resolver with conformance tests.
5. Lifecycle, network/secret policy, capacity accounting, and failure injection.
6. Export-aware stop/remove/cleanup and restart reconciliation tests.

## Explicitly defer

Protected-spec workspace assembly, host Git capture, project hook semantics, and TUI health rendering. This session exposes safe primitives and status snapshots for them.
