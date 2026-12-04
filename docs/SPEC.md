# SPEC — the proof loop (preserved by reference)

> **Status:** Not a plan. This is the mechanical detail (trust model, domain records, workspaces and capture, `specHash`, config, PROVE, promotion, failures, file layout) preserved byte for byte from the superseded `MVP v1` plan. The active plan and build order is [`MVP-v2.md`](MVP-v2.md).
> **Section numbers are inherited unchanged from MVP v1** so that every `SPEC.md §N` citation in `MVP-v2.md` resolves. The missing numbers are the sections superseded by v2 and removed on purpose:

| Removed | Superseded by |
|---|---|
| §1 Why this document exists | historical narrative; not needed |
| §2.3 CLI surface | `MVP-v2.md` §4 |
| §2.4 Process model | `MVP-v2.md` §3 |
| §3 What MVP is not | `MVP-v2.md` §17 |
| §13 milestone tables | `MVP-v2.md` §15 (the definition-of-done list stays) |
| §15 decisions D1–D3 | moved to `MVP-v2.md` §2.1 |
| §16 session entry point | `MVP-v2.md` §19 |

> **v2 deltas, stated once:** a job is no longer created by `espec run` — the dispatcher creates it (`MVP-v2.md` §8); `PROJECT_BUSY` is replaced by the one-slot FIFO queue (`MVP-v2.md` §8); `espec approve|promote|retry|abort` are slash commands with read-only CLI fallbacks (`MVP-v2.md` §4); the file layout in §12 is grown by `MVP-v2.md` §14; `espec retry <stage> [--note]` carries an operator note on the new `Attempt` (already reflected in §6's transition table).

## 2. The MVP loop

### 2.1 User story

1. `espec init` writes `espec.json` and the durable state directory; no service, no daemon.
2. `espec plan "<goal>"` writes a markdown plan to a `plan_` record and prints its content hash.
3. `espec approve plan` writes an `Approval { kind: "plan" }` binding the approval to that exact content hash.
4. `espec run` starts one durable job in the foreground; the root task owns the workflow.
5. The RED agent works in a plain materialized source directory and writes spec files plus failing tests.
6. The host captures a commit from the RED directory and computes `specHash` from the configured spec paths.
7. The human runs `espec approve spec`; the hash is printed in full and approval is a separate action from plan approval.
8. The GREEN agent works in a directory that physically cannot contain the spec paths; the host captures a second commit.
9. PROVE runs `checks.prove` on a fresh materialization of the exact candidate plus the exact approved spec files.
10. The host writes `proof.json` binding candidate OID + spec hash + config hash + per-check log hashes; `espec promote` CAS-updates the target ref to the proved OID.

When the captured spec is wrong, the operator rejects it by starting a new attempt with feedback: `espec retry red --note "<what to change>"`. The note is stored on the new `Attempt` and given to the next RED agent as operator feedback; it is advisory input to the agent, never an approval.

### 2.2 States

```
  MAIN CHAIN

  created
     |  run (plan approved)
     v
  red_running
     |  capture ok
     v
  red_awaiting_approval
     |  approve spec (exact hash)
     v
  green_running
     |  capture ok
     v
  proving
     |  all checks exit 0 + hashes match
     v
  proved
     |  promote (CAS)
     v
  promoted

  SIDE STATES

  any live state --abort--> cancelled
  any live state --unrecoverable / capture error / check fail / hash mismatch--> needs_human
  needs_human --espec retry <stage>--> red_running | green_running
```

Canonical path: `created → red_running → red_awaiting_approval → green_running → proving → proved → promoted`.
Side states: `needs_human`, `cancelled`. Both are terminal for the current attempt; `needs_human` can be retried by a human action.

## 4. Trust model and invariants

**MVP trust assumption:** the repo is trusted, the operator is trusted, the host is trusted. Model output is untrusted for *correctness claims* only; it is not relied on for host safety. Therefore agents run on the host in MVP and sandboxing is deferred. This is an explicit, recorded trade — not a silent weakening. Revisit at M4 by changing the execution environment, not by rewriting the domain model.

### 4.1 Invariants that must hold

| ID | Invariant | Enforced by |
|---|---|---|
| I1 | **Proof authoring authority.** Only host code writes `Proof`/`proof.json`; no agent tool can approve, prove, or promote. | `prove` stage in `src/prove.ts`; `Proof` has no constructor outside that module; no such tool in the registry. |
| I2 | **Exact-revision binding.** A proof names one candidate OID and one spec hash; promotion requires that exact OID. | `Proof.candidateOid`/`specHash` fields; `promote` compares `proof.candidateOid` to the ref target and refuses otherwise. |
| I3 | **Spec confidentiality by physical absence.** GREEN cannot read spec paths because they are not on disk and there is no `.git`. | GREEN materializer deletes `config.spec.paths`, then asserts absence; any failure is fatal. |
| I4 | **Host-only capture.** Agents never run `git`; the host captures from a stopped directory. | `capture()` is called only by stage tasks after the agent process is stopped; agent dirs have no `.git`. |
| I5 | **Separate exact-hash human approval.** Plan and spec approvals are distinct records over exact content hashes. | `Approval.kind` + `subjectHash`; mismatch raises `HASH_MISMATCH`, never a warning. |
| I6 | **Durable single-writer state.** One process owns one SQLite store; state advances only by committed checkpoints. | `Harness.open(openNodeSqliteStorage(...))`; no second writer; `espec run` fails if a job is already active. |
| I7 | **Fail closed.** Missing spec path, symlink, hash mismatch, stale approval, busy project, capture error → stop with a typed error. | `throw` in the relevant host module; no fallback branch exists in MVP. |

### 4.2 What we give up

- Host-fallback protection: an agent can execute host commands; there is no sandbox to fall back from.
- Main sandbox isolation: the host is the only environment.
- Parallel workers: one attempt at a time per stage, one job at a time.
- Multi-user auth: the operator is the only principal; approvals are local CLI actions.
- Tamper-proof artifact storage: logs and `proof.json` are host files, hash-referenced but not signed.

## 5. Domain model

Six records. IDs are plain strings; only `job_`, `plan_`, and `proof_` IDs carry a prefix. No branded ULID codec machinery in MVP.

### A-MVP-1 — `Plan`

```ts
interface Plan {
  planId: string;       // "plan_" + opaque suffix
  rev: number;          // 1-based; approve --rev N
  goal: string;
  body: string;         // markdown, the approval subject
  contentHash: string;  // sha256 of body
  createdAt: string;    // ISO 8601
}
```

### A-MVP-2 — `Approval`

```ts
interface Approval {
  approvalId: string;
  kind: "plan" | "spec";
  subjectHash: string;  // Plan.contentHash or SpecRevision.specHash
  approvedAt: string;
  approvedBy: string;   // local operator identity
}
```

`Approval.kind` is `"plan" | "spec"`. `subjectHash` is the approved content hash. A mismatch between the current subject and the approved hash is a hard error (`HASH_MISMATCH`), never a warning. An approval is single-use per (`kind`, `subjectHash`).

### A-MVP-3 — `Attempt`

```ts
interface Attempt {
  jobId: string;
  stage: "red" | "green";
  attempt: number;       // 1-based
  attemptId: string;     // new value per retry
  taskId: string;        // Pi Durable stage task
  baselineOid: string;
  dir: string;
  note?: string;         // operator feedback from `retry --note`; this attempt only
  capturedOid?: string;
  specHash?: string;     // RED only; adopted by GREEN
}
```

`Attempt` carries `jobId`, `stage`, `attempt`, `attemptId`, `taskId`, `baselineOid`, `dir`, `note?`, `capturedOid?`, `specHash?`. A retry always creates a new `attemptId`; an existing `attemptId` is never re-run. `note` is the operator's feedback for this attempt only: it is passed to the stage agent as prompt input and is never an input to capture, `specHash`, or `Proof`.

### A-MVP-4 — `SpecRevision`

```ts
interface SpecRevision {
  specHash: string;
  commitOid: string;    // RED capture that contains the approved spec
  paths: string[];      // config.spec.paths at capture time
  createdAt: string;
}
```

### A-MVP-5 — `Proof` and `CheckRecord`

```ts
interface CheckRecord {
  argv: string[];
  exitCode: number;
  durationMs: number;
  logPath: string;
  logHash: string;      // sha256 of the log file
  logBytes: number;     // size after flush; > 0 is required for a pass
}

type ProofVerdict = "passed" | "failed_assertion" | "inconclusive" | "cancelled";

interface Proof {
  proofId: string;      // "proof_" + opaque suffix
  jobId: string;
  candidateOid: string;
  baselineOid: string;  // target tip the candidate was built on
  specHash: string;
  configHash: string;
  checks: CheckRecord[];
  verdict: ProofVerdict;
  startedAt: string;
  finishedAt: string;
}
```

`Proof` is `{proofId, jobId, candidateOid, baselineOid, specHash, configHash, checks, verdict, startedAt, finishedAt}`. `CheckRecord` is `{argv, exitCode, durationMs, logPath, logHash, logBytes}`. A proof with zero checks is invalid. `verdict: "passed"` requires every check to have `exitCode === 0` and `logBytes > 0`, and a `specHash` that matches both before and after the checks saw §9.2. `proofId`, `jobId` and `baselineOid` are written by the same host function that writes the proof; no caller supplies them.

### A-MVP-6 — `JobSnapshot`

```ts
type JobState =
  | "created" | "red_running" | "red_awaiting_approval"
  | "green_running" | "proving" | "proved" | "promoted"
  | "needs_human" | "cancelled";

interface JobSnapshot {
  jobId: string;        // "job_" + opaque suffix
  plan: { planId: string; contentHash: string };
  state: JobState;
  activeAttempt?: Attempt;
  approvedSpec?: SpecRevision;
  proof?: Proof;
  needsHumanReason?: string;
  updatedAt: string;
}
```

`JobSnapshot` lives in the root task's durable document: `{jobId, plan, state, activeAttempt?, approvedSpec?, proof?, needsHumanReason?, updatedAt}`. Pi Durable owns task runtime state; `JobSnapshot` owns domain state; they are never mirrored. If a fact exists in both, one copy is wrong.

| Record | Storage | Lifetime |
|---|---|---|
| `Plan` | session doc family `espec.plan` | project lifetime |
| `Approval` | session doc family `espec.approval` | project lifetime |
| `Attempt` | embedded in `JobSnapshot` | job lifetime |
| `SpecRevision` | embedded in `JobSnapshot` + `Approval` reference | job lifetime |
| `Proof` | `JobSnapshot.proof` + `.espec/jobs/<jobId>/proof.json` | job lifetime |
| `JobSnapshot` | root task doc | job lifetime (terminal record remains queryable) |

**Explicit non-goals for types:** no config migration framework (unknown fields are rejected), no audit envelope taxonomy, no projections, no outbox. If a later milestone needs them, they get their own decision IDs.

## 6. Durability and job shape

Pi Durable `1.7.0` via `@earendil-works/pi-durable` is already a dependency. One root task per job (`espec.feature-job`), created from the ownerless `espec.jobs` conversation and marked `background: true`. Child stage tasks: `espec.red`, `espec.green`, `espec.prove`. Stage conversations are task-owned. No queue, no scheduler, no second workflow engine.

> **v2 delta:** the job is an `espec.feature-job` **child** of the `espec.dispatcher` task, not a background root task — `background: true` is not used (D7, `MVP-v2.md` §8.2).

`JobSnapshot` is written only by the root workflow, and only before each external effect. The write is the intent record; the effect is attempted after the commit. A crash between commit and effect is reconciled by the next root phase, which re-reads `JobSnapshot` and re-derives the effect.

| From | Trigger | To | Write | Effect |
|---|---|---|---|---|
| `created` | `espec run`, plan approval matches | `red_running` | `state`, RED `Attempt` | Materialize RED dir; create `espec.red` |
| `red_running` | RED task completed; capture OK | `red_awaiting_approval` | `capturedOid`, `specHash`, `SpecRevision` | None; agent already stopped |
| `red_running` | capture/symlink/absence error | `needs_human` | `needsHumanReason` | Retain dir; no commit |
| `red_awaiting_approval` | `espec approve spec` matches hash | `green_running` | `approvedSpec`, GREEN `Attempt` | Materialize GREEN minus specs; create `espec.green` |
| `red_awaiting_approval` | `espec retry red [--note]` | `red_running` | new `attemptId`, `note?` | New RED dir from same baseline |
| `green_running` | GREEN task completed; capture OK | `proving` | `candidateOid` | Fresh PROVE dir; create `espec.prove` |
| `green_running` | capture error | `needs_human` | `needsHumanReason` | Retain dir; no commit |
| `proving` | All checks exit 0; hashes match | `proved` | `Proof` | Write `proof.json` |
| `proving` | Any check nonzero / hash mismatch | `needs_human` | `needsHumanReason` | Retain logs; no promotion |
| `proved` | `espec promote` CAS OK | `promoted` | `promotedAt`, target ref | `git update-ref` |
| `proved` | `espec retry green [--note]` | `green_running` | new `attemptId`, `note?` | New GREEN dir; old proof retained |
| any live | `espec abort` | `cancelled` | `state` | Abort owned tasks; retain workspaces |
| any live | Unrecoverable internal error | `needs_human` | `needsHumanReason` | Stop; no fallback |

**Restart semantics.** On `espec run`, the root calls `tx.scanTasks({ kind: "espec.feature-job" })` and resumes any non-terminal job. If a stage task is already terminal for the current `attemptId`, its result is adopted rather than re-executed. A new attempt requires a new `attemptId`; an old terminal task is never revived.

**Approval wait.** The root sleeps on a typed signal: `espec.plan-decision` with `{ planId, contentHash }`, or `espec.spec-decision` with `{ attemptId, specHash }`. Duplicate or stale signals are ignored: the payload hash must equal the currently expected hash, and one wait consumes one key. The approve command writes the `Approval` record first, then sends the signal. A crash between the two is recoverable: on resume, the root scans for an unclaimed `Approval` whose `subjectHash` matches the expected hash and adopts it.

**Concurrency.** There is no queue and no scheduler. At most one non-terminal job exists. `espec run` while another job is active fails with `PROJECT_BUSY` and exits non-zero.

> **v2 delta:** `PROJECT_BUSY` is replaced by the one-slot FIFO `JobQueue` (`MVP-v2.md` §8); the row triggers `espec run` / `espec approve spec` / `espec retry` / `espec abort` are the same host functions reached by slash commands (`MVP-v2.md` §4, §15 A2).

## 7. Workspaces and capture (the part that must be exact)

### A-MVP-7 — Both stages use plain materialized directories, not git worktrees

A plain directory has no `.git`, so git history containing spec blobs is unreachable by the agent. This is simpler *and* stronger than sparse checkout, and it removes the need for mount plans, sparse rules, `.git` pointer removal, and worktree index trust. The host keeps the real repository; the stage directory is an export.

**Baseline.** `baselineOid` is the current target branch tip (`refs/heads/<promote.branch>`), resolved once per attempt. Uncommitted host changes are never included. This makes RED/GREEN deterministic and independent of local dirty state.

**RED materialization.** Full tree, including spec paths and test paths:

```bash
git archive <baselineOid> | tar -x -C <redDir>
```

**GREEN materialization.** Same export, then delete configured spec paths:

```bash
git archive <baselineOid> | tar -x -C <greenDir>
for p in "${specPaths[@]}"; do rm -rf -- "<greenDir>/$p"; done
# assertion: every configured spec path must be absent
for p in "${specPaths[@]}"; do test ! -e "<greenDir>/$p" || exit 1; done
```

If a spec path cannot be removed, fail closed (`SPEC_ABSENT_CHECK_FAILED`). No `sudo`, no permissions trick, no `.gitignore` — absence is the boundary.

### A-MVP-8 — Host-only capture algorithm

Capture runs only after the stage agent is stopped. It never uses the agent's index and never moves a ref. Approximate size: 60 lines.

1. Require the stage process to be stopped; assert no writer is live in `dir`.
2. Walk `dir`, excluding `.git`, `.espec`, `node_modules`, and every path in `config.ignore`.
3. Detect symlinks (including symlinked parents); refuse the capture if any are found (`SYMLINK_REJECTED`).
4. Set `GIT_INDEX_FILE=<tmp>` and run `git read-tree <baselineOid>`.
5. For each actual file: `git hash-object -w -- <path>` (or `--stdin-paths` in batch) then `git update-index --add --cacheinfo 100644,<blob>,<path>`. For each baseline path that is now missing: `git update-index --force-remove -- <path>`.
6. `git write-tree` → `treeOid`.
7. `git commit-tree <treeOid> -p <baselineOid> -m <deterministic message containing jobId/attempt/stage>` → `capturedOid`.
8. Record `capturedOid` in the `Attempt`; for RED also compute `specHash`.

Hard prohibitions: never `git add -A`, never the agent's index, never `git commit`, never move a ref. Capture is a pure function of `(dir, baselineOid, jobId, attempt, stage)`.

**Determinism note.** The commit message and parent are fixed by `(jobId, attempt, stage)`. Re-running capture after a crash yields the same OID. This is how the capture crash window is reconciled, with no journal: the host recomputes and compares, and only writes `capturedOid` when it matches.

### A-MVP-9 — `specHash`

Computed from `capturedOid`, never from the working directory:

1. For every configured spec path, run `git ls-tree -r <capturedOid> -- <specPath>`.
2. Collect `path` and `blobOid` pairs. Sort lines by `path` (byte order).
3. Hash the concatenation of `path\0blobOid\n` for each entry with `sha256`.
4. Hex-encode; that is `SpecRevision.specHash` / `Approval.subjectHash` for kind `"spec"`.

Empty spec set → `EMPTY_SPEC` error, not a hash of nothing. A spec path that matches no tree entry is an error, not a skipped row.

### A-MVP-10 — PROVE materialization and trusted config

PROVE runs on a fresh directory, not the GREEN directory:

1. `git archive <candidateOid> | tar -x -C <proveDir>`.
2. For each configured spec path, overwrite from the approved revision: `git archive <specCommit> -- <specPath> | tar -x -C <proveDir>`.
3. Recompute `specHash` and assert it equals `approvedSpec.specHash` **before** checks (`SPEC_HASH_MISMATCH` otherwise).
4. Run `checks.prove` in order, each with its own log file.
5. Recompute `specHash` after checks; a change invalidates the run even if every check exited 0.
6. Write `Proof` only if both assertions held and every check exited 0.

`config.ignore` and `config.spec.paths` are trusted config, never model-supplied. They are read by host code from `espec.json`; no agent tool can modify them for a run.

## 8. Configuration

One file: `espec.json`, `version: 1`. Unknown fields and unknown versions are rejected at load time (`CONFIG_UNKNOWN_FIELD`, `CONFIG_VERSION`). There is no migration framework in MVP; a config change is a new file plus an explicit edit.

```json
{
  "version": 1,
  "spec": {
    "paths": ["spec/", "features/"]
  },
  "agents": {
    "red": { "prompt": "prompts/red.md" },
    "green": { "prompt": "prompts/green.md" },
    "model": "anthropic/claude-sonnet-4-5"
  },
  "checks": {
    "red": [
      ["pnpm", "test", "--", "spec"],
      ["pnpm", "typecheck"]
    ],
    "prove": [
      ["pnpm", "install", "--frozen-lockfile"],
      ["pnpm", "test"],
      ["pnpm", "build"]
    ]
  },
  "ignore": [".espec", "dist", "coverage"],
  "promote": {
    "remote": "origin",
    "branch": "main"
  },
  "limits": {
    "maxAttempts": 3
  }
}
```

Rules:

- **Argv arrays only.** No shell strings, no `sh -c`, no interpolation. Each element is passed as one argument.
- **cwd is the stage directory.** RED checks run in the RED dir; GREEN checks in the GREEN dir; PROVE checks in the PROVE dir. There is no project-root override.
- **Env is inherited with an explicit allowlist.** `PATH`, `HOME`, `TMPDIR`, `LANG`, plus names listed in config; nothing else crosses into a check.
- **Each check gets its own log file.** Path is recorded in `CheckRecord.logPath`; `logHash` is the sha256 of that file.
- **Nonzero exit fails the stage.** No retries inside a check, no ignore flag.
- **No skip/allow-failure flag in MVP.** A check that cannot run is a failed check, not a pass.
- `configHash` = sha256 of the canonical JSON of this file (sorted keys, no whitespace). It is recorded in `Proof.configHash` and must match at promotion time.
- `limits.maxAttempts` bounds RED and GREEN retries per job; exceeding it transitions to `needs_human`, never to an implicit pass.

## 9. PROVE

PROVE is the only stage that produces authority. It is also the smallest: no agent, no prompt, no conversation.

### A-MVP-11 — PROVE is host code, and the only writer of `Proof`

1. `espec.prove` is a host task. It launches no model and consumes no prompt file.
2. `Proof` has no constructor outside `src/job/prove.ts`. No agent-facing tool registry imports that module (invariant I1).
3. No CLI verb authors a proof. PROVE is created only by the root workflow, after a successful GREEN capture.
4. A proof is written once per attempt. A re-run creates a new `proofId`; the earlier `proof.json` stays on disk with its attempt directory.

Field-level shape is defined once in §5 (A-MVP-5); this section defines authority and behavior only.

### A-MVP-12 — Checks are the project's own commands

1. A check is an argv array from `espec.json` (`checks.prove`), executed with `cwd` = the materialized PROVE directory.
2. The harness does not know what a test framework is. It does not parse output, does not detect passing tests, does not grep for `PASS`, and has no reporter integration.
3. Execution is `spawn(argv[0], argv.slice(1), { cwd, env, stdio: ["ignore", pipe, pipe] })`. No shell, no `sh -c`, no glob expansion by the harness.
4. Each check gets one log file, opened before spawn, flushed before exit is recorded. `CheckRecord.logPath` and `CheckRecord.logHash` refer to that file and nothing else.
5. Checks run in configured order and stop at the first failure. A skipped check is not a passing check; a check is never re-run in a different environment and two runs are never compared.

### A-MVP-13 — A pass is three facts, not one

A check passes only when **all** of the following hold:

| # | Fact | Source of truth |
|---|---|---|
| 1 | `exitCode === 0` | process exit status |
| 2 | the check's log file is non-empty (`logBytes > 0`) | filesystem, after flush |
| 3 | `specHash` recomputed after the check equals `approvedSpec.specHash` | `git ls-tree` on the PROVE dir, §A-MVP-9 |

A zero-exit check that produced no output is `inconclusive`, not a pass. The failure mode it guards is real: a command that exists but silently does nothing (`pnpm test` with no test files, a build script that short-circuits, a missing binary wrapper that exits 0). Silence is not evidence. The rule fails closed in every ambiguous case.

### 9.1 `proof.json`

Written to `.espec/jobs/<jobId>/proof/<proofId>/proof.json`, pretty-printed, atomically (temp file + `rename`).

```json
{
  "proofId": "proof_7f3c1a2e9b04",
  "jobId": "job_01HX9K2M4Q",
  "candidateOid": "c41d9e0b7a2f58436d1e0c9b8a7f6e5d4c3b2a19",
  "baselineOid": "9f2c4d1e8a7b3c5d6e0f1a2b3c4d5e6f7a8b9c0d",
  "specHash": "a3f1c8d92b6e4f70c5a1d3e8b9f27c604d1e5a8b3c7f92e04d6b1a8c5e3f7092",
  "configHash": "e91b7c4d2a8f6305bd7c1e9a4f2b8d6350a7c1e4d9b2f8a6c3e5d0b7f1a9c4e2",
  "verdict": "passed",
  "checks": [
    {
      "argv": ["pnpm", "install", "--frozen-lockfile"],
      "exitCode": 0,
      "durationMs": 8412,
      "logPath": ".espec/jobs/job_01HX9K2M4Q/proof/proof_7f3c1a2e9b04/00-install.log",
      "logHash": "8c1d0f7a2b94e635cd0a7f1e8b2c4d596a3f0e7b1d8c2a4f6e9b0d3c5a7f1e28",
      "logBytes": 21477
    },
    {
      "argv": ["pnpm", "test"],
      "exitCode": 0,
      "durationMs": 96204,
      "logPath": ".espec/jobs/job_01HX9K2M4Q/proof/proof_7f3c1a2e9b04/01-test.log",
      "logHash": "2f6b8a0d4c1e9735ba2d0f8e7c6b5a49382716051423af6b8c9d0e1f2a3b4c5d",
      "logBytes": 918442
    },
    {
      "argv": ["pnpm", "build"],
      "exitCode": 0,
      "durationMs": 31560,
      "logPath": ".espec/jobs/job_01HX9K2M4Q/proof/proof_7f3c1a2e9b04/02-build.log",
      "logHash": "77a1e4d9c2b8f60534e7d1a8b9c0d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9",
      "logBytes": 12083
    }
  ],
  "startedAt": "2025-06-11T14:02:07.412Z",
  "finishedAt": "2025-06-11T14:05:33.918Z"
}
```

`logBytes` is recorded because rule A-MVP-13 row 2 is otherwise unenforceable after the fact.

### 9.2 Verdict table

| `verdict` | Condition | Leads to `proved`? |
|---|---|---|
| `passed` | Every check exit 0, every log non-empty, spec hash matches before and after, `configHash` matches `espec.json`. | yes |
| `failed_assertion` | Any check exited nonzero. | no |
| `inconclusive` | A check exited 0 with an empty log; `specHash` changed between pre- and post-assertion; the source tree mutated during checks; PROVE exceeded its wall-clock timeout. | no |
| `cancelled` | `espec abort` arrived while `proving`. | no |

Only `passed` may transition `JobState` to `proved`. Only `proved` may be promoted. `espec promote` re-reads `verdict` from durable state and from `proof.json` and refuses anything else (`PROOF_NOT_PASSED`), because a stale human memory of "it passed" is not a proof.

### 9.3 Retry

No check is ever retried automatically. Not on a transient failure, not on a lock contention, not after a sleep. A retry is a human action that creates a new attempt: new `attemptId`, new materialized directory, new PROVE run, new `proofId`. The old proof is retained on disk and stays queryable through `espec log` and `espec status`. Attempts are add-only.

## 10. Promotion

`espec promote <proofId>` is the only command that moves a ref, and it is idempotent-unsafe by design: it either performs one compare-and-swap or it does nothing.

### 10.1 Prerequisites, in order

Checked in this order; the first failure stops the command with its own error code and no writes.

1. `proof.verdict === "passed"`.
2. The owning job's state is `proved`.
3. The candidate is still the proved OID: the attempt record's `capturedOid` equals `proof.candidateOid`.
4. The target ref still equals `proof.baselineOid` — or the proof records a different baseline, and that recorded baseline is the current tip.
5. `git merge-base --is-ancestor <targetOid> <candidateOid>` exits 0.
6. The host checkout's working tree is clean, or the command refuses (`PROMOTE_DIRTY_CHECKOUT`); there is no implicit `--force`.
7. Typed confirmation: the operator types the first 12 characters of `candidateOid` at the prompt.

### 10.2 Mechanism

```bash
git update-ref refs/heads/<promote.branch> <candidateOid> <expectedOldOid>
```

One command, one atomic compare-and-swap. No merge, no rebase, no checkout, no index touch, no `git push` in MVP. If `expectedOldOid` no longer matches the ref, git itself refuses and the ref is untouched. Pushing is a documented manual follow-up: the operator reviews `git log <target>~1..<target>` and pushes with their own tooling.

On success: `JobSnapshot.state = "promoted"`, `promotedAt` written, `proof.json` copied next to the job as `promotion.json` with the old and new OIDs.

### 10.3 Refusals

| Refusal | Error code | Condition | Refs |
|---|---|---|---|
| Stale target | `PROMOTE_STALE_TARGET` | Current tip ≠ `proof.baselineOid`; the branch moved since proving. | untouched |
| Non-fast-forward | `PROMOTE_NOT_ANCESTOR` | `merge-base --is-ancestor` fails; candidate does not contain the current tip. | untouched |
| Dirty checkout | `PROMOTE_DIRTY_CHECKOUT` | Host working tree has staged or unstaged changes. | untouched |
| Mismatched candidate | `PROMOTE_CANDIDATE_MISMATCH` | Attempt `capturedOid` ≠ `proof.candidateOid`, or proof file hash ≠ recorded hash. | untouched |
| Already promoted | `PROMOTE_ALREADY_DONE` | Job state is already `promoted`; the ref already points at the candidate. | untouched |
| Proof not passed | `PROOF_NOT_PASSED` | `verdict !== "passed"`. | untouched |

Every refusal is a distinct code, exits non-zero, and writes nothing. A refusal is not a state transition: the job remains `proved` and can be re-inspected, re-proved (new attempt) or abandoned.

## 11. Failure, retry, and the only two crash windows we test

### 11.1 Failure taxonomy

| Failure | State entered | Who resolves | What is retained |
|---|---|---|---|
| Agent or model failure (task error, model refuses, tool loop dies) | `needs_human` | human: `espec retry red\|green` | attempt directory, task transcript, partial files |
| Check failure (`checks.red` nonzero) | `needs_human` | human: `espec retry red` or `espec abort` | check logs, attempt directory |
| Inconclusive check (exit 0, empty log) | `needs_human` | human: `espec retry green` (new attempt) | logs, `proof.json` with `verdict: "inconclusive"` |
| Capture failure (symlink, absent-check, git error) | `needs_human` | human: inspect dir, `espec retry <stage>` | attempt directory untouched, no commit created |
| Approval rejection (hash mismatch, explicit reject) | `red_awaiting_approval` (mismatch) / `needs_human` (reject) | human: approve the exact printed hash, or `espec retry red --note "<why>"` | RED capture, unclaimed `Approval` ignored |
| Infrastructure or process loss (SIGKILL, host crash, terminal closed) | unchanged — last committed state | `espec run` resume | SQLite, log files, attempt directories |

`needs_human` is a state, not an error. The job stays durable and inspectable: `espec status` prints the reason, `espec log <job>` prints the stage logs. The only exits are `espec retry <stage>` and, in the approval case, `espec approve spec`.

### 11.2 Retry rules

- A retry creates a fresh `attemptId`, increments `Attempt.attempt`, and re-resolves `baselineOid` from the target branch at retry time.
- A retry materializes a **new** directory. The previous attempt directory is never reused and never deleted.
- Attempt commits are retained. Nothing is garbage-collected and no ref is moved.
- On `attempt > limits.maxAttempts` the job enters `needs_human` with reason `MAX_ATTEMPTS`. Retrying past the limit requires editing config, which is a deliberate speed bump.
- A retry may carry an optional `--note`. It is stored on the new `Attempt`, shown by `espec status --json` and printed as a header by `espec log`, and injected into that stage agent's prompt as a delimited operator-feedback section. It is advisory input to the agent only: it is not an approval, does not change `specHash`, is not an input to capture or `Proof`, and cannot skip the approval gate. A whitespace-only `--note` is rejected (`EMPTY_NOTE`).

### 11.3 The two crash windows we test

| # | Window | Why it is safe | Test |
|---|---|---|---|
| 1 | Process killed while the model is running | No external effect yet. The task is incomplete; durable state still says `<stage>_running` with the same `attemptId`. Resume re-launches the same attempt; the killed attempt never captured. | `tests/crash/agent-kill.test.ts` |
| 2 | Process killed during capture or promotion | Both are deterministic and idempotent. Capture is a pure function of `(dir, baselineOid, jobId, attempt, stage)`: same tree + parent + message ⇒ same commit OID, so resume recomputes and compares instead of reading a journal. Promotion is one `update-ref` CAS, so resume either finds the ref already moved or performs the same CAS. | `tests/crash/capture-recovers.test.ts`, `tests/crash/promote-cas.test.ts` |

Everything else is out of scope for crash testing because it does not exist in MVP: sandbox create/destroy, bridge exec, artifact export, secret grants, signal delivery across processes, worktree mount state. Each of those has a partial-effect window and would need an operation journal. Adding any of them without that journal would make window 2 false.

**Why two windows are enough.** In MVP no stage performs a non-deterministic external effect: the only writes outside the state store are a git object store (deterministic), `update-ref` (atomic CAS), and files under `.espec/` and the attempt directory (idempotent rewrites). Postcondition reconciliation therefore replaces the operation journal: on resume the host recomputes the expected postcondition and compares it with the world. If a third effect is ever added — anything whose second execution differs from its first — this section must grow before that effect ships.

## 12. Repository and file layout

```
src/
  cli.ts                 verbs, exit codes, typed confirmation
  config.ts              load + validate espec.json, configHash
  domain/
    types.ts             Plan, Approval, Attempt, SpecRevision, Proof, JobSnapshot
    state.ts             JobState transition table (§6), guards
  job/
    root.ts              espec.feature-job workflow, single writer
    red.ts               RED stage task
    green.ts             GREEN stage task
    prove.ts             the only constructor of Proof (§9)
  workspace/
    materialize.ts       git archive export, spec-path deletion, absence assert
    capture.ts           host-only capture (§A-MVP-8)
    spec-hash.ts         specHash from a commit OID (§A-MVP-9)
  checks/
    run.ts               argv spawn, per-check log, exit code + log bytes
  promote.ts             CAS update-ref, refusal matrix (§10)
  durable/
    harness.ts           Harness.open, task scan, resume
    signals.ts           decision signals, adoption of unclaimed approvals
prompts/                 red.md, green.md — stage agent prompts
tests/                   unit/ (spec-hash, capture), integration/ (transitions,
                         refusals), crash/ (the two windows in §11.3)
fixtures/                demo-repo/ — spec paths, a failing-then-passing check
```

Rule: no module may be reachable from an agent-facing path if it carries spec or proof authority. `job/prove.ts`, `promote.ts`, `workspace/spec-hash.ts` and `workspace/capture.ts` are host-only; the tool registry imports none of them, and a unit test asserts that.

## 13. Definition of MVP done (items 4–8 still bind)

> Milestones are owned by `MVP-v2.md` §15; the list below still binds.

**Definition of MVP done:**

1. `espec init` on `fixtures/demo-repo` writes `espec.json` and `.espec/`.
2. `plan → approve plan → run` reaches `red_awaiting_approval` unattended.
3. `approve spec` prints a full hash, and a wrong hash is refused.
4. GREEN runs in a directory where every configured spec path is absent.
5. `proof.json` exists with per-check logs, hashes, and a verdict.
6. A zero-exit, empty-log check fails closed.
7. All six promotion refusals are covered by tests, and refs are unchanged after each.
8. A human can run the loop on the demo fixture and cannot reach `promoted` without a passed proof bound to the exact commit they reviewed.

## 14. What is deferred and where it returns

| Deferred capability | Designed in | Returns at |
|---|---|---|
| `sbx` sandbox + `pi-env` bridge | `docs/research/02`, `docs/research/03` | M4 |
| Parallel GREEN workers + integration lane | `docs/research/04` | M4 |
| Admission / reservations / concurrent jobs | `git history (archived plan 08)` | M5 |
| Service + Unix-socket RPC + auth | `docs/research/05`, `docs/research/08` | M5 |
| Artifact store + hook manifest/observation protocol | `docs/research/06` | M4, as soon as execution is sandboxed or parallel |
| Retention refs / export / cleanup | `git history (archived plans 04, 05)` | M5 |

The archived planning corpus was **deleted** under D10 (`MVP-v2.md` §2.1); it is not "work we are behind on". It stays recoverable with `git show 5e34055:docs/archive/<path>`: each deferred mechanism keeps its design, its attack matrix, and its motivating failure mode, so re-adding it is a matter of reading one document rather than re-deriving the reasoning. The rule that keeps it honest: **re-add a deferred mechanism only together with the test that motivated it in the original plan.** A mechanism that arrives without its test is a mechanism nobody can justify.

