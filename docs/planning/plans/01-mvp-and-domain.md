# Plan 01 — MVP boundary and domain contracts

> **Status:** Accepted
> **Amendments:** A02-1 in [`02-durable-state-and-tasks.md`](02-durable-state-and-tasks.md) replaces the assumed general Pi generation fence with fresh attempt/task identity.
> **Session:** 01 — MVP boundary and domain contracts
> **Next:** [Handoff to session 02](../handoffs/01-to-02.md)
> **Sources:** `docs/SKETCH_DESIGN.md`, `docs/research/07-planning-handoff.md`, and the decisions recorded during session 01
> **Scope rule:** This plan establishes product and domain boundaries. It does not define concrete Pi Durable checkpoints, sandbox CLI calls, hook payloads, RPC, or visual design.

## 1. Agreed product boundary

### 1.1 MVP

The MVP is a local-first, single-project harness with:

1. One Pi Durable harness/storage instance and one long-lived host service per project. The service is the sole storage writer.
2. Disposable TUI clients connected over a Unix socket. Closing a TUI or tmux session cannot stop a job.
3. Any number of draft/approved FeaturePlans, but **at most one non-terminal FeatureJob per project**.
4. Explicit human plan approval followed by a separate start operation. Starting while another job is non-terminal fails with an inspectable project-busy conflict; it does not enqueue the plan.
5. RED, GREEN, trusted host integration, deterministic PROVE, and explicit human promotion.
6. At least two concurrent GREEN workers within the single FeatureJob, with isolated workspaces and one host integration lane.
7. Same-repo sparse-checkout specification isolation. Separate-package configuration is recognized but rejected as unsupported until implemented.
8. Fast-forward-only, compare-and-swap promotion of the exact proved Git commit.
9. `needs_human` after failed or inconclusive proof. There is no automatic GREEN rework.
10. Explicit authenticated operator actions for inspection, plan/RED decisions, start, pause/resume/cancel, stage retry, artifact export, promotion, and destructive cleanup.
11. Terminal sandbox stopping without automatic deletion of workspaces, commits, logs, artifacts, or audit history.
12. A dedicated fixture that demonstrates the complete serial workflow and all retained safety criteria before real-project adoption.

### 1.2 Explicit MVP non-goals

- Concurrent FeatureJobs, whether executing or durably queued for admission.
- Automatic admission, enforceable cross-job resource claims, reservations, and a conflict matrix.
- Automatic promotion, merge strategies that bypass fast-forward-only promotion, or deployment.
- Automatic GREEN rework after proof failure.
- Execution of the `separate_package` specification layout.
- Multi-project storage/services, distributed orchestration, remote approvals, or a web UI.
- A general workflow DSL, general-purpose queue, CI replacement, or project-specific business specifications.
- Rich diff review, a job-graph visualization editor, and one tmux session per FeatureJob.
- Routine deletion of terminal workspaces/artifacts or erasure of audit history.

### 1.3 Fixture-to-real-project boundary

The fixture must first demonstrate:

- Plan approval/start and durable RED approval across restart.
- GREEN isolation from protected specifications and credentials.
- At least two isolated GREEN workers and structured worker claims.
- Trusted integration of worker revisions into one immutable candidate.
- PROVE of the exact candidate and approved specification; no claim can become proof.
- Manual fast-forward-only promotion and rejection of target/candidate staleness.
- Main/service/TUI lifecycle behavior, including client disconnect and host restart.
- Recovery without duplicate external effects and cleanup without loss of unexported work or evidence.

Original sketch criteria 19 and 21–23, and the enforceable-resource-claim portion of criterion 20, are explicitly **post-MVP**. Criterion 25 remains in MVP through parallel workers within the one FeatureJob. Real-project integration starts only after the retained fixture criteria pass and the selected real project's specification layout is supported.

## 2. Decision log and ADRs

### ADR-01 — One service and one harness per project

**Decision:** A long-lived host service owns the only Pi Durable writer for one project. TUI/tmux clients are disposable.

**Rationale:** This directly preserves job lifecycle and prevents split-brain writers.

**Rejected:** TUI-owned harness with tmux as keepalive; multiple projects in one MVP harness; one harness per worker/job.

### ADR-02 — Serial FeatureJobs, parallel GREEN workers

**Decision:** Permit one non-terminal FeatureJob per project and no waiting-job queue. Retain parallel GREEN workers and host integration within that job. Defer the Admission Controller and concurrent FeatureJobs as one post-MVP increment.

**Rationale:** This removes cross-job scheduling, reservation recovery, and admission configuration without weakening intra-job parallelism, isolation, integration, or proof.

**Rejected:** Concurrent FeatureJobs without admission; a partial global reservation system; automatic durable queuing of approved plans.

**Consequence:** An approved plan remains approved if start is rejected because the project is busy. `Ready` describes an approved plan, not a queued FeatureJob.

### ADR-03 — Sparse same-repo MVP, separate package later

**Decision:** Model `same_repo_sparse` and `separate_package`; implement only the former in MVP and reject the latter explicitly.

**Rationale:** Sparse checkout is the smallest locally researched isolation mode. A discriminated configuration avoids ambiguous future migration, while an unsupported error prevents accidental fallback.

**Rejected:** Read-only mounts or SBX clone mode as hiding mechanisms; implementing both layouts before proving the serial core.

### ADR-04 — Manual fast-forward-only promotion

**Decision:** PROVE must succeed before a human explicitly promotes the exact candidate with Git ref compare-and-swap. Only fast-forward promotion is allowed.

**Rationale:** Human authorization and CAS make the final external side effect deliberate and revision-bound.

**Rejected:** Automatic promotion in MVP; promoting a different/rewritten commit; reusing proof after target advancement requires candidate reconstruction.

### ADR-05 — Harness IDs and content-bound revisions

**Decision:** Harness entities use branded `<prefix>_<lowercase ULID>` IDs. Pi/provider IDs remain opaque. Plans/configs/specs/approvals/proofs bind exact content identities; candidates use Git commit OIDs directly.

**Rationale:** Readable, sortable harness IDs coexist with immutable content addressing without replacing external identities.

**Rejected:** Parsing or replacing Pi/provider IDs; approving mutable plan names or branch heads; random candidate IDs that obscure the Git identity.

### ADR-06 — Root-task-owned domain state, not synchronized statuses

**Decision:** The root FeatureJob task owns one application snapshot containing `domainState`; Pi owns runtime task state/outcome. Immutable `FeatureJobMetadata` links `jobId` to `rootTaskId` and contains no live status. A non-persisted view composes both. Plan 02 clarifies that the root-owned application snapshot is session-scoped so it survives root termination/faults; it contains no mirrored runtime status.

