# Plan 02 — Durable state and task architecture

> **Status:** Accepted, including Plan 01 amendment A02-1 and Plan 03 amendment A03-1
> **Session:** 02 — Durable state and task architecture
> **Accepted foundation:** [`01-mvp-and-domain.md`](01-mvp-and-domain.md)
> **Prior handoff:** [`../handoffs/01-to-02.md`](../handoffs/01-to-02.md)
> **Accepted refinement:** [`03-agents-main-and-context.md`](03-agents-main-and-context.md) A03-1 adds one bounded RED worker per RED attempt; its Main/Planning/start refinements are consumed with this plan
> **Verified runtime:** installed `@earendil-works/pi-durable` **1.7.0**
> **Scope rule:** This plan defines durable orchestration and strict fake ports. It does not implement real RED/GREEN policy, sandboxes, Git, hooks, IPC, or TUI behavior.

## 1. Decisions and required Plan 01 clarification

### 1.1 Decisions preserved

- One host service, one Pi Harness/storage writer, and one project remain mandatory.
- At most one active FeatureJob is admitted. Start is manual and atomic; `PROJECT_BUSY` never queues or changes the approved plan.
- Parallel GREEN workers remain children of the one FeatureJob.
- One background root FeatureJob task owns all ordinary domain transitions. Pi runtime state/outcome and `domainState` are composed, never synchronized into each other.
- `FeatureJobMetadata` remains immutable and contains no live state. `FeatureJobView` remains ephemeral.
- `proved`, `needs_human`, and `paused` retain the project slot. Only `promoted`, `cancelled`, and `failed` are domain-terminal.
- Human decisions are authenticated, immutable, exact-subject records. Signals deliver references to those records; they are not approval authority.
- Failed/inconclusive proof is a completed gate verdict followed by `needs_human`, not automatic GREEN rework.
- There is no admission signal, reservation book, waiting-job collection, scheduler, or persistent job-status catalog in MVP.

### 1.2 Amendment A02-1 — Replace the assumed general Pi generation fence

**Accepted with this plan.** Plan 01 §§4.1–4.2 and §9 assumed a Pi-owned general task `Generation`. Installed Pi Durable 1.7.0 exposes no such field on `TaskRecord` or `TaskRuntime`. Its `GenerationTask` checkpoint `attempt` is a model-request retry counter, not a general stage-execution fence.

Amend the initial, not-yet-implemented `StageAttemptRef` version 1 to:

```ts
interface StageAttemptRef {
  schemaVersion: 1;
  stage: StageRef;
  attemptId: AttemptId;       // Fresh for every attempt/retry.
  attemptNumber: number;      // Starts at 1 and increments.
  taskId: TaskId;             // Fresh Pi child task for every attempt.
}
```

Remove `Generation` as a required harness contract. A generation attempt may later be shown as diagnostic model-runtime data, but it is never persisted as the stage fence. The fence is the exact tuple `(jobId, stageId, attemptId, attemptNumber, taskId)`, checked against the root-owned `activeAttempt`. Every retry creates a new `AttemptId` and a new Pi task. This changes the fencing representation, not the accepted retry or late-effect safety decision.

### 1.3 Root snapshot clarification — one domain authority, durable after root failure

The canonical application snapshot is a **session-scoped `espec.feature-job-application` family document**, written only by the root workflow. A live root checkpoint carries its `snapshotRevision` and execution IDs, not a second mutable copy. Terminal root outcomes carry a small terminal summary. The session document, checkpoint, outcome, and audit entry change in the same root commit whenever applicable.

This clarification is necessary because Pi 1.7.0 `completing` and `terminal` task states have no `checkpoint`, and scheduler-written `faulted`/`orphaned` outcomes have no result. A checkpoint-only design would lose the last domain state precisely when a root faulted. The session document is the one root-owned domain snapshot described by ADR-06; it is **not** a `FeatureJobDoc` mirroring Pi status and has no runtime status field.

### 1.4 Pi ID codec at the application boundary

Installed `TaskId` and `ConversationId` are branded numeric IDs, while Plan 01 application contracts use opaque strings. Keep the accepted application contracts unchanged. One pinned adapter, `PiIdCodec`, converts Pi numeric IDs to canonical decimal opaque strings for application documents and back only when calling Pi. It validates safe-integer/canonical round trips and never infers semantics from an ID. No other module parses or constructs Pi IDs.

## 2. Verified Pi 1.7.0 facts used by this plan

The following were checked against the installed `README.md` and `dist/*.d.ts`, rather than inferred from the earlier research notes.

| Area | Verified 1.7.0 contract | Design consequence |
|---|---|---|
| Atomic writes | `Session.commit()`/`Conversation.commit()` serialize one atomic commit. Inside a callback, reads use `tx`, not Session/runtime methods. | Start, domain transitions, decision + signal, and finalization use one commit each. |
| Task creation | `tx.createTask(definition, input, options)` returns the ID. Input is immutable and retained on terminal records. | Metadata can include the newly created `rootTaskId` in the same start commit. Stage identity is recoverable from terminal task input. |
| Background ownership | `background: true` is valid only for conversation-owned tasks. Child tasks cannot be background. | The root is conversation-owned; every stage/worker/specialist/control child is ordinary. |
| Ownerless conversations | `harness.createConversation({ ownership: { kind: "ownerless" } })` is supported. | A dedicated jobs conversation owns roots without making Main their lifecycle owner. |
| Main abort | Ordinary `Conversation.abort()` excludes background subtrees; `{ background: true }` crosses the boundary. | Main abort/reset cannot cancel a root in the separate jobs conversation. The jobs conversation is not exposed for conversation abort. |
| Direct abort | `harness.abortTask(id)` aborts the task and its ordinary owned work bottom-up. `runtime.abortOwned(id)` is the owned-child equivalent and waits for terminal state. | Normal cancellation drains the owned stage subtree before the root becomes cancelled. Forced root abort remains a recovery path. |
| Task states | `pending`, `running`, `waiting`, `sleeping`, `completing`, and `terminal` are distinct. `completing` is live. | Queries and tests never treat `completing` as terminal history or safe completion of owned work. |
| Task outcomes | `completed`, `failed`, `aborted`, `orphaned`, and `faulted` are the only outcomes. `failed` and `aborted` may carry a result; `faulted` and `orphaned` may not. | Gate verdicts use `completed.result`; infrastructure failure uses `failed`; domain state remains in the root snapshot. |
| Scheduler failures | A throwing/no-progress phase or restart limit can produce `faulted`; an unavailable definition during abort can produce `orphaned`. | Neither automatically rewrites domain state or releases the project slot. |
| Signals | `defineSignal`, `harness.signal`, and `tx.signal` support early delivery. Results are `delivered`, `duplicate`, `invalid`, `closed`, `not_found`. | Persistent records authorize decisions; delivery is retryable and exact-subject keyed. |
| Signal waits | A wake consumes the key used; a consumed key cannot serve another sleep. Values are small JSON in task memos. | Keys include subject/revision/attempt identities and carry document references, not large records. |
| Transaction signals | `tx.signal()` must precede the first table write; document reads/writes are allowed around it. | Decision commits deliver before appending their audit entry; all changes still commit atomically. |
| Submission parking | `SubmissionDraft.notify` delivers built-in `SubmissionSettled` when settlement occurs. `requestId` deduplicates submissions per conversation. | Model-driving tasks sleep without holding a process and survive submit/sleep crash windows. |
| Memos | `runtime.memo(name, candidate)` is durable first-writer-wins while the task is live. | It stabilizes operation IDs across phase reruns; session operation records retain history after termination. |
| Documents | Session documents survive task termination. Task documents retire atomically at task terminal. | Historical domain/metadata/proof/config records are session-scoped; task documents are disposable only. |
| Entries | `defineEntry(kind)` creates typed immutable entries; entries survive reset/compaction. | Audit events use app entries with no model payload. |
| Queries | `watchTaskGraph()` contains live tasks only. `scanTasks()` includes terminal records and supports `conversationId`, `kind`, `status`, abort/background filters, order, and cursor. | Live detail composes graph + documents; history scans root task records. Owner/project filtering is completed in application code. |
| Migration/reporting | Missing/old/unmigratable definitions block tasks; `onReport` exposes `task_outdated`, `migration_failed`, `task_faulted`, `storage_failed`, and other reports. | Install the registry before resume, surface blocked/faulted health, and never infer a domain transition from a report. |
| Close/storage failure | `close()` leaves interrupted work resumable. A storage error closes the Harness; reopen to recover. SQLite WAL uses `synchronous = NORMAL`. | Mutations stop on storage failure and replay by stable IDs after reopen. No host-side live-status cache becomes authority. |

There is no task `generation` field, no durable pause API, and no waiting state that also listens to signals. Sections 6 and 9 therefore use an ordinary command-receiver child during active stage waits and root signal sleeps while idle.

## 3. Ownership and task tree

### 3.1 One ownerless jobs conversation

Create one ownerless conversation per project during host initialization and store its opaque ID in `espec.project-control`. It has no user-facing agent role and no model work of its own. It is the audit transcript and the conversation owner of every FeatureJob root.

