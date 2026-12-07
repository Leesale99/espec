# Planning handoff — executable-spec harness

> **Archived — v1-era material.** This document describes the pre-v2 tree that was removed and no longer exists. It is superseded by [`AGENTS.md`](../../../AGENTS.md) (the architecture contract) and [`docs/DESIGN_RECORD.md`](../../DESIGN_RECORD.md) (the v2 design record). Keep it for history only; do not use it as a contract or as an API reference.

> **Read this first in the next session.** It summarizes the research, states what is verified, recommends a concrete architecture, lists the decisions the human must make, and defines the next spikes. Details are in the sibling documents.

**Suggested next-session opener:**

> Read `docs/research/07-planning-handoff.md`. Do not re-research Pi Durable or `sbx` unless a fact is contested. Use §4 to run the decision discussion, then §5 to choose the first spike. Keep the durable/sandbox/proof core ahead of the TUI. Record decisions as short ADRs and update the handoff with any new evidence.

## 1. TL;DR

1. **The durable core works.** Pi Durable 1.7.0 can represent a FeatureJob as a **conversation-owned background task**. It survives Main abort/reset, sleeps on a typed RED approval signal with no running process, and resumes after a host restart. Verified locally.
2. **Do not build a job queue.** Use one FeatureJob task per job, child stage tasks, task-owned stage conversations, and `watchTaskGraph()` for live state. Terminal task records remain queryable with `scanTasks`.
3. **Use typed signals for RED approval.** `defineSignal` + `harness.signal` after host authentication. Signals are durable, can arrive before the sleep, and are single-use per key.
4. **`sbx` is a CLI, not an SDK.** Control it through `sbx create/exec/cp/ls/inspect/stop/rm/policy/secret`, parse JSON, pin the version, and fail closed.
5. **The base `shell` sandbox is minimal.** No Node/git/pnpm. Build and pin a project toolchain kit/image; record its digest in proofs.
6. **Network is deny-by-default.** Package installs require per-sandbox allow rules. Do not grant `**`.
7. **Read-only and clone mode do not hide specs.** `:ro` is readable; clone mode mounts the whole host repo read-only at `/run/sandbox/source`.
8. **Best simple GREEN isolation: host worktree + sparse checkout, no resolvable `.git`.** Verified that sparse checkout hides `spec/` while `git add -A` preserves it in the commit tree. Host captures commits. A separate spec repo is the stronger mode.
9. **`pi-env` over `sbx exec -i` is the recommended `ExecutionEnv`.** One long-lived bridge per sandbox; ~1 ms file ops, streaming exec, keeps the sandbox alive. Not one `sbx exec` per tool call.
10. **The TUI should be a client of a long-lived harness service.** If the TUI process owns the Harness, closing it stops jobs. Separate the service (single writer) from the TUI (push events + RPC actions).

## 2. What is verified vs what is still a plan

### Verified locally

| Claim | Evidence |
|---|---|
| Background FeatureJob survives Main abort | Job stayed `sleeping` through `root.abort()`; `wake()` inactive |
| Signal wakes a sleeping job after restart | SQLite close/reopen; signal delivered; job completed |
| Terminal tasks remain queryable | `tx.scanTasks({ kind })` returned the terminal record |
| `pi-env` works through `sbx exec -i` | `Connection.info`, file writes/reads, listFiles, exec with exit code 3 |
| File-op latency | 20 sequential reads ≈ 20 ms |
| Sandbox lifecycle timings | create 3 s cached (23 s cold/pull), exec 0.25 s warm, 1.5 s cold start, rm 0.3 s |
| Base `shell` image is minimal | no node/npm/git/python3/sshd |
| Network is deny-by-default | npm registry returned 403 |
| `sbx cp` ownership | copied file retained host UID; root chown/chmod needed |
| Direct mount ownership | agent can write host-mounted files (idmapped to agent inside) |
| Sparse checkout hides spec but preserves it in commit | In a linked host worktree, `spec/` was absent; `git add -A` did not delete it from the commit tree; `.git` was an unresolvable pointer file |
| Host worktree has no Git in sandbox | Docker docs: mounted host worktree → agent can use Git: No |