**Rationale:** Runtime and business states serve different purposes and can legitimately differ. One root task applies domain transitions, so there is no bidirectional synchronization or duplicate mutable job document.

**Rejected:** A mutable `FeatureJobDoc` mirroring task status; overloading Pi task completion with proof success; deriving all semantics from undifferentiated task sleeps; event-sourcing infrastructure for MVP.

### ADR-07 — Strict versioned configuration snapshots

**Decision:** Strictly parse, explicitly migrate, validate, canonicalize, hash, and snapshot configuration before starting a job. Running jobs never reread the source file. Unknown fields and unsupported versions fail closed.

**Rationale:** This prevents mid-job policy drift and silent configuration typos.

**Rejected:** Hot reload; ignoring unknown fields; best-effort migrations; mutable tags/version ranges in immutable environment identities.

### ADR-08 — Distinct domain, failure, and verdict vocabulary

**Decision:** Domain state, Pi task state, check verdicts, proof verdicts, failure kinds, cancellation, and `needs_human` remain distinct.

**Rationale:** A completed gate can return a failed verdict; cancellation is not a test failure; `needs_human` is not proof.

**Rejected:** A single overloaded `status`; mapping skipped/timeout/missing output to success.

### ADR-09 — Mandatory authenticated human decisions

**Decision:** Plan approval, start, RED approval, `needs_human` resolution/retry, promotion, cancellation, and destructive cleanup require local OS-user-authenticated operator actions. High-impact actions require deliberate confirmation and all mutations are audited. Agents have no approval capability.

**Rejected:** Agent-authored approvals; unsigned mutable approval flags; automatic rework/promotion in MVP.

### 2.1 Handoff decisions answered

| Handoff item | Session 01 answer |
|---|---|
| D2 / open 3 | Service/TUI split is mandatory in MVP. |
| D4 / open 1 | Sparse same-repo is implemented; separate package is modeled and recognized but unsupported until its hardened implementation. |
| D5 / open 5 | Exact-candidate proof, manual promotion, fast-forward-only CAS. |
| D6 / open 4 | Cross-job admission is post-MVP because FeatureJobs are serial. Start is manual and never queues. |
| Open 7 | One harness/storage/service per project. |
| Open 8 | Local OS-user authentication, deliberate confirmation for high-impact actions, immutable audit decisions. |
| Open 9 | Failed/inconclusive proof enters `needs_human`; no automatic GREEN rework in MVP. |

## 3. Glossary

| Term | Canonical meaning |
|---|---|
| **Project** | One repository, target ref, harness service, and Pi Durable storage boundary. |
| **FeaturePlan** | An immutable, reviewable proposal revision. Its lifecycle decisions are separate records. |
| **FeatureJob** | The durable root workflow created by starting an approved plan. One non-terminal job is allowed per project in MVP. |
| **Root task** | The Pi Durable task that owns the FeatureJob application snapshot and domain transitions. |
| **Task** | A Pi-owned runtime execution record. Task completion is not a domain verdict. |
| **Stage** | A logical RED, GREEN, integration, PROVE, or promotion unit, stable across retries. |
| **Attempt** | One numbered execution of a stage with a fresh `AttemptId`. |
| **Model generation attempt** | Pi-internal model-request retry counter; diagnostic only, never a general task/stage fence. |
| **Conversation** | A Pi-owned agent transcript/context identity. Summaries are non-authoritative continuation aids. |
| **Worker** | An isolated GREEN implementation unit scoped to one GREEN attempt. |
| **Claim** | Immutable worker-reported evidence tied to source/checks/artifacts. Never proof. |
| **Candidate** | An immutable Git commit/tree/parents constructed by trusted host integration. |
| **Proof** | A host-validated, host-written immutable record binding the exact candidate and every proof input. |
| **Artifact** | Immutable content in the host artifact store, referenced by ID and digest. |
| **Workspace** | A harness-associated Git writable/readable scope. Git objects, not workspace paths, identify revisions. |
| **Sandbox** | A harness association with an SBX provider instance; the provider name remains a separate opaque value. |
| **Operation** | A host side-effect record keyed by a stable idempotency identity. |
| **ApprovalDecision** | An authenticated immutable decision bound to an exact subject identity/digest. |
| **NeedsHuman** | A non-terminal domain disposition requiring a deliberate operator resolution. |
| **Reservation** | A future cross-job admission grant. Defined for vocabulary compatibility; unused in MVP. |
| **Ready plan** | An approved plan eligible for manual start while the project is idle; not a queued job. |
| **Job catalog/view** | A derived query projection over Pi tasks and linked records, never a scheduler or second live-state store. |

## 4. Versioned domain contracts

### 4.1 Serialization and branded identities

- JSON and TypeScript properties use `camelCase`; enum values use `lower_snake_case`.
- Schema versions are positive integers starting at `1`.
- Timestamps are RFC 3339 UTC strings.
- Harness IDs match `^[a-z]+_[0-9a-hjkmnp-tv-z]{26}$` with an entity-specific prefix. No uppercase normalization or whitespace trimming is performed.
- Digests match `^sha256:[0-9a-f]{64}$`.
- Git OIDs are lowercase SHA-1/SHA-256 hexadecimal according to repository format.
- Pi task/conversation and provider identifiers are non-empty opaque strings; harness code does not parse their structure.
- `attemptNumber` starts at `1`; every retry receives a new `AttemptId`, increments the number, and creates a fresh Pi `TaskId`. The exact attempt/task tuple fences late effects. Pi 1.7.0 has no general task-generation fencing field.