```text
Main conversation (durable lean project assistant; owns no FeatureJob)
Planning conversations (durable ownerless per planning effort; no FeatureJob or application root)

Ownerless jobs conversation (one per project; audit entries)
└── FeatureJob root — conversation-owned, background: true
    ├── command-receiver child — ordinary; exists during active stage waits
    ├── RED/GREEN/integration/PROVE/promotion stage-attempt child — ordinary
    │   ├── task-owned stage conversation — only for model-using stages
    │   │   └── built-in pi.generation / pi.tool tasks
    │   ├── RED worker child — ordinary, at most one within RED (A03-1)
    │   │   └── task-owned RED worker conversation
    │   │       └── built-in pi.generation / pi.tool tasks
    │   ├── GREEN worker children — ordinary, concurrent within GREEN
    │   │   └── task-owned worker conversation
    │   │       └── built-in pi.generation / pi.tool tasks
    │   └── specialist children — ordinary, optional
    │       └── task-owned specialist conversation
    │           └── built-in pi.generation / pi.tool tasks
    └── later stage attempts — fresh ordinary child tasks, same logical StageRef
```

The root does not run an LLM. Main reset cannot affect the jobs conversation. Main abort, even with `{ background: true }`, cannot traverse into it. Ordinary abort of the jobs conversation would still exclude background roots, but the host does not expose that operation; cancellation uses the authenticated root command path.

A root is never a child of a Main generation. `abandonOnRestart` is never set on application tasks. Background is never set on a child.

### 3.2 Lifecycle versus conversation

- **Root task:** the only ordinary domain-transition executor and owner of all stage attempts.
- **Stage task:** one physical attempt of a logical `StageRef`; produces evidence or a host result, never directly advances the job domain state.
- **Worker task:** at most one RED worker within a RED attempt produces a specification change draft or structured failure; GREEN workers within one GREEN attempt produce claims or structured failures. Neither produces approval, proof, or domain state.
- **Specialist task:** optional bounded child used when a specialist needs an independently durable join/abort lifecycle. It produces a structured report only.
- **Task-owned conversation:** model transcript/context for a stage, worker, or specialist. It is not an authoritative result store.
- **Built-in generation/tool tasks:** Pi-owned implementation details of a conversation run. The harness does not duplicate their status into domain documents.
- **Command receiver:** a small child that sleeps on an operator signal while the root is in `waiting`. It returns a command reference; it cannot mutate the application snapshot or authorize the command.

Specialists that do not need a separate durable join may be only a task-owned conversation. No additional application task kind is created merely to represent a model call.

## 4. Atomic serial start

### 4.1 Preconditions before the start commit

1. The host has authenticated the local operator and deliberately confirmed start.
2. The exact `PlanRevisionRef` exists as an immutable plan revision.
3. The current `PlanLifecycleDoc` is `approved` and references an immutable `ApprovalDecision` for that exact plan subject. A superseding rejection, a different revision, or a different digest fails.
4. Configuration has been strictly parsed, policy-validated, canonicalized, and content-addressed. The immutable `ConfigSnapshot` is stored by `snapshotDigest`; unsupported layouts fail before start.
5. `startOperationId` and a request fingerprint cover the exact plan reference, config digest, project ID, and actor. Reuse with different content returns `OPERATION_ID_CONFLICT`.
6. The ownerless jobs conversation already exists. Its creation does not create a job or consume the project slot.

Persisting a config snapshot before start is harmless and idempotent. An unused snapshot is not a partially started job.

### 4.2 Start records

```ts
interface ProjectControlDoc {
  schemaVersion: 1;
  projectId: ProjectId;
  jobsConversationId: ConversationId;
  activeJob?: {
    jobId: FeatureJobId;
    rootTaskId: TaskId;
    startOperationId: OperationId;
    pendingOperation?: {
      operationId: OperationId;
      expectedSnapshotRevision: number;
    };
  };
}

type StartOperationRecord = {
  schemaVersion: 1;
  projectId: ProjectId;
  operationId: OperationId;
  requestFingerprint: Sha256;
} & (
  | { status: "completed"; jobId: FeatureJobId; rootTaskId: TaskId; createdAt: IsoDateTime }
  | { status: "rejected"; code: "PROJECT_BUSY"; activeJobId: FeatureJobId; decidedAt: IsoDateTime }
);

type OperatorCommand =
  | { kind: "pause" | "cancel"; jobId: FeatureJobId; expectedSnapshotRevision: number }
  | { kind: "resume"; jobId: FeatureJobId; expectedSnapshotRevision: number }
  | { kind: "retry"; jobId: FeatureJobId; expectedSnapshotRevision: number;
      stage: StageRef; failedAttemptId: AttemptId;
      action: "retry_stage" | "reconcile_operation"; operationId?: OperationId }
  | { kind: "promote"; jobId: FeatureJobId; expectedSnapshotRevision: number;
      decisionId: DecisionId; candidate: CandidateRef; proof: ProofRef };

interface CommandOperationRecord {
  schemaVersion: 1;
  projectId: ProjectId;
  operationId: OperationId;
  requestFingerprint: Sha256;
  actor: ActorRef;
  command: OperatorCommand;
  status: "accepted" | "completed" | "rejected";
  failure?: Failure;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}
```

`activeJob` is an ownership/admission lock, not a status projection or queue. It contains no domain/runtime status. `pendingOperation` admits at most one not-yet-settled job decision/command for the current snapshot revision; it is a single-operation gate, not a queue. The root settles and clears it in the same commit as the corresponding domain transition. The root normally clears `activeJob` in the same commit that reaches a domain-terminal state after owned work has drained. Recovery clears a stale terminal pointer only after verifying the invariants in §11.

### 4.3 The single start transaction

Execute `jobs.commit(async (tx) => ..., ctx)` with immediate persistence:

1. Read/create the start-operation family member at `operationId`. If a committed record exists, return its recorded result after fingerprint comparison; do not mint another job or root.
2. Read `ProjectControlDoc`. If `activeJob` exists, record the idempotent `PROJECT_BUSY` rejection and audit entry, then return. Do not mutate the plan, config, application documents, or tasks.
3. Read and revalidate the exact plan, current plan lifecycle, approval decision, and config snapshot through `tx.doc(...)`. The lifecycle must be `approved` and reference an approval for the identical plan digest; an older approval superseded by rejection is insufficient. Any mismatch throws and rolls back the whole commit.
4. Generate the harness `jobId` and initial RED `StageRef`. Create the root with `tx.createTask(FeatureJobTask, input, { ownership: { kind: "conversation" }, background: true })`; the jobs conversation is the bound/default `conversationId`.
5. Convert the returned Pi ID through `PiIdCodec`. Create immutable `FeatureJobMetadata` at key `jobId`, the initial application snapshot at `red_active`, and the completed start-operation record.
6. Set `activeJob`, append `start_completed` and `domain_transitioned` audit entries, and return the metadata. All writes succeed or none does.

The serialized commit line makes the active-slot check and installation atomic. There is no check-then-create gap and no durable pending state that can admit two roots. Startup validates the control/root invariant before enabling new starts, so a missing pointer cannot silently bypass the guard after corruption.

```text
approved plan + config snapshot
              │
              ▼
      jobs.commit(operationId)
       ├─ replay? → return original result
       ├─ activeJob? → PROJECT_BUSY + audit; no root
       └─ idle → metadata + application + activeJob + root + receipt + audit
                         │
                         ▼
                  scheduler may run root
```

### 4.4 Start crash/replay outcomes

| Crash/result | Durable state after reopen | Replay behavior |
|---|---|---|
| Before commit storage receipt | Either the entire start exists or none does; an unknown storage result is not guessed. | Same `startOperationId` reads the completed record or performs the start once. |
| After config snapshot, before start | Snapshot only; no metadata, active pointer, or root. | Reuses snapshot by digest and starts normally. |
| After root/metadata commit, before client response | Metadata, root, application, active pointer, and receipt all exist. | Returns the original `jobId/rootTaskId`; never creates a duplicate. |
| Busy start | Approved plan unchanged; only rejection receipt/audit exist. | Same operation returns the same rejection. A different start operation may be attempted later while idle. |
| Concurrent start calls | Pi serializes both commits on the jobs conversation. | First idle commit installs the slot; the other returns `PROJECT_BUSY`. Different operations cannot both create roots. |

## 5. Durable contracts and persistence map

### 5.1 Root-owned application snapshot

```ts
interface PlanLifecycleDoc {
  schemaVersion: 1;
  plan: PlanRevisionRef;
  state: "approved" | "rejected";
  currentDecisionId: DecisionId;
  updatedAt: IsoDateTime;
}

interface DecisionOperationRecord {
  schemaVersion: 1;
  operationId: OperationId;
  requestFingerprint: Sha256;
  decisionId: DecisionId;
  subject: ApprovalSubject;
  createdAt: IsoDateTime;
}

interface FeatureJobApplicationSnapshot {
  schemaVersion: 1;
  projectId: ProjectId;
  jobId: FeatureJobId;
  revision: number;                 // Starts at 1; increments on every root transition.
  domainState: FeatureJobDomainState;
  currentStage?: StageRef;
  activeAttempt?: StageAttemptRef;
  pendingSpec?: SpecRevisionRef;
  approvedSpec?: SpecRevisionRef;
  activeCandidate?: CandidateRef;
  activeProof?: ProofRef;
  pausedFrom?: FeatureJobDomainState;
  needsHumanFrom?: FeatureJobDomainState;
  needsHumanReason?: Failure;
  cancellingFrom?: FeatureJobDomainState;
  lastFailure?: Failure;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}
```