### Planned but not yet proven end-to-end

- FeatureJob → child stage tasks → task-owned stage conversations → `SubmissionSettled` park.
- Full admission/reservation recovery across crash.
- Integration candidate via `git merge-tree`/`commit-tree` and fast-forward promotion.
- `pi-env` baked into a kit and used by a real toolchain image.
- TUI service/client split and push event stream.
- Real model compaction thresholds and Main handoff behavior.

## 3. Recommended architecture

```
Host service (trusted, single writer)
  Pi Durable Harness (SQLite)
    Main conversation
    FeatureJob task  (conversation-owned, background)
      ├─ RED stage task (child)
      │    └─ RED conversation (task-owned)
      ├─ GREEN stage task (child)
      │    ├─ GREEN orchestrator conversation
      │    └─ worker conversations (isolated worktrees)
      ├─ Integration task/service (host-side Git, exclusive reservation)
      └─ PROVE gate task (no LLM; deterministic checks)
  SandboxManager  ── pi-env bridge ── sbx microVMs
  Admission service (reservation doc + atomic commits)
  Artifact/proof store (host filesystem, content-addressed)
  Application services ── Unix-socket RPC/events ── TUI client
```

### Core choices

| Area | Recommendation | Why |
|---|---|---|
| FeatureJob | One background conversation-owned task; child stage tasks | Matches Pi Durable ownership; survives Main; no queue |
| Stage LLM work | Task-owned conversation per stage; park on `SubmissionSettled` | No process while model runs; durable |
| RED approval | Typed signal, host-authenticated | Durable, restart-safe, explicit |
| ExecutionEnv | `RemoteExecutionEnv` + `pi-env` over `sbx exec -i` | Full interface, low latency, keepalive |
| GREEN workspace | Host worktree + sparse checkout, no resolvable `.git`; host-side Git capture | Hides specs; host is sole Git authority |
| Spec layout | Support same-repo sparse mode and separate-package mode; separate package is the hardened target | Practical MVP + stronger boundary |
| Integration | Host-side `merge-tree`/`commit-tree`; immutable candidate SHA/tree | Deterministic, no LLM merge |
| Proof | Gate task returns verdict; host writes proof record; fast-forward-only promotion | Exact revision; no proof reuse after rewrite |
| Admission | Session doc + atomic `harness.commit`; conservative conflict matrix | Deterministic, not an LLM lock |
| TUI | Separate service + `pi-tui` client; alt-screen dashboard | Invariant: closing TUI does not stop jobs |
| History | `scanTasks` + optional job doc metadata | No duplicate live state |
| Job catalog | Not a second queue; derived from task records | Avoid two sources of truth |

## 4. Decisions needed (with recommendations)

### D1. FeatureJob representation

**Recommendation:** one FeatureJob task, `ownership: { kind: "conversation" }`, `background: true`, created in Main's conversation (or a dedicated ownerless jobs conversation). Stage tasks are children; stage conversations are owned by stage tasks.

Alternatives:

- FeatureJob as a child of a Main generation task → cannot be background; tied to a run. Reject.
- Separate harness per job → violates "one harness", duplicates storage/orchestration. Reject.
- One task with phases vs parent + stage tasks → parent + stage tasks is clearer for retries/ownership; keep stage sub-state in checkpoints/docs.

### D2. Service/TUI split

**Recommendation:** build a long-lived `HarnessService` now; TUI connects over a Unix socket, receives push events, and sends RPC actions. This is the only way to satisfy "closing the TUI does not affect jobs" without pretending a tmux session is durability.

If the team chooses a single process for MVP, explicitly weaken the invariant and document that tmux/systemd is the keepalive. Do not silently ship a TUI that owns the only Harness.

### D3. ExecutionEnv bridge

