# Research handoff: executable-spec harness on Pi Durable + Docker Sandboxes

> **Archived — v1-era material.** This document describes the pre-v2 tree that was removed and no longer exists. It is superseded by [`AGENTS.md`](../../../AGENTS.md) (the architecture contract) and [`docs/DESIGN_RECORD.md`](../../DESIGN_RECORD.md) (the v2 design record). Keep it for history only; do not use it as a contract or as an API reference.

> **Purpose:** Give the next planning session enough verified detail to brainstorm and decide architecture without re-reading the packages, CLI help, and vendor docs.
>
> **Researched:** 2026-12-01 (local machine)
> **Design source:** [`../MVP.md`](../MVP.md) (the plan, build order and mechanical spec in one file)
> **Status:** research notes, not decisions. The handoff/decision summary is [`07-planning-handoff.md`](07-planning-handoff.md).
> **Historical:** these notes are evidence gathered 2026-12-01, not decisions. Where they disagree with the accepted plan, the plan wins — see [`../MVP.md`](../MVP.md) §2 (the loop: one job slot, no queue) and §9 (process, views, verbs), and the deliberate constraints in `../MVP.md` §1.

## Pinned environment actually inspected

| Component | Version | Where |
|---|---|---|
| `@earendil-works/pi-durable` | **1.7.0** | `node_modules/@earendil-works/pi-durable` (installed in this repo) |
| `@earendil-works/chord` | 1.7.0 | installed in this repo; Pi Durable's state layer |
| `@earendil-works/pi-ai` | 1.7.0 | installed in this repo |
| `@earendil-works/pi-tui` | 1.7.0 | Pi install tree, not yet a dependency of this repo |
| `@earendil-works/pi-env` | 1.7.0 | npm tarball inspected; not yet a dependency |
| Docker Sandboxes (`sbx`) | **v0.54.0** (`4bec4a5`) | `/opt/homebrew/bin/sbx`; v0.55.0 update was advertised |
| Docker Engine | 29.7.2 | host |
| tmux | 3.8 | host |
| Node / pnpm | 24.14.1 / 11.29.0 | host |

`sbx` is the **standalone Docker Sandboxes CLI**, not the legacy `docker sandbox` plugin. It runs local microVMs through the `sandboxd` daemon.

## Documents

1. [`01-pi-durable.md`](01-pi-durable.md) — exact 1.7.0 task/ownership/signal/document/hook APIs and how the design maps onto them.
2. [`02-docker-sbx.md`](02-docker-sbx.md) — sandbox isolation model, CLI control surface, lifecycle, network/credentials, images/kits, and operational constraints.
3. [`03-execution-env-and-sandbox-bridge.md`](03-execution-env-and-sandbox-bridge.md) — how to implement Pi Durable's `ExecutionEnv` over `sbx`; includes a validated `pi-env` bridge.
4. [`04-workspace-isolation-and-proof.md`](04-workspace-isolation-and-proof.md) — how to keep specifications away from GREEN, host-side Git, integration candidates, and proof identity.
5. [`05-context-tui-and-app-services.md`](05-context-tui-and-app-services.md) — context handoff, Pi TUI capabilities, dashboard architecture, tmux, and Chord.
6. [`06-executable-specifications.md`](06-executable-specifications.md) — check taxonomy, tooling, RED evidence, proof artifacts, and anti-patterns.
7. [`07-planning-handoff.md`](07-planning-handoff.md) — **start here for the next session**: verified facts, recommendations, decisions, risks, and spikes.
8. [`08-pi-app-ui-patterns.md`](08-pi-app-ui-patterns.md) — Pi's own single-process Durable + pi-tui app (repo v1.0.0): process model, view/controller boundary, task panel, human-authority surfaces, and the pi-tui inventory.

## What was verified locally (not just read)