Conditional invariants are strict:

- `red_approval_pending` requires `pendingSpec` and no active RED attempt.
- Active executing states require `currentStage` and usually `activeAttempt`; `red_approval_pending`, `proved`, `needs_human`, and fully drained `paused` have no active attempt.
- `green_active`, `integrating`, `proving`, and `promoting` require the approved inputs appropriate to that stage. `proving` requires an exact candidate; `promoting` requires exact candidate and proof.
- `paused` requires `pausedFrom`; `needs_human` requires `needsHumanFrom` and `needsHumanReason`; `cancelling` requires `cancellingFrom`.
- A paused attempt still draining is represented by the root checkpoint, not by granting new side effects. The application snapshot clears `activeAttempt` as soon as the old attempt is terminal; resume always creates a fresh attempt for an interrupted executing state.
- Terminal states clear `currentStage`, `activeAttempt`, pending decisions, and active grants. Historical candidate/proof/spec references may remain as immutable evidence.
- Only the root task, or the narrowly defined dead-root recovery function in §11, writes this document. Stage/worker/agent code receives no draft to it.

Every ordinary root write updates the application document, root checkpoint/wait/outcome, command completion when applicable, and audit entry in one `runtime.commit(...)`. There is no asynchronous snapshot synchronizer.

### 5.2 Stage attempt link

```ts
interface StageAttemptRecord {
  schemaVersion: 1;
  jobId: FeatureJobId;
  stage: StageRef;
  attemptId: AttemptId;
  attemptNumber: number;
  taskId: TaskId;
  conversationId?: ConversationId;
  parentSnapshotRevision: number;
  createdAt: IsoDateTime;
}
```

This session family record is immutable and contains no status/outcome. Its key is `<stageId>:<attemptNumber>`. The Pi task record remains the runtime/outcome authority; this record supplies the stable logical-stage-to-physical-task link after checkpoint retirement.

### 5.3 Document and entry map

All application document definitions use strict `schemaVersion: 1` payloads, Pi definition `version: 1`, and an explicit `checkpointWhen` policy. Small records use `checkpointWhen: () => false`; a later replay-bound policy change requires compatibility tests, not a semantic migration. Immutable means writer helpers never update or retire the record except explicit future destructive cleanup; Pi's mutable draft API is not exposed to callers.

| Definition / key | Scope | Value and writers | Readers | Lifetime |
|---|---|---|---|---|
| `espec.project-control` / singleton | Session | §4.2; host start/decision/command acceptance, root settlement/finalization, and narrow recovery. | Host start, queries, recovery. | Project lifetime. No queue/status fields. |
| `espec.start-operation` / `operationId` | Session | Idempotent start receipt; trusted start helper. | Start replay, audit/query. | Permanent audit history. |
| `espec.feature-plan` / `<planId>:<revision>` | Session family | Immutable `FeaturePlan`; planning host. | Approval/start/query. | All revisions retained. |
| `espec.plan-lifecycle` / `<planId>:<revision>` | Session family | Current exact-subject `PlanLifecycleDoc`; authenticated plan decision helper only. Does not mutate plan content. | Start/planning/query. | Current lifecycle plus immutable decision history. |
| `espec.config-snapshot` / `snapshotDigest` | Session family | Immutable `ConfigSnapshot`; config loader. | Start, stage input construction, history. | Retained with referencing jobs. |
| `espec.approval-decision` / `decisionId` | Session family | Immutable `ApprovalDecision`; authenticated decision helper only. | Exact-subject validation, root, history. | Permanent audit history. |
| `espec.decision-operation` / `operationId` | Session family | Immutable `DecisionOperationRecord` linking one idempotent request to its decision. | Decision replay, root, recovery. | Permanent audit history. |
| `espec.feature-job-metadata` / `jobId` | Session family | Immutable `FeatureJobMetadata`; start only. | Per-job reconstruction/history. | Permanent job history. |
| `espec.feature-job-application` / `jobId` | Session family | Root-owned snapshot in §5.1. | Root, composed views, recovery. | Survives root terminal/fault/orphan. |
| `espec.stage-attempt` / `<stageId>:<attemptNumber>` | Session family | Immutable §5.2 link; root at attempt creation. | Per-job graph/history/fencing. | Permanent job history. |
| `espec.worker-claim` / `claimId` | Session family | Immutable validated worker claim; trusted handoff boundary. Actual schema is session 06/07. | GREEN/integration/history. | Permanent evidence. Never proof. |
| `espec.proof` / `proofId` | Session family | Immutable host proof record; schema/execution in sessions 06/09. | Root/proof validation/promotion/history. | Permanent evidence. |
| `espec.operation` / `operationId` | Session family | Side-effect idempotency record in §8; owning stage + trusted reconciler. | Effect port, retry/recovery, audit. | Permanent operation history. |
| `espec.command-operation` / `operationId` | Session family | Authenticated command request fingerprint, expected snapshot revision, and completion/rejection receipt. Host writes acceptance; root writes completion in its transition commit. | Command replay, root validation, recovery. | Permanent audit history. |
| `espec.attempt-scratch` / optional key | Task family | Disposable progress/checkpoint aids; owning attempt only. | Owning attempt/UI diagnostics. | Retires at task terminal; never historical authority. |
| Built-in `pi.*` documents | Conversation/task as defined by Pi | Agent/live/inbox/usage/provider state. | Pi and UI composition. | Pi-owned; never copied to domain state. |
| `espec.audit` entries | Jobs conversation | Immutable typed entries, no `model` payload. Trusted mutation helpers only. | Audit/history/recovery diagnostics. | Survive reset/compaction/task termination. |
| Optional continuation summary | Conversation | Non-authoritative handoff aid. | Main/agent only. | Never used for approval/state recovery. |

There is no session-scoped mutable job catalog, job status, reservation, or admission document. `FeatureJobApplicationSnapshot` is domain authority, not a catalog projection.

### 5.4 Audit envelope and taxonomy

```ts
interface AuditEntryData {
  schemaVersion: 1;
  event:
    | "plan_decision_recorded"
    | "start_completed"
    | "start_rejected"
    | "command_recorded"
    | "command_completed"
    | "stage_attempt_created"
    | "domain_transitioned"
    | "operation_changed"
    | "proof_recorded"
    | "recovery_action";
  operationId?: OperationId;
  jobId?: FeatureJobId;
  stage?: StageRef;
  attemptId?: AttemptId;
  actor?: ActorRef;
  fromState?: FeatureJobDomainState;
  toState?: FeatureJobDomainState;
  snapshotRevision?: number;
  decisionId?: DecisionId;
  subjectDigest?: Sha256;
  occurredAt: IsoDateTime;
  details?: JsonObject; // Strict, bounded, redacted; no secrets or raw provider content.
}
```

Entries describe authoritative mutations, not every Pi runtime status change. The mutation and entry share a commit. Signal-only retries do not append duplicate decisions or transitions; delivery diagnostics may be logged outside authoritative history unless they change an operation record.

## 6. Exact task registry and checkpoints

### 6.1 Registry

| Task definition | Version | Owner | Result authority |
|---|---:|---|---|
| `espec.feature-job` | 1 | Jobs conversation; background | Domain transitions and terminal root summary. |
| `espec.stage` | 1 | Root FeatureJob | One stage attempt's evidence/verdict/host result. |
| `espec.red-worker` | 1 | RED stage attempt | One specification change draft or structured failure; A03-1. |
| `espec.green-worker` | 1 | GREEN stage attempt | Worker claim or structured worker failure. |
| `espec.specialist` | 1 | Requesting stage/worker | Structured specialist report only. |
| `espec.command-receiver` | 1 | Root FeatureJob | Reference to one persisted operator command. |
| `espec.planning-wait` (test/support only) | 1 | Planning conversation | Optional plan-decision notification; no start/admission authority. |

Production registration includes only definitions actually used by the configured workflow. Test/fake stage behavior is injected through ports, not a loose production `kind: "fake"` bypass. Every definition has exhaustive phases, an abort handler, explicit JSON validation, and an explicit migration registry. Unsupported newer versions fail closed.

### 6.2 Root input and result

```ts
interface FeatureJobTaskInput {
  schemaVersion: 1;
  projectId: ProjectId;
  jobId: FeatureJobId;
  startOperationId: OperationId;
  approvedPlan: PlanRevisionRef;
  configSnapshot: ConfigSnapshotRef;
  initialStage: StageRef; // kind = red
}

interface FeatureJobTaskResult {
  schemaVersion: 1;
  jobId: FeatureJobId;
  domainState: "promoted" | "cancelled" | "failed";
  snapshotRevision: number;
  approvedSpec?: SpecRevisionRef;
  candidate?: CandidateRef;
  proof?: ProofRef;
  failure?: Failure;
}
```

Root terminal mapping is exact:

- `promoted` → Pi `completed` with `FeatureJobTaskResult`.
- `cancelled` → Pi `aborted` with the result; forced direct abort uses the same application finalization after Pi has drained ordinary children.
- Unrecoverable workflow/invariant failure → domain `failed` and Pi `failed` with safe error plus the result.
- `faulted`/`orphaned` → no fabricated `FeatureJobTaskResult`; the prior application snapshot remains and the slot remains busy until the explicit dead-root recovery in §11. Recovery does not rewrite Pi's original outcome.
- `proved`, `needs_human`, and `paused` never produce a root terminal outcome.

### 6.3 Root checkpoint union

```ts
type FeatureJobCheckpoint =
  | { phase: "begin"; snapshotRevision: 1 }
  | { phase: "launch_stage"; snapshotRevision: number; stage: StageRef;
      attemptId: AttemptId; attemptNumber: number; reconcileOperationId?: OperationId }
  | { phase: "settle_stage"; snapshotRevision: number; attempt: StageAttemptRef;
      commandReceiverTaskId: TaskId }
  | { phase: "settle_red_decision"; snapshotRevision: number;
      stage: StageRef; spec: SpecRevisionRef; redSignalKey: string; operatorSignalKey: string }
  | { phase: "settle_operator"; snapshotRevision: number; operatorSignalKey: string }
  | { phase: "finish_pause"; snapshotRevision: number; interruptedAttempt: StageAttemptRef }
  | { phase: "finish_cancellation"; snapshotRevision: number; interruptedAttempt?: StageAttemptRef }
  | { phase: "finalize_terminal"; snapshotRevision: number;
      terminalState: "promoted" | "cancelled" | "failed"; failure?: Failure };
```

The checkpoint stores execution linkage and the expected application revision. On every phase entry the root reads the application document and checks `revision === snapshotRevision`; a mismatch is an invariant fault, not an occasion to overwrite newer state.

| Current checkpoint | Pi parked state | Work performed on entry |
|---|---|---|
| `begin` | Running | Validate metadata/start link; choose initial RED attempt; commit `launch_stage`. |
| `launch_stage` | Running | Mint attempt identity; create stage task, optional task-owned conversation, immutable attempt record, and command receiver; update application `activeAttempt`; wait with `policy: "any"` on both tasks at `settle_stage`. |
| `settle_stage` | Waiting | If only the command receiver ended, process pause/cancel while the stage remains owned. If the stage ended, abort the now-unneeded receiver, read the terminal stage outcome, and apply the stage-specific domain transition. If both ended together, settle the stage first and complete the pending operation as stale/rejected; never discard the stage result. |
| `settle_red_decision` | Sleeping on RED + operator keys | Validate persisted exact RED decision or operator command. Approval starts GREEN; rejection starts a fresh RED attempt for a new spec revision. |
| `settle_operator` | Sleeping on one operator key | Validate and execute resume/retry/promotion/pause/cancel appropriate to the current state. |
| `finish_pause` | Running after `abortOwned(stage)` | Clear the interrupted attempt; reject/reconcile its late effects; sleep at `settle_operator` in `paused`. |
| `finish_cancellation` | Running after owned-stage drain | Ensure unknown operations are resolved/fenced; clear active grants and slot; commit cancelled/aborted. If safety is unresolved, remain `cancelling` and fault for recovery rather than claim cancellation. |
| `finalize_terminal` | Running | Assert no live ordinary owned stage/receiver work; clear slot and active grants; append terminal audit; commit the matching root outcome. |

Before a normal stage outcome is processed, the root aborts and awaits the command receiver. A simultaneous stage/command wake always uses this stage-first rule, and the stage transition clears/rejects the old-revision pending operation atomically. Before terminal completion the root drains every ordinary child, preventing an accidental `completing` root with live application work. If `completing` nevertheless occurs, it is shown as live runtime health and start remains closed until recovery verifies terminal drainage.

### 6.4 Stage input, checkpoint, and result

```ts
interface StageTaskInput {
  schemaVersion: 1;
  projectId: ProjectId;
  jobId: FeatureJobId;
  stage: StageRef;
  attemptId: AttemptId;
  attemptNumber: number;
  parentSnapshotRevision: number;
  approvedPlan: PlanRevisionRef;
  configSnapshot: ConfigSnapshotRef;
  approvedSpec?: SpecRevisionRef;
  candidate?: CandidateRef;
  proof?: ProofRef;
  reconcileOperationId?: OperationId;
}

type StageCheckpoint =
  | { phase: "prepare" }
  | { phase: "submit_model"; conversationId: ConversationId; requestId: string; sequence: number }
  | { phase: "settle_model"; conversationId: ConversationId; requestId: string; submissionKey: string }
  | { phase: "settle_workers"; workerTaskIds: TaskId[] }
  | { phase: "settle_specialists"; specialistTaskIds: TaskId[] }
  | { phase: "execute_host_effect"; operationId: OperationId }
  | { phase: "finalize"; result: StageTaskResult };
```

```ts
interface ClaimRef {
  schemaVersion: 1;
  claimId: ClaimId;
  digest: Sha256;
}

type StageTaskResult =
  | { schemaVersion: 1; kind: "red_submitted"; stage: StageRef; attemptId: AttemptId;
      spec: SpecRevisionRef; artifacts: ArtifactRef[] }
  | { schemaVersion: 1; kind: "green_claimed"; stage: StageRef; attemptId: AttemptId;
      claims: ClaimRef[]; artifacts: ArtifactRef[] }
  | { schemaVersion: 1; kind: "integrated"; stage: StageRef; attemptId: AttemptId;
      candidate: CandidateRef; operationId: OperationId }
  | { schemaVersion: 1; kind: "proof_verdict"; stage: StageRef; attemptId: AttemptId;
      verdict: ProofVerdict; candidate: CandidateRef; proof?: ProofRef;
      failure?: Failure; artifacts: ArtifactRef[] }
  | { schemaVersion: 1; kind: "promoted"; stage: StageRef; attemptId: AttemptId;
      candidate: CandidateRef; proof: ProofRef; targetCommit: GitOid; operationId: OperationId }
  | { schemaVersion: 1; kind: "attempt_aborted"; stage: StageRef; attemptId: AttemptId };
```

`ClaimRef` links the immutable claim whose full evidence schema belongs to sessions 06/07. A completed `proof_verdict` with `failed` or `inconclusive` is not a Pi task failure. A stage that cannot produce a trustworthy verdict uses Pi `failed` with a redacted `Failure` in structured error detail. `faulted` means the stage implementation violated its task contract. An aborted stage may carry `attempt_aborted`.

A GREEN `settle_workers` checkpoint is stored in a `waiting` state with `policy: "allSettled"`; GREEN must inspect every worker result rather than treating the first claim as proof. `settle_specialists` likewise waits with `allSettled`. Model checkpoints sleep on their exact `SubmissionSettled` key.

Stage-specific behavior:

| Stage | Conversation/children | Completed result required for root transition |
|---|---|---|
| RED | One task-owned RED orchestrator conversation; at most one ordinary RED worker child (A03-1); optional Scout specialists. Human collaboration in RED is not approval. | `red_submitted` with exact new spec identity captured/validated by trusted stage/host code after the worker's change draft and `author_red`. Approval is deliberately absent. |
| GREEN | One orchestrator conversation plus at least two worker tasks in the acceptance fixture; optional specialists. | `green_claimed` with validated worker claim references and host handoff evidence. |
| Integration | No LLM; trusted host effect port only. | `integrated` with immutable candidate. No proof or target update. |
| PROVE | No LLM; trusted host gate port only. | `proof_verdict`; `proved` requires a host-written exact proof. Failed/inconclusive remains a completed verdict. |
| Promotion | No LLM; trusted exact-candidate CAS port only. | `promoted` with exact candidate/proof/target identity. |

### 6.5 Worker, specialist, and command-receiver contracts

```ts
interface RedWorkerTaskInput {
  schemaVersion: 1;
  projectId: ProjectId;
  jobId: FeatureJobId;
  redStage: StageRef;
  redAttemptId: AttemptId;
  workerId: WorkerId;
  ordinal: 1;
  approvedPlan: PlanRevisionRef;
  configSnapshot: ConfigSnapshotRef;
}

interface GreenWorkerTaskInput {
  schemaVersion: 1;
  projectId: ProjectId;
  jobId: FeatureJobId;
  greenStage: StageRef;
  greenAttemptId: AttemptId;
  workerId: WorkerId;
  ordinal: number;
  approvedPlan: PlanRevisionRef;
  configSnapshot: ConfigSnapshotRef;
}

interface SpecialistTaskInput {
  schemaVersion: 1;
  jobId: FeatureJobId;
  parentAttemptId: AttemptId;
  parentTaskId: TaskId;
  role: "scout" | "researcher" | "librarian";
  requestDigest: Sha256;
}

interface CommandReceiverInput {
  schemaVersion: 1;
  jobId: FeatureJobId;
  expectedSnapshotRevision: number;
  allowed: ("pause" | "cancel")[];
  operatorSignalKey: string;
}

type AgentWorkCheckpoint<R> =
  | { phase: "prepare" }
  | { phase: "submit_model"; conversationId: ConversationId; requestId: string }
  | { phase: "settle_model"; conversationId: ConversationId; requestId: string; submissionKey: string }
  | { phase: "settle_specialists"; specialistTaskIds: TaskId[] }
  | { phase: "finalize"; result: R };

type RedWorkerTaskResult = {
  schemaVersion: 1;
  jobId: FeatureJobId;
  redAttemptId: AttemptId;
  workerId: WorkerId;
  artifacts: ArtifactRef[];
} & (
  | { kind: "red_work_completed"; result: ChildResultRef }
  | { kind: "worker_failed"; failure: Failure }
  | { kind: "worker_aborted" }
);

type WorkerTaskResult = {
  schemaVersion: 1;
  jobId: FeatureJobId;
  greenAttemptId: AttemptId;
  workerId: WorkerId;
  artifacts: ArtifactRef[];
} & (
  | { kind: "worker_claim"; claim: ClaimRef; capturedCommit: GitOid }
  | { kind: "worker_failed"; failure: Failure }
  | { kind: "worker_aborted" }
);

type SpecialistTaskResult = {
  schemaVersion: 1;
  jobId: FeatureJobId;
  parentAttemptId: AttemptId;
  requestDigest: Sha256;
  artifacts: ArtifactRef[];
} & (
  | { kind: "specialist_report"; report: JsonObject }
  | { kind: "specialist_failed"; failure: Failure }
  | { kind: "specialist_aborted" }
);

interface CommandReceiverResult {
  schemaVersion: 1;
  jobId: FeatureJobId;
  expectedSnapshotRevision: number;
  operationId: OperationId;
}
```