```ts
declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

type ProjectId = Brand<string, "ProjectId">;       // prj_<ulid>
type PlanId = Brand<string, "PlanId">;             // pln_<ulid>
type FeatureJobId = Brand<string, "FeatureJobId">; // job_<ulid>
type StageId = Brand<string, "StageId">;           // stg_<ulid>
type AttemptId = Brand<string, "AttemptId">;       // att_<ulid>
type WorkerId = Brand<string, "WorkerId">;         // wrk_<ulid>
type ClaimId = Brand<string, "ClaimId">;           // clm_<ulid>
type DecisionId = Brand<string, "DecisionId">;     // dec_<ulid>
type ProofId = Brand<string, "ProofId">;           // prf_<ulid>
type ArtifactId = Brand<string, "ArtifactId">;     // art_<ulid>
type WorkspaceId = Brand<string, "WorkspaceId">;   // wsp_<ulid>
type SandboxId = Brand<string, "SandboxId">;       // sbx_<ulid>
type ReservationId = Brand<string, "ReservationId">; // rsv_<ulid>; post-MVP
type OperationId = Brand<string, "OperationId">;   // op_<ulid>

type TaskId = Brand<string, "PiTaskId">;             // Pi-owned opaque
type ConversationId = Brand<string, "PiConversationId">; // Pi-owned opaque
type GitOid = Brand<string, "GitOid">;
type Sha256 = Brand<string, "Sha256">;               // sha256:<64 hex>
type IsoDateTime = Brand<string, "IsoDateTime">;

type JsonValue = null | boolean | number | string | JsonValue[] | {
  [key: string]: JsonValue;
};
type JsonObject = { [key: string]: JsonValue };

interface ActorRef {
  kind: "local_os_user";
  username: string;
  uid?: string;
}

interface PlanRevisionRef {
  planId: PlanId;
  revision: number;
  digest: Sha256;
}

interface ConfigSnapshotRef {
  snapshotDigest: Sha256;
}

interface SpecRevisionRef {
  layout: "same_repo_sparse" | "separate_package";
  revision: string;       // Resolved immutable source revision/package identity.
  tree?: GitOid;
  digest: Sha256;         // Canonical approved specification content identity.
}

interface CandidateRef {
  projectId: ProjectId;
  commit: GitOid;
  tree: GitOid;
  parents: GitOid[];
  targetRef: string;
  targetBase: GitOid;
}

interface ProofRef {
  proofId: ProofId;
  digest: Sha256;
}
```

`ReservationId` is reserved for the post-MVP contract; no MVP reservation records or configuration are emitted.

### 4.2 Stages, attempts, and artifacts

```ts
type StageKind = "red" | "green" | "integration" | "prove" | "promotion";

interface StageRef {
  schemaVersion: 1;
  jobId: FeatureJobId;
  stageId: StageId;
  kind: StageKind;
}

interface StageAttemptRef {
  schemaVersion: 1;
  stage: StageRef;
  attemptId: AttemptId;
  attemptNumber: number;
  taskId: TaskId;             // Fresh Pi child task for every attempt.
}

interface ArtifactRef {
  schemaVersion: 1;
  artifactId: ArtifactId;
  storeKey: string;       // Artifact-store key, not an arbitrary host path or URL.
  digest: Sha256;
  mediaType: string;
  byteLength: number;
  createdAt: IsoDateTime;
}
```

A `StageRef` identifies the logical stage; a `StageAttemptRef` identifies one execution and fences its late side effects. Worker claims bind a `WorkerId`, GREEN `AttemptId`, captured commit, checks, and artifacts; the detailed claim schema belongs to sessions 06–07.

### 4.3 Failure and verdicts

```ts
type CheckVerdict = "passed" | "failed" | "inconclusive" | "skipped";
type ProofVerdict = "proved" | "failed" | "inconclusive";

type FailureKind =
  | "validation"
  | "infrastructure"
  | "check_failed"
  | "inconclusive"
  | "policy"
  | "internal";

interface Failure {
  schemaVersion: 1;
  kind: FailureKind;
  code: string;                 // Stable UPPER_SNAKE_CASE machine code.
  message: string;              // Safe, redacted operator message.
  occurredAt: IsoDateTime;
  retryable: boolean;           // Informational; never automatic authorization.
  operationId?: OperationId;
  details?: JsonObject;         // Validated and redacted; no secret material.
  artifacts?: ArtifactRef[];
}
```

Cancellation is a domain/runtime outcome, not a `FailureKind`. `needs_human` is a domain state, not a `ProofVerdict`. A required check can authorize proof only with `passed`; skipped, timeout, missing output, and malformed output cannot imply success.

### 4.4 FeaturePlan and FeatureJobMetadata

```ts
interface FeaturePlan {
  schemaVersion: 1;
  projectId: ProjectId;
  planId: PlanId;
  revision: number;
  title: string;
  goal: string;
  constraints: string[];
  dependencies: string[];
  acceptanceCriteria: string[];
  impact: {
    summary: string;
    paths: string[];             // Human review information, not enforced claims.
    logicalResources: string[];  // Informational only in MVP.
  };
  proposedWorkerCount: number;
  createdAt: IsoDateTime;
  digest: Sha256;                // Hash of canonical content excluding this field.
}

interface FeatureJobMetadata {
  schemaVersion: 1;
  projectId: ProjectId;
  jobId: FeatureJobId;
  rootTaskId: TaskId;
  approvedPlan: PlanRevisionRef;
  configSnapshot: ConfigSnapshotRef;
  startedBy: ActorRef;
  createdAt: IsoDateTime;
}
```

Plan revisions are immutable. Approval/rejection does not mutate plan content or its digest. `FeatureJobMetadata` is immutable and deliberately has no `domainState`, Pi task state, current stage, or outcome.

### 4.5 ApprovalDecision

```ts
type ApprovalSubject =
  | {
      kind: "feature_plan";
      plan: PlanRevisionRef;
    }
  | {
      kind: "red_spec";
      jobId: FeatureJobId;
      stage: StageRef;
      spec: SpecRevisionRef;
    }
  | {
      kind: "promotion";
      jobId: FeatureJobId;
      candidate: CandidateRef;
      proof: ProofRef;
    };

interface ApprovalDecision {
  schemaVersion: 1;
  decisionId: DecisionId;
  operationId: OperationId;
  subject: ApprovalSubject;
  decision: "approved" | "rejected";
  actor: ActorRef;
  rationale?: string;
  decidedAt: IsoDateTime;
}
```

The trusted service authenticates the actor, validates the exact current subject, writes the immutable decision/audit record, and only then delivers any workflow signal. A stale digest/revision/commit is rejected rather than rebound. A rejection of plan/RED means revise; it does not automatically cancel a job. Rejection of promotion leaves the job proved and unpromoted.

### 4.6 ProjectConfig and snapshots