**Recommendation:** adopt `@earendil-works/pi-env` 1.7.0, bake the matching `linux-<arch>` daemon into the toolchain kit, and use one `Connection` per sandbox. Fall back to `sbx cp` deployment only for images that cannot include it.

Alternatives:

- `sbx exec` per operation: too slow/incomplete. Reject.
- In-sandbox HTTP/SSH server: extra network/auth surface. Reject for MVP.
- Run Pi inside each sandbox: not this design. Reject.

### D4. Spec hiding

**Recommendation:** support both, but make the same-repo sparse worktree the MVP because it is testable now:

- Host worktree from baseline with `git sparse-checkout` excluding protected paths.
- Mount only the worktree; `.git` pointer is unresolvable in the sandbox.
- Host capture validates changed paths and uses `git add -A` (skip-worktree preserves protected files).
- Integration/PROVE use the host repo, not the worker worktree.

Add a separate protected spec repo/package as the hardened mode for real projects. It removes sparse-checkout edge cases and is easier to audit. Do not use clone mode or `:ro` as a hiding mechanism.

### D5. Proof and promotion

**Recommendation:** candidate = immutable Git commit; proof record includes candidate commit/tree, parents, spec SHA/package hash, gate config hash, image digest, `sbx`/toolchain versions, checks, artifacts, verdict. In same-repo sparse mode, build the candidate on the approved spec commit (or merge it first) so the candidate tree and the approved spec agree; verify protected paths against the approved spec tree. Promotion is **fast-forward only** via `git update-ref` compare-and-swap. If the target moved or the candidate was rewritten, rebuild and re-prove.

Decide: allow merge-commit promotion with a new proof, or require fast-forward. Recommendation: fast-forward for MVP; merge promotion later with an explicit new proof.

### D6. Admission and reservations

**Recommendation:** one session-scoped reservation doc, atomic acquisition in `harness.commit`, conservative conflict matrix (read/read compatible; anything with write/exclusive conflicts; unknown overlap conflicts). A blocked job sleeps on a per-job admission signal; the service signals blocked jobs when a reservation is released. Reconcile reservations on startup and on scheduler-written terminal states.

Decide: automatic admission for conflict-free approved jobs (recommended) vs always human-approved batches. Keep a manual mode and require human approval for exceptions/high-impact conflicts.

### D7. Failure taxonomy

Pi Durable outcomes are `completed | failed | aborted | orphaned | faulted`. The design needs five categories. **Recommendation:**

- Gate ran to a verdict → `completed` with `result.status = proved | failed | inconclusive`.
- Gate could not run (sandbox/hook/infra) → `failed`/`faulted` with `error.detail.kind = "infrastructure"`.
- Human cancelled → `aborted`.
- Cannot choose safely → `completed` with `result.status = "needs_human"` or a stage task that sleeps on a decision signal.
- Never map `skipped`/`timeout` to `passed`.

### D8. Project hook contract

**Recommendation:** shell/Node commands with JSON stdin/stdout and artifact files, versioned contract, idempotency key, timeout, and an explicit result schema. The harness owns the adapter; project hooks live in the project repo but the **gate harness code** is host-controlled/read-only. Do not use MCP for the first contract.

### D9. TUI MVP scope

**Recommendation:** Overview, FeatureJob detail, Main conversation, conversation inspector, project view (read-only). Operations: inspect, approve/reject plan/RED, pause/resume/cancel, retry stage, export artifacts, cleanup. Do not build a web GUI, job graph visualization, or rich diff in MVP.

## 5. Spikes to run next

Each spike should produce a short note and a demo/test. Timeboxes are suggestions.

### S0 — Scaffold and pin (0.5 day)

- Pin `pi-durable@1.7.0`, `pi-ai@1.7.0`, `pi-env@1.7.0`, `pi-tui@1.7.0`, `sbx@0.54.0` (or verify 0.55.0).
- Add a fixture project/spec package and a `harness` workspace.
- Acceptance: `pnpm test` runs; versions recorded in a lockfile and a `VERSIONS.md`.

### S1 — Durable FeatureJob (1 day)