| Experiment | Result |
|---|---|
| Pi Durable background job under Main, slept on a typed signal | Job stayed `sleeping` through `Main.abort()`; `harness.wake()` reported `{ active: false }`; signal delivered and completed the job |
| Close/reopen SQLite harness while a job slept | Job stayed `sleeping`; signal after reopen woke it; outcome completed |
| `scanTasks({ kind })` after a task terminal | Terminal task record remained queryable |
| `sbx create` mountless `shell` sandbox | ~23 s first time with image pull; ~3 s cached; ~0.3 s remove |
| `sbx exec` in a warm sandbox | ~0.25 s for a trivial command |
| `sbx exec` after sandbox auto-stopped | ~1.5 s, CLI starts it; sandbox auto-stopped again after sessions ended |
| `sbx exec -i` stdin/stdout piping | Clean; exit code preserved (`42`) |
| `pi-env` daemon launched through `sbx exec -i` | `Connection.info()` worked; 20 file reads in ~20 ms; `exec` preserved stdout/stderr/exit code |
| `sbx cp` ownership | Copied files retain host UID (501); `chown`/`chmod` needed root (`sbx exec -u root`) before execution |
| Direct host mount ownership | Files appeared as `agent` (1000) inside, writable; host files stayed host-owned |
| Network from sandbox | `https://registry.npmjs.org/` returned **403** under the default deny policy |
| Base `shell` image contents | No `node`, `npm`, `git`, `python3`, or `sshd`; project toolchain must come from a kit/template |

All temporary sandboxes created for these tests were removed.

## Highest-signal findings

1. **The design's core durable pattern works in 1.7.0.** A FeatureJob can be a conversation-owned **background** Pi Durable task; Main abort/reset does not touch it, and a typed signal wakes it after a restart. This is the mechanical basis for "job survives Main". *Superseded: see [`../MVP.md`](../MVP.md) §2 and §9 — the job is a child of a dispatcher task in an ownerless conversation; `background: true` is not used.*
2. **Background is only allowed on conversation-owned tasks, not child tasks.** A FeatureJob would therefore have to be created directly in a conversation (`ownership: { kind: "conversation" }, background: true`), or owned by a background anchor task. Stage tasks can be children of the FeatureJob. *Superseded: see [`../MVP.md`](../MVP.md) §2 and §9 — the job is a child of a dispatcher task in an ownerless conversation; `background: true` is not used, because a child task cannot be background and Main's abort cannot reach a different conversation.*
3. **Pi Durable has no external job queue and does not need one.** `watchTaskGraph()` is the live view; terminal task records remain queryable with `scanTasks`. A separate job catalog is optional and should not duplicate live state.
4. **Typed signals are an exact fit for RED approval.** They are durable, may arrive before the sleep, survive restart, and hold no process while waiting. The host must authenticate the human before calling `harness.signal()`.
5. **`sbx` is a CLI, not an SDK.** The supported control surface is `create/exec/cp/ls/inspect/stop/rm/policy/secret`. Parse JSON output, pin the version, and fail closed on missing/ambiguous state.
6. **`sbx` base `shell` is minimal.** A project toolchain image (Node/pnpm/git/etc.) must be baked into a kit/template. The harness cannot assume `node` or `git` in a sandbox.
7. **`sbx` network is deny-by-default locally.** `npm` was blocked until a per-sandbox allow rule is added. Dependency installation needs explicit network policy.
8. **Read-only is not confidentiality; clone mode is not hiding.** A `:ro` mount is readable. Clone mode still mounts the whole host repo read-only at `/run/sandbox/source`. Neither keeps specifications away from GREEN.
9. **Host worktrees are the strongest simple GREEN isolation.** `sbx` mounts only the worktree directory, so the agent has no Git access and no history. Combine with sparse checkout excluding protected paths (verified: protected files stay in the commit tree) or a separate protected spec package.
10. **`pi-env` over `sbx exec -i` is a viable `ExecutionEnv`.** It avoids per-call CLI startup, keeps the sandbox alive, and preserves file/exec semantics. This is the recommended bridge, not one `sbx exec` per tool call.
11. **The TUI cannot be the durable runtime if closing it must not stop jobs.** Either run the harness as a separate host service and make the TUI a read-only/RPC client, or weaken the invariant. This is a key planning decision. *Resolved: see [`../MVP.md`](../MVP.md) §3 (domain model and storage: one durable state file) and §9 (one process, one writer, one lock) — closing the app stops work by design.*
12. **Pi TUI is a low-level component kit.** It has editor, markdown, scroll views, lists, overlays, and alt-screen layouts, but no table/tree/dashboard components; the dashboard needs custom components.

## Caveats

- `pi-durable` is explicitly experimental; APIs can change between releases. Pin exact versions and re-verify before implementation.
- `sbx` v0.55.0 was available during research; behavior in this document is for **v0.54.0**. Re-check flags/JSON fields after any upgrade.
- Docker's docs describe cloud variants too; this research is **local sandboxes only**.
- The `pi-env` bridge was validated on this macOS/arm64 host against a Linux/arm64 sandbox. Windows and x64 paths need their own checks.
- Time/token budgets were not measured against real models; compaction settings must be measured, not copied from defaults.