```ts
type NetworkStage = "main" | "red" | "green" | "prove";
type CredentialStage = NetworkStage;

interface SameRepoSparseSpecConfig {
  layout: "same_repo_sparse";
  protectedPaths: string[]; // Non-empty, concrete repository-relative paths.
}

interface SeparatePackageSpecConfig {
  layout: "separate_package";
  repositoryRoot: string;
  ref: string;
  packagePath?: string;
}

type SpecificationConfig =
  | SameRepoSparseSpecConfig
  | SeparatePackageSpecConfig;

interface HookRef {
  contractVersion: 1;
  command: [string, ...string[]]; // Argument vector, not a shell program string.
  workingDirectory?: string;
  timeoutMs: number;
}

interface NetworkRule {
  host: string;       // Explicit host; no allow-all wildcard.
  ports?: number[];   // Each 1..65535.
}

interface SecretRef {
  provider: "sbx";
  name: string;
}

interface CredentialGrant {
  name: string;
  secret: SecretRef;
  allowedStages: CredentialStage[]; // Empty by default; no implicit grants.
}

interface ModelPolicy {
  provider: string;
  model: string;
}

interface ProjectConfig {
  schemaVersion: 1;
  project: {
    id: ProjectId;
    name: string;
    repositoryRoot: string;
    targetRef: string; // Full ref, for example refs/heads/main.
  };
  specification: SpecificationConfig;
  toolchain: {
    image: string;       // Must include an immutable sha256 digest.
    sbxVersion: string;  // Exact version, no range.
    piEnvVersion: string;
  };
  hooks: {
    authorRed: HookRef;
    claimGreen: HookRef;
    fullProve: HookRef;
  };
  resources: {
    featureJobConcurrency: 1;
    integrationConcurrency: 1;
    maxGreenWorkers: number;
    maxSandboxes: number;
  };
  network: {
    default: "deny";
    allow: Partial<Record<NetworkStage, NetworkRule[]>>;
  };
  credentials: CredentialGrant[];
  retention: {
    terminalSandbox: "stop";
    workspaces: "preserve";
    artifacts: "preserve";
    audit: "preserve";
  };
  models: {
    main: ModelPolicy;
    red: ModelPolicy;
    greenOrchestrator: ModelPolicy;
    worker: ModelPolicy;
  };
  workflow: {
    admission: "manual_serial";
    promotion: "manual";
    proofFailure: "needs_human";
  };
}

interface ConfigSnapshot {
  schemaVersion: 1;
  projectId: ProjectId;
  capturedAt: IsoDateTime;
  sourceConfigDigest: Sha256;
  effectiveConfig: ProjectConfig;
  resolvedTargetCommit: GitOid;
  snapshotDigest: Sha256; // Canonical snapshot content excluding this field.
}
```

Global Pi dependencies are pinned in the harness manifest/lockfile, not independently selected by a project. `separate_package` passes structural parsing but produces `SPEC_LAYOUT_UNSUPPORTED` during supported-policy validation until its implementation lands. No fallback to sparse checkout is permitted.

### 4.7 Domain state and composed views

```ts
type FeatureJobDomainState =
  | "red_active"
  | "red_approval_pending"
  | "green_active"
  | "integrating"
  | "proving"
  | "proved"
  | "promoting"
  | "promoted"
  | "needs_human"
  | "paused"
  | "cancelling"
  | "cancelled"
  | "failed";

interface FeatureJobApplicationSnapshot {
  schemaVersion: 1;
  jobId: FeatureJobId;
  domainState: FeatureJobDomainState;
  currentStage?: StageRef;
  activeCandidate?: CandidateRef;
  lastFailure?: Failure;
  pausedFrom?: FeatureJobDomainState;
  needsHumanFrom?: FeatureJobDomainState;
}
```

The concrete Pi checkpoint union and expanded root-owned snapshot are defined by accepted Plan 02. Conditional validation requires `pausedFrom` for `paused`, `needsHumanFrom` plus a reason for `needs_human`, and an exact candidate/proof binding before promotion. Terminal states cannot retain active stage/attempt grants.

The service creates an ephemeral `FeatureJobView` by joining metadata, root application snapshot/outcome, Pi runtime facts, and child stage records. It is never persisted. Normal combinations include `red_approval_pending` + sleeping, `green_active` + running/sleeping, and `needs_human` + sleeping. A faulted root task is surfaced as a runtime health problem rather than silently rewriting domain state.

## 5. FeatureJob domain state machine

### 5.1 Happy path

```text
approved plan + manual start while idle
  → red_active
  → red_approval_pending
  → green_active
  → integrating
  → proving
  → proved
  → promoting
  → promoted
```

| From | To | Required event/evidence |
|---|---|---|
| `red_active` | `red_approval_pending` | RED artifacts satisfy the submission contract and identify an exact spec revision. |
| `red_approval_pending` | `red_active` | Authenticated rejection; rework must submit a new spec revision. |
| `red_approval_pending` | `green_active` | Authenticated approval of the exact pending spec identity. |
| `green_active` | `integrating` | Required worker claims collected and `claim_green` accepts the handoff. |
| `integrating` | `proving` | Trusted host integration records an immutable `CandidateRef`. |
| `proving` | `proved` | Host writes a valid proof with `verdict = proved` for the active candidate. |
| `proving` | `needs_human` | Proof failed/inconclusive or proof infrastructure cannot establish a safe verdict. |
| `proved` | `promoting` | Human approves the exact candidate and proof identity. |
| `promoting` | `promoted` | Trusted CAS updates the target to the exact proved commit. |
| `promoting` | `needs_human` | CAS/target validation fails or the side-effect outcome requires recovery. |

`integrating` collects captured worker revisions, combines them with the approved baseline/specification using trusted host Git code, validates protected paths, and records commit/tree/parents. It does not run full PROVE, treat claims as proof, or update the target ref.

### 5.2 Interrupt and recovery rules

- Retryable operator-recoverable validation, infrastructure, integration, or policy failures enter `needs_human`; they do not enter terminal `failed`.
- `failed` is reserved for unrecoverable workflow/invariant failure. It permits inspection/export/cleanup, not an arbitrary resume.
- `needs_human` records the originating state and reason. An operator selects a defined retry/recovery transition; no free-form state edit is allowed.
- `paused` records `pausedFrom`; session 02 defines actual Pi abort/wait/resume mechanics.
- Any non-terminal state may enter `cancelling`. It reaches `cancelled` only after late side effects are fenced or recovered.
- `promoted`, `cancelled`, and `failed` are terminal. `proved`, `needs_human`, and `paused` are non-terminal and hold the single-project slot.
- A changed candidate requires new proof. A changed target after proof requires safe reconstruction/re-proof before promotion.

## 6. Representative JSON examples

### 6.1 ProjectConfig