- Define `FeatureJob`, `RedApproval` signal, a `FeatureJobDoc`, and a minimal stage task.
- Create the job from Main; abort Main; reset Main; close/reopen.
- Acceptance: job survives Main abort/reset; signal after restart completes it; TaskGraph shows the job; terminal record queryable.

### S2 — Stage conversation parking (1 day)

- Stage task creates a conversation, submits a brief, parks on `SubmissionSettled`; a second phase sleeps on approval.
- Acceptance: no process while parked (`wake()` inactive); restart mid-run resumes; stage outcome contains the conversation ID and spec SHA.

### S3 — `pi-env`/`sbx` bridge (1 day)

- Build/deploy daemon; `HarnessOptions.env` returns `RemoteExecutionEnv`; run `read/write/edit/bash` and the env conformance subset.
- Test: stop sandbox mid-command, remove sandbox, kill daemon, cold start.
- Acceptance: no host fallback; infra errors classified; ~1 ms file ops; sandbox stays alive while stage runs.

### S4 — GREEN isolation (1 day)

- Host worktree + sparse checkout excluding `spec/`; mount in GREEN.
- Run `rg`/`find`/`git`/symlink tests for the spec marker.
- Host capture validates changed paths and commits.
- Acceptance: GREEN cannot read spec content or Git history; host commit retains spec; protected-path change is rejected.

### S5 — Integration + PROVE (1–2 days)

- Two workers, host commits, `git merge-tree`/`commit-tree` candidate, mountless/host-worktree PROVE, check runner, proof record, fast-forward promotion.
- Acceptance: candidate SHA/tree recorded; proof covers exact candidate/spec; target move fails promotion; failed proof does not mark proved.

### S6 — Admission/reservation (1 day)

- Two FeatureJobs with compatible/conflicting claims; atomic acquisition; sleep/wake; restart recovery; stale-owner reconciliation.
- Acceptance: no double grant; blocked job durable; release at stage terminal; dashboard reason.

### S7 — Service/TUI split (1–2 days)

- Minimal service with RPC + event stream; TUI dashboard + Main view.
- Acceptance: kill TUI client; job continues; reconnect shows current state; no second writer; approvals only via service.

## 6. Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Pi Durable API drift | Medium | High | Pin 1.7.0; contract tests; no speculative abstractions |
| `sbx` CLI/JSON drift | Medium | High | Pin 0.54.0; assert known fields; upgrade with tests |
| Host worktree no Git reduces agent effectiveness | Medium | Medium | Host-side diff tool; optional sanitized in-sandbox repo |
| Sparse-checkout edge cases leak/delete specs | Low–Medium | High | Isolation tests; path validation; separate-package mode |
| `pi-env` bridge lifecycle bugs | Medium | High | Health checks; connection restart; conformance tests |
| Sandbox cold starts/auto-stop | Medium | Medium | One bridge per active stage; explicit stop/retain policy |
| Toolchain image/build complexity | Medium | High | Build/pin kit early; verify Node/git/pnpm versions |
| Network policy blocks installs | High | Medium | Per-stage allow lists; prebuilt deps where possible |
| Compaction loses key decisions | Medium | High | Durable docs/entries; measured thresholds; explicit handoff |
| TUI/service split scope creep | Medium | Medium | Minimal RPC/event contract; timebox S7 |
| Approval path spoofable by agent | Low | Critical | Human-only service action; no approval tool for agents; audit entries |
| Proof not reproducible | Medium | High | Pin image/deps; no network; artifact hashes; fresh workspace |
| Disk/VM growth | Medium | Medium | Retention policy; export before rm; monitor `sbx df` |

## 7. Mapping to DESIGN acceptance criteria