RED worker, GREEN worker, and specialist tasks use `AgentWorkCheckpoint<RedWorkerTaskResult>`, `AgentWorkCheckpoint<WorkerTaskResult>`, and `AgentWorkCheckpoint<SpecialistTaskResult>` respectively. Their worker/specialist joins use `allSettled`; model waits use §8.3. A RED stage admits at most one RED worker and no concurrent/replacement RED writer in the same attempt. The worker's `spec_change_draft` and `ChildResultRef` are defined by accepted Plan 03; trusted stage/host code captures/validates the actual spec and constructs `SpecRevisionRef`, so the worker cannot self-issue that identity or approval. `worker_failed`/`specialist_failed` are completed structured results; inability to produce a trustworthy result uses Pi `failed`, while a task-contract throw is `faulted`. GREEN worker claims bind the captured commit and GREEN attempt; specialist reports bind the parent attempt and request digest. No worker/specialist has approval, proof, promotion, or domain-write capability. Every RED retry creates a fresh RED attempt/task and fresh RED worker task.

The command receiver starts at `{ phase: "wait" }`, commits a signal sleep whose next checkpoint is `{ phase: "settle" }`, then reads the signal once and completes with `CommandReceiverResult`. Its checkpoint union is exactly those two phase objects. The root re-reads and authorizes the persisted command. If the stage finishes first, the root aborts the receiver; a command record remains durable and may be reconciled, but cannot apply to a later snapshot revision.

Abort contracts are explicit: the root's forced abort handler performs dead-drain cancellation finalization or faults without releasing the slot; a stage stops admitting effects, reconciles/fences its operations, and returns `aborted` with `attempt_aborted` only when safe; workers/specialists return `aborted` with their corresponding result and never write domain state; a command receiver simply returns `aborted` with no result. Any abort handler that cannot establish safe effect disposition throws/faults rather than fabricating clean drainage.

## 7. Domain/runtime mapping and transition table

| Domain state | Root workflow/Pi state | Active children and waits | Exit event |
|---|---|---|---|
| `red_active` | Running or waiting | RED attempt + command receiver, `any`. | RED `red_submitted` → `red_approval_pending`; pause/cancel; recoverable failure → `needs_human`. |
| `red_approval_pending` | Sleeping | No stage attempt; root sleeps on exact RED decision + operator keys. | Exact approval → `green_active`; exact rejection → fresh RED attempt and `red_active`; pause/cancel. |
| `green_active` | Running or waiting | GREEN attempt, workers/specialists below it, command receiver. | Valid handoff → `integrating`; pause/cancel; failure → `needs_human`. |
| `integrating` | Running or waiting | Host-only integration attempt + receiver. | Exact candidate → `proving`; pause/cancel; failure → `needs_human`. |
| `proving` | Running or waiting | Host-only PROVE attempt + receiver. | `proved` verdict + exact proof → `proved`; failed/inconclusive verdict or infrastructure failure → `needs_human`. |
| `proved` | Sleeping | No active stage; root sleeps on operator key; slot retained. | Exact authenticated promotion approval starts promotion; pause/cancel. |
| `promoting` | Running or waiting | Host-only promotion attempt + receiver. | Exact CAS success → `promoted`; failure/uncertainty → `needs_human` or `cancelling`; never retry blindly. |
| `needs_human` | Sleeping | No active stage after failure settlement; root sleeps on operator key; origin/reason retained; slot retained. | Defined authenticated retry/recovery, pause, or cancel. No arbitrary resume/state edit. |
| `paused` | Running during drain, then sleeping | Old attempt is aborted and drained before the idle sleep; `pausedFrom` retained; slot retained. | Authenticated resume returns to `pausedFrom`; interrupted executing stages get a fresh attempt. |
| `cancelling` | Running/draining or abort-marked | Owned subtree is aborted bottom-up; no new effects accepted; slot retained. | Only after drainage and effect fencing/recovery → `cancelled`. Unresolved safety leaves nonterminal `cancelling` for recovery. |
| `promoted` | Root `completed` | No active grants/work; slot cleared after drain. | Terminal. |
| `cancelled` | Root `aborted` on the normal path; recovered dead roots retain `faulted`/`orphaned`. | No active grants/work; slot cleared after drain. | Terminal. |
| `failed` | Root `failed` on the normal path; recovered dead roots retain `faulted`/`orphaned`. | No active grants/work; slot cleared after drain. | Terminal; inspection/export/cleanup only. |

Additional legal/exceptional combinations:

- `green_active` + root `waiting` + workers `running` is normal; root `sleeping` is not used for child joins.
- `red_approval_pending`, `proved`, `needs_human`, and drained `paused` + root `sleeping` are normal and require no running process.
- A PROVE task `completed` with `verdict: "failed"` leads to `needs_human`; it is not a Pi infrastructure failure.
- A stage `failed` can lead to root `needs_human` + root `sleeping`; child failure and root runtime health remain distinct.
- Root `faulted`/`orphaned` + any prior nonterminal domain state is possible. It surfaces `runtimeHealth: "faulted" | "orphaned"`, retains the slot, and permits only dead-root recovery, not automatic domain rewrite.
- After authenticated dead-root finalization, domain `cancelled`/`failed` + root `faulted`/`orphaned` is a valid recovered historical combination. A `recovery_action` audit entry is mandatory; Pi's outcome is not rewritten and the original runtime fault remains visible.
- Root `completing` is live. Its held outcome is not yet a terminal receipt and `waitForTask()` has not resolved.
- Main runtime state has no bearing on FeatureJob runtime or domain state.

## 8. Effects, idempotency, and model-submission settlement

### 8.1 Operation record

```ts
interface OperationRecord {
  schemaVersion: 1;
  projectId: ProjectId;
  operationId: OperationId;
  kind: "integration" | "prove" | "promotion" | "sandbox" | "hook" | "artifact";
  jobId: FeatureJobId;
  owner: StageAttemptRef;
  requestFingerprint: Sha256;
  state: "prepared" | "unknown" | "committed" | "failed";
  resultRefs?: JsonObject;
  failure?: Failure;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}
```

The actual set of effect kinds can be extended only with the later session that owns that effect. Session 02 fakes implement the pattern without performing real effects.

### 8.2 Effect protocol

1. In the owning stage, obtain the operation ID with `runtime.memo("effect:<logical-effect>", candidateOperationId)`. First-writer-wins makes every rerun of that attempt use the same ID.
2. Commit `OperationRecord(state = "prepared")`, the request fingerprint, exact owner fence, and checkpoint `execute_host_effect` **before** calling the port.
3. Check `runtime.signal`; call the strict effect port with `operationId`, exact input identities, and the owner fence. The port must support `reconcile(operationId)` for every non-read-only effect.
4. On a definite result, commit `committed`/`failed`, immutable result references, and the next checkpoint. On an uncertain result, commit `unknown` and fail the stage safely; never blind-repeat the external call.
5. After a crash between effect and result commit, the rerun finds the existing operation and calls `reconcile(operationId)`. It adopts a result only if request fingerprint and owner identities match.
6. A deliberate new attempt normally receives new effect IDs. If operator recovery is specifically reconciling the same logical effect, the root passes `reconcileOperationId`; the new attempt must reuse that operation record and cannot silently turn it into a different request.
7. Old-attempt results remain audit evidence but cannot satisfy the root's current `activeAttempt`. New publications require an exact active fence. Reconciliation of an already-started old effect is allowed only to finish/fence that operation, not to authorize a new domain transition.

Task memos disappear at terminal, so the session operation record—not the memo—is the long-term idempotency history.

### 8.3 Task-owned conversation parking

For each model-using stage/worker/specialist:

1. Create the task and its task-owned conversation in the owner's commit. Record the conversation ID in the attempt link where applicable.
2. In `submit_model`, call `conversation.submit()` with a stable `requestId = espec:<jobId>:<attemptId>:<role>:<sequence>` and `notify = { taskId: owningTaskId, key: submissionKey }`.
3. Commit `sleeping` on `SubmissionSettled.key(submissionKey)` with checkpoint `settle_model`. The phase returns; no invocation remains held during the model run.
4. If the process crashes after submission but before the sleep, reopening reruns `submit_model`. The same conversation/request ID returns the existing submission. An early settlement signal is retained and wakes the later sleep immediately.
5. On wake, require `task.state.wake.reason === "signal"`, read `SubmissionSettled`, and validate conversation ID, request ID, owning task, and attempt key. `done` supplies an answer entry to validate against the structured output contract; `unanswered` is not success.
6. Persist the structured result/reference and advance the checkpoint. Transcript prose and summaries never become authoritative claims, approvals, or proof.

`submissionKey = submission:<jobId>:<stageId>:<attemptId>:<conversationId>:<requestId>` is unique per admitted submission. Retry uses a new attempt/task/key, so a late provider result can settle only the old conversation and old task signal mailbox.

## 9. Signals and authenticated command ordering

### 9.1 Signal definitions and keys

All signal payloads are small references plus exact identities. Full records live in session documents.

| Signal | Version 1 payload | Single-use key derivation | Receiver/wait |
|---|---|---|---|
| `espec.plan-decision` | `{ schemaVersion, decisionId, operationId, plan: PlanRevisionRef }` | `plan:<planId>:<revision>:<digest>` | Optional planning-wait task only. Never a FeatureJob start/admission trigger. |
| `espec.red-decision` | `{ schemaVersion, decisionId, operationId, jobId, stage: StageRef, spec: SpecRevisionRef }` | `red:<jobId>:<stageId>:<spec.digest>` | Root while that exact spec is pending. Rejection/rework uses a new spec/key. |
| `espec.operator-command` | `{ schemaVersion, operationId, jobId, expectedSnapshotRevision }` | `operator:<jobId>:<expectedSnapshotRevision>` | Root while idle, or its current command receiver while a stage is active. Every transition changes the revision/key. |
| Built-in `SubmissionSettled` | Pi-owned settled submission record | §8.3 attempt/conversation/request key | Owning stage/worker/specialist task. |

There is no MVP admission signal. Plan approval and start remain separate operations. If no planning-wait task exists, plan decision persistence succeeds without any signal; start reads the authoritative decision record.

### 9.2 Decision/command transaction

For plan, RED, promotion, pause, resume, retry, and cancellation:

1. Authenticate and authorize the local OS actor outside Pi. Agents receive no tool capable of invoking these host functions or `harness.signal`.
2. In one host `harness.commit`/`jobs.commit`, read the decision/command operation record and return an existing result if the fingerprint matches. Reject conflicting reuse.
3. Read the current plan/application snapshot and compare the **entire exact subject**, expected snapshot revision, candidate/proof/spec identity, and active attempt as applicable. Stale subjects fail without rebinding. For a job-scoped decision/command, require `activeJob.pendingOperation` to be absent; if another operation is pending, return `COMMAND_PENDING` without queuing. Install `pendingOperation = { operationId, expectedSnapshotRevision }` with the new operation.
4. Write the immutable decision or command request and its idempotency record. For a command, record expected revision and allowed action; for a decision, record actor/rationale/time. Plan decisions also replace the current `PlanLifecycleDoc` atomically; they do not use a job gate and never start a job.
5. Determine the current receiver from the root record: root ID for idle sleeps, or `commandReceiverTaskId` from `settle_stage` for active work. A job operation is accepted only when a compatible parked checkpoint/receiver is already committed; if the root is between checkpoints, roll back the new operation with retryable `COMMAND_NOT_RECEIVABLE` rather than installing a gate with no receiver. Plan decisions need no job receiver. Call `tx.signal(...)` before the first table write. Document writes may occur before it.
6. Append the audit entry and commit the operation receipt/delivery result together. `delivered` means durably accepted, not consumed. `duplicate` is an idempotent delivery outcome. `closed`/`not_found` does not erase a valid authoritative decision; recovery redelivers only if the subject is still current. `invalid` is a defect and fails the commit. The root completes the operation and clears `pendingOperation` in its transition commit, including when a stage outcome makes the pending operation stale.

Because record, signal, and audit share one atomic commit, there is no ordinary decision-without-signal crash window. Recovery still handles a receiver that closed or an older persisted implementation. The root never trusts a signal without reading its referenced record and comparing the current subject/revision.

Early signals cannot approve a different subject: keys bind plan revision/digest, RED spec digest, or application revision. Attempt-scoped submission keys bind the old task. Consumed keys are never reused. The pending-operation gate prevents two different job operations from settling the same snapshot revision. A RED subject accepts one decision; rework requires a new spec/key. A rejected promotion may later be approved for the same exact candidate/proof only after the rejection has been settled and the root revision/operator key has advanced. Replayed operation IDs return their original receipt and cannot mint a new decision, command, job, or attempt.

## 10. Pause, resume, cancellation, retry, and late effects

### 10.1 Pause and resume

Pi has no pause primitive, and a root in `waiting` cannot also listen for a signal. Normal active-stage pause therefore uses the command receiver:

```text
operator → authenticated command commit → command receiver signal
         → root wakes (any) → validate expected revision
         → domain paused(pausedFrom), stop accepting new effects
         → runtime.abortOwned(activeStage) [bottom-up]
         → clear interrupted activeAttempt
         → root sleeps on a new operator key
```

A crash before/during `abortOwned` resumes `finish_pause` and repeats the idempotent abort/drain. Resume signalled early is retained but cannot produce an idle paused state before drainage. Pause of an idle approval/proved/needs-human state needs no stage abort.

Authenticated resume validates `pausedFrom` and:

- returns to `red_approval_pending` with the same pending spec if that was the origin;
- returns to `proved` with the same exact candidate/proof if that was the origin;
- returns to `needs_human` with its origin/reason if that was the origin;
- creates a fresh `AttemptId`, attempt number, and child `TaskId` when `pausedFrom` is an executing state. It never resumes the aborted attempt or reuses its signal keys.

If effect uncertainty prevents safe drainage, the root records `needs_human`/`cancelling` as appropriate rather than claiming a clean pause. Resume cannot erase an unresolved operation.

### 10.2 Cancellation

Normal cancellation follows the same wake path but commits `cancelling(cancellingFrom)` before draining. It rejects new side-effect admissions, aborts the active stage subtree bottom-up, reconciles or fences in-flight operations, clears active grants, and only then commits domain `cancelled`, clears the slot, and commits root `aborted`.

A forced `harness.abortTask(rootTaskId)` is restricted to trusted recovery. Pi drains ordinary owned work before the root abort handler. The abort handler performs the same terminal invariant checks; it must not report `cancelled` while an effect remains unknown. A crash in cancellation leaves `cancelling` and the active slot for startup recovery.

Stopping unneeded sandboxes belongs to terminal effect cleanup in session 04. Workspaces, commits, logs, artifacts, task records, documents, and audit entries remain.

### 10.3 Operator retry

Retry requires an authenticated command bound to `jobId`, current snapshot revision, logical `StageRef`, failed/interrupted `AttemptId`, and selected defined recovery action.

- `needs_human` validates the action against `needsHumanFrom`; `paused` uses resume, not free-form retry.
- The logical `StageRef` is stable. A new attempt increments `attemptNumber`, mints a new `AttemptId` and Pi `TaskId`, and creates a new immutable `StageAttemptRecord`.
- The root writes the new `activeAttempt` and launches the child in one commit. Old attempt tasks/outcomes remain queryable.
- RED rejection similarly creates a fresh RED attempt; it must submit a new spec revision and use a new RED signal key.
- Failed/inconclusive PROVE never automatically creates GREEN work. An operator may retry only a defined recovery transition with the exact candidate; candidate reconstruction/re-proof policy is finalized in session 09.
- Terminal `failed`, `cancelled`, and `promoted` cannot retry/resume. A faulted/orphaned root cannot be replaced under the same immutable metadata; §11 defines terminal recovery only.

### 10.4 Late completion fencing

Every host effect request and evidence submission carries the exact attempt tuple and `operationId`. The trusted host compares it with `activeAttempt` before admitting new evidence or starting a new effect. The root snapshot revision additionally fences operator commands.

- Late model/provider output may mutate only Pi's old conversation/submission records. It cannot wake a new attempt or create a claim/proof without host validation.
- Late worker claims bind GREEN `AttemptId` and `WorkerId`; a superseded attempt's claim is retained only as rejected/audit evidence.
- Late side effects use their original operation record for reconciliation. Their results cannot be adopted by a new attempt unless that attempt explicitly reconciles the identical operation and all subject identities match.
- Promotion remains exact-candidate/proof fast-forward CAS. Attempt fencing never replaces Git CAS or proof validation.
- Terminal cancelled/failed states have no active attempt, so every late stage publication fails closed.

## 11. Startup, faults, and dead-root recovery

### 11.1 Ordered startup/reconciliation