```json
{
  "schemaVersion": 1,
  "project": {
    "id": "prj_01jycq8f7wq2v4n6m0k8e3t5aa",
    "name": "Serial fixture",
    "repositoryRoot": ".",
    "targetRef": "refs/heads/main"
  },
  "specification": {
    "layout": "same_repo_sparse",
    "protectedPaths": ["spec"]
  },
  "toolchain": {
    "image": "ghcr.io/example/espec-toolchain@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    "sbxVersion": "0.55.0",
    "piEnvVersion": "1.7.0"
  },
  "hooks": {
    "authorRed": {
      "contractVersion": 1,
      "command": ["node", "hooks/author-red.mjs"],
      "timeoutMs": 60000
    },
    "claimGreen": {
      "contractVersion": 1,
      "command": ["node", "hooks/claim-green.mjs"],
      "timeoutMs": 60000
    },
    "fullProve": {
      "contractVersion": 1,
      "command": ["node", "hooks/full-prove.mjs"],
      "timeoutMs": 120000
    }
  },
  "resources": {
    "featureJobConcurrency": 1,
    "integrationConcurrency": 1,
    "maxGreenWorkers": 2,
    "maxSandboxes": 6
  },
  "network": {
    "default": "deny",
    "allow": {
      "green": [{ "host": "registry.npmjs.org", "ports": [443] }]
    }
  },
  "credentials": [
    {
      "name": "npm-read-only",
      "secret": { "provider": "sbx", "name": "fixture-npm-read-only" },
      "allowedStages": ["green"]
    }
  ],
  "retention": {
    "terminalSandbox": "stop",
    "workspaces": "preserve",
    "artifacts": "preserve",
    "audit": "preserve"
  },
  "models": {
    "main": { "provider": "anthropic", "model": "claude-sonnet-4-5" },
    "red": { "provider": "anthropic", "model": "claude-sonnet-4-5" },
    "greenOrchestrator": { "provider": "anthropic", "model": "claude-sonnet-4-5" },
    "worker": { "provider": "anthropic", "model": "claude-sonnet-4-5" }
  },
  "workflow": {
    "admission": "manual_serial",
    "promotion": "manual",
    "proofFailure": "needs_human"
  }
}
```

### 6.2 FeaturePlan

```json
{
  "schemaVersion": 1,
  "projectId": "prj_01jycq8f7wq2v4n6m0k8e3t5aa",
  "planId": "pln_01jycq8f7wq2v4n6m0k8e3t5ab",
  "revision": 2,
  "title": "Add calculator formatting",
  "goal": "Format calculation results without changing arithmetic behavior.",
  "constraints": ["Do not modify protected specifications during GREEN."],
  "dependencies": [],
  "acceptanceCriteria": ["The approved specification passes against the exact candidate."],
  "impact": {
    "summary": "Changes arithmetic and presentation modules through isolated workers.",
    "paths": ["src/calculator"],
    "logicalResources": []
  },
  "proposedWorkerCount": 2,
  "createdAt": "2026-12-02T10:00:00Z",
  "digest": "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
}
```

### 6.3 FeatureJobMetadata

```json
{
  "schemaVersion": 1,
  "projectId": "prj_01jycq8f7wq2v4n6m0k8e3t5aa",
  "jobId": "job_01jycq8f7wq2v4n6m0k8e3t5ac",
  "rootTaskId": "pi-task-9f81c7d4-opaque",
  "approvedPlan": {
    "planId": "pln_01jycq8f7wq2v4n6m0k8e3t5ab",
    "revision": 2,
    "digest": "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
  },
  "configSnapshot": {
    "snapshotDigest": "sha256:fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210"
  },
  "startedBy": { "kind": "local_os_user", "username": "aleks", "uid": "501" },
  "createdAt": "2026-12-02T10:05:00Z"
}
```

### 6.4 StageRef and StageAttemptRef

```json
{
  "schemaVersion": 1,
  "jobId": "job_01jycq8f7wq2v4n6m0k8e3t5ac",
  "stageId": "stg_01jycq8f7wq2v4n6m0k8e3t5ad",
  "kind": "green"
}
```

```json
{
  "schemaVersion": 1,
  "stage": {
    "schemaVersion": 1,
    "jobId": "job_01jycq8f7wq2v4n6m0k8e3t5ac",
    "stageId": "stg_01jycq8f7wq2v4n6m0k8e3t5ad",
    "kind": "green"
  },
  "attemptId": "att_01jycq8f7wq2v4n6m0k8e3t5ae",
  "attemptNumber": 1,
  "taskId": "pi-task-green-attempt-opaque"
}
```

### 6.5 ArtifactRef

```json
{
  "schemaVersion": 1,
  "artifactId": "art_01jycq8f7wq2v4n6m0k8e3t5af",
  "storeKey": "jobs/job_01jycq8f7wq2v4n6m0k8e3t5ac/prove/report.json",
  "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "mediaType": "application/json",
  "byteLength": 4096,
  "createdAt": "2026-12-02T10:20:00Z"
}
```

### 6.6 Failure

```json
{
  "schemaVersion": 1,
  "kind": "policy",
  "code": "TARGET_ADVANCED",
  "message": "The target ref advanced after proof; reconstruction and new proof are required.",
  "occurredAt": "2026-12-02T10:25:00Z",
  "retryable": true,
  "operationId": "op_01jycq8f7wq2v4n6m0k8e3t5b0",
  "details": {
    "expectedTarget": "0123456789abcdef0123456789abcdef01234567",
    "actualTarget": "89abcdef0123456789abcdef0123456789abcdef"
  }
}
```

### 6.7 ApprovalDecision

```json
{
  "schemaVersion": 1,
  "decisionId": "dec_01jycq8f7wq2v4n6m0k8e3t5b1",
  "operationId": "op_01jycq8f7wq2v4n6m0k8e3t5b2",
  "subject": {
    "kind": "red_spec",
    "jobId": "job_01jycq8f7wq2v4n6m0k8e3t5ac",
    "stage": {
      "schemaVersion": 1,
      "jobId": "job_01jycq8f7wq2v4n6m0k8e3t5ac",
      "stageId": "stg_01jycq8f7wq2v4n6m0k8e3t5b3",
      "kind": "red"
    },
    "spec": {
      "layout": "same_repo_sparse",
      "revision": "0123456789abcdef0123456789abcdef01234567",
      "tree": "1111111111111111111111111111111111111111",
      "digest": "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    }
  },
  "decision": "approved",
  "actor": { "kind": "local_os_user", "username": "aleks", "uid": "501" },
  "rationale": "The scenarios cover the approved plan.",
  "decidedAt": "2026-12-02T10:10:00Z"
}
```

## 7. Source of truth, lifetime, and retention