| DESIGN criteria | Evidence / spike |
|---|---|
| 1–2: plan approval, FeatureJob durable, TaskGraph | S1, S7 |
| 3–4: RED isolated, approval signal survives restart | S1, S2 |
| 5–8: GREEN separate, workers isolated, claims not proof, `claim_green` | S2, S4 |
| 9–10: integration candidate, only gate proves | S5 |
| 11: restart no duplicate sandboxes/hooks | S1, S3, S5 |
| 12–14: Main context, handoff, structured child results | S1, S2 |
| 15–18: Main sandbox read-only, no host fallback, no polling | S3, S4, S7 |
| 19–26: parallel jobs, admission, reservations, integration | S5, S6 |
| 27–32: dashboard, actions via services, tmux detached, fail closed, cleanup | S3, S7 |

## 8. Open questions for the human

1. Is a separate protected spec repo/package acceptable for real projects, or must same-repo specs be the only supported mode? (Recommendation: support both; sparse same-repo MVP, separate package hardened.)
2. Is `@earendil-works/pi-env` acceptable as a runtime dependency? (Recommendation: yes; it is the cleanest `ExecutionEnv`.)
3. Is the service + TUI client split in scope for MVP, or is a single process with tmux as keepalive acceptable? (Recommendation: split.)
4. Should conflict-free approved jobs auto-admit by default? (Recommendation: yes, with manual exceptions.)
5. Fast-forward-only promotion, or allow merge-commit promotion with a new proof? (Recommendation: fast-forward only for MVP.)
6. What is the minimum TUI scope: Overview + job detail + Main + inspector? (Recommendation yes; defer web GUI/diffs.)
7. One harness per project, or one harness for multiple projects? (Recommendation: one per project for MVP; `projectId` in inputs if later.)
8. How strong must local approval authentication be? OS user + explicit confirmation + audit entry for MVP; stronger token/PIN later.
9. What is the retry/rework policy after a failed proof? (Recommendation: NeedsHuman by default, configurable automatic GREEN rework.)
10. Which `sbx` version is pinned after verifying v0.55.0? (Research used 0.54.0.)

## 9. Suggested milestone plan

1. **Fixture + durable job** (S0–S2): prove the lifecycle with faux models, no sandbox.
2. **Sandbox bridge** (S3): real `ExecutionEnv` over one `sbx` sandbox.
3. **Isolation + proof** (S4–S5): GREEN cannot see specs; candidate/proof/promotion.
4. **Admission** (S6): two jobs, conflicts, restart recovery.
5. **Service + TUI** (S7): dashboard, approvals, job detail, Main.
6. **Real project adapter** (after MVP): toolchain kit, hook contract, network allow lists, stabilization.

Do not start with the TUI. The durable/sandbox/proof core is the risk; the TUI is a client of it.

## 10. Where to look

Local:

- `docs/MVP.md` — the plan, build order and mechanical spec (single file).
- `docs/research/01-pi-durable.md` … `06-executable-specifications.md` — details.
- `node_modules/@earendil-works/pi-durable/README.md` — Pi Durable guide.
- `node_modules/@earendil-works/pi-durable/dist/*.d.ts` — exact 1.7.0 API.
- `/Users/aleksrdvn/.pi/agent/install/releases/1.7.0/node_modules/@earendil-works/pi-tui/README.md` — TUI.
- `/tmp` artifacts from this research are disposable; the docs above are the durable output.

Remote:

- Pi Durable spec: <https://github.com/earendil-works/pi/blob/v1.7.0/packages/durable/docs/spec.md>
- Pi Durable examples: `packages/durable/test/examples` (21, 22, 23, 26, 28, 32, 43, 44)
- Pi TUI package: <https://github.com/earendil-works/pi/tree/main/packages/tui>
- Docker Sandboxes: <https://docs.docker.com/ai/sandboxes/>
- Sandbox lifecycle skill: <https://github.com/docker/skills/tree/main/skills/docker-sandboxes-lifecycle>
- Docker kit spec: <https://github.com/docker/sandbox-kit-spec>
- `pi-env`: <https://www.npmjs.com/package/@earendil-works/pi-env>
- Git: `git-worktree(1)`, `git-sparse-checkout(1)`, `git-merge-tree(1)`, `git-bundle(1)`, `git-commit-tree(1)`
- Test tooling links in `06-executable-specifications.md`.