1. **Single writer and registry:** acquire the service's single-writer ownership, install all built-in/application task, document, entry, and signal definitions and migrations, configure the same clock, models, timers, `env`, and `onReport`, then open the Harness with scheduling paused. Do not use a read-write viewer beside the writer.
2. **Validate control before admissions:** read project control, jobs conversation, active metadata/application/root links, and start-operation receipts. Scan all root task records and immutable attempt links for invariant consistency. Any missing/ambiguous link fails start closed with a recovery diagnostic; it never implies idle.
3. **Resolve registry blocks:** inspect `missing_task`, `task_too_old`, and `migration_failed`. Install the correct pinned definition/migration before `resume()`. Do not mark affected domains failed merely because code is unavailable.
4. **Reconcile unknown operations:** using strict ports, reconcile every `prepared`/`unknown` operation by its stable `operationId` and request fingerprint before enabling effectful task execution. If reconciliation is unavailable or inconclusive, keep the host in recovery mode and the project slot held.
5. **Reconcile cancellation/terminal drainage:** for `cancelling`, continue the owned abort/drain. For a domain-terminal root with a retained pointer, clear the pointer only after the root is terminal, ordinary owned work is gone, and no unknown operation remains.
6. **Re-deliver current decisions/commands:** for a still-current persisted subject/revision whose receiver closed or whose delivery was not recorded, signal the current receiver with the same key/reference. `duplicate` is harmless; stale subjects are not rebound. A pending operation made stale by an already-committed stage transition is completed as rejected and its gate cleared; two pending operations for one active job are an invariant failure, never an implicit queue.
7. **Classify root health:** live blocked roots wait for definitions; faulted/orphaned roots with nonterminal application state retain that state and slot. No automatic `needs_human`, `failed`, or `cancelled` rewrite is inferred from runtime status. A previously finalized dead root instead requires its terminal application state and matching recovery audit.
8. **Enable service and resume:** attach projections/watchers, arm wakeups, enable mutations, then call `harness.resume()`. Open recovery changes `running` tasks to `pending`; model crashes/retries remain Pi-owned.

`onReport` records redacted health and schedules host recovery work through the host's serialized control path. The callback does not synchronously mutate domain state. A `storage_failed` report closes the Harness: reject further mutations, reopen storage, and rerun this sequence with the same operation/request IDs. SQLite's newest commit can be lost on host/power failure, so every external effect remains reconcilable even after an apparently successful response.

### 11.2 Fault and recovery policy

| Condition | Domain/slot | Allowed action |
|---|---|---|
| Live root blocked by missing definition | Unchanged; slot held. | Install compatible definition/migration, then resume. |
| Stage `failed` with safe `Failure` | Root transitions to defined `needs_human`; slot held. | Authenticated defined retry/recovery or cancel. |
| Root `faulted` or `orphaned` | Last application snapshot remains; slot held; runtime health is terminal unhealthy. | Authenticated dead-root cancellation or unrecoverable failure finalization. No automatic resume/retry/new root. |
| Root `completing` | Display held runtime outcome; do not treat as terminal history. | Wait for ordinary owned work; reconcile if stuck/faulted. |
| Operation `unknown` | Originating nonterminal domain/slot retained. | Reconcile by operation ID; never blind repeat. |
| Storage failure | Last committed documents/tasks remain authority. | Close/reopen and full reconciliation. |
| Inconsistent metadata/application/control links | Start fails closed. | Trusted invariant repair based on immutable records; no fabricated idle state. |

Because a dead root cannot execute its own transition function, the trusted host exposes only two recovery transitions through the **same root-workflow transition module**: any nonterminal dead-root state → `cancelling`/`cancelled`, or → `failed` for an unrecoverable root invariant. The recovery function first proves the root is `faulted`/`orphaned`, drains remaining owned work, resolves unknown effects, writes application + command/audit records atomically, and clears the slot. It cannot select `proved`, `promoted`, a new stage, a new root task, or an arbitrary resume. This is dead-root finalization by the root workflow's recovery path, not a second live-state writer.

## 12. Queries and projections

### 12.1 Live detail

- Subscribe to `harness.watchTaskGraph(ctx)` for live Pi runtime facts, including `completing`, owner edges, background/abort flags, and owned conversations.
- Watch the root application and project-control documents for domain/admission changes. Read immutable metadata, plan, config, and current decision/proof references by key.
- For one job, resolve `metadata.rootTaskId`, `getTask(rootTaskId)`, and the application document. Page `scanTasks` for application task kinds in the jobs conversation, validate inputs, and filter by `input.jobId` and `owner` relationships because `TaskQuery` has no owner/project filter.
- Join immutable `StageAttemptRecord`s by `stageId:attemptNumber`; live records supply checkpoint runtime details, while terminal records supply input/outcome. Use `scanConversations({ ownerTaskId })` or graph conversation edges for task-owned transcripts.
- Compose an ephemeral `FeatureJobView` containing `domainState`, `snapshotRevision`, `runtimeState`, `runtimeOutcome`, `runtimeHealth`, stage attempts, and evidence references. Do not persist this view.

An in-memory subscription projection is allowed for fan-out and diffing, but it is disposable, rebuildable, and never consulted by start or domain transitions.

### 12.2 Catalog and terminal history

Page `scanTasks({ kind: "espec.feature-job", order: "descending" }, limit, cursor)` and join each root's immutable metadata and session application document. The one-Harness-per-project boundary supplies project scoping; defensive input validation still checks `projectId`.

- Normal domain-terminal history comes from the application document plus the matching root outcome: `promoted/completed`, `cancelled/aborted`, or `failed/failed`.
- Recovered dead-root history instead combines terminal domain `cancelled`/`failed`, the unchanged root `faulted`/`orphaned` outcome, and a matching authenticated `recovery_action` audit entry. It remains visibly a recovered runtime fault.
- A root terminal `faulted`/`orphaned` with a nonterminal application snapshot is listed as **unhealthy active/recovery-required**, not as completed domain history.
- `completing` roots come only from the live graph/task records and are not in terminal history.
- Child history uses the same paginated task scans and immutable stage links; task documents are not expected to exist.

No persistent derived catalog is justified for one project. If later display/search requirements need one, it may contain only reproducible display metadata and explicit rebuild cursors, never domain/runtime authority or admission logic. That is not part of MVP.

## 13. Required crash/cancel sequences

### 13.1 Decision before and after sleep

```text
before sleep: decision + signal commit → root later commits matching sleep → immediate wake
at sleep:     root sleeping → decision + signal commit → wake → re-read exact decision
replay:       same operation/decision → same receipt/duplicate; no new transition
stale:        different spec/candidate/revision → reject; never rebind key or record
```

### 13.2 Restart mid-model-run

```text
stage submits requestId + notify → model running → host closes/crashes
→ reopen without a new business attempt → Pi recovers/retries generation
→ submission settles done/unanswered → SubmissionSettled wakes stage sleep
→ stage validates old conversation/request/attempt and advances once
```

### 13.3 Effect versus operation commit

```text
prepared commit → external effect → crash before committed/unknown commit
→ reopen → same attempt/operationId → reconcile exact request
→ committed result + stage transition, or unresolved needs_human/cancelling
```

### 13.4 Cancellation versus late completion

```text
cancel command → cancelling (new effects denied) → bottom-up abort/drain
→ old provider/effect completes → old operation/conversation only; active-fence check fails
→ reconcile/fence all old effects → cancelled + slot release + root aborted
```

### 13.5 Dead root

```text
root phase throws/restart limit → Pi faulted/orphaned without checkpoint
→ application document still says prior nonterminal state; activeJob remains
→ view shows runtime unhealthy; start returns PROJECT_BUSY
→ authenticated dead-root recovery drains/fences → cancelled or failed + audit + slot release
```

### 13.6 Immutable evidence, target CAS, and cleanup windows

| Window | Required recovery |
|---|---|
| Candidate record/Git object written, before integration outcome or root `proving` transition | Reconcile the integration `operationId`, validate commit/tree/parents and approved inputs, then commit the same stage result. A worker claim alone cannot reconstruct or authorize the candidate. |
| Host proof written, before PROVE outcome or root `proved` transition | Reconcile the PROVE operation and validate exact candidate/spec/config/approval/proof digest. Reuse the immutable proof only for that subject; failed/inconclusive evidence still leads to `needs_human`. |
| Target CAS succeeded, before promotion operation/stage/root commit | Inspect the actual target and require the exact proved commit and expected base/CAS identity before recording success. Any other target value requires the defined `needs_human` recovery, never blind repeat or promotion of another commit. Real behavior is specified/tested in session 09. |
| Cleanup requested while capture/export is incomplete | Refuse destructive cleanup. Session 02 only stops/fences fake terminal effects; real sandbox stopping and preservation/export checks remain in sessions 04–06 and 10–11. Workspaces, commits, logs, artifacts, and audit history are never implicitly deleted. |

## 14. Implementation phases

### Phase 02.1 — Pinned registry/storage harness and Pi contract tests

**Objective:** Prove the exact installed 1.7.0 behaviors on which this design relies.

**Dependencies:** Approved Plan 02 and Phase 01.1 workspace tooling.

**Modules/files:** `packages/durable/src/{registry,pi-ids,open,testing}.ts`, `packages/durable/test/pi-contract/`, temporary SQLite fixtures, fake clock/models/ports.

**Steps:**