| Datum | Authority | Writer / lifetime |
|---|---|---|
| Current project config | Operator-managed source file | Operator; affects new jobs only. |
| Job config | Immutable validated `ConfigSnapshot` | Host at start; retained with job history. |
| FeaturePlan | Immutable session-scoped revisions | Planning path; prior revisions remain auditable. |
| Approval decisions | Immutable session-scoped host-authenticated records | Trusted service; append-only. Signals are delivery, not history. |
| FeatureJob metadata | Immutable session-scoped record with `jobId/rootTaskId` | Host at start; retained after termination. |
| Job domain state | Root-owned session application snapshot plus root checkpoint/outcome | Root workflow only; defined transitions; no mirrored Pi runtime status. |
| Task/stage runtime | Pi task records | Pi runtime; `scanTasks` is canonical history. |
| Conversations | Pi conversation transcripts | Pi; summaries are continuation aids only. |
| Source/target revisions | Git objects/refs | Trusted host Git code; target update only by CAS. |
| Approved spec | Exact protected content and `SpecRevisionRef` | RED submission + human decision; immutable identity. |
| Candidate | Git object + `CandidateRef` | Trusted integration; immutable. |
| Worker claim | Immutable structured claim | Worker submits evidence; host validates handoff. |
| Raw hook output | Retained logs/artifacts | Project hook produces evidence; host validates. |
| Proof | Host-written immutable proof record | Trusted host gate only. |
| Artifacts | Content-addressed host artifact store | Host; immutable content and digest references. |
| Side effects | Durable host operation records keyed by `OperationId` | Host; replay uses the same identity. |
| Workspace/sandbox | Durable association + observed provider state | Association states expected ownership; provider inspection reports health. |
| Dashboard/catalog | Derived ephemeral projection | No independent scheduler or live-state authority. |
| Reservations | Post-MVP admission authority | No MVP records or behavior. |

Task-scoped documents may contain disposable execution details only. Historical plans, decisions, job metadata, and proof references require session-scoped durable records. Main's context/compaction summaries cannot override these sources.

Routine terminal handling stops unneeded sandboxes but preserves workspaces, commits, logs, artifacts, and history. Destructive cleanup is explicit and must verify retention/export of work and evidence or obtain deliberate operator acknowledgement. Ordinary cleanup does not erase approval/proof audit history; project-level history erasure is a separate future operation.

## 8. Validation, migration, and secrets

### 8.1 Validation rules

1. Require supported integer `schemaVersion`; reject unknown fields at every object with a precise path and stable error code.
2. Strictly validate branded IDs, prefixes, lowercase ULIDs, timestamps, digests, Git OIDs, positive attempt/revision numbers, byte lengths, and bounded timeouts/limits. Never coerce malformed identifiers.
3. Normalize configured paths at load time; reject absolute protected paths, `..` traversal, root hiding, duplicate/ambiguous paths, unrestricted glob programs, and symlink escape. Revalidate filesystem/symlink assumptions when creating workspaces.
4. Require a full target ref and immutable image digest. Toolchain/SBX/Pi-env versions are exact, not ranges.
5. Require non-empty hook argument vectors, bounded timeouts, and validated working directories. Hook payload contracts are deferred to session 06.
6. Require literal serial/manual policies and integration concurrency `1`. Worker/sandbox limits are bounded positive integers; `maxGreenWorkers >= 2` for the acceptance fixture.
7. Require `network.default = deny`; reject allow-all hosts/wildcards and invalid ports. Stage grants are explicit.
8. Validate model provider/model identifiers without allowing embedded API keys or other credentials.
9. Structurally recognize both specification layouts, then reject `separate_package` with `SPEC_LAYOUT_UNSUPPORTED` in MVP.
10. Reject secret references that are malformed, duplicated, granted to unknown stages, or unresolvable when resolution is required. Never echo suspected secret values in errors.

### 8.2 Version/migration policy

- Version 1 is the initial reader/writer contract.
- Migrations are explicit pure functions with fixtures for every supported source version. The initial implementation has a migration registry but no speculative migrations.
- Unsupported newer versions fail closed. Readers do not claim forward compatibility with unknown snapshots.
- Source files are never automatically rewritten. Snapshots record source schema, effective schema/content, source digest, and snapshot digest.
- Within a schema version, readers still reject unknown fields. Any reader update that accepts new fields requires compatibility fixtures; breaking changes require a schema-version bump and migration.
- Canonicalization accepts JSON data only, rejects `undefined`, non-finite/non-safe numbers and ambiguous values, sorts object keys, and has fixed digest test vectors. Hash input excludes the digest field being computed.

### 8.3 Secret-reference rules

- Durable configuration contains structured references only, initially `{ provider: "sbx", name: "..." }`.
- Inline secret values, embedded env files, credentials in model config, and secret values in hook arguments are forbidden.
- Trusted runtime code resolves references only when required for an explicitly granted stage. Missing/inaccessible secrets fail closed.
- Documents, task outcomes, logs, validation errors, proofs, and artifact metadata contain references and redacted diagnostics, never resolved values.
- Agent access to a granted secret does not grant access to the host secret store or unrelated stages.

## 9. Security and recovery analysis

### Trust boundaries

- The host service is the only Pi writer and the only path for authenticated operator mutations.
- Agents cannot create approvals, write proof, promote refs, or invoke host shell/filesystem fallback.
- GREEN receives neither protected specs nor unrelated credentials. Sandbox/layout failure cannot silently select a weaker layout.
- Raw hook/worker output is evidence. Trusted host code validates schemas/hashes and writes proof.
- The artifact store validates content digests; metadata cannot silently substitute different content.

### Replay and idempotency

- `OperationId` is stable across retries of the same logical external effect. A retry must not mint a new identity merely because a process restarted.
- The exact `(jobId, stageId, attemptId, attemptNumber, taskId)` tuple fences late stage effects; a superseded attempt cannot approve, capture, prove, or promote for the current attempt.
- Approval subject comparison is exact. Replayed signals reference an existing immutable decision and cannot approve a newer revision.
- Candidate/proof comparison includes commit/tree and all required identities; a changed candidate invalidates promotion eligibility.

### Crash windows to test in later sessions

1. Snapshot persisted versus root task creation: startup must not create a second job for the same approved start operation.
2. Approval record written versus signal delivery: recovery can redeliver/reconcile without duplicating or rebinding the decision.
3. External sandbox/Git/hook effect versus operation commit: reconcile by `OperationId`, never blind repeat.
4. Candidate/proof write versus root domain transition: derive safe recovery from immutable records, not worker claims.
5. Target CAS versus recording promotion: inspect the actual ref and exact commit before deciding recovery.
6. Cancellation versus late provider completion: fresh attempt/task identity and operation fencing prevent stale effects.
7. Cleanup versus capture/export: refuse removal while required work or evidence is unretained.

Concrete transaction/checkpoint and reconciliation designs are owned by sessions 02, 04–06, and 09–10.

## 10. Implementation plan

### Phase 01.1 — Workspace scaffold and reproducible contract-test tooling

**Objective:** Establish an exact-version TypeScript workspace capable of testing pure domain contracts without invoking Pi or SBX runtime behavior.

**Dependencies:** Approved session 01 plan.

**Modules/files:**

- Root `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `tsconfig.base.json`, `.nvmrc`, `VERSIONS.md`.
- `packages/contracts/{package.json,tsconfig.json,src/,test/,schemas/,examples/}`.
- `packages/project-config/{package.json,tsconfig.json,src/,test/,examples/}`.
- Root test/build scripts and documentation.

**Initial exact pins:**

- Node `24.14.1` via `.nvmrc`; pnpm `11.29.0` via the root package-manager declaration.
- `@earendil-works/chord`, `pi-ai`, `pi-durable`, `pi-env`, and `pi-tui`: exact `1.7.0`, removing all caret ranges.
- `typescript 5.9.3`, `@types/node 24.10.1`, `ajv 8.17.1`; `ulid 3.0.1` in the contracts package.
- Node's built-in test runner; no second test framework.
- Host SBX candidate `0.55.0` (locally observed as `v0.55.0`), recorded separately from npm dependencies. Session 04 must verify its CLI contracts before runtime adoption or explicitly approve a downgrade to researched `0.54.0`.

**Ordered steps:**

1. Convert the root to a pnpm workspace and remove unused placeholder entry points/scripts.
2. Pin runtime/tool versions and regenerate the lockfile; document direct versus transitive dependencies.
3. Add strict ESM TypeScript configuration and package references.
4. Add JSON Schema/Ajv contract-test helpers and compiled Node test discovery.
5. Add scripts for clean build, tests, schema/example validation, and frozen-lockfile verification.
6. Record versions and verification status in `VERSIONS.md`; do not label SBX integration verified merely because its binary version is known.

**Tests and acceptance:**

- Frozen-lockfile install succeeds on a clean checkout.
- Clean build and empty/initial contract tests succeed.
- A deliberate schema failure produces a stable property path/code.
- Dependency inspection confirms no caret ranges for direct dependencies and only one version for each pinned Pi package.
- `node --version`, `pnpm --version`, and `sbx version` are captured in verification output.

**Fixtures/docs:** Minimal valid/invalid JSON documents; root contributor commands; `VERSIONS.md`.

**Explicit non-goals:** No runtime sandbox calls, task registry, RPC, TUI implementation, or speculative compatibility layer.

**Handoff:** Reproducible workspace and test helpers for Phase 01.2.

### Phase 01.2 — Shared types, schemas, IDs, transitions, and compatibility

**Objective:** Implement the contracts in §4 with runtime validation and deterministic serialization.

**Dependencies:** Phase 01.1.

**Modules/files:**

- `packages/contracts/src/{brands,ids,digests,canonical-json,json}.ts`.
- `feature-plan.ts`, `feature-job.ts`, `stage.ts`, `artifact.ts`, `failure.ts`, `approval.ts`, `state-machine.ts`.
- Versioned JSON Schemas, exported validators, representative examples, and focused tests.

**Ordered steps:**

1. Implement branded constructors/parsers and strict entity-specific prefix validation; inject clock/randomness where needed for deterministic ID tests.
2. Implement opaque Pi/provider reference validation without parsing their contents.
3. Implement canonical JSON and SHA-256 helpers with test vectors and digest-exclusion rules.
4. Author schemas and TypeScript types for all §4 contracts; compile examples against types and validate them with Ajv.
5. Implement immutable revision-subject matching for plans/specs/candidates/proofs.
6. Implement the pure domain transition table, including terminal-state guards, pause/origin requirements, and no arbitrary `needs_human` resume.
7. Implement the serial-start guard: approved exact plan + valid snapshot + zero non-terminal jobs; busy start returns `PROJECT_BUSY` and leaves the plan approved.
8. Export a narrow package API; keep Pi-specific runtime types out of the contracts package.

**Tests and acceptance:**

- Every §6 example round-trips and satisfies both TypeScript and JSON Schema validation.
- Unknown fields, wrong prefixes/case, malformed ULIDs/digests/OIDs, unsafe numbers, and stale approval identities fail with stable codes.
- No input coercion changes malformed IDs into valid ones.
- Every legal happy-path transition and every forbidden terminal/arbitrary transition is tested.
- Changing any approved plan/spec/candidate/proof identity causes subject mismatch.
- Two workers are representable in one GREEN attempt; no reservation type/instance is required.
- Serialization compatibility fixtures remain unchanged unless an intentional versioned migration is added.

**Fixtures/docs:** §6 examples become executable fixtures; contract versioning documentation.

**Explicit non-goals:** Pi checkpoint shapes, task persistence, real approval transport, Git candidate construction, and hook verdict computation.

**Handoff:** Validated domain vocabulary and pure policy functions for config and Pi mapping.

### Phase 01.3 — Project config loading, validation, snapshots, and examples

**Objective:** Load strict project configuration and create immutable, content-addressed effective snapshots.

**Dependencies:** Phases 01.1–01.2.

**Modules/files:**

- `packages/project-config/src/{load,validate,migrate,canonicalize,snapshot,errors}.ts`.
- A `ConfigSnapshotStore` port with an in-memory test implementation; durable Pi mapping is session 02.
- `examples/same-repo-sparse.config.json`, `examples/separate-package.config.json`, invalid fixtures, and migration fixtures.

**Ordered steps:**

1. Implement strict source loading and safe error redaction.
2. Add the versioned migration registry and fail-closed unsupported-version behavior.
3. Implement all §8 validation, including discriminated layouts and explicit unsupported separate-package validation.
4. Resolve repository/target identities through narrow injected ports; do not add sandbox or production Git orchestration here.
5. Canonicalize/hash effective config and resolved start identity; construct an immutable snapshot.
6. Store/retrieve snapshots by digest through the port and return snapshot references for `FeatureJobMetadata`.
7. Verify that subsequent source edits cannot alter an already returned snapshot.

**Tests and acceptance:**

- The §6 config loads and produces a stable digest test vector.
- Unknown/newer fields, bad paths/globs/symlinks, mutable image tags, version ranges, wildcard network rules, inline secrets, invalid limits, and unsupported layout fail closed with redacted errors.
- Equivalent canonical content produces the specified digest; semantically different config produces a different digest.
- Snapshot lookup by digest returns byte-equivalent canonical content; tampering is detected.
- Editing the source after capture changes neither the snapshot nor the job's `ConfigSnapshotRef`.
- No secret value appears in snapshots, errors, or logs in secret-redaction tests.

**Fixtures/docs:** Valid/invalid configs, migration/version policy, operator config reference, snapshot threat/crash notes.

**Explicit non-goals:** Hot reload, production secret resolution, SBX policy translation, hook execution, and concrete Pi document storage.

**Handoff:** `ProjectConfig`, `ConfigSnapshot`, loader/validator, and storage port for sessions 02–06.

### Phase 01.4 — Minimal serial fixture and domain-level acceptance suite

**Objective:** Add a small real file layout that later sessions can use for the complete serial RED → GREEN → PROVE flow, while testing only domain behavior now.

**Dependencies:** Phases 01.1–01.3.

**Modules/files:**

- `fixtures/serial-project/harness.config.json`.
- `fixtures/serial-project/src/calculator/` with two independent worker-change areas.
- `fixtures/serial-project/spec/` with a protected marker and minimal executable-spec placeholder.
- `fixtures/serial-project/hooks/` with clearly marked contract placeholders, not fake passing gates.
- `fixtures/serial-project/README.md` and no-secret `.env.example` if useful.
- Domain acceptance tests under `packages/contracts/test/acceptance/` and `packages/project-config/test/acceptance/`.

**Ordered steps:**

1. Create the fixture skeleton and document which parts later sessions must implement.
2. Add sample plan revisions, config snapshots, stage/attempt references, worker claims, candidate refs, decisions, failures, and artifacts as domain fixtures.
3. Exercise one complete domain-only happy path from approved plan to promoted using fake host evidence.
4. Exercise RED rejection/new revision, failed/inconclusive proof, pause/cancel, target advancement, stale approval, and project-busy start.
5. Verify the fixture's two worker areas can produce independent candidate inputs without introducing cross-job admission.
6. Verify protected-path configuration identifies `spec` and that no GREEN domain fixture is given a spec artifact/reference.
7. Add explicit placeholder tests marked for later runtime sessions rather than claiming sandbox/proof acceptance now.

**Tests and acceptance:**

- Domain acceptance tests prove that only the defined happy path reaches `promoted` and only exact host proof/promotion evidence can do so.
- Failed/inconclusive/skipped/missing evidence never reaches `proved`.
- A second non-terminal FeatureJob cannot pass the serial-start guard; parallel worker fixtures remain valid.
- Candidate/target/approval mutations fail closed.
- The fixture builds and its domain tests run without Docker, network, credentials, or a model provider.

**Fixtures/docs:** Fixture architecture, protected-marker warning, deferred runtime test ownership, and updated sketch-acceptance traceability.

**Explicit non-goals:** Actual hook success, sandbox execution, Git capture/integration, durable restart proof, or real-project certification.

**Handoff:** A stable fixture and executable domain acceptance suite for sessions 02–12.

## 11. Traceability

### 11.1 Planning invariants

| Invariant | Session 01 enforcement/handoff |
|---|---|
| 1 — Pi owns workflow | Root task owns domain state; no queue/catalog scheduler. Session 02 maps exact tasks. |
| 2 — Client lifecycle/single writer | Mandatory host service and one project storage; TUI is a client. |
| 3 — No host fallback | Fail-closed config/layout rules; runtime conformance assigned to sessions 04–05. |
| 4 — GREEN protection | Protected-path/spec config and no secret values; physical tests assigned to sessions 04–06. |
| 5 — Claims are not proof | Separate claim/proof terms and host-only proof transition. |
| 6 — Complete proof binding | Candidate/spec/config/approval/artifact identities established; full proof schema in sessions 06/09. |
| 7 — New revision needs new proof | Candidate/target state rules and exact identity matching. |
| 8 — Authenticated approvals | Immutable actor/subject/digest decisions and no agent approval capability. |
| 9 — Replay-safe effects/cleanup | Operation and exact attempt/task identities plus explicit crash windows for later sessions. |
| 10 — Context is not authority | Conversation summaries excluded from all authoritative sources. |

### 11.2 Sketch acceptance criteria

| Criteria | Disposition |
|---|---|
| 1–2 | Plan/start/domain/task linkage contracts established; runtime evidence in sessions 02/07/10. |
| 3–8 | Exact spec/stage/claim/approval identities established; workflows and isolation in sessions 03–07. |
| 9–10, 26 | Candidate/proof states and revision binding established; Git/gate implementation in sessions 06/09. |
| 11 | Operation and exact attempt/task identities plus crash requirements established; concrete mapping in Plan 02 and implementation in sessions 02/04–06. |
| 12–18 | Conversation/context not authoritative and service boundary established; Main behavior in sessions 03–05/10–11. |
| 19, 21–23 | **Explicitly deferred post-MVP** with concurrent FeatureJobs/admission; session 08 designs the future increment and session 12 schedules it. |
| 20 | Human-readable impact retained; enforceable cross-job claims deferred with session 08. |
| 24 | One non-terminal job makes cross-job checkout sharing impossible in MVP; isolated worker workspaces remain required. |
| 25 | Retained through at least two GREEN workers and one integration lane. |
| 27–30 | Operator actions and derived view/service boundary established; TUI design in sessions 10–11. |
| 31–32 | Fail-closed and cleanup rules established; runtime evidence in sessions 04–06/09–11. |

## 12. Open implementation questions and owners

No MVP product decision from this session remains unresolved. These are implementation mappings, not silent scope changes:

| Question | Owner |
|---|---|
| Exact root checkpoint/document/signal storage and atomic serial-start/start-operation transaction | Resolved by accepted Plan 02; service transport remains session 10 |
| Main sanitized path view and final protected/sensitive path categories | Sessions 03 and 05 |
| SBX `0.55.0` CLI compatibility versus researched `0.54.0`; network/secret translation | Session 04 |
| Physical sparse isolation, symlink tests, and future separate-package implementation | Session 05; separate package remains post-MVP unless explicitly re-scoped |
| Full claim/check/artifact schemas and timeout/inconclusive classification | Sessions 06–07 |
| Candidate Git construction and complete proof schema/environment binding | Session 09 |
| Local IPC authentication/audit transport and project-busy error presentation | Sessions 10–11 |
| Final end-to-end acceptance matrix and post-MVP admission milestone | Session 12 |

Sessions 02–12 must consume these decisions rather than recreating parallel-job fields, automatic admission/promotion, or alternate status stores. Any proposal to change the serial MVP, protected-spec boundary, or human approval requirements requires an explicit amendment to this plan.