1. Register versioned empty/fake tasks, docs, entries, and signals; open memory and temporary SQLite storage without starting scheduling.
2. Implement and test the sole `PiIdCodec` boundary.
3. Write pinned contract tests for background ownership, ownerless conversations, child-background rejection, Main abort/reset isolation, direct/owned abort, and `abandonOnRestart` absence. Verify that `TaskRecord` exposes no general generation fence and that a built-in model generation attempt cannot be used as `StageAttemptRef` identity.
4. Prove task terminal records retain input/outcome but not checkpoint; task documents retire; session documents survive; `scanTasks` sees terminal records and `watchTaskGraph` does not.
5. Prove early signals, duplicate/closed/not_found results, consumed-key rejection, `tx.signal` read-after-write ordering, memo first-writer-wins, waiting `any/allSettled`, and live `completing`.
6. Prove close/reopen recovery, fake model retry, missing-definition blocking, migration failure, `onReport`, and storage-failure closure with fault injection.

**Acceptance:** Every fact in §2 has an executable pinned test; no production workflow is needed to run them.

**Non-goals:** Real stages, provider credentials, sandbox/Git/hook calls, service transport.

### Phase 02.2 — Typed persistence, decisions, and atomic transaction helpers

**Objective:** Implement §§4–5 and §9 with strict schemas and idempotent host helpers.

**Dependencies:** Phase 02.1 and Plan 01 shared domain contracts, including approved A02-1.

**Modules/files:** `packages/durable/src/{documents,entries,signals,operations,start,decisions,commands}.ts`, compatibility fixtures/tests.

**Steps:**

1. Define all session/task document families, audit entries, and signal schemas with strict versioning and migration fixtures.
2. Implement project/jobs-conversation initialization and config/plan/decision reads through `tx` only.
3. Implement atomic start/replay/busy/fingerprint behavior and immutable metadata/application/stage-link writers.
4. Implement exact-subject decision + `tx.signal` + audit commits and operation-scoped command receipts.
5. Test concurrent starts, unknown commit outcomes, busy approved-plan preservation, current-plan superseding rejection, stale subjects, competing pending operations, non-receivable commands, early/duplicate/closed signals, and immutable-history retention.

**Acceptance:** Two racing starts cannot create two roots; the same operation cannot create two jobs across reopen; no queue/admission records exist; task-scoped historical data is absent.

### Phase 02.3 — Background FeatureJob and fake stage lifecycle

**Objective:** Execute the root checkpoint union with one strict fake stage and durable domain snapshots.

**Dependencies:** Phase 02.2.

**Modules/files:** `packages/durable/src/tasks/{feature-job,stage,command-receiver}.ts`, `fake-stage-port.ts`, lifecycle tests.

**Steps:**

1. Implement start/launch/wait/settle/finalize and root-owned snapshot revision checks.
2. Add fake RED submission/approval and a fake completed gate verdict, including failed verdict versus infrastructure failure.
3. Implement ordinary stage/receiver drainage, terminal outcomes, audit transitions, and active-slot release.
4. Test Main abort/reset, ownerless jobs conversation behavior, close/reopen in every root checkpoint, root `completing`, faulted/orphaned snapshot retention, and terminal history.

**Acceptance:** The fake job survives Main lifecycle and host reopen; no status synchronizer exists; failed gate verdict is `completed.result`; dead roots retain domain/slot until explicit recovery.

### Phase 02.4 — Conversation parking with `SubmissionSettled`

**Objective:** Add fake-model stage/worker/specialist conversations without holding task invocations.

**Dependencies:** Phase 02.3.

**Modules/files:** `conversation-runner.ts`, worker/specialist task definitions, controllable fake model and structured-output fakes.

**Steps:**

1. Implement task-owned conversation creation, request IDs, notify keys, sleep/wake validation, and structured result persistence.
2. Add at most one fake RED worker under a RED attempt (A03-1), parallel fake GREEN workers, and optional specialist children under the corresponding stages.
3. Inject crashes after conversation creation, after submit before sleep, during model request, after answer before stage commit, and during retry.
4. Verify old submissions cannot wake/authorize a new attempt and transcripts cannot become proof.

**Acceptance:** At most one RED worker exists per RED attempt and cannot create approval/spec identity; at least two GREEN workers run concurrently inside one job; all parking survives restart; duplicate request IDs create no duplicate submission; unanswered/malformed output never succeeds.

### Phase 02.5 — Cancellation, retry, recovery, and effect crash windows

**Objective:** Implement §§8, 10, and 11 using controllable fake effect ports.

**Dependencies:** Phase 02.4.

**Modules/files:** `effect-operations.ts`, `pause-cancel-retry.ts`, `recovery.ts`, fake idempotent/reconcilable effect port.

**Steps:**

1. Implement memo/operation prepare-effect-commit/reconcile behavior and request fingerprint checks.
2. Implement command-receiver pause/cancel, bottom-up drainage, resume/new-attempt behavior, and exact retry commands.
3. Implement startup registry/control/operation/decision/cancellation reconciliation and narrow dead-root finalization.
4. Inject every crash window in §13, late model/provider completion, stale task/attempt evidence, unknown effects, missing definitions, and storage failures.

**Acceptance:** No blind external repeat; no late effect crosses the active fence; cancelled/paused claims require drainage; faulted roots never silently release the slot; retry always creates fresh attempt/task IDs.

### Phase 02.6 — Query and ephemeral projection helpers

**Objective:** Provide live detail and complete per-job/terminal reconstruction without a second state store.

**Dependencies:** Phase 02.5.

**Modules/files:** `queries/{live-graph,job-detail,history,view}.ts`, pagination/projection tests.

**Steps:**

1. Compose graph/document watches into ephemeral views with explicit runtime-health mapping.
2. Implement per-job scans/filtering, stage-attempt joins, and conversation linkage.
3. Implement cursor-stable root history and distinguish promoted/cancelled/failed from faulted/orphaned active recovery.
4. Rebuild the in-memory projection after reopen and compare it with raw records; verify no query helper writes or participates in admission.

**Acceptance:** Live `completing` is visible, terminal tasks are absent from graph but present in history, dead-root domain state survives, and deleting/rebuilding the projection changes no decision or start result.

## 15. Acceptance traceability and completion boundary

### 15.1 Planning invariants

| Invariant | Session 02 enforcement |
|---|---|
| Pi owns workflow | Versioned Pi tasks/waits/signals/documents are the execution mechanism; no second queue or scheduler. |
| Serial MVP | Atomic active-slot start and idempotent receipts; busy never queues. Post-MVP admission remains absent. |
| Root/domain authority | One root-owned application document with revision-checked root transitions; Pi runtime remains separate. |
| Client lifecycle | Dedicated ownerless jobs conversation + background root survives Main abort/reset and TUI disconnect. |
| Human authority | Authenticated immutable exact-subject records precede/accompany atomic signal delivery; agents have no approval capability. |
| Claims versus proof | Worker/stage outcomes are evidence; only exact host proof permits `proved`. |
| Replay-safe effects | Stable operation IDs, request fingerprints, reconciliation, and fresh attempt/task fences. |
| Recovery/history | Session snapshot survives checkpoint retirement/faults; `scanTasks` reconstructs history; `completing` remains live. |
| Context is not authority | Conversations carry model work only; submissions produce validated references/results. |

### 15.2 Sketch criteria

- Criteria 1–2 receive concrete root/metadata/start/history mappings and fake restart tests.
- Criteria 3–8 receive exact stage/attempt/spec/claim/approval linkage; business workflows and physical isolation remain in their assigned sessions.
- Criteria 9–10 and 26 receive task/result boundaries only; real Git, proof, and CAS remain in sessions 06/09.
- Criterion 11 receives operation/reconciliation patterns; real hook execution remains session 06.
- Criteria 12–18 receive durable conversation/task boundaries; Main policy and real agent behavior remain sessions 03–05/10–11.
- **Criteria 19 and 21–23, plus enforceable cross-job claims in criterion 20, remain post-MVP.** No admission/reservation/waiting-job design is reclassified as MVP.
- Criterion 24 remains satisfied by serial jobs and isolated worker task ownership; physical workspace design remains session 05.
- Criterion 25 remains MVP through concurrent GREEN worker children.
- Criteria 27–30 receive query/command authority boundaries; transport and TUI remain sessions 10–11.
- Criteria 31–32 receive terminal drainage/fencing rules; real sandbox/provider cleanup remains later work.

### 15.3 Session 02 completion check

This plan and A02-1 are accepted. It provides:

- Verified installed-Pi ownership/background/abort, transaction, checkpoint/outcome, document, signal, memo, recovery, and scan semantics.
- An atomic, replay-safe serial start with no snapshot-without-root ambiguity and no queue.
- Exact versioned root/stage/worker/specialist/control inputs, checkpoints, results, documents, entries, and signal keys.
- A durable domain snapshot across root fault/orphan/terminal history without a live-status mirror.
- Fresh attempt/task fencing, prompt pause/cancel during active waits, bottom-up drainage, late-effect recovery, and narrow dead-root finalization.
- Live and terminal queries without a persisted catalog.
- Six independently testable fake-based implementation phases and explicit real-runtime non-goals.

Approval of this plan does not approve real sandbox, Git, hook, transport, or visual behavior, and does not alter the deferred concurrent-FeatureJob/admission milestone.
